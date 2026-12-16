"""Очередь фоновых заданий (спринт 29, ADR-18): таблица jobs в PostgreSQL без брокера.

Задание ставит admin контура (kind 'jd' — пакет ДИ), выполняет обработчик
(`python -m app.cli jobs-worker`, services/jobs_worker): берёт самое раннее задание в очереди
`FOR UPDATE SKIP LOCKED`, сразу фиксирует `running` и работает вне этой транзакции. Обработчик
общий для контуров, поэтому место в очереди считается среди заданий всех контуров (наружу —
только число). Активных (в очереди и в работе) у пользователя в контуре — не больше
MAX_ACTIVE_JOBS_PER_USER. Результат — файл `<JOBS_DIR>/<контур>/<id>.<ext>`, в БД только имя
для скачивания; хранится RESULT_TTL после завершения."""

import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import Job, LegalPosition, User
from app.services import jd_build, user_notifications

log = get_logger(__name__)

MAX_ACTIVE_JOBS_PER_USER = 3
MAX_ATTEMPTS = 3  # запусков задания; прерванное столько раз — failed, а не снова в очередь
RESULT_TTL = timedelta(days=7)
ACTIVE = ("queued", "running")
LIST_LIMIT = 50
NOT_FOUND = "Задание не найдено"
LIMIT_REACHED = f"Не больше {MAX_ACTIVE_JOBS_PER_USER} заданий в очереди"
CANCEL_ONLY_QUEUED = "Отменить можно только задание в очереди"
NOT_READY = "Задание не выполнено: результата нет"
GONE = "Результат удалён"
ALL_LABEL = "Все юридические должности"
INTERNAL_ERROR = "Внутренняя ошибка при формировании"
FAILED_TITLE = "Задание не выполнено"
MIME = {
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pdf": "application/pdf",
    "zip": "application/zip",
}


def now() -> datetime:
    return datetime.now(UTC)


def result_path(contour: str, job_id: uuid.UUID, ext: str) -> Path:
    """Файл результата на томе: имя — id задания (имя для скачивания — только в БД)."""
    return Path(get_settings().JOBS_DIR) / contour / f"{job_id}.{ext}"


def stored_path(job: Job) -> Path | None:
    """Файл результата выполненного задания (расширение — по имени для скачивания, только
    docx / pdf / zip из MIME; иное — None, путь не строится)."""
    if not job.result_name or "." not in job.result_name:
        return None
    ext = job.result_name.rsplit(".", 1)[-1]
    if ext not in MIME:
        return None
    return result_path(job.contour, job.id, ext)


def scope_label(scope: Mapping[str, Any], positions: Sequence[LegalPosition]) -> str:
    """Подпись области формирования: «ООО «Синт-1» · Синт-отдел»."""
    kind = scope["kind"]
    if kind == "all":
        return ALL_LABEL
    if kind == "legal_entity":
        return str(scope["legal_entity"])
    if kind == "subdivision":
        return f"{scope['legal_entity']} · {scope['subdivision'] or jd_build.NO_SUBDIVISION}"
    lp = positions[0]
    return " · ".join(part for part in (lp.legal_entity, lp.subdivision, lp.name) if part)


async def _queue_positions(session: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """Место в очереди (с 1) среди заданий всех контуров в порядке выдачи обработчику."""
    if not ids:
        return {}
    ranked = (
        select(
            Job.id.label("id"),
            func.row_number().over(order_by=(Job.created_at, Job.id)).label("pos"),
        )
        .where(Job.status == "queued")
        .subquery()
    )
    rows = await session.execute(select(ranked.c.id, ranked.c.pos).where(ranked.c.id.in_(ids)))
    return {job_id: int(pos) for job_id, pos in rows.all()}


def out(job: Job, login: str | None, queue_position: int | None) -> dict[str, Any]:
    params = job.params or {}
    return {
        "id": job.id,
        "kind": job.kind,
        "status": job.status,
        "total": job.total,
        "done": job.done,
        "queue_position": queue_position,
        "scope_label": params.get("label", ""),
        "format": params.get("format", "docx"),
        "summary": job.summary or {},
        "error": job.error,
        "result_name": job.result_name,
        "created_at": job.created_at,
        "started_at": job.started_at,
        "finished_at": job.finished_at,
        "expires_at": job.expires_at,
        "created_by_login": login,
    }


async def _outs(
    session: AsyncSession, rows: Sequence[tuple[Job, str | None]]
) -> list[dict[str, Any]]:
    positions = await _queue_positions(session, [j.id for j, _ in rows if j.status == "queued"])
    return [out(job, login, positions.get(job.id)) for job, login in rows]


def _with_login() -> Any:
    return select(Job, User.login).outerjoin(User, User.id == Job.created_by)


async def _get(session: AsyncSession, contour: str, job_id: uuid.UUID) -> tuple[Job, str | None]:
    row = (
        await session.execute(_with_login().where(Job.contour == contour, Job.id == job_id))
    ).one_or_none()
    if row is None:
        raise AppError(404, NOT_FOUND)
    return row[0], row[1]


async def create(
    session: AsyncSession, contour: str, user: User, scope: dict[str, Any], fmt: str
) -> dict[str, Any]:
    """Задание 'jd' в очередь. Пустая выборка — 422 (jd_build.select_positions); активных
    заданий пользователя в контуре уже MAX_ACTIVE_JOBS_PER_USER — 409. Должности выбираются
    заново при выполнении; здесь — проверка, число ДИ и подпись области."""
    positions = await jd_build.select_positions(session, contour, scope)
    # параллельные запросы одного пользователя не обходят лимит
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"jobs:{contour}:{user.id}")))
    )
    active = await session.scalar(
        select(func.count())
        .select_from(Job)
        .where(Job.contour == contour, Job.created_by == user.id, Job.status.in_(ACTIVE))
    )
    if (active or 0) >= MAX_ACTIVE_JOBS_PER_USER:
        raise AppError(409, LIMIT_REACHED)
    job = Job(
        id=uuid.uuid4(),
        contour=contour,
        kind="jd",
        params={"scope": scope, "format": fmt, "label": scope_label(scope, positions)},
        status="queued",
        total=len(positions),
        done=0,
        summary={},
        created_by=user.id,
        created_at=now(),
    )
    session.add(job)
    await session.commit()
    return (await _outs(session, [(job, user.login)]))[0]


async def list_jobs(
    session: AsyncSession, contour: str, active: bool | None
) -> list[dict[str, Any]]:
    """Задания контура, новые сверху (LIST_LIMIT); active — только в очереди и в работе,
    active=false — только завершённые."""
    stmt = _with_login().where(Job.contour == contour)
    if active is True:
        stmt = stmt.where(Job.status.in_(ACTIVE))
    elif active is False:
        stmt = stmt.where(Job.status.not_in(ACTIVE))
    rows = await session.execute(
        stmt.order_by(Job.created_at.desc(), Job.id.desc()).limit(LIST_LIMIT)
    )
    return await _outs(session, [(job, login) for job, login in rows.all()])


async def get(session: AsyncSession, contour: str, job_id: uuid.UUID) -> dict[str, Any]:
    return (await _outs(session, [await _get(session, contour, job_id)]))[0]


async def cancel(session: AsyncSession, contour: str, job_id: uuid.UUID) -> dict[str, Any]:
    """Отмена только задания в очереди; взятое обработчиком или завершённое — 409."""
    await _get(session, contour, job_id)
    result = await session.execute(
        update(Job)
        .where(Job.contour == contour, Job.id == job_id, Job.status == "queued")
        .values(status="canceled", finished_at=now())
        .execution_options(synchronize_session=False)
    )
    if not cast(Any, result).rowcount:
        await session.rollback()
        raise AppError(409, CANCEL_ONLY_QUEUED)
    await session.commit()
    session.expire_all()
    return await get(session, contour, job_id)


async def result_file(
    session: AsyncSession, contour: str, job_id: uuid.UUID
) -> tuple[Path, str, str]:
    """(файл на томе, имя для скачивания, MIME). Не выполнено — 409; срок хранения истёк или
    файла нет — 410."""
    job, _ = await _get(session, contour, job_id)
    if job.status != "done":
        raise AppError(409, NOT_READY)
    path, name = stored_path(job), job.result_name
    expired = job.expires_at is not None and job.expires_at <= now()
    if path is None or name is None or expired or not path.is_file():
        raise AppError(410, GONE, title="Результат недоступен")
    return path, name, MIME[path.suffix.lstrip(".")]


def attempts(job: Job) -> int:
    """Сколько раз задание уже брал обработчик (params.attempts; нет — 0)."""
    value = (job.params or {}).get("attempts", 0)
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


async def claim(session: AsyncSession) -> Job | None:
    """Самое раннее задание в очереди (любого контура) → running, счётчик запусков +1;
    фиксируется сразу (одним UPDATE), чтобы другой обработчик его не взял, а API видел
    статус."""
    job = (
        await session.execute(
            select(Job)
            .where(Job.status == "queued")
            .order_by(Job.created_at, Job.id)
            .with_for_update(skip_locked=True)
            .limit(1)
        )
    ).scalar_one_or_none()
    if job is None:
        await session.rollback()
        return None
    job.status = "running"
    job.started_at = now()
    job.done = 0
    job.params = {**(job.params or {}), "attempts": attempts(job) + 1}
    await session.commit()
    return job


async def requeue_running(session: AsyncSession) -> int:
    """При старте обработчика: задания, прерванные перезапуском (running), — снова в очередь,
    выполняются с начала. Обработчик один (ADR-18): чужих running не бывает. Задание, уже
    запущенное MAX_ATTEMPTS раз, — failed (INTERNAL_ERROR), автору — уведомление: иначе
    задание, которое валит или вешает обработчик, держало бы голову общей очереди вечно.
    Возвращает число заданий, вернувшихся в очередь."""
    rows = await session.execute(select(Job).where(Job.status == "running").with_for_update())
    requeued = 0
    for job in rows.scalars().all():
        if attempts(job) < MAX_ATTEMPTS:
            job.status, job.done, job.started_at = "queued", 0, None
            requeued += 1
            continue
        job.status, job.error, job.result_name = "failed", INTERNAL_ERROR, None
        job.finished_at, job.expires_at = now(), None
        await user_notifications.notify(
            session,
            contour=job.contour,
            user_id=job.created_by,
            job_id=job.id,
            kind="job_failed",
            title=FAILED_TITLE,
            body=INTERNAL_ERROR,
        )
        log.warning("job_attempts_exhausted", extra={"job_id": str(job.id)})
    await session.commit()
    return requeued
