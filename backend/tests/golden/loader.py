"""Загрузка seed и эталонных кейсов для расчётного ядра (без БД)."""

import json
from decimal import Decimal
from pathlib import Path
from typing import Any

from app.domain.calc import DriverDef, ObjectParams, PositionDef

REPO_ROOT = Path(__file__).resolve().parents[3]
SEED_DIR = REPO_ROOT / "docs" / "seed"
GOLDEN_DIR = REPO_ROOT / "docs" / "tests" / "golden"

CALC_TYPES = {"Фикс": "fixed", "Драйвер": "driver"}
STATUSES = {
    "Фикс": "fixed",
    "Ввод": "input",
    "Из факта (не подтв.)": "from_fact",
    "Не определён → принят факт": "undefined",
}


def load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh, parse_float=Decimal)


def load_positions() -> list[PositionDef]:
    result: list[PositionDef] = []
    for p in load_json(SEED_DIR / "positions.json")["positions"]:
        norm = p["norm_input"]
        result.append(
            PositionDef(
                key=p["key"],
                calc_type=CALC_TYPES[p["calc_type"]],  # type: ignore[arg-type]
                driver_code=p["driver"],
                norm_input=None if norm is None else Decimal(norm),
                base_min=int(p["base_min"]),
                business_unit=p["business_unit"],
                subdivision=p["subdivision"],
                department=p["department"],
                block=p["block"] or "",
                name=p["position"],
            )
        )
    return result


def load_drivers() -> list[DriverDef]:
    return [
        DriverDef(
            code=d["code"],
            base_value=None if d["base_value"] is None else Decimal(d["base_value"]),
        )
        for d in load_json(SEED_DIR / "drivers.json")["drivers"]
    ]


def load_case(path: Path) -> dict[str, Any]:
    return load_json(path)  # type: ignore[no-any-return]


def case_settings(case: dict[str, Any]) -> dict[str, Decimal]:
    return {k: Decimal(v) for k, v in case["portfolio_params"].items() if v is not None}


def case_facts(case: dict[str, Any]) -> dict[str, int]:
    return {p["key"]: int(p["fact"]) for p in case["expected"]["positions"]}


def case_object(case: dict[str, Any]) -> ObjectParams:
    return ObjectParams.from_mapping(case["object_params"])
