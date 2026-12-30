"""API справочников процессов (спринт 45, ADR-35): «Документы и информация» и «Внешние
стороны» в GET /process-model, ссылки выходов и связей на записи, создание (повтор — 409),
переименование с копиями во всех выходах и связях (занято — 409, не помещается в ключ — 422,
ничего не меняется), правка вида и описания, удаление только неиспользуемой записи,
объединение «А в Б» (склейка выходов и передач, предпросмотр), предел 5000 записей, роли,
контуры, журнал без названий. Названия — только синтетика «Синт-…»."""

import logging
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import ArtifactOut, MergeOut, PartyOut
from app.db.models import ChangeLog, ProcessArtifact, ProcessFlow, ProcessOutput
from app.services.process_flows import KEY_MAX_BYTES, name_key
from tests.api.test_process_edit import DEV, MC, relogin
from tests.api.test_process_editor import create, server_dump
from tests.api.test_process_flows import add_ok, edit, setup
from tests.api.test_process_outputs import (
    MODEL,
    OUTPUTS,
    condition_value,
    link_ok,
    model,
    output_ok,
)
from tests.api.test_processes import login

ARTIFACTS = f"{MODEL}/artifacts"
PARTIES = f"{MODEL}/parties"
ACT, ACT_LONG, REF = "Синт-Акт", "Синт-Акт приёмки", "Синт-Справка"
BANK, SUPPLIER = "Синт-Банк", "Синт-Поставщик"
BANK_PAO = "Синт-Банк ПАО"
REQUEST, REPORT = "Синт-Заявка", "Синт-Отчёт"
DUPLICATE = "Такая запись уже есть"
TAKEN = "Такая запись уже есть — объедините записи"
SELF = "Нельзя объединить запись с самой собой"
# счётчики гейтов сводки объединения: в этих тестах гейтов нет
NO_GATES = {"gate_artifacts": 0, "gate_artifacts_merged": 0, "gate_sources_dropped": 0}


async def created(
    client: httpx.AsyncClient, url: str, body: dict[str, Any], headers: dict[str, str] = DEV
) -> dict[str, Any]:
    r = await client.post(url, json=body, headers=headers)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    schema = ArtifactOut if url == ARTIFACTS else PartyOut
    return schema.model_validate(r.json()).model_dump()


async def patched(
    client: httpx.AsyncClient, url: str, entry_id: int, body: dict[str, Any]
) -> dict[str, Any]:
    r = await client.patch(f"{url}/{entry_id}", json=body, headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    schema = ArtifactOut if url == ARTIFACTS else PartyOut
    return schema.model_validate(r.json()).model_dump()


async def merge(
    client: httpx.AsyncClient,
    url: str,
    entry_id: int,
    into_id: int,
    *,
    dry_run: bool = False,
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    params = {"dry_run": "true"} if dry_run else {}
    return await client.post(
        f"{url}/{entry_id}/merge", params=params, json={"into_id": into_id}, headers=headers
    )


async def merged(
    client: httpx.AsyncClient, url: str, entry_id: int, into_id: int, *, dry_run: bool = False
) -> dict[str, Any]:
    r = await merge(client, url, entry_id, into_id, dry_run=dry_run)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return MergeOut.model_validate(r.json()).model_dump()


def ids(entries: list[dict[str, Any]]) -> dict[str, int]:
    """Название записи -> id."""
    return {e["name"]: e["id"] for e in entries}


def ends(flow: dict[str, Any]) -> tuple[Any, ...]:
    return flow["source_number"], flow["source_text"], flow["target_number"], flow["target_text"]


# --- чтение ---------------------------------------------------------------------------------


async def test_model_lists_dictionaries(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """GET /process-model: записи обоих справочников (sort, id), у выхода — artifact_id,
    у связи — artifact_id, source_party_id, target_party_id; no-store."""
    await setup(client)
    out = await output_ok(client, "2.1", ACT, targets=["3.1"], external=[BANK])
    ref = await created(
        client, ARTIFACTS, {"name": f"  {REF} ", "kind": "document", "description": "Синт-описание"}
    )
    assert ref == {
        "id": ref["id"],
        "name": REF,
        "kind": "document",
        "description": "Синт-описание",
        "sort": 2,
    }
    inbound = await add_ok(client, source_text=BANK, target_number="1.1", name=REF)
    [unnamed] = await link_ok(client, "2.1", "1.1", [])

    got = await model(client)
    act, bank = ids(got["artifacts"])[ACT], ids(got["parties"])[BANK]
    assert got["artifacts"] == [
        {"id": act, "name": ACT, "kind": None, "description": None, "sort": 1},
        ref,
    ]
    assert got["parties"] == [{"id": bank, "name": BANK, "description": None, "sort": 1}]
    assert out["artifact_id"] == act
    assert got["outputs"] == [out]
    refs = {
        ends(f): (f["artifact_id"], f["source_party_id"], f["target_party_id"])
        for f in got["flows"]
    }
    assert refs == {
        ("2.1", None, "3.1", None): (act, None, None),
        ("2.1", None, None, BANK): (act, None, bank),
        (None, BANK, "1.1", None): (ref["id"], bank, None),
        ("2.1", None, "1.1", None): (None, None, None),  # без названия — без записи
    }
    assert (inbound["artifact_id"], inbound["source_party_id"]) == (ref["id"], bank)
    assert unnamed["artifact_id"] is None

    await db.execute(update(ProcessArtifact).where(ProcessArtifact.id == act).values(sort=10))
    await db.commit()
    assert [a["id"] for a in (await model(client))["artifacts"]] == [ref["id"], act]


# --- создание и правка ----------------------------------------------------------------------


async def test_create_duplicate_409(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """То же название без учёта регистра и пробелов — 409; неверные значения — 422."""
    await login(client, "admin")
    act = await created(client, ARTIFACTS, {"name": ACT})
    assert act == {"id": act["id"], "name": ACT, "kind": None, "description": None, "sort": 1}
    bank = await created(client, PARTIES, {"name": BANK, "description": " Синт-описание "})
    assert bank == {"id": bank["id"], "name": BANK, "description": "Синт-описание", "sort": 1}
    for url, name in ((ARTIFACTS, " синт-акт "), (PARTIES, "СИНТ-БАНК  ")):
        r = await client.post(url, json={"name": name}, headers=DEV)
        assert r.status_code == 409 and r.json()["detail"] == DUPLICATE, url
    for url, body in (
        (ARTIFACTS, {"name": "   "}),
        (ARTIFACTS, {"name": REF, "kind": "bad"}),
        (ARTIFACTS, {"name": "Ж" * 501}),
        (ARTIFACTS, {"name": REF, "description": "Ж" * 2001}),
        (PARTIES, {"name": "Ж" * 301}),
        (PARTIES, {"name": SUPPLIER, "kind": "document"}),  # у сторон вида нет
    ):
        r = await client.post(url, json=body, headers=DEV)
        assert r.status_code == 422, (url, body)
    r = await client.post(ARTIFACTS, json={"name": "ΐ" * 500}, headers=DEV)
    assert r.status_code == 422 and r.json()["detail"] == "Название записи слишком длинное"
    got = await model(client)
    assert (got["artifacts"], got["parties"]) == ([act], [bank])


async def test_rename_updates_copies(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Переименование меняет название у всех выходов и передач с записью (и name_key копий);
    только регистр — тоже; занято другой записью — 409, ничего не меняется. Внешняя
    сторона — тексты концов. Вид и описание: null очищает."""
    await setup(client)
    out = await output_ok(client, "2.1", ACT, targets=["3.1"], external=[BANK])
    await output_ok(client, "1.1", ACT)
    await add_ok(client, source_text=SUPPLIER, target_number="2.1", name=ACT)
    await created(client, ARTIFACTS, {"name": REF})
    got = await model(client)
    act, bank = ids(got["artifacts"])[ACT], ids(got["parties"])[BANK]

    renamed = await patched(client, ARTIFACTS, act, {"name": f" {ACT_LONG} "})
    assert renamed == {"id": act, "name": ACT_LONG, "kind": None, "description": None, "sort": 1}
    got = await model(client)
    assert [o["name"] for o in got["outputs"]] == [ACT_LONG, ACT_LONG]
    named = [f for f in got["flows"] if f["artifact_id"] == act]
    assert len(named) == 3 and {f["name"] for f in named} == {ACT_LONG}
    keys = set(
        (await db.execute(select(ProcessOutput.name_key).where(ProcessOutput.artifact_id == act)))
        .scalars()
        .all()
    ) | set(
        (await db.execute(select(ProcessFlow.name_key).where(ProcessFlow.artifact_id == act)))
        .scalars()
        .all()
    )
    await db.commit()
    assert keys == {name_key(ACT_LONG)}
    # передача по новому названию находит выход 2.1 — ключ копии обновлён
    flow = await add_ok(client, source_number="2.1", target_number="1.1", name="синт-акт  приёмки")
    assert (flow["output_id"], flow["name"]) == (out["id"], ACT_LONG)

    # только написание — копии тоже
    spelled = "Синт-акт Приёмки"
    assert (await patched(client, ARTIFACTS, act, {"name": spelled}))["name"] == spelled
    got = await model(client)
    assert {o["name"] for o in got["outputs"]} == {spelled}
    assert {f["name"] for f in got["flows"] if f["artifact_id"] == act} == {spelled}

    # название другой записи — 409, ничего не изменилось
    r = await client.patch(f"{ARTIFACTS}/{act}", json={"name": " синт-справка"}, headers=DEV)
    assert r.status_code == 409 and r.json()["detail"] == TAKEN
    assert await model(client) == got

    # внешняя сторона: тексты концов; занято — 409
    party = await patched(client, PARTIES, bank, {"name": BANK_PAO})
    assert party == {"id": bank, "name": BANK_PAO, "description": None, "sort": 1}
    got = await model(client)
    assert [f["target_text"] for f in got["flows"] if f["target_party_id"] == bank] == [BANK_PAO]
    r = await client.patch(f"{PARTIES}/{bank}", json={"name": "синт-поставщик"}, headers=DEV)
    assert r.status_code == 409 and r.json()["detail"] == TAKEN
    assert await model(client) == got

    # вид и описание: значение, затем null — очищено; название не меняется
    body = {"kind": "decision", "description": "Синт-описание"}
    assert (await patched(client, ARTIFACTS, act, body))["kind"] == "decision"
    cleared = await patched(client, ARTIFACTS, act, {"kind": None, "description": None})
    assert cleared == {"id": act, "name": spelled, "kind": None, "description": None, "sort": 1}
    assert (await patched(client, PARTIES, bank, {"description": "Синт-д"}))["description"] == (
        "Синт-д"
    )
    assert (await patched(client, PARTIES, bank, {"description": None}))["description"] is None
    r = await client.patch(f"{ARTIFACTS}/{act}", json={"name": None}, headers=DEV)
    assert r.status_code == 422
    r = await client.patch(f"{ARTIFACTS}/999999", json={"kind": None}, headers=DEV)
    assert r.status_code == 404


async def test_rename_too_long_changes_nothing(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Review Focus 3: новое название записи с длинной внешней стороной связи не помещается
    в строку уникального индекса — 422 «Название выхода слишком длинное», запись и копии
    не изменились. Для внешней стороны с длинным названием передачи — 422 «Название связи
    слишком длинное»."""
    await setup(client)
    far = "Синт-" + "Ж" * 290
    await output_ok(client, "2.1", ACT, external=[far])
    before = await model(client)
    act = ids(before["artifacts"])[ACT]
    wide = "Синт-" + "ΐ" * 320
    assert len(name_key(wide).encode()) <= KEY_MAX_BYTES
    assert len(name_key(wide).encode()) + len(far.encode()) > KEY_MAX_BYTES
    r = await client.patch(f"{ARTIFACTS}/{act}", json={"name": wide}, headers=DEV)
    assert r.status_code == 422 and r.json()["detail"] == "Название выхода слишком длинное"
    assert await model(client) == before

    long_name = "Синт-" + "ΐ" * 350
    await output_ok(client, "3.1", long_name, external=[BANK])
    before = await model(client)
    bank = ids(before["parties"])[BANK]
    other = "Синт-" + "Щ" * 290  # новое название, такой записи нет
    r = await client.patch(f"{PARTIES}/{bank}", json={"name": other}, headers=DEV)
    assert r.status_code == 422 and r.json()["detail"] == "Название связи слишком длинное"
    assert await model(client) == before


# --- удаление -------------------------------------------------------------------------------


async def test_delete_used_409_unused_204(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Используемая запись — 409 со счётчиками: процессов (у выхода — его процесс, у передачи
    — источник-процесс, иначе получатель) и связей; неиспользуемая — 204; запись, у которой
    убрали выходы и связи, удаляется."""
    await setup(client)
    out = await output_ok(client, "2.1", ACT, targets=["3.1"], external=[BANK])
    inbound = await add_ok(client, source_text=SUPPLIER, target_number="1.1", name=ACT)
    await output_ok(client, "3.1", REF)  # выход без передач
    spare = await created(client, ARTIFACTS, {"name": "Синт-Лишняя"})
    spare_party = await created(client, PARTIES, {"name": "Синт-Сторона"})
    got = await model(client)
    artifacts, parties = ids(got["artifacts"]), ids(got["parties"])

    for url, entry_id, detail in (
        (ARTIFACTS, artifacts[ACT], "Используется: процессов 2, связей 3"),
        (ARTIFACTS, artifacts[REF], "Используется: процессов 1, связей 0"),
        (PARTIES, parties[BANK], "Используется: процессов 1, связей 1"),
        (PARTIES, parties[SUPPLIER], "Используется: процессов 1, связей 1"),
    ):
        r = await client.delete(f"{url}/{entry_id}", headers=DEV)
        assert r.status_code == 409 and r.json()["detail"] == detail, (url, entry_id)
    assert await model(client) == got

    for url, entry_id in ((ARTIFACTS, spare["id"]), (PARTIES, spare_party["id"])):
        r = await client.delete(f"{url}/{entry_id}", headers=DEV)
        assert r.status_code == 204, r.text
        assert (await client.delete(f"{url}/{entry_id}", headers=DEV)).status_code == 404
    got = await model(client)
    assert sorted(ids(got["artifacts"])) == sorted([ACT, REF])
    assert sorted(ids(got["parties"])) == sorted([BANK, SUPPLIER])

    # выход и связь удалены — записи не используются
    assert (await client.delete(f"{OUTPUTS}/{out['id']}", headers=DEV)).status_code == 204
    r = await client.delete(f"{MODEL}/flows/{inbound['id']}", headers=DEV)
    assert r.status_code == 204
    for url, entry_id in (
        (ARTIFACTS, artifacts[ACT]),
        (PARTIES, parties[BANK]),
        (PARTIES, parties[SUPPLIER]),
    ):
        assert (await client.delete(f"{url}/{entry_id}", headers=DEV)).status_code == 204
    got = await model(client)
    assert (list(ids(got["artifacts"])), got["parties"]) == ([REF], [])


# --- объединение ----------------------------------------------------------------------------


async def test_merge_outputs_and_flows(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """У 1.1 выходы A и B с передачей в 1.2: у A — триггер и примечание, у B — условие
    и примечание. Предпросмотр считает и ничего не меняет; объединение оставляет выход B
    и передачу B с её условием и примечанием, триггер сохраняется; записи A нет."""
    await setup(client)
    assert (await create(client, {"number": "1.2", "name": "Синт-процесс"})).status_code == 201
    out_a = await output_ok(client, "1.1", ACT, targets=["1.2"])
    out_b = await output_ok(client, "1.1", REF, targets=["1.2"])
    got = await model(client)
    flow_a, flow_b = (
        next(f for f in got["flows"] if f["output_id"] == o["id"]) for o in (out_a, out_b)
    )
    r = await edit(client, flow_a["id"], {"is_trigger": True, "note": "Синт-примечание A"})
    assert r.status_code == 200, r.text
    value = await condition_value(client)
    body = {"condition_value_ids": [value], "note": "Синт-примечание B"}
    assert (await edit(client, flow_b["id"], body)).status_code == 200
    before = await model(client)
    a, b = ids(before["artifacts"])[ACT], ids(before["artifacts"])[REF]

    counts = {"processes": 1, "outputs_merged": 1, "flows_merged": 1, **NO_GATES}
    assert await merged(client, ARTIFACTS, a, b, dry_run=True) == counts
    assert await model(client) == before
    assert await merged(client, ARTIFACTS, a, b) == counts

    got = await model(client)
    assert got["outputs"] == [out_b]
    [flow] = [f for f in got["flows"] if f["source_number"] == "1.1"]
    assert (flow["id"], flow["output_id"], flow["artifact_id"], flow["name"]) == (
        flow_b["id"],
        out_b["id"],
        b,
        REF,
    )
    assert flow["condition_value_ids"] == [value]
    assert (flow["note"], flow["is_trigger"]) == ("Синт-примечание B", True)
    assert list(ids(got["artifacts"])) == [REF]


async def test_merge_repoints_flow_to_surviving_output(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Выход A склеивается с выходом B того же процесса, а передача A к получателю, которого
    у B нет, переходит к выходу B: id передачи сохраняется, output_id — выход B (порядок
    записи не даёт каскаду ON DELETE CASCADE по output_id удалить передачу вместе с выходом A)."""
    await setup(client)
    out_a = await output_ok(client, "2.1", ACT, targets=["3.1", "1.1"])
    out_b = await output_ok(client, "2.1", REF, targets=["3.1"])
    before = await model(client)
    a, b = ids(before["artifacts"])[ACT], ids(before["artifacts"])[REF]
    to_receiver = next(
        f for f in before["flows"] if f["output_id"] == out_a["id"] and f["target_number"] == "1.1"
    )

    counts = {"processes": 1, "outputs_merged": 1, "flows_merged": 1, **NO_GATES}
    assert await merged(client, ARTIFACTS, a, b) == counts

    got = await model(client)
    assert got["outputs"] == [out_b]
    flows = {f["id"]: f for f in got["flows"] if f["source_number"] == "2.1"}
    assert len(flows) == 2 and to_receiver["id"] in flows
    kept = flows[to_receiver["id"]]
    assert (kept["output_id"], kept["artifact_id"], kept["name"]) == (out_b["id"], b, REF)
    assert {f["output_id"] for f in flows.values()} == {out_b["id"]}


async def test_merge_repoints_without_matches(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Без совпадений выход и передачи A переходят к записи B: название — написание B,
    id выхода и передач сохраняются."""
    await setup(client)
    out = await output_ok(client, "2.1", "синт-акт", external=[BANK])
    inbound = await add_ok(client, source_text=SUPPLIER, target_number="3.1", name="синт-акт")
    ref = await created(client, ARTIFACTS, {"name": REF})
    before = await model(client)
    a = ids(before["artifacts"])["синт-акт"]
    counts = {"processes": 2, "outputs_merged": 0, "flows_merged": 0, **NO_GATES}
    assert await merged(client, ARTIFACTS, a, ref["id"]) == counts
    got = await model(client)
    assert got["outputs"] == [{**out, "name": REF, "artifact_id": ref["id"]}]
    assert [(f["id"], f["name"], f["artifact_id"]) for f in got["flows"]] == [
        (f["id"], REF, ref["id"]) for f in before["flows"]
    ]
    assert inbound["id"] in {f["id"] for f in got["flows"]}
    assert got["artifacts"] == [ref]


async def test_merge_parties(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Связи с «Синт-Банк» и «Синт-Банк ПАО» на одном конце и с одним названием склеиваются
    в связь «Синт-Банк» (её примечание, триггер — если был у любой); остальные связи ПАО
    переходят к «Синт-Банк» — тексты концов становятся её названием."""
    await setup(client)
    kept = await add_ok(client, source_text=BANK, target_number="2.1", name=REQUEST)
    gone = await add_ok(
        client,
        source_text=BANK_PAO,
        target_number="2.1",
        name=REQUEST,
        note="Синт-примечание ПАО",
        is_trigger=True,
    )
    out = await output_ok(client, "3.1", REPORT, external=[BANK_PAO])
    before = await model(client)
    bank, pao = ids(before["parties"])[BANK], ids(before["parties"])[BANK_PAO]

    counts = {"processes": 2, "outputs_merged": 0, "flows_merged": 1, **NO_GATES}
    assert await merged(client, PARTIES, pao, bank, dry_run=True) == counts
    assert await model(client) == before
    assert await merged(client, PARTIES, pao, bank) == counts

    got = await model(client)
    assert got["parties"] == [{"id": bank, "name": BANK, "description": None, "sort": 1}]
    flows = {f["id"]: f for f in got["flows"]}
    assert gone["id"] not in flows
    assert (flows[kept["id"]]["source_text"], flows[kept["id"]]["source_party_id"]) == (BANK, bank)
    assert (flows[kept["id"]]["note"], flows[kept["id"]]["is_trigger"]) == (None, True)
    [to_bank] = [f for f in got["flows"] if f["output_id"] == out["id"]]
    assert (to_bank["target_text"], to_bank["target_party_id"]) == (BANK, bank)


async def test_merge_self_and_foreign(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Review Focus 4: объединение записи с самой собой — 422, с записью другого контура
    (в любую сторону, и в предпросмотре) — 404; ничего не изменилось."""
    await setup(client)
    await output_ok(client, "2.1", ACT, external=[BANK])
    ref = await created(client, ARTIFACTS, {"name": REF})
    supplier = await created(client, PARTIES, {"name": SUPPLIER})
    mc_act = await created(client, ARTIFACTS, {"name": ACT}, MC)
    mc_bank = await created(client, PARTIES, {"name": BANK}, MC)
    before, before_mc = await model(client), await model(client, MC)
    act, bank = ids(before["artifacts"])[ACT], ids(before["parties"])[BANK]

    for url, own, other, foreign in (
        (ARTIFACTS, act, ref["id"], mc_act["id"]),
        (PARTIES, bank, supplier["id"], mc_bank["id"]),
    ):
        for dry_run in (True, False):
            r = await merge(client, url, own, own, dry_run=dry_run)
            assert r.status_code == 422 and r.json()["detail"] == SELF, url
            for source, into in ((own, foreign), (foreign, other), (own, 999999)):
                r = await merge(client, url, source, into, dry_run=dry_run)
                assert r.status_code == 404, (url, source, into)
    assert await model(client) == before
    assert await model(client, MC) == before_mc


async def test_merge_too_long_changes_nothing(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Название итоговой записи не помещается в ключ передачи с длинной внешней стороной —
    422, ничего не изменилось."""
    await setup(client)
    far = "Синт-" + "Ж" * 290
    await output_ok(client, "2.1", ACT, external=[far])
    wide = await created(client, ARTIFACTS, {"name": "Синт-" + "ΐ" * 320})
    before = await model(client)
    r = await merge(client, ARTIFACTS, ids(before["artifacts"])[ACT], wide["id"])
    assert r.status_code == 422 and r.json()["detail"] == "Название выхода слишком длинное"
    assert await model(client) == before


# --- пределы, роли, контуры, журнал ---------------------------------------------------------


async def test_limit(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    """В справочнике контура уже 5000 записей — новая не создаётся (422); другой контур
    не затронут."""
    await login(client, "admin")
    for table in ("process_artifact", "external_party"):
        await db.execute(
            text(
                f"INSERT INTO {table} (contour, name, name_key, sort) "  # noqa: S608 — константы
                "SELECT 'developer', 'Синт-' || i, 'синт-' || i, i FROM generate_series(1, 5000) i"
            )
        )
    await db.commit()
    for url in (ARTIFACTS, PARTIES):
        r = await client.post(url, json={"name": ACT}, headers=DEV)
        assert r.status_code == 422 and r.json()["detail"] == "В справочнике уже 5000 записей"
        assert (await created(client, url, {"name": ACT}, MC))["sort"] == 1


async def test_roles_and_contours(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Гость читает справочники, запись — 403; запись другого контура — 404 и не видна."""
    await setup(client)
    act = await created(client, ARTIFACTS, {"name": ACT})
    bank = await created(client, PARTIES, {"name": BANK})
    mc_act = await created(client, ARTIFACTS, {"name": ACT}, MC)
    mc_bank = await created(client, PARTIES, {"name": BANK}, MC)
    got, got_mc = await model(client), await model(client, MC)
    assert (got["artifacts"], got["parties"]) == ([act], [bank])
    assert (got_mc["artifacts"], got_mc["parties"]) == ([mc_act], [mc_bank])

    for url, own, foreign in ((ARTIFACTS, act, mc_act), (PARTIES, bank, mc_bank)):
        r = await client.patch(f"{url}/{foreign['id']}", json={"name": REF}, headers=DEV)
        assert r.status_code == 404
        assert (await client.delete(f"{url}/{foreign['id']}", headers=DEV)).status_code == 404
        assert (await merge(client, url, foreign["id"], own["id"])).status_code == 404
    assert await model(client, MC) == got_mc

    await relogin(client, "viewer")
    got = await model(client)
    assert (got["artifacts"], got["parties"]) == ([act], [bank])
    for url, entry in ((ARTIFACTS, act), (PARTIES, bank)):
        for method, path, body, params in (
            ("POST", url, {"name": REF}, {}),
            ("PATCH", f"{url}/{entry['id']}", {"name": REF}, {}),
            ("DELETE", f"{url}/{entry['id']}", None, {}),
            ("POST", f"{url}/{entry['id']}/merge", {"into_id": entry["id"]}, {}),
            ("POST", f"{url}/{entry['id']}/merge", {"into_id": entry["id"]}, {"dry_run": "true"}),
        ):
            r = await client.request(method, path, json=body, params=params, headers=DEV)
            assert r.status_code == 403, (method, path, params)
    await relogin(client, "calc_user")
    assert (await created(client, ARTIFACTS, {"name": REF}))["name"] == REF
    r = await client.post(ARTIFACTS, json={"name": REPORT}, headers=MC)
    assert r.status_code == 403


async def test_change_log_has_no_names(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Журнал записей: entity, id записи, поле created / renamed / updated / deleted / merged,
    в комментарии — только id и счётчики; ни названий, ни описаний — ни в журнале, ни в логах."""
    await setup(client)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    await output_ok(client, "2.1", ACT, targets=["3.1"], external=[BANK])
    ref = await created(
        client, ARTIFACTS, {"name": REF, "kind": "document", "description": "Синт-описание"}
    )
    supplier = await created(client, PARTIES, {"name": SUPPLIER, "description": "Синт-о"})
    got = await model(client)
    act, bank = ids(got["artifacts"])[ACT], ids(got["parties"])[BANK]
    await patched(client, ARTIFACTS, ref["id"], {"name": "Синт-Справка ф.1", "kind": "decision"})
    await patched(client, ARTIFACTS, act, {"name": ACT_LONG})
    await patched(client, PARTIES, bank, {"name": BANK_PAO, "description": "Синт-д"})
    await patched(client, PARTIES, supplier["id"], {"description": None})
    assert await merged(client, ARTIFACTS, ref["id"], act) == {
        "processes": 0,
        "outputs_merged": 0,
        "flows_merged": 0,
        **NO_GATES,
    }
    assert (await merged(client, PARTIES, supplier["id"], bank))["processes"] == 0
    spare = await created(client, ARTIFACTS, {"name": "Синт-Лишняя"})
    assert (await client.delete(f"{ARTIFACTS}/{spare['id']}", headers=DEV)).status_code == 204

    rows = (
        await db.execute(
            select(
                ChangeLog.entity,
                ChangeLog.entity_key,
                ChangeLog.field,
                ChangeLog.old_value,
                ChangeLog.new_value,
                ChangeLog.comment,
            )
            .where(ChangeLog.entity.in_(("process_artifact", "external_party")))
            .order_by(ChangeLog.id)
        )
    ).all()
    await db.commit()
    a, p = "process_artifact", "external_party"
    r_id, s_id, sp = str(ref["id"]), str(supplier["id"]), str(spare["id"])
    assert [tuple(row) for row in rows] == [
        (a, str(act), "created", None, None, None),
        (p, str(bank), "created", None, None, None),
        (a, r_id, "created", None, None, None),
        (p, s_id, "created", None, None, None),
        (a, r_id, "renamed", None, None, "процессов 0, выходов 0, связей 0"),
        (a, r_id, "updated", None, None, None),
        (a, str(act), "renamed", None, None, "процессов 1, выходов 1, связей 2"),
        (p, str(bank), "renamed", None, None, "процессов 1, связей 1"),
        (p, str(bank), "updated", None, None, None),
        (p, s_id, "updated", None, None, None),
        (a, r_id, "merged", None, None, f"в запись {act}: процессов 0, выходов 0, передач 0"),
        (p, s_id, "merged", None, None, f"в запись {bank}: процессов 0, выходов 0, передач 0"),
        (a, sp, "created", None, None, None),
        (a, sp, "deleted", None, None, None),
    ]
    dump = server_dump(caplog) + repr(rows)
    assert "process_artifact_merged" in dump and "external_party_renamed" in dump
    assert "синт" not in dump.casefold()
