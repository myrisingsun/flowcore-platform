"""Условия и сценарии (спринт 39, ADR-29): нормализация названия, разделители, разбор и запись
столбца «Условия», строки и лист «Условия», сопоставление ячейки со справочником. Названия —
только синтетика."""

import io
from typing import Any

import pytest
from openpyxl import Workbook

from app.db.models import ProcessCondition, ProcessConditionValue
from app.services.process_conditions import (
    MAX_ELEMENT_VALUES,
    SHEET,
    TITLES,
    ConditionPlan,
    Dictionary,
    SheetRow,
    counts_comment,
    empty_report,
    flow_comment,
    format_cell,
    has_separator,
    name_key,
    parse_cell,
    parse_conditions_xlsx,
    parse_row,
    uses_text,
)


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("Синт-Генподряд", "синт-генподряд"),
        ("  СИНТ-генподряд  ", "синт-генподряд"),
        ("Синт \t генподряд\n свой", "синт генподряд свой"),
        ("Straße", "strasse"),
        ("", ""),
    ],
)
def test_name_key(name: str, key: str) -> None:
    assert name_key(name) == key


@pytest.mark.parametrize(
    ("name", "bad"),
    [("Синт-а:б", True), ("Синт;", True), ("|Синт", True), ("Синт-а/б, в (г)", False)],
)
def test_has_separator(name: str, bad: bool) -> None:
    assert has_separator(name) is bad


@pytest.mark.parametrize(
    ("raw", "groups"),
    [
        (None, {}),
        ("", {}),
        ("   ", {}),
        ("Синт-Г: свой", {"синт-г": {"свой"}}),
        (
            " Синт-Г : Свой |внешний ;Синт-П: есть",
            {"синт-г": {"свой", "внешний"}, "синт-п": {"есть"}},
        ),
        ("Синт-Г: свой;", {"синт-г": {"свой"}}),  # пустая часть пропускается
        ("Синт-Г: свой; ;Синт-Г: внешний", {"синт-г": {"свой", "внешний"}}),
        ("Синт-Г: свой | свой", {"синт-г": {"свой"}}),
        ("Синт-Г:\nсвой\n|\nвнешний", {"синт-г": {"свой", "внешний"}}),
    ],
)
def test_parse_cell(raw: object, groups: dict[str, set[str]]) -> None:
    assert parse_cell(raw) == groups


@pytest.mark.parametrize(
    "raw",
    ["Синт-Г", "Синт-Г свой", ": свой", "Синт-Г:", "Синт-Г: свой |", "Синт-Г: а: б", "Синт-Г: |"],
)
def test_parse_cell_rejects(raw: str) -> None:
    with pytest.raises(ValueError):
        parse_cell(raw)


def test_format_cell_round_trip() -> None:
    groups = [("Синт-Генподряд", ["собственный", "внешний"]), ("Синт-Паркинг", ["есть"])]
    text = format_cell(groups)
    assert text == "Синт-Генподряд: собственный | внешний; Синт-Паркинг: есть"
    assert parse_cell(text) == {
        "синт-генподряд": {"собственный", "внешний"},
        "синт-паркинг": {"есть"},
    }
    assert format_cell([]) is None
    assert format_cell([("Синт-Г", [])]) is None


def test_comments_and_uses_text() -> None:
    assert counts_comment(2, 1) == "условия: +2 −1"
    assert flow_comment(7, 0, 3) == "связь №7, условия: +0 −3"
    uses = {"processes": 2, "flows": 0, "scenarios": 1, "gate_artifacts": 0}
    text = "Значение используется: процессов 2, связей 0, сценариев 1"
    assert uses_text("Значение", uses) == text
    gates = {**uses, "gate_artifacts": 3}  # спринт 56: только когда есть
    assert uses_text("Значение", gates) == f"{text}, артефактов гейтов 3"


def raw(**over: Any) -> dict[str, Any]:
    return {"condition": "Синт-Г", "value": "свой", "description": None, **over}


def test_parse_row() -> None:
    item = parse_row(4, raw(condition="  Синт-\nГ ", value=" свой ", description="Синт\nописание"))
    assert item == SheetRow(row=4, condition="Синт- Г", value="свой", description="Синт\nописание")


@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"condition": None}, "no_condition"),
        ({"condition": "  "}, "no_condition"),
        ({"value": None}, "no_value"),
        ({"condition": "Синт:Г"}, "bad_name"),
        ({"value": "свой;внешний"}, "bad_name"),
        ({"value": "свой|внешний"}, "bad_name"),
        ({"condition": "я" * 101}, "name_too_long"),
        ({"value": "я" * 101}, "name_too_long"),
        ({"description": "я" * 2001}, "description_too_long"),
    ],
)
def test_parse_row_errors(over: dict[str, Any], code: str) -> None:
    assert parse_row(2, raw(**over)) == code


def test_parse_row_limits() -> None:
    assert isinstance(parse_row(2, raw(condition="я" * 100, description="я" * 2000)), SheetRow)


def book(rows: list[list[Any]] | None, header: list[str] | None = None) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(["№ БП", "Наименование бизнес-процесса", "Условия"])
    ws.append(["2.1", "Синт-процесс", "Синт-Г: свой"])
    if rows is not None:
        sheet = wb.create_sheet(SHEET)
        sheet.append(header or list(TITLES.values()))
        for r in rows:
            sheet.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_parse_sheet() -> None:
    assert parse_conditions_xlsx(book(None)) is None
    parsed = parse_conditions_xlsx(
        book(
            [
                ["Синт-Г", "свой", "Синт-описание"],
                ["Синт-Г", None, None],
                ["Синт-Г", "внешний", None],
                ["Синт:П", "есть", None],
            ]
        )
    )
    assert parsed is not None
    assert [(r.row, r.condition, r.value, r.description) for r in parsed.rows] == [
        (2, "Синт-Г", "свой", "Синт-описание"),
        (4, "Синт-Г", "внешний", None),
    ]
    assert parsed.errors == [{"row": 3, "code": "no_value"}, {"row": 5, "code": "bad_name"}]
    # шапка в другом порядке и регистре — узнаётся
    parsed = parse_conditions_xlsx(
        book([["Синт-описание", "Синт-Г", "свой"]], ["ОПИСАНИЕ условия", "условие", " Значение "])
    )
    assert parsed is not None and [(r.condition, r.value) for r in parsed.rows] == [
        ("Синт-Г", "свой")
    ]
    # лист с этим названием без шапки — bad_header, строки не читаются
    parsed = parse_conditions_xlsx(book([["Синт-Г", "свой"]], ["Условие", "Значение"]))
    assert parsed is not None
    assert (parsed.rows, parsed.errors) == ([], [{"row": 1, "code": "bad_header"}])


def dictionary() -> Dictionary:
    g = ProcessCondition(id=1, name="Синт-Г", name_key="синт-г", sort=1)
    p = ProcessCondition(id=2, name="Синт-П", name_key="синт-п", sort=2)
    values = [
        ProcessConditionValue(id=11, condition_id=1, name="свой", name_key="свой", sort=1),
        ProcessConditionValue(id=12, condition_id=1, name="внешний", name_key="внешний", sort=2),
        ProcessConditionValue(id=21, condition_id=2, name="есть", name_key="есть", sort=1),
    ]
    return Dictionary([g, p], values)


def test_dictionary_cell_and_order() -> None:
    d = dictionary()
    assert d.cell([21, 12, 11]) == "Синт-Г: свой | внешний; Синт-П: есть"
    assert d.cell([12]) == "Синт-Г: внешний"
    assert d.cell([]) is None
    assert d.cell([11, 11, 999]) == "Синт-Г: свой"  # повтор и чужой id не учитываются
    assert {c: [v.id for v in vs] for c, vs in d.by_condition.items()} == {1: [11, 12], 2: [21]}
    assert sorted([21, 12, 11], key=d.order().__getitem__) == [11, 12, 21]
    assert d.keys()[21] == ("синт-п", "есть")


def test_plan_resolve() -> None:
    plan = ConditionPlan(empty_report(True), dictionary())
    plan.new_values.append((("синт-новое", "да"), "да"))
    assert plan.resolve({}) == set()
    assert plan.resolve({"синт-г": {"свой"}, "синт-новое": {"да"}}) == {
        ("синт-г", "свой"),
        ("синт-новое", "да"),
    }
    assert plan.resolve({"синт-г": {"нет такого"}}) is None
    assert plan.resolve({"синт-нет": {"свой"}}) is None
    many = {f"синт-{i}": {"свой"} for i in range(MAX_ELEMENT_VALUES + 1)}
    plan.new_values.extend(((k, "свой"), "свой") for k in many)
    assert plan.resolve(many) is None  # больше 200 значений у элемента
