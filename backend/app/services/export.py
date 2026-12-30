"""Выгрузки в .xlsx (openpyxl) в стиле форм РБП: серые шапки, Arial, закреплённая шапка.

Строки экранируются от formula injection; ФИО в выгрузки не попадают (их нет в calc_results).
"""

import re
from collections import defaultdict
from collections.abc import Iterator
from copy import copy
from datetime import date, datetime
from decimal import Decimal
from typing import Any, cast
from urllib.parse import quote

from openpyxl import Workbook
from openpyxl.cell import Cell
from openpyxl.cell.cell import ERROR_CODES
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.styles.cell_style import StyleArray
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.maturity import IT_LEVELS, IT_METHODOLOGY, LEVELS, it_zone
from app.services import it_maturity, maturity
from app.services.calc import get_version, version_results
from app.services.compare import compare_versions
from app.services.params import params_schema
from app.services.requests import MSK, RegistryFilter, get_request, list_requests
from app.services.xlsx_writer import (
    LightCell,
    add_rows,
    bind,
    bind_text,
    light_rows,
    workbook_bytes,
)

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_EXPORT_ROWS = 5000
MAX_COL_WIDTH = 60

_FONT = Font(name="Arial", size=10)
_BOLD = Font(name="Arial", size=10, bold=True)
_HEAD_FILL = PatternFill("solid", start_color="D9D9D9", end_color="D9D9D9")
_SIDE = Side(style="thin", color="A6A6A6")
_BORDER = Border(left=_SIDE, right=_SIDE, top=_SIDE, bottom=_SIDE)
# управляющие символы, U+FFFE/U+FFFF и одиночные суррогаты — недопустимы в XML листа
_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_DANGEROUS = ("=", "+", "-", "@", "\t", "\r")

INT_FMT = "#,##0"
FTE_FMT = "#,##0.000"
DATE_FMT = "DD.MM.YYYY"
DATETIME_FMT = "DD.MM.YYYY HH:MM"

_TRANSLIT = dict(
    zip(
        "абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
        "a b v g d e e zh z i y k l m n o p r s t u f kh ts ch sh shch _ y _ e yu ya".split(" "),
        strict=True,
    )
)

Column = tuple[str, str | None]  # (заголовок, числовой формат)
StyleCache = dict[tuple[int, bool], StyleArray]  # (формат числа, quotePrefix) -> стиль ячейки


def style_key(cell: Cell) -> tuple[int, bool]:
    """(формат числа, quotePrefix) ячейки — что в стиле новой ячейки задано значением."""
    st = cell._style  # None — стиль по умолчанию (openpyxl создаёт его лениво)
    return (st.numFmtId, bool(st.quotePrefix)) if st is not None else (0, False)


def _put(cell: Cell, value: Any, fmt: str | None = None, styles: StyleCache | None = None) -> None:
    """Значение и стиль ячейки таблицы. styles — кэш стиля для новых ячеек одного листа:
    присвоение шрифта и рамки в openpyxl хеширует объекты стиля на каждую ячейку (узкое
    место выгрузок на десятки тысяч строк), из кэша стиль копируется готовым."""
    if isinstance(value, str):
        write_text(cell, value)
    else:
        cell.value = value
    if fmt and isinstance(value, int | float | Decimal | date | datetime):
        cell.number_format = fmt
    key = style_key(cell)
    if styles is not None and key in styles:
        cell._style = copy(styles[key])
        return
    cell.font = _FONT
    cell.border = _BORDER
    if styles is not None:
        styles[key] = copy(cell._style)


def write_text(cell: Cell, value: str) -> None:
    """Текст в ячейку шаблона (стиль ячейки не меняется); защита от formula injection."""
    value = _ILLEGAL.sub("", value)
    cell.value = value
    if value.startswith(_DANGEROUS):
        cell.data_type = "s"  # текст, не формула
        cell.quotePrefix = True
    elif value in ERROR_CODES:
        cell.data_type = "s"  # «#N/A» и т.п. — текст, не ячейка-ошибка


def _style_head(cell: Cell) -> None:
    """Стиль ячейки шапки таблицы."""
    cell.font, cell.fill, cell.border = _BOLD, _HEAD_FILL, _BORDER
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _table(
    ws: Worksheet,
    columns: list[Column],
    rows: list[list[Any]],
    total: list[Any] | None = None,
    *,
    light: bool = False,
) -> None:
    """Таблица листа. light — строки данных лёгкими строками (xlsx_writer.add_rows: без
    объектов Cell, для десятков тысяч строк; ячейки строк данных потом не правятся)."""
    for c, (title, _) in enumerate(columns, 1):
        cell = ws.cell(row=1, column=c)
        write_text(cell, str(title))  # заголовки бывают данными (метки колонок сводной)
        _style_head(cell)
    styles: StyleCache = {}
    body = rows
    if light:
        _light_table(ws, columns, rows, 2)
        body = []
    for r, row in enumerate(body + ([total] if total else []), 2 + len(rows) - len(body)):
        for c, value in enumerate(row, 1):
            _put(ws.cell(row=r, column=c), value, columns[c - 1][1], styles)
    if total:
        for c in range(1, len(columns) + 1):
            ws.cell(row=len(rows) + 2, column=c).font = _BOLD
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 30
    _autowidth(ws)


def text_column(ws: Worksheet, column: int, rows: int) -> None:
    """Столбец номеров процессов или этапов — текстом: Excel не превратит введённое 2.10 в число
    2.1, а 4-5 — в дату.
    Формат — у столбца целиком (новые строки под данными) и у ячеек с данными."""
    ws.column_dimensions[get_column_letter(column)].number_format = "@"
    for r in range(2, rows + 2):
        ws.cell(row=r, column=column).number_format = "@"


def _light_table(ws: Worksheet, columns: list[Column], rows: list[list[Any]], first: int) -> None:
    """Строки данных _table лёгкими строками: значение и тип — как у _put, стиль — общий
    для ячеек одного вида (формат числа, quotePrefix), получен штатным _put."""
    styles: dict[tuple[Any, bool], StyleArray] = {}
    fmts = [fmt for _, fmt in columns]
    out: dict[int, list[LightCell]] = {}
    for r, row in enumerate(rows, first):
        cells: list[LightCell] = []
        for c, value in enumerate(row, 1):
            fmt = fmts[c - 1]
            kind: Any = None
            quote = False
            if isinstance(value, str):
                v, dt = bind_text(_ILLEGAL.sub("", value), clean=True)
                if v.startswith(_DANGEROUS):
                    dt, quote = "s", True
            else:
                v, dt = bind(value)
                if fmt and isinstance(value, int | float | Decimal | date | datetime):
                    kind = fmt
                elif dt == "d":
                    kind = type(value)  # формат даты по умолчанию — по типу значения
            style = styles.get((kind, quote))
            if style is None:
                scratch = Cell(ws)
                _put(scratch, value, fmt)
                style = styles[(kind, quote)] = scratch._style
            cells.append((c, v, dt, style))
        out[r] = cells
    add_rows(ws, out)


def _cell_values(ws: Worksheet) -> Iterator[tuple[int, Any]]:
    """(колонка, значение) ячеек листа по строкам — с лёгкими строками (их ячейки не
    создаются: iter_rows создал бы объекты Cell поверх лёгких строк)."""
    light = light_rows(ws)
    if not light:
        for row in ws.iter_rows():
            for cell in row:
                yield cell.column, cell.value
        return
    regular: dict[int, list[Cell]] = defaultdict(list)
    for (r, _), cell in sorted(ws._cells.items()):
        regular[r].append(cell)
    for r in sorted(regular.keys() | light.keys()):
        if r in light:
            yield from ((c, v) for c, v, _, _ in light[r])
        else:
            yield from ((cell.column, cell.value) for cell in regular[r])


def _autowidth(ws: Worksheet) -> None:
    widths: dict[int, int] = {}
    for column, value in _cell_values(ws):
        if value is None:
            continue
        if type(value) is str:
            shown = value
        else:
            shown = f"{value:,.3f}" if isinstance(value, float | Decimal) else str(value)
        longest = max(len(part) for part in shown.split("\n")) if "\n" in shown else len(shown)
        known = widths.get(column)
        if known is None or longest > known:
            widths[column] = longest
    for col, w in widths.items():
        ws.column_dimensions[get_column_letter(col)].width = min(max(w + 3, 10), MAX_COL_WIDTH)


def _new_workbook(first_sheet: str) -> tuple[Workbook, Worksheet]:
    wb = Workbook()
    ws = cast(Worksheet, wb.active)
    ws.title = first_sheet
    return wb, ws


def _workbook_bytes(wb: Workbook) -> bytes:
    return workbook_bytes(wb)  # быстрая запись строк листов (результат — как Workbook.save)


# ---------- имена файлов ----------


def _ascii_name(name: str) -> str:
    out = "".join(
        _TRANSLIT[ch.lower()].capitalize()
        if ch.lower() in _TRANSLIT and ch.isupper()
        else _TRANSLIT.get(ch, ch)
        for ch in name
    )
    out = re.sub(r"[^A-Za-z0-9._-]", "_", out)
    return out or "export.xlsx"


def content_disposition(name: str) -> str:
    """attachment; ASCII-вариант filename и UTF-8 filename* (RFC 6266 / 5987)."""
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name)
    return f"attachment; filename=\"{_ascii_name(name)}\"; filename*=UTF-8''{quote(name, safe='')}"


# ---------- суммы ----------

_GROUP_COLS: list[Column] = [
    ("Факт", INT_FMT),
    ("Шт. ед. S0", INT_FMT),
    ("Шт. ед. S1", INT_FMT),
    ("Прирост, шт. ед.", INT_FMT),
    ("FTE S0", FTE_FMT),
    ("FTE S1", FTE_FMT),
    ("Прирост FTE", FTE_FMT),
]
_METRICS = ("fact", "units_s0", "units_s1", "delta_units", "fte_s0", "fte_s1", "delta_fte")


def _metrics(row: dict[str, Any]) -> list[Any]:
    return [row[m] for m in _METRICS]


def _totals(rows: list[dict[str, Any]]) -> list[Any]:
    return [sum(r[m] for r in rows) for m in _METRICS]


# ---------- версия ----------

_STATUS = {
    "fixed": "Фиксированная",
    "input": "Ввод",
    "from_fact": "От факта",
    "undefined": "Не определён",
}


def _params_rows(req: Any, version: Any) -> list[list[Any]]:
    schema = params_schema()
    rows: list[list[Any]] = [
        ["Номер запроса", req.number, ""],
        ["Дата запроса", req.request_date, ""],
        ["Инициатор", req.initiator, ""],
        ["Основание", req.basis or "", ""],
        ["Объект", req.object_name, ""],
        ["Тип объекта", req.object_type or "", ""],
        ["Особые условия", req.special_conditions or "", ""],
        ["Версия расчёта", version.version_no, ""],
        ["Дата расчёта", version.calculated_at.astimezone(MSK).replace(tzinfo=None), ""],
    ]
    snap = version.snapshot["object"]
    known = {p["code"]: p for p in [*schema["object_params"], *schema["phases"]]}
    for code, p in known.items():
        if code in snap:
            rows.append([f"{code}. {p['name']}", snap[code], p.get("unit", "")])
    rows += [[f"{c}", v, ""] for c, v in snap.items() if c not in known]
    for k, v in (req.milestones or {}).items():
        if isinstance(v, dict):  # формат интерфейса: {name, start, end, phase}
            period = " – ".join(str(v[f]) for f in ("start", "end") if v.get(f))
            rows.append([f"Веха: {v.get('name') or k}", period, v.get("phase") or ""])
        else:
            rows.append([f"Веха: {k}", v, ""])
    return rows


async def version_workbook(
    session: AsyncSession, contour: str, version_id: int
) -> tuple[bytes, str]:
    version = await get_version(session, contour, version_id)
    req = await get_request(session, contour, version.request_id)
    pos = await version_results(session, contour, version_id, "position")
    wb, ws = _new_workbook("По должностям")
    cols: list[Column] = [
        ("Бизнес-юнит", None),
        ("Подразделение", None),
        ("Отдел", None),
        ("Блок", None),
        ("Должность", None),
        ("Норматив", "#,##0.0000"),
        ("Статус норматива", None),
        ("Драйвер", None),
        ("Драйвер S0", "#,##0.00"),
        ("Драйвер S1", "#,##0.00"),
        *_GROUP_COLS,
    ]
    rows = [
        [
            r["business_unit"],
            r["subdivision"],
            r["department"],
            r["block"],
            r["position"],
            r["norm_applied"],
            _STATUS.get(r["norm_status"], r["norm_status"]),
            r["driver_code"] or "",
            r["driver_s0"],
            r["driver_s1"],
            *_metrics(r),
        ]
        for r in pos
    ]
    _table(ws, cols, rows, ["ИТОГО", *[""] * 9, *_totals(pos)])

    sub = await version_results(session, contour, version_id, "subdivision")
    _table(
        wb.create_sheet("По подразделениям"),
        [("Бизнес-юнит", None), ("Подразделение", None), *_GROUP_COLS],
        [[r["business_unit"], r["subdivision"], *_metrics(r)] for r in sub],
        ["ИТОГО", "", *_totals(sub)],
    )
    bu = await version_results(session, contour, version_id, "bu")
    _table(
        wb.create_sheet("По БЮ"),
        [("Бизнес-юнит", None), *_GROUP_COLS],
        [[r["business_unit"], *_metrics(r)] for r in bu],
        ["ИТОГО", *_totals(bu)],
    )
    _table(
        wb.create_sheet("Параметры запроса"),
        [("Параметр", None), ("Значение", "General"), ("Ед. изм.", None)],
        _params_rows(req, version),
    )
    for sheet in wb.worksheets:
        sheet.sheet_view.zoomScale = 100
    return _workbook_bytes(wb), f"{req.number}_v{version.version_no}.xlsx"


# ---------- реестр ----------


async def registry_workbook(
    session: AsyncSession, contour: str, f: RegistryFilter
) -> tuple[bytes, str]:
    page = await list_requests(session, contour, f, limit=MAX_EXPORT_ROWS, offset=0)
    wb, ws = _new_workbook("Реестр запросов")
    cols: list[Column] = [
        ("Номер", None),
        ("Дата", DATE_FMT),
        ("Объект", None),
        ("Инициатор", None),
        ("Версий", INT_FMT),
        ("Версия", INT_FMT),
        ("База (факт)", INT_FMT),
        ("Шт. ед. S0", INT_FMT),
        ("С объектом (шт. ед.)", INT_FMT),
        ("Прирост, шт. ед.", INT_FMT),
        ("FTE S0", FTE_FMT),
        ("FTE S1", FTE_FMT),
        ("Прирост FTE", FTE_FMT),
    ]
    rows = [
        [
            i["number"],
            i["request_date"],
            i["object_name"],
            i["initiator"],
            i["versions_count"],
            i["version_no"],
            i["fact_total"],
            i["units_s0"],
            i["units_s1"],
            i["delta_units"],
            i["fte_s0"],
            i["fte_s1"],
            i["delta_fte"],
        ]
        for i in page["items"]
    ]
    _table(ws, cols, rows)
    return _workbook_bytes(wb), f"Реестр_запросов_{datetime.now(MSK).date().isoformat()}.xlsx"


# ---------- сравнение ----------

_PRESENCE = {"both": "Обе версии", "left_only": "Только слева", "right_only": "Только справа"}


async def compare_workbook(
    session: AsyncSession, contour: str, left: int, right: int, group_by: str
) -> tuple[bytes, str]:
    data = await compare_versions(session, contour, left, right, group_by)
    lh, rh = data["left"], data["right"]
    ltag = f"{lh['request_number']}_v{lh['version_no']}"
    rtag = f"{rh['request_number']}_v{rh['version_no']}"
    keys: list[Column] = [("Бизнес-юнит", None)]
    if group_by != "bu":
        keys.append(("Подразделение", None))
    if group_by == "position":
        keys.append(("Должность", None))
    side: list[Column] = [
        ("Факт", INT_FMT),
        ("Шт. ед. S0", INT_FMT),
        ("Шт. ед. S1", INT_FMT),
        ("Прирост, шт. ед.", INT_FMT),
        ("FTE S0", FTE_FMT),
        ("FTE S1", FTE_FMT),
        ("Прирост FTE", FTE_FMT),
    ]
    diff: list[Column] = [
        ("Δ шт. ед. S1", INT_FMT),
        ("Δ прироста, шт. ед.", INT_FMT),
        ("Δ FTE S1", FTE_FMT),
        ("Δ прироста FTE", FTE_FMT),
    ]
    cols = [
        *keys,
        ("Наличие", None),
        *[(f"{t} · {ltag}", f) for t, f in side],
        *[(f"{t} · {rtag}", f) for t, f in side],
        *diff,
    ]

    def line(
        left_: dict[str, Any] | None, right_: dict[str, Any] | None, d: dict[str, Any]
    ) -> list[Any]:
        return [
            *(_metrics(left_) if left_ else [None] * 7),
            *(_metrics(right_) if right_ else [None] * 7),
            d["units_s1"],
            d["delta_units"],
            d["fte_s1"],
            d["delta_fte"],
        ]

    rows = []
    for r in data["rows"]:
        head = [r["business_unit"]]
        if group_by != "bu":
            head.append(r["subdivision"])
        if group_by == "position":
            head.append(r["position"])
        rows.append([*head, _PRESENCE[r["presence"]], *line(r["left"], r["right"], r["diff"])])
    t = data["totals"]
    total = ["ИТОГО", *[""] * (len(keys) - 1), "", *line(t["left"], t["right"], t["diff"])]
    wb, ws = _new_workbook("Сравнение")
    _table(ws, cols, rows, total)
    return _workbook_bytes(wb), f"Сравнение_{ltag}_{rtag}.xlsx"


# ---------- зрелость процессов ----------


async def maturity_workbook(
    session: AsyncSession, contour: str, parent: str | None
) -> tuple[bytes, str]:
    data = await maturity.axes(session, contour, parent)
    wb, ws = _new_workbook("Зрелость процессов")
    cols: list[Column] = [
        ("№ БП", None),
        ("Бизнес-процесс", None),
        ("Код по карте БП", None),
        ("Оценка процесса", INT_FMT),
        ("Уровень процесса", None),
        ("Средний уровень", "0.00"),
        ("Оценено", INT_FMT),
        ("Всего", INT_FMT),
    ]
    rows = [
        [
            a["number"],
            a["name"],
            a["map_code"] or "",
            a["own_level"],
            "" if a["own_level"] is None else LEVELS[a["own_level"]],
            "не оценено" if a["avg"] is None else a["avg"],
            a["assessed"],
            a["total"],
        ]
        for a in data["axes"]
    ]
    o = data["overall"]
    total = ["ИТОГО", "", "", None, "", "не оценено" if o["avg"] is None else o["avg"]]
    _table(ws, cols, rows, [*total, o["assessed"], o["total"]])
    suffix = f"_{data['parent']['number']}" if data["parent"] else ""
    return _workbook_bytes(wb), f"Зрелость_процессов{suffix}.xlsx"


# ---------- ИТ-зрелость ----------


def _avg_or_text(avg: Any) -> Any:
    return "не оценено" if avg is None else avg


def _zone_name(level: int | None) -> str:
    return "" if level is None else IT_METHODOLOGY.zones[it_zone(level)].name


def _methodology_sheet(ws: Worksheet) -> None:
    """Матрица методологии: уровни 1–5 × критерии, зона уровня и её оценка; ниже — вводная."""
    m = IT_METHODOLOGY
    levels = list(m.levels.values())
    cols: list[Column] = [
        ("Критерии/уровень", None),
        *((f"{k} {lv.name}", None) for k, lv in m.levels.items()),
    ]
    rows = [
        ["Описание", *(lv.description for lv in levels)],
        ["Наличие систем", *(lv.systems for lv in levels)],
        ["Соответствие потребностям бизнеса", *(lv.business_fit for lv in levels)],
        ["Соответствие бизнес-процессам", *(lv.process_fit for lv in levels)],
        ["Интеграция между приложениями", *(lv.integration for lv in levels)],
        ["Зона", *(m.zones[lv.zone].name for lv in levels)],
        ["Оценка зоны", *(m.zones[lv.zone].text for lv in levels)],
    ]
    _table(ws, cols, rows)
    note = ws.cell(row=len(rows) + 3, column=1)
    _put(note, m.intro)
    note.border = Border()
    for row in ws.iter_rows(min_row=2, max_row=len(rows) + 1):
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=True)
    for c in range(2, len(cols) + 1):
        ws.column_dimensions[get_column_letter(c)].width = 32


async def it_maturity_workbook(
    session: AsyncSession, contour: str, parent: str | None
) -> tuple[bytes, str]:
    st = await it_maturity.state(session, contour)
    data = await it_maturity.axes(session, contour, parent, st)
    wb, ws = _new_workbook("Оси")
    cols: list[Column] = [
        ("№ БП", None),
        ("Бизнес-процесс", None),
        ("Код по карте БП", None),
        ("Оценка процесса", INT_FMT),
        ("Уровень автоматизации", None),
        ("Зона", None),
        ("Средний уровень", "0.00"),
        ("Оценено", INT_FMT),
        ("Всего", INT_FMT),
        ("Частые ИТ-системы", None),
    ]
    rows = [
        [
            a["number"],
            a["name"],
            a["map_code"] or "",
            a["own_level"],
            "" if a["own_level"] is None else IT_LEVELS[a["own_level"]],
            _zone_name(a["own_level"]),
            _avg_or_text(a["avg"]),
            a["assessed"],
            a["total"],
            "; ".join(f"{t['name']} ({t['count']})" for t in a["systems_top"]),
        ]
        for a in data["axes"]
    ]
    o = data["overall"]
    total = ["ИТОГО", "", "", None, "", "", _avg_or_text(o["avg"]), o["assessed"], o["total"], ""]
    _table(ws, cols, rows, total)

    ws2 = cast(Worksheet, wb.create_sheet("Процессы"))
    proc_cols: list[Column] = [
        ("№ БП", None),
        ("Бизнес-процесс", None),
        ("Оценка", INT_FMT),
        ("Уровень автоматизации", None),
        ("Зона", None),
        ("ИТ-системы", None),
        ("Комментарий", None),
    ]
    proc_rows = [
        [
            r["number"],
            r["name"],
            r["automation"],
            "не оценено" if r["automation"] is None else IT_LEVELS[r["automation"]],
            _zone_name(r["automation"]),
            "; ".join(sys["name"] for sys in r["systems"]),
            r["comment"] or "",
        ]
        for r in await it_maturity.process_rows(session, contour, data, st)
    ]
    _table(ws2, proc_cols, proc_rows[:MAX_EXPORT_ROWS])
    _methodology_sheet(cast(Worksheet, wb.create_sheet("Методология")))
    suffix = f"_{data['parent']['number']}" if data["parent"] else ""
    return _workbook_bytes(wb), f"ИТ-зрелость{suffix}.xlsx"


def it_systems_template(headers: list[str], sheet: str) -> tuple[bytes, str]:
    """Пустой шаблон импорта справочника ИТ-систем (шапка и лист «Как заполнять»)."""
    from app.services.template_help import add_help_sheet  # noqa: PLC0415 — цикл импорта

    wb, ws = _new_workbook(sheet)
    _table(ws, [(h, None) for h in headers], [])
    add_help_sheet(wb, "it-systems")
    return _workbook_bytes(wb), "Шаблон_ИТ-системы.xlsx"
