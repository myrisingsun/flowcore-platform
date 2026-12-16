"""Валидация параметров запроса по seed/params.json (чистые функции, без I/O)."""

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from app.domain.calc.types import norm_text, to_decimal

MAX_VALUE = Decimal(10) ** 12
RULE_RE = re.compile(r"^([A-Z0-9+]+)(<=|==)([A-Z0-9+]+)$")


@dataclass(frozen=True, slots=True)
class Issue:
    code: str
    fields: tuple[str, ...]
    message: str


def _is_empty(value: object) -> bool:
    return value is None or (isinstance(value, str) and value.strip() == "")


def _number_error(value: object) -> str | None:
    if isinstance(value, bool) or not isinstance(value, int | float | Decimal | str):
        return "Ожидается число"
    if isinstance(value, str):
        text = value.strip().replace(",", ".")
        try:
            number = Decimal(text)
        except ArithmeticError:
            return "Ожидается число"
    else:
        number = Decimal(str(value))
    if not number.is_finite():
        return "Ожидается конечное число"
    if number < 0:
        return "Значение не может быть отрицательным"
    if number >= MAX_VALUE:
        return "Слишком большое значение"
    return None


def validate_params(params: Mapping[str, Any], spec: Mapping[str, Any]) -> list[Issue]:
    """Ошибки типов и перечислений (блокируют сохранение). Пустое значение допустимо."""
    enums: Mapping[str, list[str]] = spec.get("enums", {})
    dates = {p["code"] for p in spec["object_params"] if p.get("unit") == "дата"}
    known = {p["code"] for p in spec["object_params"]} | {p["code"] for p in spec["phases"]} | {"K"}
    issues: list[Issue] = []
    for code, value in params.items():
        if code not in known:
            issues.append(Issue("unknown_param", (code,), "Неизвестный параметр"))
            continue
        if _is_empty(value):
            continue
        message: str | None
        if code in enums:
            allowed = {norm_text(v) for v in enums[code]}
            ok = isinstance(value, str) and norm_text(value) in allowed
            message = None if ok else "Допустимые значения: " + ", ".join(enums[code])
        elif code in dates:
            try:
                date.fromisoformat(str(value).strip())
                message = None
            except ValueError:
                message = "Ожидается дата в формате ГГГГ-ММ-ДД"
        else:
            message = _number_error(value)
        if message:
            issues.append(Issue("invalid_value", (code,), message))
    return issues


def _fmt(value: Decimal) -> str:
    return format(value.normalize(), "f")


def check_rules(params: Mapping[str, Any], rules: list[str]) -> list[Issue]:
    """Предупреждения по правилам вида `P04+P05<=P03`, `P07+P08+P09==P06`."""
    warnings: list[Issue] = []
    for rule in rules:
        m = RULE_RE.match(rule)
        if m is None:
            continue
        left_codes, op, right_codes = m.group(1).split("+"), m.group(2), m.group(3).split("+")
        left = sum((to_decimal(params.get(c)) for c in left_codes), Decimal(0))
        right = sum((to_decimal(params.get(c)) for c in right_codes), Decimal(0))
        lhs, rhs = " + ".join(left_codes), " + ".join(right_codes)
        if op == "<=" and left > right:
            msg = f"{lhs} = {_fmt(left)} превышает {rhs} = {_fmt(right)}"
        elif op == "==" and left != right:
            msg = f"{lhs} = {_fmt(left)} не равно {rhs} = {_fmt(right)}"
        else:
            continue
        warnings.append(Issue(rule, tuple(left_codes + right_codes), msg))
    return warnings
