"""Условия и сценарии процессной модели (спринт 39, ADR-29): справочник условий и значений
(создание, правка, разделители, уникальность, 409 для используемого значения, удаление условия
со сводкой и подтверждением), условия процессов (PUT), условия связей (создание, правка,
каскад), сценарии, GET /process-model, сводка влияния, «разрыв» и номер с уцелевшими
условиями, лист и столбец «Условия» в Excel, изоляция контуров, роли, блокировка, утечки
свободных текстов, ограничения БД, миграция 0031.

Названия и описания — только синтетика «Синт-…»."""

import json
import logging
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.schemas import (
    ConditionImpactOut,
    ConditionOut,
    ConditionValueOut,
    FlowOut,
    ProcessConditionsOut,
    ProcessImportResult,
    ProcessModelOut,
    ScenarioOut,
)
from app.core.errors import AppError
from app.db.base import Base
from app.db.models import (
    ChangeLog,
    ProcessApplicability,
    ProcessArtifact,
    ProcessCondition,
    ProcessConditionValue,
    ProcessFlowCondition,
    ProcessScenario,
    ProcessScenarioValue,
)
from app.services import process_conditions
from app.services.process_conditions import BAD_NAME, SHEET, name_key
from app.services.process_import import fingerprint
from tests.api.test_process_edit import DEV, MC, ORG, add_org, relogin
from tests.api.test_process_editor import create, delete, impact, next_number, server_dump, wb_bytes
from tests.api.test_process_flows import export, send, setup
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_dictionaries import artifact
from tests.fixtures.process_forms import make_process_xlsx

API = "/api/v1"
CONDITIONS = f"{API}/process-model/conditions"
VALUES = f"{API}/process-model/condition-values"
SCENARIOS = f"{API}/process-model/scenarios"
FLOWS = f"{API}/process-model/flows"
GEN = "Синт-Генподряд"
OWN = "Синт-собственный"
EXT = "Синт-внешний"
PARK = "Синт-Паркинг"
YES = "Синт-есть"
NO = "Синт-нет"
FORMULA = "=Синт(1)"  # защита от формул при выгрузке
DESCRIPTION = "Синт-описание\nвторая строка"
ZERO = {"processes": 0, "flows": 0, "scenarios": 0, "gate_artifacts": 0}


# --- помощники ------------------------------------------------------------------------------


async def add(
    client: httpx.AsyncClient, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(CONDITIONS, json=body, headers=headers)


async def add_ok(
    client: httpx.AsyncClient, headers: dict[str, str] = DEV, **body: Any
) -> dict[str, Any]:
    r = await add(client, body, headers)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return ConditionOut.model_validate(r.json()).model_dump()


def ids(condition: dict[str, Any]) -> dict[str, int]:
    """Название значения -> id."""
    return {v["name"]: v["id"] for v in condition["values"]}


async def edit(
    client: httpx.AsyncClient, cid: int, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{CONDITIONS}/{cid}", json=body, headers=headers)


async def remove(
    client: httpx.AsyncClient, cid: int, confirm: bool | None = None, headers: dict[str, str] = DEV
) -> httpx.Response:
    params = {} if confirm is None else {"confirm": str(confirm).lower()}
    return await client.delete(f"{CONDITIONS}/{cid}", params=params, headers=headers)


async def impact_of(
    client: httpx.AsyncClient, cid: int, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.get(f"{CONDITIONS}/{cid}/impact", headers=headers)


async def add_value(
    client: httpx.AsyncClient, cid: int, name: str, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(f"{CONDITIONS}/{cid}/values", json={"name": name}, headers=headers)


async def rename_value(
    client: httpx.AsyncClient, vid: int, name: Any, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{VALUES}/{vid}", json={"name": name}, headers=headers)


async def remove_value(
    client: httpx.AsyncClient, vid: int, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.delete(f"{VALUES}/{vid}", headers=headers)


async def put(
    client: httpx.AsyncClient, number: str, value_ids: list[Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.put(
        f"{API}/process-model/processes/{number}/conditions",
        json={"value_ids": value_ids},
        headers=headers,
    )


async def put_ok(
    client: httpx.AsyncClient, number: str, value_ids: list[int], headers: dict[str, str] = DEV
) -> dict[str, Any]:
    r = await put(client, number, value_ids, headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessConditionsOut.model_validate(r.json()).model_dump()


async def add_flow(
    client: httpx.AsyncClient, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(FLOWS, json=body, headers=headers)


async def flow_ok(client: httpx.AsyncClient, headers: dict[str, str] = DEV, **body: Any) -> Any:
    r = await add_flow(client, body, headers)
    assert r.status_code == 201, r.text
    return FlowOut.model_validate(r.json()).model_dump()


async def edit_flow(
    client: httpx.AsyncClient, fid: int, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{FLOWS}/{fid}", json=body, headers=headers)


async def add_scenario(
    client: httpx.AsyncClient, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(SCENARIOS, json=body, headers=headers)


async def scenario_ok(
    client: httpx.AsyncClient, headers: dict[str, str] = DEV, **body: Any
) -> dict[str, Any]:
    r = await add_scenario(client, body, headers)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return ScenarioOut.model_validate(r.json()).model_dump()


async def edit_scenario(
    client: httpx.AsyncClient, sid: int, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{SCENARIOS}/{sid}", json=body, headers=headers)


async def remove_scenario(
    client: httpx.AsyncClient, sid: int, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.delete(f"{SCENARIOS}/{sid}", headers=headers)


def sv(condition: dict[str, Any], value: int) -> dict[str, int]:
    return {"condition_id": condition["id"], "value_id": value}


async def model(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, Any]:
    r = await client.get(f"{API}/process-model", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessModelOut.model_validate(r.json()).model_dump()


async def journal(db: AsyncSession) -> list[tuple[Any, ...]]:
    rows = await db.execute(select(ChangeLog).order_by(ChangeLog.id))
    return [
        (c.entity, c.entity_key, c.field, c.old_value, c.new_value, c.comment)
        for c in rows.scalars()
    ]


async def count(db: AsyncSession, model_: Any) -> int:
    return int(await db.scalar(select(func.count()).select_from(model_)) or 0)


def detail(r: httpx.Response, status: int) -> str:
    assert r.status_code == status, r.text
    assert r.headers["cache-control"] == "no-store"
    return str(r.json()["detail"])


# --- справочник -----------------------------------------------------------------------------


async def test_dictionary_crud_journal_and_logs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    m = await model(client)
    assert (m["conditions"], m["process_conditions"], m["scenarios"]) == ([], [], [])
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    g = await add_ok(client, name=f"  {GEN} ", values=[OWN, f" {EXT} "], description=DESCRIPTION)
    own, ext = ids(g)[OWN], ids(g)[EXT]
    assert g == {
        "id": g["id"],
        "name": GEN,
        "description": DESCRIPTION,
        "sort": 1,
        "values": [
            {"id": own, "condition_id": g["id"], "name": OWN, "sort": 1, "uses": ZERO},
            {"id": ext, "condition_id": g["id"], "name": EXT, "sort": 2, "uses": ZERO},
        ],
    }
    p = await add_ok(client, name=PARK, values=[YES], description="  ")
    assert (p["sort"], p["description"]) == (2, None)
    assert [c["id"] for c in (await model(client))["conditions"]] == [g["id"], p["id"]]

    # разделители Excel в названиях условий и значений — 422 с текстом
    for body in (
        {"name": "Синт:Г", "values": [OWN]},
        {"name": "Синт;Г", "values": [OWN]},
        {"name": "Синт|Г", "values": [OWN]},
        {"name": "Синт-Х", "values": [OWN, "Синт:а"]},
        {"name": "Синт-Х", "values": ["а|б"]},
    ):
        assert detail(await add(client, body), 422) == BAD_NAME, body
    for name in (GEN.upper(), f" {GEN}  ", "синт-генподряд"):
        assert detail(await add(client, {"name": name, "values": [OWN]}), 409) == (
            "Такое условие уже есть"
        )
    r = await add(client, {"name": "Синт-Х", "values": [OWN, f" {OWN.upper()} "]})
    assert detail(r, 422) == "Значение указано дважды"
    for body in (
        {"name": "", "values": [OWN]},
        {"name": "  ", "values": [OWN]},
        {"name": "Синт-Х", "values": []},
        {"name": "Синт-Х"},
        {"name": "я" * 101, "values": [OWN]},
        {"name": "Синт-Х", "values": ["я" * 101]},
        {"name": "Синт-Х", "values": [f"Синт-{i}" for i in range(51)]},
        {"name": "Синт-Х", "values": [OWN], "description": "я" * 2001},
        {"name": "Синт-Х", "values": [OWN], "sort": 1},
    ):
        assert (await add(client, body)).status_code == 422, body
    assert len((await model(client))["conditions"]) == 2

    # правка условия: переданные поля; без изменений — без записи
    r = await edit(client, g["id"], {"name": "Синт-Генподряд 2", "description": None})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert ConditionOut.model_validate(r.json()).model_dump() == {
        **g,
        "name": "Синт-Генподряд 2",
        "description": None,
    }
    logs_before = await count(db, ChangeLog)
    assert (await edit(client, g["id"], {"name": " Синт-Генподряд 2 "})).status_code == 200
    assert (await edit(client, g["id"], {})).status_code == 200
    assert await count(db, ChangeLog) == logs_before
    r = await edit(client, g["id"], {"name": "СИНТ-ГЕНПОДРЯД 2"})  # регистр — своё название
    assert r.status_code == 200 and r.json()["name"] == "СИНТ-ГЕНПОДРЯД 2"
    assert detail(await edit(client, g["id"], {"name": PARK.lower()}), 409) == (
        "Такое условие уже есть"
    )
    assert detail(await edit(client, g["id"], {"name": "Синт:2"}), 422) == BAD_NAME
    for body in ({"name": None}, {"name": ""}, {"values": [OWN]}, {"description": "я" * 2001}):
        assert (await edit(client, g["id"], body)).status_code == 422, body
    assert detail(await edit(client, 999999, {"name": "Синт"}), 404) == "Условие не найдено"

    # значения: добавление, переименование, удаление
    r = await add_value(client, g["id"], " Синт-третий ")
    assert r.status_code == 201 and r.headers["cache-control"] == "no-store"
    third = ConditionValueOut.model_validate(r.json()).model_dump()
    assert third == {
        "id": third["id"],
        "condition_id": g["id"],
        "name": "Синт-третий",
        "sort": 3,
        "uses": ZERO,
    }
    assert detail(await add_value(client, g["id"], EXT.upper()), 409) == "Такое значение уже есть"
    assert detail(await add_value(client, g["id"], "Синт;4"), 422) == BAD_NAME
    assert detail(await add_value(client, 999999, "Синт"), 404) == "Условие не найдено"
    for name in ("", "я" * 101):
        assert (await add_value(client, g["id"], name)).status_code == 422
    r = await add_value(client, p["id"], OWN)  # то же название в другом условии
    assert r.status_code == 201
    p_own = r.json()["id"]
    r = await rename_value(client, third["id"], "Синт-третий 2")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert (r.json()["name"], r.json()["sort"]) == ("Синт-третий 2", 3)
    assert (await rename_value(client, third["id"], "Синт-третий 2")).status_code == 200
    assert detail(await rename_value(client, third["id"], OWN.lower()), 409) == (
        "Такое значение уже есть"
    )
    assert detail(await rename_value(client, third["id"], "Синт|3"), 422) == BAD_NAME
    assert (await rename_value(client, third["id"], None)).status_code == 422
    assert detail(await rename_value(client, 999999, "Синт"), 404) == (
        "Значение условия не найдено"
    )
    r = await remove_value(client, third["id"])
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    assert (await remove_value(client, third["id"])).status_code == 404
    assert (await remove_value(client, p_own)).status_code == 204
    yes = ids(p)[YES]
    assert detail(await remove_value(client, yes), 409) == (
        "У условия должно остаться хотя бы одно значение"
    )
    many = await add_ok(client, name="Синт-много", values=[f"Синт-{i}" for i in range(50)])
    assert detail(await add_value(client, many["id"], "Синт-51"), 422) == (
        "У условия не больше 50 значений"
    )
    new = await add_value(client, g["id"], "Синт-четвёртый")
    assert new.json()["sort"] == 3  # после наибольшего sort значений условия

    # журнал: сущность, действие, id, коды полей и счётчики — без названий
    rows = await journal(db)
    assert rows == [
        ("condition", str(g["id"]), "created", None, None, "значений: 2"),
        ("condition", str(p["id"]), "created", None, None, "значений: 1"),
        ("condition", str(g["id"]), "updated", None, None, "поля: name, description"),
        ("condition", str(g["id"]), "updated", None, None, "поля: name"),
        ("condition_value", str(third["id"]), "created", None, None, None),
        ("condition_value", str(p_own), "created", None, None, None),
        ("condition_value", str(third["id"]), "updated", None, None, "поля: name"),
        ("condition_value", str(third["id"]), "deleted", None, None, None),
        ("condition_value", str(p_own), "deleted", None, None, None),
        ("condition", str(many["id"]), "created", None, None, "значений: 50"),
        ("condition_value", str(new.json()["id"]), "created", None, None, None),
    ]
    dump = server_dump(caplog)
    assert "condition_created" in dump and "condition_value_deleted" in dump
    assert "синт" not in dump.casefold()


async def test_value_in_use_and_condition_delete(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT, "Синт-третий"])
    p = await add_ok(client, name=PARK, values=[YES, NO])
    own, ext, third = ids(g).values()
    yes, no = ids(p).values()
    await put_ok(client, "2.1", [own])
    await put_ok(client, "3.1", [own, ext, yes])
    flow = await flow_ok(
        client,
        source_number="2.1",
        target_number="3.1",
        name="Синт-выход",
        condition_value_ids=[ext],
    )
    s1 = await scenario_ok(client, name="Синт-сценарий 1", values=[sv(g, own), sv(p, no)])
    s2 = await scenario_ok(client, name="Синт-сценарий 2", values=[sv(g, third)])
    uses = {v["id"]: v["uses"] for c in (await model(client))["conditions"] for v in c["values"]}
    assert uses == {
        own: {"processes": 2, "flows": 0, "scenarios": 1, "gate_artifacts": 0},
        ext: {"processes": 1, "flows": 1, "scenarios": 0, "gate_artifacts": 0},
        third: {"processes": 0, "flows": 0, "scenarios": 1, "gate_artifacts": 0},
        yes: {"processes": 1, "flows": 0, "scenarios": 0, "gate_artifacts": 0},
        no: {"processes": 0, "flows": 0, "scenarios": 1, "gate_artifacts": 0},
    }

    # используемое значение не удаляется: 409 с числами
    r = await remove_value(client, own)
    assert detail(r, 409) == "Значение используется: процессов 2, связей 0, сценариев 1"
    assert {k: r.json()[k] for k in ZERO} == {
        "processes": 2,
        "flows": 0,
        "scenarios": 1,
        "gate_artifacts": 0,
    }
    r = await remove_value(client, ext)
    assert detail(r, 409) == "Значение используется: процессов 1, связей 1, сценариев 0"
    r = await rename_value(client, own, "Синт-свой")  # используемое переименовывается
    assert r.json()["uses"] == {"processes": 2, "flows": 0, "scenarios": 1, "gate_artifacts": 0}

    # сводка влияния и удаление условия с подтверждением
    r = await impact_of(client, g["id"])
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert ConditionImpactOut.model_validate(r.json()).model_dump() == {
        "processes": 2,
        "flows": 1,
        "scenarios": 2,
        "gate_artifacts": 0,
    }
    for confirm in (None, False):
        r = await remove(client, g["id"], confirm)
        assert detail(r, 409) == "Условие используется: процессов 2, связей 1, сценариев 2"
        assert {k: r.json()[k] for k in ZERO} == {
            "processes": 2,
            "flows": 1,
            "scenarios": 2,
            "gate_artifacts": 0,
        }
    assert await count(db, ProcessApplicability) == 4
    logs_before = len(await journal(db))
    r = await remove(client, g["id"], True)
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    assert (await journal(db))[logs_before:] == [
        (
            "condition",
            str(g["id"]),
            "deleted",
            None,
            None,
            "значений: 3, процессов 2, связей 1, сценариев 2",
        ),
        ("process", "2.1", "conditions", None, None, "условия: +0 −1"),
        ("process", "3.1", "conditions", None, None, "условия: +0 −2"),
        ("process", "2.1", "conditions", None, None, f"связь №{flow['id']}, условия: +0 −1"),
        ("scenario", str(s1["id"]), "updated", None, None, "поля: values"),
        ("scenario", str(s2["id"]), "updated", None, None, "поля: values"),
    ]
    m = await model(client)
    assert [c["id"] for c in m["conditions"]] == [p["id"]]
    assert m["process_conditions"] == [
        {"process_number": "3.1", "value_ids": [yes], "process_missing": False}
    ]
    assert [f["condition_value_ids"] for f in m["flows"]] == [[]]
    # сценарий без значений остаётся («Любое»)
    assert [(s["id"], s["values"]) for s in m["scenarios"]] == [
        (s1["id"], [{"condition_id": p["id"], "value_id": no}]),
        (s2["id"], []),
    ]
    assert await count(db, ProcessConditionValue) == 2
    assert (await impact_of(client, g["id"])).status_code == 404
    # неиспользуемое условие — без подтверждения
    x = await add_ok(client, name="Синт-Х", values=[OWN])
    assert (await impact_of(client, x["id"])).json() == ZERO
    assert (await remove(client, x["id"])).status_code == 204
    assert (await journal(db))[-1] == (
        "condition",
        str(x["id"]),
        "deleted",
        None,
        None,
        "значений: 1",
    )
    assert (await remove(client, x["id"], True)).status_code == 404
    assert "синт" not in json.dumps(await journal(db), ensure_ascii=False).casefold()


# --- условия процессов ----------------------------------------------------------------------


async def test_process_conditions_put(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT])
    p = await add_ok(client, name=PARK, values=[YES, NO])
    own, ext = ids(g).values()
    yes, no = ids(p).values()
    mc = await add_ok(client, MC, name=GEN, values=[OWN])
    logs_before = len(await journal(db))

    # номер нормализуется; значения — в порядке справочника
    got = await put_ok(client, "2.1.", [no, ext, own])
    assert got == {"process_number": "2.1", "value_ids": [own, ext, no], "process_missing": False}
    assert await put_ok(client, "2.1", [own, ext, no]) == got  # без изменений
    got = await put_ok(client, "2.1", [yes, own])
    assert got["value_ids"] == [own, yes]
    await put_ok(client, "1.1.1", [ext])
    await put_ok(client, "2.1.1", [ext])
    assert (await model(client))["process_conditions"] == [
        {"process_number": "1.1.1", "value_ids": [ext], "process_missing": False},
        {"process_number": "2.1", "value_ids": [own, yes], "process_missing": False},
        {"process_number": "2.1.1", "value_ids": [ext], "process_missing": False},
    ]
    # пустой список — условий нет
    assert await put_ok(client, "2.1.1", []) == {
        "process_number": "2.1.1",
        "value_ids": [],
        "process_missing": False,
    }
    assert await put_ok(client, "1.1", []) == {
        "process_number": "1.1",
        "value_ids": [],
        "process_missing": False,
    }
    assert (await journal(db))[logs_before:] == [
        ("process", "2.1", "conditions", None, None, "условия: +3 −0"),
        ("process", "2.1", "conditions", None, None, "условия: +1 −2"),
        ("process", "1.1.1", "conditions", None, None, "условия: +1 −0"),
        ("process", "2.1.1", "conditions", None, None, "условия: +1 −0"),
        ("process", "2.1.1", "conditions", None, None, "условия: +0 −1"),
    ]

    # проверки: нет процесса, тип, повтор, чужое или неизвестное значение
    assert detail(await put(client, "2.9", [own]), 422) == "Процесс 2.9 не найден в перечне"
    assert detail(await put(client, "2", [own]), 422) == "Тип процессов не может иметь условий"
    assert detail(await put(client, "2", []), 422) == "Тип процессов не может иметь условий"
    assert detail(await put(client, "2.1", [own, own]), 422) == "Значение указано дважды"
    assert detail(await put(client, "2.1", [999999]), 404) == "Значение условия не найдено"
    assert detail(await put(client, "2.1", [ids(mc)[OWN]]), 404) == "Значение условия не найдено"
    assert detail(await put(client, "2.x", [own]), 422) == (
        "Некорректный № БП: цифры через точку, например 1.2.3"
    )
    for body in (
        {"value_ids": ["1"]},
        {"value_ids": [0]},
        {"value_ids": [own], "x": 1},
        {"value_ids": list(range(1, 202))},
        {},
    ):
        r = await client.put(
            f"{API}/process-model/processes/2.1/conditions", json=body, headers=DEV
        )
        assert r.status_code == 422, body
    assert len((await model(client))["process_conditions"]) == 2  # ничего не изменено


# --- условия связей -------------------------------------------------------------------------


async def test_flow_conditions(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT])
    p = await add_ok(client, name=PARK, values=[YES])
    own, ext = ids(g).values()
    yes = ids(p)[YES]
    mc = await add_ok(client, MC, name=GEN, values=[OWN])

    a = await flow_ok(
        client,
        source_number="2.1",
        target_number="3.1",
        name="Синт-а",
        condition_value_ids=[yes, own],
    )
    assert a["condition_value_ids"] == [own, yes]
    b = await flow_ok(client, source_number="3.1", target_text="Синт-внешняя", name="Синт-б")
    assert b["condition_value_ids"] == []
    for body, status, text_ in (
        ({"condition_value_ids": [own, own]}, 422, "Значение указано дважды"),
        ({"condition_value_ids": [999999]}, 404, "Значение условия не найдено"),
        ({"condition_value_ids": [ids(mc)[OWN]]}, 404, "Значение условия не найдено"),
    ):
        r = await add_flow(
            client, {"source_number": "2.1", "target_number": "1.1", "name": "Синт-в", **body}
        )
        assert detail(r, status) == text_, body
    r = await add_flow(
        client,
        {
            "source_number": "2.1",
            "target_number": "1.1",
            "name": "Синт-в",
            "condition_value_ids": [0],
        },
    )
    assert r.status_code == 422
    assert len((await model(client))["flows"]) == 2
    logs_before = len(await journal(db))

    # правка: нет ключа и null — без изменений, [] — очистить, список — заменить
    r = await edit_flow(client, a["id"], {"note": "Синт-примечание"})
    assert r.status_code == 200 and r.json()["condition_value_ids"] == [own, yes]
    r = await edit_flow(client, a["id"], {"condition_value_ids": None})
    assert r.status_code == 200 and r.json()["condition_value_ids"] == [own, yes]
    r = await edit_flow(client, a["id"], {"condition_value_ids": [yes, own]})  # тот же набор
    assert r.status_code == 200
    r = await edit_flow(client, a["id"], {"condition_value_ids": [ext]})
    assert r.status_code == 200 and r.json()["condition_value_ids"] == [ext]
    r = await edit_flow(client, a["id"], {"name": "Синт-а2", "condition_value_ids": [ext, yes]})
    assert (r.json()["name"], r.json()["condition_value_ids"]) == ("Синт-а2", [ext, yes])
    r = await edit_flow(client, a["id"], {"condition_value_ids": []})
    assert r.status_code == 200 and r.json()["condition_value_ids"] == []
    r = await edit_flow(client, b["id"], {"condition_value_ids": [own]})
    assert r.json()["condition_value_ids"] == [own]
    r = await edit_flow(client, b["id"], {"condition_value_ids": [own, own]})
    assert detail(r, 422) == "Значение указано дважды"
    r = await edit_flow(client, b["id"], {"condition_value_ids": [ids(mc)[OWN]]})
    assert detail(r, 404) == "Значение условия не найдено"
    flows = {f["id"]: f for f in (await model(client))["flows"]}
    assert (flows[a["id"]]["condition_value_ids"], flows[b["id"]]["condition_value_ids"]) == (
        [],
        [own],
    )
    # журнал связей: поле conditions, номер связи и счётчики; новое название — новый выход
    # процесса (ADR-33)
    renamed = next(o["id"] for o in (await model(client))["outputs"] if o["name"] == "Синт-а2")
    entry = await db.scalar(  # запись справочника нового названия (ADR-35): в журнале — id
        select(ProcessArtifact.id).where(ProcessArtifact.name == "Синт-а2")
    )
    assert (await journal(db))[logs_before:] == [
        ("process", "2.1", "flow", None, None, f"изменена связь №{a['id']}: 2.1 → 3.1"),
        ("process", "2.1", "conditions", None, None, f"связь №{a['id']}, условия: +1 −2"),
        ("process_artifact", str(entry), "created", None, None, None),
        ("process", "2.1", "output", None, None, f"выход {renamed} создан"),
        ("process", "2.1", "flow", None, None, f"изменена связь №{a['id']}: 2.1 → 3.1"),
        ("process", "2.1", "conditions", None, None, f"связь №{a['id']}, условия: +1 −0"),
        ("process", "2.1", "conditions", None, None, f"связь №{a['id']}, условия: +0 −2"),
        ("process", "3.1", "conditions", None, None, f"связь №{b['id']}, условия: +1 −0"),
    ]
    # условия создания пишутся в журнал
    c = await flow_ok(
        client, source_number="1.1", target_number="2.1", name="Синт-в", condition_value_ids=[own]
    )
    assert (await journal(db))[-2:] == [
        ("process", "1.1", "flow", None, None, f"добавлена связь №{c['id']}: 1.1 → 2.1"),
        ("process", "1.1", "conditions", None, None, f"связь №{c['id']}, условия: +1 −0"),
    ]
    # удаление связи — её условия удаляются (каскад)
    assert await count(db, ProcessFlowCondition) == 2
    assert (await client.delete(f"{FLOWS}/{b['id']}", headers=DEV)).status_code == 204
    assert await count(db, ProcessFlowCondition) == 1
    uses = {v["id"]: v["uses"] for c in (await model(client))["conditions"] for v in c["values"]}
    assert uses[own] == {"processes": 0, "flows": 1, "scenarios": 0, "gate_artifacts": 0}


# --- сценарии -------------------------------------------------------------------------------


async def test_scenarios(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT])
    p = await add_ok(client, name=PARK, values=[YES, NO])
    own, ext = ids(g).values()
    yes, _ = ids(p).values()
    mc = await add_ok(client, MC, name=GEN, values=[OWN])
    logs_before = len(await journal(db))

    # разделители в названии сценария допустимы; значения — в порядке условий
    s = await scenario_ok(
        client,
        name=" Синт: сценарий | 1; ",
        description=DESCRIPTION,
        values=[sv(p, yes), sv(g, own)],
    )
    assert s == {
        "id": s["id"],
        "name": "Синт: сценарий | 1;",
        "description": DESCRIPTION,
        "sort": 1,
        "values": [sv(g, own), sv(p, yes)],
    }
    empty = await scenario_ok(client, name="Синт-любое")
    assert (empty["values"], empty["description"], empty["sort"]) == ([], None, 2)
    for body, status, text_ in (
        ({"name": "синт: СЦЕНАРИЙ | 1;"}, 409, "Такой сценарий уже есть"),
        (
            {"name": "Синт-2", "values": [sv(g, own), sv(g, ext)]},
            422,
            "Условие указано дважды",
        ),
        ({"name": "Синт-2", "values": [sv(p, own)]}, 422, "Значение не относится к условию"),
        (
            {"name": "Синт-2", "values": [{"condition_id": 999999, "value_id": own}]},
            422,
            "Значение не относится к условию",
        ),
        ({"name": "Синт-2", "values": [sv(g, 999999)]}, 404, "Значение условия не найдено"),
        ({"name": "Синт-2", "values": [sv(mc, ids(mc)[OWN])]}, 404, "Значение условия не найдено"),
    ):
        assert detail(await add_scenario(client, body), status) == text_, body
    for body in (
        {"name": ""},
        {"name": "я" * 201},
        {"name": "Синт-2", "description": "я" * 2001},
        {"name": "Синт-2", "values": [{"condition_id": g["id"]}]},
        {"name": "Синт-2", "sort": 1},
    ):
        assert (await add_scenario(client, body)).status_code == 422, body
    assert (await add_scenario(client, {"name": "я" * 200})).status_code == 201

    # правка: переданные поля; values заменяют значения; без изменений — без записи
    r = await edit_scenario(client, s["id"], {"values": [sv(g, ext)]})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert r.json()["values"] == [sv(g, ext)]
    n = await count(db, ChangeLog)
    assert (await edit_scenario(client, s["id"], {"values": [sv(g, ext)]})).status_code == 200
    assert (await edit_scenario(client, s["id"], {"values": None})).status_code == 200
    assert (await edit_scenario(client, s["id"], {})).status_code == 200
    assert await count(db, ChangeLog) == n
    r = await edit_scenario(client, s["id"], {"name": "Синт-переименован", "description": None})
    assert (r.json()["name"], r.json()["description"], r.json()["values"]) == (
        "Синт-переименован",
        None,
        [sv(g, ext)],
    )
    assert detail(await edit_scenario(client, s["id"], {"name": " синт-ЛЮБОЕ "}), 409) == (
        "Такой сценарий уже есть"
    )
    r = await edit_scenario(client, s["id"], {"values": [sv(g, own), sv(g, own)]})
    assert detail(r, 422) == "Условие указано дважды"
    r = await edit_scenario(client, s["id"], {"values": [sv(g, yes)]})
    assert detail(r, 422) == "Значение не относится к условию"
    assert (await edit_scenario(client, s["id"], {"name": None})).status_code == 422
    assert detail(await edit_scenario(client, 999999, {"name": "Синт"}), 404) == (
        "Сценарий не найден"
    )
    r = await edit_scenario(client, s["id"], {"values": []})
    assert r.json()["values"] == []
    r = await remove_scenario(client, empty["id"])
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    assert (await remove_scenario(client, empty["id"])).status_code == 404
    assert await count(db, ProcessScenarioValue) == 0
    rows = (await journal(db))[logs_before:]
    big = rows[2][1]
    assert rows == [
        ("scenario", str(s["id"]), "created", None, None, None),
        ("scenario", str(empty["id"]), "created", None, None, None),
        ("scenario", big, "created", None, None, None),
        ("scenario", str(s["id"]), "updated", None, None, "поля: values"),
        ("scenario", str(s["id"]), "updated", None, None, "поля: name, description"),
        ("scenario", str(s["id"]), "updated", None, None, "поля: values"),
        ("scenario", str(empty["id"]), "deleted", None, None, None),
    ]
    # в контуре не больше 100 сценариев
    db.add_all(
        ProcessScenario(contour="developer", name=f"Синт-{i}", name_key=f"синт-{i}", sort=10 + i)
        for i in range(98)
    )
    await db.commit()
    assert len((await model(client))["scenarios"]) == 100
    r = await add_scenario(client, {"name": "Синт-101"})
    assert detail(r, 422) == "Не больше 100 сценариев"
    assert (await scenario_ok(client, MC, name="Синт-101"))["sort"] == 1  # другой контур


# --- удаление процесса: разрыв, сводка влияния, номер ---------------------------------------


async def test_branch_delete_keeps_conditions_as_breaks(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT])
    own, ext = ids(g).values()
    await put_ok(client, "2.1", [own])
    await put_ok(client, "2.1.1", [own, ext])
    await put_ok(client, "2.1.1.1", [ext])
    await put_ok(client, "3.1", [ext])
    await relogin(client, "viewer")
    assert (await impact(client, "2.1"))["conditions"] == 3
    assert (await impact(client, "2.1.1"))["conditions"] == 2
    assert (await impact(client, "3.1"))["conditions"] == 1
    assert (await impact(client, "1.1"))["conditions"] == 0

    await relogin(client, "admin")
    branch = ["2.1", "2.1.1", "2.1.1.1", "2.1.2"]
    assert (await delete(client, "2.1", fingerprint(branch))).status_code == 204
    assert [
        (x["process_number"], x["process_missing"])
        for x in (await model(client))["process_conditions"]
    ] == [("2.1", True), ("2.1.1", True), ("2.1.1.1", True), ("3.1", False)]
    assert await count(db, ProcessApplicability) == 5
    # условия удалённого процесса не правятся; значения остаются используемыми
    assert detail(await put(client, "2.1.1", []), 422) == "Процесс 2.1.1 не найден в перечне"
    r = await remove_value(client, own)
    assert detail(r, 409) == "Значение используется: процессов 2, связей 0, сценариев 0"

    # номер с уцелевшими условиями новому процессу не предлагается
    assert (await create(client, {"number": "2.1", "name": "Синт-повторно"})).status_code == 201
    assert (await next_number(client, "2.1")).json()["number"] == "2.1.2"  # 2.1.1 — с условиями
    db.add(ProcessApplicability(contour="developer", process_number="2.1.2", value_id=ext))
    await db.commit()
    # строка mc не может ссылаться на значение developer (составной FK с контуром)
    db.add(ProcessApplicability(contour="mc", process_number="2.1.3", value_id=ext))
    with pytest.raises(IntegrityError, match="fk_process_applicability_value_id_"):
        await db.commit()
    await db.rollback()
    mc_condition = ProcessCondition(contour="mc", name=GEN, name_key=name_key(GEN))
    db.add(mc_condition)
    await db.flush()
    mc_value = ProcessConditionValue(
        contour="mc", condition_id=mc_condition.id, name=EXT, name_key=name_key(EXT)
    )
    db.add(mc_value)
    await db.flush()
    db.add(ProcessApplicability(contour="mc", process_number="2.1.3", value_id=mc_value.id))
    await db.commit()
    assert (await next_number(client, "2.1")).json()["number"] == "2.1.3"  # mc не считается
    # введённый номер с условиями принимается: разрыв закрыт
    r = await create(client, {"number": "2.1.1", "name": "Синт-снова"})
    assert r.status_code == 201, r.text
    after = {x["process_number"]: x for x in (await model(client))["process_conditions"]}
    assert (after["2.1"]["process_missing"], after["2.1.1"]["process_missing"]) == (False, False)
    assert after["2.1.1"]["value_ids"] == [own, ext]
    assert after["2.1.1.1"]["process_missing"] is True
    assert (await put_ok(client, "2.1.1", [ext]))["value_ids"] == [ext]


# --- изоляция контуров, роли, блокировка ----------------------------------------------------


async def test_contour_isolation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    dev = await add_ok(client, name=GEN, values=[OWN])
    mc = await add_ok(client, MC, name=GEN, values=[OWN])  # то же название — другой контур
    assert mc["sort"] == 1
    mc_own = ids(mc)[OWN]
    dev_own = ids(dev)[OWN]
    await put_ok(client, "3.1", [mc_own], MC)
    mc_flow = await flow_ok(
        client,
        MC,
        source_number="2.1",
        target_number="3.1",
        name="Синт",
        condition_value_ids=[mc_own],
    )
    mc_scenario = await scenario_ok(client, MC, name="Синт-сценарий", values=[sv(mc, mc_own)])
    dev_model = await model(client)
    assert [c["id"] for c in dev_model["conditions"]] == [dev["id"]]
    assert (dev_model["process_conditions"], dev_model["scenarios"]) == ([], [])
    mc_model = await model(client, MC)
    assert [c["id"] for c in mc_model["conditions"]] == [mc["id"]]
    assert [x["process_number"] for x in mc_model["process_conditions"]] == ["3.1"]
    assert [s["id"] for s in mc_model["scenarios"]] == [mc_scenario["id"]]

    # чужой id — 404 во всех эндпоинтах, ничего не тронуто
    assert (await edit(client, mc["id"], {"name": "Синт-х"})).status_code == 404
    assert (await impact_of(client, mc["id"])).status_code == 404
    assert (await remove(client, mc["id"], True)).status_code == 404
    assert (await add_value(client, mc["id"], "Синт-х")).status_code == 404
    assert (await rename_value(client, mc_own, "Синт-х")).status_code == 404
    assert (await remove_value(client, mc_own)).status_code == 404
    assert (await put(client, "3.1", [mc_own])).status_code == 404
    assert (await edit_flow(client, mc_flow["id"], {"condition_value_ids": []})).status_code == 404
    assert (await edit_scenario(client, mc_scenario["id"], {"name": "Синт"})).status_code == 404
    assert (await remove_scenario(client, mc_scenario["id"])).status_code == 404
    r = await edit_flow(client, mc_flow["id"], {"condition_value_ids": [dev_own]}, MC)
    assert r.status_code == 404
    assert (await impact_of(client, dev["id"], MC)).status_code == 404
    assert await model(client, MC) == mc_model

    # пользователь одного контура: чужой контур закрыт
    await relogin(client, "calc_user")
    assert (await client.get(f"{API}/process-model", headers=MC)).status_code == 403
    assert (await add(client, {"name": PARK, "values": [YES]}, MC)).status_code == 403
    assert (await remove(client, mc["id"], True, MC)).status_code == 403
    assert (await put(client, "3.1", [], MC)).status_code == 403
    assert (await add_scenario(client, {"name": "Синт"}, MC)).status_code == 403
    assert (await remove(client, mc["id"], True)).status_code == 404
    assert await count(db, ProcessCondition) == 2 and await count(db, ProcessApplicability) == 1
    await client.post(f"{API}/auth/logout")
    assert (await client.get(f"{API}/process-model", headers=DEV)).status_code == 401
    assert (await impact_of(client, dev["id"])).status_code == 401


async def test_viewer_reads_but_cannot_write(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT])
    own = ids(g)[OWN]
    await put_ok(client, "2.1", [own])
    s = await scenario_ok(client, name="Синт-сценарий", values=[sv(g, own)])
    flow = await flow_ok(client, source_number="2.1", target_number="3.1", name="Синт")
    before = await model(client)
    await relogin(client, "viewer")
    assert await model(client) == before
    assert (await impact_of(client, g["id"])).status_code == 200
    for r in (
        await add(client, {"name": PARK, "values": [YES]}),
        await edit(client, g["id"], {"name": "Синт-х"}),
        await remove(client, g["id"]),
        await remove(client, g["id"], True),
        await add_value(client, g["id"], "Синт-х"),
        await rename_value(client, own, "Синт-х"),
        await remove_value(client, ids(g)[EXT]),
        await put(client, "2.1", []),
        await add_flow(
            client,
            {
                "source_number": "1.1",
                "target_number": "2.1",
                "name": "Синт",
                "condition_value_ids": [],
            },
        ),
        await edit_flow(client, flow["id"], {"condition_value_ids": [own]}),
        await add_scenario(client, {"name": "Синт-гость"}),
        await edit_scenario(client, s["id"], {"values": []}),
        await remove_scenario(client, s["id"]),
    ):
        assert r.status_code == 403, r.request.url
    await relogin(client, "admin")
    assert await model(client) == before
    # пользователь контура правит
    await relogin(client, "calc_user")
    assert (await scenario_ok(client, name="Синт-пользователь"))["sort"] == 2
    assert (await put_ok(client, "2.1", []))["value_ids"] == []


async def test_writes_take_contour_lock(
    client: httpx.AsyncClient, users: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import process_import  # noqa: PLC0415

    await setup(client)
    taken: list[str] = []
    real = process_import.contour_lock

    async def spy(session: AsyncSession, contour: str) -> None:
        taken.append(contour)
        await real(session, contour)

    monkeypatch.setattr(process_conditions, "contour_lock", spy)
    g = await add_ok(client, name=GEN, values=[OWN, EXT])
    own, ext = ids(g).values()
    assert (await edit(client, g["id"], {"description": "Синт"})).status_code == 200
    v = (await add_value(client, g["id"], "Синт-3")).json()
    assert (await rename_value(client, v["id"], "Синт-4")).status_code == 200
    assert (await remove_value(client, v["id"])).status_code == 204
    await put_ok(client, "2.1", [own])
    s = await scenario_ok(client, name="Синт", values=[sv(g, ext)])
    assert (await edit_scenario(client, s["id"], {"values": []})).status_code == 200
    assert (await remove_scenario(client, s["id"])).status_code == 204
    assert (await remove(client, g["id"], True)).status_code == 204
    await model(client)  # чтение блокировку не берёт
    assert (await impact_of(client, 999999)).status_code == 404
    assert taken == ["developer"] * 10


# --- Excel ----------------------------------------------------------------------------------


def report_of(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code in (200, 201), r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessImportResult.model_validate(r.json()).report.model_dump()


def cond_report(sheet: bool = True, **counts: Any) -> dict[str, Any]:
    base = {
        "sheet": sheet,
        "conditions_added": 0,
        "values_added": 0,
        "descriptions_filled": 0,
        "errors": [],
        "processes_changed": 0,
        "warnings": [],
    }
    return {**base, **counts}


def rows_of(ws: Any) -> list[list[Any]]:
    return [list(r) for r in ws.iter_rows(values_only=True) if any(v is not None for v in r)]


def column(ws: Any, title: str) -> int:
    """Номер столбца (с 1) по заголовку первой строки."""
    heads = [c.value for c in ws[1]]
    return heads.index(title) + 1


def row_of(ws: Any, number: str, col: int = 1) -> int:
    for r in range(2, ws.max_row + 1):
        if ws.cell(row=r, column=col).value == number:
            return r
    raise AssertionError(number)


async def sample(client: httpx.AsyncClient, db: AsyncSession) -> dict[str, Any]:
    """Оргструктура, перечень, два условия (одно — с «формулой» в значении), условия
    процессов (и разрыв — 2.1.1.1 удалён), связей и сценарий."""
    await add_org(db, "developer", ORG)
    await setup(client)
    g = await add_ok(client, name=GEN, values=[OWN, EXT], description=DESCRIPTION)
    p = await add_ok(client, name=PARK, values=[YES, FORMULA])
    own, ext = ids(g).values()
    yes, formula = ids(p).values()
    await put_ok(client, "2.1", [own])
    await put_ok(client, "2.1.1", [yes, ext])
    await put_ok(client, "3.1", [own, ext])
    await put_ok(client, "2.1.1.1", [yes])
    assert (await delete(client, "2.1.1.1", fingerprint(["2.1.1.1"]))).status_code == 204
    f1 = await flow_ok(
        client, source_number="2.1", target_number="3.1", name="Синт-1", condition_value_ids=[own]
    )
    f2 = await flow_ok(client, source_number="1.1", target_text="Синт-внешняя", name="Синт-2")
    f3 = await flow_ok(
        client,
        source_number="3.1",
        target_number="2.1.1",
        name="Синт-3",
        condition_value_ids=[formula, ext],
    )
    await scenario_ok(client, name="Синт-сценарий", values=[sv(g, own)])
    return {"g": g, "p": p, "flows": [f1, f2, f3]}


async def test_export_and_round_trip_without_changes(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await sample(client, db)
    before = await model(client)
    await relogin(client, "viewer")  # выгрузка — всем ролям
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    wb = await export(client)
    record = next(x for x in caplog.records if x.getMessage() == "process_export")
    assert record.__dict__["condition_values"] == 4
    assert "синт" not in server_dump(caplog).casefold()
    assert wb.sheetnames == [
        "Бизнес-процессы",
        "Входы и выходы",
        "Контрольные точки",
        SHEET,
        "Роли",
        "Должности",
        "Как заполнять",
    ]
    ws = wb[SHEET]
    assert rows_of(ws) == [
        ["Условие", "Значение", "Описание условия"],
        [GEN, OWN, DESCRIPTION],
        [GEN, EXT, DESCRIPTION],
        [PARK, YES, None],
        [PARK, FORMULA, None],
    ]
    cell = ws.cell(row=5, column=2)  # защита от формул
    assert cell.data_type == "s" and cell.quotePrefix
    ps = wb["Бизнес-процессы"]
    col = column(ps, "Условия")
    assert col == ps.max_column - 1  # последний столбец — «Этапы» (спринт 56)
    cells = {ps.cell(row=r, column=1).value: ps.cell(row=r, column=col).value for r in range(2, 11)}
    assert cells == {
        "1": None,
        "1.1": None,
        "1.1.1": None,
        "2": None,
        "2.1": f"{GEN}: {OWN}",
        "2.1.1": f"{GEN}: {EXT}; {PARK}: {YES}",
        "2.1.2": None,
        "3": None,
        "3.1": f"{GEN}: {OWN} | {EXT}",
    }
    fs = wb["Входы и выходы"]
    fcol = column(fs, "Условия")
    assert fcol == fs.max_column
    assert [fs.cell(row=r, column=fcol).value for r in (2, 3, 4)] == [
        f"{GEN}: {OWN}",
        None,
        f"{GEN}: {EXT}; {PARK}: {FORMULA}",
    ]

    await relogin(client, "admin")
    data = wb_bytes(wb)
    logs_before = await count(db, ChangeLog)
    caplog.clear()
    preview = report_of(await send(client, data, dry_run=True))
    applied = report_of(await send(client, data))
    assert preview == applied
    assert applied["conditions"] == cond_report()
    assert (applied["flows"]["unchanged"], applied["flows"]["conditions_changed"]) == (3, 0)
    assert applied["kept_columns"] == []
    assert await model(client) == before  # справочник, условия процессов и связей — те же
    assert await count(db, ChangeLog) == logs_before
    dump = server_dump(caplog)
    assert "синт" not in dump.casefold()
    record = next(x for x in caplog.records if x.getMessage() == "process_import")
    assert record.__dict__["conditions_sheet"] is True
    listed = (await client.get(f"{API}/imports/processes", headers=DEV)).json()
    assert listed[0]["report"]["conditions"] == cond_report()

    # контур без условий — лист с одной шапкой, столбец «Условия» пуст; загрузка ничего не меняет
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    wb_mc = await export(client, MC)
    assert rows_of(wb_mc[SHEET]) == [["Условие", "Значение", "Описание условия"]]
    assert report_of(await send(client, wb_bytes(wb_mc), headers=MC))["conditions"] == (
        cond_report()
    )
    assert (await model(client, MC))["conditions"] == []


async def test_old_report_without_conditions_loads(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    from app.db.models import ProcessImport  # noqa: PLC0415

    await setup(client)
    old = {"new": [], "removed": [], "changed": [], "unchanged": 3, "errors": [], "flows": {}}
    db.add(ProcessImport(contour="developer", file_name="old.xlsx", rows_count=3, report=old))
    await db.commit()
    r = await client.get(f"{API}/imports/processes", headers=DEV)
    assert r.status_code == 200, r.text
    assert r.json()[0]["report"]["conditions"] == cond_report(sheet=False)
    assert r.json()[0]["report"]["flows"]["conditions_changed"] == 0


async def test_import_without_column_keeps_conditions(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    made = await sample(client, db)
    before = await model(client)
    wb = await export(client)
    ps, fs = wb["Бизнес-процессы"], wb["Входы и выходы"]
    ps.delete_cols(column(ps, "Условия"))
    fs.delete_cols(column(fs, "Условия"))
    del wb[SHEET]
    # новая связь без столбца — без условий
    fs.append([None, "1.1", None, None, "Синт-новая", "3.1", None, None, None, None])
    rep = report_of(await send(client, wb_bytes(wb)))
    assert rep["kept_columns"] == ["conditions"]
    assert rep["conditions"] == cond_report(sheet=False)
    assert (rep["flows"]["added"], rep["flows"]["unchanged"]) == (1, 3)
    assert rep["flows"]["conditions_changed"] == 0
    after = await model(client)
    assert after["conditions"] == before["conditions"]
    assert after["process_conditions"] == before["process_conditions"]
    by_id = {f["id"]: f["condition_value_ids"] for f in after["flows"]}
    for f in made["flows"]:
        assert by_id.pop(f["id"]) == f["condition_value_ids"]
    assert list(by_id.values()) == [[]]


async def test_import_sets_and_bad_cells(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    made = await sample(client, db)
    own, ext = ids(made["g"]).values()
    yes, formula = ids(made["p"]).values()
    before = await model(client)
    wb = await export(client)
    ps = wb["Бизнес-процессы"]
    col = column(ps, "Условия")
    rows = {n: row_of(ps, n) for n in ("1.1", "2", "2.1", "2.1.1", "3.1")}
    ps.cell(row=rows["2.1"], column=col).value = f"{PARK}: {YES}"  # заменён
    ps.cell(row=rows["1.1"], column=col).value = "синт-генподряд : СИНТ-собственный"  # регистр
    ps.cell(row=rows["2.1.1"], column=col).value = f"{GEN}: Синт-нет такого"  # неизвестное
    ps.cell(row=rows["3.1"], column=col).value = "Синт-мусор"  # ошибка записи
    ps.cell(row=rows["2"], column=col).value = f"{PARK}: {YES}"  # тип
    data = wb_bytes(wb)
    logs_before = await count(db, ChangeLog)
    preview = report_of(await send(client, data, dry_run=True))
    assert await model(client) == before
    applied = report_of(await send(client, data))
    assert preview == applied
    assert applied["conditions"] == cond_report(
        processes_changed=2,
        warnings=[
            {"row": rows["2"], "code": "type_conditions", "number": "2"},
            {"row": rows["2.1.1"], "code": "bad_conditions", "number": "2.1.1"},
            {"row": rows["3.1"], "code": "bad_conditions", "number": "3.1"},
        ],
    )
    assert await count(db, ChangeLog) == logs_before  # загрузка в change_log не пишет
    got = {x["process_number"]: x["value_ids"] for x in (await model(client))["process_conditions"]}
    assert got == {
        "1.1": [own],
        "2.1": [yes],
        "2.1.1": [ext, yes],  # набор сохранён
        "2.1.1.1": [yes],  # разрыв не тронут
        "3.1": [own, ext],
    }
    # пустая ячейка снимает условия
    ps.cell(row=rows["1.1"], column=col).value = None
    ps.cell(row=rows["2.1"], column=col).value = "  "
    rep = report_of(await send(client, wb_bytes(wb)))
    assert rep["conditions"]["processes_changed"] == 2
    got = {x["process_number"] for x in (await model(client))["process_conditions"]}
    assert got == {"2.1.1", "2.1.1.1", "3.1"}

    # ошибка в столбце листа связей — связи не применены
    wb = await export(client)
    fs = wb["Входы и выходы"]
    fcol = column(fs, "Условия")
    fs.cell(row=2, column=fcol).value = f"{PARK}: Синт-нет такого"
    fs.cell(row=3, column=fcol).value = f"{PARK} {YES}"
    fs.cell(row=4, column=fcol).value = f"{PARK}: {YES}"  # было бы изменение
    flows_before = (await model(client))["flows"]
    for dry in (True, False):
        rep = report_of(await send(client, wb_bytes(wb), dry_run=dry))
        assert rep["flows"]["applied"] is False
        assert rep["flows"]["errors"] == [
            {"row": 2, "code": "bad_conditions"},
            {"row": 3, "code": "bad_conditions"},
        ]
    assert (await model(client))["flows"] == flows_before
    # без ошибок — условия связей меняются и считаются
    fs.cell(row=2, column=fcol).value = f"{GEN}: {EXT} | {OWN}"
    fs.cell(row=3, column=fcol).value = None
    rep = report_of(await send(client, wb_bytes(wb)))
    assert rep["flows"]["applied"] is True
    assert (rep["flows"]["conditions_changed"], rep["flows"]["updated"]) == (2, 2)
    got_flows = [f["condition_value_ids"] for f in (await model(client))["flows"]]
    assert got_flows == [[own, ext], [], [yes]]
    assert formula not in {v for ids_ in got_flows for v in ids_}


async def test_conditions_sheet_only_adds(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    made = await sample(client, db)
    g, p = made["g"], made["p"]
    wb = await export(client)
    cs = wb[SHEET]
    cs.delete_rows(4, 2)  # строки «Паркинга» — справочник не чистится
    lines = [
        [GEN, "Синт-третий", "Синт-другое описание"],  # описание есть — не перезаписывается
        [PARK, "Синт-может быть", "Синт-описание паркинга"],  # пустое описание заполняется
        ["Синт-Этажность", "Синт-высотный", None],
        ["Синт-Этажность", "Синт-малоэтажный", "Синт-описание этажности"],
        [GEN.upper(), f" {OWN.upper()} ", None],  # есть — не переименовывается
        [None, "Синт-х", None],
        [GEN, None, None],
        ["Синт:Х", "Синт-а", None],
        ["я" * 101, "Синт-а", None],
        [GEN, "Синт-z", "я" * 2001],
    ]
    for line in lines:
        cs.append(line)
    first = 4
    ps = wb["Бизнес-процессы"]
    ps.cell(
        row=row_of(ps, "2.1.2"), column=column(ps, "Условия")
    ).value = "синт-этажность: синт-высотный"  # значение из листа того же файла
    data = wb_bytes(wb)
    logs_before = await count(db, ChangeLog)
    preview = report_of(await send(client, data, dry_run=True))
    applied = report_of(await send(client, data))
    assert preview == applied
    assert applied["conditions"] == cond_report(
        conditions_added=1,
        values_added=4,
        descriptions_filled=1,
        processes_changed=1,
        errors=[
            {"row": first + 5, "code": "no_condition"},
            {"row": first + 6, "code": "no_value"},
            {"row": first + 7, "code": "bad_name"},
            {"row": first + 8, "code": "name_too_long"},
            {"row": first + 9, "code": "description_too_long"},
        ],
    )
    assert await count(db, ChangeLog) == logs_before
    dictionary = {c["name"]: c for c in (await model(client))["conditions"]}
    assert list(dictionary) == [GEN, PARK, "Синт-Этажность"]
    assert dictionary[GEN]["description"] == DESCRIPTION
    assert [(v["name"], v["sort"]) for v in dictionary[GEN]["values"]] == [
        (OWN, 1),
        (EXT, 2),
        ("Синт-третий", 3),
    ]
    assert dictionary[PARK]["description"] == "Синт-описание паркинга"
    assert [v["name"] for v in dictionary[PARK]["values"]] == [YES, FORMULA, "Синт-может быть"]
    new = dictionary["Синт-Этажность"]
    assert (new["sort"], new["description"]) == (3, "Синт-описание этажности")
    assert [(v["name"], v["sort"]) for v in new["values"]] == [
        ("Синт-высотный", 1),
        ("Синт-малоэтажный", 2),
    ]
    got = {x["process_number"]: x["value_ids"] for x in (await model(client))["process_conditions"]}
    assert got["2.1.2"] == [new["values"][0]["id"]]
    assert (dictionary[GEN]["id"], dictionary[PARK]["id"]) == (g["id"], p["id"])
    # повтор того же файла — без изменений
    assert report_of(await send(client, data))["conditions"]["conditions_added"] == 0

    # нераспознанная шапка — лист не применяется; ссылки на его значения — предупреждения
    wb = await export(client)
    wb[SHEET].cell(row=1, column=2).value = "Вариант"
    wb[SHEET].append([GEN, "Синт-пятый", None])
    ps = wb["Бизнес-процессы"]
    r21 = row_of(ps, "2.1")
    ps.cell(row=r21, column=column(ps, "Условия")).value = f"{GEN}: Синт-пятый"
    rep = report_of(await send(client, wb_bytes(wb)))
    assert rep["conditions"] == cond_report(
        errors=[{"row": 1, "code": "bad_header"}],
        warnings=[{"row": r21, "code": "bad_conditions", "number": "2.1"}],
    )
    assert len((await model(client))["conditions"][0]["values"]) == 3

    # у условия не больше 50 значений
    many = await add_ok(client, name="Синт-много", values=[f"Синт-{i}" for i in range(49)])
    wb = await export(client)
    wb[SHEET].append(["Синт-много", "Синт-49", None])
    wb[SHEET].append(["Синт-много", "Синт-50", None])
    last = wb[SHEET].max_row
    rep = report_of(await send(client, wb_bytes(wb)))
    assert rep["conditions"]["values_added"] == 1
    assert rep["conditions"]["errors"] == [{"row": last, "code": "too_many_values"}]
    found = {c["id"]: c for c in (await model(client))["conditions"]}
    assert len(found[many["id"]]["values"]) == 50


async def test_conditions_limit(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """В контуре не больше 100 условий: API — 422, лист «Условия» — too_many_conditions
    для строк, которые создали бы 101-е и следующие условия."""
    await setup(client)
    db.add_all(
        ProcessCondition(contour="developer", name=f"Синт-{i}", name_key=f"синт-{i}", sort=i)
        for i in range(1, 98)
    )
    await db.commit()
    # лист «Условия»: 97 + 3 новых условия; четвёртое новое — ошибка в каждой своей строке
    wb = await export(client)
    cs = wb[SHEET]
    first = cs.max_row + 1
    lines = [
        ["Синт-А", "Синт-а1", None],
        ["Синт-Б", "Синт-б1", None],
        ["Синт-В", "Синт-в1", None],
        ["Синт-Г", "Синт-г1", None],  # 101-е условие
        ["Синт-А", "Синт-а2", None],  # значение уже добавленного условия — можно
        ["Синт-Г", "Синт-г2", None],
        ["Синт-1", "Синт-1-1", None],  # значение существующего условия — можно
    ]
    for line in lines:
        cs.append(line)
    data = wb_bytes(wb)
    preview = report_of(await send(client, data, dry_run=True))
    applied = report_of(await send(client, data))
    assert preview == applied
    assert applied["conditions"] == cond_report(
        conditions_added=3,
        values_added=5,
        errors=[
            {"row": first + 3, "code": "too_many_conditions"},
            {"row": first + 5, "code": "too_many_conditions"},
        ],
    )
    names = [c["name"] for c in (await model(client))["conditions"]]
    assert len(names) == 100 and "Синт-Г" not in names

    # API: 101-е условие — 422; другой контур — свой счёт
    assert detail(await add(client, {"name": "Синт-Г", "values": [OWN]}), 422) == (
        "Не больше 100 условий"
    )
    assert await count(db, ProcessCondition) == 100
    assert (await add_ok(client, MC, name="Синт-Г", values=[OWN]))["sort"] == 1
    await db.execute(
        text("DELETE FROM process_condition WHERE contour = 'developer' AND name_key = 'синт-1'")
    )
    await db.commit()
    assert (await add_ok(client, name="Синт-Г", values=[OWN]))["sort"] == 101


# --- утечки свободных текстов ---------------------------------------------------------------

LEAK_CONDITION = "Синт-УсловиеУтечка-7731"
LEAK_VALUE = "Синт-ЗначениеУтечка-5519"
LEAK_RENAMED = "Синт-ЗначениеУтечка-8842"
LEAK_SCENARIO = "Синт-СценарийУтечка-6620"
LEAK_DESCRIPTION = "Синт-ОписаниеУтечка-4410"
LEAK_SHEET = "Синт-ЛистУтечка-3301"
LEAKS = (
    LEAK_CONDITION,
    LEAK_VALUE,
    LEAK_RENAMED,
    LEAK_SCENARIO,
    LEAK_DESCRIPTION,
    LEAK_SHEET,
    "Утечка",
)


async def test_free_texts_do_not_leak(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    payloads: list[str] = []

    def keep(r: httpx.Response, status: int) -> httpx.Response:
        assert r.status_code == status, r.text
        if status >= 400:
            payloads.append(r.text)
        return r

    c = await add_ok(client, name=LEAK_CONDITION, values=[LEAK_VALUE], description=LEAK_DESCRIPTION)
    value = ids(c)[LEAK_VALUE]
    keep(await add(client, {"name": LEAK_CONDITION.upper(), "values": [LEAK_VALUE]}), 409)
    keep(await add(client, {"name": f"{LEAK_CONDITION}:", "values": [LEAK_VALUE]}), 422)
    keep(await add(client, {"name": "Синт-х", "values": [LEAK_VALUE, LEAK_VALUE]}), 422)
    keep(await add_value(client, c["id"], LEAK_VALUE), 409)
    keep(await add_value(client, c["id"], f"{LEAK_VALUE}|"), 422)
    keep(await rename_value(client, value, LEAK_RENAMED), 200)
    keep(await edit(client, c["id"], {"name": f"{LEAK_CONDITION};"}), 422)
    await put_ok(client, "2.1", [value])
    s = await scenario_ok(client, name=LEAK_SCENARIO, description=LEAK_DESCRIPTION)
    keep(await add_scenario(client, {"name": LEAK_SCENARIO}), 409)
    keep(await edit_scenario(client, s["id"], {"values": [sv(c, value)]}), 200)
    keep(await remove_value(client, value), 409)
    keep(await remove(client, c["id"]), 409)
    # загрузка: строка листа с ошибкой, неизвестное значение в ячейке процесса и связи
    wb = await export(client)
    wb[SHEET].append([LEAK_SHEET, LEAK_SHEET, LEAK_DESCRIPTION])
    wb[SHEET].append([f"{LEAK_SHEET}:", LEAK_SHEET, None])
    ps = wb["Бизнес-процессы"]
    ps.cell(row=row_of(ps, "3.1"), column=column(ps, "Условия")).value = f"{LEAK_SHEET}: x"
    fs = wb["Входы и выходы"]
    fs.append([None, "2.1", None, None, "Синт-связь", "3.1", None, None, None, None, LEAK_VALUE])
    for dry in (True, False):
        r = await send(client, wb_bytes(wb), dry_run=dry)
        payloads.append(keep(r, 200 if dry else 201).text)
    payloads.append((await client.get(f"{API}/imports/processes", headers=DEV)).text)
    keep(await remove(client, c["id"], True), 204)
    keep(await remove_scenario(client, s["id"]), 204)

    journal_dump = json.dumps(await journal(db), ensure_ascii=False)
    dump = server_dump(caplog)
    for leak in LEAKS:
        assert leak not in journal_dump, leak
        assert leak not in dump, leak
        for payload in payloads:
            assert leak not in payload, leak
    assert "process_import" in dump and "condition_deleted" in dump


# --- ограничения БД и миграция ---------------------------------------------------------------

INSERT_CONDITION = text(
    "INSERT INTO process_condition (contour, name, name_key, description) "
    "VALUES (:contour, :name, :key, :description) RETURNING id"
)
INSERT_VALUE = text(
    "INSERT INTO process_condition_value (contour, condition_id, name, name_key) "
    "VALUES (:contour, :condition, :name, :key) RETURNING id"
)


def cond(**over: Any) -> dict[str, Any]:
    return {"contour": "developer", "name": GEN, "key": name_key(GEN), "description": None, **over}


def val(condition: int, **over: Any) -> dict[str, Any]:
    base = {"contour": "developer", "condition": condition, "name": OWN, "key": name_key(OWN)}
    return {**base, **over}


@pytest.mark.parametrize(
    ("row", "constraint"),
    [
        (cond(name=""), "ck_process_condition_name_length"),
        (cond(name="я" * 101), "ck_process_condition_name_length"),
        (cond(name="Синт:Г"), "ck_process_condition_name_separators"),
        (cond(name="Синт;Г"), "ck_process_condition_name_separators"),
        (cond(name="Синт|Г"), "ck_process_condition_name_separators"),
        (cond(description="я" * 2001), "ck_process_condition_description_length"),
        (cond(contour="nope"), "fk_process_condition_contour_contours"),
    ],
)
async def test_db_condition_checks(db: AsyncSession, row: dict[str, Any], constraint: str) -> None:
    with pytest.raises(IntegrityError, match=constraint):
        await db.execute(INSERT_CONDITION, row)
    await db.rollback()


async def test_db_unique_composite_fk_and_cascade(db: AsyncSession) -> None:
    g = (await db.execute(INSERT_CONDITION, cond())).scalar_one()
    p = (await db.execute(INSERT_CONDITION, cond(name=PARK, key=name_key(PARK)))).scalar_one()
    await db.execute(INSERT_CONDITION, cond(contour="mc"))
    own = (await db.execute(INSERT_VALUE, val(g))).scalar_one()
    yes = (await db.execute(INSERT_VALUE, val(p, name=YES, key=name_key(YES)))).scalar_one()
    await db.execute(INSERT_VALUE, val(p))  # то же значение в другом условии
    await db.commit()
    for stmt, row, constraint in (
        (INSERT_CONDITION, cond(), "uq_process_condition_name"),
        (INSERT_VALUE, val(g), "uq_process_condition_value_name"),
        (INSERT_VALUE, val(g, name="Синт|в", key="синт|в"), "ck_process_condition_value_name_sep"),
        (INSERT_VALUE, val(g, name="я" * 101, key="я"), "ck_process_condition_value_name_length"),
        (INSERT_VALUE, val(999999), "fk_process_condition_value_condition_id_"),
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(stmt, row)
        await db.rollback()
    scenario = (
        await db.execute(
            text(
                "INSERT INTO process_scenario (contour, name, name_key) "
                "VALUES ('developer', 'Синт: с | 1;', 'синт: с | 1;') RETURNING id"
            )
        )
    ).scalar_one()
    insert_sv = text(
        "INSERT INTO process_scenario_value (contour, scenario_id, condition_id, value_id) "
        "VALUES ('developer', :s, :c, :v)"
    )
    await db.execute(insert_sv, {"s": scenario, "c": g, "v": own})
    await db.commit()
    for row, constraint in (
        ({"s": scenario, "c": p, "v": own}, "fk_process_scenario_value_value_id_"),  # чужое
        ({"s": scenario, "c": g, "v": own}, "uq_process_scenario_value"),
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(insert_sv, row)
        await db.rollback()
    with pytest.raises(IntegrityError, match="ck_process_scenario_name_length"):
        await db.execute(
            text(
                "INSERT INTO process_scenario (contour, name, name_key) "
                "VALUES ('developer', :n, 'x')"
            ),
            {"n": "я" * 201},
        )
    await db.rollback()
    insert_pa = text(
        "INSERT INTO process_applicability (contour, process_number, value_id) "
        "VALUES ('developer', :n, :v)"
    )
    await db.execute(insert_pa, {"n": "2.1", "v": own})
    await db.execute(insert_pa, {"n": "2.1", "v": yes})
    await db.commit()
    with pytest.raises(IntegrityError, match="uq_process_applicability"):
        await db.execute(insert_pa, {"n": "2.1", "v": own})
    await db.rollback()
    # удаление условия: значения, строки процессов и значения сценариев — каскадом
    await db.execute(text("DELETE FROM process_condition WHERE id = :id"), {"id": g})
    await db.commit()
    assert await count(db, ProcessApplicability) == 1
    assert await count(db, ProcessScenarioValue) == 0
    assert await count(db, ProcessScenario) == 1


async def test_db_rows_reference_only_own_contour(db: AsyncSession) -> None:
    """Составные FK с contour: строка одного контура не ссылается на строку другого."""
    g = (await db.execute(INSERT_CONDITION, cond())).scalar_one()
    m = (await db.execute(INSERT_CONDITION, cond(contour="mc"))).scalar_one()
    own = (await db.execute(INSERT_VALUE, val(g))).scalar_one()
    mc_own = (await db.execute(INSERT_VALUE, val(m, contour="mc"))).scalar_one()
    insert_flow = text(
        "INSERT INTO process_flow (contour, source_number, target_number, name, name_key, "
        "artifact_id) VALUES (:contour, '2.1', '3.1', 'Синт', 'синт', :a) RETURNING id"
    )
    flow = (
        await db.execute(
            insert_flow, {"contour": "developer", "a": await artifact(db, "developer", "синт")}
        )
    ).scalar_one()
    mc_flow = (
        await db.execute(insert_flow, {"contour": "mc", "a": await artifact(db, "mc", "синт")})
    ).scalar_one()
    insert_scenario = text(
        "INSERT INTO process_scenario (contour, name, name_key) "
        "VALUES (:contour, 'Синт', 'синт') RETURNING id"
    )
    scenario = (await db.execute(insert_scenario, {"contour": "developer"})).scalar_one()
    mc_scenario = (await db.execute(insert_scenario, {"contour": "mc"})).scalar_one()
    await db.commit()
    insert_pa = text(
        "INSERT INTO process_applicability (contour, process_number, value_id) "
        "VALUES (:contour, '2.1', :v)"
    )
    insert_fc = text(
        "INSERT INTO process_flow_condition (contour, flow_id, value_id) VALUES (:contour, :f, :v)"
    )
    insert_sv = text(
        "INSERT INTO process_scenario_value (contour, scenario_id, condition_id, value_id) "
        "VALUES (:contour, :s, :c, :v)"
    )
    for stmt, row, constraint in (
        (
            INSERT_VALUE,
            val(g, contour="mc", name=YES, key=name_key(YES)),
            "fk_process_condition_value_condition_id_",
        ),
        (insert_pa, {"contour": "mc", "v": own}, "fk_process_applicability_value_id_"),
        (insert_fc, {"contour": "mc", "f": flow, "v": mc_own}, "fk_process_flow_condition_flow_"),
        (insert_fc, {"contour": "mc", "f": mc_flow, "v": own}, "fk_process_flow_condition_value_"),
        (
            insert_sv,
            {"contour": "mc", "s": scenario, "c": m, "v": mc_own},
            "fk_process_scenario_value_scenario_id_",
        ),
        (
            insert_sv,
            {"contour": "mc", "s": mc_scenario, "c": g, "v": own},
            "fk_process_scenario_value_condition_id_",
        ),
        (
            insert_sv,
            {"contour": "developer", "s": scenario, "c": g, "v": mc_own},
            "fk_process_scenario_value_value_id_",
        ),
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(stmt, row)
        await db.rollback()
    # свои ссылки — принимаются
    for contour, f, s, c, v in (
        ("developer", flow, scenario, g, own),
        ("mc", mc_flow, mc_scenario, m, mc_own),
    ):
        await db.execute(insert_pa, {"contour": contour, "v": v})
        await db.execute(insert_fc, {"contour": contour, "f": f, "v": v})
        await db.execute(insert_sv, {"contour": contour, "s": s, "c": c, "v": v})
    await db.commit()
    assert await count(db, ProcessApplicability) == 2
    assert await count(db, ProcessFlowCondition) == 2
    assert await count(db, ProcessScenarioValue) == 2
    # каскады сохранены: удаление связи и значения убирает строки только своего контура
    await db.execute(text("DELETE FROM process_flow WHERE id = :id"), {"id": flow})
    await db.execute(text("DELETE FROM process_condition_value WHERE id = :id"), {"id": mc_own})
    await db.commit()
    assert await count(db, ProcessFlowCondition) == 0
    assert await count(db, ProcessApplicability) == 1
    assert await count(db, ProcessScenarioValue) == 1


async def test_commit_maps_only_name_uniqueness(db: AsyncSession) -> None:
    """Страховка _commit: нарушение уникальности названия — 409 «… уже есть», другое
    нарушение целостности не подменяется."""
    db.add(ProcessCondition(contour="developer", name=GEN, name_key=name_key(GEN)))
    await db.commit()
    db.add(ProcessCondition(contour="developer", name=GEN, name_key=name_key(GEN)))
    with pytest.raises(AppError) as err:
        await process_conditions._commit(db)
    assert (err.value.status, err.value.detail) == (409, "Такое условие уже есть")
    db.add(ProcessCondition(contour="developer", name="Синт:Х", name_key="синт:х"))
    with pytest.raises(IntegrityError, match="ck_process_condition_name_separators"):
        await process_conditions._commit(db)
    db.add(ProcessConditionValue(contour="developer", condition_id=999999, name=OWN, name_key="x"))
    with pytest.raises(IntegrityError, match="fk_process_condition_value_condition_id_"):
        await process_conditions._commit(db)
    assert await count(db, ProcessCondition) == 1


TABLES = (
    "process_condition",
    "process_condition_value",
    "process_applicability",
    "process_flow_condition",
    "process_scenario",
    "process_scenario_value",
)


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if any(t in repr(d) for t in (*TABLES, "change_log"))
    ]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


async def test_migration_0031_up_down_up(db: AsyncSession) -> None:
    journal_row = text(
        "INSERT INTO change_log (contour, entity, entity_key, field) "
        "VALUES ('developer', :e, '2.1', :f)"
    )

    flow_unique = text(
        "SELECT count(*) FROM pg_constraint WHERE conname = 'uq_process_flow_contour_id'"
    )

    async def tables() -> list[str | None]:
        found = [await db.scalar(text(f"SELECT to_regclass('{t}')::text")) for t in TABLES]
        await db.commit()
        return found

    try:
        g = (await db.execute(INSERT_CONDITION, cond())).scalar_one()
        await db.execute(INSERT_VALUE, val(g))
        for entity, fld in (
            ("condition", "created"),
            ("condition_value", "created"),
            ("scenario", "deleted"),
            ("process", "conditions"),
            ("process", "control_point"),
            ("control_point", "created"),
        ):
            await db.execute(journal_row, {"e": entity, "f": fld})
        await db.commit()
        assert await tables() == list(TABLES)

        assert await db.scalar(flow_unique) == 1
        alembic("downgrade", "0030")
        assert await tables() == [None] * len(TABLES)
        assert await db.scalar(flow_unique) == 0  # ограничение process_flow снято
        rows = await db.execute(text("SELECT entity, field FROM change_log ORDER BY entity"))
        assert [tuple(r) for r in rows.all()] == [
            ("control_point", "created"),
            ("process", "control_point"),
        ]
        await db.commit()
        for entity in ("condition", "condition_value", "scenario"):
            with pytest.raises(IntegrityError, match="ck_change_log_entity"):
                await db.execute(journal_row, {"e": entity, "f": "created"})
            await db.rollback()
        await db.execute(journal_row, {"e": "control_point", "f": "updated"})  # прежний список
        await db.commit()
    finally:
        alembic("upgrade", "head")
    assert await tables() == list(TABLES)
    assert await db.scalar(flow_unique) == 1
    assert await db.scalar(text("SELECT count(*) FROM process_condition")) == 0
    g = (await db.execute(INSERT_CONDITION, cond())).scalar_one()
    await db.execute(INSERT_VALUE, val(g))
    await db.execute(journal_row, {"e": "condition", "f": "created"})
    await db.commit()
