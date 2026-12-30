"""Связи процессов — входы и выходы (спринт 35, ADR-25): API /process-model (создание, правка,
удаление, проверки концов, уникальность, перенос триггера), trigger_input и trigger_flow_id
у процесса, сводка влияния и номер с уцелевшими связями, лист Excel «Входы и выходы»
(выгрузка, загрузка, отпечаток удалений), изоляция контуров, роли, ограничения БД, миграция
0029. Названия связей и внешние стороны — только синтетика «Синт-…»."""

import io
import logging
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from openpyxl import Workbook, load_workbook
from openpyxl.utils import get_column_letter
from sqlalchemy import event, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.schemas import FlowOut, ProcessImportOut, ProcessImportResult, ProcessOut
from app.db.base import Base
from app.db.models import (
    ChangeLog,
    ProcessAssessment,
    ProcessEdit,
    ProcessFlow,
    ProcessImport,
)
from app.services import process_flows
from app.services.process_flows import SHEET, TITLES, name_key
from app.services.process_import import fingerprint, removal_fingerprint
from tests.api.test_process_edit import DEV, MC, find, get_process, patch, relogin
from tests.api.test_process_editor import (
    create,
    delete,
    impact,
    next_number,
    server_dump,
    wb_bytes,
)
from tests.api.test_processes import XLSX, login
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_dictionaries import artifact, flow_refs
from tests.fixtures.process_forms import HEADERS, ROWS, make_process_xlsx

API = "/api/v1"
FLOWS = f"{API}/process-model/flows"
OUT = "Синт-выход"
IN = "Синт-вход"
PARTY = "Синт-подрядчик"
REMOVED_409 = (
    "Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — "
    "повторите предпросмотр"
)


async def add(
    client: httpx.AsyncClient, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(FLOWS, json=body, headers=headers)


async def add_ok(
    client: httpx.AsyncClient, headers: dict[str, str] = DEV, **body: Any
) -> dict[str, Any]:
    r = await add(client, body, headers)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return FlowOut.model_validate(r.json()).model_dump()


async def edit(
    client: httpx.AsyncClient, flow_id: int, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{FLOWS}/{flow_id}", json=body, headers=headers)


async def remove(
    client: httpx.AsyncClient, flow_id: int, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.delete(f"{FLOWS}/{flow_id}", headers=headers)


async def flows(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/process-model", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return [FlowOut.model_validate(f).model_dump() for f in r.json()["flows"]]


async def setup(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> None:
    """Вход администратором и перечень из 10 процессов: 1, 1.1, 1.1.1, 2, 2.1, 2.1.1,
    2.1.1.1, 2.1.2, 3, 3.1."""
    await login(client, "admin")
    r = await send(client, make_process_xlsx(), headers=headers)
    assert r.status_code == 201, r.text


async def send(
    client: httpx.AsyncClient,
    data: bytes,
    *,
    dry_run: bool = False,
    confirm: str | None = None,
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    params = {"dry_run": "true"} if dry_run else {}
    if confirm is not None:
        params["confirm_removed"] = confirm
    return await client.post(
        f"{API}/imports/processes",
        params=params,
        files={"file": ("p.xlsx", data, XLSX)},
        headers=headers,
    )


def flows_report(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code in (200, 201), r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessImportResult.model_validate(r.json()).report.flows.model_dump()


async def export(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> Workbook:
    r = await client.get(f"{API}/processes/export/xlsx", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return load_workbook(io.BytesIO(r.content))


COL = {f: i for i, f in enumerate(TITLES)}


def frow(
    source: str | None = None,
    name: str | None = None,
    target: str | None = None,
    *,
    code: Any = None,
    source_text: str | None = None,
    target_text: str | None = None,
    trigger: Any = None,
    note: str | None = None,
) -> list[Any]:
    """Строка листа «Входы и выходы» в порядке столбцов выгрузки."""
    return [code, source, None, source_text, name, target, None, target_text, trigger, note]


def book(flow_rows: list[list[Any]] | None, process_rows: list[list[Any]] | None = None) -> bytes:
    """Книга загрузки: лист «Бизнес-процессы» (10 процессов) и, если заданы строки, лист
    «Входы и выходы»."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(HEADERS)
    for r in ROWS[:10] if process_rows is None else process_rows:
        ws.append(r)
    if flow_rows is not None:
        sheet = wb.create_sheet(SHEET)
        sheet.append(list(TITLES.values()))
        for r in flow_rows:
            sheet.append(r)
    return wb_bytes(wb)


def put_row(ws: Any, row: int, values: list[Any]) -> None:
    for column, value in enumerate(values, start=1):
        ws.cell(row=row, column=column).value = value


def empty_report(sheet: bool = True, applied: bool = True, **counts: Any) -> dict[str, Any]:
    base = {
        "sheet": sheet,
        "applied": applied,
        "added": 0,
        "updated": 0,
        "unchanged": 0,
        "removed": 0,
        "breaks": 0,
        "conditions_changed": 0,
        "outputs_added": 0,  # спринт 43 (ADR-33)
        "outputs_renamed": 0,
        "outputs_removed": 0,
        "outputs_unused": 0,
        "artifacts_added": 0,  # спринт 45 (ADR-35)
        "parties_added": 0,
        "removed_items": [],
        "removed_outputs": [],
        "errors": [],
        "warnings": [],
    }
    return {**base, **counts}


# --- создание, чтение, правка, удаление ------------------------------------------------------


async def test_crud_roles_journal_and_logs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    assert await flows(client) == []
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    one = await add_ok(client, source_number="2.1", target_number="3.1.", name=f"  {OUT}  ")
    assert isinstance(one["output_id"], int)  # выход 2.1 создан по названию (ADR-33)
    assert isinstance(one["artifact_id"], int)  # запись названия (ADR-35)
    assert one == {
        "id": one["id"],
        "output_id": one["output_id"],
        "artifact_id": one["artifact_id"],
        "source_number": "2.1",
        "source_text": None,
        "source_party_id": None,
        "target_number": "3.1",
        "target_text": None,
        "target_party_id": None,
        "name": OUT,
        "note": None,
        "is_trigger": False,
        "sort": 1,
        "source_missing": False,
        "target_missing": False,
        "condition_value_ids": [],
    }
    # внешний источник, внешние получатели; пустая строка — как null; без получателя — 422
    two = await add_ok(
        client, source_text=PARTY, source_number="", target_number="2.1.1", name=IN, note="Синт"
    )
    assert (two["source_number"], two["source_text"], two["note"]) == (None, PARTY, "Синт")
    r = await add(client, {"source_number": "1.1", "name": OUT})
    assert r.status_code == 422
    assert r.json()["detail"] == "Укажите получателя: процесс или внешнюю сторону"
    three = await add_ok(client, source_number="1.1", target_text=PARTY, name=OUT)
    assert (three["target_number"], three["target_text"], three["sort"]) == (None, PARTY, 3)
    four = await add_ok(client, source_number="2.1.2", target_text=PARTY, name=OUT)
    assert [f["id"] for f in await flows(client)] == [one["id"], two["id"], three["id"], four["id"]]

    r = await edit(client, two["id"], {"name": f"{IN} 2", "note": None})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    body = FlowOut.model_validate(r.json())
    assert (body.name, body.note, body.source_text, body.sort) == (f"{IN} 2", None, PARTY, 2)
    # источник: внешняя сторона → процесс (в одном запросе), и обратно
    r = await edit(client, two["id"], {"source_text": None, "source_number": "1.1.1"})
    assert r.status_code == 200 and r.json()["source_number"] == "1.1.1"
    r = await edit(client, two["id"], {"source_number": None, "source_text": PARTY})
    assert r.status_code == 200 and r.json()["source_text"] == PARTY
    logs_before = await db.scalar(select(func.count()).select_from(ChangeLog))
    r = await edit(client, two["id"], {"name": f"{IN} 2"})  # без изменений — без записи
    assert r.status_code == 200
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs_before

    # гость и пользователь: чтение — оба, правка — только пользователь (ADR-22)
    await relogin(client, "viewer")
    assert len(await flows(client)) == 4
    assert (await add(client, {"source_number": "1.1", "name": "Синт-гость"})).status_code == 403
    assert (await edit(client, one["id"], {"note": "Синт"})).status_code == 403
    assert (await remove(client, one["id"])).status_code == 403
    await relogin(client, "calc_user")
    assert (await edit(client, one["id"], {"note": "Синт-заметка"})).status_code == 200
    r = await remove(client, four["id"])
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    assert (await remove(client, four["id"])).status_code == 404
    assert [f["id"] for f in await flows(client)] == [one["id"], two["id"], three["id"]]
    five = await add_ok(client, source_number="3.1", target_text=PARTY, name=OUT)
    assert five["sort"] == 4  # после наибольшего sort контура

    # журнал: сущность, действие, id и номера — без названий, примечаний и внешних сторон;
    # записи справочников (ADR-35) — только id: названия OUT, IN, «IN 2» и сторона PARTY
    rows = list((await db.execute(select(ChangeLog).order_by(ChangeLog.id))).scalars())
    entries = [c for c in rows if c.entity != "process"]
    assert [(c.entity, c.field, c.comment) for c in entries] == [
        ("process_artifact", "created", None),
        ("process_artifact", "created", None),
        ("external_party", "created", None),
        ("process_artifact", "created", None),
    ]
    assert all(c.entity_key.isdigit() for c in entries)
    rows = [c for c in rows if c.entity == "process"]
    assert {(c.entity, c.field) for c in rows} == {("process", "flow"), ("process", "output")}
    assert all(c.old_value is None and c.new_value is None for c in rows)
    r = await client.get(f"{API}/process-model", headers=DEV)
    outputs = [(o["id"], o["process_number"]) for o in r.json()["outputs"]]
    # выходы создаются по названию передачи от процесса (ADR-33); 1.1.1 — правка источника
    assert sorted(outputs) == [
        (1, "2.1"), (2, "1.1"), (3, "2.1.2"), (4, "1.1.1"), (5, "3.1")
    ]  # fmt: skip
    assert [(c.entity_key, c.comment) for c in rows if c.field == "output"] == [
        (number, f"выход {i} создан") for i, number in sorted(outputs)
    ]
    assert [(c.entity_key, c.comment) for c in rows if c.field == "flow"] == [
        ("2.1", f"добавлена связь №{one['id']}: 2.1 → 3.1"),
        ("2.1.1", f"добавлена связь №{two['id']}: внешняя сторона → 2.1.1"),
        ("1.1", f"добавлена связь №{three['id']}: 1.1 → внешняя сторона"),
        ("2.1.2", f"добавлена связь №{four['id']}: 2.1.2 → внешняя сторона"),
        ("2.1.1", f"изменена связь №{two['id']}: внешняя сторона → 2.1.1"),
        ("1.1.1", f"изменена связь №{two['id']}: 1.1.1 → 2.1.1"),
        ("2.1.1", f"изменена связь №{two['id']}: внешняя сторона → 2.1.1"),
        ("2.1", f"изменена связь №{one['id']}: 2.1 → 3.1"),
        ("2.1.2", f"удалена связь №{four['id']}: 2.1.2 → внешняя сторона"),
        ("3.1", f"добавлена связь №{five['id']}: 3.1 → внешняя сторона"),
    ]
    dump = server_dump(caplog)
    assert "process_flow_created" in dump and "process_flow_deleted" in dump
    assert "Синт" not in dump


async def test_validation_errors(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await setup(client)
    base = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    cases: list[tuple[dict[str, Any], int, str]] = [
        (
            {"source_number": "2.1", "source_text": PARTY, "name": OUT},
            422,
            "Укажите процесс или внешнюю сторону, не оба сразу",
        ),
        (
            {"source_number": "2.1", "target_number": "3.1", "target_text": PARTY, "name": OUT},
            422,
            "Укажите процесс или внешнюю сторону, не оба сразу",
        ),
        (
            {"source_text": PARTY, "target_text": PARTY, "name": OUT},
            422,
            "Источник или получатель должен быть процессом",
        ),
        ({"name": OUT}, 422, "Источник или получатель должен быть процессом"),
        (
            {"source_number": "2.1", "target_number": "2.1.", "name": OUT},
            422,
            "Источник и получатель совпадают",
        ),
        (
            {"source_number": "9.9", "target_number": "3.1", "name": OUT},
            422,
            "Процесс 9.9 не найден в перечне",
        ),
        (
            {"source_number": "2.1", "target_number": "3.7", "name": OUT},
            422,
            "Процесс 3.7 не найден в перечне",
        ),
        (
            {"source_number": "2", "target_number": "3.1", "name": OUT},
            422,
            "Тип процессов не может быть источником или получателем",
        ),
        (
            {"source_number": "2.1", "target_number": "3", "name": OUT},
            422,
            "Тип процессов не может быть источником или получателем",
        ),
        (
            {"source_number": "2.1", "target_number": "2.1.1.1", "name": OUT},
            422,
            "Связь процесса с его подпроцессом не создаётся",
        ),
        (
            {"source_number": "2.1.1", "target_number": "2.1", "name": OUT},
            422,
            "Связь процесса с его подпроцессом не создаётся",
        ),
        (
            {"source_number": "2.1", "name": OUT, "is_trigger": True},
            422,
            "Триггером может быть только вход процесса",
        ),
        (
            {"source_number": "2.1", "target_text": PARTY, "name": OUT, "is_trigger": True},
            422,
            "Триггером может быть только вход процесса",
        ),
        (
            {"source_number": "2.x", "name": OUT},
            422,
            "Некорректный № БП: цифры через точку, например 1.2.3",
        ),
        # дубль: те же концы и название без учёта регистра и пробелов
        (
            {"source_number": "2.1", "target_number": "3.1", "name": "синт-ВЫХОД"},
            409,
            "Такая связь уже есть",
        ),
    ]
    for body, status, detail in cases:
        r = await add(client, body)
        assert r.status_code == status, (body, r.text)
        assert r.json()["detail"] == detail, body
        assert r.headers["cache-control"] == "no-store"
        assert "Синт" not in r.text and "синт" not in r.text
    # схема запроса: название до 500 (можно пустое), внешняя сторона до 300, примечание до 2000,
    # лишних полей нет
    for body in (
        {"source_number": "2.1", "name": "я" * 501},
        {"source_number": "2.1", "name": OUT, "target_text": "я" * 301},
        {"source_number": "2.1", "name": OUT, "note": "я" * 2001},
        {"source_number": "2.1", "name": OUT, "sort": 5},
        {"source_number": "2" * 51, "name": OUT},
    ):
        r = await add(client, body)
        assert r.status_code == 422, (body, r.text)
        assert "яяя" not in r.text and "Синт" not in r.text
    limits = {"source_number": "2.1", "name": "я" * 500, "target_text": "я" * 300}
    assert (await add(client, {**limits, "note": "я" * 2000})).status_code == 201
    # название и внешняя сторона не помещаются в уникальный индекс — 422, не ошибка сервера
    wide = "".join(chr(0x20000 + i) for i in range(500))
    r = await add(client, {"source_number": "2.1", "name": wide, "target_text": wide[:300]})
    assert r.status_code == 422 and r.json()["detail"] == "Название связи слишком длинное"
    assert len(await flows(client)) == 2

    # правка: те же проверки; неизвестный id — 404
    for body, status, detail in (
        ({"target_number": "2.1"}, 422, "Источник и получатель совпадают"),
        ({"target_number": "2.1.2"}, 422, "Связь процесса с его подпроцессом не создаётся"),
        ({"source_number": "3"}, 422, "Тип процессов не может быть источником или получателем"),
        ({"source_number": "7.7"}, 422, "Процесс 7.7 не найден в перечне"),
        ({"source_text": PARTY}, 422, "Укажите процесс или внешнюю сторону, не оба сразу"),
        (
            {"source_number": None, "target_number": None},
            422,
            "Источник или получатель должен быть процессом",
        ),
        (
            {"target_number": None, "is_trigger": True},
            422,
            "Триггером может быть только вход процесса",
        ),
    ):
        r = await edit(client, base["id"], body)
        assert r.status_code == status, (body, r.text)
        assert r.json()["detail"] == detail, body
    for body in ({"name": None}, {"is_trigger": None}, {"name": "я" * 501}, {"id": 5}):
        assert (await edit(client, base["id"], body)).status_code == 422, body
    for flow_id in (999999, 0, 2**63):
        r = await edit(client, flow_id, {"note": "Синт"})
        assert r.status_code == (404 if flow_id == 999999 else 422), flow_id
    r = await edit(client, 999999, {"note": "Синт"})
    assert r.json()["detail"] == "Связь не найдена"
    r = await remove(client, 999999)
    assert r.status_code == 404 and r.json()["detail"] == "Связь не найдена"
    assert (await flows(client))[0] == base  # ничего не изменилось


async def test_uniqueness_with_empty_sides(client: httpx.AsyncClient, users: dict[str, str]):
    """Пустые стороны равны: два входа «X» без источника у одного процесса — дубль. Без
    получателя связи нет (ADR-33): выход без передач — в справочнике выходов процесса."""
    await setup(client)
    to_31 = {"source_number": "2.1", "target_number": "3.1"}
    first = await add_ok(client, **to_31, name=OUT)
    r = await add(client, {**to_31, "name": f"  {OUT.upper()} "})
    assert r.status_code == 409 and r.json()["detail"] == "Такая связь уже есть"
    r = await add(client, {**to_31, "name": "Синт  выход   итоговый"})
    assert r.status_code == 201
    r = await add(client, {**to_31, "name": "синт выход итоговый"})
    assert r.status_code == 409  # пробелы внутри названия схлопываются
    # другое название, другой источник, внешний получатель, вход без источника — не дубли
    await add_ok(client, **to_31, name=f"{OUT} 2")
    await add_ok(client, source_number="2.1.2", target_number="3.1", name=OUT)
    second = await add_ok(client, source_number="2.1", target_text=PARTY, name=OUT)
    await add_ok(client, target_number="2.1", name=OUT)
    r = await add(client, {"source_number": "2.1", "target_text": PARTY, "name": OUT})
    assert r.status_code == 409
    r = await add(client, {"target_number": "2.1", "name": OUT})
    assert r.status_code == 409
    # правка в дубль — 409; без получателя — 422
    r = await edit(client, second["id"], {"target_text": None, "target_number": "3.1"})
    assert r.status_code == 409 and r.json()["detail"] == "Такая связь уже есть"
    r = await edit(client, second["id"], {"target_text": None})
    assert r.status_code == 422
    # правка регистра своего названия — не дубль; название передачи от процесса — копия
    # названия выхода (ADR-33), меняется переименованием выхода
    r = await edit(client, first["id"], {"name": OUT.upper()})
    assert r.status_code == 200 and r.json()["name"] == OUT
    r = await edit(client, first["id"], {"name": f"{OUT} 2"})
    assert r.status_code == 409


async def test_limit_of_flows_per_process(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    other = await add_ok(client, source_number="2.1", target_number="1.1", name=OUT)
    for i in range(199):
        name = f"{OUT} {i}"
        db.add(
            ProcessFlow(
                contour="developer",
                source_number="3.1",
                target_text=PARTY,
                name=name,
                name_key=name,
                **await flow_refs(db, "developer", name, target_text=PARTY),
            )
        )
    db.add(  # другой контур
        ProcessFlow(
            contour="mc",
            source_number="3.1",
            target_text=PARTY,
            name=OUT,
            name_key=OUT,
            **await flow_refs(db, "mc", OUT, target_text=PARTY),
        )
    )
    await db.commit()
    last = await add_ok(client, source_number="2.1.2", target_number="3.1", name=OUT)  # 200-я
    for body in (
        {"source_number": "3.1", "target_text": PARTY, "name": IN},
        {"source_number": "2.1", "target_number": "3.1", "name": IN},
    ):
        r = await add(client, body)
        assert r.status_code == 422 and r.json()["detail"] == "У процесса 3.1 уже 200 связей"
    r = await edit(client, other["id"], {"target_number": "3.1"})
    assert r.status_code == 422 and r.json()["detail"] == "У процесса 3.1 уже 200 связей"
    # связь самого процесса правится: конец не меняется — не пересчитывается
    assert (await edit(client, last["id"], {"note": "Синт", "name": IN})).status_code == 200
    assert (await edit(client, last["id"], {"source_number": "1.1"})).status_code == 200
    assert (await remove(client, last["id"])).status_code == 204
    body = {"source_number": "3.1", "target_text": PARTY, "name": IN}
    assert (await add(client, body)).status_code == 201


# --- триггер ---------------------------------------------------------------------------------


async def triggers(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, int]:
    """Получатель -> id входа-триггера."""
    return {f["target_number"]: f["id"] for f in await flows(client, headers) if f["is_trigger"]}


async def test_trigger_transfer(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    a = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT, is_trigger=True)
    assert a["is_trigger"] is True
    b = await add_ok(client, source_text=PARTY, target_number="3.1", name=IN)
    c = await add_ok(client, source_number="2.1", target_number="1.1", name=OUT, is_trigger=True)
    assert await triggers(client) == {"3.1": a["id"], "1.1": c["id"]}
    # новая связь с отметкой — перенос, не 409
    d = await add_ok(client, source_number="2.1.2", target_number="3.1", name=IN, is_trigger=True)
    assert await triggers(client) == {"3.1": d["id"], "1.1": c["id"]}
    # правка: отметить другой вход — перенос
    r = await edit(client, b["id"], {"is_trigger": True})
    assert r.status_code == 200 and r.json()["is_trigger"] is True
    assert await triggers(client) == {"3.1": b["id"], "1.1": c["id"]}
    # получатель сменён без is_trigger: отметка едет на новый процесс и вытесняет его триггер
    r = await edit(client, b["id"], {"target_number": "1.1"})
    assert r.status_code == 200 and r.json()["is_trigger"] is True
    assert await triggers(client) == {"1.1": b["id"]}
    # получатель убран (внешняя сторона или пусто) без is_trigger — отметка снимается молча
    r = await edit(client, b["id"], {"target_number": None, "source_text": None})
    assert r.status_code == 422  # ни одного конца-процесса
    r = await edit(
        client,
        b["id"],
        {
            "target_number": None,
            "target_text": PARTY,
            "source_text": None,
            "source_number": "2.1.1",
        },
    )
    assert r.status_code == 200, r.text
    assert (r.json()["is_trigger"], r.json()["target_number"]) == (False, None)
    assert await triggers(client) == {}
    # отметка и новый получатель одним запросом; снять отметку
    r = await edit(client, a["id"], {"target_number": "1.1.1", "is_trigger": True})
    assert r.status_code == 200 and await triggers(client) == {"1.1.1": a["id"]}
    r = await edit(client, a["id"], {"target_text": PARTY, "target_number": None})
    assert r.status_code == 200 and r.json()["is_trigger"] is False
    r = await edit(client, c["id"], {"is_trigger": True})
    assert await triggers(client) == {"1.1": c["id"]}
    r = await edit(client, c["id"], {"is_trigger": False})
    assert r.status_code == 200 and await triggers(client) == {}
    marks = await db.execute(
        select(ChangeLog.comment).where(ChangeLog.comment.like("%запускает получателя"))
    )
    assert len(list(marks.scalars())) == 7  # в журнале — отметка без названия


async def test_process_patch_trigger_flow_id(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    r = await send(client, make_process_xlsx(), headers=MC)
    assert r.status_code == 201, r.text
    a = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    b = await add_ok(client, source_text=PARTY, target_number="3.1", name=IN)
    out = await add_ok(client, source_number="3.1", target_number="1.1", name=OUT)  # выход 3.1
    foreign = await add_ok(client, MC, source_number="2.1", target_number="3.1", name=OUT)

    r = await patch(client, "3.1", {"trigger_flow_id": a["id"]})
    assert r.status_code == 200, r.text
    body = ProcessOut.model_validate(r.json())
    assert body.trigger_input is not None and body.trigger_input.model_dump() == {
        "flow_id": a["id"],
        "name": OUT,
        "source_number": "2.1",
        "source_name": "Девелопмент",
        "source_map_code": "Д",
        "source_text": None,
    }
    # текст триггера — независимое поле; ключа нет — отметка не меняется
    r = await patch(client, "3.1", {"trigger": "Синт-уточнение", "note": "Синт"})
    assert r.json()["trigger"] == "Синт-уточнение"
    assert r.json()["trigger_input"]["flow_id"] == a["id"]
    # другой вход — перенос (внешний источник: названия процесса нет)
    r = await patch(client, "3.1", {"trigger_flow_id": b["id"], "trigger": None})
    assert r.status_code == 200, r.text
    assert r.json()["trigger"] is None and r.json()["trigger_input"] == {
        "flow_id": b["id"],
        "name": IN,
        "source_number": None,
        "source_name": None,
        "source_map_code": None,
        "source_text": PARTY,
    }
    assert await triggers(client) == {"3.1": b["id"]}
    # не вход этого процесса: выход, вход другого процесса, связь другого контура, нет такой
    for flow_id in (out["id"], foreign["id"], 999999):
        r = await patch(client, "3.1", {"trigger_flow_id": flow_id, "note": "Синт-не записано"})
        assert r.status_code == 422, (flow_id, r.text)
        assert r.json()["detail"] == "Вход не найден у процесса"
    assert (await patch(client, "1.1", {"trigger_flow_id": a["id"]})).status_code == 422
    for bad in ("1", 0, 1.5, True):
        assert (await patch(client, "3.1", {"trigger_flow_id": bad})).status_code == 422, bad
    assert (await get_process(client, "3.1"))["note"] == "Синт"
    assert await triggers(client) == {"3.1": b["id"]}
    assert await triggers(client, MC) == {}
    # тот же вход ещё раз — без записи в журнал; null — триггера-входа нет
    logs_before = await db.scalar(select(func.count()).select_from(ChangeLog))
    assert (await patch(client, "3.1", {"trigger_flow_id": b["id"]})).status_code == 200
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs_before
    r = await patch(client, "3.1", {"trigger_flow_id": None})
    assert r.status_code == 200 and r.json()["trigger_input"] is None
    assert await triggers(client) == {}
    assert (await patch(client, "3.1", {"trigger_flow_id": None})).status_code == 200
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs_before + 1

    # не поле истории правок: версий нет, в журнале — номер связи
    fields = await db.execute(select(ProcessEdit.field).where(ProcessEdit.process_number == "3.1"))
    assert sorted(fields.scalars()) == ["note", "trigger", "trigger"]
    marks = await db.execute(
        select(ChangeLog.entity, ChangeLog.entity_key, ChangeLog.comment)
        .where(ChangeLog.field == "trigger_input")
        .order_by(ChangeLog.id)
    )
    assert [tuple(m) for m in marks.all()] == [
        ("process", "3.1", f"связь №{a['id']}"),
        ("process", "3.1", f"связь №{b['id']}"),
        ("process", "3.1", "снят"),
    ]
    await relogin(client, "viewer")
    assert (await patch(client, "3.1", {"trigger_flow_id": a["id"]})).status_code == 403


async def test_trigger_input_in_list_tree_card(
    client: httpx.AsyncClient, users: dict[str, str], engine: AsyncEngine
) -> None:
    await setup(client)

    statements: list[str] = []

    def count(*args: Any) -> None:
        statements.append(args[2])

    async def queries(path: str) -> int:
        statements.clear()
        assert (await client.get(f"{API}{path}", headers=DEV)).status_code == 200
        return len(statements)

    event.listen(engine.sync_engine, "before_cursor_execute", count)
    try:
        before = {path: await queries(path) for path in ("/processes", "/processes/tree")}
        a = await add_ok(
            client, source_number="2.1", target_number="3.1", name=OUT, is_trigger=True
        )
        b = await add_ok(client, source_text=PARTY, target_number="1.1", name=IN, is_trigger=True)
        c = await add_ok(client, target_number="2.1.2", name=IN, is_trigger=True)
        await add_ok(client, source_number="1.1", target_number="2.1.1", name=OUT)  # не триггер
        # одним запросом на перечень: число запросов не растёт с числом триггеров
        after = {path: await queries(path) for path in before}
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", count)
    assert after == before

    expected = {
        "3.1": {
            "flow_id": a["id"],
            "name": OUT,
            "source_number": "2.1",
            "source_name": "Девелопмент",
            "source_map_code": "Д",
            "source_text": None,
        },
        "1.1": {
            "flow_id": b["id"],
            "name": IN,
            "source_number": None,
            "source_name": None,
            "source_map_code": None,
            "source_text": PARTY,
        },
        "2.1.2": {
            "flow_id": c["id"],
            "name": IN,
            "source_number": None,
            "source_name": None,
            "source_map_code": None,
            "source_text": None,
        },
    }
    await relogin(client, "viewer")  # чтение — любой роли
    listed = (await client.get(f"{API}/processes", headers=DEV)).json()
    assert {p["number"]: p["trigger_input"] for p in listed if p["trigger_input"]} == expected
    assert len(listed) == 10
    # фильтр перечня: источник вне выборки — название источника всё равно есть
    found = (await client.get(f"{API}/processes", params={"q": "Персонал"}, headers=DEV)).json()
    assert [p["trigger_input"] for p in found] == [expected["3.1"]]
    tree = (await client.get(f"{API}/processes/tree", headers=DEV)).json()
    for number in ("1", "1.1", "2.1", "2.1.1", "2.1.2", "3.1"):
        assert find(tree, number)["trigger_input"] == expected.get(number), number
    for number in ("3.1", "1.1", "2.1.2", "2.1.1"):
        assert (await get_process(client, number))["trigger_input"] == expected.get(number)
    # источник удалён из перечня: связь остаётся триггером, названия источника нет
    await relogin(client, "admin")
    assert (await delete(client, "2.1.2", fingerprint(["2.1.2"]))).status_code == 204
    r = await edit(client, a["id"], {"source_number": "2.1.1.1"})
    assert r.status_code == 200
    # источник без кода по карте: название есть, кода нет
    r = await edit(client, b["id"], {"source_text": None, "source_number": "3.1"})
    assert r.status_code == 200, r.text
    assert (await patch(client, "3.1", {"map_code": None})).status_code == 200
    card = (await get_process(client, "1.1"))["trigger_input"]
    assert (card["source_name"], card["source_map_code"]) == ("Персонал", None)
    assert (await delete(client, "2.1.1.1", fingerprint(["2.1.1.1"]))).status_code == 204
    card = (await get_process(client, "3.1"))["trigger_input"]
    assert card == {
        **expected["3.1"],
        "source_number": "2.1.1.1",
        "source_name": None,
        "source_map_code": None,
    }


# --- контуры, блокировка ---------------------------------------------------------------------


async def test_contour_isolation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    dev = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT, is_trigger=True)
    mc = await add_ok(client, MC, source_number="2.1", target_number="3.1", name=OUT)
    assert mc["sort"] == 1  # порядок — в своём контуре
    assert [f["id"] for f in await flows(client)] == [dev["id"]]
    assert [f["id"] for f in await flows(client, MC)] == [mc["id"]]
    # чужой id — 404, связь не тронута
    assert (await edit(client, mc["id"], {"note": "Синт"})).status_code == 404
    assert (await remove(client, mc["id"])).status_code == 404
    assert (await edit(client, dev["id"], {"note": "Синт"}, MC)).status_code == 404
    assert await flows(client, MC) == [mc]
    # триггер и число связей — по своему контуру
    assert (await get_process(client, "3.1", MC))["trigger_input"] is None
    assert (await get_process(client, "3.1"))["trigger_input"]["flow_id"] == dev["id"]
    assert (await impact(client, "3.1", MC))["flows"] == 1
    r = await edit(client, mc["id"], {"is_trigger": True}, MC)
    assert r.status_code == 200 and await triggers(client) == {"3.1": dev["id"]}
    # процесса нет в контуре — конец не принимается, хотя в другом контуре он есть
    assert (
        await create(client, {"parent_number": "3", "name": "Только УК"}, MC)
    ).status_code == 201
    body = {"source_number": "3.2", "target_text": PARTY, "name": OUT}
    r = await add(client, body)
    assert r.status_code == 422 and r.json()["detail"] == "Процесс 3.2 не найден в перечне"
    assert (await add(client, body, MC)).status_code == 201

    # пользователь одного контура: чужой контур закрыт
    await relogin(client, "calc_user")
    assert (await client.get(f"{API}/process-model", headers=MC)).status_code == 403
    assert (await add(client, {"source_number": "2.1", "name": IN}, MC)).status_code == 403
    assert (await remove(client, mc["id"], MC)).status_code == 403
    assert (await remove(client, mc["id"])).status_code == 404
    assert await db.scalar(select(func.count()).select_from(ProcessFlow)) == 3
    await client.post(f"{API}/auth/logout")
    assert (await client.get(f"{API}/process-model", headers=DEV)).status_code == 401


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

    monkeypatch.setattr(process_flows, "contour_lock", spy)
    monkeypatch.setattr(process_import, "contour_lock", spy)
    a = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    assert (await edit(client, a["id"], {"note": "Синт"})).status_code == 200
    assert (await patch(client, "3.1", {"trigger_flow_id": a["id"]})).status_code == 200
    assert (await send(client, book([]), dry_run=True)).status_code == 200
    assert (await remove(client, a["id"])).status_code == 204
    await flows(client)  # чтение блокировку не берёт
    assert taken == ["developer"] * 5


# --- удаление процесса: разрыв, сводка влияния, номер ---------------------------------------


async def test_branch_delete_keeps_flows_as_breaks(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    a = await add_ok(client, source_number="2.1.1", target_number="3.1", name=OUT, is_trigger=True)
    b = await add_ok(client, source_number="1.1", target_number="2.1.1.1", name=IN)
    c = await add_ok(client, source_number="2.1.2", target_text=PARTY, name=OUT)
    d = await add_ok(client, source_number="1.1", target_number="3.1", name=IN)  # вне ветки
    await relogin(client, "viewer")
    assert (await impact(client, "2.1"))["flows"] == 3
    assert (await impact(client, "2.1.1"))["flows"] == 2
    assert (await impact(client, "2.1.1.1"))["flows"] == 1
    assert (await impact(client, "3.1"))["flows"] == 2
    assert (await impact(client, "1.1.1"))["flows"] == 0

    await relogin(client, "admin")
    branch = ["2.1", "2.1.1", "2.1.1.1", "2.1.2"]
    assert (await delete(client, "2.1", fingerprint(branch))).status_code == 204
    after = {f["id"]: f for f in await flows(client)}
    assert len(after) == 4  # связи остаются
    assert {i: (f["source_missing"], f["target_missing"]) for i, f in after.items()} == {
        a["id"]: (True, False),
        b["id"]: (False, True),
        c["id"]: (True, False),
        d["id"]: (False, False),
    }
    assert after[a["id"]]["is_trigger"] is True
    trigger = (await get_process(client, "3.1"))["trigger_input"]
    assert (trigger["source_number"], trigger["source_name"]) == ("2.1.1", None)

    # связь с разрывом правится (название, примечание, отметка) — концы не перепроверяются
    r = await edit(client, b["id"], {"name": f"{IN} новое", "note": "Синт"})
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["target_missing"]) == (f"{IN} новое", True)
    r = await edit(client, b["id"], {"is_trigger": True, "source_number": "1.1"})
    assert r.status_code == 200 and r.json()["is_trigger"] is True
    # сменить конец на отсутствующий нельзя; на существующий — можно, разрыв закрыт
    r = await edit(client, b["id"], {"source_number": "2.1.2"})
    assert r.status_code == 422 and r.json()["detail"] == "Процесс 2.1.2 не найден в перечне"
    r = await edit(client, b["id"], {"target_number": "1.1.1", "source_number": "3.1"})
    assert r.status_code == 200 and r.json()["target_missing"] is False
    assert (await remove(client, c["id"])).status_code == 204

    # номер с уцелевшими связями новому процессу не предлагается
    assert (await next_number(client, "2")).json()["number"] == "2.1"  # у 2.1 связей не было
    r = await create(client, {"number": "2.1", "name": "Повторно"})
    assert r.status_code == 201
    # 2.1.1 — источник, у 2.1.2 уцелел выход (связь c удалена, ADR-33)
    assert (await next_number(client, "2.1")).json()["number"] == "2.1.3"
    r = await create(client, {"parent_number": "2.1", "name": "Новый"})
    assert r.status_code == 201 and r.json()["number"] == "2.1.3"
    # введённый номер, у которого из истории только связи и выходы, принимается: разрыв закрыт
    r = await create(client, {"number": "2.1.1", "name": "Синт-процесс снова", "map_code": "Д.7"})
    assert r.status_code == 201, r.text
    again = {f["id"]: f for f in await flows(client)}[a["id"]]
    assert (again["source_number"], again["source_missing"]) == ("2.1.1", False)
    trigger = (await get_process(client, "3.1"))["trigger_input"]
    assert (trigger["source_name"], trigger["source_map_code"]) == ("Синт-процесс снова", "Д.7")


async def test_next_number_skips_flow_ends(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    assert (await next_number(client, "3")).json()["number"] == "3.2"
    for values in (
        {"source_number": "3.2", "target_number": "1.1"},  # источник
        {"source_number": "1.1", "target_number": "3.3"},  # получатель
        {"source_number": "3.4.1", "target_text": PARTY},  # не дети 3
    ):
        refs = await flow_refs(db, "developer", OUT, target_text=values.get("target_text"))
        db.add(ProcessFlow(contour="developer", name=OUT, name_key=OUT, **values, **refs))
    db.add(  # другой контур
        ProcessFlow(
            contour="mc",
            source_number="3.4",
            target_text=PARTY,
            name=OUT,
            name_key=OUT,
            **await flow_refs(db, "mc", OUT, target_text=PARTY),
        )
    )
    await db.commit()
    assert (await next_number(client, "3")).json()["number"] == "3.4"
    # введённый номер: только связи — принимается, разрыв закрыт; есть и собственная история
    # (оценка зрелости) — 409, как раньше
    db.add(ProcessAssessment(contour="developer", process_number="3.3", level=1))
    await db.commit()
    r = await create(client, {"number": "3.2", "name": "Повторно"})
    assert r.status_code == 201, r.text
    by_source = {f["source_number"]: f for f in await flows(client)}
    assert by_source["3.2"]["source_missing"] is False
    r = await create(client, {"number": "3.3", "name": "Повторно"})
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == (
        "У номера 3.3 есть история удалённого процесса — выберите другой номер"
    )
    assert by_source["1.1"]["target_missing"] is True
    assert (await next_number(client, "3")).json()["number"] == "3.4"  # 3.3 — по-прежнему занят
    # загрузка файла номер с историей принимает — разрыв закрывается
    rows = [*ROWS[:10], *([f"3.{k}.", "Из файла", ROWS[9][2], *[None] * 9] for k in (2, 3))]
    r = await send(client, make_process_xlsx(rows))
    assert r.status_code == 201, r.text
    by_source = {f["source_number"]: f for f in await flows(client)}
    assert by_source["1.1"]["target_missing"] is False


# --- Excel: выгрузка и загрузка --------------------------------------------------------------


async def sample(client: httpx.AsyncClient) -> dict[str, dict[str, Any]]:
    """Пять связей: с триггером, с внешним источником и примечанием, с внешними получателями
    и с разрывом (получатель удалён из перечня)."""
    out = {
        "a": await add_ok(
            client, source_number="2.1", target_number="3.1", name=OUT, is_trigger=True
        ),
        "b": await add_ok(
            client, source_text=PARTY, target_number="2.1.1", name=IN, note="Синт\nпримечание"
        ),
        "c": await add_ok(client, source_number="1.1", target_text=PARTY, name=f"{OUT} вовне"),
        "d": await add_ok(client, source_number="2.1.2", target_text=PARTY, name="=СИНТ(1)"),
        "e": await add_ok(client, source_number="1.1.1", target_number="2.1.1.1", name=OUT),
    }
    assert (await delete(client, "2.1.1.1", fingerprint(["2.1.1.1"]))).status_code == 204
    return out


async def test_export_and_round_trip_without_changes(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    made = await sample(client)
    before = await flows(client)
    assert [f["target_missing"] for f in before] == [False, False, False, False, True]

    await relogin(client, "viewer")  # выгрузка — всем ролям
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    wb = await export(client)
    record = next(x for x in caplog.records if x.getMessage() == "process_export")
    assert (record.__dict__["rows"], record.__dict__["flows"]) == (9, 5)
    assert "Синт" not in server_dump(caplog)
    assert wb.sheetnames == [
        "Бизнес-процессы",
        SHEET,
        "Контрольные точки",
        "Условия",
        "Роли",
        "Как заполнять",
    ]
    ws = wb[SHEET]
    rows = [list(r) for r in ws.iter_rows(values_only=True) if any(r)]
    assert rows[0] == [
        "Код связи",
        "Источник (№ БП)",
        "Источник — название",
        "Источник — внешний",
        "Вход / выход",
        "Получатель (№ БП)",
        "Получатель — название",
        "Получатель — внешний",
        "Запускает получателя",
        "Примечание",
        "Условия",  # спринт 39
    ]
    assert rows[1:] == [
        [made["a"]["id"], "2.1", "Девелопмент", None, OUT, "3.1", "Персонал", None, "да", None,
         None],
        [made["b"]["id"], None, None, PARTY, IN, "2.1.1", "Строительство объекта", None, None,
         "Синт\nпримечание", None],
        [made["c"]["id"], "1.1", "Стратегическое управление", None, f"{OUT} вовне",
         None, None, PARTY, None, None, None],
        [made["d"]["id"], "2.1.2", "Альтернатива", None, "=СИНТ(1)", None, None, PARTY, None,
         None, None],
        # разрыв: номер есть, названия процесса нет
        [made["e"]["id"], "1.1.1", "Разработка стратегии", None, OUT, "2.1.1.1", None, None,
         None, None, None],
    ]  # fmt: skip
    cell = ws.cell(row=5, column=COL["name"] + 1)  # защита от формул
    assert cell.data_type == "s" and cell.quotePrefix
    # номера процессов — в текстовом формате: столбец целиком (новые строки) и ячейки данных;
    # пустых ячеек под данными нет — строка, дописанная после последней, читается
    for fld in ("source_number", "target_number"):
        formats = [ws.cell(row=r, column=COL[fld] + 1).number_format for r in (1, 2, 6)]
        assert formats == ["General", "@", "@"], fld
        assert ws.column_dimensions[get_column_letter(COL[fld] + 1)].number_format == "@", fld
    assert ws.cell(row=2, column=COL["name"] + 1).number_format == "General"
    assert ws.column_dimensions[get_column_letter(COL["name"] + 1)].number_format == "General"
    assert ws.max_row == 6
    main = wb["Бизнес-процессы"]  # «№ БП» — так же
    assert main.column_dimensions["A"].number_format == main["A2"].number_format == "@"
    assert main.column_dimensions["B"].number_format == main["B2"].number_format == "General"

    await relogin(client, "admin")
    data = wb_bytes(wb)
    logs_before = await db.scalar(select(func.count()).select_from(ChangeLog))
    caplog.clear()
    r = await send(client, data, dry_run=True)
    assert r.status_code == 200, r.text
    out = ProcessImportResult.model_validate(r.json())
    assert out.removed_fingerprint is None and out.report.unchanged == 9
    expected = empty_report(
        unchanged=5,
        breaks=1,
        warnings=[{"row": 6, "code": "flow_break", "number": "2.1.1.1"}],
    )
    assert out.report.flows.model_dump() == expected
    r = await send(client, data)
    assert r.status_code == 201, r.text
    assert flows_report(r) == expected
    assert await flows(client) == before  # связи, порядок и отметки — те же
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs_before
    dump = server_dump(caplog)
    assert "process_import" in dump and "Синт" not in dump and "СИНТ" not in dump
    record = next(x for x in caplog.records if x.getMessage() == "process_import")
    assert (record.__dict__["flows_sheet"], record.__dict__["flows_applied"]) == (True, True)
    # отчёт сохранён в истории загрузок
    listed = (await client.get(f"{API}/imports/processes", headers=DEV)).json()
    assert ProcessImportOut.model_validate(listed[0]).report.flows.model_dump() == expected

    # листа нет — связи не тронуты
    r = await send(client, wb_bytes(_without_flows(wb)))
    assert flows_report(r) == empty_report(sheet=False, applied=False)
    assert await flows(client) == before
    # в контуре без связей — лист с одной шапкой; загрузка такого файла ничего не меняет
    wb_mc = await export(client, MC)
    assert wb_mc.sheetnames == [
        "Бизнес-процессы",
        SHEET,
        "Контрольные точки",
        "Условия",
        "Роли",
        "Как заполнять",
    ]
    assert [list(r) for r in wb_mc[SHEET].iter_rows(values_only=True) if any(r)] == [rows[0]]
    letter = get_column_letter(COL["target_number"] + 1)
    assert wb_mc[SHEET].column_dimensions[letter].number_format == "@"


def _without_flows(wb: Workbook) -> Workbook:
    del wb[SHEET]
    return wb


async def test_old_report_without_flows_loads(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Отчёт загрузки до спринта 35 (без ключа flows) читается: листа не было."""
    await setup(client)
    old = {"new": [], "removed": [], "changed": [], "unchanged": 3, "errors": []}
    db.add(ProcessImport(contour="developer", file_name="old.xlsx", rows_count=3, report=old))
    await db.commit()
    r = await client.get(f"{API}/imports/processes", headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    newest = ProcessImportOut.model_validate(r.json()[0])
    assert newest.file_name == "old.xlsx" and newest.report.unchanged == 3
    assert newest.report.flows.model_dump() == empty_report(sheet=False, applied=False)
    assert r.json()[0]["report"]["flows"]["sheet"] is False


async def test_import_rename_match_and_insert(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    a = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT, is_trigger=True)
    b = await add_ok(client, source_text=PARTY, target_number="2.1.1", name=IN, note="Синт")
    c = await add_ok(client, source_number="1.1", target_text=PARTY, name=OUT)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    await add_ok(client, MC, source_number="2.1", target_text=PARTY, name=OUT)  # другой контур
    data = book(
        [
            # «Код связи»: переименование и смена получателя — обновление, не удаление + новая
            frow("2.1", f"{OUT} новое", "1.1", code=a["id"], trigger="Да"),
            # без кода: по концам и названию (регистр и пробелы не важны) — та же связь;
            # название — написание записи справочника (ADR-35)
            frow(None, f" {IN.upper()} ", "2.1.1", source_text=PARTY, note="Синт"),
            # код числом-текстом; без изменений
            frow("1.1", OUT, None, target_text=PARTY, code=str(c["id"])),
            # новая связь
            frow("3.1", OUT, "2.1.2", note="Синт-новая"),
        ]
    )
    # прежний выход a (2.1, OUT) вне листа — удаляется с подтверждением (ADR-33)
    expected = empty_report(
        added=1,
        updated=1,
        unchanged=2,
        outputs_added=2,
        outputs_removed=1,
        removed_outputs=[{"id": a["output_id"], "process_number": "2.1"}],
        artifacts_added=1,  # «… новое»
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    fp = r.json()["removed_fingerprint"]
    assert fp == removal_fingerprint([], [], [], [a["output_id"]])
    assert len(await flows(client)) == 3 and (await flows(client))[0]["name"] == OUT
    r = await send(client, data, confirm=fp)
    assert flows_report(r) == expected
    after = await flows(client)
    assert [f["id"] for f in after[:3]] == [a["id"], b["id"], c["id"]]  # id сохранены
    assert [f["sort"] for f in after] == [1, 2, 3, 4]
    assert (after[0]["name"], after[0]["target_number"], after[0]["is_trigger"]) == (
        f"{OUT} новое",
        "1.1",
        True,
    )
    assert (after[1]["name"], after[1]["note"]) == (IN, "Синт")
    assert (after[3]["source_number"], after[3]["target_number"], after[3]["note"]) == (
        "3.1",
        "2.1.2",
        "Синт-новая",
    )
    assert await triggers(client) == {"1.1": a["id"]}
    assert len(await flows(client, MC)) == 1  # другой контур не тронут

    # связи меняются названиями и отметкой в одном файле (коды остаются у строк)
    x = await add_ok(client, source_number="2.1", target_number="1.1", name="Синт-план")
    swap = [
        frow("2.1", "Синт-план", "1.1", code=a["id"]),
        frow("2.1", f"{OUT} новое", "1.1", code=x["id"], trigger="да"),
    ]
    r = await send(client, book(swap), dry_run=True)
    fp = r.json()["removed_fingerprint"]
    assert flows_report(r) == empty_report(
        updated=2,
        removed=3,
        removed_items=[
            {"id": b["id"], "source_number": None, "target_number": "2.1.1"},
            {"id": c["id"], "source_number": "1.1", "target_number": None},
            {"id": after[3]["id"], "source_number": "3.1", "target_number": "2.1.2"},
        ],
        outputs_removed=2,
        removed_outputs=[
            {"id": c["output_id"], "process_number": "1.1"},
            {"id": after[3]["output_id"], "process_number": "3.1"},
        ],
    )
    outputs = {f["name"]: f["output_id"] for f in (after[0], x)}  # выходы 2.1 сохраняют id
    r = await send(client, book(swap), confirm=fp)
    assert r.status_code == 201, r.text
    after = await flows(client)
    assert [(f["id"], f["name"], f["is_trigger"], f["output_id"]) for f in after] == [
        (a["id"], "Синт-план", False, outputs["Синт-план"]),
        (x["id"], f"{OUT} новое", True, outputs[f"{OUT} новое"]),
    ]
    # порядок строк файла — порядок связей
    r = await send(client, book(list(reversed(swap))))
    assert flows_report(r) == empty_report(unchanged=2)
    assert [f["id"] for f in await flows(client)] == [x["id"], a["id"]]


async def test_import_breaks_and_unknown_codes(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    mine = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    foreign = await add_ok(client, MC, source_number="2.1", target_number="3.1", name=OUT)
    # процессы применяются первыми: 3.2 создаётся этим же файлом, 3.1 — удаляется
    processes = [*ROWS[:9], ["3.2.", "Из файла", ROWS[9][2], *[None] * 9]]
    data = book(
        [
            frow("3.2", OUT, "9.9.1", code=mine["id"]),  # получателя нет в перечне
            frow("2.1", OUT, "3.1", code=foreign["id"]),  # код связи другого контура
            frow("2.1", IN, "3.2", code=999999),  # нет такого кода
            frow("2.1", f"{IN} 2", "3.2", code="связь-5"),  # не число
            frow("7.1", f"{IN} 3", "8.1", code=mine["id"]),  # код повторяется; оба конца — разрыв
        ],
        processes,
    )
    expected = empty_report(
        artifacts_added=3,  # IN, «IN 2», «IN 3» (ADR-35)
        added=4,
        updated=1,
        breaks=3,
        outputs_added=4,  # 3.2, 7.1 и два новых названия 2.1; выход 2.1 «OUT» — тот же
        warnings=[
            {"row": 2, "code": "flow_break", "number": "9.9.1"},
            {"row": 3, "code": "unknown_id", "number": None},
            {"row": 3, "code": "flow_break", "number": "3.1"},
            {"row": 4, "code": "unknown_id", "number": None},
            {"row": 5, "code": "unknown_id", "number": None},
            {"row": 6, "code": "unknown_id", "number": None},
            {"row": 6, "code": "flow_break", "number": "7.1"},
            {"row": 6, "code": "flow_break", "number": "8.1"},
        ],
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    fp = r.json()["removed_fingerprint"]
    assert fp == removal_fingerprint(["3.1"]) == fingerprint(["3.1"])  # связи не удаляются
    r = await send(client, data, confirm=fp)
    assert r.status_code == 201 and flows_report(r) == expected
    after = await flows(client)
    assert [(f["source_number"], f["target_number"]) for f in after] == [
        ("3.2", "9.9.1"),
        ("2.1", "3.1"),
        ("2.1", "3.2"),
        ("2.1", "3.2"),
        ("7.1", "8.1"),
    ]
    assert [(f["source_missing"], f["target_missing"]) for f in after] == [
        (False, True),
        (False, True),
        (False, False),
        (False, False),
        (True, True),
    ]
    assert after[0]["id"] == mine["id"]
    # источник сменён по «Коду связи» — передача получает выход нового источника (ADR-33)
    got = (await client.get(f"{API}/process-model", headers=DEV)).json()
    by_key = {(o["process_number"], o["name"]): o["id"] for o in got["outputs"]}
    assert after[0]["output_id"] == by_key[("3.2", OUT)] != mine["output_id"]
    assert after[1]["output_id"] == mine["output_id"]  # выход 2.1 «OUT» — у строки 3
    assert await flows(client, MC) == [foreign]  # связь другого контура не тронута
    assert "Синт" not in r.text


async def test_import_numbers_must_be_text(client: httpx.AsyncClient, users: dict[str, str]):
    """Номер процесса числом с дробной частью не принимается: Excel хранит 2.10 как 2.1."""
    await setup(client)
    processes = [*ROWS[:10], ["2.10.", "Десятый", ROWS[4][2], *[None] * 9]]
    kept = await add_ok(client, source_number="1.1", target_number="3.1", name=IN)
    data = book(
        [
            frow("1.1", IN, "3.1", code=kept["id"]),
            frow(2.10, OUT, "3.1"),  # число: в файле — 2.1
            frow("1.1", OUT, 2.1),
        ],
        processes,
    )
    r = await send(client, data)
    assert flows_report(r) == empty_report(
        applied=False,
        errors=[{"row": 3, "code": "number_not_text"}, {"row": 4, "code": "number_not_text"}],
    )
    assert await flows(client) == [kept]
    # тот же номер текстом — связь процесса 2.10, а не 2.1
    data = book([frow("1.1", IN, "3.1", code=kept["id"]), frow("2.10", OUT, "3.1")], processes)
    r = await send(client, data)
    assert flows_report(r) == empty_report(added=1, unchanged=1, outputs_added=1, artifacts_added=1)
    added = (await flows(client))[1]
    assert (added["source_number"], added["source_missing"]) == ("2.10", False)
    # выгрузка такого файла загружается обратно без изменений
    wb = await export(client)
    assert wb[SHEET].cell(row=3, column=COL["source_number"] + 1).value == "2.10"
    r = await send(client, wb_bytes(wb), dry_run=True)
    assert flows_report(r) == empty_report(unchanged=2)


async def test_import_named_sheet_with_bad_header(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Лист «Входы и выходы» без распознанной шапки — ошибка, а не «листа нет»."""
    await setup(client)
    made = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    wb = await export(client)
    wb[SHEET].cell(row=1, column=COL["name"] + 1).value = "Название"
    r = await send(client, wb_bytes(wb), dry_run=True)
    expected = empty_report(applied=False, errors=[{"row": 1, "code": "bad_header"}])
    assert flows_report(r) == expected
    assert r.json()["removed_fingerprint"] is None
    r = await send(client, wb_bytes(wb))
    assert r.status_code == 201 and flows_report(r) == expected
    assert await flows(client) == [made]  # связи не тронуты, процессы загружены


async def test_import_duplicate_code_goes_to_matching_row(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    x = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT, note="Синт")
    # строку скопировали и переименовали копию выше оригинала: код остаётся у оригинала
    data = book(
        [
            frow("2.1", "Синт-план", "3.1", code=x["id"]),
            frow("2.1", OUT.upper(), "3.1", code=x["id"], note="Синт"),
        ]
    )
    r = await send(client, data)
    assert flows_report(r) == empty_report(
        added=1,
        unchanged=1,  # написание строки 3 — как у записи справочника (ADR-35)
        outputs_added=1,
        artifacts_added=1,
        warnings=[{"row": 2, "code": "unknown_id", "number": None}],
    )
    after = await flows(client)
    assert [(f["id"] == x["id"], f["name"], f["note"]) for f in after] == [
        (False, "Синт-план", None),
        (True, OUT, "Синт"),
    ]
    assert after[1]["output_id"] == x["output_id"]  # выход тот же
    # ни одна строка не совпала со связью — код достаётся первой
    data = book(
        [
            frow("2.1", "Синт-план", "3.1", code=after[0]["id"]),
            frow("2.1", "Синт-А", "3.1", code=x["id"]),
            frow("2.1", "Синт-Б", "3.1", code=x["id"]),
        ]
    )
    # выход «OUT» вне листа удаляется — с подтверждением (ADR-33)
    fp = removal_fingerprint([], [], [], [x["output_id"]])
    r = await send(client, data, confirm=fp)
    assert flows_report(r) == empty_report(
        added=1,
        updated=1,
        unchanged=1,
        outputs_added=2,
        outputs_removed=1,
        removed_outputs=[{"id": x["output_id"], "process_number": "2.1"}],
        artifacts_added=2,
        warnings=[{"row": 4, "code": "unknown_id", "number": None}],
    )
    assert [(f["id"] == x["id"], f["name"]) for f in await flows(client)] == [
        (False, "Синт-план"),
        (True, "Синт-А"),
        (False, "Синт-Б"),
    ]


async def test_contour_cap(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    fill = text(  # одна запись названия, внешние стороны — разные (ADR-35)
        "WITH a AS (INSERT INTO process_artifact (contour, name, name_key) "
        "VALUES (:contour, 'Синт-поток', 'синт-поток') RETURNING id), "
        "p AS (INSERT INTO external_party (contour, name, name_key) "
        "SELECT :contour, 'Синт-сторона ' || g, 'синт-сторона ' || g "
        "FROM generate_series(1, :n) g RETURNING id, name) "
        "INSERT INTO process_flow (contour, source_number, target_text, target_party_id, name, "
        "name_key, artifact_id) "
        "SELECT :contour, '2.1', p.name, p.id, 'Синт-поток', 'синт-поток', a.id FROM p, a"
    )
    await db.execute(fill, {"contour": "developer", "n": 4999})
    await db.execute(fill, {"contour": "mc", "n": 5000})  # другой контур не считается
    await db.commit()
    last = await add_ok(client, source_number="1.1", target_number="3.1", name=OUT)  # 5000-я
    r = await add(client, {"source_number": "1.1", "target_number": "3.1", "name": IN})
    assert r.status_code == 422 and r.json()["detail"] == "В контуре уже 5000 связей"
    assert (await edit(client, last["id"], {"note": "Синт"})).status_code == 200
    assert (await remove(client, last["id"])).status_code == 204
    r = await add(client, {"source_number": "1.1", "target_number": "3.1", "name": IN})
    assert r.status_code == 201


async def test_import_row_error_applies_nothing(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    made = await sample(client)
    before = await flows(client)
    wb = await export(client)
    ws = wb[SHEET]
    ws.delete_rows(3)  # связь b пропала бы
    ws.cell(row=2, column=COL["name"] + 1).value = "Синт-переименование"
    # новые строки — сразу под данными
    put_row(ws, 6, frow("2.1", "Синт-петля", "2.1"))  # ошибка: источник и получатель совпадают
    put_row(ws, 7, frow("2.1", "Синт-новая", "3.1", trigger="да"))  # второй «да» для 3.1
    wb["Бизнес-процессы"].cell(row=2, column=2).value = "Процесс переименован"
    data = wb_bytes(wb)

    expected = empty_report(
        applied=False,
        errors=[{"row": 6, "code": "self_loop"}, {"row": 7, "code": "two_triggers"}],
        warnings=[{"row": 5, "code": "flow_break", "number": "2.1.1.1"}],
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    assert r.json()["removed_fingerprint"] is None  # связи не удаляются — подтверждать нечего
    # остальная загрузка идёт: процессы применены, связи — нет, ни одна не удалена
    r = await send(client, data)
    assert r.status_code == 201, r.text
    assert flows_report(r) == expected
    assert [c["number"] for c in r.json()["report"]["changed"]] == ["1"]
    assert (await get_process(client, "1"))["name"] == "Процесс переименован"
    assert await flows(client) == before
    assert await db.scalar(select(func.count()).select_from(ProcessFlow)) == 5
    assert "Синт" not in r.text
    assert made["b"]["id"] in {f["id"] for f in await flows(client)}


async def test_import_two_triggers_for_one_target(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    data = book(
        [
            frow("2.1", OUT, "3.1", trigger="да"),
            frow("1.1", OUT, "3.1", trigger=" ДА "),
            frow("1.1", IN, "2.1.2", trigger="да"),  # другой получатель — можно
        ]
    )
    r = await send(client, data)
    assert flows_report(r) == empty_report(
        applied=False, errors=[{"row": 3, "code": "two_triggers"}]
    )
    assert await flows(client) == []
    # отметка переезжает между связями одного получателя в одном файле
    a = await add_ok(client, source_number="1.1.1", target_number="3.1", name=OUT, is_trigger=True)
    b = await add_ok(client, source_number="1.1", target_number="3.1", name=OUT)
    c = await add_ok(client, source_number="1.1", target_number="2.1.2", name=IN, is_trigger=True)
    data = book(
        [
            # отметка едет с новым получателем и вытесняет его прежний триггер
            frow("1.1.1", OUT, "2.1.2", code=a["id"], trigger="да"),
            frow("1.1", OUT, "3.1", code=b["id"], trigger="да"),
            frow("1.1", IN, "2.1.2", code=c["id"], trigger="нет"),
        ]
    )
    r = await send(client, data)
    assert flows_report(r) == empty_report(updated=3)
    assert await triggers(client) == {"2.1.2": a["id"], "3.1": b["id"]}


async def test_import_removing_only_flows_needs_confirmation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    made = await sample(client)
    wb = await export(client)
    wb[SHEET].delete_rows(3)  # связь b
    data = wb_bytes(wb)
    imports_before = await db.scalar(select(func.count()).select_from(ProcessImport))

    r = await send(client, data, dry_run=True)
    assert r.status_code == 200, r.text
    fp = r.json()["removed_fingerprint"]
    assert fp == removal_fingerprint([], [made["b"]["id"]]) and fp != fingerprint([])
    assert r.json()["report"]["removed"] == []  # процессы не удаляются
    report = flows_report(r)
    assert (report["removed"], report["unchanged"], report["breaks"]) == (1, 4, 1)
    assert report["removed_items"] == [
        {"id": made["b"]["id"], "source_number": None, "target_number": "2.1.1"}
    ]
    for confirm in (None, "0" * 16, fingerprint(["2.1.1"]), removal_fingerprint([], [999])):
        r = await send(client, data, confirm=confirm)
        assert r.status_code == 409, (confirm, r.text)
        assert r.json()["detail"] == REMOVED_409
        assert r.headers["cache-control"] == "no-store"
    assert len(await flows(client)) == 5
    assert await db.scalar(select(func.count()).select_from(ProcessImport)) == imports_before

    # состав удаляемых связей изменился после предпросмотра — прежний отпечаток не подходит
    assert (await remove(client, made["b"]["id"])).status_code == 204
    again = await add_ok(client, source_text=PARTY, target_number="2.1.1", name=IN)
    assert (await send(client, data, confirm=fp)).status_code == 409
    r = await send(client, data, dry_run=True)
    fresh = r.json()["removed_fingerprint"]
    assert fresh == removal_fingerprint([], [again["id"]]) != fp
    r = await send(client, data, confirm=fresh)
    assert r.status_code == 201, r.text
    assert r.json()["removed_fingerprint"] == fresh
    assert [f["id"] for f in await flows(client)] == [made[k]["id"] for k in ("a", "c", "d", "e")]

    # процессы и связи удаляются вместе: отпечаток — по номерам и id
    processes = [list(r) for r in ROWS[:9] if r[0] != "2.1.1.1"]  # без 3.1
    data = book([], processes)  # лист с одной шапкой — все связи и выходы удаляются
    r = await send(client, data, dry_run=True)
    ids = [made[k]["id"] for k in ("a", "c", "d", "e")]
    outs = [made[k]["output_id"] for k in ("a", "c", "d", "e")]
    full = removal_fingerprint(["3.1"], ids, [], outs)
    assert r.json()["removed_fingerprint"] == full
    assert (flows_report(r))["removed"] == 4 and (flows_report(r))["outputs_removed"] == 4
    for confirm in (fingerprint(["3.1"]), removal_fingerprint(["3.1"], ids)):
        assert (await send(client, data, confirm=confirm)).status_code == 409
    r = await send(client, data, confirm=full)
    assert r.status_code == 201, r.text
    assert await flows(client) == []
    # удалять нечего — подтверждение не нужно
    r = await send(client, data, confirm=fp)
    assert r.status_code == 201 and r.json()["removed_fingerprint"] is None


# --- ограничения БД и миграция ---------------------------------------------------------------

INSERT = text(
    "INSERT INTO process_flow (contour, source_number, source_text, target_number, target_text, "
    "name, name_key, is_trigger, artifact_id, source_party_id, target_party_id) "
    "VALUES (:contour, :sn, :st, :tn, :tt, :name, :key, :trigger, :artifact_id, "
    ":source_party_id, :target_party_id)"
)


async def with_refs(db: AsyncSession, row: dict[str, Any]) -> dict[str, Any]:
    """Строка INSERT со ссылками на записи справочников (ADR-35)."""
    return {**row, **await flow_refs(db, row["contour"], row["key"], row["st"], row["tt"])}


def values(**over: Any) -> dict[str, Any]:
    base = {
        "contour": "developer",
        "sn": "2.1",
        "st": None,
        "tn": None,
        "tt": PARTY,
        "name": OUT,
        "key": name_key(OUT),
        "trigger": False,
    }
    return {**base, **over}


@pytest.mark.parametrize(
    ("row", "constraint"),
    [
        (values(st=PARTY), "ck_process_flow_source_side"),
        (values(tn="3.1", tt=PARTY), "ck_process_flow_target_side"),
        # оба номера пусты: нарушены сразу «хотя бы один конец — процесс» и «не петля»
        (values(sn=None), "ck_process_flow_(process_end|loop)"),
        (values(sn=None, st=PARTY, tt=PARTY), "ck_process_flow_(process_end|loop)"),
        (values(tn="2.1", tt=None), "ck_process_flow_loop"),
        (values(tt=None), "ck_process_flow_recipient"),  # у передачи есть получатель (ADR-33)
        (values(trigger=True), "ck_process_flow_trigger_target"),
        (values(tt=PARTY, trigger=True), "ck_process_flow_trigger_target"),
        (values(name="я" * 501), "ck_process_flow_name_length"),
        # без названия и внешних сторон: записи справочников другого контура не нужны
        (
            values(contour="nope", tn="3.1", tt=None, name="", key=""),
            "fk_process_flow_contour_contours",
        ),
    ],
)
async def test_db_checks(db: AsyncSession, row: dict[str, Any], constraint: str) -> None:
    row = await with_refs(db, row)
    with pytest.raises(IntegrityError, match=constraint):
        await db.execute(INSERT, row)
    await db.rollback()


async def test_db_unique_and_trigger_index(db: AsyncSession) -> None:
    for row in (
        values(),
        values(name="я" * 500, key="я" * 500),
        values(sn="1.1", tn="2.1.1", tt=None, name="", key=""),
        values(contour="mc"),
        values(tn="3.1", tt=None, trigger=True),
        values(sn="1.1", tn="3.1", tt=None),
        values(contour="mc", sn="1.1", tn="3.1", tt=None, trigger=True),
    ):
        await db.execute(INSERT, await with_refs(db, row))
    await db.commit()
    # пустые стороны равны (NULLS NOT DISTINCT); название — по name_key
    for row in (
        values(name=OUT.upper()),
        values(tn="3.1", tt=None),
        values(sn="1.1", tn="3.1", tt=None),
    ):
        row = await with_refs(db, row)
        with pytest.raises(IntegrityError, match="uq_process_flow_ends_name"):
            await db.execute(INSERT, row)
        await db.rollback()
    # один триггер на получателя в контуре
    row = await with_refs(db, values(sn="2.1.2", tn="3.1", tt=None, trigger=True))
    with pytest.raises(IntegrityError, match="uq_process_flow_trigger"):
        await db.execute(INSERT, row)
    await db.rollback()
    with pytest.raises(IntegrityError, match="uq_process_flow_trigger"):
        await db.execute(
            text(
                "UPDATE process_flow SET is_trigger = true "
                "WHERE contour = 'developer' AND target_number = '3.1'"
            )
        )
    await db.rollback()
    defaults = await db.execute(
        text(
            "SELECT is_trigger, sort, created_at = updated_at FROM process_flow "
            "WHERE contour = 'mc' AND target_number IS NULL"
        )
    )
    assert tuple(defaults.one()) == (False, 0, True)
    await db.commit()


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [d for d in compare_metadata(ctx, Base.metadata) if "process_flow" in repr(d)]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


async def test_create_flow_without_name(client: httpx.AsyncClient, users: dict[str, str]):
    await setup(client)
    r = await add(client, {"source_number": "2.1", "target_number": "2.2"})
    assert r.status_code == 422  # 2.2 нет в перечне
    r = await add(client, {"source_number": "2.1", "target_number": "3.1"})
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "" and r.headers["cache-control"] == "no-store"
    r = await add(client, {"source_number": "2.1", "target_number": "3.1", "name": "   "})
    assert r.status_code == 409 and r.json()["detail"] == "Такая связь уже есть"
    r = await add(client, {"source_number": "2.1", "target_number": "3.1"})
    assert r.status_code == 409 and r.json()["detail"] == "Такая связь уже есть"


async def test_named_flow_takes_unnamed_flow_of_pair(
    client: httpx.AsyncClient, users: dict[str, str]
):
    """ADR-33: у пары «процесс → процесс» — передачи с выходами или одна безымянная."""
    await setup(client)
    plain = await add_ok(client, source_number="2.1", target_number="3.1")
    named = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    assert named["id"] == plain["id"]
    assert [f["name"] for f in await flows(client)] == [OUT]


async def test_patch_clears_name(client: httpx.AsyncClient, users: dict[str, str]):
    await setup(client)
    made = await add_ok(client, source_number="2.1", target_number="3.1", name=OUT)
    r = await edit(client, made["id"], {"name": ""})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == ""
    assert [f["name"] for f in await flows(client)] == [""]


async def test_import_row_without_name_and_roundtrip(
    client: httpx.AsyncClient, users: dict[str, str]
):
    await setup(client)
    r = await send(client, book([frow("2.1", None, "3.1"), frow("1.1", OUT, "3.1")]))
    assert flows_report(r) == empty_report(added=2, outputs_added=1, artifacts_added=1)
    assert sorted(f["name"] for f in await flows(client)) == ["", OUT]
    wb = await export(client)
    r = await send(client, wb_bytes(wb))
    assert flows_report(r) == empty_report(unchanged=2)


async def test_import_two_unnamed_rows_same_pair_is_row_error(
    client: httpx.AsyncClient, users: dict[str, str]
):
    await setup(client)
    r = await send(client, book([frow("2.1", None, "3.1"), frow("2.1", "  ", "3.1")]))
    assert flows_report(r) == empty_report(applied=False, errors=[{"row": 3, "code": "duplicate"}])
    assert await flows(client) == []


async def test_migration_0029_up_down_up(db: AsyncSession) -> None:
    journal = text(
        "INSERT INTO change_log (contour, entity, entity_key, field) "
        "VALUES ('developer', 'process', '2.1', :f)"
    )

    async def table() -> str | None:
        found = await db.scalar(text("SELECT to_regclass('process_flow')::text"))
        await db.commit()
        return found

    try:
        await db.execute(INSERT, await with_refs(db, values(tn="3.1", tt=None, trigger=True)))
        for fld in ("flow", "trigger_input", "link", "created"):
            await db.execute(journal, {"f": fld})
        await db.commit()
        assert await table() == "process_flow"

        alembic("downgrade", "0028")
        assert await table() is None
        fields = await db.execute(text("SELECT field FROM change_log ORDER BY field"))
        assert list(fields.scalars()) == ["created", "link"]  # записи о связях удалены
        await db.commit()
    finally:
        alembic("upgrade", "head")
    assert await table() == "process_flow"
    assert await db.scalar(text("SELECT count(*) FROM process_flow")) == 0
    await db.execute(INSERT, await with_refs(db, values(tn="3.1", tt=None, trigger=True)))
    await db.commit()


async def test_migration_0032_up_down_up(db: AsyncSession) -> None:
    """Downgrade: безымянные связи получают «—», при занятом «—» у тех же концов — «— id»."""
    insert = text(
        "INSERT INTO process_flow (contour, source_number, target_number, name, name_key) "
        "VALUES ('developer', :s, :t, :n, :k) RETURNING id"
    )
    try:
        await db.execute(text("DELETE FROM process_flow"))
        plain = (await db.execute(insert, {"s": "1.1", "t": "2.1", "n": "", "k": ""})).scalar_one()
        named = text(  # передача с названием — со ссылкой на запись (ADR-35)
            "INSERT INTO process_flow (contour, source_number, target_number, name, name_key, "
            "artifact_id) VALUES ('developer', :s, :t, :n, :k, :a) RETURNING id"
        )
        dash = await artifact(db, "developer", "—")
        taken = (
            await db.execute(named, {"s": "3.1", "t": "2.1", "n": "—", "k": "—", "a": dash})
        ).scalar_one()
        clash = (await db.execute(insert, {"s": "3.1", "t": "2.1", "n": "", "k": ""})).scalar_one()
        await db.commit()
        alembic("downgrade", "0031")
        rows = await db.execute(text("SELECT id, name, name_key FROM process_flow"))
        got = {r.id: (r.name, r.name_key) for r in rows}
        await db.commit()
        assert got == {
            plain: ("—", "—"),
            taken: ("—", "—"),
            clash: (f"— {clash}", f"— {clash}"),
        }
        with pytest.raises(IntegrityError, match="ck_process_flow_name_length"):
            await db.execute(insert, {"s": "1.1", "t": "2.2", "n": "", "k": ""})
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    await db.execute(insert, {"s": "1.1", "t": "2.2", "n": "", "k": ""})
    await db.execute(text("DELETE FROM process_flow"))
    await db.commit()
