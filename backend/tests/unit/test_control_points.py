"""Контрольные точки (спринт 38, ADR-28): нормализация названия, вид точки, разбор строки
и листа «Контрольные точки», отпечаток удалений, комментарий журнала. Названия — только
синтетика."""

import io
from typing import Any

import pytest
from openpyxl import Workbook

from app.services.control_points import (
    MAX_POINTS,
    SHEET,
    TITLES,
    SheetRow,
    links_comment,
    name_key,
    parse_kind,
    parse_points_xlsx,
    parse_row,
)
from app.services.process_import import fingerprint, removal_fingerprint
from tests.fixtures.process_forms import HEADERS, ROWS


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("Синт-веха", "синт-веха"),
        ("  СИНТ-Веха  ", "синт-веха"),
        ("Синт \t веха\n итог", "синт веха итог"),
        ("Straße", "strasse"),  # casefold, не lower
        ("", ""),
    ],
)
def test_name_key(name: str, key: str) -> None:
    assert name_key(name) == key


@pytest.mark.parametrize(
    ("raw", "kind"),
    [
        ("Веха", "milestone"),
        (" КОНТРОЛЬ ", "control"),
        ("решение", "decision"),
        ("milestone", "milestone"),
        ("Milestone ", "milestone"),
        (None, None),
        ("  ", None),
    ],
)
def test_parse_kind(raw: object, kind: str | None) -> None:
    assert parse_kind(raw) == kind


@pytest.mark.parametrize("raw", ["Этап", "веха!", 1])
def test_parse_kind_rejects(raw: object) -> None:
    with pytest.raises(ValueError):
        parse_kind(raw)


def raw(**over: Any) -> dict[str, Any]:
    base = {
        "process_number": "2.1",
        "process_name": "Синт-игнорируется",
        "name": "Синт-веха",
        "kind": "Веха",
        "description": None,
        "responsible": None,
        "note": None,
    }
    return {**base, **over}


def test_parse_row_values() -> None:
    item = parse_row(
        7,
        raw(
            process_number=" 2.1.3. ",
            name="  Синт-\nвеха ",
            description="Синт-описание\r\nвторая",
            responsible=" Инженер — Блок — Стройка ",
            note="\xa0Синт-примечание ",
        ),
    )
    assert item == SheetRow(
        row=7,
        number="2.1.3",
        name="Синт- веха",
        key="синт- веха",
        kind="milestone",
        description="Синт-описание\nвторая",
        responsible="Инженер — Блок — Стройка",
        note="Синт-примечание",
    )
    assert parse_row(2, raw(process_number=3.0)) == "number_not_text"  # любое дробное число
    assert parse_row(2, raw(process_number=2, kind="")) == "type_end"  # целое — уровень 1


@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"process_number": 2.1}, "number_not_text"),
        ({"process_number": None}, "bad_number"),
        ({"process_number": "2.x"}, "bad_number"),
        ({"process_number": "02.1"}, "bad_number"),
        ({"process_number": "3"}, "type_end"),
        ({"name": None}, "no_point"),
        ({"name": "  \n "}, "no_point"),
        ({"name": "я" * 201}, "name_too_long"),
        ({"kind": "Этап"}, "bad_kind"),
        ({"description": "я" * 2001}, "description_too_long"),
        ({"note": "я" * 2001}, "note_too_long"),
    ],
)
def test_parse_row_errors(over: dict[str, Any], code: str) -> None:
    assert parse_row(2, raw(**over)) == code


def test_parse_row_limits() -> None:
    item = parse_row(2, raw(name="я" * 200, description="я" * 2000, note="я" * 2000))
    assert isinstance(item, SheetRow)


def xlsx(rows: list[list[Any]] | None, header: list[str] | None = None) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(HEADERS)
    for r in ROWS[:10]:
        ws.append(r)
    if rows is not None:
        sheet = wb.create_sheet(SHEET)
        sheet.append(header or list(TITLES.values()))
        for r in rows:
            sheet.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def line(number: Any, name: str, kind: str | None = None, desc: str | None = None) -> list[Any]:
    return [number, None, name, kind, desc, None, None]


def test_parse_sheet_absent_and_bad_header() -> None:
    assert parse_points_xlsx(xlsx(None)) is None
    bad = parse_points_xlsx(xlsx([line("2.1", "Синт")], header=["Процесс (№ БП)", "Вид"]))
    assert bad is not None
    assert (bad.rows, bad.errors) == ([], [{"row": 1, "code": "bad_header"}])
    # шапка — без учёта регистра и пробелов, столбцы в любом порядке
    header = [t.upper() + " " for t in reversed(TITLES.values())]
    shuffled = parse_points_xlsx(xlsx([list(reversed(line("2.1", "Синт", "Веха")))], header))
    assert shuffled is not None
    assert shuffled.errors == [] and shuffled.rows[0].kind == "milestone"


def test_parse_sheet_row_rules() -> None:
    parsed = parse_points_xlsx(
        xlsx(
            [
                line("2.1", "Синт-веха", "Веха", "Синт-описание"),
                line("2.1", " СИНТ-ВЕХА "),  # та же точка у процесса
                line("3.1", "Синт-веха", None, "Синт-описание"),  # не указан вид — не конфликт
                line("3.1.1", "Синт-веха", "Решение"),  # другой вид
                line("1.1", "Синт-веха", None, "Синт-другое"),  # другое описание
                line("1", "Синт-тип"),
                line(2.1, "Синт-число"),
            ]
        )
    )
    assert parsed is not None
    assert [(r.row, r.number) for r in parsed.rows] == [(2, "2.1"), (4, "3.1")]
    assert parsed.errors == [
        {"row": 3, "code": "duplicate"},
        {"row": 5, "code": "point_conflict"},
        {"row": 6, "code": "point_conflict"},
        {"row": 7, "code": "type_end"},
        {"row": 8, "code": "number_not_text"},
    ]


def test_parse_sheet_too_many_per_process() -> None:
    rows = [line("2.1", f"Синт-{i}", "Веха") for i in range(MAX_POINTS + 1)]
    rows.append(line("3.1", "Синт-0"))  # другой процесс — без ограничения
    parsed = parse_points_xlsx(xlsx(rows))
    assert parsed is not None
    assert len(parsed.rows) == MAX_POINTS + 1
    assert parsed.errors == [{"row": MAX_POINTS + 2, "code": "too_many"}]


def test_removal_fingerprint_with_point_links() -> None:
    assert removal_fingerprint([], [], []) is None
    assert removal_fingerprint(["3.1"], [], []) == fingerprint(["3.1"])
    only_points = removal_fingerprint([], [], [5])
    assert only_points is not None
    assert only_points != removal_fingerprint([], [5], [])  # связь и привязка с одним id
    assert removal_fingerprint(["3.1"], [1], [5, 2]) == removal_fingerprint(["3.1"], [1], [2, 5])


def test_links_comment() -> None:
    assert links_comment(2, 1, 0) == "контрольные точки: +2 −1"
    assert links_comment(0, 0, 3) == "контрольные точки: +0 −0, изменено 3"
