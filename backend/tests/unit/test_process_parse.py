import io
from decimal import Decimal
from typing import Any

import pytest
from openpyxl import Workbook

from app.domain.reference import label_match_key
from app.services.process_edit import duration_text, parse_duration_text
from app.services.process_import import (
    FIELDS,
    NUMBER_NOT_TEXT,
    SHEET,
    TITLES,
    RoleContext,
    _find_columns,
    clarify_fields,
    clean_name,
    clean_text,
    is_valid_number,
    normalize_number,
    parse_duration,
    parse_processes_xlsx,
    parse_unit,
    resolve_role,
)
from app.services.process_roles import LabelIndex, MergedPosition, key_label
from app.services.xlsx import XlsxError
from tests.fixtures.process_forms import MAIN, OWNER_A, ROWS, make_process_xlsx


def test_hierarchy_and_fields() -> None:
    parsed = parse_processes_xlsx(make_process_xlsx())
    by = {p.number: p for p in parsed.rows}
    assert [p.number for p in parsed.rows] == [
        "1", "1.1", "1.1.1", "2", "2.1", "2.1.1", "2.1.1.1", "2.1.2", "3", "3.1",
    ]  # fmt: skip
    assert [p.sort for p in parsed.rows] == list(range(1, 11))
    assert (by["1"].depth, by["1"].parent_number) == (1, None)
    assert (by["1.1.1"].depth, by["1.1.1"].parent_number) == (3, "1.1")
    assert (by["2.1.1.1"].depth, by["2.1.1.1"].parent_number) == (4, "2.1.1")
    assert by["1.1"].owner == OWNER_A
    assert by["2.1"].kind == MAIN


def test_special_map_codes_kept_as_is() -> None:
    by = {p.number: p for p in parse_processes_xlsx(make_process_xlsx()).rows}
    assert by["3"].map_code == "—"
    assert by["2"].map_code == "вид бизнеса"
    assert by["2.1.1"].map_code == "Д.2–Д.6"
    assert by["2.1.2"].map_code == "Ш / Щ"
    assert by["2.1.1.1"].map_code == "Д.9*"


def test_multiline_only_name_joined() -> None:
    by = {p.number: p for p in parse_processes_xlsx(make_process_xlsx()).rows}
    assert by["1.1"].name == "Стратегическое управление"
    assert by["2.1.1"].name == "Строительство объекта"
    assert by["2.1.1"].responsible_unit == "Стройка\nучасток 1"
    assert by["2.1.1"].note == "Многострочное\nпримечание"


def test_needs_clarification_only_owner_or_manager() -> None:
    rows = [list(r) for r in ROWS[:10]]
    rows[2][6] = "Синт-Менеджер [Уточнить роль]"  # 1.1.1: менеджер, регистр не важен
    rows[4][11] = "[уточнить] — примечание"  # 2.1: только примечание
    parsed = parse_processes_xlsx(make_process_xlsx(rows))
    flagged = {p.number for p in parsed.rows if p.needs_clarification}
    # 1.1 — пометка только у методолога: флага нет
    assert flagged == {"1.1.1", "2.1.2"}
    assert next(p for p in parsed.rows if p.number == "2.1.2").owner == "[уточнить]"


def test_clarify_fields_fixed_order() -> None:
    rows = [list(r) for r in ROWS[:10]]
    rows[1][11] = "[расхождение с картой]"  # 1.1: примечание
    rows[1][4] = "Дирекция [разрыв ответственности]"  # 1.1: подразделение
    by = {p.number: p for p in parse_processes_xlsx(make_process_xlsx(rows)).rows}
    assert clarify_fields(by["1.1"]) == ["methodologist", "responsible_unit", "note"]
    assert clarify_fields(by["2.1.2"]) == ["owner"]
    assert clarify_fields(by["1"]) == []


def test_error_rows_reported_not_raised() -> None:
    parsed = parse_processes_xlsx(make_process_xlsx())
    assert [(e["row"], e["number"], e["error"]) for e in parsed.errors] == [
        (15, None, "Нет № БП"),
        (16, "3.1", "Повтор № БП"),
        (17, None, "Некорректный № БП"),  # не номер процесса — в отчёт не попадает
    ]
    # первая строка с номером осталась
    assert next(p for p in parsed.rows if p.number == "3.1").name == "Персонал"


def test_sheet_found_by_header_when_renamed() -> None:
    parsed = parse_processes_xlsx(make_process_xlsx(sheet="БП 2026"))
    assert len(parsed.rows) == 10
    parsed = parse_processes_xlsx(make_process_xlsx(sheet="Лист1", other_first=False))
    assert len(parsed.rows) == 10


def test_no_header_is_error() -> None:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.append(["№ БП", "Что-то другое"])
    buf = io.BytesIO()
    wb.save(buf)
    with pytest.raises(XlsxError):
        parse_processes_xlsx(buf.getvalue())


def test_normalize_number() -> None:
    assert normalize_number(" 2.7.6.1. ") == "2.7.6.1"
    assert normalize_number("1. 2.") == "1.2"
    assert normalize_number(3.0) == "3"
    assert normalize_number(None) == ""


@pytest.mark.parametrize(
    ("number", "valid"),
    [
        ("1", True),
        ("2.10.3", True),
        ("0", True),
        ("1.0", True),
        ("9" * 50, True),
        ("1." * 24 + "10", True),  # 50 символов
        ("１", False),  # полноширинная цифра — не ASCII
        ("1.１", False),
        ("٣", False),  # арабско-индийская цифра
        ("1.01", False),  # ведущий ноль сегмента
        ("01", False),
        ("00", False),
        ("1." * 25 + "1", False),  # 51 символ
        ("9" * 51, False),
        ("1..2", False),
        ("1.", False),
        ("", False),
        ("1\n", False),
        ("3.x", False),
    ],
)
def test_is_valid_number(number: str, valid: bool) -> None:
    assert is_valid_number(number) is valid


def test_invalid_numbers_not_in_report() -> None:
    """Некорректный № БП (не ASCII, ведущие нули, длиннее 50) — ошибка строки без номера."""
    rows = [["１", "Полноширинный"], ["1.01", "Ведущий ноль"], ["1." * 25 + "1", "Длинный"],
            ["1", "Корректный"], ["1", "Повтор"]]  # fmt: skip
    parsed = parse_processes_xlsx(make_xlsx(list(TITLES.values())[:2], rows))
    assert [p.number for p in parsed.rows] == ["1"]
    assert parsed.errors == [
        {"row": 2, "number": None, "error": "Некорректный № БП"},
        {"row": 3, "number": None, "error": "Некорректный № БП"},
        {"row": 4, "number": None, "error": "Некорректный № БП"},
        {"row": 6, "number": "1", "error": "Повтор № БП"},
    ]


def test_fractional_numeric_number_is_row_error() -> None:
    """«№ БП» числом с дробной частью (Excel хранит 2.10 как 2.1) — ошибка строки без номера;
    целое число и текст принимаются."""
    rows = [[2, "Корень числом"], [2.1, "Набрано 2.10 числом"], ["2.10", "Текстом"],
            [3.0, "Корень как 3.0"]]  # fmt: skip
    parsed = parse_processes_xlsx(make_xlsx(list(TITLES.values())[:2], rows))
    assert [p.number for p in parsed.rows] == ["2", "2.10", "3"]
    assert parsed.errors == [{"row": 3, "number": None, "error": NUMBER_NOT_TEXT}]


def test_clean_text_like_export_round_trip() -> None:
    """Текст поля — как после выгрузки и загрузки: CRLF/CR — LF, без символов, недопустимых
    в XML листа, неразрывный пробел — обычный, trim."""
    assert clean_text(" a\xa0b\r\nc\rd\x0be\x00\ufffe ") == "a b\nc\nde"
    assert clean_text("\t строка \n") == "строка"
    assert clean_text(None) == "" and clean_text(5) == "5"
    assert clean_name("Две\r\nстроки\x0b") == "Две строки"


# --- спринт 33 (ADR-23): новые столбцы, ошибки в ячейках, роли по подписям ----------------


def make_xlsx(headers: list[str], rows: list[list[Any]]) -> bytes:
    """Лист «Бизнес-процессы» с шапкой в первой строке (как выгрузка карты)."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = SHEET
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_titles_recognized_by_parser() -> None:
    """Заголовки выгрузки распознаются загрузкой — каждый своим полем."""
    assert _find_columns(tuple(TITLES.values())) == {f: i for i, f in enumerate(TITLES)}
    assert list(TITLES)[:12] == ["number", *FIELDS[:11]]  # 12 столбцов файла заказчика


def test_old_file_columns() -> None:
    parsed = parse_processes_xlsx(make_process_xlsx())
    assert parsed.columns == set(FIELDS) - {"duration_value", "duration_unit", "trigger"}


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, None),
        ("", None),
        ("  ", None),
        (5, Decimal("5.00")),
        (2.5, Decimal("2.50")),
        ("1,25", Decimal("1.25")),
        (" 1 000,5 ", Decimal("1000.50")),
        (0, Decimal("0.00")),
        (Decimal("0.005"), Decimal("0.01")),
        ("999999.99", Decimal("999999.99")),
    ],
)
def test_parse_duration(raw: object, expected: Decimal | None) -> None:
    assert parse_duration(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["abc", "-1", -0.5, "1000000", 999999.996, "NaN", "inf", True, 1e29, "1e29", Decimal("1E+99")],
)
def test_parse_duration_invalid(raw: object) -> None:
    with pytest.raises(ValueError):
        parse_duration(raw)


def test_parse_unit() -> None:
    assert parse_unit(None) == "days"
    assert parse_unit("Календарные  дни") == "days"
    assert parse_unit("рабочие дни") == "workdays"
    assert parse_unit("ЧАСЫ") == "hours"
    assert parse_unit("hours") == "hours"
    with pytest.raises(ValueError):
        parse_unit("недели")


def test_new_columns_and_cell_warnings() -> None:
    rows = [
        ["1.", "Процесс", "Тип", None, None, None, None, None, None, None, "А", None,
         4, "рабочие дни", "Поступила заявка"],
        ["1.1.", "Подпроцесс", "Тип", "x" * 201, None, None, None, None, None, None,
         "x" * 101, None, "пять", "недели", None],
        ["1.2.", None, "Тип"],
    ]  # fmt: skip
    parsed = parse_processes_xlsx(make_xlsx(list(TITLES.values()), rows))
    by = {p.number: p for p in parsed.rows}
    assert (by["1"].duration_value, by["1"].duration_unit) == (Decimal("4.00"), "workdays")
    assert by["1"].trigger == "Поступила заявка" and by["1"].kept == set()
    assert by["1.1"].kept == {"business_unit", "map_code", "duration_value", "duration_unit"}
    assert by["1.1"].map_code is None and by["1.1"].duration_value is None
    # предупреждения — строка, номер, код поля, текст без значения ячейки
    assert [(w["row"], w["number"], w["field"]) for w in parsed.warnings] == [
        (3, "1.1", "business_unit"),
        (3, "1.1", "map_code"),
        (3, "1.1", "duration_value"),
        (3, "1.1", "duration_unit"),
    ]
    assert not any("x" * 20 in w["error"] or "пять" in w["error"] for w in parsed.warnings)
    # строка без названия: ошибка, номер — в unnamed (процесс с ним не удаляется)
    assert parsed.errors == [{"row": 4, "number": "1.2", "error": "Нет наименования"}]
    assert parsed.unnamed == {"1.2": 3}


def test_huge_duration_is_cell_warning() -> None:
    """Срок 1e29 (quantize дал бы InvalidOperation) — предупреждение ячейки, не ошибка файла."""
    rows = [["1", "Процесс", "Тип", None, None, None, None, None, None, None, None, None,
             1e29, "часы", None]]  # fmt: skip
    parsed = parse_processes_xlsx(make_xlsx(list(TITLES.values()), rows))
    (p,) = parsed.rows
    assert p.duration_value is None and p.kept == {"duration_value"}
    assert [(w["number"], w["field"]) for w in parsed.warnings] == [("1", "duration_value")]


def test_unit_column_without_duration_column() -> None:
    """Столбец «Единица срока» без «Нормативный срок исполнения»: срок — нет столбца (значение
    процесса сохраняется), единица разбирается."""
    titles = [t for f, t in TITLES.items() if f != "duration_value"]
    rows = [["1", "Процесс", "Тип", None, None, None, None, None, None, None, None, None,
             "часы", None], ["1.1", "Подпроцесс", "Тип", *[None] * 9, "недели"]]  # fmt: skip
    parsed = parse_processes_xlsx(make_xlsx(titles, rows))
    assert "duration_value" not in parsed.columns and "duration_unit" in parsed.columns
    by = {p.number: p for p in parsed.rows}
    assert (by["1"].duration_value, by["1"].duration_unit) == (None, "hours")
    assert by["1.1"].kept == {"duration_unit"}


def test_sheet_width_capped() -> None:
    """Ячейка в последнем столбце XFD: строки листа — не шире MAX_SHEET_COLS (не 16 384)."""
    from app.services import xlsx  # noqa: PLC0415

    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = SHEET
    ws.append(list(TITLES.values())[:3])
    ws.append(["1", "Процесс", "Тип"])
    ws["XFD3"] = "далеко"
    buf = io.BytesIO()
    wb.save(buf)
    data = buf.getvalue()
    rows = list(xlsx.open_sheet_rows_numbered(data, SHEET))
    assert [n for n, _ in rows] == [1, 2]  # строка только с ячейкой в XFD — пустая
    assert all(len(r) <= xlsx.MAX_SHEET_COLS for _, r in rows)
    assert [p.number for p in parse_processes_xlsx(data).rows] == ["1"]
    for _, row in xlsx.open_sheets(data)[0][1]:
        assert len(row) <= xlsx.MAX_SHEET_COLS


def test_trigger_marks_in_clarify_fields() -> None:
    rows = [["1.", "Процесс", None, None, None, None, None, None, None, None, None, "[уточнить]",
             None, None, "Событие [уточнить]"]]  # fmt: skip
    (p,) = parse_processes_xlsx(make_xlsx(list(TITLES.values()), rows)).rows
    assert clarify_fields(p) == ["note", "trigger"]


DIR = "Дирекция|Блок А|Директор"
ENG = "Стройка||Инженер"
STALE = "Склад||Кладовщик"
DIR_LABEL = "Директор — Блок А — Дирекция"
ENG_LABEL = "Инженер — Руководство департамента — Стройка"


def role_ctx() -> RoleContext:
    index = LabelIndex(
        by_label={label_match_key(DIR_LABEL): DIR, label_match_key(ENG_LABEL): ENG},
        names={DIR: "Директор", ENG: "Инженер"},
    )
    positions = {
        DIR: MergedPosition("Директор", [DIR], label=DIR_LABEL),
        ENG: MergedPosition("Инженер", [ENG], label=ENG_LABEL),
    }
    return RoleContext(index=index, positions=positions, bases={})


@pytest.mark.parametrize(
    ("cell", "current", "base", "expected"),
    [
        # 1) пусто — роль очищается
        (None, ("Директор", DIR), None, (None, None, False)),
        # 2) подпись текущего ключа, название должности, исходный текст — ключ сохраняется
        ("директор - блок а - дирекция", ("Директор", DIR), None, ("Директор", DIR, False)),
        ("Директор", ("Директор", DIR), None, ("Директор", DIR, False)),
        ("Синт-Владелец А.А.", ("Директор", DIR), "Синт-Владелец А.А.", ("Директор", DIR, False)),
        # ключа нет в оргструктуре: подпись из частей ключа
        ("Кладовщик — Руководство департамента — Склад", ("Кладовщик", STALE), None,
         ("Кладовщик", STALE, False)),
        # 3) подпись должности последней оргструктуры — её ключ
        (ENG_LABEL, ("Директор", DIR), None, ("Инженер", ENG, False)),
        (ENG_LABEL, (None, None), None, ("Инженер", ENG, False)),
        # 4) иначе — текст без ключа
        ("Синт-Владелец А.А.", ("Директор", DIR), None, ("Синт-Владелец А.А.", None, True)),
        ("Директор", (None, None), None, ("Директор", None, True)),
    ],
)  # fmt: skip
def test_resolve_role(
    cell: str | None,
    current: tuple[str | None, str | None],
    base: str | None,
    expected: tuple[str | None, str | None, bool],
) -> None:
    assert resolve_role(cell, current, base, role_ctx()) == expected


def test_ambiguous_label_gives_text() -> None:
    ctx = role_ctx()
    ctx.index.by_label[label_match_key("Дубль — Блок — Дирекция")] = None
    assert resolve_role("Дубль — Блок — Дирекция", (None, None), None, ctx) == (
        "Дубль — Блок — Дирекция",
        None,
        True,
    )


def test_key_label() -> None:
    positions = role_ctx().positions
    assert key_label(DIR, positions) == DIR_LABEL
    assert key_label(STALE, positions) == "Кладовщик — Руководство департамента — Склад"
    assert key_label("без-разделителей", positions) is None


def test_duration_text_round_trip() -> None:
    assert duration_text(Decimal("5.00"), "days") == "5 days"
    assert duration_text(Decimal("2.50"), "hours") == "2.5 hours"
    assert duration_text(Decimal("100.00"), "workdays") == "100 workdays"
    assert duration_text(None, "hours") is None
    assert parse_duration_text("2.5 hours") == (Decimal("2.5"), "hours")
    assert parse_duration_text(None) == (None, "days")
