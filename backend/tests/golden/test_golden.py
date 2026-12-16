"""Эталонные кейсы Excel-модели v0.9: сравнение по каждой должности, драйверам и БЮ."""

from decimal import Decimal

import pytest

from app.domain.calc import calculate
from tests.golden.loader import (
    GOLDEN_DIR,
    STATUSES,
    case_facts,
    case_object,
    case_settings,
    load_case,
    load_drivers,
    load_positions,
)

CASE_FILES = sorted(GOLDEN_DIR.glob("case_*.json"))


def _close(actual: Decimal | None, expected: object, tol: Decimal, what: str) -> None:
    if expected is None:
        assert actual is None, what
        return
    assert actual is not None, what
    assert abs(actual - Decimal(expected)) <= tol, f"{what}: {actual} != {expected}"  # type: ignore[call-overload]


def test_three_cases_present() -> None:
    assert len(CASE_FILES) == 3


@pytest.mark.parametrize("path", CASE_FILES, ids=lambda p: p.stem)
def test_case(path) -> None:  # type: ignore[no-untyped-def]
    case = load_case(path)
    tol = Decimal(case["tolerance"]["fte"])
    exp = case["expected"]
    positions = load_positions()
    result = calculate(
        positions, load_drivers(), case_settings(case), case_facts(case), case_object(case)
    )

    assert len(result.positions) == len(exp["positions"]) == 218
    by_key = {r.key: r for r in result.positions}
    for e in exp["positions"]:
        r = by_key[e["key"]]
        k = e["key"]
        assert r.units_s0 == e["units_s0"], f"{k} units_s0"
        assert r.units_s1 == e["units_s1"], f"{k} units_s1"
        assert r.delta_units == e["delta_units"], f"{k} delta_units"
        assert r.fact == e["fact"], f"{k} fact"
        assert r.norm_status == STATUSES[e["norm_status"]], f"{k} norm_status"
        _close(r.fte_s0, e["fte_s0"], tol, f"{k} fte_s0")
        _close(r.fte_s1, e["fte_s1"], tol, f"{k} fte_s1")
        _close(r.delta_fte, e["delta_fte"], tol, f"{k} delta_fte")
        _close(r.driver_s0, e["driver_s0"], tol, f"{k} driver_s0")
        _close(r.driver_s1, e["driver_s1"], tol, f"{k} driver_s1")
        _close(r.norm_applied, e["norm_applied"], tol, f"{k} norm_applied")

    for code, e in exp["drivers"].items():
        _close(result.drivers[code].s0, e["S0"], tol, f"{code} S0")
        _close(result.drivers[code].s1, e["S1"], tol, f"{code} S1")

    for name, e in exp["by_business_unit"].items():
        t = result.total if name == "ИТОГО" else result.by_business_unit[name]
        assert t.fact == e["fact"], f"{name} fact"
        assert t.units_s0 == e["units_s0"], f"{name} units_s0"
        assert t.units_s1 == e["units_s1"], f"{name} units_s1"
        assert t.delta_units == e["delta_units"], f"{name} delta_units"
        _close(t.delta_fte, e["delta_fte"], tol, f"{name} delta_fte")
    assert set(result.by_business_unit) == set(exp["by_business_unit"]) - {"ИТОГО"}
