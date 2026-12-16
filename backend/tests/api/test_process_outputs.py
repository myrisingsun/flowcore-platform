"""Выходы процесса и их распределение по последователям (спринт 43, ADR-33): справочник
выходов, создание выхода с получателями, набор связи (PUT /links), удаление связи,
переименование и удаление выхода, распределение (PUT /distribution), выход у прежнего API
связей, пределы, контуры и роли, журнал без названий, ограничения БД и миграция 0033.
Названия выходов и внешние стороны — только синтетика «Синт-…»."""

import logging
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.schemas import FlowOut, OutputOut, ProcessModelOut
from app.db.base import Base
from app.db.models import ChangeLog, ProcessFlow, ProcessFlowCondition, ProcessOutput
from app.services.process_flows import name_key
from app.services.process_import import fingerprint
from tests.api.test_process_edit import DEV, MC, get_process, patch, relogin
from tests.api.test_process_editor import create, delete, next_number, server_dump
from tests.api.test_process_flows import add_ok, edit, send, setup
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_dictionaries import artifact, flow_refs, party
from tests.fixtures.process_forms import make_process_xlsx

API = "/api/v1"
MODEL = f"{API}/process-model"
OUTPUTS = f"{MODEL}/outputs"
O1, O2, O3 = "Синт-выход 1", "Синт-выход 2", "Синт-выход 3"
PARTY = "Синт-подрядчик"


async def model(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, Any]:
    r = await client.get(MODEL, headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessModelOut.model_validate(r.json()).model_dump()


async def add_output(
    client: httpx.AsyncClient, number: str, name: str, headers: dict[str, str] = DEV, **extra: Any
) -> httpx.Response:
    return await client.post(
        OUTPUTS, json={"process_number": number, "name": name, **extra}, headers=headers
    )


async def output_ok(
    client: httpx.AsyncClient, number: str, name: str, headers: dict[str, str] = DEV, **extra: Any
) -> dict[str, Any]:
    r = await add_output(client, number, name, headers, **extra)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return OutputOut.model_validate(r.json()).model_dump()


async def put_link(
    client: httpx.AsyncClient,
    source: str,
    target: str,
    ids: list[int],
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    return await client.put(
        f"{MODEL}/links/{source}/{target}", json={"output_ids": ids}, headers=headers
    )


async def link_ok(
    client: httpx.AsyncClient, source: str, target: str, ids: list[int]
) -> list[dict[str, Any]]:
    r = await put_link(client, source, target, ids)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return [FlowOut.model_validate(f).model_dump() for f in r.json()]


async def distribute(
    client: httpx.AsyncClient,
    number: str,
    links: list[dict[str, Any]],
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    return await client.put(
        f"{MODEL}/processes/{number}/distribution", json={"links": links}, headers=headers
    )


def pair(flows: list[dict[str, Any]], source: str, target: str) -> list[dict[str, Any]]:
    return [f for f in flows if (f["source_number"], f["target_number"]) == (source, target)]


async def condition_value(client: httpx.AsyncClient) -> int:
    r = await client.post(
        f"{MODEL}/conditions", json={"name": "Синт-условие", "values": ["Синт-да"]}, headers=DEV
    )
    assert r.status_code == 201, r.text
    return int(r.json()["values"][0]["id"])


# --- создание выхода ------------------------------------------------------------------------


async def test_create_output_with_targets_replaces_unnamed_flow(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    # связь 2.1 → 3.1 без выходов — передача без названия, она запускает 3.1
    [unnamed] = await link_ok(client, "2.1", "3.1", [])
    assert (unnamed["name"], unnamed["output_id"]) == ("", None)
    assert (await edit(client, unnamed["id"], {"is_trigger": True})).status_code == 200

    out = await output_ok(
        client,
        "2.1.",
        f"  {O1} ",
        targets=["3.1", "1.1", "3.1"],
        external=[PARTY, f" {PARTY.upper()}"],
    )
    assert isinstance(out["artifact_id"], int)  # запись названия (ADR-35)
    assert out == {
        "id": out["id"],
        "process_number": "2.1",
        "artifact_id": out["artifact_id"],
        "name": O1,
        "sort": 1,
    }
    got = await model(client)
    assert got["outputs"] == [out]
    # передача без названия стала передачей выхода: id и триггер сохранены
    [to_31] = pair(got["flows"], "2.1", "3.1")
    assert (to_31["id"], to_31["output_id"], to_31["name"], to_31["is_trigger"]) == (
        unnamed["id"],
        out["id"],
        O1,
        True,
    )
    [to_11] = pair(got["flows"], "2.1", "1.1")
    assert (to_11["output_id"], to_11["name"], to_11["is_trigger"]) == (out["id"], O1, False)
    [outside] = [f for f in got["flows"] if f["target_text"]]
    assert (outside["output_id"], outside["target_text"], outside["name"]) == (out["id"], PARTY, O1)
    # без получателей — выход «не используется»: передач нет
    two = await output_ok(client, "2.1", O2)
    assert two["sort"] == 2
    assert not [f for f in (await model(client))["flows"] if f["output_id"] == two["id"]]

    cases: list[tuple[dict[str, Any], int, str]] = [
        ({"process_number": "2.1", "name": O1.upper()}, 409, "Такой выход уже есть"),
        ({"process_number": "9.9", "name": O3}, 422, "Процесс 9.9 не найден в перечне"),
        (
            {"process_number": "2", "name": O3},
            422,
            "Тип процессов не может быть источником или получателем",
        ),
        (
            {"process_number": "2.1", "name": O3, "targets": ["2.1"]},
            422,
            "Источник и получатель совпадают",
        ),
        (
            {"process_number": "2.1", "name": O3, "targets": ["2.1.1"]},
            422,
            "Связь процесса с его подпроцессом не создаётся",
        ),
        (
            {"process_number": "2.1", "name": O3, "targets": ["7.7"]},
            422,
            "Процесс 7.7 не найден в перечне",
        ),
        (
            {"process_number": "2.x", "name": O3},
            422,
            "Некорректный № БП: цифры через точку, например 1.2.3",
        ),
    ]
    for body, status, detail in cases:
        r = await client.post(OUTPUTS, json=body, headers=DEV)
        assert r.status_code == status, (body, r.text)
        assert r.json()["detail"] == detail, body
        assert r.headers["cache-control"] == "no-store"
        assert "Синт" not in r.text and "синт" not in r.text
    for body in (
        {"process_number": "2.1", "name": "   "},
        {"process_number": "2.1", "name": "я" * 501},
        {"process_number": "2.1", "name": O3, "external": ["я" * 301]},
        {"process_number": "2.1", "name": O3, "extra": 1},
    ):
        r = await client.post(OUTPUTS, json=body, headers=DEV)
        assert r.status_code == 422, (body, r.text)
        assert "яяя" not in r.text
    assert [o["id"] for o in (await model(client))["outputs"]] == [out["id"], two["id"]]
    assert await db.scalar(select(func.count()).select_from(ProcessFlow)) == 3


# --- набор связи ----------------------------------------------------------------------------


async def test_set_link_keeps_remaining_flows(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    o1, o2, o3 = [(await output_ok(client, "2.1", n))["id"] for n in (O1, O2, O3)]
    flows = await link_ok(client, "2.1", "3.1", [o3, o1, o2, o1])
    # передачи — по порядку выходов, в конце порядка контура
    assert [(f["output_id"], f["name"], f["sort"]) for f in flows] == [
        (o1, O1, 1),
        (o2, O2, 2),
        (o3, O3, 3),
    ]
    keep = flows[1]
    value = await condition_value(client)
    # текстовый триггер процесса — отдельно от отметки входа
    assert (await patch(client, "3.1", {"trigger": "Синт-событие"})).status_code == 200
    r = await edit(
        client, keep["id"], {"is_trigger": True, "note": "Синт", "condition_value_ids": [value]}
    )
    assert r.status_code == 200, r.text

    # убрать o1: передача удалена, у o2 — тот же id, условия, примечание и триггер
    flows = await link_ok(client, "2.1", "3.1", [o2, o3])
    assert [(f["id"], f["output_id"]) for f in flows] == [(keep["id"], o2), (flows[1]["id"], o3)]
    assert (flows[0]["is_trigger"], flows[0]["note"], flows[0]["condition_value_ids"]) == (
        True,
        "Синт",
        [value],
    )
    # убрать передачу-триггер: отметка пропадает вместе с ней, условия — каскадом
    assert (await get_process(client, "3.1"))["trigger_input"]["flow_id"] == keep["id"]
    flows = await link_ok(client, "2.1", "3.1", [o3])
    assert [f["output_id"] for f in flows] == [o3]
    assert not [f for f in (await model(client))["flows"] if f["is_trigger"]]
    assert await db.scalar(select(func.count()).select_from(ProcessFlowCondition)) == 0
    target = await get_process(client, "3.1")
    assert (target["trigger"], target["trigger_input"]) == ("Синт-событие", None)
    # пустой набор — связь остаётся передачей без названия; повтор ничего не меняет
    [unnamed] = await link_ok(client, "2.1", "3.1", [])
    assert (unnamed["output_id"], unnamed["name"]) == (None, "")
    logs = await db.scalar(select(func.count()).select_from(ChangeLog))
    assert [f["id"] for f in await link_ok(client, "2.1", "3.1", [])] == [unnamed["id"]]
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs
    # снова с выходом — передача без названия становится передачей выхода
    [again] = await link_ok(client, "2.1", "3.1", [o1])
    assert (again["id"], again["output_id"], again["name"]) == (unnamed["id"], o1, O1)
    # выходы остаются у процесса
    assert [o["id"] for o in (await model(client))["outputs"]] == [o1, o2, o3]

    foreign = (await output_ok(client, "1.1", O1))["id"]
    await send(client, make_process_xlsx(), headers=MC)
    mc_out = (await output_ok(client, "2.1", O1, MC))["id"]
    for source, target, ids, status, detail in (
        ("2.1", "3.1", [foreign], 422, "Выход не принадлежит процессу-источнику"),
        ("2.1", "3.1", [o1, 999999], 404, "Выход не найден"),
        ("2.1", "3.1", [mc_out], 404, "Выход не найден"),
        ("2.1", "2.1.", [o1], 422, "Источник и получатель совпадают"),
        ("2.1", "2.1.1", [o1], 422, "Связь процесса с его подпроцессом не создаётся"),
        ("2", "3.1", [], 422, "Тип процессов не может быть источником или получателем"),
        ("2.1", "9.9", [o1], 422, "Процесс 9.9 не найден в перечне"),
        ("2.x", "3.1", [o1], 422, "Некорректный № БП: цифры через точку, например 1.2.3"),
    ):
        r = await put_link(client, source, target, ids)
        assert r.status_code == status, (source, target, r.text)
        assert r.json()["detail"] == detail
        assert r.headers["cache-control"] == "no-store"
    for body in ({"output_ids": [0]}, {"output_ids": ["1"]}, {}, {"output_ids": [1] * 101}):
        r = await client.put(f"{MODEL}/links/2.1/3.1", json=body, headers=DEV)
        assert r.status_code == 422, body
    assert [f["id"] for f in pair((await model(client))["flows"], "2.1", "3.1")] == [again["id"]]


async def test_delete_link_keeps_outputs(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await setup(client)
    o1, o2 = [(await output_ok(client, "2.1", n, targets=["3.1"]))["id"] for n in (O1, O2)]
    await output_ok(client, "2.1", O3, targets=["1.1"])
    assert len(pair((await model(client))["flows"], "2.1", "3.1")) == 2
    r = await client.delete(f"{MODEL}/links/2.1/3.1", headers=DEV)
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    got = await model(client)
    assert pair(got["flows"], "2.1", "3.1") == []
    assert len(pair(got["flows"], "2.1", "1.1")) == 1  # другая связь не тронута
    assert [o["id"] for o in got["outputs"]][:2] == [o1, o2]
    r = await client.delete(f"{MODEL}/links/2.1/3.1", headers=DEV)
    assert r.status_code == 404 and r.json()["detail"] == "Связь не найдена"
    r = await client.delete(f"{MODEL}/links/2.x/3.1", headers=DEV)
    assert r.status_code == 422


# --- переименование и удаление выхода -------------------------------------------------------


async def test_rename_output_renames_flows(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    out = await output_ok(client, "2.1", O1, targets=["3.1", "1.1"], external=[PARTY])
    other = await output_ok(client, "2.1", O2)
    r = await client.patch(f"{OUTPUTS}/{out['id']}", json={"name": f" {O3} "}, headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    # выход перенаправлен на новую запись справочника «O3» (ADR-35)
    renamed = r.json()["artifact_id"]
    assert renamed not in (out["artifact_id"], other["artifact_id"])
    assert r.json() == {**out, "name": O3, "artifact_id": renamed}
    rows = await db.execute(
        select(ProcessFlow.name, ProcessFlow.name_key).where(ProcessFlow.output_id == out["id"])
    )
    assert sorted(rows.all()) == [(O3, name_key(O3))] * 3
    # регистр — та же запись справочника, написание не меняется (ADR-35); занятое
    # название — 409; пусто — 422; чужой id — 404
    r = await client.patch(f"{OUTPUTS}/{out['id']}", json={"name": O3.upper()}, headers=DEV)
    assert r.status_code == 200 and r.json()["name"] == O3
    r = await client.patch(f"{OUTPUTS}/{out['id']}", json={"name": O2.lower()}, headers=DEV)
    assert r.status_code == 409 and r.json()["detail"] == "Такой выход уже есть"
    assert "Синт" not in r.text and "синт" not in r.text
    r = await client.patch(f"{OUTPUTS}/{out['id']}", json={"name": " "}, headers=DEV)
    assert r.status_code == 422
    r = await client.patch(f"{OUTPUTS}/999999", json={"name": O1}, headers=DEV)
    assert r.status_code == 404 and r.json()["detail"] == "Выход не найден"
    names = {f["name"] for f in (await model(client))["flows"]}
    assert names == {O3}
    assert other["name"] == O2


async def test_delete_output_cascades_flows(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    o1 = await output_ok(client, "2.1", O1, targets=["3.1", "1.1"], external=[PARTY])
    o2 = await output_ok(client, "2.1", O2, targets=["3.1"])
    value = await condition_value(client)
    [first, _] = pair((await model(client))["flows"], "2.1", "3.1")
    assert first["output_id"] == o1["id"]
    r = await edit(client, first["id"], {"condition_value_ids": [value], "is_trigger": True})
    assert r.status_code == 200, r.text

    r = await client.delete(f"{OUTPUTS}/{o1['id']}", headers=DEV)
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    got = await model(client)
    assert [o["id"] for o in got["outputs"]] == [o2["id"]]
    assert [f["output_id"] for f in pair(got["flows"], "2.1", "3.1")] == [o2["id"]]
    # связь 2.1 → 1.1 без передач остаётся передачей без названия (удаляется только явно)
    [kept] = pair(got["flows"], "2.1", "1.1")
    assert (kept["output_id"], kept["name"]) == (None, "")
    assert not [f for f in got["flows"] if f["target_text"]]
    assert not [f for f in got["flows"] if f["is_trigger"]]
    assert await db.scalar(select(func.count()).select_from(ProcessFlowCondition)) == 0
    r = await client.delete(f"{OUTPUTS}/{o1['id']}", headers=DEV)
    assert r.status_code == 404 and r.json()["detail"] == "Выход не найден"


# --- распределение --------------------------------------------------------------------------


async def test_distribution_touches_only_listed_targets(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    o1, o2, o3 = [(await output_ok(client, "2.1", n))["id"] for n in (O1, O2, O3)]
    await link_ok(client, "2.1", "3.1", [o1])
    await link_ok(client, "2.1", "1.1", [o2])
    [untouched] = await link_ok(client, "2.1", "1.1.1", [o3])
    await add_ok(client, source_number="2.1", target_text=PARTY, name=O1)
    await add_ok(client, source_number="1.1", target_number="2.1", name=O1)  # вход 2.1

    links = [{"target": "3.1", "output_ids": [o1, o2]}, {"target": "1.1.", "output_ids": []}]
    r = await distribute(client, "2.1", links)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    flows = [FlowOut.model_validate(f).model_dump() for f in r.json()]
    # ответ — исходящие связи 2.1 с процессами (без внешних получателей и входов)
    assert {(f["target_number"], f["output_id"]) for f in flows} == {
        ("3.1", o1),
        ("3.1", o2),
        ("1.1", None),
        ("1.1.1", o3),
    }
    assert [f for f in flows if f["target_number"] == "1.1.1"] == [untouched]
    got = await model(client)
    assert len([f for f in got["flows"] if f["target_text"]]) == 1

    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    mc_out = (await output_ok(client, "2.1", O1, MC))["id"]
    bad_number = "Некорректный № БП: цифры через точку, например 1.2.3"
    for links, status, detail in (
        (
            [{"target": "3.1", "output_ids": []}, {"target": "3.1.", "output_ids": [o1]}],
            422,
            "Последователь указан дважды",
        ),
        (
            [{"target": "2.1.1", "output_ids": [o1]}],
            422,
            "Связь процесса с его подпроцессом не создаётся",
        ),
        ([{"target": "3.1", "output_ids": [o1, 999999]}], 404, "Выход не найден"),
        ([{"target": "3.1", "output_ids": [mc_out]}], 404, "Выход не найден"),  # чужой контур
        (
            [{"target": "1.1", "output_ids": [o1]}, {"target": "", "output_ids": []}],
            422,
            bad_number,
        ),
        ([{"target": "2.x", "output_ids": []}], 422, bad_number),
        ([{"target": "9.9", "output_ids": []}], 422, "Процесс 9.9 не найден в перечне"),
    ):
        r = await distribute(client, "2.1", links)
        assert r.status_code == status, (links, r.text)
        assert r.json()["detail"] == detail
    # ошибка — ничего не применено
    got = await model(client)
    assert {(f["target_number"], f["output_id"]) for f in pair(got["flows"], "2.1", "3.1")} == {
        ("3.1", o1),
        ("3.1", o2),
    }
    assert (await distribute(client, "9.9", [])).status_code == 422
    r = await distribute(client, "2.1", [])
    assert r.status_code == 200 and len(r.json()) == 4


# --- прежний API связей ---------------------------------------------------------------------


async def test_flow_api_finds_or_creates_output(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    a = await add_ok(client, source_number="2.1", target_number="3.1", name=O1)
    b = await add_ok(client, source_number="2.1", target_text=PARTY, name=f" {O1.upper()}")
    assert a["output_id"] is not None and b["output_id"] == a["output_id"]
    assert b["name"] == O1  # копия названия выхода
    c = await add_ok(client, source_text=PARTY, target_number="2.1", name=O2)  # вход
    d = await add_ok(client, source_number="2.1", target_number="1.1")  # без названия
    assert c["output_id"] is None and d["output_id"] is None
    assert [(o["process_number"], o["name"]) for o in (await model(client))["outputs"]] == [
        ("2.1", O1)
    ]
    # смена названия: новый выход; прежний сохраняется (у него осталась передача b)
    r = await edit(client, a["id"], {"name": O2})
    assert r.status_code == 200 and r.json()["output_id"] not in (None, a["output_id"])
    # смена источника: выход другого процесса; название убрано — выхода нет
    r = await edit(client, a["id"], {"source_number": "1.1"})
    assert r.status_code == 200, r.text
    moved = r.json()["output_id"]
    r = await edit(client, b["id"], {"name": ""})
    assert r.status_code == 200 and r.json()["output_id"] is None
    got = await model(client)
    by_id = {o["id"]: o for o in got["outputs"]}
    assert (by_id[moved]["process_number"], by_id[moved]["name"]) == ("1.1", O2)
    # O1 у 2.1 — без передач («не используется»), но остаётся
    used = {f["output_id"] for f in got["flows"]}
    unused = [o for o in got["outputs"] if o["id"] not in used]
    assert [(o["process_number"], o["name"]) for o in unused] == [("2.1", O1), ("2.1", O2)]
    r = await client.post(f"{MODEL}/flows", json={"source_number": "2.1", "name": O3}, headers=DEV)
    assert r.status_code == 422
    assert r.json()["detail"] == "Укажите получателя: процесс или внешнюю сторону"


HAS_OUTPUTS = "У связи уже есть выходы — измените набор связи"


async def test_flow_api_create_keeps_pair_rule(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Пара «процесс → процесс» через прежний API: передача с названием занимает запись
    безымянной; безымянная рядом с передачами с названием — 422."""
    await setup(client)
    value = await condition_value(client)
    plain = await add_ok(
        client,
        source_number="2.1",
        target_number="3.1",
        note="Синт-примечание",
        is_trigger=True,
        condition_value_ids=[value],
    )
    # новое не задано — сохраняются id, условия, триггер и примечание
    named = await add_ok(client, source_number="2.1", target_number="3.1", name=O1)
    assert (named["id"], named["name"], named["sort"]) == (plain["id"], O1, plain["sort"])
    assert named["output_id"] is not None
    assert (named["is_trigger"], named["note"], named["condition_value_ids"]) == (
        True,
        "Синт-примечание",
        [value],
    )
    second = await add_ok(client, source_number="2.1", target_number="3.1", name=O2)
    assert second["id"] != plain["id"]
    assert [f["name"] for f in pair((await model(client))["flows"], "2.1", "3.1")] == [O1, O2]
    # безымянная рядом с передачами с названием — 422, ничего не создано
    r = await client.post(
        f"{MODEL}/flows", json={"source_number": "2.1", "target_number": "3.1"}, headers=DEV
    )
    assert r.status_code == 422 and r.json()["detail"] == HAS_OUTPUTS
    assert r.headers["cache-control"] == "no-store"
    assert len(pair((await model(client))["flows"], "2.1", "3.1")) == 2

    # заданные примечание и условия заменяют прежние; внешнему получателю — безымянная можно
    other = await add_ok(client, source_number="2.1", target_number="1.1", note="Синт-старое")
    r = await client.post(
        f"{MODEL}/flows",
        json={
            "source_number": "2.1",
            "target_number": "1.1",
            "name": O3,
            "note": "Синт-новое",
            "condition_value_ids": [value],
        },
        headers=DEV,
    )
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["note"], r.json()["condition_value_ids"]) == (
        other["id"],
        "Синт-новое",
        [value],
    )
    outside = await add_ok(client, source_number="2.1", target_text=PARTY)
    assert (outside["name"], outside["output_id"]) == ("", None)
    journal = await db.execute(
        select(ChangeLog.comment).where(ChangeLog.comment.like(f"%связь №{plain['id']}:%"))
    )
    assert list(journal.scalars()) == [
        f"добавлена связь №{plain['id']}: 2.1 → 3.1, запускает получателя",
        f"изменена связь №{plain['id']}: 2.1 → 3.1, запускает получателя",
    ]


async def test_flow_api_patch_keeps_pair_rule(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """PATCH через прежний API: передача с названием, перешедшая в пару с безымянной,
    поглощает её (триггер переходит); безымянная в паре с передачами с названием — 422."""
    await setup(client)
    value = await condition_value(client)
    a = await add_ok(client, source_number="2.1", target_number="3.1", name=O1)
    b = await add_ok(client, source_number="2.1", target_number="3.1", name=O2)
    # имя в «» при других передачах с названием — 422
    r = await edit(client, a["id"], {"name": ""})
    assert r.status_code == 422 and r.json()["detail"] == HAS_OUTPUTS
    # безымянная переходит в пару с передачами с названием — 422
    lone = await add_ok(client, source_number="2.1", target_number="1.1")
    r = await edit(client, lone["id"], {"target_number": "3.1"})
    assert r.status_code == 422 and r.json()["detail"] == HAS_OUTPUTS
    # единственная передача пары может стать безымянной
    r = await edit(client, b["id"], {"target_number": "1.1.1"})
    assert r.status_code == 200, r.text
    r = await edit(client, b["id"], {"name": ""})
    assert r.status_code == 200 and (r.json()["name"], r.json()["output_id"]) == ("", None)

    # безымянная 1.1 → 2.1.2 — триггер с условием; передача с названием переходит в пару
    plain = await add_ok(
        client,
        source_number="1.1",
        target_number="2.1.2",
        is_trigger=True,
        condition_value_ids=[value],
    )
    x = await add_ok(client, source_number="1.1", target_number="3.1", name=O3)
    r = await edit(client, x["id"], {"target_number": "2.1.2", "is_trigger": False})
    assert r.status_code == 200, r.text
    assert (r.json()["id"], r.json()["is_trigger"]) == (x["id"], True)
    flows = await model(client)
    assert [f["id"] for f in pair(flows["flows"], "1.1", "2.1.2")] == [x["id"]]
    assert await db.scalar(select(func.count()).select_from(ProcessFlowCondition)) == 0
    # без триггера у безымянной — отметки нет
    y = await add_ok(client, source_number="2.1", target_number="1.1", name=O1)
    assert [f["id"] for f in pair((await model(client))["flows"], "2.1", "1.1")] == [lone["id"]]
    assert y["id"] == lone["id"]  # создание тоже заняло запись безымянной
    plain2 = await add_ok(client, source_number="3.1", target_number="1.1")
    z = await add_ok(client, source_number="3.1", target_number="2.1.1", name=O1)
    r = await edit(client, z["id"], {"target_number": "1.1"})
    assert r.status_code == 200 and r.json()["is_trigger"] is False
    assert [f["id"] for f in pair((await model(client))["flows"], "3.1", "1.1")] == [z["id"]]
    comments = list(
        (
            await db.execute(
                select(ChangeLog.comment).where(
                    ChangeLog.comment.like(f"удалена связь №{plain['id']}:%")
                    | ChangeLog.comment.like(f"удалена связь №{plain2['id']}:%")
                )
            )
        ).scalars()
    )
    assert comments == [
        f"удалена связь №{plain['id']}: 1.1 → 2.1.2, запускает получателя",
        f"удалена связь №{plain2['id']}: 3.1 → 1.1",
    ]


# --- пределы --------------------------------------------------------------------------------


async def test_limits(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    await setup(client)
    for i in range(99):
        name = f"Синт-{i}"
        db.add(
            ProcessOutput(
                contour="developer",
                process_number="2.1",
                name=name,
                name_key=name,
                artifact_id=await artifact(db, "developer", name),
            )
        )
    db.add(
        ProcessOutput(
            contour="mc",
            process_number="2.1",
            name=O1,
            name_key=name_key(O1),
            artifact_id=await artifact(db, "mc", name_key(O1)),
        )
    )
    await db.commit()
    last = await output_ok(client, "2.1", O1)  # сотый
    r = await add_output(client, "2.1", O2)
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 2.1 уже 100 выходов"
    r = await client.post(
        f"{MODEL}/flows",
        json={"source_number": "2.1", "target_number": "3.1", "name": O2},
        headers=DEV,
    )
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 2.1 уже 100 выходов"

    # 199 связей у 3.1: набор из двух выходов — 201-я, из одного — 200-я
    for i in range(199):
        db.add(
            ProcessFlow(
                contour="developer",
                source_text=PARTY,
                target_number="3.1",
                name=f"Синт-{i}",
                name_key=f"синт-{i}",
                **await flow_refs(db, "developer", f"синт-{i}", source_text=PARTY),
            )
        )
    await db.commit()
    ids = [o["id"] for o in (await model(client))["outputs"] if o["process_number"] == "2.1"]
    r = await put_link(client, "2.1", "3.1", ids[:2])
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 3.1 уже 200 связей"
    r = await distribute(client, "2.1", [{"target": "3.1", "output_ids": ids[:2]}])
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 3.1 уже 200 связей"
    r = await add_output(client, "1.1", O2, targets=["3.1", "2.1"])
    assert r.status_code == 201  # одна новая передача у 3.1 — 200-я
    r = await add_output(client, "1.1", O3, targets=["3.1"])
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 3.1 уже 200 связей"
    # правка набора на месте не увеличивает число связей
    [flow] = pair((await model(client))["flows"], "1.1", "3.1")
    o2 = flow["output_id"]
    other = (await output_ok(client, "1.1", "Синт-замена"))["id"]
    assert [f["output_id"] for f in await link_ok(client, "1.1", "3.1", [other])] == [other]
    assert o2 != other and last["sort"] == 1  # после наибольшего sort выходов процесса
    # передача без названия, ставшая передачей нового выхода, — не новая связь
    [plain] = await link_ok(client, "1.1", "3.1", [])
    r = await add_output(client, "1.1", "Синт-ещё", targets=["3.1"])
    assert r.status_code == 201, r.text
    [same] = pair((await model(client))["flows"], "1.1", "3.1")
    assert (same["id"], same["output_id"]) == (plain["id"], r.json()["id"])


async def test_limit_by_external_recipients(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    await db.execute(
        text(  # записи справочников (ADR-35): одна сторона, названия — разные
            "WITH p AS (INSERT INTO external_party (contour, name, name_key) "
            "VALUES ('developer', 'Синт-сторона', 'синт-сторона') RETURNING id), "
            "a AS (INSERT INTO process_artifact (contour, name, name_key) "
            "SELECT 'developer', 'Синт-' || g, 'синт-' || g FROM generate_series(1, 199) g "
            "RETURNING id, name, name_key) "
            "INSERT INTO process_flow (contour, source_number, target_text, target_party_id, "
            "name, name_key, artifact_id) "
            "SELECT 'developer', '2.1', 'Синт-сторона', p.id, a.name, a.name_key, a.id FROM a, p"
        )
    )
    await db.commit()
    r = await add_output(client, "2.1", O1, external=[f"{PARTY} 1", f"{PARTY} 2"])
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 2.1 уже 200 связей"
    assert (await model(client))["outputs"] == []  # ничего не создано
    r = await add_output(client, "2.1", O1, external=[f"{PARTY} 1"])  # 200-я
    assert r.status_code == 201, r.text


async def test_contour_limit(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    o1, o2 = [(await output_ok(client, "2.1", n))["id"] for n in (O1, O2)]
    fill = text(  # одна запись названия, внешние стороны — разные (ADR-35)
        "WITH a AS (INSERT INTO process_artifact (contour, name, name_key) "
        "VALUES (:contour, 'Синт-поток', 'синт-поток') RETURNING id), "
        "p AS (INSERT INTO external_party (contour, name, name_key) "
        "SELECT :contour, 'Синт-сторона ' || g, 'синт-сторона ' || g "
        "FROM generate_series(1, :n) g RETURNING id, name) "
        "INSERT INTO process_flow (contour, source_number, target_text, target_party_id, name, "
        "name_key, artifact_id) "
        "SELECT :contour, '1.1.1', p.name, p.id, 'Синт-поток', 'синт-поток', a.id FROM p, a"
    )
    await db.execute(fill, {"contour": "developer", "n": 4999})
    await db.execute(fill, {"contour": "mc", "n": 5000})  # другой контур не считается
    await db.commit()
    await link_ok(client, "2.1", "3.1", [o1])  # 5000-я
    over = "В контуре уже 5000 связей"
    r = await put_link(client, "2.1", "1.1", [o1])
    assert r.status_code == 422 and r.json()["detail"] == over
    r = await distribute(client, "2.1", [{"target": "1.1", "output_ids": []}])
    assert r.status_code == 422 and r.json()["detail"] == over
    for extra in ({"targets": ["1.1"]}, {"external": [PARTY]}):
        r = await add_output(client, "2.1", O3, **extra)
        assert r.status_code == 422 and r.json()["detail"] == over
    # замена выхода в наборе число передач не увеличивает
    assert [f["output_id"] for f in await link_ok(client, "2.1", "3.1", [o2])] == [o2]
    r = await add_output(client, "2.1", O3)  # выход без передач — не передача
    assert r.status_code == 201, r.text


async def test_contour_output_limit(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """В контуре не больше 5000 выходов: POST /outputs и неявное создание выхода через /flows
    (новое название при создании и правке передачи) сверх предела — 422; другой контур не
    считается; передача существующего выхода — можно."""
    await setup(client)
    fill = text(  # одна запись справочника у выходов разных процессов (ADR-35)
        "WITH a AS (INSERT INTO process_artifact (contour, name, name_key) "
        "VALUES (:contour, 'Синт-документ', 'синт-документ') RETURNING id) "
        "INSERT INTO process_output (contour, process_number, name, name_key, artifact_id) "
        "SELECT :contour, '9.' || g, 'Синт-документ', 'синт-документ', a.id "
        "FROM generate_series(1, :n) g, a"
    )
    await db.execute(fill, {"contour": "developer", "n": 4999})
    await db.execute(fill, {"contour": "mc", "n": 5000})  # другой контур не считается
    await db.commit()
    await output_ok(client, "2.1", O1)  # 5000-й
    over = "В контуре уже 5000 выходов"
    r = await add_output(client, "2.1", O2)
    assert r.status_code == 422 and r.json()["detail"] == over
    r = await client.post(
        f"{MODEL}/flows",
        json={"source_number": "2.1", "target_number": "3.1", "name": O2},
        headers=DEV,
    )
    assert r.status_code == 422 and r.json()["detail"] == over
    flow = await add_ok(client, source_number="2.1", target_number="3.1", name=O1)
    assert flow["output_id"] is not None
    r = await edit(client, flow["id"], {"name": O3})
    assert r.status_code == 422 and r.json()["detail"] == over
    count = select(func.count()).where(ProcessOutput.contour == "developer")
    assert (await db.execute(count)).scalar_one() == 5000


async def test_output_name_key_too_long(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Название выхода в 500 символов, чей name_key не помещается в строку уникального индекса
    (casefold превращает «ΐ» в три символа), — 422, а не ошибка сервера: POST и PATCH."""
    await setup(client)
    wide = "ΐ" * 500
    assert len(name_key(wide).encode()) == 3000
    too_long = "Название выхода слишком длинное"
    r = await add_output(client, "2.1", wide)
    assert r.status_code == 422 and r.json()["detail"] == too_long
    out = await output_ok(client, "2.1", O1)
    r = await client.patch(f"{OUTPUTS}/{out['id']}", json={"name": wide}, headers=DEV)
    assert r.status_code == 422 and r.json()["detail"] == too_long
    assert [o["name"] for o in (await model(client))["outputs"]] == [O1]


# --- контуры, роли, журнал ------------------------------------------------------------------


async def test_contours_roles_and_journal(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    dev = await output_ok(client, "2.1", O1, targets=["3.1"], external=[PARTY])
    mc = await output_ok(client, "2.1", O1, MC)
    assert [o["id"] for o in (await model(client))["outputs"]] == [dev["id"]]
    assert [o["id"] for o in (await model(client, MC))["outputs"]] == [mc["id"]]
    # чужой контур — 404
    r = await client.patch(f"{OUTPUTS}/{mc['id']}", json={"name": O2}, headers=DEV)
    assert r.status_code == 404
    assert (await client.delete(f"{OUTPUTS}/{mc['id']}", headers=DEV)).status_code == 404
    assert (await put_link(client, "2.1", "3.1", [mc["id"]])).status_code == 404
    assert (await client.delete(f"{MODEL}/links/2.1/3.1", headers=MC)).status_code == 404
    r = await client.patch(f"{OUTPUTS}/{dev['id']}", json={"name": O2}, headers=DEV)
    assert r.status_code == 200
    assert (await link_ok(client, "2.1", "1.1", [dev["id"]]))[0]["output_id"] == dev["id"]
    assert (
        await distribute(client, "2.1", [{"target": "1.1", "output_ids": []}])
    ).status_code == 200
    assert (await client.delete(f"{MODEL}/links/2.1/1.1", headers=DEV)).status_code == 204
    assert (await client.delete(f"{OUTPUTS}/{dev['id']}", headers=DEV)).status_code == 204

    # гость: чтение — да, изменения — 403
    await relogin(client, "viewer")
    assert len((await model(client))["outputs"]) == 0
    for method, url, body in (
        ("POST", OUTPUTS, {"process_number": "2.1", "name": O3}),
        ("PATCH", f"{OUTPUTS}/{mc['id']}", {"name": O3}),
        ("DELETE", f"{OUTPUTS}/{mc['id']}", None),
        ("PUT", f"{MODEL}/links/2.1/3.1", {"output_ids": []}),
        ("DELETE", f"{MODEL}/links/2.1/3.1", None),
        ("PUT", f"{MODEL}/processes/2.1/distribution", {"links": []}),
    ):
        r = await client.request(method, url, json=body, headers=DEV)
        assert r.status_code == 403, (method, url)
    await relogin(client, "calc_user")
    assert (await output_ok(client, "2.1", O3))["process_number"] == "2.1"
    r = await client.post(OUTPUTS, json={"process_number": "2.1", "name": O2}, headers=MC)
    assert r.status_code == 403

    # журнал: id выходов, номера и счётчики — без названий и внешних сторон; записи
    # справочников (ADR-35) — только id: O1 и PARTY, O1 в mc, O2, O3
    rows = list((await db.execute(select(ChangeLog).order_by(ChangeLog.id))).scalars())
    entries = [(c.contour, c.entity, c.field, c.comment) for c in rows if c.entity != "process"]
    assert entries == [
        ("developer", "process_artifact", "created", None),
        ("developer", "external_party", "created", None),
        ("mc", "process_artifact", "created", None),
        ("developer", "process_artifact", "created", None),
        ("developer", "process_artifact", "created", None),
    ]
    rows = [c for c in rows if c.entity == "process"]
    assert {(c.entity, c.field) for c in rows} == {("process", "output"), ("process", "flow")}
    assert all(c.old_value is None and c.new_value is None for c in rows)
    comments = [(c.contour, c.entity_key, c.comment) for c in rows]
    d, m = dev["id"], mc["id"]
    assert comments[:9] == [
        ("developer", "2.1", f"выход {d} создан"),
        ("developer", "2.1", "связь 2.1 → 3.1: передач 1"),
        ("developer", "2.1", f"выход {d}: внешних получателей 1"),
        ("mc", "2.1", f"выход {m} создан"),
        ("developer", "2.1", f"выход {d} переименован"),
        ("developer", "2.1", "связь 2.1 → 1.1: передач 1"),
        ("developer", "2.1", "связь 2.1 → 1.1: передач 0"),
        ("developer", "2.1", "связь 2.1 → 1.1 удалена: передач 1"),
        ("developer", "2.1", f"выход {d} удалён, передач 2"),
    ]
    dump = server_dump(caplog) + "".join(str(c) for c in comments)
    assert "process_output_created" in dump and "process_link_set" in dump
    assert "Синт" not in dump and "синт" not in dump


# --- номер с выходами -----------------------------------------------------------------------


async def test_number_with_outputs_is_not_suggested(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Выход — как связь (ADR-25): номер с уцелевшими выходами новому процессу не
    предлагается; введённый вручную принимается — выходы снова у процесса."""
    await setup(client)
    assert (await next_number(client, "3")).json()["number"] == "3.2"
    await output_ok(client, "3.1", O1)  # без передач
    assert (await delete(client, "3.1", fingerprint(["3.1"]))).status_code == 204
    assert [o["process_number"] for o in (await model(client))["outputs"]] == ["3.1"]
    assert (await next_number(client, "3")).json()["number"] == "3.2"
    r = await create(client, {"number": "3.1", "name": "Синт-процесс снова"})
    assert r.status_code == 201, r.text


# --- ограничения БД и миграция --------------------------------------------------------------


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if "process_output" in repr(d) or "process_flow" in repr(d)
    ]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


async def test_db_constraints(db: AsyncSession) -> None:
    insert = text(
        "INSERT INTO process_output (contour, process_number, name, name_key, artifact_id) "
        "VALUES (:c, :n, :name, :key, :a) RETURNING id"
    )
    a1 = await artifact(db, "developer", name_key(O1))  # записи справочника (ADR-35)
    a2 = await artifact(db, "developer", name_key(O2))
    mc_a1 = await artifact(db, "mc", name_key(O1))
    one = (
        await db.execute(
            insert, {"c": "developer", "n": "2.1", "name": O1, "key": name_key(O1), "a": a1}
        )
    ).scalar_one()
    mc = (
        await db.execute(
            insert, {"c": "mc", "n": "2.1", "name": O1, "key": name_key(O1), "a": mc_a1}
        )
    ).scalar_one()
    foreign = (
        await db.execute(
            insert, {"c": "developer", "n": "1.1", "name": O1, "key": name_key(O1), "a": a1}
        )
    ).scalar_one()
    await db.commit()
    for row, constraint in (
        (
            {"c": "developer", "n": "2.1", "name": O1, "key": name_key(O1), "a": a1},
            "uq_process_output_artifact",
        ),
        (
            {"c": "developer", "n": "2.1", "name": "", "key": "", "a": a2},
            "ck_process_output_name_length",
        ),
        (
            {"c": "nope", "n": "2.1", "name": O2, "key": O2, "a": a2},
            "fk_process_output_contour_contours",
        ),
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(insert, row)
        await db.rollback()
    flow = text(
        "INSERT INTO process_flow (contour, output_id, source_number, source_text, "
        "source_party_id, target_number, name, name_key, artifact_id) "
        "VALUES (:c, :o, :sn, :st, :sp, '3.1', :name, :key, :a) RETURNING id"
    )
    ok = {
        "c": "developer",
        "o": one,
        "sn": "2.1",
        "st": None,
        "sp": None,
        "name": O1,
        "key": name_key(O1),
        "a": a1,
    }
    sp = await party(db, "developer", PARTY)
    for over, constraint in (
        ({"sn": None, "st": PARTY, "sp": sp}, "ck_process_flow_output_source"),
        ({"o": mc}, "fk_process_flow_output_id_process_output"),  # выход другого контура
        ({"o": foreign}, "fk_process_flow_output_id_process_output"),  # другого процесса
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(flow, {**ok, **over})
        await db.rollback()
    flow_id = (await db.execute(flow, ok)).scalar_one()
    await db.commit()
    # удаление выхода удаляет его передачи
    await db.execute(text("DELETE FROM process_output WHERE id = :id"), {"id": one})
    await db.commit()
    assert (
        await db.scalar(text("SELECT count(*) FROM process_flow WHERE id = :id"), {"id": flow_id})
        == 0
    )
    await db.commit()


async def test_migration_0033_up_down_up(db: AsyncSession) -> None:
    """Upgrade: выход на (контур, источник, name_key) — название и sort у передачи
    с наименьшим id (пустой name_key — без выхода); передачи без получателя удаляются
    с условиями; триггер другой передачи сохраняется; безымянная передача пары с передачами
    выходов удаляется, её триггер — у передачи выхода с наименьшим id. Downgrade: выход без
    передач — передача без получателя, записи журнала о выходах удаляются."""
    insert = text(
        "INSERT INTO process_flow (contour, source_number, source_text, target_number, "
        "target_text, name, name_key, is_trigger, sort) "
        "VALUES (:c, :sn, :st, :tn, :tt, :name, :key, :trigger, :sort) RETURNING id"
    )

    async def add(**over: Any) -> int:
        row = {
            "c": "developer",
            "sn": "2.1",
            "st": None,
            "tn": None,
            "tt": None,
            "trigger": False,
            "sort": 0,
            **over,
        }
        row["key"] = name_key(row["name"])
        return int((await db.execute(insert, row)).scalar_one())

    async def rows(sql: str) -> list[tuple[Any, ...]]:
        found = [tuple(r) for r in (await db.execute(text(sql))).all()]
        await db.commit()
        return found

    try:
        alembic("downgrade", "0032")
        a = await add(tn="3.1", name=O1, sort=5)
        b = await add(tn="1.1", name=f"  {O1.upper()}", sort=6)  # тот же выход, иной регистр
        gone = await add(name=O1.lower(), sort=7)  # без получателя: выход уже есть
        lonely = await add(name=O2, sort=8)  # только без получателя — выход без передач
        trigger = await add(sn="1.1", tn="3.1", name=O3, trigger=True, sort=9)
        plain = await add(tn="1.1.1", name="", sort=10)  # без названия — без выхода
        inbound = await add(sn=None, st=PARTY, tn="2.1.1", name=O1, sort=11)  # внешний вход
        mc = await add(c="mc", name=O1, sort=12)
        blank = await add(name="", sort=13)  # без названия и без получателя
        spaces = await add(sn="3.1", tn="1.1", name="  ", sort=14)  # name_key пуст — без выхода
        # пара 3.1 → 2.1.2: безымянная — триггер, рядом передачи с названием
        mixed_plain = await add(sn="3.1", tn="2.1.2", name="", trigger=True, sort=15)
        m1 = await add(sn="3.1", tn="2.1.2", name=O1, sort=16)
        m2 = await add(sn="3.1", tn="2.1.2", name=O2, sort=17)
        # пара 1.1 → 2.1.1: безымянная без триггера, триггер — у передачи с названием
        other_plain = await add(sn="1.1", tn="2.1.1", name="", sort=18)
        n1 = await add(sn="1.1", tn="2.1.1", name=O1, trigger=True, sort=19)
        await db.execute(
            text(
                "INSERT INTO process_condition (contour, name, name_key) "
                "VALUES ('developer', 'Синт-у', 'синт-у')"
            )
        )
        await db.execute(
            text(
                "INSERT INTO process_condition_value (contour, condition_id, name, name_key) "
                "SELECT 'developer', id, 'Синт-да', 'синт-да' FROM process_condition"
            )
        )
        for flow_id in (gone, trigger, mixed_plain):
            await db.execute(
                text(
                    "INSERT INTO process_flow_condition (contour, flow_id, value_id) "
                    "SELECT 'developer', :f, id FROM process_condition_value"
                ),
                {"f": flow_id},
            )
        await db.commit()

        alembic("upgrade", "0033")  # проверки — ровно на этой ревизии (0034 — ADR-35)
        outputs = await rows(
            "SELECT contour, process_number, name, name_key, sort FROM process_output ORDER BY id"
        )
        assert outputs == [
            ("developer", "2.1", O1, name_key(O1), 5),
            ("developer", "2.1", O2, name_key(O2), 8),
            ("developer", "1.1", O3, name_key(O3), 9),
            ("mc", "2.1", O1, name_key(O1), 12),
            ("developer", "3.1", O1, name_key(O1), 16),
            ("developer", "3.1", O2, name_key(O2), 17),
            ("developer", "1.1", O1, name_key(O1), 19),
        ]
        flows = await rows(
            "SELECT f.id, o.process_number, o.name, f.name, f.is_trigger FROM process_flow f "
            "LEFT JOIN process_output o ON o.id = f.output_id ORDER BY f.id"
        )
        assert flows == [
            (a, "2.1", O1, O1, False),
            (b, "2.1", O1, O1, False),  # название — у выхода
            (trigger, "1.1", O3, O3, True),
            (plain, None, None, "", False),
            (inbound, None, None, O1, False),
            (spaces, None, None, "  ", False),
            (m1, "3.1", O1, O1, True),  # отметка безымянной передачи пары
            (m2, "3.1", O2, O2, False),
            (n1, "1.1", O1, O1, True),
        ]
        ids = {r[0] for r in await rows("SELECT id FROM process_flow")}
        assert not ids & {gone, lonely, blank, mixed_plain, other_plain}
        assert await rows("SELECT flow_id FROM process_flow_condition") == [(trigger,)]
        with pytest.raises(IntegrityError, match="ck_process_flow_recipient"):
            await add(name=O3)
        await db.rollback()
        for fld in ("output", "flow"):
            await db.execute(
                text(
                    "INSERT INTO change_log (contour, entity, entity_key, field) "
                    "VALUES ('developer', 'process', '2.1', :f)"
                ),
                {"f": fld},
            )
        await db.commit()

        alembic("downgrade", "0032")
        assert await rows("SELECT field FROM change_log ORDER BY id") == [("flow",)]
        back = await rows(
            "SELECT contour, source_number, target_number, target_text, name, sort "
            "FROM process_flow WHERE target_number IS NULL AND target_text IS NULL ORDER BY id"
        )
        assert back == [("developer", "2.1", None, None, O2, 8), ("mc", "2.1", None, None, O1, 12)]
        assert lonely not in {r[0] for r in await rows("SELECT id FROM process_flow")}
        assert mc not in {r[0] for r in await rows("SELECT id FROM process_flow")}
    finally:
        alembic("upgrade", "head")
    # снова вверх: выходы без передач восстановлены из передач без получателя
    outputs = await rows("SELECT contour, process_number, name FROM process_output ORDER BY id")
    assert sorted(outputs) == [
        ("developer", "1.1", O1),
        ("developer", "1.1", O3),
        ("developer", "2.1", O1),
        ("developer", "2.1", O2),
        ("developer", "3.1", O1),
        ("developer", "3.1", O2),
        ("mc", "2.1", O1),
    ]
    assert await rows("SELECT count(*) FROM process_flow WHERE output_id IS NULL") == [(3,)]
    await db.execute(text("DELETE FROM change_log"))
    await db.execute(text("DELETE FROM process_flow"))
    await db.execute(text("DELETE FROM process_output"))
    await db.execute(text("DELETE FROM process_condition"))
    await db.execute(text("DELETE FROM process_artifact"))
    await db.execute(text("DELETE FROM external_party"))
    await db.commit()
