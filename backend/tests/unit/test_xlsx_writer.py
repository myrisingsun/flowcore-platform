"""Быстрая запись строк листов (спринт 22, нагрузка): книга, сохранённая workbook_bytes,
совпадает с Workbook.save побайтно (кроме времени изменения в docProps/core.xml)."""

import io
import tempfile
import zipfile
from datetime import UTC, date, datetime, time
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from lxml import etree
from openpyxl import Workbook, load_workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.comments import Comment
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.styles.cell_style import StyleArray
from openpyxl.utils.exceptions import IllegalCharacterError
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.formula import ArrayFormula

from app.services import risk_export as rx
from app.services import xlsx_writer
from app.services.export import _DANGEROUS, _ILLEGAL, _new_workbook, _table, write_text
from app.services.xlsx_writer import _materialize, add_rows, bind_text, workbook_bytes

TEXTS = [
    "обычный текст",
    "  пробелы по краям ",
    "a & b < c > d \"кавычки\" 'апостроф'",
    "строка\nперенос\r\nи возврат\rкаретки\tтаб",
    "=не формула",
    "-минус",
    "#N/A",
    "",
    "x" * 40000,
    "эмодзи 😀 и ё",
]


def _book() -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = "Данные"
    bold = Font(name="Calibri", size=10, bold=True)
    fill = PatternFill("solid", start_color="E8F5D9", end_color="E8F5D9")
    ws.merge_cells("A1:F1")
    ws["A1"] = "Заголовок"
    ws["A1"].font = bold
    ws.row_dimensions[2].height = 30
    for c, text in enumerate(TEXTS, 1):
        write_text(ws.cell(row=2, column=c), text)
    values = [1, -2, 3.25, 1e-20, 12345678901234567890, Decimal("2.50"), True, False,
              date(2026, 10, 17), datetime(2026, 10, 17, 9, 30, 15), time(8, 5)]  # fmt: skip
    for c, v in enumerate(values, 1):
        ws.cell(row=3, column=c, value=v)
    ws["L3"].number_format = "DD.MM.YYYY HH:MM"
    ws["A4"] = '=IFERROR(INDEX(A1:A3,MATCH("x&y",B1:B3,0)),"нет <>")'
    ws["B4"] = "=M3&L3"
    ws["C4"] = ArrayFormula("C4:C4", "=SUM(A3:B3)")
    ws["D4"] = "текст с комментарием"
    ws["D4"].comment = Comment("комментарий", "автор")
    ws["E4"] = "ссылка"
    ws["E4"].hyperlink = "https://example.org/a?b=1&c=2"
    ws["F4"] = CellRichText(["обычный ", TextBlock(InlineFont(b=True), "жирный")])
    for r in range(5, 1212):  # строки после ячеек штатной записи; стилизованные пустые
        ws.cell(row=r, column=1, value=f"M-{r:04d}")
        ws.cell(row=r, column=2, value=r * 1.5)
        empty = ws.cell(row=r, column=3)
        empty.font, empty.alignment = Font(name="Calibri", size=10), Alignment(wrap_text=True)
        if r % 2:
            empty.fill = fill
    ws.row_dimensions[1500].height = 12  # пустая строка с высотой
    ws.freeze_panes = "B3"
    ws.auto_filter.ref = "A2:J20"
    dv = DataValidation(type="list", formula1='"a,b,c"', allow_blank=True)
    dv.add("A5:A50")
    ws.add_data_validation(dv)
    ws.conditional_formatting.add("B5:B50", FormulaRule(formula=['LEFT($B5,3)="Кра"'], fill=fill))
    other = wb.create_sheet("Пустой")
    other.column_dimensions["A"].width = 20
    return wb


def _parts(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        return {n: zf.read(n) for n in zf.namelist()}


def test_fast_writer_equals_openpyxl_save() -> None:
    ref = io.BytesIO()
    _book().save(ref)
    want, got = _parts(ref.getvalue()), _parts(workbook_bytes(_book()))
    assert list(got) == list(want)
    for name in want:
        if name != "docProps/core.xml":
            assert got[name] == want[name], name


def test_fast_writer_round_trip_values() -> None:
    ws = load_workbook(io.BytesIO(workbook_bytes(_book()))).active
    assert ws["B2"].value == "  пробелы по краям "
    assert ws["D2"].value == "строка\nперенос\r\nи возврат\rкаретки\tтаб"
    assert ws["E2"].value == "=не формула" and ws["E2"].data_type == "s"
    assert ws["E2"].quotePrefix
    assert ws["A4"].value == '=IFERROR(INDEX(A1:A3,MATCH("x&y",B1:B3,0)),"нет <>")'
    assert ws["I3"].value == datetime(2026, 10, 17) and ws["F3"].value == Decimal("2.5")
    assert ws["D4"].comment is not None and ws["E4"].hyperlink is not None
    assert len(ws["I2"].value) == 32767


LIGHT_ROWS = [
    ["Текст", 1, 2.5, Decimal("3.25"), date(2026, 10, 1), datetime(2026, 10, 1, 8, 0), True],
    ["=СУММ(A1)", -2, None, Decimal("1"), None, None, False],
    ["  пробелы ", 0, 1e-9, None, date(2026, 1, 2), None, None],
    ["#N/A", None, None, None, None, None, None],
    ["-минус\nвторая строка", 10**12, 7.0, Decimal("0.001"), None, None, None],
    ["a & b < c", 3],
]
LIGHT_COLUMNS = [("Текст", None), ("Целое", "#,##0"), ("Дробь", "#,##0.000"), ("Децимал", None),
                 ("Дата", "DD.MM.YYYY"), ("Время", None), ("Флаг", None)]  # fmt: skip


def _light_book(light: bool) -> Workbook:
    wb, ws = _new_workbook("Таблица")
    _table(ws, LIGHT_COLUMNS, LIGHT_ROWS, ["ИТОГО", 12], light=light)
    return wb


def test_light_table_equals_cell_table() -> None:
    """Лёгкие строки _table — та же книга, что ячейки openpyxl (значения, типы, стили,
    ширины, итог); после _materialize — и при штатной записи openpyxl."""
    want = _parts(workbook_bytes(_light_book(False)))
    got = _parts(workbook_bytes(_light_book(True)))
    wb = _light_book(True)
    _materialize(wb)
    ref = io.BytesIO()
    wb.save(ref)
    plain = _parts(ref.getvalue())
    for name in want:
        if name != "docProps/core.xml":
            assert got[name] == want[name], name
            assert plain[name] == want[name], name


# ---------- защита записи (аудит спринта 22) ----------

_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
_SAFE_XML = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)


def _sheet_xml(data: bytes) -> etree._Element:
    parts = _parts(data)
    return etree.fromstring(parts["xl/worksheets/sheet1.xml"], _SAFE_XML)


def _formulas(data: bytes) -> list[str]:
    return [f.text or "" for f in _sheet_xml(data).iterfind(".//m:f", _NS)]


def _refs(data: bytes) -> list[str]:
    return [c.get("r") for c in _sheet_xml(data).iterfind(".//m:c", _NS)]


def test_type_not_matching_value_is_text() -> None:
    """Тип ячейки n/b при значении-строке: текст, а не разметка листа (ни новой ячейки,
    ни формулы) — и в лёгкой строке, и в ячейке openpyxl."""
    evil = '</v></c><c r="Z9"><f>HYPERLINK("http://evil","x")</f></c><c r="Z8"><v>1'
    wb = Workbook()
    ws = wb.active
    add_rows(ws, {1: [(1, evil, "n", StyleArray()), (2, "<f>1</f>", "b", StyleArray())]})
    cell = ws.cell(row=2, column=1)
    cell._value, cell.data_type = evil, "n"
    data = workbook_bytes(wb)
    assert _formulas(data) == [] and _refs(data) == ["A1", "B1", "A2"]
    back = load_workbook(io.BytesIO(data)).active
    assert back["A1"].value == evil and back["A1"].data_type == "s"
    assert back["B1"].value == "<f>1</f>" and back["A2"].value == evil


def test_illegal_character_error_without_value() -> None:
    with pytest.raises(IllegalCharacterError) as err:
        bind_text("секретное значение\x01")
    assert "секретное" not in str(err.value)


def test_temp_files_removed_on_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Ошибка записи листа: временный файл openpyxl.* удалён, архив закрыт."""
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    archives: list[zipfile.ZipFile] = []

    class Archive(zipfile.ZipFile):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            archives.append(self)

    monkeypatch.setattr(xlsx_writer, "ZipFile", Archive)
    wb = Workbook()
    aware = datetime(2026, 10, 17, tzinfo=UTC)
    add_rows(wb.active, {1: [(1, "ok", "s", StyleArray()), (2, aware, "d", StyleArray())]})
    with pytest.raises(TypeError):
        workbook_bytes(wb)
    assert list(tmp_path.glob("openpyxl.*")) == []
    assert archives and archives[0].fp is None
    workbook_bytes(_book())  # успешная запись — тоже без остатков
    assert list(tmp_path.glob("openpyxl.*")) == []


BAD_XML_CHARS = ["￾", "￿", "\ud800", "a\udfffb", "x￾y\x01z"]


@pytest.mark.parametrize("light", [True, False])
def test_xml_incompatible_characters_removed(light: bool) -> None:
    wb, ws = _new_workbook("Т")
    _table(ws, [("A", None)], [[s] for s in BAD_XML_CHARS], light=light)
    write_text(ws.cell(row=20, column=1), "п￿р")
    back = load_workbook(io.BytesIO(workbook_bytes(wb))).active
    want = [None, None, None, "ab", "xyz"]
    assert [back.cell(row=r, column=1).value for r in range(2, 7)] == want
    assert back["A20"].value == "пр"
    wb, ws = _new_workbook("Р")
    rx._table_sheet(ws, "Заголовок", ["a"], [[s] for s in BAD_XML_CHARS])
    load_workbook(io.BytesIO(workbook_bytes(wb)))


EXCEL_ERRORS = ["#N/A", "#REF!", "#DIV/0!", "#VALUE!", "#NAME?", "#NUM!", "#NULL!"]


@pytest.mark.parametrize("light", [True, False])
def test_error_code_texts_are_strings(light: bool) -> None:
    wb, ws = _new_workbook("Т")
    _table(ws, [("A", None)], [[s] for s in EXCEL_ERRORS], light=light)
    write_text(ws.cell(row=20, column=1), "#REF!")
    data = workbook_bytes(wb)
    kinds = {c.get("r"): c.get("t") for c in _sheet_xml(data).iterfind(".//m:c", _NS)}
    assert all(kinds[f"A{r}"] == "inlineStr" for r in [*range(2, 9), 20])
    back = load_workbook(io.BytesIO(data)).active
    for r, code in enumerate(EXCEL_ERRORS, 2):
        cell = back.cell(row=r, column=1)
        assert cell.value == code and cell.data_type == "s"
    wb, ws = _new_workbook("Р")
    rx._table_sheet(ws, "Заголовок", ["a"], [[s] for s in EXCEL_ERRORS])
    assert 't="e"' not in _parts(workbook_bytes(wb))["xl/worksheets/sheet1.xml"].decode()


NOT_EXCEL_NUMBERS = [Decimal("NaN"), Decimal("Infinity"), Decimal("-Infinity"),
                     Decimal("1E+400"), float("nan"), float("inf"), 10**400]  # fmt: skip


@pytest.mark.parametrize("light", [True, False])
def test_not_excel_numbers_are_empty(light: bool) -> None:
    """NaN, ±∞ и числа вне диапазона Excel — пустая ячейка (стиль сохранён), без ошибки."""
    rows = [["n", v] for v in NOT_EXCEL_NUMBERS] + [["ok", Decimal("150000.50")]]
    wb, ws = _new_workbook("Т")
    _table(ws, [("A", None), ("B", "#,##0")], rows, light=light)
    back = load_workbook(io.BytesIO(workbook_bytes(wb))).active
    assert [back.cell(row=r, column=2).value for r in range(2, 10)] == [None] * 7 + [150000.5]


def test_risk_sheet_budget_not_excel_number() -> None:
    """Бюджет мероприятия (Decimal) в листе выгрузки рисков: NaN/∞/вне диапазона — пусто."""
    budgets = [Decimal("NaN"), Decimal("Infinity"), Decimal("1E+400"), Decimal("250000")]
    wb, ws = _new_workbook("Р")
    rx._table_sheet(ws, "Заголовок", ["код", "бюджет"], [[f"M-{i}", b] for i, b in
                                                          enumerate(budgets)])  # fmt: skip
    back = load_workbook(io.BytesIO(workbook_bytes(wb))).active
    assert [back.cell(row=r, column=2).value for r in range(3, 7)] == [None, None, None, 250000]
    cell = Workbook().active.cell(row=1, column=1)
    rx._set(cell, Decimal("Infinity"))
    assert cell.value is None


# Вредоносные строки: закрытие тегов с <f>, маркер места строк, DOCTYPE/ENTITY, CDATA,
# ссылки на символы, формулы DDE, управляющие символы, длинные строки.
EVIL = [
    '</t></is></c><c r="Z9" t="str"><f>HYPERLINK("http://evil","x")</f></c><c><is><t>',
    '"/><f>1+1</f>',
    "' onload='x",
    "]]><![CDATA[<f>1</f>]]>",
    "<!--hc-rows-0-->",
    "<!--hc-rows-1-->",
    "&#60;f&#62;1&#60;/f&#62;",
    "&amp;lt;",
    "=cmd|' /C calc'!A0",
    '=HYPERLINK("http://e","x")',
    "+1+1",
    "-2+3",
    "@SUM(A1)",
    "\t=1",
    "\r=1",
    "\n=1",
    " =1",
    "=",
    "#REF!",
    "#N/A",
    "#DIV/0!",
    "ctrl\x00\x01\x08\x0b\x0c\x0e\x1fend",
    "a\tb\nc\r\nd",
    "  lead",
    "trail ",
    "x" * 40000,
    "y" * 32766 + "&<",
    "=" + "z" * 40000,
    "😀𝕏",
    "\x85next",
    "  ",
    '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>&e;',
    '<r:id xmlns:r="x"/>',
    '<c r="A1"><v>1</v></c>',
    "￾￿\ud800",
]


class _Text(str):
    """Подкласс str (не type(value) is str) — путь штатной записи."""


def _evil_book(kind: str, value: str) -> Workbook:
    wb, ws = _new_workbook("Т")
    if kind == "risk":
        rx._table_sheet(ws, "Заголовок", ["a", "b", "c"],
                        [[value, rx.Formula("=SUM(1,2)"), _Text(value)]])  # fmt: skip
    else:
        _table(ws, [("A", None), ("B", "#,##0")], [[value, 1]], light=kind == "light")
    return wb


@pytest.mark.parametrize("kind", ["light", "cell", "risk"])
@pytest.mark.parametrize("value", EVIL, ids=lambda v: repr(v[:24]))
def test_malicious_texts(kind: str, value: str) -> None:
    """Файл открывается, формулы — только из кода, значения читаются как текст."""
    data = workbook_bytes(_evil_book(kind, value))
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        assert zf.testzip() is None
    assert b"<!--hc-rows" not in _parts(data)["xl/worksheets/sheet1.xml"]
    assert _formulas(data) == (["SUM(1,2)"] if kind == "risk" else [])
    want = _ILLEGAL.sub("", value)[:32767] or None
    ws = load_workbook(io.BytesIO(data)).active
    cells = [ws["A3"], ws["C3"]] if kind == "risk" else [ws["A2"]]
    for cell in cells:
        assert cell.value == want
        if want is not None:
            assert cell.data_type == "s"
            assert cell.quotePrefix == want.startswith(_DANGEROUS)
