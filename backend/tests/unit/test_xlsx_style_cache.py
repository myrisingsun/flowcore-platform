"""Кэш стиля ячеек таблиц выгрузок (спринт 22, нагрузка): стиль копируется из кэша, а не
присваивается шрифтом/рамкой/заливкой на каждую ячейку, — результат тот же, что без кэша:
формат числа, защита от формулы (quotePrefix), шрифт, рамка, чередование заливки."""

from datetime import date
from decimal import Decimal
from io import BytesIO

from openpyxl import Workbook, load_workbook

from app.services import risk_export
from app.services.export import _put, _table, _workbook_bytes

ROWS = [
    ["Текст", 1, Decimal("2.5"), date(2026, 10, 1), "=СУММ(A1)"],
    ["-минус", 2, None, date(2026, 10, 2), "обычный"],
    ["Ещё", 3, Decimal("1"), None, "@упоминание"],
]


def _reloaded(wb: Workbook) -> Workbook:
    return load_workbook(BytesIO(_workbook_bytes(wb)))


def test_table_cached_styles_equal_uncached() -> None:
    columns = [("A", None), ("B", "#,##0"), ("C", "#,##0.000"), ("D", "DD.MM.YYYY"), ("E", None)]
    wb = Workbook()
    _table(wb.active, columns, ROWS)
    ref = Workbook()
    for r, row in enumerate(ROWS, 2):  # эталон — прежний путь, без кэша
        for c, value in enumerate(row, 1):
            _put(ref.active.cell(row=r, column=c), value, columns[c - 1][1])
    got, want = _reloaded(wb).active, _reloaded(ref).active
    for r in range(2, len(ROWS) + 2):
        for c in range(1, len(columns) + 1):
            a, b = got.cell(row=r, column=c), want.cell(row=r, column=c)
            where = f"{a.coordinate}"
            assert a.value == b.value, where
            assert a.number_format == b.number_format, where
            assert a.quotePrefix == b.quotePrefix, where
            assert repr(a.font) == repr(b.font) and repr(a.border) == repr(b.border), where
    assert got["E2"].quotePrefix and got["A3"].quotePrefix and got["E4"].quotePrefix
    assert not got["A2"].quotePrefix and not got["E3"].quotePrefix
    assert got["B2"].number_format == "#,##0" and got["D3"].number_format == "DD.MM.YYYY"
    assert got["A2"].font.name == "Arial" and got["A2"].border.left.style == "thin"


def test_table_sheet_alternating_fill_with_cache() -> None:
    wb = Workbook()
    ws = wb.active
    rows = [[f"Строка {i}", i, date(2026, 1, 1 + i), "=1+1" if i == 3 else "т"] for i in range(6)]
    head = risk_export._table_sheet(ws, "Заголовок", ["A", "B", "C", "D"], rows)
    ws = _reloaded(wb).active
    for i in range(len(rows)):
        r = head + 1 + i
        for c in range(1, 5):
            cell = ws.cell(row=r, column=c)
            fill = cell.fill.fgColor.rgb if cell.fill.fill_type else None
            assert fill == ("00E8F5D9" if i % 2 == 1 else None), cell.coordinate
            assert cell.font.name == "Calibri" and cell.alignment.wrap_text, cell.coordinate
        assert ws.cell(row=r, column=3).number_format == "DD.MM.YYYY"
        assert ws.cell(row=r, column=4).quotePrefix is (i == 3)
