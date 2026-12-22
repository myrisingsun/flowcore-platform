"""Состояние заполнения контура (спринт 54): какие шаги выполнены, сколько записей и когда
их загружали или меняли. Только счётчики, даты и коды параметров — без названий и ФИО.
По одному запросу на шаг, каждый — по своему контуру."""

from datetime import datetime
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import calc_available
from app.db.models import (
    CalcVersion,
    ChangeLog,
    FmImport,
    FmRow,
    ItSystem,
    LegalImport,
    LegalPosition,
    OrgImport,
    Process,
    ProcessImport,
    Setting,
)
from app.db.risk_models import Risk, RiskImport
from app.services.params import params_schema

# порядок шагов контура; fm, settings и request — только там, где есть методика расчёта
STEPS = ("org", "processes", "fm", "it_systems", "legal", "risks", "settings", "request")
CALC_STEPS = {"fm", "settings", "request"}
REQUIRED = {"org", "processes", "settings", "request"}


def _statement(step: str, contour: str) -> Select[int, datetime]:
    """(число записей, дата последней загрузки или изменения) шага."""
    if step == "org":  # действует последняя загрузка
        return (
            select(OrgImport.rows_count, OrgImport.created_at)
            .where(OrgImport.contour == contour)
            .order_by(OrgImport.id.desc())
            .limit(1)
        )
    if step == "processes":
        loaded = select(func.max(ProcessImport.created_at)).where(ProcessImport.contour == contour)
        # у процесса нет даты правки — она в журнале
        edited = select(func.max(ChangeLog.ts)).where(
            ChangeLog.contour == contour, ChangeLog.entity == "process"
        )
        return select(
            func.count(), func.greatest(loaded.scalar_subquery(), edited.scalar_subquery())
        ).where(Process.contour == contour)
    if step == "fm":  # загрузки дополняют друг друга: строка матрицы — это «№ п/п»
        return (
            select(func.count(FmRow.n.distinct()), func.max(FmImport.created_at))
            .join(FmImport, FmImport.id == FmRow.import_id)
            .where(FmImport.contour == contour)
        )
    if step == "it_systems":
        return select(func.count(), func.max(ItSystem.updated_at)).where(
            ItSystem.contour == contour, ItSystem.is_active
        )
    if step == "legal":
        loaded = select(func.max(LegalImport.created_at)).where(LegalImport.contour == contour)
        return select(
            func.count(),
            func.greatest(func.max(LegalPosition.updated_at), loaded.scalar_subquery()),
        ).where(LegalPosition.contour == contour, LegalPosition.is_active)
    if step == "risks":  # удаление мягкое: удалённых в реестре нет
        loaded = select(func.max(RiskImport.created_at)).where(RiskImport.contour == contour)
        return select(
            func.count(), func.greatest(func.max(Risk.updated_at), loaded.scalar_subquery())
        ).where(Risk.contour == contour, Risk.deleted_at.is_(None))
    if step == "request":
        return select(func.count(), func.max(CalcVersion.calculated_at)).where(
            CalcVersion.contour == contour
        )
    raise ValueError(f"Неизвестный шаг: {step}")


async def _settings(session: AsyncSession, contour: str) -> dict[str, Any]:
    """Выполнен, когда заданы все параметры портфеля; ноль — тоже значение."""
    rows = await session.execute(
        select(Setting.code, Setting.updated_at).where(
            Setting.contour == contour, Setting.value.is_not(None)
        )
    )
    updated = {code: at for code, at in rows}
    codes = [p["code"] for p in params_schema()["portfolio_params"]]
    missing = [c for c in codes if c not in updated]
    return {
        "done": not missing,
        "count": len(codes) - len(missing),
        "updated_at": max(updated.values(), default=None),
        "missing": missing,
    }


async def _step(session: AsyncSession, contour: str, step: str) -> dict[str, Any]:
    if step == "settings":
        return await _settings(session, contour)
    row = (await session.execute(_statement(step, contour))).one_or_none()
    count, updated_at = row if row is not None else (0, None)
    return {
        "done": count > 0,
        "count": count,
        "updated_at": updated_at if count else None,
        "missing": [],
    }


async def readiness(session: AsyncSession, contour: str) -> dict[str, Any]:
    steps = [s for s in STEPS if s not in CALC_STEPS or calc_available(contour)]
    return {
        "contour": contour,
        "steps": [
            {"id": s, "required": s in REQUIRED, **await _step(session, contour, s)} for s in steps
        ],
    }
