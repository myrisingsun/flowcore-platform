"""Юнит-тесты вклада объекта: по одному на каждый из 25 драйверов."""

from decimal import Decimal as D

import pytest

from app.domain.calc import DRIVER_CONTRIBUTIONS, ObjectParams
from app.domain.calc.drivers import ContribContext

SETTINGS = {
    "G01": D(16),
    "G03": D("0.3"),
    "G04": D(1),
    "G05": D("0.8"),
    "G06": D("0.6"),
    "G07": D(100000),
    "G08": D(3),
    "G09": D("0.3"),
}
FULL = {
    "P01": 3, "P02": 65000, "P06": 720, "P08": 20, "P10": "бизнес", "P17": 20, "P19": 150,
    "P21": 450, "P23": 25, "P24": "да", "P25": "да", "P26": 2, "K": 1,
    "F1": 1, "F2": 1, "F3": 1, "F4": 1, "F5": 1,
}  # fmt: skip


def contrib(code: str, params: dict[str, object], settings: dict[str, D] | None = None) -> D:
    ctx = ContribContext(ObjectParams.from_mapping(params), settings or SETTINGS)
    return DRIVER_CONTRIBUTIONS[code](ctx)


def test_registry_has_25_drivers() -> None:
    assert list(DRIVER_CONTRIBUTIONS) == [f"D{i:02d}" for i in range(1, 26)]


# (код, вклад при полном наборе, вклад при выключенных фазах/пустых параметрах)
CASES = [
    ("D01", D(1), D(1)),
    ("D02", D(1), D(0)),
    ("D03", D("1") * 1 * D("0.8"), D(0)),  # P01=3 >= G08 -> KM=2
    ("D04", D(3), D(0)),
    ("D05", D(65), D(0)),
    ("D06", D(3), D(0)),
    ("D07", D(450), D(0)),
    ("D08", D(25), D(0)),
    ("D09", D(1), D(0)),
    ("D10", D(720), D(0)),
    ("D11", D(20), D(0)),
    ("D12", D(20), D(0)),
    ("D13", D(150), D(0)),
    ("D14", D(1), D(0)),
    ("D15", D(720), D(0)),
    ("D16", D(2), D(0)),
    ("D17", D(1), D(0)),
    ("D18", D(1), D(0)),
    ("D19", D(0), D(0)),
    ("D20", D(0), D(0)),
    ("D21", D(1), D(0)),
    ("D22", D(1), D(0)),
    ("D23", D(216), D(0)),
    ("D24", D(1), D(0)),
    ("D25", D(26), D(0)),
]


@pytest.mark.parametrize(("code", "full", "empty"), CASES)
def test_contribution(code: str, full: D, empty: D) -> None:
    params = dict(FULL)
    if code == "D03":
        full = D(2) * D("0.8")  # KM=2 (P01>=G08), KC=G05
    assert contrib(code, params) == full
    assert contrib(code, {}) == empty


def test_all_25_covered() -> None:
    assert [c for c, _, _ in CASES] == list(DRIVER_CONTRIBUTIONS)


def test_km_thresholds() -> None:
    small = {"P01": 1, "P02": 1000, "F1": 1, "P10": "премиум"}
    assert contrib("D03", small) == D(1)
    assert contrib("D03", {**small, "P02": 100000}) == D(2)  # P02 >= G07
    assert contrib("D03", {**small, "P01": 3}) == D(2)  # P01 >= G08


def test_kc_classes_case_and_spaces_insensitive() -> None:
    base = {"P01": 1, "P02": 1, "F1": 1}
    assert contrib("D03", {**base, "P10": " Комфорт "}) == D("0.6")
    assert contrib("D03", {**base, "P10": "ПРЕМИУМ"}) == D(1)
    assert contrib("D03", {**base, "P10": "иное"}) == D(1)
    assert contrib("D03", {**base, "P10": ""}) == D(1)


def test_yes_no_enums_normalized() -> None:
    assert contrib("D17", {"P24": "  ДА "}) == 1
    assert contrib("D18", {"P25": "нет"}) == 0


def test_d04_min_three() -> None:
    assert contrib("D04", {"F1": 1, "P01": 2}) == 2
    assert contrib("D04", {"F1": 1, "P01": 9}) == 3


def test_d08_by_design_or_construction() -> None:
    assert contrib("D08", {"F1": 1, "P23": 7}) == 7
    assert contrib("D08", {"F2": 1, "P23": 7}) == 7
    assert contrib("D08", {"F3": 1, "P23": 7}) == 0


def test_k_empty_is_one_and_applied() -> None:
    base = {"F2": 1, "P21": 100}
    assert contrib("D07", {**base, "K": None}) == 100
    assert contrib("D07", base) == 100
    assert contrib("D07", {**base, "K": "0.5"}) == 50


def test_empty_numeric_params_are_zero() -> None:
    assert contrib("D10", {"F3": 1, "P06": None}) == 0
    assert contrib("D10", {"F3": 1, "P06": ""}) == 0


def test_d22_d24_phases() -> None:
    assert contrib("D22", {"F5": 1}) == 0
    assert contrib("D22", {"F4": 1}) == 1
    assert contrib("D24", {"F3": 1}) == 0
    assert contrib("D24", {"F5": 1}) == 1
