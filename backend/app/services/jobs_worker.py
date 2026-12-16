"""Обработчик очереди заданий (спринт 29, ADR-18): `python -m app.cli jobs-worker`, сервис
worker (образ api + LibreOffice). Один процесс на все контуры.

serve: при старте задания `running` (прерванные перезапуском) возвращаются в очередь, а уже
запущенные jobs.MAX_ATTEMPTS раз — failed (jobs.requeue_running); затем по одному заданию
(run_once), без заданий — пауза IDLE_SECONDS; раз в CLEANUP_SECONDS — очистка
результатов с истёкшим сроком (cleanup). Если run_once упал (сбой БД: задание не удалось ни
завершить, ни отметить ошибкой), на следующем круге `running` снова возвращаются в очередь —
задание выполняется заново, как после перезапуска.

run_once: claim фиксирует `running` отдельной транзакцией; дальше задание выполняется в своих
коротких транзакциях — прогресс (done) фиксируется после каждой ДИ (DOCX) или после каждой
пачки конвертации (PDF, SOFFICE_BATCH файлов), чтобы его видел API. Подстановка и конвертация —
в asyncio.to_thread. Одна ДИ — файл .docx/.pdf, несколько — ZIP с путями
`<юрлицо>/<подразделение>/<файл>`. Ошибка: формы — текст сервиса (без значений данных),
конвертации — PDF_FAILED, прочее — INTERNAL_ERROR (в журнал — только тип исключения); задание
`failed`, автору — уведомление, очередь продолжается."""

import asyncio
import contextlib
import os
import shutil
import tempfile
import time
import uuid
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import Update, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.clock import today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import Job
from app.services import jd_build, jd_templates, jobs, pdf_convert, user_notifications
from app.services.pdf_convert import ConvertError

log = get_logger(__name__)

SOFFICE_BATCH = pdf_convert.SOFFICE_BATCH
IDLE_SECONDS = 3.0
CLEANUP_SECONDS = 3600.0
PDF_FAILED = "Не удалось сформировать PDF"
INTERNAL_ERROR = jobs.INTERNAL_ERROR
FAILED_TITLE = jobs.FAILED_TITLE

Convert = Callable[..., list[Path]]  # pdf_convert.convert(paths, outdir, timeout=...)
SessionFactory = async_sessionmaker[AsyncSession]


@dataclass(frozen=True)
class _Claimed:
    """Данные взятого задания (без ORM-объекта: сессия фиксируется много раз)."""

    id: uuid.UUID
    contour: str
    scope: dict[str, Any]
    fmt: str
    label: str
    author: uuid.UUID | None


def _this(job: _Claimed) -> Update:
    """Строка взятого задания: по id и контуру (ADR-08)."""
    return update(Job).where(Job.id == job.id, Job.contour == job.contour)


async def _progress(session: AsyncSession, job: _Claimed, **values: int) -> None:
    await session.execute(_this(job).values(**values))
    await session.commit()


def _render_to(batch: jd_build.PreparedBatch, index: int, target: Path) -> str:
    """DOCX index-й ДИ пакета в файл target; результат — путь в архиве."""
    path, data, _ = jd_build.render_document(batch, index)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return path


async def _render_docx(
    session: AsyncSession, job: _Claimed, batch: jd_build.PreparedBatch, work: Path
) -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    for i in range(len(batch.items)):
        disk = work / f"{i:05d}.docx"
        files.append((disk, await asyncio.to_thread(_render_to, batch, i, disk)))
        await _progress(session, job, done=i + 1)
    return files


async def _render_pdf(
    session: AsyncSession,
    job: _Claimed,
    batch: jd_build.PreparedBatch,
    work: Path,
    convert: Convert,
) -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    total = len(batch.items)
    for start in range(0, total, SOFFICE_BATCH):
        stop = min(total, start + SOFFICE_BATCH)
        pack = work / f"pack-{start:05d}"
        docs = []
        for i in range(start, stop):
            disk = pack / "docx" / f"{i:05d}.docx"
            docs.append((disk, await asyncio.to_thread(_render_to, batch, i, disk)))
        pdfs = await asyncio.to_thread(
            convert, [d for d, _ in docs], pack / "pdf", timeout=pdf_convert.SOFFICE_TIMEOUT
        )
        files.extend(
            (pdf, path.removesuffix(".docx") + ".pdf")
            for pdf, (_, path) in zip(pdfs, docs, strict=True)
        )
        await _progress(session, job, done=stop)
    return files


def _store(files: list[tuple[Path, str]], target: Path, single: bool) -> None:
    """Результат на том через временный файл: каталог 0700, файл 0600. single — сам файл,
    иначе ZIP с путями архива."""
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.unlink(missing_ok=True)  # остаток прерванной записи
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as fh:
        if single:
            with files[0][0].open("rb") as src:
                shutil.copyfileobj(src, fh)
        else:
            with zipfile.ZipFile(fh, "w", zipfile.ZIP_DEFLATED) as z:
                for disk, arcname in files:
                    z.write(disk, arcname)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, target)


async def _execute(session: AsyncSession, job: _Claimed, convert: Convert) -> None:
    positions = await jd_build.select_positions(session, job.contour, job.scope)
    template = await jd_templates.current(session, job.contour)
    batch = await jd_build.prepare_documents(session, job.contour, positions, template)
    total = len(batch.items)
    await _progress(session, job, total=total, done=0)
    with tempfile.TemporaryDirectory(prefix="jd-job-") as tmp:
        if job.fmt == "pdf":
            files = await _render_pdf(session, job, batch, Path(tmp), convert)
        else:
            files = await _render_docx(session, job, batch, Path(tmp))
        single = len(files) == 1
        name = (
            files[0][1].rsplit("/", 1)[-1] if single else f"ДИ_пакет_{today_local():%Y-%m-%d}.zip"
        )
        target = jobs.result_path(job.contour, job.id, name.rsplit(".", 1)[-1])
        await asyncio.to_thread(_store, files, target, single)
    without_link = sum(item.without_link for item in batch.items)
    finished = jobs.now()
    try:
        await session.execute(
            _this(job).values(
                status="done",
                done=total,
                summary={"without_link": without_link},
                result_name=name,
                error=None,
                finished_at=finished,
                expires_at=finished + jobs.RESULT_TTL,
            )
        )
        body = f"{job.label}, {job.fmt.upper()}"
        if without_link:
            body += f"; без связи: {without_link}"
        await user_notifications.notify(
            session,
            contour=job.contour,
            user_id=job.author,
            job_id=job.id,
            kind="job_done",
            title=f"ДИ сформированы: {total}",
            body=body,
        )
        await session.commit()
    except Exception:
        target.unlink(missing_ok=True)  # без записи в БД файл не нужен
        raise
    log.info("job_done", extra={"job_id": str(job.id), "total": total})


def _error_text(exc: Exception) -> str:
    """Текст ошибки задания для пользователя: только тексты сервиса, без данных."""
    if isinstance(exc, AppError):
        return exc.detail  # ошибка формы или выборки: название должности и причина словами
    if isinstance(exc, ConvertError):
        return PDF_FAILED
    return INTERNAL_ERROR


async def _fail(session: AsyncSession, job: _Claimed, error: str) -> None:
    await session.execute(
        _this(job).values(
            status="failed", error=error, result_name=None, finished_at=jobs.now(), expires_at=None
        )
    )
    await user_notifications.notify(
        session,
        contour=job.contour,
        user_id=job.author,
        job_id=job.id,
        kind="job_failed",
        title=FAILED_TITLE,
        body=error,
    )
    await session.commit()


async def _record_failure(session: AsyncSession, job: _Claimed, error: str) -> None:
    """`failed` с текстом ошибки. Текст не принят БД (например, NUL) — повтор один раз с
    INTERNAL_ERROR: иначе задание возвращалось бы в очередь бесконечно и держало её голову. Не
    удался и повтор (БД недоступна) — исключение выходит из run_once, serve вернёт задание в
    очередь."""
    try:
        await _fail(session, job, error)
    except Exception as exc:
        await session.rollback()
        log.warning(
            "job_fail_retry", extra={"job_id": str(job.id), "error_type": type(exc).__name__}
        )
        await _fail(session, job, INTERNAL_ERROR)


async def run_once(session_factory: SessionFactory, convert: Convert = pdf_convert.convert) -> bool:
    """Одно задание из очереди; False — очередь пуста."""
    async with session_factory() as session:
        row = await jobs.claim(session)
        if row is None:
            return False
        params = row.params or {}
        job = _Claimed(
            id=row.id,
            contour=row.contour,
            scope=dict(params.get("scope") or {}),
            fmt=str(params.get("format", "docx")),
            label=str(params.get("label", "")),
            author=row.created_by,
        )
        try:
            await _execute(session, job, convert)
        except Exception as exc:
            await session.rollback()
            log.warning(
                "job_failed", extra={"job_id": str(job.id), "error_type": type(exc).__name__}
            )
            await _record_failure(session, job, _error_text(exc))
    return True


async def cleanup(session: AsyncSession) -> int:
    """Результаты с истёкшим сроком хранения: файл удаляется (путь — только для расширений
    docx / pdf / zip, jobs.stored_path), result_name обнуляется."""
    rows = await session.execute(
        select(Job).where(Job.result_name.is_not(None), Job.expires_at < jobs.now())
    )
    removed = 0
    for job in rows.scalars():
        path = jobs.stored_path(job)
        if path is not None:
            await asyncio.to_thread(path.unlink, missing_ok=True)
        job.result_name = None
        removed += 1
    await session.commit()
    return removed


async def serve(
    session_factory: SessionFactory,
    *,
    stop: asyncio.Event | None = None,
    idle: float = IDLE_SECONDS,
    cleanup_every: float = CLEANUP_SECONDS,
) -> None:
    """Цикл обработчика до stop (по умолчанию — до завершения процесса)."""
    stop = stop or asyncio.Event()
    async with session_factory() as session:
        requeued = await jobs.requeue_running(session)
    log.info("jobs_worker_started", extra={"requeued": requeued})
    last_cleanup: float | None = None
    interrupted = False  # run_once упал: взятое задание могло остаться running
    while not stop.is_set():
        if last_cleanup is None or time.monotonic() - last_cleanup >= cleanup_every:
            try:
                async with session_factory() as session:
                    removed = await cleanup(session)
                last_cleanup = time.monotonic()
                log.info("jobs_cleanup", extra={"removed": removed})
            except Exception as exc:  # БД недоступна — повтор на следующем круге
                log.warning("jobs_cleanup_failed", extra={"error_type": type(exc).__name__})
        worked = False
        try:
            if interrupted:  # обработчик один: running между заданиями — сирота, заново
                async with session_factory() as session:
                    requeued = await jobs.requeue_running(session)
                interrupted = False
                log.info("jobs_requeued", extra={"requeued": requeued})
            worked = await run_once(session_factory)
        except Exception as exc:  # сбой БД вне задания или при отметке ошибки — пауза и повтор
            interrupted = True
            log.warning("jobs_worker_error", extra={"error_type": type(exc).__name__})
        if not worked:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), idle)
