"""Зрелость процессов: оценки с историей (process_assessments) и оси паутинки.

Всё — в текущем контуре. Участвуют только оценки номеров из текущего перечня процессов:
оценки удалённых при импорте номеров хранятся, но не видны, пока номер не вернётся.
Определение среднего и покрытия — app.domain.maturity.
"""

from collections.abc import Callable, Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models import ChangeLog, Process, ProcessAssessment, User
from app.domain.maturity import LEVELS, TOP_AXIS_DEPTH, coverage, subtree
from app.services.process_import import contour_lock, get_process

log = get_logger(__name__)

ENTITY = "process_maturity"


def levels_out() -> list[dict[str, Any]]:
    return [{"level": k, "name": v} for k, v in LEVELS.items()]


async def current_levels(session: AsyncSession, contour: str) -> dict[str, int]:
    """Номер -> текущий (последний) уровень по всем оценкам контура."""
    rows = await session.execute(
        select(ProcessAssessment.process_number, ProcessAssessment.level)
        .where(ProcessAssessment.contour == contour)
        .ext(distinct_on(ProcessAssessment.process_number))
        .order_by(
            ProcessAssessment.process_number,
            ProcessAssessment.assessed_at.desc(),
            ProcessAssessment.id.desc(),
        )
    )
    return {n: lvl for n, lvl in rows.all()}


def _out(a: ProcessAssessment, login: str | None) -> dict[str, Any]:
    return {
        "number": a.process_number,
        "level": a.level,
        "level_name": LEVELS[a.level],
        "comment": a.comment,
        "assessed_by": login,
        "assessed_at": a.assessed_at,
    }


async def _history_rows(
    session: AsyncSession, contour: str, number: str
) -> list[tuple[ProcessAssessment, str | None]]:
    rows = await session.execute(
        select(ProcessAssessment, User.login)
        .join(User, User.id == ProcessAssessment.assessed_by, isouter=True)
        .where(ProcessAssessment.contour == contour, ProcessAssessment.process_number == number)
        .order_by(ProcessAssessment.assessed_at.desc(), ProcessAssessment.id.desc())
    )
    return [(a, login) for a, login in rows.all()]


async def assess(
    session: AsyncSession, contour: str, number: str, level: int, comment: str | None, user: User
) -> dict[str, Any]:
    # блокировка перечня контура: оценка не пишется в процесс, удаляемый в этот момент
    await contour_lock(session, contour)
    process = await get_process(session, contour, number)  # 404, если номера нет в перечне
    prev = await session.execute(
        select(ProcessAssessment.level)
        .where(
            ProcessAssessment.contour == contour,
            ProcessAssessment.process_number == process.number,
        )
        .order_by(ProcessAssessment.assessed_at.desc(), ProcessAssessment.id.desc())
        .limit(1)
    )
    old = prev.scalar_one_or_none()
    comment = (comment or "").strip() or None
    a = ProcessAssessment(
        contour=contour,
        process_number=process.number,
        level=level,
        comment=comment,
        assessed_by=user.id,
    )
    session.add(a)
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user.id,
            entity=ENTITY,
            entity_key=process.number,
            field="level",
            old_value=None if old is None else str(old),
            new_value=str(level),
            comment=comment,
        )
    )
    await session.commit()
    await session.refresh(a)
    log.info(
        "process_maturity_assessed",
        extra={"contour": contour, "number": process.number, "level": level},
    )
    return _out(a, user.login)


async def history(session: AsyncSession, contour: str, number: str) -> list[dict[str, Any]]:
    process = await get_process(session, contour, number)
    return [_out(a, login) for a, login in await _history_rows(session, contour, process.number)]


async def subtree_axes(
    session: AsyncSession,
    contour: str,
    parent: str | None,
    levels: Mapping[str, int],
    extra: Callable[[list[str]], dict[str, Any]] | None = None,
    overall_extra: Callable[[list[str]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Оси паутинки по текущим уровням levels (номер -> уровень): без parent — процессы
    1-го уровня (1.1 … 3.8), с parent — его непосредственные дети. Значения —
    app.domain.maturity.coverage по поддереву оси; extra(поддерево) — доп. поля оси,
    overall_extra(область паутинки) — доп. поля итога.
    Общая для зрелости процессов и ИТ-зрелости."""
    procs = list(
        (
            await session.execute(
                select(Process).where(Process.contour == contour).order_by(Process.sort)
            )
        ).scalars()
    )
    numbers = [p.number for p in procs]
    parent_out: dict[str, str] | None = None
    if parent is None:
        axis_procs = [p for p in procs if p.depth == TOP_AXIS_DEPTH]
        scope: list[str] = []
    else:
        root = await get_process(session, contour, parent)
        parent_out = {"number": root.number, "name": root.name}
        axis_procs = [p for p in procs if p.parent_number == root.number]
        scope = [root.number]
    out_axes = []
    for p in axis_procs:
        members = subtree(numbers, p.number)
        scope += members
        c = coverage(members, levels)
        out_axes.append(
            {
                "number": p.number,
                "name": p.name,
                "map_code": p.map_code,
                "own_level": levels.get(p.number),
                "avg": c.avg,
                "assessed": c.assessed,
                "total": c.total,
                **(extra(members) if extra else {}),
            }
        )
    total = coverage(scope, levels)
    return {
        "parent": parent_out,
        "axes": out_axes,
        "overall": {
            "avg": total.avg,
            "assessed": total.assessed,
            "total": total.total,
            **(overall_extra(scope) if overall_extra else {}),
        },
    }


async def axes(session: AsyncSession, contour: str, parent: str | None) -> dict[str, Any]:
    """Оси паутинки зрелости процессов (CMMI 0–5)."""
    return await subtree_axes(session, contour, parent, await current_levels(session, contour))
