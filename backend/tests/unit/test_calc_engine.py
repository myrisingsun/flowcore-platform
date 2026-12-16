"""Юнит-тесты движка: статусы норматива, особые драйверы, второй проход, производительность."""

import time
from decimal import Decimal as D

from app.domain.calc import DriverDef, ObjectParams, PositionDef, calculate
from tests.golden.loader import (
    GOLDEN_DIR,
    case_facts,
    case_object,
    case_settings,
    load_case,
    load_drivers,
    load_positions,
)

SETTINGS = {"G01": D(16), "G02": D(5), "G03": D("0.3"), "G09": D("0.3"), "G07": D(100000),
            "G08": D(3), "G04": D(1), "G05": D("0.8"), "G06": D("0.6")}  # fmt: skip


def pos(key: str, driver: str | None, norm: str | None = None, base_min: int = 0) -> PositionDef:
    return PositionDef(
        key=key,
        calc_type="driver" if driver else "fixed",
        driver_code=driver,
        norm_input=None if norm is None else D(norm),
        base_min=base_min,
        business_unit="БЮ",
        subdivision="Под",
    )


def test_statuses_and_fte() -> None:
    positions = [
        pos("fix", None, base_min=2),
        pos("inp", "D02", norm="2"),
        pos("fact", "D02"),
        pos("undef", "D09"),
    ]
    drivers = [DriverDef("D02", D(16)), DriverDef("D09", None)]
    obj = ObjectParams.from_mapping({"F1": 1, "F3": 1})
    facts = {"fix": 1, "inp": 3, "fact": 4, "undef": 6}
    res = {r.key: r for r in calculate(positions, drivers, SETTINGS, facts, obj).positions}

    assert (res["fix"].norm_status, res["fix"].fte_s1, res["fix"].units_s1) == ("fixed", 2, 2)
    assert res["fix"].driver_s0 is None
    assert res["inp"].norm_status == "input"
    assert (res["inp"].fte_s0, res["inp"].fte_s1) == (D(8), D("8.5"))
    assert (res["inp"].units_s0, res["inp"].units_s1) == (8, 9)  # ceil(round(8.5-0.3,3)) = 9
    assert res["fact"].norm_status == "from_fact"
    assert res["fact"].norm_applied == D(4)
    assert res["fact"].fte_s0 == D(4)
    assert res["undef"].norm_status == "undefined"
    assert res["undef"].fte_s1 == 6 and res["undef"].units_s1 == 6


def test_undefined_uses_max_of_base_min_and_fact() -> None:
    p = [pos("a", "D09", base_min=5)]
    r = calculate(p, [], SETTINGS, {"a": 2}, ObjectParams()).positions[0]
    assert (r.fte_s0, r.units_s1) == (D(5), 5)


def test_base_min_floor_on_units() -> None:
    p = [pos("a", "D02", norm="100", base_min=3)]
    r = calculate(p, [DriverDef("D02", D(1))], SETTINGS, {"a": 1}, ObjectParams()).positions[0]
    assert r.units_s0 == 3


def test_special_drivers() -> None:
    obj = ObjectParams.from_mapping(
        {"F1": 1, "F2": 1, "F5": 1, "P06": 100, "P23": 4, "P24": "да", "P01": 1, "P02": 1}
    )
    drivers = [DriverDef("D08", D(2)), DriverDef("D21", D(3)), DriverDef("D23", D(500))]
    d = calculate([], drivers, SETTINGS, {}, obj).drivers
    assert (d["D17"].s0, d["D17"].s1) == (D(5), D(6))  # база пуста -> G02
    assert (d["D19"].s0, d["D19"].s1) == (D(16), D(16))
    assert (d["D23"].s0, d["D23"].s1) == (D(500), D(530))
    assert (d["D25"].s0, d["D25"].s1) == (D(5), D(10))  # (2+4) + (3+1)


def test_d17_base_value_wins_over_g02() -> None:
    d = calculate([], [DriverDef("D17", D(9))], SETTINGS, {}, ObjectParams()).drivers
    assert d["D17"].s0 == 9


def test_d20_second_pass() -> None:
    positions = [
        pos("a", "D02", norm="1"),  # S0 = 2 FTE, S1 = 3
        pos("b", None, base_min=4),  # фикс 4
        pos("h", "D20"),  # из факта
    ]
    drivers = [DriverDef("D02", D(2))]
    obj = ObjectParams.from_mapping({"F1": 1})
    facts = {"a": 2, "b": 4, "h": 3}
    res = calculate(positions, drivers, SETTINGS, facts, obj)
    assert res.drivers["D20"].s0 == D(6)  # 2 + 4
    assert res.drivers["D20"].s1 == D(7)  # ceil(round(3-0.3)) = 3, + 4
    h = res.positions[2]
    assert h.norm_status == "from_fact"
    assert h.norm_applied == D(2)  # факт первого прохода 2 + 4 = 6, делим на факт h = 3
    assert h.fte_s0 == D(3)
    assert h.fte_s1 == D(7) / D(2)


def test_totals_by_bu_and_subdivision() -> None:
    a = PositionDef("a", "fixed", base_min=1, business_unit="X", subdivision="s1")
    b = PositionDef("b", "fixed", base_min=2, business_unit="X", subdivision="s2")
    c = PositionDef("c", "fixed", base_min=3, business_unit="Y", subdivision="s3")
    res = calculate([a, b, c], [], SETTINGS, {"a": 1, "b": 1, "c": 5}, ObjectParams())
    assert res.by_business_unit["X"].units_s1 == 3
    assert res.by_business_unit["Y"].dev_fact == -2
    assert res.by_subdivision[("X", "s2")].fact == 1
    assert res.total.units_s0 == 6 and res.total.delta_units == 0


def test_performance_100_runs_218_positions() -> None:
    case = load_case(GOLDEN_DIR / "case_01_all_phases.json")
    positions, drivers = load_positions(), load_drivers()
    settings, facts, obj = case_settings(case), case_facts(case), case_object(case)
    assert len(positions) == 218
    start = time.perf_counter()
    for _ in range(100):
        calculate(positions, drivers, settings, facts, obj)
    mean_ms = (time.perf_counter() - start) * 1000 / 100
    assert mean_ms < 50, f"среднее {mean_ms:.1f} мс"
