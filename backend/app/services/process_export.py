"""Выгрузка карты процессов в Excel (спринт 33, ADR-23) — в формате загрузки.

Лист «Бизнес-процессы»: 12 столбцов файла заказчика, затем «Нормативный срок исполнения»,
«Единица срока» (строгий список) и «Триггер»; строки — в порядке перечня (sort). Роль с ключом
— подпись должности «Должность — Блок — Департамент» (как ADR-20; ключ, которого уже нет
в оргструктуре, — подпись из частей ключа), роль без ключа — свой текст. Лист «Должности» —
подписи последней загрузки оргструктуры в порядке дерева, на столбцы ролей — проверка-список
с мягкой ошибкой. Лист «Входы и выходы» (спринт 35, ADR-25) — связи контура, есть всегда
(без связей — только шапка): «Код связи» — id, столбцы «… — название» — справочные. Столбцы
номеров процессов на всех листах — в текстовом формате (столбец целиком). Лист «Контрольные
точки» (спринт 38, ADR-28) — привязки точек к процессам, есть всегда: «Вид» — строгий список,
«Ответственная должность» — подпись должности. Лист «Условия» (спринт 39, ADR-29) — справочник
условий, строка на значение, есть всегда; столбец «Условия» — на листах «Бизнес-процессы»
и «Входы и выходы». Столбец «Этапы» (спринт 56, ADR-45) — последний на листе «Бизнес-процессы»:
номера этапов «2; 4–5» в текстовом формате. Лист «Роли» (спринт 57, ADR-46) — кто исполняет,
участвует и информируется, строка на должность, есть всегда; владелец — только в своём столбце
листа «Бизнес-процессы». Последний лист — «Как заполнять» (template_help).
Сценарии не выгружаются. Файл, загруженный обратно без
правок, не меняет карту, связи, привязки, условия, этапы и роли процессов.

Тексты пишутся с защитой от formula injection (export.write_text). Роли и свободные тексты
могут содержать ФИО (ADR-12): выгрузка — всем ролям, как PDF карты; ответ no-store; в лог —
только контур, пользователь и число строк, связей и привязок.
"""

import asyncio
import uuid
from datetime import date
from typing import Any

from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.logging import get_logger
from app.db.models import OrgRow, Process
from app.services import (
    control_points,
    process_conditions,
    process_flows,
    process_role_sets,
    process_stages,
)
from app.services.export import _new_workbook, _table, _workbook_bytes, text_column
from app.services.org_import import LIST_SHEET, LIST_TITLE, latest_import_id
from app.services.org_template import EXTRA_ROWS, _tree_labels
from app.services.process_import import SHEET, TITLES, UNITS, list_processes
from app.services.process_roles import ROLES, key_field, key_label, merged_positions
from app.services.template_help import add_help_sheet

log = get_logger(__name__)


def file_name(day: date) -> str:
    return f"Карта_процессов-{day:%d%m%Y}.xlsx"


def _column(field: str) -> str:
    return str(get_column_letter(list(TITLES).index(field) + 1))


def _build(
    lines: list[list[Any]],
    labels: list[str],
    flows: list[list[Any]],
    points: list[list[Any]],
    conditions: list[list[Any]],
    process_roles: list[list[Any]],
) -> bytes:
    """Книга (openpyxl, CPU) — из asyncio.to_thread."""
    wb, ws = _new_workbook(SHEET)
    titles = [*TITLES.values(), process_conditions.COLUMN, process_stages.COLUMN]
    _table(ws, [(title, None) for title in titles], lines)
    last = len(lines) + 1 + EXTRA_ROWS
    units = DataValidation(
        type="list",
        formula1='"' + ",".join(UNITS.values()) + '"',
        allow_blank=True,
        showErrorMessage=True,  # строгий список: другое значение Excel не примет
        errorTitle="Нет в списке",
        error="Единица срока — календарные дни, рабочие дни или часы",
    )
    col = _column("duration_unit")
    units.add(f"{col}2:{col}{last}")
    ws.add_data_validation(units)
    text_column(ws, list(TITLES).index("number") + 1, len(lines))
    text_column(ws, len(titles), len(lines))
    fs = wb.create_sheet(process_flows.SHEET)
    _table(fs, [(title, None) for title in process_flows.TITLES.values()], flows)
    for fld in ("source_number", "target_number"):
        text_column(fs, list(process_flows.TITLES).index(fld) + 1, len(flows))
    ps = wb.create_sheet(control_points.SHEET)
    _table(ps, [(title, None) for title in control_points.TITLES.values()], points)
    text_column(ps, list(control_points.TITLES).index("process_number") + 1, len(points))
    kinds = DataValidation(
        type="list",
        formula1='"' + ",".join(control_points.KINDS.values()) + '"',
        allow_blank=True,
        showErrorMessage=True,
        errorTitle="Нет в списке",
        error="Вид точки — веха, контроль или решение",
    )
    col = get_column_letter(list(control_points.TITLES).index("kind") + 1)
    kinds.add(f"{col}2:{col}{len(points) + 1 + EXTRA_ROWS}")
    ps.add_data_validation(kinds)
    cs = wb.create_sheet(process_conditions.SHEET)
    _table(cs, [(title, None) for title in process_conditions.TITLES.values()], conditions)
    rs = wb.create_sheet(process_role_sets.SHEET)
    _table(rs, [(title, None) for title in process_role_sets.TITLES.values()], process_roles)
    role_titles = list(process_role_sets.TITLES)
    text_column(rs, role_titles.index("process_number") + 1, len(process_roles))
    role_last = len(process_roles) + 1 + EXTRA_ROWS
    codes = DataValidation(
        type="list",
        formula1='"' + ",".join(process_role_sets.LABELS.values()) + '"',
        allow_blank=True,
        showErrorMessage=True,
        errorTitle="Нет в списке",
        error="Роль — исполняет, участвует или информируется. Владелец — на листе "
        "«Бизнес-процессы»",
    )
    col = get_column_letter(role_titles.index("role") + 1)
    codes.add(f"{col}2:{col}{role_last}")
    rs.add_data_validation(codes)
    if labels:
        _table(wb.create_sheet(LIST_SHEET), [(LIST_TITLE, None)], [[label] for label in labels])
        roles = DataValidation(
            type="list",
            formula1=f"'{LIST_SHEET}'!$A$2:$A${len(labels) + 1}",
            allow_blank=True,
            errorStyle="warning",  # своё значение допустимо: роль останется текстом без должности
            showErrorMessage=True,
            errorTitle="Нет в списке",
            error="Такой должности нет на листе «Должности». Оставить значение?",
        )
        for role in ROLES:
            col = _column(role)
            roles.add(f"{col}2:{col}{last}")
        ws.add_data_validation(roles)
        positions = DataValidation(
            type="list",
            formula1=f"'{LIST_SHEET}'!$A$2:$A${len(labels) + 1}",
            allow_blank=True,
            errorStyle="warning",  # пропавшая из оргструктуры должность в строке допустима
            showErrorMessage=True,
            errorTitle="Нет в списке",
            error="Такой должности нет на листе «Должности». Новую роль с ней загрузка не примет. "
            "Оставить значение?",
        )
        col = get_column_letter(role_titles.index("position") + 1)
        positions.add(f"{col}2:{col}{role_last}")
        rs.add_data_validation(positions)
    add_help_sheet(wb, "processes")
    return _workbook_bytes(wb)


async def processes_xlsx(
    session: AsyncSession, contour: str, user_id: uuid.UUID | None = None
) -> tuple[bytes, str]:
    """(.xlsx, имя файла «Карта_процессов-ДДММГГГГ.xlsx» по сегодняшней дате сервиса)."""
    rows = await list_processes(session, contour)
    keys = {k for p in rows for r in ROLES if (k := getattr(p, key_field(r)))}
    positions = await merged_positions(session, contour, keys)

    def role(p: Process, name: str) -> str | None:
        key = getattr(p, key_field(name))
        text: str | None = getattr(p, name)
        return (key_label(key, positions) or text) if key else text

    def line(p: Process) -> list[Any]:
        values = {
            **{f: getattr(p, f) for f in TITLES if f not in ROLES},
            **{r: role(p, r) for r in ROLES},
            "duration_unit": UNITS[p.duration_unit] if p.duration_value is not None else None,
        }
        return [*(values[f] for f in TITLES), cells.get(p.number), stages.get(p.number)]

    cells = await process_conditions.process_cells(session, contour)
    stages = await process_stages.process_cells(session, contour)
    import_id = await latest_import_id(session, contour)
    org: list[OrgRow] = []
    if import_id is not None:
        found = await session.execute(
            select(OrgRow).where(OrgRow.import_id == import_id).order_by(OrgRow.row_no)
        )
        org = list(found.scalars())
    names = {p.number: p.name for p in rows}
    flows = await process_flows.sheet_lines(session, contour, names)
    points = await control_points.sheet_lines(session, contour, names)
    conditions = await process_conditions.sheet_lines(session, contour)
    process_roles = await process_role_sets.sheet_lines(session, contour, names)
    data = await asyncio.to_thread(
        _build,
        [line(p) for p in rows],
        _tree_labels(org),
        flows,
        points,
        conditions,
        process_roles,
    )
    log.info(
        "process_export",
        extra={
            "contour": contour,
            "user_id": str(user_id) if user_id else None,
            "rows": len(rows),
            "flows": len(flows),
            "control_points": len(points),
            "condition_values": len(conditions),
            "process_roles": len(process_roles),
        },
    )
    return data, file_name(today_local())
