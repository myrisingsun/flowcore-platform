"""Шаблон оргструктуры (ADR-20): последняя загрузка контура в формате импорта.

Файл загружается обратно без правок и даёт те же ключи, численность и связи: значения строк
пишутся как хранятся (департамент уже с подстановкой по умолчанию, блок None — пустая ячейка,
должность — как в файле), столбец «Матричное подчинение» — подпись должности по matrix_key.
Последний лист — «Как заполнять» (template_help).
Лист «Должности» — список подписей в порядке дерева органиграммы; на столбец «Матричное
подчинение» повешена проверка-список с мягкой ошибкой (можно вписать и своё значение).

ПДн: в файле ФИО, руководитель, почта и телефон — выгрузка только для admin, ответ no-store;
значения в логи не пишутся (только контур, пользователь и число строк)."""

import asyncio
import uuid
from datetime import date
from typing import Any

from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models import OrgImport, OrgRow
from app.domain.reference import block_key, position_label
from app.services.export import _new_workbook, _table, _workbook_bytes
from app.services.org_import import (
    LIST_SHEET,
    LIST_TITLE,
    SHEET,
    TEMPLATE_TITLES,
    latest_import_id,
)
from app.services.template_help import add_help_sheet

log = get_logger(__name__)

EXTRA_ROWS = 500  # строки под проверкой ниже последней строки данных (для новых строк)


def _file_name(structure_date: date | None) -> str:
    if structure_date is None:
        return "Оргструктура.xlsx"
    return f"Оргструктура-{structure_date:%d%m%Y}.xlsx"


def _tree_labels(rows: list[OrgRow]) -> list[str]:
    """Подписи должностей в порядке дерева органиграммы: департаменты, блоки и должности — по
    первому появлению в файле, должности слиты по (департамент, блок по block_key, название)."""
    tree: dict[str, dict[str, dict[str, str]]] = {}
    for r in rows:
        blocks = tree.setdefault(r.department, {})
        labels = blocks.setdefault(block_key(r.block), {})
        labels.setdefault(r.position_norm, position_label(r.department, r.block, r.position_norm))
    return [
        label for blocks in tree.values() for labels in blocks.values() for label in labels.values()
    ]


def _build(lines: list[list[Any]], labels: list[str]) -> bytes:
    """Книга шаблона (openpyxl, CPU) — вызывается из asyncio.to_thread: на десятках тысяч строк
    сборка и запись занимают секунды и не держат цикл событий (аудит безопасности спринта 30)."""
    wb, ws = _new_workbook(SHEET)
    _table(ws, [(title, None) for title in TEMPLATE_TITLES.values()], lines)
    if lines:
        _table(wb.create_sheet(LIST_SHEET), [(LIST_TITLE, None)], [[label] for label in labels])
        dv = DataValidation(
            type="list",
            formula1=f"'{LIST_SHEET}'!$A$2:$A${len(labels) + 1}",
            allow_blank=True,
            errorStyle="warning",  # своё значение допустимо: подпись не найдена — строка в отчёте
            showErrorMessage=True,
            errorTitle="Нет в списке",
            error="Такой должности нет на листе «Должности». Оставить значение?",
        )
        col = get_column_letter(list(TEMPLATE_TITLES).index("matrix") + 1)
        dv.add(f"{col}2:{col}{len(lines) + 1 + EXTRA_ROWS}")
        ws.add_data_validation(dv)
    add_help_sheet(wb, "org")
    return _workbook_bytes(wb)


async def template_xlsx(
    session: AsyncSession, contour: str, user_id: uuid.UUID | None = None
) -> tuple[bytes, str]:
    """(.xlsx, имя файла). Без загрузки — только шапка и «Как заполнять», без листа
    «Должности» и проверки."""
    import_id = await latest_import_id(session, contour)
    imp = await session.get(OrgImport, import_id) if import_id is not None else None
    rows: list[OrgRow] = []
    if imp is not None:
        found = await session.execute(
            select(OrgRow).where(OrgRow.import_id == imp.id).order_by(OrgRow.row_no)
        )
        rows = list(found.scalars())
    by_key: dict[str, OrgRow] = {}
    for r in rows:
        by_key.setdefault(r.key, r)

    def matrix_label(r: OrgRow) -> str | None:
        target = by_key.get(r.matrix_key) if r.matrix_key else None
        if target is None:
            return None
        return position_label(target.department, target.block, target.position_norm)

    def line(r: OrgRow) -> list[Any]:
        values = {
            "level": r.level,
            "department": r.department,
            "fio": r.fio,
            "position": r.position_raw,
            "block": r.block,
            "manager": r.manager_fio,
            "matrix": matrix_label(r),
            "legal_entity": r.legal_entity,
            "note": r.note,
            "email": r.email,
            "phone": r.phone,
        }
        return [values[field] for field in TEMPLATE_TITLES]

    # значения строк — в цикле событий (объекты ORM), книга openpyxl — в потоке
    data = await asyncio.to_thread(_build, [line(r) for r in rows], _tree_labels(rows))
    log.info(
        "org_template",
        extra={
            "contour": contour,
            "user_id": str(user_id) if user_id else None,
            "rows": len(rows),
        },
    )
    return data, _file_name(imp.structure_date if imp is not None else None)
