"""Срезы и пакет к комитету (спринт 21) — правки по ревью: защита заголовков выгрузок от
formula injection, строгая проверка ячейки среза (без эха значения), конфликт параметров
реестра ячейки с фильтром среза, средний балл профиля процесса (ROUND(…;1) как лист 4),
протокол: раздел «Оценены впервые» и маскирование свободных текстов. Данные вымышленные."""

from datetime import date, datetime
from typing import Any

import pytest
from openpyxl import Workbook

from app.core.errors import AppError
from app.db import risk_models as rm
from app.domain.risk import PERSON_MASK
from app.services.export import _table
from app.services.risk_analytics import merge_registry, parse_cells, valid_key
from app.services.risk_linking import _profile
from app.services.risk_package import protocol_context

FIO = "Тестов Тест Тестович"


def test_table_header_formula_is_text() -> None:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    _table(ws, [('=HYPERLINK("http://x","y")', None), ("Число", None)], [[1, 2]])
    head = ws.cell(row=1, column=1)
    assert head.data_type == "s" and head.value.startswith("=HYPERLINK")
    assert ws.cell(row=1, column=2).value == "Число"


@pytest.mark.parametrize(
    "raw",
    [
        "category:7", "category:n:0123456789abcdef", "owner:p:0123456789abcdef",
        "owner:t:fedcba9876543210", "priority:B4", "process:2.2", "zone:orange",
        "flag:clarify", "actions:no_plan", "action_origin:registry_q", "consequence:ФИН",
        "version:1.0", "snapshot:12", "legal_entity:none",
    ],
)  # fmt: skip
def test_cell_valid(raw: str) -> None:
    dim, _, key = raw.partition(":")
    assert parse_cells([raw]) == [(dim, key)]


@pytest.mark.parametrize(
    "raw",
    [
        f"owner:{FIO}", f"owner:p:{FIO}", f"category:n:{FIO}", f"consequence:{FIO}",
        "priority:Z9", "priority:a4", "zone:purple", "category:abc", "process:2.2 x",
        "owner:p:" + "a" * 16 + "0", "legal_entity:1" * 30, f"{FIO}:1", "zone", "zone:",
    ],
)  # fmt: skip
def test_cell_invalid_without_echo(raw: str) -> None:
    with pytest.raises(AppError) as exc:
        parse_cells([raw])
    assert exc.value.status == 422
    detail = str(exc.value.detail)
    key = raw.partition(":")[2]
    assert "Тестов" not in detail and (not key or key not in detail)


def test_cell_key_formats() -> None:
    assert valid_key("owner", "none") and not valid_key("owner", "p:" + "A" * 16)
    assert not valid_key("snapshot", "1" * 11)


def test_merge_registry_conflicts_with_slice_filter() -> None:
    cell = [("priority", "B4")]
    assert merge_registry("current", {}, cell) == {"priority": ["B4"]}
    assert merge_registry("current", {"priority": ["A4"]}, cell) is None
    assert merge_registry("current", {"priority": ["a4", "b4"]}, cell) == {"priority": ["B4"]}
    no_plan = [("actions", "no_plan")]
    assert merge_registry("current", {"no_plan": False}, no_plan) is None
    assert merge_registry("current", {"no_plan": True}, no_plan) == {"no_plan": ["true"]}
    assert merge_registry("current", {"zone": ["red"]}, [("zone", "orange")]) is None
    assert merge_registry("current", {"category_id": [3]}, [("category", "4")]) is None
    assert merge_registry("current", {"category_id": [3]}, [("category", "3")]) == {
        "category_id": ["3"]
    }
    # другой параметр — фильтр среза сохраняется, ячейка его сужает
    assert merge_registry("current", {"zone": ["orange"]}, cell) == {"priority": ["B4"]}
    owner = [("owner", "p:0123456789abcdef")]
    positions = {"p:0123456789abcdef": "Отдел|Блок|Инженер"}
    assert merge_registry("current", {}, owner, positions) == {
        "owner_position_key": ["Отдел|Блок|Инженер"]
    }
    assert merge_registry("current", {"owner_position_key": ["Другая"]}, owner, positions) is None
    assert merge_registry("current", {}, owner) is None  # должность ключа неизвестна


def test_process_profile_avg_round_half_up() -> None:
    briefs = [{"score": s, "zone_code": "yellow", "owner_vacant": False} for s in (2, 2, 2, 3)]
    assert _profile(briefs)["avg_score"] == 2.3  # 2.25 -> 2.3, а не 2.2 (round() Python)
    briefs = [{"score": s, "zone_code": "yellow", "owner_vacant": False} for s in (1, 2)]
    assert _profile(briefs)["avg_score"] == 1.5


def _item(code: str, name: str, prio: str | None, score: int | None, zone: str | None) -> Any:
    return {"code": code, "name": name, "priority_code": prio, "score": score, "zone_code": zone}


def test_protocol_first_assessed_and_masking() -> None:
    before = rm.Snapshot(
        id=1, snapshot_date=date(2026, 9, 1), payload={"risks": [
            _item("R-01", "Авария", "A4", 4, "yellow"),
            _item("R-02", f"Риск ({FIO})", None, None, None),
            _item("R-03", "Пожар", "B4", 8, "orange"),
        ]},
    )  # fmt: skip
    after = rm.Snapshot(
        id=2, snapshot_date=date(2026, 10, 1), payload={"version": {"number": "1.0"}, "risks": [
            _item("R-01", "Авария", "E4", 20, "red"),
            _item("R-02", f"Риск ({FIO})", "B3", 6, "yellow"),
            _item("R-03", f"Пожар — доложил {FIO}", "B4", 8, "orange"),
        ]},
    )  # fmt: skip
    meeting = rm.CommitteeMeeting(
        meeting_date=date(2026, 10, 2), protocol_ref=f"П-7 (секретарь {FIO})", participants=None
    )
    names = {"yellow": "Жёлтая", "red": "Красная", "orange": "Оранжевая"}
    ctx = protocol_context(meeting, after, before, names, [], [], datetime(2026, 10, 2, 12))
    assert [c["code"] for c in ctx["changes"]] == ["R-01"]
    assert ctx["first_assessed"] == [
        {"code": "R-02", "name": f"Риск ({PERSON_MASK})", "after": "B3 · Жёлтая"}
    ]
    assert ctx["first_note"] == "1"
    assert ctx["protocol_ref"] == f"П-7 (секретарь {PERSON_MASK})"
    assert "Тестов" not in repr(ctx)
    first = protocol_context(None, after, None, names, [], [], datetime(2026, 10, 2, 12))
    assert first["first_assessed"] == [] and first["first_note"] == "предыдущего снимка нет"
