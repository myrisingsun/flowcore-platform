"""Сохранение книги openpyxl с быстрой записью строк листов и «лёгкие» строки таблиц.

Узкое место выгрузок на сотни тысяч ячеек (книга «v3+», пакет к комитету) — объекты Cell
openpyxl: создание ячейки, копия стиля, запись через вложенные элементы lxml.xmlfile.

- Лёгкие строки (add_rows): строка таблицы — кортежи (колонка, значение, тип, стиль) без
  объектов Cell; стиль — общий StyleArray, полученный штатным путём openpyxl для первой
  ячейки такого вида (шрифт, заливка, формат числа, quotePrefix). Тип значения — как у
  Cell._bind_value (bind).
- Запись (workbook_bytes): строки листа — обычные ячейки и лёгкие строки — собираются
  текстом XML (экранирование и ASCII со ссылками &#N; — как у потока openpyxl) и
  подставляются вместо маркера в XML листа; шапка и хвост листа (закрепление, ширины,
  объединения, автофильтр, проверки данных, условное форматирование), стили, книга и
  упаковка — штатные openpyxl.

Результат совпадает с Workbook.save побайтно (кроме времени в docProps/core.xml,
tests/unit/test_xlsx_writer.py): атрибуты r/s/t, inlineStr, формулы, даты по
эпохе книги, числа через safe_string, порядок регистрации стилей. Ячейки с комментарием,
гиперссылкой, rich text и формулами-массивами пишутся штатным write_row.

Лёгкие строки видит только workbook_bytes (export._workbook_bytes): wb.save их не пишет.
"""

import contextlib
import datetime
import io
import math
import re
from collections.abc import Iterable, Iterator
from decimal import Decimal
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree
from openpyxl import LXML, Workbook
from openpyxl.cell import Cell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.compat import safe_string
from openpyxl.drawing.spreadsheet_drawing import SpreadsheetDrawing
from openpyxl.styles.cell_style import StyleArray
from openpyxl.utils import get_column_letter
from openpyxl.utils.datetime import to_excel, to_ISO8601
from openpyxl.utils.exceptions import IllegalCharacterError
from openpyxl.worksheet._writer import WorksheetWriter
from openpyxl.worksheet.dimensions import SheetDimension
from openpyxl.worksheet.worksheet import Worksheet
from openpyxl.writer.excel import ExcelWriter

_MARK = "hc-rows-{}"  # маркер места строк в потоке листа
_BAD_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_TEXT = str.maketrans({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\r": "&#13;"})
_ATTR = str.maketrans(
    {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\r": "&#13;", "\n": "&#10;",
     "\t": "&#9;"}
)  # fmt: skip
_LETTERS = [get_column_letter(i) for i in range(1, 16385)]
_LIGHT = "_hc_light_rows"
_MAX_TEXT = 32767
_MAX_NUMBER = Decimal("9.99999999999999E+307")  # наибольшее число ячейки Excel

LightCell = tuple[int, Any, str, StyleArray]  # колонка, значение, тип (data_type), стиль


_TYPES: dict[type, str] = {
    int: "n", float: "n", Decimal: "n", bool: "b", datetime.date: "d", datetime.datetime: "d",
    datetime.time: "d", datetime.timedelta: "d",
}  # fmt: skip


def bind(value: Any) -> tuple[Any, str]:
    """Значение и тип ячейки — как Cell._bind_value для значений выгрузок (None, bool,
    числа, строки, даты); прочие типы — TypeError."""
    if type(value) is str:
        return bind_text(value)
    if value is None:
        return None, "n"
    dt = _TYPES.get(type(value))
    if dt is not None:
        return value, dt
    if isinstance(value, bool):
        return value, "b"
    if isinstance(value, int | float | Decimal):
        return value, "n"
    if isinstance(value, datetime.date | datetime.time | datetime.timedelta):
        return value, "d"
    if isinstance(value, str):
        return bind_text(str(value))
    raise TypeError(f"Тип значения ячейки не поддержан лёгкими строками: {type(value)!r}")


def bind_text(value: str, *, clean: bool = False) -> tuple[str, str]:
    """Строка ячейки — как Cell.check_string и _bind_value: не длиннее 32 767 символов,
    без недопустимых символов (clean — уже удалены), «=…» — формула. Тексты, совпадающие
    с кодами ошибок Excel (#N/A, #REF! …), — строкой «s», не ячейкой-ошибкой."""
    if len(value) > _MAX_TEXT:
        value = value[:_MAX_TEXT]
    if not clean and next(ILLEGAL_CHARACTERS_RE.finditer(value), None):
        raise IllegalCharacterError("Недопустимый символ в тексте ячейки")  # без значения
    if len(value) > 1 and value[0] == "=":
        return value, "f"
    return value, "s"


def add_rows(ws: Worksheet, rows: dict[int, list[LightCell]]) -> None:
    """Лёгкие строки листа: номер строки -> ячейки по возрастанию колонки."""
    light: dict[int, list[LightCell]] = ws.__dict__.setdefault(_LIGHT, {})
    light.update(rows)


def light_rows(ws: Worksheet) -> dict[int, list[LightCell]]:
    return dict(ws.__dict__.get(_LIGHT) or {})


class _Fallback(Exception):
    """Ячейка, которую пишет штатный write_row."""


class FastWorksheetWriter(WorksheetWriter):
    def _all_rows(self) -> Iterator[tuple[int, list[Cell] | list[LightCell], bool]]:
        light = light_rows(self.ws)
        if not light:
            for row_idx, cells in self.rows():
                yield row_idx, cells, False
            return
        regular = dict(self.rows())
        for row_idx in sorted(regular.keys() | light.keys()):
            cells = regular.get(row_idx) or []
            if row_idx in light:
                if cells:
                    raise ValueError(f"Строка {row_idx}: обычные ячейки поверх лёгкой строки")
                yield row_idx, light[row_idx], True
            else:
                yield row_idx, cells, False

    def write_dimensions(self) -> None:
        light = light_rows(self.ws)
        if not light:
            super().write_dimensions()
            return
        rows = {r for r, _ in self.ws._cells} | {r for r, cells in light.items() if cells}
        cols = {c for _, c in self.ws._cells} | {x[0] for cells in light.values() for x in cells}
        ref = (
            f"{_LETTERS[min(cols) - 1]}{min(rows)}:{_LETTERS[max(cols) - 1]}{max(rows)}"
            if rows
            else "A1:A1"
        )
        self.xf.send(SheetDimension(ref).to_tree())

    def write_rows(self) -> None:
        """Строки — текстом XML: в поток openpyxl пишется маркер-комментарий, текст
        подставляется вместо него после закрытия потока (spliced)."""
        xf = self.xf.send(True)
        wb = self.ws.parent
        ids = _StyleIds(wb._cell_styles)
        epoch, iso = wb.epoch, wb.iso_dates
        dims = self.ws.row_dimensions
        parts: list[str] = []
        self.chunks: list[bytes] = []

        def flush() -> None:
            if parts:
                text = "".join(parts)
                if _BAD_XML.search(text):  # как lxml: строка не может попасть в XML
                    raise ValueError("All strings must be XML compatible")
                xf.write(etree.Comment(_MARK.format(len(self.chunks))))
                # поток openpyxl (lxml.xmlfile без кодировки) — ASCII со ссылками &#N;
                self.chunks.append(text.encode("ascii", "xmlcharrefreplace"))
                parts.clear()

        with xf.element("sheetData"):
            for row_idx, row, is_light in self._all_rows():
                try:
                    cells = row if is_light else _cells(row)
                    parts.append(_row_xml(cells, row_idx, dims, ids, epoch, iso))
                except _Fallback:
                    flush()
                    self.write_row(xf, row, row_idx)
            flush()
        self.xf.send(None)

    def spliced(self) -> bytes:
        """XML листа (после write): маркеры — текстом строк."""
        data = self.read()
        if not self.chunks:
            return data
        out: list[bytes] = []
        for k, chunk in enumerate(self.chunks):
            head, data = data.split(f"<!--{_MARK.format(k)}-->".encode(), 1)
            out += [head, chunk]
        return b"".join([*out, data])


class _StyleIds:
    """Номер стиля ячейки в книге: как Cell.style_id (IndexedList.add) — для ячейки со
    стилем (has_style), иначе None; кэш по объекту StyleArray (у лёгких строк он общий) и
    по содержимому — порядок регистрации стилей тот же."""

    def __init__(self, styles: Any) -> None:
        self.styles = styles
        self.by_bytes: dict[bytes, int] = {}
        # id объекта -> (объект, номер): объект держится, пока идёт запись листа
        self.by_obj: dict[int, tuple[StyleArray, int | None]] = {}

    def get(self, style: StyleArray | None) -> int | None:
        hit = self.by_obj.get(id(style))
        if hit is not None and hit[0] is style:
            return hit[1]
        found: int | None = None
        if style and any(style):
            key = style.tobytes()
            found = self.by_bytes.get(key)
            if found is None:
                found = self.by_bytes[key] = self.styles.add(style)
        if style is not None:
            self.by_obj[id(style)] = (style, found)
        return found


def _cells(row: list[Cell]) -> list[LightCell]:
    out: list[LightCell] = []
    for cell in row:
        if cell._comment is not None or cell.hyperlink:
            raise _Fallback
        out.append((cell.column, cell._value, cell.data_type, cell._style))
    return out


def _attrs(items: Iterable[tuple[str, str]]) -> str:
    return "".join(f' {k}="{v.translate(_ATTR)}"' for k, v in items)


def _text(value: str) -> str:
    if "&" in value or "<" in value or ">" in value or "\r" in value:
        return value.translate(_TEXT)
    return value


def _row_xml(  # noqa: C901 — повторяет write_row/_set_attributes/lxml_write_cell openpyxl
    row: list[LightCell], row_idx: int, dims: Any, ids: _StyleIds, epoch: Any, iso: bool
) -> str:
    attrs = {"r": f"{row_idx}"}
    attrs.update(dims.get(row_idx, {}))
    out = [f"<row{_attrs(attrs.items())}>"]
    for column, value, dt, style in row:
        sid = ids.get(style)
        if value is None and sid is None:
            continue
        if (dt == "n" or dt == "b") and not isinstance(value, int | float | Decimal | None):
            value, dt = safe_string(value), "s"  # тип не по значению — текстом, не разметкой
        head = f'<c r="{_LETTERS[column - 1]}{row_idx}"'
        if sid is not None:
            head += f' s="{sid}"'
        if dt == "s":
            head += ' t="inlineStr"'
        elif dt != "f":
            if dt == "d":
                if getattr(value, "tzinfo", None) is not None:
                    raise TypeError(
                        "Excel does not support timezones in datetimes. "
                        "The tzinfo in the datetime/time object must be set to None."
                    )
                if iso and not isinstance(value, datetime.timedelta):
                    value = to_ISO8601(value)
                    head += ' t="d"'
                else:
                    head += ' t="n"'
                    value = to_excel(value, epoch)
            else:
                head += f' t="{dt}"'
        if value is None or value == "":
            out.append(head + "></c>")
        elif dt == "s":
            if type(value) is not str:  # CellRichText и прочее — штатная запись
                raise _Fallback
            # value != value.strip(): пробельный символ в начале или в конце
            space = ' xml:space="preserve"' if value[0].isspace() or value[-1].isspace() else ""
            out.append(f"{head}><is><t{space}>{_text(value)}</t></is></c>")
        elif dt == "f":
            if not isinstance(value, str):  # ArrayFormula, DataTableFormula
                raise _Fallback
            out.append(f"{head}><f>{_text(value[1:])}</f><v></v></c>")
        elif dt == "n" or dt == "b":
            # bool — подкласс int; не число Excel (NaN, ±∞, вне диапазона) — пустая ячейка
            ok = isinstance(value, bool) or excel_number(value)
            out.append(f"{head}><v>{safe_string(value)}</v></c>" if ok else head + "></c>")
        else:
            out.append(f"{head}><v>{_text(safe_string(value))}</v></c>")
    out.append("</row>")
    return "".join(out)


def excel_number(value: int | float | Decimal) -> bool:
    """Число, которое Excel хранит в ячейке: конечное и по модулю не больше 9,99…E+307."""
    if isinstance(value, float) and not math.isfinite(value):
        return False
    if isinstance(value, Decimal) and not value.is_finite():
        return False
    return abs(value) <= _MAX_NUMBER


class FastExcelWriter(ExcelWriter):
    def write_worksheet(self, ws: Any) -> None:
        ws._drawing = SpreadsheetDrawing()
        ws._drawing.charts = ws._charts
        ws._drawing.images = ws._images
        writer = FastWorksheetWriter(ws)
        try:
            writer.write()
            ws._rels = writer._rels
            data = writer.spliced()
            with open(writer.out, "wb") as f:  # архив — из файла, как у openpyxl
                f.write(data)
            self._archive.write(writer.out, ws.path[1:])
            self.manifest.append(ws)
        finally:
            with contextlib.suppress(Exception):  # поток листа после ошибки — закрыть файл
                writer.xf.close()
            writer.cleanup()  # временный файл openpyxl.* — удаляется и при ошибке


def _materialize(wb: Workbook) -> None:
    """Лёгкие строки — в обычные ячейки (запись штатным openpyxl)."""
    for ws in wb.worksheets:
        for row_idx, cells in light_rows(ws).items():
            for column, value, dt, style in cells:
                cell = Cell(ws, row=row_idx, column=column, style_array=style)
                cell._value, cell.data_type = value, dt
                ws._cells[(row_idx, column)] = cell
        ws.__dict__.pop(_LIGHT, None)


def workbook_bytes(wb: Workbook) -> bytes:
    """Книга в байты (как Workbook.save в BytesIO) с быстрой записью строк."""
    buf = io.BytesIO()
    if not LXML or wb.write_only or wb.read_only:  # поток openpyxl не lxml — штатная запись
        _materialize(wb)
        wb.save(buf)
        return buf.getvalue()
    archive = ZipFile(buf, "w", ZIP_DEFLATED, allowZip64=True)
    try:
        wb.properties.modified = datetime.datetime.now(tz=datetime.UTC).replace(tzinfo=None)
        FastExcelWriter(wb, archive).save()
    finally:
        archive.close()  # после save — повторное закрытие ничего не делает
    return buf.getvalue()
