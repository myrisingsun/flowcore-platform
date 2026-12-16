"""Расчётное ядро, калибровочный режим (ARCHITECTURE §6.2, шаги 1–8). Чистые функции."""

from collections.abc import Mapping, Sequence
from decimal import Context, Decimal, localcontext

from app.domain.calc.drivers import DRIVER_CONTRIBUTIONS, ZERO, ContribContext
from app.domain.calc.rounding import units_from_fte
from app.domain.calc.types import (
    CalcResult,
    DriverDef,
    DriverValue,
    ObjectParams,
    PositionDef,
    PositionResult,
    Totals,
)
from app.domain.reference import norm_status

DECIMAL_CONTEXT = Context(prec=28)
AGGREGATE_DRIVER = "D20"


def calculate(
    positions: Sequence[PositionDef],
    drivers: Sequence[DriverDef],
    settings: Mapping[str, Decimal],
    facts: Mapping[str, int],
    obj: ObjectParams,
) -> CalcResult:
    with localcontext(DECIMAL_CONTEXT):
        return _calculate(positions, drivers, settings, facts, obj)


def _driver_values(
    drivers: Sequence[DriverDef], settings: Mapping[str, Decimal], obj: ObjectParams
) -> dict[str, DriverValue]:
    """Шаги 1–3: вклад объекта, S0, S1 (кроме D20 — второй проход)."""
    ctx = ContribContext(obj=obj, settings=settings)
    bases: dict[str, Decimal | None] = {d.code: d.base_value for d in drivers}
    contrib = {code: fn(ctx) for code, fn in DRIVER_CONTRIBUTIONS.items()}

    s0: dict[str, Decimal] = {}
    for code in DRIVER_CONTRIBUTIONS:
        base = bases.get(code)
        s0[code] = base if base is not None else ZERO
    if bases.get("D17") is None:
        s0["D17"] = settings.get("G02", ZERO)
    s0["D19"] = settings.get("G01", ZERO)
    s0["D25"] = s0["D08"] + s0["D21"]

    s1 = {code: s0[code] + contrib[code] for code in DRIVER_CONTRIBUTIONS}
    s1["D19"] = s0["D19"]
    s1["D25"] = s1["D08"] + s1["D21"]
    return {code: DriverValue(s0[code], s1[code]) for code in DRIVER_CONTRIBUTIONS}


def _position(
    pos: PositionDef,
    fact: int,
    driver: DriverValue | None,
    base_for_norm: Decimal | None,
    g09: Decimal,
) -> PositionResult:
    """Шаги 4–6 для одной должности."""
    status = norm_status(pos.calc_type, pos.norm_input, base_for_norm, fact)
    if driver is None and status not in ("fixed", "undefined"):
        status = "undefined"  # драйвер не задан — норматив не определён

    norm: Decimal | None = None
    if status == "input":
        norm = pos.norm_input
    elif status == "from_fact" and base_for_norm is not None:
        norm = base_for_norm / Decimal(fact)

    if status == "fixed":
        fte0 = fte1 = Decimal(pos.base_min)
        units0 = units1 = pos.base_min
    elif status == "undefined" or norm is None or driver is None:
        fte0 = fte1 = Decimal(max(pos.base_min, fact))
        units0 = units1 = max(pos.base_min, fact)
    else:
        fte0 = driver.s0 / norm
        fte1 = driver.s1 / norm
        units0 = max(pos.base_min, units_from_fte(fte0, g09))
        units1 = max(pos.base_min, units_from_fte(fte1, g09))

    is_driver = pos.calc_type == "driver"
    return PositionResult(
        key=pos.key,
        business_unit=pos.business_unit,
        subdivision=pos.subdivision,
        department=pos.department,
        block=pos.block,
        name=pos.name,
        calc_type=pos.calc_type,
        driver_code=pos.driver_code,
        fact=fact,
        base_min=pos.base_min,
        norm_applied=norm,
        norm_status=status,
        driver_s0=driver.s0 if is_driver and driver else None,
        driver_s1=driver.s1 if is_driver and driver else None,
        fte_s0=fte0,
        fte_s1=fte1,
        units_s0=units0,
        units_s1=units1,
    )


def _add(total: Totals, r: PositionResult) -> Totals:
    return Totals(
        fact=total.fact + r.fact,
        units_s0=total.units_s0 + r.units_s0,
        units_s1=total.units_s1 + r.units_s1,
        fte_s0=total.fte_s0 + r.fte_s0,
        fte_s1=total.fte_s1 + r.fte_s1,
    )


def _calculate(
    positions: Sequence[PositionDef],
    drivers: Sequence[DriverDef],
    settings: Mapping[str, Decimal],
    facts: Mapping[str, int],
    obj: ObjectParams,
) -> CalcResult:
    g09 = settings.get("G09", ZERO)
    values = _driver_values(drivers, settings, obj)

    def run(pos: PositionDef, base_override: Decimal | None = None) -> PositionResult:
        code = pos.driver_code if pos.calc_type == "driver" else None
        driver = values.get(code) if code else None
        base = base_override if base_override is not None else (driver.s0 if driver else None)
        return _position(pos, facts.get(pos.key, 0), driver, base, g09)

    by_key: dict[str, PositionResult] = {}
    # Проход 1: все должности, кроме драйвера D20.
    for pos in positions:
        if pos.driver_code != AGGREGATE_DRIVER:
            by_key[pos.key] = run(pos)

    # Шаг 7: D20 = сумма штатных единиц; база норматива = сумма факта тех же должностей.
    first_pass = list(by_key.values())
    values[AGGREGATE_DRIVER] = DriverValue(
        Decimal(sum(r.units_s0 for r in first_pass)),
        Decimal(sum(r.units_s1 for r in first_pass)),
    )
    d20_fact_base = Decimal(sum(r.fact for r in first_pass))
    for pos in positions:
        if pos.driver_code == AGGREGATE_DRIVER:
            by_key[pos.key] = run(pos, d20_fact_base)

    # Шаг 8: итоги в порядке входных позиций.
    results = [by_key[p.key] for p in positions]
    by_bu: dict[str, Totals] = {}
    by_sub: dict[tuple[str, str], Totals] = {}
    total = Totals()
    for r in results:
        by_bu[r.business_unit] = _add(by_bu.get(r.business_unit, Totals()), r)
        sub_key = (r.business_unit, r.subdivision)
        by_sub[sub_key] = _add(by_sub.get(sub_key, Totals()), r)
        total = _add(total, r)
    return CalcResult(results, values, by_bu, by_sub, total)
