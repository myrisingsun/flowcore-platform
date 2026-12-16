"""Разбор заполненного запроса (Прил. 2): DOCX/PDF → черновик формы. Без БД."""

import json
import logging
import time
from datetime import date
from typing import Any

import pytest

from app.core.errors import AppError
from app.core.logging import JsonFormatter
from app.services.params import params_schema
from app.services.request_parse import (
    SCAN_DETAIL,
    normalize_param,
    parse_date,
    parse_number,
    parse_request_file,
)
from tests.fixtures import request_forms as rf
from tests.golden.loader import GOLDEN_DIR, load_case

CODES = [f"P{i:02d}" for i in range(1, 27)]
SOURCES = {
    "template.docx": rf.template_docx,
    "form.pdf": rf.form_pdf,
}


def clean(text: str | None) -> str:
    return " ".join((text or "").split())


def parse(name: str, data: bytes) -> dict[str, Any]:
    started = time.perf_counter()
    draft = parse_request_file(name, data)
    assert time.perf_counter() - started <= 3
    return draft


def test_example_params_match_golden_case_01() -> None:
    """Параметры учебной формы ЧС-2026-001 = case_01 без K и фаз F1…F5 (их в форме нет)."""
    golden = load_case(GOLDEN_DIR / "case_01_all_phases.json")["object_params"]
    assert {k: v for k, v in golden.items() if k.startswith("P")} == rf.PARAMS
    assert set(golden) - set(rf.PARAMS) == {"K", "F1", "F2", "F3", "F4", "F5"}


@pytest.mark.parametrize("name", list(SOURCES))
def test_example_form_fully_recognized(name: str) -> None:
    draft = parse(name, SOURCES[name]())
    assert draft["params"] == rf.PARAMS
    assert draft["milestones"] == rf.expected_milestones()
    assert draft["request_date"] == date(2026, 10, 15)
    assert draft["initiator"] == rf.INITIATOR
    assert draft["basis"] == rf.BASIS
    assert draft["object_name"] == rf.OBJECT_NAME
    assert draft["object_type"] == rf.OBJECT_TYPE
    assert draft["current_stage"] == rf.STAGE
    assert clean(draft["special_conditions"]) == rf.SPECIAL
    assert draft["phases"] is None
    assert set(CODES) <= set(draft["recognized"])
    assert draft["unrecognized"] == [] and draft["warnings"] == []
    assert rf.FIO not in json.dumps(draft, default=str, ensure_ascii=False)


def test_manual_docx_merged_cells_and_extra_rows() -> None:
    """Свой порядок строк, объединённые ячейки, строки-группы и пустые строки, «Р» кириллицей,
    значения «65000», «9 000,0», «Бизнес», «ГЕНПОДРЯД», «01.01.2027 г.»."""
    draft = parse("manual.docx", rf.manual_docx())
    assert draft["params"] == rf.PARAMS
    assert draft["milestones"] == rf.expected_milestones()
    assert draft["unrecognized"] == [{"field": "P27", "raw": "Своя строка инициатора 5"}]
    assert (draft["initiator"], draft["basis"], draft["object_type"]) == (
        rf.INITIATOR,
        rf.BASIS,
        rf.OBJECT_TYPE,
    )
    assert draft["special_conditions"] == rf.SPECIAL
    assert rf.FIO not in json.dumps(draft, default=str, ensure_ascii=False)


def test_pdf_without_table_lines_parsed_by_codes() -> None:
    draft = parse("form.pdf", rf.form_pdf(borders=False))
    assert draft["params"] == rf.PARAMS
    assert draft["milestones"] == rf.expected_milestones()
    assert clean(draft["special_conditions"]) == rf.SPECIAL


def test_unrecognized_values_listed_not_guessed() -> None:
    bad = {"P02": "нет данных", "P03": "-5", "P10": "эконом", "P11": "в 2027 году", "P26": ""}
    draft = parse("bad.docx", rf.manual_docx(overrides=bad))
    got = {u["field"]: u["raw"] for u in draft["unrecognized"]}
    assert got == {"P27": "Своя строка инициатора 5"} | bad
    assert not set(bad) & set(draft["params"]) and not set(bad) & set(draft["recognized"])
    assert len([c for c in draft["recognized"] if c.startswith("P")]) == 26 - len(bad)


def test_rule_warnings_from_domain_params() -> None:
    draft = parse("w.docx", rf.manual_docx(overrides={"P04": "50 000", "P07": "600"}))
    assert {w["code"] for w in draft["warnings"]} == {"P04+P05<=P03", "P07+P08+P09==P06"}
    assert draft["params"]["P04"] == 50000


def test_initiator_without_position_not_extracted() -> None:
    draft = parse("i.docx", rf.manual_docx(initiator=rf.FIO))
    assert draft["initiator"] is None
    assert {"field": "initiator", "raw": ""} in draft["unrecognized"]
    assert "initiator_position" in {w["code"] for w in draft["warnings"]}
    assert rf.FIO not in json.dumps(draft, default=str, ensure_ascii=False)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("65 000", 65000),
        ("65 000", 65000),
        ("9 000,5", 9000.5),
        ("9000.25", 9000.25),
        ("0", 0),
        ("1 234 567", 1234567),
        ("65 000 м²", 65000),
        ("-5", None),
        ("65 00", None),
        ("много", None),
    ],
)
def test_parse_number(text: str, expected: Any) -> None:
    assert parse_number(text, "м²") == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("«15» октября 2026 г.", date(2026, 10, 15)),
        ("15 октября 2026", date(2026, 10, 15)),
        ("«1» мая 2027 г.", date(2027, 5, 1)),
        ("15.10.2026", date(2026, 10, 15)),
        ("2026-10-15", date(2026, 10, 15)),
        ("01.2027", date(2027, 1, 1)),
        ("31.02.2026", None),
        ("когда-нибудь", None),
    ],
)
def test_parse_date(text: str, expected: date | None) -> None:
    assert parse_date(text) == expected


@pytest.mark.parametrize(
    ("code", "raw", "expected"),
    [
        ("P10", "  БИЗНЕС ", "бизнес"),
        ("P22", "Генподряд  +  прямые договоры", "генподряд + прямые договоры"),
        ("P24", "НЕТ", "нет"),
        ("P25", "возможно", None),
        ("P11", "01.01.2027", "2027-01-01"),
        ("P20", "9 000", 9000),
    ],
)
def test_normalize_param(code: str, raw: str, expected: Any) -> None:
    assert normalize_param(code, raw, params_schema()) == expected


def test_scan_without_text_layer_is_422() -> None:
    with pytest.raises(AppError) as exc:
        parse_request_file("scan.pdf", rf.scan_pdf())
    assert exc.value.status == 422 and exc.value.detail == SCAN_DETAIL


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("request.txt", b"P01 3"),
        ("request.doc", b"\xd0\xcf\x11\xe0 old word"),
        ("request.pdf", b"PK\x03\x04 not a pdf"),
        ("request.docx", b"PK\x03\x04 broken zip"),
        ("request.pdf", b"%PDF-1.7 broken"),
        ("request", b"%PDF-1.7"),
    ],
)
def test_wrong_or_broken_file_is_422(name: str, data: bytes) -> None:
    with pytest.raises(AppError) as exc:
        parse_request_file(name, data)
    assert exc.value.status == 422


def test_logs_have_counts_only(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO):
        parse_request_file("form.pdf", rf.form_pdf())
        parse_request_file("template.docx", rf.template_docx())
    formatter = JsonFormatter()
    lines = [formatter.format(r) for r in caplog.records]
    assert any('"request_parsed"' in line for line in lines)
    for line in lines:
        for secret in (rf.FIO, "ФИО", rf.INITIATOR, rf.OBJECT_NAME):
            assert secret not in line
