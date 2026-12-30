"""Этапы и гейты (спринт 56, ADR-45): справочники этапов и гейтов, артефакты гейтов, этапы
процесса в карточке (история, версии), перестановка и удаление этапа, связь с условиями
и справочником документов, столбец «Этапы» карты в Excel, контуры, роли, no-store и утечки
свободных текстов, миграция 0038. Названия — только синтетика «Синт-…»."""

import asyncio
import json
import logging
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from openpyxl import Workbook
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.schemas import GateOut, ProcessModelOut, StageOut
from app.db.base import Base
from app.db.models import ChangeLog
from app.services import process_stages
from app.services.process_conditions import NO_VALUE
from tests.api.test_process_edit import DEV, MC, find, get_process, history, patch, relogin
from tests.api.test_process_editor import delete, impact, server_dump, wb_bytes
from tests.api.test_process_flows import export, send, setup
from tests.api.test_processes import API, login
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_forms import make_process_xlsx

MODEL = f"{API}/process-model"
STAGES = f"{MODEL}/dictionaries/stages"
GATES = f"{MODEL}/dictionaries/gates"
NAMES = ("Синт-Участок", "Синт-Проект", "Синт-Стройка", "Синт-Ввод", "Синт-Гарантия")
ACT, REF = "Синт-Акт", "Синт-Справка"
TABLES = (
    "project_stage",
    "project_gate",
    "gate_artifact",
    "gate_artifact_condition",
    "process_stage",
)


# --- помощники ------------------------------------------------------------------------------


def ok(r: httpx.Response, status: int = 200) -> Any:
    assert r.status_code == status, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json() if r.content else None


def refused(r: httpx.Response, status: int, detail: str) -> dict[str, Any]:
    assert (r.status_code, r.json()["detail"]) == (status, detail), r.text
    assert r.headers["cache-control"] == "no-store"
    return dict(r.json())


async def add_stage(
    client: httpx.AsyncClient, name: str, headers: dict[str, str] = DEV, **extra: Any
) -> int:
    r = await client.post(STAGES, json={"name": name, **extra}, headers=headers)
    return StageOut.model_validate(ok(r, 201)).id


async def five(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> list[int]:
    return [await add_stage(client, name, headers) for name in NAMES]


async def add_gate(
    client: httpx.AsyncClient, stage_id: int, code: str = "Синт-G1", **extra: Any
) -> int:
    body = {"stage_id": stage_id, "code": code, "name": f"Синт-Гейт {code}", **extra}
    return GateOut.model_validate(ok(await client.post(GATES, json=body, headers=DEV), 201)).id


async def artifacts(client: httpx.AsyncClient, gate_id: int, *items: Any) -> httpx.Response:
    """Артефакты гейта: название или словарь полей."""
    body = {"items": [{"name": i} if isinstance(i, str) else i for i in items]}
    return await client.put(f"{GATES}/{gate_id}/artifacts", json=body, headers=DEV)


async def model(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, Any]:
    r = await client.get(MODEL, headers=headers)
    return ProcessModelOut.model_validate(ok(r)).model_dump()


def body_of(*pairs: tuple[int, int]) -> dict[str, Any]:
    return {"stages": [{"from_stage_id": a, "to_stage_id": b} for a, b in pairs]}


def spans(intervals: list[dict[str, Any]]) -> list[tuple[int, int, int, int]]:
    return [(i["from_stage_id"], i["to_stage_id"], i["index"], i["total"]) for i in intervals]


async def set_stages(client: httpx.AsyncClient, number: str, *pairs: tuple[int, int]) -> Any:
    return ok(await patch(client, number, body_of(*pairs)))["stages"]


async def condition(client: httpx.AsyncClient) -> tuple[int, list[int]]:
    """Условие с двумя значениями: (id, id значений)."""
    body = {"name": "Синт-Класс", "values": ["Синт-комфорт", "Синт-премиум"]}
    out = ok(await client.post(f"{MODEL}/conditions", json=body, headers=DEV), 201)
    return out["id"], [v["id"] for v in out["values"]]


async def log_rows(db: AsyncSession, *entities: str) -> list[tuple[str, str, str, str | None]]:
    rows = await db.execute(
        select(ChangeLog).where(ChangeLog.entity.in_(entities)).order_by(ChangeLog.id)
    )
    return [(r.entity, r.entity_key, r.field, r.comment) for r in rows.scalars()]


# --- этапы и гейты --------------------------------------------------------------------------


@pytest.mark.parametrize("who", ["admin", "calc_user"])
async def test_stage_and_gate_crud(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, who: str
) -> None:
    await login(client, who)
    first = await add_stage(client, NAMES[0], description="Синт-описание")
    second = await add_stage(client, NAMES[1])
    gate = await add_gate(client, first, decided_by="Синт-Комитет")
    out = await model(client)
    assert [(s["id"], s["number"], s["name"], s["description"]) for s in out["stages"]] == [
        (first, 1, NAMES[0], "Синт-описание"),
        (second, 2, NAMES[1], None),
    ]
    [g] = out["gates"]
    assert (g["id"], g["stage_id"], g["decided_by"], g["artifacts"]) == (
        gate,
        first,
        "Синт-Комитет",
        [],
    )
    # правка: название этапа; гейт переносится на другой этап
    r = await client.patch(
        f"{STAGES}/{first}", json={"name": "Синт-Новый", "description": None}, headers=DEV
    )
    assert (ok(r)["name"], r.json()["description"]) == ("Синт-Новый", None)
    r = await client.patch(f"{GATES}/{gate}", json={"stage_id": second}, headers=DEV)
    assert ok(r)["stage_id"] == second
    r = await client.put(f"{STAGES}/order", json={"ids": [second, first]}, headers=DEV)
    assert [(s["id"], s["number"]) for s in ok(r)] == [(second, 1), (first, 2)]
    assert (await client.delete(f"{GATES}/{gate}", headers=DEV)).status_code == 204
    assert (await client.delete(f"{STAGES}/{second}", headers=DEV)).status_code == 204
    assert [(s["id"], s["number"]) for s in (await model(client))["stages"]] == [(first, 1)]


async def test_stage_and_gate_refusals(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "admin")
    first, second = (await five(client))[:2]
    gate = await add_gate(client, first)
    dup = await client.post(STAGES, json={"name": f"  {NAMES[0].upper()} "}, headers=DEV)
    refused(dup, 409, "Такой этап уже есть")
    r = await client.patch(f"{STAGES}/{second}", json={"name": NAMES[0]}, headers=DEV)
    refused(r, 409, "Такой этап уже есть")

    busy = "У этапа уже есть гейт — на этап приходится один гейт"
    body = {"stage_id": first, "code": "Синт-G2", "name": "Синт-Второй"}
    refused(await client.post(GATES, json=body, headers=DEV), 409, busy)
    other = await add_gate(client, second, "Синт-G2")
    r = await client.patch(f"{GATES}/{other}", json={"stage_id": first}, headers=DEV)
    refused(r, 409, busy)
    r = await client.patch(f"{GATES}/{other}", json={"code": " синт-g1"}, headers=DEV)
    refused(r, 409, "Гейт с таким кодом уже есть")

    missing = {"stage_id": 999999, "code": "Синт-G9", "name": "Синт"}
    refused(await client.post(GATES, json=missing, headers=DEV), 404, "Этап не найден")
    refused(await client.delete(f"{STAGES}/999999", headers=DEV), 404, "Этап не найден")
    refused(await client.delete(f"{GATES}/999999", headers=DEV), 404, "Гейт не найден")
    for bad in ({"name": " "}, {"name": "С" * 201}, {"name": "Синт", "number": 1}, {}):
        ok(await client.post(STAGES, json=bad, headers=DEV), 422)
    ok(await client.patch(f"{STAGES}/{first}", json={"name": None}, headers=DEV), 422)
    ok(await client.patch(f"{GATES}/{gate}", json={"code": None}, headers=DEV), 422)
    changed = "Состав этапов изменился — обновите данные"
    for ids in ([first], [first, first]):
        r = await client.put(f"{STAGES}/order", json={"ids": ids}, headers=DEV)
        refused(r, 409, changed)


async def test_guest_reads_only(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await setup(client)
    stage = await add_stage(client, NAMES[0])
    gate = await add_gate(client, stage)
    await set_stages(client, "1.1", (stage, stage))
    await relogin(client, "viewer")
    out = await model(client)
    assert (len(out["stages"]), len(out["gates"]), len(out["process_stages"])) == (1, 1, 1)
    assert ok(await client.get(f"{STAGES}/{stage}/impact", headers=DEV))["processes"] == 1
    writes = [
        client.post(STAGES, json={"name": "Синт"}, headers=DEV),
        client.patch(f"{STAGES}/{stage}", json={"name": "Синт"}, headers=DEV),
        client.put(f"{STAGES}/order", json={"ids": [stage]}, headers=DEV),
        client.delete(f"{STAGES}/{stage}?confirm=true", headers=DEV),
        client.post(GATES, json={"stage_id": 1, "code": "С", "name": "С"}, headers=DEV),
        client.patch(f"{GATES}/{gate}", json={"name": "Синт"}, headers=DEV),
        client.delete(f"{GATES}/{gate}?confirm=true", headers=DEV),
        client.put(f"{GATES}/{gate}/artifacts", json={"items": []}, headers=DEV),
        patch(client, "1.1", body_of()),
    ]
    for request in writes:
        assert (await request).status_code == 403
    assert await model(client) == out


async def test_contours_isolated(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await setup(client)
    ids = await five(client)
    gate = await add_gate(client, ids[0])
    await set_stages(client, "1.1", (ids[0], ids[0]))
    ok(await artifacts(client, gate, ACT))
    other = await model(client, MC)
    assert (other["stages"], other["gates"], other["process_stages"]) == ([], [], [])
    for url in (f"{STAGES}/{ids[0]}", f"{GATES}/{gate}"):
        assert (await client.patch(url, json={"name": "Синт"}, headers=MC)).status_code == 404
        assert (await client.delete(f"{url}?confirm=true", headers=MC)).status_code == 404
    assert (await client.get(f"{STAGES}/{ids[0]}/impact", headers=MC)).status_code == 404
    r = await client.put(f"{STAGES}/order", json={"ids": ids}, headers=MC)
    assert r.status_code == 409
    body = {"stage_id": ids[1], "code": "Синт", "name": "Синт"}
    assert (await client.post(GATES, json=body, headers=MC)).status_code == 404
    # те же номер процесса и названия в другом контуре — свои записи
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    refused(
        await patch(client, "1.1", body_of((ids[0], ids[0])), headers=MC), 404, "Этап не найден"
    )
    mine = await add_stage(client, NAMES[0], MC)
    ok(await patch(client, "1.1", body_of((mine, mine)), headers=MC))
    assert (await get_process(client, "1.1"))["stages"][0]["from_stage_id"] == ids[0]
    assert (await get_process(client, "1.1", MC))["stages"][0]["from_stage_id"] == mine


# --- этапы процесса -------------------------------------------------------------------------


async def test_process_intervals_and_history(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Два интервала — «1 из 2» и «2 из 2» по порядку начала во всех ответах; правка — версия
    истории с номерами этапов; повтор без изменений версии не создаёт."""
    await setup(client)
    s = await five(client)
    expected = [(s[1], s[1], 1, 2), (s[3], s[4], 2, 2)]
    assert spans(await set_stages(client, "2.1", (s[3], s[4]), (s[1], s[1]))) == expected
    assert spans((await get_process(client, "2.1"))["stages"]) == expected
    [row] = [
        p
        for p in (await client.get(f"{API}/processes", headers=DEV)).json()
        if p["number"] == "2.1"
    ]
    assert spans(row["stages"]) == expected
    tree = (await client.get(f"{API}/processes/tree", headers=DEV)).json()
    assert spans(find(tree, "2.1")["stages"]) == expected
    [item] = (await model(client))["process_stages"]
    assert (item["process_number"], item["process_missing"]) == ("2.1", False)
    assert spans(item["intervals"]) == expected

    await set_stages(client, "2.1", (s[1], s[1]), (s[3], s[4]))  # тот же набор
    assert spans(await set_stages(client, "2.1", (s[0], s[4]))) == [(s[0], s[4], 1, 1)]
    ok(await patch(client, "2.1", {"note": "Синт-примечание"}))  # без ключа — не меняются
    assert spans((await get_process(client, "2.1"))["stages"]) == [(s[0], s[4], 1, 1)]
    assert await set_stages(client, "2.1") == []
    edits = [e for e in await history(client, "2.1") if e["field"] == "stages"]
    assert [(e["old_value"], e["new_value"]) for e in reversed(edits)] == [
        (None, "2; 4–5"),
        ("2; 4–5", "1–5"),
        ("1–5", None),
    ]


async def test_process_intervals_refused(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await setup(client)
    s = await five(client)
    before = await set_stages(client, "2.1", (s[0], s[1]))
    overlap = "Интервалы этапов процесса пересекаются"
    for pairs, status, detail in (
        ([(s[2], s[1])], 422, "Конец интервала раньше начала"),
        ([(s[0], s[2]), (s[2], s[3])], 422, overlap),
        ([(s[1], s[1]), (s[1], s[1])], 422, overlap),
        ([(s[0], 999999)], 404, "Этап не найден"),
    ):
        # вместе с ошибкой не сохраняются и остальные поля запроса
        body = {"note": "Синт-не сохранено", **body_of(*pairs)}
        refused(await patch(client, "2.1", body), status, detail)
    card = await get_process(client, "2.1")
    assert card["stages"] == before and card["note"] is None
    refused(
        await patch(client, "2", body_of((s[0], s[0]))),
        422,
        "Тип процессов не может иметь этапов",
    )
    assert (await patch(client, "2.1", {"stages": None})).status_code == 422


async def test_reorder_keeps_intervals_valid(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Перевёрнутый или пересекающийся интервал — 409 с номерами процессов без названий;
    допустимый порядок сохраняется; интервалы «разрыва» порядок не держат."""
    await setup(client)
    s = await five(client)
    await set_stages(client, "2.1", (s[0], s[1]), (s[3], s[4]))
    await set_stages(client, "1.1", (s[2], s[3]))
    before = await model(client)

    async def order(*ids: int) -> httpx.Response:
        return await client.put(f"{STAGES}/order", json={"ids": list(ids)}, headers=DEV)

    r = await order(s[0], s[1], s[3], s[2], s[4])  # у 1.1 конец раньше начала
    assert r.status_code == 409 and r.json()["processes"] == ["1.1"]
    assert "этапы процессов 1.1:" in r.json()["detail"]
    r = await order(s[0], s[3], s[1], s[2], s[4])  # у 2.1 интервалы 1–3 и 2–5
    assert r.status_code == 409 and r.json()["processes"] == ["1.1", "2.1"]
    assert "Синт-" not in r.text
    assert await model(client) == before
    ok(await order(s[2], s[0], s[1], s[3], s[4]))
    # 1.1 теперь на этапах 1–4 — допустимо: интервал шире, но не перевёрнут
    assert spans((await get_process(client, "1.1"))["stages"]) == [(s[2], s[3], 1, 1)]

    state = await impact(client, "1.1")
    assert state["stages"] == 1
    assert (await delete(client, "1.1", state["fingerprint"])).status_code == 204
    assert [p["process_missing"] for p in (await model(client))["process_stages"]] == [True, False]
    ok(await order(s[0], s[1], s[3], s[2], s[4]))
    assert [p["process_number"] for p in (await model(client))["process_stages"]] == ["2.1"]
    assert ("process", "1.1", "stages") in [x[:3] for x in await log_rows(db, "process")]


async def test_delete_stage_after_preview(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Используемый этап — 409 со счётчиками; с подтверждением интервалы сокращаются, гейт
    с артефактами удаляется, запись справочника документов остаётся, номера сдвигаются."""
    await setup(client)
    s = await five(client)
    await set_stages(client, "2.1", (s[1], s[1]), (s[3], s[4]))
    await set_stages(client, "1.1", (s[1], s[2]))
    await set_stages(client, "3.1", (s[0], s[2]))
    gate = await add_gate(client, s[1])
    ok(await artifacts(client, gate, ACT, REF))
    used = {"processes": 3, "gates": 1, "artifacts": 2}
    assert ok(await client.get(f"{STAGES}/{s[1]}/impact", headers=DEV)) == used
    r = await client.delete(f"{STAGES}/{s[1]}", headers=DEV)
    problem = refused(r, 409, "Этап используется: процессов 3, гейтов 1")
    assert {k: problem[k] for k in used} == used
    assert len((await model(client))["stages"]) == 5

    r = await client.delete(f"{STAGES}/{s[1]}?confirm=true", headers=DEV)
    assert r.status_code == 204, r.text
    out = await model(client)
    assert [(x["id"], x["number"]) for x in out["stages"]] == [
        (s[0], 1),
        (s[2], 2),
        (s[3], 3),
        (s[4], 4),
    ]
    assert out["gates"] == [] and {a["name"] for a in out["artifacts"]} == {ACT, REF}
    assert {p["process_number"]: spans(p["intervals"]) for p in out["process_stages"]} == {
        "1.1": [(s[2], s[2], 1, 1)],
        "2.1": [(s[3], s[4], 1, 1)],
        "3.1": [(s[0], s[2], 1, 1)],
    }
    comments = [x[3] for x in await log_rows(db, "project_stage") if x[2] == "deleted"]
    assert comments == ["процессов 3, гейтов 1, артефактов 2"]
    prefix = f"удалён этап id {s[1]}: "
    assert {x[1]: x[3] for x in await log_rows(db, "process") if x[3] and prefix in x[3]} == {
        "1.1": f"{prefix}было 2–3, стало 2",
        "2.1": f"{prefix}было 2; 4–5, стало 3–4",
        "3.1": f"{prefix}было 1–3, стало 1–2",
    }
    # версии в истории правок удаление этапа не создаёт; следующая правка пишет «было» по новым №
    before = [e for e in await history(client, "2.1") if e["field"] == "stages"]
    assert [(e["old_value"], e["new_value"]) for e in before] == [(None, "2; 4–5")]
    await set_stages(client, "2.1", (s[0], s[0]))
    last = max(
        (e for e in await history(client, "2.1") if e["field"] == "stages"),
        key=lambda e: e["version"],
    )
    assert (last["version"], last["old_value"], last["new_value"]) == (2, "3–4", "1")


# --- артефакты гейтов -----------------------------------------------------------------------


@pytest.mark.parametrize("who", ["admin", "calc_user"])
async def test_gate_artifacts_by_role(
    client: httpx.AsyncClient, users: dict[str, str], who: str
) -> None:
    """Состав артефактов гейта правят и администратор, и пользователь."""
    await setup(client)
    gate = await add_gate(client, await add_stage(client, NAMES[0]))
    _, values = await condition(client)
    await relogin(client, who)
    item = {"name": ACT, "source_number": "2.1", "condition_value_ids": values[:1]}
    for items in ((item, REF), (REF,), ()):
        out = ok(await artifacts(client, gate, *items))["artifacts"]
        assert [a["name"] for a in out] == [x if isinstance(x, str) else x["name"] for x in items]
        assert (await model(client))["gates"][0]["artifacts"] == out


async def test_gate_artifacts(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await setup(client)
    stage = await add_stage(client, NAMES[0])
    gate = await add_gate(client, stage)
    _, values = await condition(client)
    items = (
        {"name": ACT, "source_number": "2.1", "condition_value_ids": values[:1]},
        {"name": REF},
    )
    out = GateOut.model_validate(ok(await artifacts(client, gate, *items)))
    assert [
        (a.name, a.source_number, a.source_missing, a.condition_value_ids) for a in out.artifacts
    ] == [(ACT, "2.1", False, values[:1]), (REF, None, False, [])]
    first = out.artifacts[0]
    # название без учёта регистра — та же запись справочника; порядок и условия меняются
    again = ok(
        await artifacts(client, gate, REF, {"name": f" {ACT.upper()}", "source_number": "2.1"})
    )
    assert [a["name"] for a in again["artifacts"]] == [REF, ACT]
    assert again["artifacts"][1]["id"] == first.id
    assert again["artifacts"][1]["condition_value_ids"] == []
    assert len((await model(client))["artifacts"]) == 2

    refused(await artifacts(client, gate, ACT, ACT.lower()), 422, "Артефакт указан дважды")
    r = await artifacts(client, gate, {"name": ACT, "source_number": "9.9"})
    refused(r, 422, "Процесс 9.9 не найден в перечне")
    r = await artifacts(client, gate, {"name": ACT, "source_number": "2"})
    refused(r, 422, "Тип процессов не может быть источником артефакта")
    body = {"name": "Синт-Чужое", "values": ["Синт-чужое"]}
    foreign = ok(await client.post(f"{MODEL}/conditions", json=body, headers=MC), 201)
    for value_id in (foreign["values"][0]["id"], 999999):  # условие другого контура — как нет
        r = await artifacts(client, gate, {"name": ACT, "condition_value_ids": [value_id]})
        refused(r, 404, NO_VALUE)
    assert (await model(client))["gates"][0]["artifacts"] == again["artifacts"]

    r = await client.delete(f"{GATES}/{gate}", headers=DEV)
    assert refused(r, 409, "У гейта есть артефакты: 2")["artifacts"] == 2
    # источник удалён из перечня: «разрыв» виден и не мешает править гейт
    state = await impact(client, "2.1.2")
    assert state["gate_artifacts"] == 0
    ok(await artifacts(client, gate, {"name": ACT, "source_number": "2.1.2"}))
    state = await impact(client, "2.1.2")
    assert state["gate_artifacts"] == 1
    assert (await delete(client, "2.1.2", state["fingerprint"])).status_code == 204
    kept = ok(await artifacts(client, gate, {"name": ACT, "source_number": "2.1.2"}, REF))
    assert [a["source_missing"] for a in kept["artifacts"]] == [True, False]
    ok(await artifacts(client, gate))
    assert (await client.delete(f"{GATES}/{gate}", headers=DEV)).status_code == 204


async def test_condition_and_document_used_by_gate(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Условие и запись «Документы и информация», на которые ссылается гейт: счётчик в сводке,
    отказ в удалении; объединение записей переносит артефакты гейтов."""
    await setup(client)
    s = await five(client)
    one, two = await add_gate(client, s[0]), await add_gate(client, s[1], "Синт-G2")
    cid, values = await condition(client)
    ok(
        await artifacts(
            client, one, {"name": ACT, "source_number": "2.1", "condition_value_ids": values}, REF
        )
    )
    ok(await artifacts(client, two, ACT))
    counts = ok(await client.get(f"{MODEL}/conditions/{cid}/impact", headers=DEV))
    assert counts["gate_artifacts"] == 1
    r = await client.delete(f"{MODEL}/condition-values/{values[0]}", headers=DEV)
    assert r.status_code == 409 and "артефактов гейтов 1" in r.json()["detail"]
    r = await client.delete(f"{MODEL}/conditions/{cid}?confirm=true", headers=DEV)
    assert r.status_code == 204, r.text
    [first, second] = (await model(client))["gates"]
    assert first["artifacts"][0]["condition_value_ids"] == []

    entry = {a["name"]: a["id"] for a in (await model(client))["artifacts"]}
    r = await client.delete(f"{MODEL}/artifacts/{entry[ACT]}", headers=DEV)
    assert r.status_code == 409 and "артефактов гейтов 2" in r.json()["detail"]
    r = await client.post(
        f"{MODEL}/artifacts/{entry[ACT]}/merge", json={"into_id": entry[REF]}, headers=DEV
    )
    assert ok(r)["gate_artifacts"] == 2
    [first, second] = (await model(client))["gates"]
    # в первом гейте остаётся строка REF, пустой источник взят у объединённой записи
    assert [(a["name"], a["source_number"]) for a in first["artifacts"]] == [(REF, "2.1")]
    assert [a["name"] for a in second["artifacts"]] == [REF]


# --- Excel карты процессов ------------------------------------------------------------------


def column(wb: Workbook) -> dict[str, Any]:
    """№ БП -> ячейка «Этапы»."""
    head, *rows = wb["Бизнес-процессы"].iter_rows(values_only=True)
    at = head.index("Этапы")
    return {str(r[0]).rstrip("."): r[at] for r in rows}


async def test_map_excel_keeps_stages(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Выгрузка и повторная загрузка сохраняют этапы; файл без столбца их не стирает; пустая
    ячейка столбца снимает."""
    await setup(client)
    s = await five(client)
    await set_stages(client, "2.1", (s[1], s[1]), (s[3], s[4]))
    await set_stages(client, "1.1", (s[2], s[2]))
    before = (await model(client))["process_stages"]
    wb = await export(client)
    cells = column(wb)
    assert (cells["2.1"], str(cells["1.1"]), cells["3.1"]) == ("2; 4–5", "3", None)
    r = await send(client, wb_bytes(wb))
    assert r.status_code == 201, r.text
    assert r.json()["report"]["stages"] == {
        "processes_changed": 0,
        "changed": [],
        "warnings": [],
    }
    assert (await model(client))["process_stages"] == before

    r = await send(client, make_process_xlsx())
    assert r.status_code == 201 and "stages" in r.json()["report"]["kept_columns"]
    assert (await model(client))["process_stages"] == before

    ws = wb["Бизнес-процессы"]
    at = [c.value for c in ws[1]].index("Этапы") + 1
    for line in ws.iter_rows(min_row=2):
        number = str(line[0].value).rstrip(".")
        new = {"2.1": None, "3.1": "1-2", "1.1.1": "5–4", "2.1.1": "7", "3": "1"}
        if number in new:
            ws.cell(row=line[0].row, column=at).value = new[number]
    r = await send(client, wb_bytes(wb), dry_run=True)
    changed = [
        {"number": "2.1", "old": "2; 4–5", "new": None},
        {"number": "3.1", "old": None, "new": "1–2"},
    ]
    preview = r.json()["report"]["stages"]
    assert (preview["processes_changed"], preview["changed"]) == (2, changed)
    assert (await model(client))["process_stages"] == before
    r = await send(client, wb_bytes(wb))
    report = r.json()["report"]["stages"]
    assert (report["processes_changed"], report["changed"]) == (2, changed)
    assert sorted((w["number"], w["code"]) for w in report["warnings"]) == [
        ("1.1.1", "bad_stages"),
        ("2.1.1", "unknown_stage"),
        ("3", "type_stages"),
    ]
    after = {
        p["process_number"]: spans(p["intervals"]) for p in (await model(client))["process_stages"]
    }
    assert after == {"1.1": [(s[2], s[2], 1, 1)], "3.1": [(s[0], s[1], 1, 1)]}


async def test_old_export_after_reorder_is_visible(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Файл, выгруженный до перестановки, назначает этапы по новому порядку — это видно
    в предпросмотре, отчёте и журнале."""
    await setup(client)
    s = await five(client)
    await set_stages(client, "2.1", (s[1], s[1]))
    old = wb_bytes(await export(client))
    ids = [s[1], s[0], *s[2:]]
    ok(await client.put(f"{STAGES}/order", json={"ids": ids}, headers=DEV))
    expected = [{"number": "2.1", "old": "1", "new": "2"}]
    r = await send(client, old, dry_run=True)
    assert r.json()["report"]["stages"]["changed"] == expected
    assert not [x for x in await log_rows(db, "process") if "загрузка карты" in (x[3] or "")]
    r = await send(client, old)
    assert r.status_code == 201 and r.json()["report"]["stages"]["changed"] == expected
    assert spans((await get_process(client, "2.1"))["stages"]) == [(s[0], s[0], 1, 1)]
    assert (await log_rows(db, "process"))[-1] == (
        "process",
        "2.1",
        "stages",
        "загрузка карты: было 1, стало 2",
    )


async def test_merge_documents_in_gate(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Склеенный артефакт обязателен везде, где был обязателен любой из двух: общие условия —
    с объединением значений, условие одного из них снимается; источник не теряется."""
    await setup(client)
    stage = await add_stage(client, NAMES[0])
    gate = await add_gate(client, stage)
    _, values = await condition(client)
    body = {"name": "Синт-Сезон", "values": ["Синт-лето", "Синт-зима"]}
    other = ok(await client.post(f"{MODEL}/conditions", json=body, headers=DEV), 201)
    season = [v["id"] for v in other["values"]]
    cases = (
        ((None, values[:1]), ("2.1", values[1:]), ("2.1", values)),
        (("3.1", values[:1]), ("2.1", []), ("3.1", [])),
        (("3.1", []), (None, values[:1]), ("3.1", [])),
        ((None, values[:1]), (None, season[:1]), (None, [])),
        ((None, [values[0], season[0]]), (None, values[1:]), (None, values)),
    )
    for into, source, expected in cases:
        items = [
            {"name": name, "source_number": number, "condition_value_ids": ids}
            for name, (number, ids) in ((ACT, into), (REF, source))
        ]
        rows = ok(await artifacts(client, gate, *items))["artifacts"]
        url = f"{MODEL}/artifacts/{rows[1]['artifact_id']}/merge"
        ok(await client.post(url, json={"into_id": rows[0]["artifact_id"]}, headers=DEV))
        [left] = (await model(client))["gates"][0]["artifacts"]
        assert (left["name"], left["source_number"]) == (ACT, expected[0])
        assert left["condition_value_ids"] == expected[1]
    comments = [x[3] or "" for x in await log_rows(db, "project_gate")]
    merged = [c.split(", ", 1)[1] for c in comments if c.startswith("объединение документов")]
    assert merged == [
        "строки склеены, условия: +1 −0",
        "строки склеены, условия: +0 −1, источник 3.1, снят 2.1",
        "строки склеены, условия: +0 −0",
        "строки склеены, условия: +0 −1",
        "строки склеены, условия: +1 −1",
    ]


async def test_merge_preview_counts_gate_rows(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Предпросмотр объединения и ответ после него — одни числа, и они сбываются: строк гейтов
    стало меньше на gate_artifacts_merged, источников снято gate_sources_dropped."""
    await setup(client)
    s = await five(client)
    # источники (ACT, REF) в гейтах; None вместо пары — в гейте только REF
    pairs: tuple[Any, ...] = (("2.1", "3.1"), ("2.1", "2.1"), (None, "3.1"), ("2.1", None), None)
    for i, (stage, pair) in enumerate(zip(s, pairs, strict=True)):
        names = ((REF, "3.1"),) if pair is None else tuple(zip((ACT, REF), pair, strict=True))
        gate = await add_gate(client, stage, f"Синт-G{i}")
        ok(await artifacts(client, gate, *({"name": n, "source_number": x} for n, x in names)))

    before = await model(client)
    entry = {a["name"]: a["id"] for a in before["artifacts"]}
    url, body = f"{MODEL}/artifacts/{entry[REF]}/merge", {"into_id": entry[ACT]}
    preview = ok(await client.post(url, params={"dry_run": "true"}, json=body, headers=DEV))
    assert preview == {
        "processes": 0,
        "outputs_merged": 0,
        "flows_merged": 0,
        "gate_artifacts": 5,
        "gate_artifacts_merged": 4,
        "gate_sources_dropped": 1,
    }
    assert await model(client) == before
    assert ok(await client.post(url, json=body, headers=DEV)) == preview

    after = await model(client)
    left = [[(a["name"], a["source_number"]) for a in g["artifacts"]] for g in after["gates"]]
    assert left == [[(ACT, n)] for n in ("2.1", "2.1", "3.1", "2.1", "3.1")]

    def rows(m: dict[str, Any]) -> int:
        return sum(len(g["artifacts"]) for g in m["gates"])

    assert rows(before) - rows(after) == preview["gate_artifacts_merged"]
    dropped = [
        g["code"]
        for g, h in zip(before["gates"], after["gates"], strict=True)
        if {a["source_number"] for a in g["artifacts"]} - {None}
        != {a["source_number"] for a in h["artifacts"]}
    ]
    assert len(dropped) == preview["gate_sources_dropped"]


# --- одновременные изменения ----------------------------------------------------------------


async def test_parallel_stage_changes(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Удаление и перестановка этапов одновременно с правкой процесса, загрузкой карты и чтением:
    изменения идут по очереди, 500 нет, интервалы остаются верными."""
    await setup(client)
    for _ in range(3):
        s = await five(client)
        await set_stages(client, "2.1", (s[0], s[1]))
        old = wb_bytes(await export(client))
        order = {"ids": [s[1], s[0], *s[2:]]}
        moved, edited, loaded, read = await asyncio.gather(
            client.put(f"{STAGES}/order", json=order, headers=DEV),
            patch(client, "2.1", body_of((s[0], s[2]))),
            send(client, old),
            client.get(MODEL, headers=DEV),
        )
        assert moved.status_code in (200, 409), moved.text
        assert (edited.status_code, loaded.status_code, read.status_code) == (200, 201, 200)
        gone, edited, loaded, read, template = await asyncio.gather(
            client.delete(f"{STAGES}/{s[2]}?confirm=true", headers=DEV),
            patch(client, "2.1", body_of((s[2], s[3]))),
            send(client, old),
            client.get(MODEL, headers=DEV),
            client.get(f"{STAGES}/template.xlsx", headers=DEV),
        )
        assert (gone.status_code, loaded.status_code) == (204, 201), (gone.text, loaded.text)
        assert edited.status_code in (200, 404), edited.text
        assert (read.status_code, template.status_code) == (200, 200)
        out = await model(client)
        position = {x["id"]: x["number"] for x in out["stages"]}
        assert sorted(position.values()) == [1, 2, 3, 4] and s[2] not in position
        last = 0
        for i in (await get_process(client, "2.1"))["stages"]:
            assert last < position[i["from_stage_id"]] <= position[i["to_stage_id"]]
            last = position[i["to_stage_id"]]
        for x in out["stages"]:
            url = f"{STAGES}/{x['id']}?confirm=true"
            assert (await client.delete(url, headers=DEV)).status_code == 204


async def test_reads_survive_stage_deleted_between_queries(
    client: httpx.AsyncClient, users: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Этапы прочитаны уже без удалённого, а его интервалы и гейт — ещё есть: ответ без них,
    не 500."""
    await setup(client)
    s = await five(client)
    await set_stages(client, "2.1", (s[0], s[0]), (s[4], s[4]))
    ok(await artifacts(client, await add_gate(client, s[4]), ACT))
    data = await client.get(f"{STAGES}/template.xlsx", headers=DEV)
    wb = await export(client)
    real = process_stages.contour_stages

    async def stale(session: AsyncSession, contour: str) -> Any:
        return [x for x in await real(session, contour) if x.id != s[4]]

    monkeypatch.setattr(process_stages, "contour_stages", stale)
    [item] = (await model(client))["process_stages"]
    assert spans(item["intervals"]) == [(s[0], s[0], 1, 1)]
    assert len((await get_process(client, "2.1"))["stages"]) == 1
    assert (await send(client, wb_bytes(wb), dry_run=True)).status_code == 200
    assert column(await export(client))["2.1"] == "1"
    ok(await client.get(f"{STAGES}/{s[0]}/impact", headers=DEV))
    assert (await client.get(f"{STAGES}/template.xlsx", headers=DEV)).status_code == 200
    r = await client.post(
        f"{STAGES}/import",
        params={"dry_run": "true"},
        files={"file": ("d.xlsx", data.content, "application/octet-stream")},
        headers=DEV,
    )
    ok(r)


# --- утечки и миграция ----------------------------------------------------------------------


async def test_no_free_text_in_logs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    s = await five(client)
    await client.post(STAGES, json={"name": NAMES[0]}, headers=DEV)
    gate = await add_gate(client, s[0], decided_by="Синт-Комитет")
    ok(await artifacts(client, gate, ACT))
    await set_stages(client, "2.1", (s[0], s[1]))
    await client.put(f"{STAGES}/order", json={"ids": s[::-1]}, headers=DEV)
    await client.get(f"{STAGES}/template.xlsx", headers=DEV)
    await client.delete(f"{STAGES}/{s[0]}?confirm=true", headers=DEV)
    dump = server_dump(caplog)
    assert "project_stage_deleted" in dump and "Синт-" not in dump
    rows = (await db.execute(select(ChangeLog))).scalars().all()
    assert {"project_stage", "project_gate"} <= {r.entity for r in rows}
    texts = [[r.entity_key, r.old_value, r.new_value, r.comment] for r in rows]
    assert "Синт-" not in json.dumps(texts, ensure_ascii=False, default=str)


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    found = compare_metadata(ctx, Base.metadata)
    return [d for d in found if any(t in repr(d) for t in TABLES)]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


async def test_migration_0038_up_down_up(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Вниз — таблицы, версии правок и журнал этапов удалены, прочие записи целы; вверх — схема
    снова принимает этапы."""
    await setup(client)
    stage = await add_stage(client, NAMES[0])
    await add_gate(client, stage)
    ok(await patch(client, "2.1", {"note": "Синт-прим", **body_of((stage, stage))}))

    async def tables() -> list[str | None]:
        found = [await db.scalar(text(f"SELECT to_regclass('{t}')::text")) for t in TABLES]
        await db.commit()
        return found

    async def fields() -> set[str]:
        found = set((await db.execute(text("SELECT field FROM process_edit"))).scalars())
        await db.commit()
        return found

    assert await tables() == list(TABLES) and await fields() == {"note", "stages"}
    try:
        alembic("downgrade", "0037")
        assert await tables() == [None] * len(TABLES)
        assert await fields() == {"note"}
        entities = await db.execute(text("SELECT DISTINCT entity, field FROM change_log"))
        assert not [e for e in entities if e[0].startswith("project_") or e[1] == "stages"]
        await db.commit()
        with pytest.raises(IntegrityError, match="ck_change_log_entity"):
            await db.execute(
                text(
                    "INSERT INTO change_log (contour, entity, entity_key, field) "
                    "VALUES ('developer', 'project_stage', '1', 'created')"
                )
            )
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await tables() == list(TABLES)
    assert (await model(client))["stages"] == []
    await set_stages(client, "2.1", *[(i, i) for i in [await add_stage(client, NAMES[0])]])
