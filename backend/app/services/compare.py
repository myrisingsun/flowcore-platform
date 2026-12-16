from decimal import Decimal
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db.models import CalcVersion, Request
from app.services.calc import get_version, version_results

METRICS = ("fact", "units_s0", "units_s1", "delta_units", "fte_s0", "fte_s1", "delta_fte")
DECIMAL_METRICS = ("fte_s0", "fte_s1", "delta_fte")
DIFF_METRICS = ("units_s1", "delta_units", "fte_s1", "delta_fte")


def _key(row: dict[str, Any], group_by: str) -> str:
    if group_by == "position":
        return str(row["position_key"])
    if group_by == "subdivision":
        return f"{row['business_unit']}|{row['subdivision']}"
    return str(row["business_unit"])


def _side(row: dict[str, Any] | None) -> dict[str, Any] | None:
    return None if row is None else {m: row[m] for m in METRICS}


def _diff(left: dict[str, Any] | None, right: dict[str, Any] | None) -> dict[str, Any]:
    """right - left; отсутствующая сторона считается нулём."""
    return {m: (right[m] if right else 0) - (left[m] if left else 0) for m in DIFF_METRICS}


def _sum(sides: list[dict[str, Any] | None]) -> dict[str, Any]:
    present = [s for s in sides if s is not None]
    out: dict[str, Any] = {}
    for m in METRICS:
        total = sum((Decimal(s[m]) for s in present), Decimal(0))
        out[m] = total if m in DECIMAL_METRICS else int(total)
    return out


async def _header(session: AsyncSession, version: CalcVersion) -> dict[str, Any]:
    req = (
        await session.execute(
            select(Request.number, Request.object_name).where(Request.id == version.request_id)
        )
    ).one()
    return {
        "version_id": version.id,
        "request_number": req.number,
        "version_no": version.version_no,
        "object_name": req.object_name,
    }


async def _check_same_contour(session: AsyncSession, left_id: int, right_id: int) -> None:
    """Сравнение — только в пределах одного контура (ADR-08)."""
    rows = await session.execute(
        select(CalcVersion.contour).where(CalcVersion.id.in_((left_id, right_id)))
    )
    if len(set(rows.scalars())) > 1:
        raise AppError(422, "Сравнивать можно только версии одного контура")


async def compare_versions(
    session: AsyncSession, contour: str, left_id: int, right_id: int, group_by: str
) -> dict[str, Any]:
    await _check_same_contour(session, left_id, right_id)
    lv = await get_version(session, contour, left_id)
    rv = await get_version(session, contour, right_id)
    left_rows = await version_results(session, contour, left_id, group_by)
    right_rows = await version_results(session, contour, right_id, group_by)
    left = {_key(r, group_by): r for r in left_rows}
    right = {_key(r, group_by): r for r in right_rows}
    keys = list(left) + [k for k in right if k not in left]  # порядок: слева, затем только справа
    rows: list[dict[str, Any]] = []
    for k in keys:
        l_row, r_row = left.get(k), right.get(k)
        src = cast(dict[str, Any], l_row or r_row)
        ls, rs = _side(l_row), _side(r_row)
        rows.append(
            {
                "key": k,
                "business_unit": src["business_unit"],
                "subdivision": src["subdivision"] if group_by != "bu" else None,
                "position": src["position"] if group_by == "position" else None,
                "presence": "both" if l_row and r_row else ("left_only" if l_row else "right_only"),
                "left": ls,
                "right": rs,
                "diff": _diff(ls, rs),
            }
        )
    total_l = _sum([r["left"] for r in rows])
    total_r = _sum([r["right"] for r in rows])
    return {
        "left": await _header(session, lv),
        "right": await _header(session, rv),
        "rows": rows,
        "totals": {"left": total_l, "right": total_r, "diff": _diff(total_l, total_r)},
    }
