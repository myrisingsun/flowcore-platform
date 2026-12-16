"""Риски должности (спринт 27): GET /risk/positions/{key}/risks — владелец, контроль,
ответственный за мероприятие; удалённые риски и слитые мероприятия не учитываются; роль —
в контуре запроса, риски другого контура не видны; без ФИО. Синтетическая книга v3."""

import json
from datetime import UTC, datetime
from typing import Any

import httpx
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import RiskPositionRiskOut
from app.db import risk_models as rm
from tests.api.test_risk_import import DEV, MC, login
from tests.api.test_risk_linking import setup
from tests.fixtures.risk_linking_org import SURNAMES

API = "/api/v1"
KEY = "Синт-департамент|Синт-блок|Синт-должность / контроль"  # ключ со «/» — путь :path
URL = f"{API}/risk/positions/{KEY}/risks"


async def _risks(db: AsyncSession) -> list[rm.Risk]:
    rows = await db.execute(
        select(rm.Risk).where(rm.Risk.contour == "mc", rm.Risk.deleted_at.is_(None))
    )
    return sorted(rows.scalars(), key=lambda r: int(r.code.split("-")[1]))


def _action(code: str, status: str, key: str | None, **kw: Any) -> rm.Action:
    return rm.Action(
        contour="mc",
        code=code,
        name=f"Мероприятие {code}",
        status=status,
        origin="manual",
        origin_ref=code,
        responsible_position_key=key,
        **kw,
    )


async def test_position_risks(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
) -> None:
    await setup(client)
    r1, r2, r3, r4, r5 = (await _risks(db))[:5]
    chosen = [r.id for r in (r1, r2, r3, r4, r5)]
    await db.execute(delete(rm.ActionRisk).where(rm.ActionRisk.risk_id.in_(chosen)))
    r1.owner_position_key = KEY
    r1.control_position_keys = [*(r1.control_position_keys or []), KEY]
    r2.control_position_keys = [KEY]
    r4.owner_position_key = KEY
    r4.deleted_at = datetime.now(UTC)  # удалённый риск — не попадает
    acts = [
        _action("M-9001", "planned", KEY),  # r3: ответственный, открыто
        _action("M-9002", "done", "Другая|должность|"),  # r3: закрыто
        _action("M-9003", "in_progress", None),  # r1: открыто, без ответственного
        _action("M-9004", "cancelled", KEY),  # r2: закрыто, но ответственный — роль action
        _action("M-9005", "planned", KEY),  # r5: слито в M-9001 — не учитывается
    ]
    db.add_all(acts)
    await db.flush()
    acts[4].merged_into_id = acts[0].id
    for a, risk in zip(acts, (r3, r3, r1, r2, r5), strict=True):
        db.add(rm.ActionRisk(action_id=a.id, risk_id=risk.id, contour="mc", origin="manual"))
    await db.commit()

    r = await client.get(URL, headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    items = [RiskPositionRiskOut.model_validate(i) for i in r.json()]
    got = {i.code: (i.roles, i.actions_open, i.risk_id) for i in items}
    assert got == {
        r1.code: (["owner", "control"], 1, r1.id),
        r2.code: (["control", "action"], 0, r2.id),
        r3.code: (["action"], 1, r3.id),
    }
    # сортировка: зона от красной к зелёной (без оценки — в конце), затем код
    rank = {"red": 0, "orange": 1, "yellow": 2, "green": 3}
    keys = [(rank.get(i.zone or "", 4), int(i.code.split("-")[1])) for i in items]
    assert keys == sorted(keys)
    assert all(i.zone and i.zone_name and i.score is not None for i in items)  # оценки книги
    text = json.dumps(r.json(), ensure_ascii=False)
    assert not any(name in text for name in SURNAMES)  # без ФИО

    # неизвестная должность — пустой список
    other = await client.get(f"{API}/risk/positions/Нет|такой|должности/risks", headers=MC)
    assert other.status_code == 200 and other.json() == []


async def test_position_risks_access(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
) -> None:
    assert (await client.get(URL, headers=MC)).status_code == 401
    await login(client, "viewer")  # роль только в developer: модуль рисков есть и там
    r = await client.get(URL, headers=DEV)
    assert r.status_code == 200 and r.json() == []
    assert (await client.get(URL, headers=MC)).status_code == 403
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")
    assert (await client.get(URL, headers=MC)).status_code == 200  # гость читает (ADR-22)
    await client.post(f"{API}/auth/logout")
    await login(client, "both_admin")
    assert (await client.get(URL, headers=DEV)).json() == []
    assert (await client.get(URL, headers=MC)).status_code == 200
    long_key = "x" * 501
    assert (
        await client.get(f"{API}/risk/positions/{long_key}/risks", headers=MC)
    ).status_code == 422
