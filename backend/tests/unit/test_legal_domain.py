"""Файл связки «управленческая — юридическая должность» (спринт 29): разбор строк листа.
Данные синтетические, ФИО нет."""

from decimal import Decimal

import pytest

from app.core.errors import AppError
from app.domain.legal import (
    LinkRow,
    format_rate,
    parse_link_file,
    safe_component,
    safe_filename,
    split_lines,
)

ENTITY = "ООО «Синт-1»"


def test_parse_link_file_headers() -> None:
    rows: list[list[object]] = [
        ["Файл связки"],
        [
            "Должность (юр.)",
            "  Количество   ставок ",
            "ЮРИДИЧЕСКОЕ ЛИЦО",
            "Управленческая должность",
            "Ключ",
            "Блок / направление",
            "Департамент",
            "Подразделение (юр.)",
        ],
        ["Синт-Инженер", "0,5", ENTITY, "Специалист", "Деп А|Блок 1|Специалист"]
        + ["Блок 1", "Деп А", "Отдел 1"],
        ["Синт-Техник", 1, ENTITY, "", None, None, None, None],
    ]
    parsed = parse_link_file(rows)
    assert parsed.management_only == 0
    assert parsed.rows == [
        LinkRow(
            row_no=3,
            key="Деп А|Блок 1|Специалист",
            department="Деп А",
            block="Блок 1",
            management="Специалист",
            legal_entity=ENTITY,
            subdivision="Отдел 1",
            name="Синт-Инженер",
            rate=Decimal("0.5"),
        ),
        LinkRow(
            row_no=4,
            key=None,
            department="",
            block="",
            management="",
            legal_entity=ENTITY,
            subdivision="",
            name="Синт-Техник",
            rate=Decimal("1"),
        ),
    ]
    assert parsed.rows[0].rate == Decimal("0.5")


def test_parse_link_file_management_only() -> None:
    rows: list[list[object]] = [
        ["Ключ", "Департамент", "Блок", "Управленческая должность"]
        + ["Юридическое лицо", "Подразделение (юр.)", "Должность (юр.)", "Количество ставок"],
        ["Деп А||Директор", "Деп А", "", "Директор", None, None, None, None],
        ["", "Деп А", "Блок 1", "Специалист", ENTITY, "", "Синт-Инженер", 2],
    ]
    parsed = parse_link_file(rows)
    assert parsed.management_only == 1
    assert [r.row_no for r in parsed.rows] == [3]
    assert parsed.rows[0].key is None and parsed.rows[0].rate == Decimal("2")


def test_parse_link_file_missing_required() -> None:
    rows: list[list[object]] = [
        ["Ключ", "Управленческая должность", "Юридическое лицо", "Количество ставок"],
        ["k", "Специалист", ENTITY, 1],
    ]
    with pytest.raises(AppError) as err:
        parse_link_file(rows)
    assert err.value.status == 422
    assert "«Должность (юр.)»" in err.value.detail
    assert "«Юридическое лицо»" not in err.value.detail


def test_parse_link_file_needs_key_or_management() -> None:
    rows: list[list[object]] = [["Юридическое лицо", "Должность (юр.)"], [ENTITY, "Синт-Инженер"]]
    with pytest.raises(AppError) as err:
        parse_link_file(rows)
    assert err.value.status == 422
    assert "«Ключ»" in err.value.detail and "«Управленческая должность»" in err.value.detail


@pytest.mark.parametrize(
    ("row", "fragment"),
    [
        (["Специалист", "", "Синт-Инженер", 1], "без «Юридическое лицо» — строки 2"),
        (["Специалист", ENTITY, "Синт-Инженер", "много"], "«Количество ставок»"),
        (["Специалист", ENTITY, "Синт-Инженер", -1], "«Количество ставок»"),
        (["Специалист", ENTITY, "С" * 301, 1], "300"),
    ],
)
def test_parse_link_file_invalid_rows(row: list[object], fragment: str) -> None:
    head: list[object] = [
        "Управленческая должность",
        "Юридическое лицо",
        "Должность (юр.)",
        "Количество ставок",
    ]
    with pytest.raises(AppError) as err:
        parse_link_file([head, row])
    assert err.value.status == 422
    assert fragment in err.value.detail and "2" in err.value.detail


def test_parse_link_file_skips_rows_without_legal_position() -> None:
    """Без юр. должности — пропуск и счёт в management_only, даже с юрлицом (R7)."""
    head: list[object] = ["Управленческая должность", "Юридическое лицо", "Должность (юр.)"]
    parsed = parse_link_file(
        [
            head,
            ["Специалист", ENTITY, ""],  # 2: управленческая и юрлицо без юр. должности
            ["", ENTITY, None],  # 3: только юрлицо
            ["Специалист", ENTITY, "Синт-Инженер"],  # 4
        ]
    )
    assert parsed.management_only == 2
    assert [r.row_no for r in parsed.rows] == [4]


def test_parse_link_file_position_without_entity() -> None:
    """Юр. должность без юрлица не определить — 422 с номерами строк (R7)."""
    head: list[object] = ["Управленческая должность", "Юридическое лицо", "Должность (юр.)"]
    rows: list[list[object]] = [
        head,
        ["Специалист", "", "Синт-Инженер"],  # 2
        ["Специалист", ENTITY, "Синт-Инженер"],  # 3
        ["", None, "Синт-Техник"],  # 4
    ]
    with pytest.raises(AppError) as err:
        parse_link_file(rows)
    assert err.value.status == 422
    assert err.value.detail == "«Должность (юр.)» без «Юридическое лицо» — строки 2, 4"


def test_parse_link_file_rate_rounding_and_empty() -> None:
    head: list[object] = ["Управленческая должность", "Юридическое лицо", "Должность (юр.)"]
    head.append("Количество ставок")
    parsed = parse_link_file(
        [
            head,
            ["", ENTITY, "Синт-Инженер", 0.333],
            ["", ENTITY, "Синт-Техник", None],
            ["", ENTITY, "Синт-Мастер", " 1,255 "],
        ]
    )
    assert [r.rate for r in parsed.rows] == [Decimal("0.33"), None, Decimal("1.26")]


FORBIDDEN = set('\\/:*?"<>|«»')


def test_safe_filename() -> None:
    taken: set[str] = set()
    name = safe_filename(["ООО «Синт/1»", "Синт-Отдел", "Синт-Инженер"], "docx", taken)
    assert name == "ДИ_ООО _Синт_1__Синт-Отдел_Синт-Инженер.docx"

    # длинная должность: без запрещённых символов, не длиннее 120, расширение сохраняется
    long_parts = ["ООО «Синт/1»", "Синт: отдел?", "Синт-Инженер «по <всему>» " * 20]
    long_name = safe_filename(long_parts, "docx", taken)
    assert len(long_name) <= 120 and long_name.endswith(".docx")
    assert not FORBIDDEN & set(long_name)

    # дубль — _2, _3 (в пределах 120 и после усечения), имена не повторяются
    again = safe_filename(long_parts, "docx", taken)
    third = safe_filename(long_parts, "docx", taken)
    assert again.endswith("_2.docx") and third.endswith("_3.docx")
    assert len({long_name, again, third}) == 3 and max(map(len, (again, third))) <= 120
    assert safe_filename(["ООО «Синт/1»", "Синт-Отдел", "Синт-Инженер"], "docx", taken) == (
        "ДИ_ООО _Синт_1__Синт-Отдел_Синт-Инженер_2.docx"
    )


def test_safe_filename_details() -> None:
    taken: set[str] = set()
    # пустое подразделение не оставляет двойного разделителя; управляющие символы — «_»
    assert (
        safe_filename(["ООО", "", "Синт\tИнженер\x00"], ".docx", taken)
        == "ДИ_ООО_Синт Инженер_.docx"
    )
    # регистр не различает имена: распаковка на macOS / Windows перезаписала бы файл
    assert safe_filename(["ооо", "", "синт"], "docx", taken) == "ДИ_ооо_синт.docx"
    assert safe_filename(["ООО", "", "СИНТ"], "docx", taken) == "ДИ_ООО_СИНТ_2.docx"
    # переопределение направления письма (U+202E) заменяется
    assert "\u202e" not in safe_filename(["ООО\u202eexe.", "", "Синт"], "docx", set())


def test_safe_component() -> None:
    assert safe_component("ООО «Синт/1»", "Без юрлица") == "ООО _Синт_1_"
    assert safe_component("  Синт   отдел ", "Без подразделения") == "Синт отдел"
    # пустое, точки и «..» (выход из каталога архива) не допускаются
    for bad in ("", "   ", ".", "..", " . . "):
        assert safe_component(bad, "Без подразделения") == "Без подразделения"
    assert len(safe_component("С" * 300, "x")) == 100


def test_split_lines() -> None:
    assert split_lines("Синт-1\n\n  Синт-2  \r\n   \nСинт-3") == ["Синт-1", "Синт-2", "Синт-3"]
    assert split_lines(None) == [] and split_lines("") == [] and split_lines(" \n ") == []


def test_format_rate() -> None:
    assert format_rate(None) == ""
    assert format_rate(Decimal("1.00")) == "1"
    assert format_rate(Decimal("0.50")) == "0,5"
    assert format_rate(Decimal("1.25")) == "1,25"
    assert format_rate(Decimal("10.00")) == "10"
    assert format_rate(Decimal("0.00")) == "0"
