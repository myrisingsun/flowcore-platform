"""Чистые функции методологии рисков (FR-M-04, 06, 07, 09, 11): проверка карты зон, анализ
влияния, дифф версий, нормо-срок грейда. Карта — как в книге v3 (синтетика той же карты)."""

import pytest

from app.domain.risk import (
    DEFAULT_RANKS,
    CurrentAssessment,
    DiffItem,
    check_zone_map,
    diff_versions,
    impact,
    parse_norm_term,
    reassess,
)
from tests.fixtures.risk_v3_book import ZONE_CODES, ZONE_MAP, risks

V3_CELLS = {code: ZONE_CODES[name] for code, name in ZONE_MAP.items()}


def current() -> list[CurrentAssessment]:
    return [
        CurrentAssessment(r.code, r.level, r.prob, r.priority, r.score, ZONE_CODES[r.zone])
        for r in risks()
    ]


def test_v3_map_has_no_warnings() -> None:
    assert len(V3_CELLS) == 25
    assert check_zone_map(V3_CELLS, DEFAULT_RANKS) == []


def test_zone_only_by_map() -> None:
    # A5: балл 5 — оранжевая; C2: балл 6 — жёлтая (зона не из балла)
    assert reassess(5, "A", DEFAULT_RANKS, V3_CELLS) == ("A5", 5, "orange")
    assert reassess(2, "C", DEFAULT_RANKS, V3_CELLS) == ("C2", 6, "yellow")
    assert reassess(2, "Z", DEFAULT_RANKS, V3_CELLS) is None


def test_incomplete_and_unknown_zone() -> None:
    cells = dict(V3_CELLS)
    del cells["C3"]
    cells["D1"] = "purple"
    warnings = check_zone_map(cells, DEFAULT_RANKS)
    assert {(w.kind, w.cell) for w in warnings} == {("incomplete", "C3"), ("unknown_zone", "D1")}


def test_non_monotonic() -> None:
    cells = {**V3_CELLS, "B4": "green"}  # было orange: ниже, чем B3 (yellow) и A4 (yellow)
    warnings = check_zone_map(cells, DEFAULT_RANKS)
    assert {(w.kind, w.cell) for w in warnings} == {("non_monotonic", "B4")}
    assert len(warnings) == 2  # по уровню (B3 → B4) и по вероятности (A4 → B4)
    assert all(w.message for w in warnings)


def test_impact_unchanged_map() -> None:
    result = impact(current(), DEFAULT_RANKS, V3_CELLS)
    assert result.rows == () and result.zone_changed == 0
    assert result.total == len(risks())


def test_impact_one_cell_exact_risks() -> None:
    # меняется только ячейка B2 — в анализе ровно риски с кодом B2
    affected = sorted(r.code for r in risks() if r.priority == "B2")
    assert affected
    result = impact(current(), DEFAULT_RANKS, {**V3_CELLS, "B2": "orange"})
    assert [row.risk for row in result.rows] == affected
    assert result.zone_changed == len(affected)
    row = result.rows[0]
    assert (row.old_code, row.old_score, row.old_zone) == ("B2", 4, "yellow")
    assert (row.new_code, row.new_score, row.new_zone) == ("B2", 4, "orange")


def test_impact_rank_change_changes_score_only() -> None:
    ranks = {**DEFAULT_RANKS, "A": 2, "B": 1}
    result = impact(current(), ranks, V3_CELLS)
    codes = {r.code for r in risks() if r.prob in ("A", "B")}
    assert {row.risk for row in result.rows} == codes
    assert result.zone_changed == 0


def test_diff_versions() -> None:
    a = {
        "zone_map": {"B2": {"zone": "yellow"}, "C2": {"zone": "yellow"}},
        "rating": {"params": {"rating_base": "10", "rating_divisor": "3"}},
        "grades": {"A": {"norm_value": "3", "norm_unit": "work_days"}},
    }
    b = {
        "zone_map": {"B2": {"zone": "orange"}, "C2": {"zone": "yellow"}},
        "rating": {"params": {"rating_base": "10", "rating_divisor": "4"}},
        "grades": {"B": {"norm_value": "14", "norm_unit": "work_days"}},
    }
    assert diff_versions(a, b) == [
        DiffItem("zone_map", "B2", "zone", "changed", "yellow", "orange"),
        DiffItem("rating", "params", "rating_divisor", "changed", "3", "4"),
        DiffItem("grades", "A", "", "removed", "norm_value: 3; norm_unit: work_days", None),
        DiffItem("grades", "B", "", "added", None, "norm_value: 14; norm_unit: work_days"),
    ]
    assert diff_versions(a, a) == []


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("≤ 3 р.д. / немедленно", (3, "work_days")),
        ("≤ 14 р.д.", (14, "work_days")),
        ("Реакция ≤ 2 ч", (2, "hours")),
        ("локализация ≤ 30 мин", (30, "minutes")),
        ("6 месяцев", (6, "months")),
        ("1–3 мес.", (None, None)),  # диапазон — неоднозначно
        ("≤ 30 дней", (None, None)),  # календарные дни — нет такой единицы
        ("Реакция ≤ 2 ч; акт ≤ 24 ч", (None, None)),
        ("Немедленно", (None, None)),
        (None, (None, None)),
    ],
)
def test_parse_norm_term(text: str | None, expected: tuple[int | None, str | None]) -> None:
    assert parse_norm_term(text) == expected
