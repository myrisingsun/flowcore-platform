import json
from typing import Any

from app.domain.params import check_rules, validate_params
from tests.golden.loader import SEED_DIR

SPEC: dict[str, Any] = json.loads((SEED_DIR / "params.json").read_text(encoding="utf-8"))
RULES = SPEC["validation"]


def test_valid_params_and_empty_values():
    params = {"P01": 3, "P02": "65000,5", "P03": None, "P10": " Бизнес ", "P11": "2027-01-01"}
    params |= {"P24": "ДА", "F1": 1, "K": ""}
    assert validate_params(params, SPEC) == []


def test_invalid_values_reported_per_field():
    params = {"P01": "много", "P02": -1, "P10": "люкс", "P11": "01.01.2027", "P99": 1, "P03": True}
    issues = {i.fields[0]: i for i in validate_params(params, SPEC)}
    assert set(issues) == {"P01", "P02", "P10", "P11", "P99", "P03"}
    assert issues["P99"].code == "unknown_param"
    assert "комфорт" in issues["P10"].message


def test_rules_ok():
    params = {"P03": 100, "P04": 60, "P05": 40, "P06": 10, "P07": 5, "P08": 3, "P09": 2}
    assert check_rules(params, RULES) == []


def test_rules_violation_reports_fields():
    params = {"P03": 100, "P04": 60, "P05": 50, "P06": 10, "P07": 5, "P08": 3, "P09": 1}
    warnings = {w.code: w for w in check_rules(params, RULES)}
    assert set(warnings) == {"P04+P05<=P03", "P07+P08+P09==P06"}
    assert warnings["P04+P05<=P03"].fields == ("P04", "P05", "P03")
    assert "110" in warnings["P04+P05<=P03"].message


def test_empty_params_satisfy_rules():
    assert check_rules({}, RULES) == []
