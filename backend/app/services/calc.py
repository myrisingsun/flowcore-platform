import time
from decimal import Decimal
from typing import Any

from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import ensure_calc_available
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    BusinessUnit,
    CalcResultRow,
    CalcVersion,
    Driver,
    Position,
    Request,
    Setting,
    Subdivision,
    User,
)
from app.domain.calc import (
    CalcResult,
    DriverDef,
    ObjectParams,
    PositionDef,
    Totals,
    calculate,
)
from app.services.org_import import facts_of_import, latest_import_id
from app.services.requests import get_request, issue_dict, login_of, warnings_of

log = get_logger(__name__)


def _s(value: Decimal | None) -> str | None:
    return None if value is None else str(value)


def _dec(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


# ---------- снимок справочников (ADR-04) ----------


async def build_snapshot(
    session: AsyncSession, contour: str, params: dict[str, Any], facts: dict[str, int]
) -> dict[str, Any]:
    """Копия справочников контура на момент расчёта; числа — строками, чтобы не терять
    точность."""
    pos_rows = await session.execute(
        select(Position, Subdivision.name, BusinessUnit.name)
        .join(Subdivision, Subdivision.id == Position.subdivision_id)
        .join(BusinessUnit, BusinessUnit.id == Subdivision.business_unit_id)
        .where(Position.contour == contour, Position.is_active.is_(True))
        .order_by(Position.id)
    )
    positions = [
        {
            "key": p.key,
            "calc_type": p.calc_type,
            "driver_code": p.driver_code,
            "norm_input": _s(p.norm_input),
            "base_min": p.base_min,
            "business_unit": bu,
            "subdivision": sub,
            "department": p.department,
            "block": p.block or "",
            "name": p.name,
        }
        for p, sub, bu in pos_rows.all()
    ]
    drivers = [
        {"code": d.code, "base_value": _s(d.base_value)}
        for d in (
            await session.execute(
                select(Driver).where(Driver.contour == contour).order_by(Driver.code)
            )
        ).scalars()
    ]
    settings = {
        s.code: str(s.value)
        for s in (
            await session.execute(
                select(Setting).where(Setting.contour == contour).order_by(Setting.code)
            )
        ).scalars()
        if s.value is not None
    }
    return {
        "positions": positions,
        "drivers": drivers,
        "settings": settings,
        "facts": facts,
        "object": params,
    }


def run_snapshot(snapshot: dict[str, Any]) -> CalcResult:
    """Расчёт строго по снимку: то, что записано в версию, — то и посчитано."""
    positions = [
        PositionDef(
            key=p["key"],
            calc_type=p["calc_type"],
            driver_code=p["driver_code"],
            norm_input=_dec(p["norm_input"]),
            base_min=p["base_min"],
            business_unit=p["business_unit"],
            subdivision=p["subdivision"],
            department=p["department"],
            block=p["block"],
            name=p["name"],
        )
        for p in snapshot["positions"]
    ]
    drivers = [
        DriverDef(code=d["code"], base_value=_dec(d["base_value"])) for d in snapshot["drivers"]
    ]
    settings = {code: Decimal(v) for code, v in snapshot["settings"].items()}
    return calculate(
        positions,
        drivers,
        settings,
        snapshot["facts"],
        ObjectParams.from_mapping(snapshot["object"]),
    )


# ---------- итоги ----------


def totals_dict(t: Totals) -> dict[str, Any]:
    return {
        "fact": t.fact,
        "units_s0": t.units_s0,
        "units_s1": t.units_s1,
        "delta_units": t.delta_units,
        "fte_s0": str(t.fte_s0),
        "fte_s1": str(t.fte_s1),
        "delta_fte": str(t.delta_fte),
    }


def _result_rows(version_id: int, result: CalcResult) -> list[dict[str, Any]]:
    return [
        {
            "version_id": version_id,
            "position_key": r.key,
            "business_unit": r.business_unit,
            "subdivision": r.subdivision,
            "department": r.department,
            "block": r.block,
            "position": r.name,
            "fact": r.fact,
            "norm_applied": r.norm_applied,
            "norm_status": r.norm_status,
            "driver_code": r.driver_code,
            "driver_s0": r.driver_s0,
            "driver_s1": r.driver_s1,
            "fte_s0": r.fte_s0,
            "fte_s1": r.fte_s1,
            "units_s0": r.units_s0,
            "units_s1": r.units_s1,
            "delta_units": r.delta_units,
            "delta_fte": r.delta_fte,
        }
        for r in result.positions
    ]


# ---------- расчёт ----------


async def calculate_request(
    session: AsyncSession, user: User, contour: str, request_id: int
) -> dict[str, Any]:
    started = time.perf_counter()
    ensure_calc_available(contour)
    req = await get_request(session, contour, request_id)
    warnings = warnings_of(req.params)
    if warnings:
        raise AppError(
            422,
            "Расчёт невозможен: параметры объекта противоречивы. Исправьте значения и повторите.",
            extra={
                "errors": [{"field": f, "message": w.message} for w in warnings for f in w.fields],
                "warnings": [issue_dict(w) for w in warnings],
            },
        )
    import_id = await latest_import_id(session, contour)
    if import_id is None:
        raise AppError(
            409,
            "Нет ни одной загрузки оргструктуры: фактическая численность неизвестна. "
            "Загрузите оргструктуру и повторите расчёт.",
        )

    # блокировка запроса сериализует параллельные расчёты: version_no без гонок
    await session.execute(select(Request.id).where(Request.id == request_id).with_for_update())
    facts = await facts_of_import(session, import_id)
    snapshot = await build_snapshot(session, contour, req.params, facts)
    result = run_snapshot(snapshot)

    version_no = (
        await session.execute(
            select(func.coalesce(func.max(CalcVersion.version_no), 0)).where(
                CalcVersion.request_id == request_id
            )
        )
    ).scalar_one() + 1
    totals = {
        "total": totals_dict(result.total),
        "by_business_unit": [
            {"name": name, **totals_dict(t)} for name, t in result.by_business_unit.items()
        ],
    }
    version = CalcVersion(
        contour=contour,
        request_id=request_id,
        version_no=version_no,
        calculated_by=user.id,
        org_import_id=import_id,
        snapshot=snapshot,
        driver_values={
            code: {"s0": str(v.s0), "s1": str(v.s1)} for code, v in result.drivers.items()
        },
        totals=totals,
    )
    session.add(version)
    await session.flush()
    await session.execute(insert(CalcResultRow), _result_rows(version.id, result))
    await session.commit()
    log.info(
        "calculated",
        extra={
            "request_id": request_id,
            "version_no": version_no,
            "positions": len(result.positions),
            "duration_ms": round((time.perf_counter() - started) * 1000, 1),
        },
    )
    return await version_out(session, version)


# ---------- чтение ----------


async def version_out(session: AsyncSession, v: CalcVersion) -> dict[str, Any]:
    return {
        "id": v.id,
        "request_id": v.request_id,
        "version_no": v.version_no,
        "calculated_at": v.calculated_at,
        "calculated_by": await login_of(session, v.calculated_by),
        "org_import_id": v.org_import_id,
        "totals": v.totals["total"],
        "by_business_unit": v.totals["by_business_unit"],
    }


async def get_version(session: AsyncSession, contour: str, version_id: int) -> CalcVersion:
    v = await session.get(CalcVersion, version_id)
    if v is None or v.contour != contour:
        raise AppError(404, "Версия расчёта не найдена")
    return v


async def list_versions(
    session: AsyncSession, contour: str, request_id: int
) -> list[dict[str, Any]]:
    await get_request(session, contour, request_id)
    rows = await session.execute(
        select(CalcVersion)
        .where(CalcVersion.request_id == request_id)
        .order_by(CalcVersion.version_no.desc())
    )
    return [await version_out(session, v) for v in rows.scalars()]


_POSITION_COLUMNS = (
    "position_key",
    "business_unit",
    "subdivision",
    "department",
    "block",
    "position",
    "fact",
    "norm_applied",
    "norm_status",
    "driver_code",
    "driver_s0",
    "driver_s1",
    "fte_s0",
    "fte_s1",
    "units_s0",
    "units_s1",
    "delta_units",
    "delta_fte",
)


async def version_results(
    session: AsyncSession, contour: str, version_id: int, group_by: str
) -> list[dict[str, Any]]:
    await get_version(session, contour, version_id)
    R = CalcResultRow
    if group_by == "position":
        rows = await session.execute(
            select(*(getattr(R, c) for c in _POSITION_COLUMNS))
            .where(R.version_id == version_id)
            .order_by(R.id)
        )
        return [dict(r._mapping) for r in rows.all()]
    keys = [R.business_unit] + ([R.subdivision] if group_by == "subdivision" else [])
    rows = await session.execute(
        select(
            *keys,
            func.sum(R.fact).label("fact"),
            func.sum(R.units_s0).label("units_s0"),
            func.sum(R.units_s1).label("units_s1"),
            func.sum(R.delta_units).label("delta_units"),
            func.sum(R.fte_s0).label("fte_s0"),
            func.sum(R.fte_s1).label("fte_s1"),
            func.sum(R.delta_fte).label("delta_fte"),
        )
        .where(R.version_id == version_id)
        .group_by(*keys)
        .order_by(func.min(R.id))
    )
    out = [dict(r._mapping) for r in rows.all()]
    for row in out:
        row.setdefault("subdivision", None)
        for k in ("fact", "units_s0", "units_s1", "delta_units"):
            row[k] = int(row[k])
    return out
