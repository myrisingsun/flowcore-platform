import json
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.db.models import BusinessUnit, Driver, Position, Setting, Subdivision

CALC_TYPES = {"Фикс": "fixed", "Драйвер": "driver"}


@dataclass
class SeedReport:
    created: dict[str, int] = field(default_factory=dict)


def _dec(value: Any) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def _text(value: Any) -> str | None:
    """В seed load_phase/rationale — формулы Excel («=X8-W8»), не данные; пропускаем."""
    if value is None or (isinstance(value, str) and value.startswith("=")):
        return None
    return str(value)


def _load(path: Path, name: str) -> dict[str, Any]:
    with (path / name).open(encoding="utf-8") as f:
        return json.load(f)  # type: ignore[no-any-return]


async def load_seed(session: AsyncSession, path: Path, contour: str = DEVELOPER) -> SeedReport:
    """Идемпотентная загрузка справочников в контур. Существующие записи не перезаписываются
    (правки администратора сохраняются), недостающие — добавляются по ключам."""
    drivers = _load(path, "drivers.json")["drivers"]
    settings = _load(path, "params.json")["portfolio_params"]
    positions = _load(path, "positions.json")["positions"]
    report = SeedReport()

    # драйверы
    have = set(
        (await session.execute(select(Driver.code).where(Driver.contour == contour))).scalars()
    )
    new = [d for d in drivers if d["code"] not in have]
    session.add_all(
        Driver(
            contour=contour,
            code=d["code"],
            name=d["name"],
            unit=d.get("unit"),
            logic=d.get("logic"),
            base_value=_dec(d.get("base_value")),
            base_value_source=d.get("base_value_source"),
        )
        for d in new
    )
    report.created["drivers"] = len(new)

    # настройки G01–G09
    have = set(
        (await session.execute(select(Setting.code).where(Setting.contour == contour))).scalars()
    )
    new_s = [s for s in settings if s["code"] not in have]
    session.add_all(
        Setting(
            contour=contour,
            code=s["code"],
            name=s.get("name"),
            value=_dec(s.get("default")),
            unit=s.get("unit"),
            comment=s.get("comment"),
        )
        for s in new_s
    )
    report.created["settings"] = len(new_s)

    # БЮ и подразделения выводятся из positions.json, порядок — по первому появлению
    bus = {
        b.name: b
        for b in (
            await session.execute(select(BusinessUnit).where(BusinessUnit.contour == contour))
        ).scalars()
    }
    created_bu = 0
    for p in positions:
        if p["business_unit"] not in bus:
            bu = BusinessUnit(contour=contour, name=p["business_unit"], sort=len(bus) + 1)
            session.add(bu)
            bus[bu.name] = bu
            created_bu += 1
    await session.flush()
    report.created["business_units"] = created_bu

    subs = {
        (s.business_unit_id, s.name): s
        for s in (
            await session.execute(select(Subdivision).where(Subdivision.contour == contour))
        ).scalars()
    }
    created_sub = 0
    for p in positions:
        k = (bus[p["business_unit"]].id, p["subdivision"])
        if k not in subs:
            sub = Subdivision(contour=contour, business_unit_id=k[0], name=k[1], sort=len(subs) + 1)
            session.add(sub)
            subs[k] = sub
            created_sub += 1
    await session.flush()
    report.created["subdivisions"] = created_sub

    have_keys = set(
        (await session.execute(select(Position.key).where(Position.contour == contour))).scalars()
    )
    created_pos = 0
    for p in positions:
        if p["key"] in have_keys:
            continue
        have_keys.add(p["key"])
        session.add(
            Position(
                contour=contour,
                key=p["key"],
                subdivision_id=subs[(bus[p["business_unit"]].id, p["subdivision"])].id,
                department=p["department"],
                block=p.get("block"),
                name=p["position"],
                calc_type=CALC_TYPES[p["calc_type"]],
                driver_code=p.get("driver"),
                norm_input=_dec(p.get("norm_input")),
                norm_source=p.get("norm_source"),
                base_min=int(p.get("base_min") or 0),
                load_phase=_text(p.get("load_phase")),
                rationale=_text(p.get("rationale")),
                fm_row_n=p.get("fm_row"),
                is_active=True,
            )
        )
        created_pos += 1
    report.created["positions"] = created_pos

    await session.commit()
    return report
