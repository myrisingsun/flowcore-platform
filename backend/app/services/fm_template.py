"""Шаблон функциональной матрицы (спринт 54, ADR-43).

Строка матрицы связана с должностью только номером «№ п/п» (positions.fm_row_n), поэтому
шаблон содержит номера и должности контура. Матрица загружена — её строки: для каждого номера
— из последней загрузки, где он есть (как в карточке должности). Номеров в контуре нет (УК) —
только шапка. В лог — контур, пользователь и число строк."""

import asyncio
import uuid
from typing import Any

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models import Driver, FmImport, FmRow, Position
from app.services.export import _new_workbook, _table, _workbook_bytes
from app.services.fm_import import SHEET, TEMPLATE_TITLES
from app.services.template_help import add_help_sheet

log = get_logger(__name__)

TEMPLATE_NAME = "Шаблон_Функциональная_матрица.xlsx"
FIXED = "Фиксированная численность"  # «Драйвер численности» должности без драйвера


def _build(lines: list[list[Any]]) -> bytes:
    """Книга (openpyxl, CPU) — из asyncio.to_thread."""
    wb, ws = _new_workbook(SHEET)
    _table(ws, [(title, None) for title in TEMPLATE_TITLES.values()], lines)
    add_help_sheet(wb, "fm")
    return _workbook_bytes(wb)


async def _loaded_lines(session: AsyncSession, contour: str) -> list[list[Any]]:
    latest = (
        select(FmRow.n, func.max(FmRow.import_id).label("import_id"))
        .join(FmImport, FmImport.id == FmRow.import_id)
        .where(FmImport.contour == contour)
        .group_by(FmRow.n)
        .subquery()
    )
    rows = await session.execute(
        select(FmRow)
        .join(latest, and_(latest.c.n == FmRow.n, latest.c.import_id == FmRow.import_id))
        .order_by(FmRow.n, FmRow.id)
    )
    return [[getattr(r, field) for field in TEMPLATE_TITLES] for r in rows.scalars()]


async def _position_lines(session: AsyncSession, contour: str) -> list[list[Any]]:
    """Строка на номер: должности с этим номером и их драйверы — через «;»."""
    rows = await session.execute(
        select(Position.fm_row_n, Position.name, Driver.name)
        .outerjoin(
            Driver, and_(Driver.contour == Position.contour, Driver.code == Position.driver_code)
        )
        .where(Position.contour == contour, Position.fm_row_n.is_not(None))
        .order_by(Position.fm_row_n, Position.id)
    )
    names: dict[int, dict[str, None]] = {}  # словари — уникальные значения по порядку
    drivers: dict[int, dict[str, None]] = {}
    for n, name, driver in rows.all():
        names.setdefault(n, {})[name] = None
        drivers.setdefault(n, {})[driver or FIXED] = None
    lines = []
    for n in names:
        values = {
            "n": n,
            "head_position": "; ".join(names[n]),
            "driver_text": "; ".join(drivers[n]),
        }
        lines.append([values.get(field) for field in TEMPLATE_TITLES])
    return lines


async def template_xlsx(
    session: AsyncSession, contour: str, user_id: uuid.UUID | None = None
) -> tuple[bytes, str]:
    """(.xlsx, имя файла)."""
    lines = await _loaded_lines(session, contour) or await _position_lines(session, contour)
    data = await asyncio.to_thread(_build, lines)
    log.info(
        "fm_template",
        extra={
            "contour": contour,
            "user_id": str(user_id) if user_id else None,
            "rows": len(lines),
        },
    )
    return data, TEMPLATE_NAME
