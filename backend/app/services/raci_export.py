"""Выгрузка матрицы RACI в Excel (спринты 61, 64 и 65, ADR-48, ADR-49): состав строк
и столбцов — как на экране при том же уровне, сценарии, участниках и флажках. Расчёт —
domain.raci, здесь чтение и книга.

Лист: название, организация и контур, уровень, строки, участники, сценарий и дата; шапка — блок,
направление (по уровню) и сам столбец; столбцы участников бывают разной глубины (спринт 64):
название узла выше последней строки шапки объединено вниз до неё; закреплены шапка и столбец
«Процесс» (под названием — пометка «A вне структуры»); под процессами — итоги по буквам, ниже —
расшифровка. Ячейка без роли — пустая.

Строки «по этапам» и «этапы и гейты» (спринт 65): заголовок этапа, его процессы, гейт и документы.
Заголовок — текст в закреплённом столбце и заливка на всю ширину, без объединения: оно пересекло
бы границу закрепления.

ПДн: на уровне «Должность» — ФИО сотрудников (ADR-07), названия процессов — свободные тексты:
выгрузка — всем ролям контура, ответ no-store. Имя файла — контур и дата; в лог — контур,
пользователь, коды уровня и строк, id этапа и счётчики, участники — только числом. Тексты —
с защитой от formula injection."""

import asyncio
import textwrap
import uuid
from collections.abc import Iterable, Mapping, Sequence
from copy import copy
from datetime import date
from itertools import groupby
from typing import Any

from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import Contour
from app.domain.process_stages import format_cell
from app.domain.raci import (
    WITHOUT_STAGE,
    Column,
    Document,
    Gate,
    Level,
    Matrix,
    Row,
    RowsMode,
    Stage,
    inapplicable,
    raci_matrix,
)
from app.services import orgchart, process_conditions, process_role_sets, process_stages
from app.services.export import (
    _BOLD,
    _FONT,
    _HEAD_FILL,
    StyleCache,
    _new_workbook,
    _put,
    _style_head,
    _workbook_bytes,
    write_text,
)
from app.services.process_import import list_processes

log = get_logger(__name__)

SHEET = "Матрица RACI"
LEVELS: dict[Level, str] = {"block": "Блок", "direction": "Направление", "position": "Должность"}
WORDS = {"A": "владеет", "R": "исполняет", "C": "участвует", "I": "информируется"}
# подписи — те же, что в PDF матрицы (captions.ts, ProcessModelPage.tsx)
NO_SCENARIO = "Сценарий не выбран"
NOT_SHOWN = "недействующие процессы не показаны"
ROWS: dict[RowsMode, str] = {"stages": "по этапам", "gates": "этапы и гейты"}
NO_DOCUMENTS = "обязательных документов нет"
SCENARIO_OR_VALUES = "Укажите сценарий или значения условий, не вместе"
FIRST = 3  # первый столбец структуры: перед ним «Процесс» и «Этапы»
HEAD_ROW = 4  # первая строка шапки
COLUMN_WIDTH = 20  # ширина столбца структуры, знаков
MAX_HEIGHT = 409  # предел высоты строки в Excel, пунктов


def file_name(contour_name: str, day: date) -> str:
    return f"Матрица_RACI-{'_'.join(contour_name.split())}-{day:%d%m%Y}.xlsx"


def _head(ws: Worksheet, row: int, column: int, value: str) -> None:
    cell = ws.cell(row=row, column=column)
    write_text(cell, value)
    _style_head(cell)


def _height(texts: Iterable[tuple[str, int]]) -> float:
    """Высота строки шапки по самому длинному тексту; (текст, сколько столбцов он занимает).
    Жирный Arial 10 шире знака, в котором Excel меряет столбец: в расчёт идёт 0,8 ширины."""
    lines = max(
        sum(
            len(textwrap.wrap(part, int(COLUMN_WIDTH * span * 0.8), break_on_hyphens=False)) or 1
            for part in text.split("\n")
        )
        for text, span in texts
    )
    return min(lines * 13.5 + 4, MAX_HEIGHT)


def _title(column: Column) -> str:
    return f"{column.name}\n{column.person}" if column.person else column.name


def _stages(process: Row) -> str | int | None:
    """Один этап — числом, иначе Excel пометит его как «число в виде текста»; «2; 4–5» — текст."""
    if len(process.stages) == 1 and process.stages[0][0] == process.stages[0][1]:
        return process.stages[0][0]
    return format_cell(process.stages)


def _process_title(process: Row) -> str:
    name = f"{process.code} · {process.name}"
    return f"{name}\n{process.mark}" if process.mark else name


def _gate_title(gate: Gate) -> str:
    who = f"решает: {gate.decided_by}" if gate.decided_by else "кто решает, не указано"
    return f"{gate.code} {gate.name} — {who}"


def _document_title(document: Document) -> str:
    source = (document.code, document.process, document.note, document.mark)
    return f"{document.name}\n{' · '.join(x for x in source if x)}"


def _merge(ws: Worksheet, top: int, left: int, bottom: int, right: int) -> None:
    if (top, left) != (bottom, right):
        ws.merge_cells(start_row=top, start_column=left, end_row=bottom, end_column=right)


def _empty_note(
    matrix: Matrix,
    has_structure: bool,
    has_processes: bool,
    applicable: int,
    participants: int,
    stage: Stage,
    has_stages: bool,
) -> str | None:
    """applicable — процессы, применимые в сценарии; participants — сколько выбрано."""
    if not has_processes:
        return "В перечне нет процессов"
    if not applicable:
        return "В этом сценарии нет применимых процессов"
    if not has_structure:
        return "Оргструктура не загружена: столбцов нет"
    if participants and matrix.unknown == participants:
        return "Участники не найдены в оргструктуре: столбцов и строк нет"
    if stage is not None and not (matrix.rows or matrix.hidden_rows):
        return "Процессов без этапа нет" if stage == "none" else "На этом этапе нет процессов"
    documents = any(g.gate and g.gate.documents for g in matrix.groups)
    if participants and not ((matrix.rows or documents) and matrix.columns):
        return "У выбранных участников нет ролей в этих процессах"
    if not matrix.columns:
        return "У этих процессов нет ролей в оргструктуре"
    return None if has_stages else "Этапы не заведены"


def _build(matrix: Matrix, title: Sequence[str], note: str | None) -> bytes:
    """Книга (openpyxl, CPU) — из asyncio.to_thread. title — строки над таблицей."""
    wb, ws = _new_workbook(SHEET)
    for row, text in enumerate(title, 1):
        cell = ws.cell(row=row, column=1)
        write_text(cell, text)
        cell.font = _BOLD if row == 1 else _FONT

    # шапка: строка на каждый уровень выше столбца, одинаковые узлы подряд объединены. Столбцы
    # участников бывают разной глубины: узел выше последней строки занимает её до низа шапки
    above = max((len(c.path) for c in matrix.columns), default=0)
    last = HEAD_ROW + above
    for column, text in ((1, "Процесс"), (2, "Этапы")):
        _head(ws, HEAD_ROW, column, text)
        _merge(ws, HEAD_ROW, column, last, column)
    columns = list(enumerate(matrix.columns, FIRST))
    heights: list[float] = []
    for depth in range(above):
        texts: list[tuple[str, int]] = []
        # у самого блока полосы нет, поэтому с полосой «блок» над его должностью он не сливается
        for has_band, group in groupby(
            columns, key=lambda c: len(c[1].path) > depth and c[1].id[: depth + 1]
        ):
            if not has_band:
                continue
            nodes = list(group)
            _head(ws, HEAD_ROW + depth, nodes[0][0], nodes[0][1].path[depth])
            _merge(ws, HEAD_ROW + depth, nodes[0][0], HEAD_ROW + depth, nodes[-1][0])
            texts.append((nodes[0][1].path[depth], len(nodes)))
        heights.append(_height(texts))
        ws.row_dimensions[HEAD_ROW + depth].height = heights[-1]
    own = [_height([("", 1)])]  # объединённому узлу помогают строки над последней
    for at, node in columns:
        top = HEAD_ROW + len(node.path)
        _head(ws, top, at, _title(node))
        _merge(ws, top, at, last, at)
        own.append(_height([(_title(node), 1)]) - sum(heights[len(node.path) :]))
        ws.column_dimensions[get_column_letter(at)].width = COLUMN_WIDTH
    ws.row_dimensions[last].height = max(own)
    ws.column_dimensions["A"].width = 50
    ws.column_dimensions["B"].width = 12
    ws.freeze_panes = ws.cell(row=last + 1, column=2)

    left = Alignment(vertical="center", wrap_text=True)
    center = Alignment(horizontal="center", vertical="center")
    names: StyleCache = {}
    sample = ws.cell(row=last + 1, column=2)  # общий стиль этапов и букв: рамка у всех ячеек
    _put(sample, None)
    sample.alignment = center
    style = copy(sample._style)
    row = last

    def line(text: str, values: Iterable[str | int | None], alignment: Alignment = left) -> None:
        nonlocal row
        row += 1
        first = ws.cell(row=row, column=1)
        _put(first, text, None, names)
        first.alignment = alignment
        for at, value in enumerate(values, 2):
            cell = ws.cell(row=row, column=at)
            cell.value = value or None
            cell._style = copy(style)

    def heading(text: str, *, fill: bool) -> None:
        line(text, blank)
        for at in range(1, len(blank) + 2):
            cell = ws.cell(row=row, column=at)
            cell.font = _BOLD
            if fill:
                cell.fill = _HEAD_FILL

    blank = [None] * (1 + len(matrix.columns))
    indent = Alignment(vertical="center", wrap_text=True, indent=2)
    by_number = {r.number: r for r in matrix.rows}
    if not matrix.groups:
        for process in matrix.rows:
            line(_process_title(process), (_stages(process), *process.cells))
    for group in matrix.groups:
        heading(
            WITHOUT_STAGE if group.stage is None else f"Этап {group.stage} · {group.name}",
            fill=True,
        )
        for number in group.rows:
            process = by_number[number]
            line(_process_title(process), (_stages(process), *process.cells))
        if group.gate:
            heading(_gate_title(group.gate), fill=False)
            for document in group.gate.documents:
                line(_document_title(document), (None, *document.cells), indent)
            if not group.gate.documents:
                line(NO_DOCUMENTS, blank, indent)
    for letter, counts in matrix.totals.items():
        row += 1
        for at, total in enumerate((f"Итого {letter}", None, *counts), 1):
            cell = ws.cell(row=row, column=at)
            _put(cell, total)
            cell.font = _BOLD
            if at > 1:
                cell.alignment = center

    legend = [
        *(f"{letter} — {word}" for letter, word in WORDS.items()),
        "В ячейке — старшая роль: A, затем R, C, I",
        "Вне структуры — должности нет в оргструктуре или владелец указан текстом; "
        "в итоги не входит",
        "A нет — владелец не указан",
    ]
    for text in [*([note] if note else []), *legend]:
        row += 1
        cell = ws.cell(row=row + 1, column=1)  # после таблицы — пустая строка
        write_text(cell, text)
        cell.font = _FONT
    return _workbook_bytes(wb)


async def _selection(
    session: AsyncSession,
    contour: str,
    conditions: Sequence[Mapping[str, Any]],
    scenario_id: int | None,
    value_ids: Sequence[int],
) -> tuple[list[int], str]:
    """Выбранные значения условий и подпись. Сценария или значения нет в контуре — 404;
    сценарий вместе со значениями, значение или условие дважды — 422."""
    if scenario_id is not None:
        if value_ids:
            raise AppError(422, SCENARIO_OR_VALUES)
        for scenario in await process_conditions.list_scenarios(session, contour):
            if scenario["id"] == scenario_id:
                chosen_ids = [v["value_id"] for v in scenario["values"]]
                return chosen_ids, f"Сценарий: {scenario['name']}"
        raise AppError(404, process_conditions.NO_SCENARIO)
    await process_conditions.check_values(session, contour, value_ids)
    chosen = [
        (c["id"], f"{c['name']}: {v['name']}")
        for c in conditions
        for v in c["values"]
        if v["id"] in value_ids
    ]
    if len({condition for condition, _ in chosen}) != len(chosen):
        raise AppError(422, process_conditions.CONDITION_TWICE)
    if not chosen:
        return [], NO_SCENARIO
    return list(value_ids), f"Выбор условий: {'; '.join(text for _, text in chosen)}"


async def raci_xlsx(
    session: AsyncSession,
    contour: str,
    user_id: uuid.UUID,
    level: Level,
    scenario_id: int | None,
    value_ids: Sequence[int],
    show_empty: bool,
    participants: Sequence[str],
    all_rows: bool,
    rows_mode: RowsMode,
    stage: Stage,
) -> tuple[bytes, str]:
    """(.xlsx, имя файла «Матрица_RACI-<контур>-ДДММГГГГ.xlsx»)."""
    conditions = await process_conditions.list_conditions(session, contour)
    chosen, scenario = await _selection(session, contour, conditions, scenario_id, value_ids)
    stages = await process_stages.list_stages(session, contour)
    lines = ""
    if rows_mode == "processes":
        stage = None  # этап действует только в группах
    else:
        lines = f" · Строки: {ROWS[rows_mode]}"
    if stage == "none":
        lines += " · Этап: без этапа"
    elif stage is not None:
        chosen_stage = next((s for s in stages if s["id"] == stage), None)
        if chosen_stage is None:
            raise AppError(404, process_stages.NO_STAGE)
        lines += f" · Этап: {chosen_stage['number']} · {chosen_stage['name']}"
    blocks = (await orgchart.management_tree(session, contour))["blocks"]
    processes = [
        {
            "number": p.number,
            "name": p.name,
            "map_code": p.map_code,
            "owner_key": p.owner_key,
            "owner": p.owner,
        }
        for p in await list_processes(session, contour)
    ]
    process_conditions_rows = await process_conditions.list_process_conditions(session, contour)
    matrix = raci_matrix(
        blocks=blocks,
        processes=processes,
        process_roles=await process_role_sets.list_process_roles(session, contour),
        stages=stages,
        process_stages=await process_stages.list_process_stages(session, contour),
        gates=await process_stages.list_gates(session, contour) if rows_mode == "gates" else [],
        conditions=conditions,
        process_conditions=process_conditions_rows,
        level=level,
        value_ids=chosen,
        show_empty=show_empty,
        participants=participants,
        all_rows=all_rows,
        rows_mode=rows_mode,
        stage=stage,
    )
    info = await session.get_one(Contour, contour)
    day = today_local()
    hidden = 0 if show_empty else matrix.empty_columns
    listed = [p["number"] for p in processes if "." in p["number"]]
    off = inapplicable(listed, conditions, process_conditions_rows, chosen)
    found = len(participants) - matrix.unknown
    every = all_rows and found > 0  # без найденных участников строк нет и с флажком
    if off:
        scenario += f" · {NOT_SHOWN}"
    chosen_nodes = ""
    if participants:
        chosen_nodes = f" · Участники: {found}"
        if matrix.unknown:
            chosen_nodes += f" · Не найдено участников: {matrix.unknown}"
        if every:
            chosen_nodes += " · все процессы"
        elif rows_mode == "gates":
            chosen_nodes += (
                f" · Скрыто без участия: процессов {matrix.hidden_rows}, "
                f"документов {matrix.hidden_documents}"
            )
        else:
            chosen_nodes += f" · Скрыто процессов без участия: {matrix.hidden_rows}"
    title = [
        SHEET,
        " · ".join(x for x in (info.org_name, info.name) if x),
        f"Столбцы: {LEVELS[level]}{lines}{chosen_nodes} · {scenario} · Дата: {day:%d.%m.%Y}"
        + (f" · Скрыто пустых столбцов: {hidden}" if hidden else ""),
    ]
    note = _empty_note(
        matrix,
        bool(blocks),
        bool(listed),
        len(listed) - len(off),
        len(participants),
        stage,
        rows_mode == "processes" or bool(stages),
    )
    data = await asyncio.to_thread(_build, matrix, title, note)
    gates = [g.gate for g in matrix.groups if g.gate]
    log.info(
        "raci_export",
        extra={
            "contour": contour,
            "user_id": str(user_id),
            "level": level,
            "rows": len(matrix.rows),
            "columns": len(matrix.columns),
            "roles": sum(sum(counts) for counts in matrix.totals.values()),
            "participants": len(participants),  # только число: ключи — тексты оргструктуры
            "all_rows": all_rows,
            "rows_mode": rows_mode,
            "stage": stage,  # id или none
            "gates": len(gates),
            "documents": sum(len(g.documents) for g in gates),
        },
    )
    return data, file_name(info.name, day)
