from decimal import Decimal as D

import pytest

from app.domain.calc import units_from_fte
from app.domain.calc.rounding import round3

G09 = D("0.3")


@pytest.mark.parametrize(
    ("fte", "units"),
    [
        ("1.3", 1),  # 1.3 - 0.3 = 1.0
        ("1.3001", 1),  # 1.0001 -> round3 = 1.000 -> ceil = 1
        ("1.2999", 1),
        ("1.5", 2),
        ("0.29", 0),  # ниже порога
        ("0.3", 0),
        ("0.3004", 0),  # 0.0004 -> 0.000
        ("0.3005", 1),  # 0.0005 -> 0.001 (half up) -> 1
        ("0", 0),
        ("-2", 0),
        ("2.6", 3),
    ],
)
def test_units_from_fte(fte: str, units: int) -> None:
    assert units_from_fte(D(fte), G09) == units


@pytest.mark.parametrize(
    ("value", "units"),
    [("1.3", 2), ("1.3001", 2), ("1.2999", 2), ("1.0004", 1), ("1.0005", 2), ("0.29", 1), ("0", 0)],
)
def test_units_from_diff_zero_threshold(value: str, units: int) -> None:
    assert units_from_fte(D(value), D(0)) == units


def test_round_half_up_not_bankers() -> None:
    assert round3(D("0.0025")) == D("0.003")
    assert round3(D("0.0035")) == D("0.004")
