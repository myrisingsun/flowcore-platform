"""Роли процесса «исполняет», «участвует», «информируется» (спринт 57, ADR-46): набор в карточке
(история, версии), пропавшие и слитые должности, лист «Роли» карты в Excel, заполнение из
функциональной матрицы, окно должности, контуры, роли доступа, no-store и утечки, миграция 0039.
ФИО и названия — только синтетика «Синт-…»."""

import asyncio
import json
import logging
from datetime import datetime
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from openpyxl import Workbook
from sqlalchemy import event, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.schemas import ProcessImportResult, ProcessModelOut, RolesFillOut
from app.db.base import Base
from app.db.models import (
    BusinessUnit,
    ChangeLog,
    FmImport,
    FmRow,
    FmRowProcess,
    OrgImport,
    OrgRow,
    Position,
    ProcessRole,
    Subdivision,
)
from app.services import process_role_sets as sets
from tests.api.test_process_edit import (
    DEV,
    DIR,
    DIR_TEXT,
    ENG,
    ENG_TEXT,
    MC,
    ORG,
    VAC,
    VAC_TEXT,
    add_org,
    find,
    get_process,
    history,
    patch,
    relogin,
)
from tests.api.test_process_editor import delete, impact, server_dump, wb_bytes
from tests.api.test_process_flows import export, send, setup
from tests.api.test_process_stages import ok, refused
from tests.api.test_processes import API, login
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_forms import make_process_xlsx

MODEL = f"{API}/process-model"
FILL = f"{MODEL}/roles/fill-from-matrix"
DIR_LABEL = "Директор по развитию — Блок А — Дирекция"
ENG_LABEL = "Инженер — Руководство департамента — Стройка"
VAC_LABEL = "Аналитик — Руководство департамента — Стройка"
HEAD = list(sets.TITLES.values())
Pair = tuple[str, str]


# --- помощники ------------------------------------------------------------------------------


async def org(
    db: AsyncSession, *people: tuple[str, str | None, str, str | None], contour: str = "developer"
) -> None:
    """Загрузка оргструктуры: (департамент, блок, должность, ФИО); ключ — как у загрузки файла."""
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=len(people))
    db.add(imp)
    await db.flush()
    for n, (dep, block, name, fio) in enumerate(people, start=1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=dep,
                block=block,
                level=1,
                position_raw=name,
                position_norm=name,
                key=f"{dep}|{block or ''}|{name}",
                fio=fio,
            )
        )
    await db.commit()


async def ready(client: httpx.AsyncClient, db: AsyncSession) -> None:
    """Перечень из 10 процессов и оргструктура Застройщика, вход администратором."""
    await add_org(db, "developer", ORG)
    await setup(client)


def body_of(*pairs: Pair) -> dict[str, Any]:
    return {"roles": [{"role": role, "position_key": key} for role, key in pairs]}


def pairs_of(roles: list[dict[str, Any]]) -> list[Pair]:
    return [(r["role"], r["position_key"]) for r in roles]


async def set_roles(client: httpx.AsyncClient, number: str, *pairs: Pair) -> list[Pair]:
    return pairs_of(ok(await patch(client, number, body_of(*pairs)))["roles"])


async def roles_of(
    client: httpx.AsyncClient, number: str, headers: dict[str, str] = DEV
) -> list[Pair]:
    return pairs_of((await get_process(client, number, headers))["roles"])


async def model(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, Any]:
    r = await client.get(MODEL, headers=headers)
    return ProcessModelOut.model_validate(ok(r)).model_dump()


async def comments(db: AsyncSession) -> list[tuple[str, str | None]]:
    """change_log ролей: (номер процесса, комментарий)."""
    rows = await db.execute(
        select(ChangeLog)
        .where(ChangeLog.entity == "process", ChangeLog.field == "roles")
        .order_by(ChangeLog.id)
        .execution_options(populate_existing=True)
    )
    found = [(r.entity_key, r.comment, r.old_value, r.new_value) for r in rows.scalars()]
    await db.commit()
    assert all(old is None and new is None for _, _, old, new in found)
    return [(key, comment) for key, comment, _, _ in found]


# --- карточка -------------------------------------------------------------------------------


@pytest.mark.parametrize("who", ["admin", "calc_user"])
async def test_set_roles_and_history(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, who: str
) -> None:
    """Набор заменяет прежний; порядок — старшинство роли, затем подпись; одна должность может
    иметь несколько ролей; повтор без изменений версии не создаёт."""
    await ready(client, db)
    await relogin(client, who)
    pairs = [("informed", ENG), ("executor", ENG), ("participant", DIR), ("executor", VAC)]
    expected = [("executor", VAC), ("executor", ENG), ("participant", DIR), ("informed", ENG)]
    out = ok(await patch(client, "2.1", body_of(*pairs)))["roles"]
    assert pairs_of(out) == expected
    assert [r["text"] for r in out] == [VAC_TEXT, ENG_TEXT, DIR_TEXT, ENG_TEXT]
    assert [r["label"] for r in out] == [VAC_LABEL, ENG_LABEL, DIR_LABEL, ENG_LABEL]
    assert out[0] == {
        "role": "executor",
        "position_key": VAC,
        "keys": [VAC],
        "position": "Аналитик",
        "label": VAC_LABEL,
        "text": VAC_TEXT,
        "in_orgchart": True,
        "vacant": True,
    }
    # то же во всех ответах
    assert (await get_process(client, "2.1"))["roles"] == out
    listed = ok(await client.get(f"{API}/processes", headers=DEV))
    assert {p["number"]: p["roles"] for p in listed if p["roles"]} == {"2.1": out}
    tree = ok(await client.get(f"{API}/processes/tree", headers=DEV))
    assert find(tree, "2.1")["roles"] == out
    [item] = (await model(client))["process_roles"]
    assert item == {"process_number": "2.1", "roles": out, "process_missing": False}

    await set_roles(client, "2.1", *pairs)  # тот же набор в другом порядке
    ok(await patch(client, "2.1", {"note": "Синт-примечание"}))  # без ключа — не меняются
    assert await roles_of(client, "2.1") == expected
    assert await set_roles(client, "2.1", ("executor", DIR)) == [("executor", DIR)]
    assert await set_roles(client, "2.1") == []
    edits = [e for e in await history(client, "2.1") if e["field"] == "roles"]
    full = "\n".join(
        (
            f"executor: {VAC_LABEL}",
            f"executor: {ENG_LABEL}",
            f"participant: {DIR_LABEL}",
            f"informed: {ENG_LABEL}",
        )
    )
    assert [(e["old_value"], e["new_value"]) for e in reversed(edits)] == [
        (None, full),
        (full, f"executor: {DIR_LABEL}"),
        (f"executor: {DIR_LABEL}", None),
    ]
    assert await comments(db) == [
        ("2.1", "версия 1: executor +2 −0; participant +1 −0; informed +1 −0"),
        ("2.1", "версия 2: executor +1 −2; participant +0 −1; informed +0 −1"),
        ("2.1", "версия 3: executor +0 −1"),
    ]


async def test_set_roles_refused(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await ready(client, db)
    before = await set_roles(client, "2.1", ("executor", ENG))
    for pairs, detail in (
        ([("owner", DIR)], sets.OWNER_ROLE),
        ([("executor", ENG), ("owner", DIR)], sets.OWNER_ROLE),
        ([("executor", ENG), ("executor", ENG)], sets.TWICE),
        ([("executor", "Стройка||Нет такой")], sets.NO_POSITION),
        ([("executor", "Синт-Орлов Б.Б.")], sets.NO_POSITION),
    ):
        # вместе с ошибкой не сохраняются и остальные поля запроса
        body = {"note": "Синт-не сохранено", **body_of(*pairs)}
        refused(await patch(client, "2.1", body), 422, detail)
    card = await get_process(client, "2.1")
    assert pairs_of(card["roles"]) == before and card["note"] is None
    refused(await patch(client, "2", body_of(("executor", ENG))), 422, sets.TYPE_ROLES)
    ok(await patch(client, "2", body_of()))  # пустой набор у типа — без изменений
    item = {"role": "executor", "position_key": ENG}
    for bad in (
        None,
        [{**item, "role": "manager"}],
        [{**item, "position_key": ""}],
        [{**item, "fio": "Синт-Орлов Б.Б."}],  # ФИО с клиента не принимается
        [{**item, "position_key": f"Стройка||{n}"} for n in range(1001)],
    ):
        ok(await patch(client, "2.1", {"roles": bad}), 422)
    ok(await patch(client, "9.9", body_of(("executor", ENG))), 404)
    created = {"parent_number": "2.1", "name": "Синт-Новый", **body_of(("executor", ENG))}
    ok(await client.post(f"{API}/processes", json=created, headers=DEV), 422)
    assert await roles_of(client, "2.1") == before


@pytest.mark.parametrize("char", ["\x00", "\x01", "\x0b", "\x1f"], ids=ascii)
async def test_control_chars_in_position_key_refused(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, char: str
) -> None:
    """Управляющий символ в ключе должности — 422 без значения ключа, а не ошибка базы."""
    await ready(client, db)
    before = await set_roles(client, "2.1", ("executor", ENG))
    bad = f"Стройка||Синт-Чужой{char}"
    for body in (body_of(("executor", ENG), ("informed", bad)), {"owner_key": bad}):
        r = await patch(client, "2.1", body)
        assert r.status_code == 422
        assert "Синт-Чужой" not in r.text and r.headers["cache-control"] == "no-store"
    assert await roles_of(client, "2.1") == before


async def test_line_break_in_position_key_kept(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Название должности с переносом строки в ячейке Excel входит в ключ как есть."""
    await ready(client, db)
    await org(db, ("Стройка", None, "Синт-Мастер\nучастка\tА", None))
    key = "Стройка||Синт-Мастер\nучастка\tА"
    assert await set_roles(client, "2.1", ("executor", key)) == [("executor", key)]


async def test_missing_position_kept_not_added(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Новая оргструктура обновляет ФИО сама; пропавшая должность остаётся с отметкой, её можно
    оставить или снять, но не добавить заново."""
    await ready(client, db)
    await set_roles(client, "2.1", ("executor", ENG), ("informed", DIR))
    await add_org(db, "developer", [("Синт-Новая Инна Ивановна", "Инженер", "Стройка")])
    [eng, gone] = (await get_process(client, "2.1"))["roles"]
    assert (eng["text"], eng["in_orgchart"]) == ("Инженер — Синт-Новая И.И.", True)
    assert gone == {
        "role": "informed",
        "position_key": DIR,
        "keys": [DIR],
        "position": "Директор по развитию",
        "label": "Директор по развитию — Руководство департамента — Дирекция",
        "text": "Директор по развитию",
        "in_orgchart": False,
        "vacant": False,
    }
    # остаётся вместе с другой правкой набора
    kept = await set_roles(client, "2.1", ("participant", ENG), ("informed", DIR))
    assert kept == [("participant", ENG), ("informed", DIR)]
    # в другой роли или в другом процессе — это добавление
    for number, pair in (("2.1", ("executor", DIR)), ("1.1", ("informed", DIR))):
        body = body_of(("informed", DIR), pair) if number == "2.1" else body_of(pair)
        refused(await patch(client, number, body), 422, sets.NO_POSITION)
    assert await set_roles(client, "2.1", ("participant", ENG)) == [("participant", ENG)]
    refused(await patch(client, "2.1", body_of(("informed", DIR))), 422, sets.NO_POSITION)


async def test_sibling_keys_are_one_position(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Слитая должность (пустой блок и «Руководство департамента») — одна: выбор по второму
    ключу набор не меняет, оба ключа в одной роли — повтор."""
    block = "Руководство департамента"
    first, second = "Стройка||Начальник", f"Стройка|{block}|Начальник"
    await org(
        db,
        ("Стройка", None, "Начальник", "Синт-Орлов Б.Б."),
        ("Стройка", block, "Начальник", "Синт-Новая И.И."),
    )
    await setup(client)
    [role] = ok(await patch(client, "2.1", body_of(("executor", second))))["roles"]
    assert (role["keys"], role["text"]) == (
        [first, second],
        "Начальник — Синт-Орлов Б.Б., Синт-Новая И.И.",
    )
    assert await set_roles(client, "2.1", ("executor", first)) == [("executor", second)]
    assert len([e for e in await history(client, "2.1") if e["field"] == "roles"]) == 1
    r = await patch(client, "2.1", body_of(("executor", first), ("executor", second)))
    refused(r, 422, sets.TWICE)


async def test_guest_reads_only(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await ready(client, db)
    await set_roles(client, "1.1", ("executor", ENG))
    before = await model(client)
    await relogin(client, "viewer")
    assert await model(client) == before and len(before["process_roles"]) == 1
    ok(await patch(client, "1.1", body_of()), 403)
    for dry_run in ("true", "false"):
        ok(await client.post(FILL, params={"dry_run": dry_run}, headers=DEV), 403)
    await client.post(f"{API}/auth/logout")
    ok(await client.post(FILL, headers=DEV), 401)
    await login(client, "admin")
    assert await model(client) == before


async def test_contours_isolated(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await ready(client, db)
    await set_roles(client, "1.1", ("executor", ENG))
    ok(await patch(client, "1.1", body_of(("executor", ENG)), headers=MC), 404)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    other = await model(client, MC)
    assert other["process_roles"] == [] and await roles_of(client, "1.1", MC) == []
    # должность есть только в оргструктуре другого контура
    r = await patch(client, "1.1", body_of(("executor", ENG)), headers=MC)
    refused(r, 422, sets.NO_POSITION)
    await add_org(db, "mc", [("Синт-Чужой Ч.Ч.", "Инженер", "Стройка")])
    ok(await patch(client, "1.1", body_of(("informed", ENG)), headers=MC))
    assert await roles_of(client, "1.1") == [("executor", ENG)]
    assert await roles_of(client, "1.1", MC) == [("informed", ENG)]
    assert "Синт-Чужой" not in json.dumps(await model(client), ensure_ascii=False, default=str)


async def test_owners_missing(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Владелец не найден: ключа нет в текущей оргструктуре или вместо должности — текст;
    процесс без владельца не входит."""
    await ready(client, db)
    for number in ("1.1", "2.1"):
        ok(await patch(client, number, {"owner_key": DIR if number == "1.1" else ENG}))
    texts = {
        p["number"]
        for p in ok(await client.get(f"{API}/processes", headers=DEV))
        if p["owner"] and not p["owner_key"]
    }
    before = (await model(client))["owners_missing"]
    assert {o["process_number"] for o in before} == texts and texts
    assert all(o["position_key"] is None and o["label"] is None for o in before)
    await add_org(db, "developer", [("Синт-Новая И.И.", "Инженер", "Стройка")])
    after = (await model(client))["owners_missing"]
    assert [o for o in after if o["position_key"]] == [
        {
            "process_number": "1.1",
            "position_key": DIR,
            "label": "Директор по развитию — Руководство департамента — Дирекция",
        }
    ]
    assert len(after) == len(before) + 1


async def test_delete_and_reused_number(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Сводка удаления считает роли ветки; после удаления роли остаются «без процесса»."""
    await ready(client, db)
    await set_roles(client, "2.1", ("executor", ENG), ("informed", DIR))
    await set_roles(client, "2.1.1", ("executor", ENG))
    state = await impact(client, "2.1")
    assert state["roles"] == 3
    assert (await delete(client, "2.1", state["fingerprint"])).status_code == 204
    left = (await model(client))["process_roles"]
    assert [(p["process_number"], p["process_missing"]) for p in left] == [
        ("2.1", True),
        ("2.1.1", True),
    ]
    # номер с историей не выдаётся новому процессу сам
    body = {"parent_number": "2", "name": "Синт-Новый"}
    r = await client.post(f"{API}/processes", json=body, headers=DEV)
    assert ok(r, 201)["number"] != "2.1" and r.json()["roles"] == []


async def test_position_window(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Окно должности: процессы с ролями набора, владельцем и матрицей — одним списком."""
    await ready(client, db)
    await matrix(db, {1: [("1.1", "participant")]}, {1: [ENG]})
    ok(await patch(client, "2.1", {"owner_key": ENG, **body_of(("executor", ENG))}))
    await set_roles(client, "1.1", ("participant", ENG), ("informed", ENG))
    data = ok(await client.get(f"{API}/positions/{ENG}", headers=DEV))
    assert {p["number"]: p["roles"] for p in data["processes"]} == {
        "2.1": ["process_owner", "process_executor"],
        "1.1": ["process_participant", "process_informed", "participant"],
    }


async def test_position_window_sibling_keys(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Слитая должность: роли, записанные по любому из ключей, — в окне по каждому ключу."""
    block = "Руководство департамента"
    first, second = "Стройка||Начальник", f"Стройка|{block}|Начальник"
    await org(db, ("Стройка", None, "Начальник", None), ("Стройка", block, "Начальник", None))
    await setup(client)
    await matrix(db, {}, {1: [first, second]})
    await set_roles(client, "1.1", ("executor", first))
    ok(await patch(client, "2.1", {"owner_key": second, **body_of(("informed", second))}))
    for key in (first, second):
        data = ok(await client.get(f"{API}/positions/{key}", headers=DEV))
        assert {p["number"]: p["roles"] for p in data["processes"]} == {
            "1.1": ["process_executor"],
            "2.1": ["process_owner", "process_informed"],
        }


async def test_query_count_does_not_grow(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, engine: AsyncEngine
) -> None:
    """Число запросов чтения не зависит от числа процессов с ролями."""
    await ready(client, db)
    statements: list[str] = []

    def spy(*args: Any) -> None:
        statements.append(args[2])

    async def queries(url: str) -> int:
        statements.clear()
        ok(await client.get(url, headers=DEV))
        return len(statements)

    urls = (MODEL, f"{API}/processes", f"{API}/processes/tree")
    event.listen(engine.sync_engine, "before_cursor_execute", spy)
    try:
        await set_roles(client, "1.1", ("executor", ENG))
        before = {url: await queries(url) for url in urls}
        for number in ("1.1.1", "2.1", "2.1.1", "2.1.2", "3.1"):
            await set_roles(client, number, ("executor", ENG), ("informed", DIR), ("executor", VAC))
        assert {url: await queries(url) for url in urls} == before
        # снятие набора — один DELETE
        statements.clear()
        await set_roles(client, "2.1")
        assert len([s for s in statements if s.startswith("DELETE FROM process_role")]) == 1
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", spy)
    assert before[MODEL] > 0


# --- Excel карты процессов ------------------------------------------------------------------


def replace_rows(wb: Workbook, *rows: list[Any]) -> bytes:
    """Книга с листом «Роли» из этих строк (под шапкой)."""
    del wb[sets.SHEET]
    ws = wb.create_sheet(sets.SHEET)
    ws.append(HEAD)
    for row in rows:
        ws.append(row)
    return wb_bytes(wb)


def report(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code in (200, 201), r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessImportResult.model_validate(r.json()).report.roles.model_dump()


REMOVED_409 = (
    "Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — "
    "повторите предпросмотр"
)
NOTHING = {"added": 0, "removed": 0, "processes_changed": 0, "changed": [], "errors": []}


async def fingerprint_of(client: httpx.AsyncClient, data: bytes) -> str | None:
    """Отпечаток удалений из предпросмотра."""
    out = ok(await send(client, data, dry_run=True))
    return ProcessImportResult.model_validate(out).removed_fingerprint


async def test_excel_round_trip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Выгрузка и загрузка ничего не меняют, в том числе у пропавшей должности; файл без листа
    роли сохраняет; строки листа без ФИО."""
    await ready(client, db)
    await set_roles(client, "2.1", ("informed", DIR), ("executor", ENG), ("executor", VAC))
    await set_roles(client, "1.1", ("participant", ENG))
    await org(db, ("Стройка", None, "Инженер", "Синт-Орлов Б.Б."), ("Дирекция", "Б", "Иной", None))
    before = (await model(client))["process_roles"]
    wb = await export(client)
    rows = [list(r) for r in wb[sets.SHEET].iter_rows(values_only=True)]
    assert rows[0] == HEAD and [[r[0], r[3]] for r in rows[1:]] == [
        ["1.1", "Участвует"],
        ["2.1", "Исполняет"],
        ["2.1", "Исполняет"],
        ["2.1", "Информируется"],
    ]
    assert "Синт-Орлов" not in str(rows)
    for data, sheet in ((wb_bytes(wb), True), (make_process_xlsx(), False)):
        for dry_run in (True, False):
            r = await send(client, data, dry_run=dry_run)
            assert report(r) == {"sheet": sheet, "applied": sheet, **NOTHING}
        assert (await model(client))["process_roles"] == before
    assert len(await comments(db)) == 2  # только две правки карточек


async def test_excel_replaces_roles(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Лист заменяет роли процессов карты: процесс без строк — без ролей, номер вне перечня не
    тронут; предпросмотр ничего не пишет и совпадает с применением; журнал — по процессу."""
    await ready(client, db)
    for number in ("1.1", "2.1", "3.1"):
        await set_roles(client, number, ("executor", ENG))
    state = await impact(client, "3.1")
    assert (await delete(client, "3.1", state["fingerprint"])).status_code == 204
    before, logged = (await model(client))["process_roles"], await comments(db)
    data = replace_rows(
        await export(client),
        ["2.1", "Синт-любое", ENG_LABEL, "Исполняет"],
        ["2.1.", None, DIR_LABEL.upper().replace("—", "-"), " участвует "],
        ["2.1.1", None, VAC_LABEL, "ИНФОРМИРУЕТСЯ"],
        [None, None, None, None],
    )
    changed = [
        {"number": "1.1", "added": 0, "removed": 1},
        {"number": "2.1", "added": 1, "removed": 0},
        {"number": "2.1.1", "added": 1, "removed": 0},
    ]
    expected = {
        "sheet": True,
        "applied": True,
        "added": 2,
        "removed": 1,
        "processes_changed": 3,
        "changed": changed,
        "errors": [],
    }
    assert report(await send(client, data, dry_run=True)) == expected
    assert (await model(client))["process_roles"] == before
    assert await comments(db) == logged
    fp = await fingerprint_of(client, data)
    assert report(await send(client, data, confirm=fp)) == expected
    after = {
        p["process_number"]: pairs_of(p["roles"]) for p in (await model(client))["process_roles"]
    }
    assert after == {
        "2.1": [("executor", ENG), ("participant", DIR)],
        "2.1.1": [("informed", VAC)],
        "3.1": [("executor", ENG)],  # процесса нет в перечне
    }
    assert (await comments(db))[len(logged) :] == [
        ("1.1", "загрузка карты: executor +0 −1"),
        ("2.1", "загрузка карты: participant +1 −0"),
        ("2.1.1", "загрузка карты: informed +1 −0"),
    ]


async def test_excel_removal_needs_confirmation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Снимаемые листом роли подтверждаются, как удаления связей и точек: старый файл поверх
    новых ролей и лист с одной шапкой без подтверждения — 409, ничего не записано."""
    await ready(client, db)
    await set_roles(client, "2.1", ("executor", ENG))
    old = wb_bytes(await export(client))
    empty = replace_rows(await export(client))
    assert await fingerprint_of(client, old) is None  # снимать нечего
    await set_roles(client, "2.1", ("executor", ENG), ("informed", DIR))
    before, logged = (await model(client))["process_roles"], await comments(db)
    seen = set()
    for data, removed in ((old, 1), (empty, 2)):
        fp = await fingerprint_of(client, data)
        assert report(await send(client, data, dry_run=True))["removed"] == removed
        assert fp is not None
        seen.add(fp)
        for confirm in (None, "0" * 16):
            refused(await send(client, data, confirm=confirm), 409, REMOVED_409)
    assert len(seen) == 2
    assert (await model(client))["process_roles"] == before and await comments(db) == logged

    # между предпросмотром и применением в карточке добавили роль — отпечаток другой
    fp = await fingerprint_of(client, old)
    await set_roles(client, "1.1", ("participant", ENG))
    refused(await send(client, old, confirm=fp), 409, REMOVED_409)
    assert await roles_of(client, "1.1") == [("participant", ENG)]
    fp = await fingerprint_of(client, old)
    assert report(await send(client, old, confirm=fp))["removed"] == 2
    assert await roles_of(client, "2.1") == [("executor", ENG)]
    assert await roles_of(client, "1.1") == []
    # только добавление подтверждать не нужно
    more = replace_rows(
        await export(client),
        ["2.1", None, ENG_LABEL, "Исполняет"],
        ["2.1", None, VAC_LABEL, "Участвует"],
    )
    assert report(await send(client, more))["added"] == 1


async def test_excel_errors_change_nothing(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Ошибка в любой строке — лист не применяется; в отчёте — номер строки и код."""
    await ready(client, db)
    await set_roles(client, "2.1", ("executor", ENG))
    before = (await model(client))["process_roles"]
    wb = await export(client)
    cases: list[tuple[list[Any], str | None]] = [
        (["1.1", None, DIR_LABEL, "Исполняет"], None),
        ([1.1, None, ENG_LABEL, "Исполняет"], "number_not_text"),
        ([datetime(2026, 1, 2), None, ENG_LABEL, "Исполняет"], "number_not_text"),
        ([None, None, ENG_LABEL, "Исполняет"], "bad_number"),
        (["2", None, ENG_LABEL, "Исполняет"], "type_role"),
        (["9.9", None, ENG_LABEL, "Исполняет"], "no_process"),
        (["2.1", None, None, "Исполняет"], "no_position"),
        (["2.1", None, "Синт-Секрет", "Исполняет"], "unknown_position"),
        (["2.1", None, ENG_LABEL, None], "no_role"),
        (["2.1", None, ENG_LABEL, 1], "role_not_text"),
        (["2.1", None, ENG_LABEL, datetime(2026, 1, 2)], "role_not_text"),
        (["2.1", None, ENG_LABEL, "Синт-Роль"], "bad_role"),
        (["2.1", None, ENG_LABEL, "Владеет"], "owner_role"),
        (["1.1", None, DIR_LABEL, "исполняет"], "duplicate"),
    ]
    data = replace_rows(wb, *[row for row, _ in cases])
    errors = [{"row": n, "code": code} for n, (_, code) in enumerate(cases, start=2) if code]
    for dry_run in (True, False):
        r = await send(client, data, dry_run=dry_run)
        assert report(r) == {"sheet": True, "applied": False, **NOTHING, "errors": errors}
        assert "Синт-Секрет" not in r.text and "Синт-Роль" not in r.text
        assert (await model(client))["process_roles"] == before
    ws = wb[sets.SHEET]
    ws.cell(row=1, column=3).value = "Синт-Столбец"
    r = await send(client, wb_bytes(wb))
    assert report(r)["errors"] == [{"row": 1, "code": "bad_header"}]
    assert (await model(client))["process_roles"] == before


async def test_excel_row_limit(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Строки процесса сверх предела — too_many до сопоставления; ключ сравнения считается один
    раз на текст, а не на каждую пару «строка — сохранённая роль»; длинная ячейка отклоняется
    при разборе."""
    await ready(client, db)
    await set_roles(client, "2.1", ("executor", ENG), ("executor", VAC), ("executor", DIR))
    before = (await model(client))["process_roles"]
    wb = await export(client)
    calls: list[str] = []
    real = sets.label_match_key

    def counted(value: str) -> str:
        calls.append(value)
        return real(value)

    monkeypatch.setattr(sets, "label_match_key", counted)
    monkeypatch.setattr(sets, "MAX_ROLES", 40)
    near = ENG_LABEL.lower()
    beyond = [f"Синт-Нет {n}" for n in range(20)]
    rows = [["2.1", None, near, "Исполняет"]] * 40
    rows += [["2.1", None, label, "Участвует"] for label in beyond]
    rows += [["1.1", None, near, "Исполняет"], ["1.1", None, "С" * 1001, "Исполняет"]]
    result = report(await send(client, replace_rows(wb, *rows), dry_run=True))
    assert not result["applied"]
    assert [(e["row"], e["code"]) for e in result["errors"]] == [
        *((n, "duplicate") for n in range(3, 42)),
        *((n, "too_many") for n in range(42, 62)),
        (63, "unknown_position"),
    ]
    assert sorted(calls) == sorted({near, ENG_LABEL, VAC_LABEL, DIR_LABEL})
    assert (await model(client))["process_roles"] == before


async def test_excel_same_labels(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Подписи, различающиеся уточнением в скобках, ведут каждая к своей должности; полностью
    одинаковые — неоднозначны, но сохранённые роли выгрузка и загрузка не теряют."""
    pto, oks = "Стройка||Инженер (ПТО)", "Стройка||Инженер (ОКС)"
    one, two = "Стройка|Б — В|Мастер", "Стройка|В|Мастер — Б"  # подпись «Мастер — Б — В — Стройка»
    await org(
        db,
        ("Стройка", None, "Инженер (ПТО)", None),
        ("Стройка", None, "Инженер (ОКС)", None),
        ("Стройка", "Б — В", "Мастер", None),
        ("Стройка", "В", "Мастер — Б", None),
    )
    await setup(client)
    await set_roles(client, "2.1", ("executor", oks), ("executor", one))
    await set_roles(client, "1.1", ("executor", pto), ("informed", one), ("informed", two))
    before = (await model(client))["process_roles"]
    wb = await export(client)
    assert report(await send(client, wb_bytes(wb)))["processes_changed"] == 0
    assert (await model(client))["process_roles"] == before
    label = "Мастер — Б — В — Стройка"
    suffix = "Руководство департамента — Стройка"
    r = await send(
        client,
        replace_rows(
            wb,
            ["1.1.1", None, label, "Исполняет"],
            ["2.1", None, f"Инженер — {suffix}", "Участвует"],
            ["2.1", None, f"Инженер (ПТО) — {suffix}", "Участвует"],
        ),
        dry_run=True,
    )
    assert report(r)["errors"] == [
        {"row": 2, "code": "ambiguous_position"},
        {"row": 3, "code": "ambiguous_position"},
    ]


async def test_excel_no_silent_substitution(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Нестрогая подпись нескольких должностей неоднозначна и тогда, когда одна из них уже
    сохранена; точная подпись пропавшей должности процесса не подменяется похожей."""
    pto, oks, tech = "Инженер (ПТО)", "Инженер (ОКС)", "Стройка||Техник (1)"
    await org(
        db,
        ("Стройка", None, pto, None),
        ("Стройка", None, oks, None),
        ("Стройка", None, "Техник (1)", None),
    )
    await setup(client)
    await set_roles(client, "2.1", ("executor", f"Стройка||{pto}"), ("informed", tech))
    wb = await export(client)
    suffix = "Руководство департамента — Стройка"
    kept = ["2.1", None, f"{pto} — {suffix}", "Исполняет"]
    data = replace_rows(wb, ["2.1", None, f"Инженер — {suffix}", "Исполняет"])
    assert report(await send(client, data, dry_run=True))["errors"] == [
        {"row": 2, "code": "ambiguous_position"}
    ]

    await org(db, ("Стройка", None, pto, None), ("Стройка", None, "Техник (2)", None))
    gone = f"Техник (1) — {suffix}"
    data = replace_rows(wb, kept, ["2.1", None, gone, "Информируется"])
    assert report(await send(client, data))["applied"]  # в своей роли остаётся
    assert ("informed", tech) in await roles_of(client, "2.1")
    data = replace_rows(wb, kept, ["2.1", None, gone, "Участвует"])
    assert report(await send(client, data, dry_run=True))["errors"] == [
        {"row": 3, "code": "unknown_position"}
    ]


# --- функциональная матрица -----------------------------------------------------------------


async def matrix(
    db: AsyncSession, links: dict[int, list[Pair]], positions: dict[int, list[str]]
) -> None:
    """Загрузка матрицы: строка -> (номер процесса, роль); positions — должности с этим номером
    строки (уже существующие ключи не повторять)."""
    imp = FmImport(contour="developer", file_name="synthetic.xlsx", rows_count=len(links))
    db.add(imp)
    await db.flush()
    for n, items in links.items():
        row = FmRow(import_id=imp.id, n=n)
        db.add(row)
        await db.flush()
        for number, role in items:
            db.add(FmRowProcess(fm_row_id=row.id, process_number=number, role=role))
    if positions:
        bu = BusinessUnit(contour="developer", name="Синт-БЮ")
        db.add(bu)
        await db.flush()
        sub = Subdivision(contour="developer", business_unit_id=bu.id, name="Синт-Подразделение")
        db.add(sub)
        await db.flush()
        for n, keys in positions.items():
            for key in keys:
                dep, block, name = key.split("|")
                db.add(
                    Position(
                        contour="developer",
                        key=key,
                        subdivision_id=sub.id,
                        department=dep,
                        block=block or None,
                        name=name,
                        calc_type="fixed",
                        fm_row_n=n,
                    )
                )
    await db.commit()


async def fill(client: httpx.AsyncClient, dry_run: bool) -> dict[str, Any]:
    r = await client.post(FILL, params={"dry_run": str(dry_run).lower()}, headers=DEV)
    return RolesFillOut.model_validate(ok(r)).model_dump()


async def test_fill_from_matrix(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """«Участвует» — только должностям без роли в процессе (владелец считается); берётся
    последняя загрузка строки; пропущенное — счётчиками; предпросмотр не пишет и равен
    применению; повтор пуст."""
    await ready(client, db)
    gone = "Стройка||Синт-Упразднён"
    await matrix(db, {1: [("3.1", "participant")]}, {1: [ENG, VAC], 2: [DIR], 3: [gone]})
    links = {
        1: [("1.1", "participant"), ("2.1", "participant"), ("2.1.1", "owner")],
        2: [("1.1", "participant"), ("2.1", "participant"), ("2", "participant")],
        3: [("1.1", "participant")],
        4: [("1.1", "participant"), ("9.9", "participant")],
        5: [("2.1.1", "owner")],
    }
    await matrix(db, links, {})
    ok(await patch(client, "1.1", {"owner_key": DIR, **body_of(("informed", ENG))}))
    before, logged = (await model(client))["process_roles"], await comments(db)
    item = {"process_number": "2.1"}
    name = (await get_process(client, "2.1"))["name"]
    preview = await fill(client, True)
    items = [
        {"process_number": "1.1", "position_key": VAC, "label": VAC_LABEL},
        {**item, "position_key": VAC, "label": VAC_LABEL},
        {**item, "position_key": DIR, "label": DIR_LABEL},
        {**item, "position_key": ENG, "label": ENG_LABEL},
    ]
    assert [{k: v for k, v in i.items() if k != "process_name"} for i in preview["items"]] == items
    assert preview["items"][1]["process_name"] == name
    counts = {k: v for k, v in preview.items() if k != "items"}
    assert counts == {
        "roles": 4,
        "processes": 2,
        "rows_unlinked": 1,
        "positions_missing": 1,
        "processes_missing": 1,
        "type_links": 1,
    }
    assert (await model(client))["process_roles"] == before and await comments(db) == logged

    assert await fill(client, False) == preview
    assert await roles_of(client, "1.1") == [("participant", VAC), ("informed", ENG)]
    assert await roles_of(client, "2.1") == [("participant", k) for k in (VAC, DIR, ENG)]
    assert (await comments(db))[len(logged) :] == [
        ("1.1", "заполнение из матрицы: participant +1 −0"),
        ("2.1", "заполнение из матрицы: participant +3 −0"),
    ]
    again = await fill(client, False)
    assert (again["roles"], again["processes"], again["items"]) == (0, 0, [])
    assert len(await comments(db)) == len(logged) + 2


async def test_fill_recounts_on_apply(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Между предпросмотром и применением роль поставили — применение считает заново."""
    await ready(client, db)
    await matrix(db, {1: [("1.1", "participant"), ("2.1", "participant")]}, {1: [ENG]})
    assert (await fill(client, True))["roles"] == 2
    await set_roles(client, "1.1", ("executor", ENG))
    done = await fill(client, False)
    assert (done["roles"], [i["process_number"] for i in done["items"]]) == (1, ["2.1"])
    assert await roles_of(client, "1.1") == [("executor", ENG)]


async def test_fill_refused_in_mc(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "admin")
    for dry_run in ("true", "false"):
        r = await client.post(FILL, params={"dry_run": dry_run}, headers=MC)
        refused(r, 422, sets.NO_MATRIX)


# --- одновременные изменения ----------------------------------------------------------------


async def test_parallel_role_changes(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Правки карточки, загрузка карты, заполнение и чтение одновременно: по очереди, без 500;
    набор — целиком от одного запроса, версии идут подряд."""
    await ready(client, db)
    await matrix(db, {1: [("2.1", "participant")]}, {1: [ENG]})
    first, second = [("executor", ENG), ("informed", DIR)], [("executor", DIR), ("executor", VAC)]
    for _ in range(3):
        a, b, read = await asyncio.gather(
            patch(client, "2.1", body_of(*first)),
            patch(client, "2.1", body_of(*second)),
            client.get(MODEL, headers=DEV),
        )
        assert (a.status_code, b.status_code, read.status_code) == (200, 200, 200)
        assert sorted(await roles_of(client, "2.1")) in (sorted(first), sorted(second))
        await set_roles(client, "2.1")
        one, two = await asyncio.gather(
            client.post(FILL, headers=DEV), client.post(FILL, headers=DEV)
        )
        assert sorted((ok(one)["roles"], ok(two)["roles"])) == [0, 1]
        data = wb_bytes(await export(client))
        results = await asyncio.gather(
            send(client, data),
            client.post(FILL, headers=DEV),
            patch(client, "2.1", body_of(*first)),
            client.get(f"{API}/processes/export/xlsx", headers=DEV),
        )
        # правка до загрузки: файл снял бы новые роли без подтверждения — 409
        assert results[0].status_code in (201, 409), results[0].text
        assert [r.status_code for r in results[1:]] == [200, 200, 200]
        state = await impact(client, "3.1")
        gone, edited = await asyncio.gather(
            delete(client, "3.1", state["fingerprint"]),
            patch(client, "3.1", body_of(("executor", ENG))),
        )
        assert gone.status_code in (204, 409) and edited.status_code in (200, 404)
        assert (await send(client, make_process_xlsx())).status_code == 201
    versions = [e["version"] for e in await history(client, "2.1") if e["field"] == "roles"]
    assert sorted(versions) == list(range(1, len(versions) + 1))


async def test_reads_survive_rows_gone_between_queries(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Роли прочитаны, а оргструктура или процессы к следующему запросу уже другие: ответ
    с отметками, не 500."""
    await ready(client, db)
    await set_roles(client, "2.1", ("executor", ENG))
    data = wb_bytes(await export(client))

    async def nothing(*args: Any) -> dict[str, Any]:
        return {}

    monkeypatch.setattr(sets, "merged_positions", nothing)
    monkeypatch.setattr(sets, "_names", nothing)
    [item] = (await model(client))["process_roles"]
    assert item["process_missing"] and not item["roles"][0]["in_orgchart"]
    assert (await get_process(client, "2.1"))["roles"][0]["text"] == "Инженер"
    await export(client)
    assert (await send(client, data, dry_run=True)).status_code == 200
    assert (await fill(client, True))["roles"] == 0


# --- утечки и миграция ----------------------------------------------------------------------


async def test_no_names_in_logs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """ФИО нет в логах, журнале, версиях, ошибках и отчёте загрузки."""
    await ready(client, db)
    await matrix(db, {1: [("1.1", "participant")]}, {1: [ENG]})
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    await set_roles(client, "2.1", ("executor", ENG), ("informed", DIR))
    texts = [(await patch(client, "2.1", body_of(("executor", "Синт-Орлов Б.Б.")))).text]
    texts.append((await patch(client, "2.1", body_of(("owner", "Синт-Орлов Б.Б.")))).text)
    await fill(client, False)
    data = replace_rows(await export(client), ["2.1", None, "Синт-Орлов Б.Б.", "Исполняет"])
    texts.append(json.dumps(report(await send(client, data)), ensure_ascii=False))
    empty = replace_rows(await export(client))
    texts.append((await send(client, empty)).text)
    fp = await fingerprint_of(client, empty)
    texts.append(json.dumps(report(await send(client, empty, confirm=fp)), ensure_ascii=False))
    dump = server_dump(caplog)
    assert "process_roles_fill" in dump
    rows = (await db.execute(select(ChangeLog))).scalars().all()
    texts += [str([r.entity_key, r.old_value, r.new_value, r.comment]) for r in rows]
    edits = (await db.execute(text("SELECT old_value, new_value FROM process_edit"))).all()
    texts.append(str(edits))
    assert edits
    for marker in ("Синт-Орлов", "Синт-Сидоров", "Синт-Петрова"):
        assert marker not in dump
        assert not [t for t in texts if marker in t]


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [d for d in compare_metadata(ctx, Base.metadata) if "process_role" in repr(d)]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


async def test_owner_role_not_storable(db: AsyncSession) -> None:
    """Роль «владеет» в набор не попадает и мимо сервиса."""
    db.add(ProcessRole(contour="developer", process_number="1.1", role="owner", position_key=ENG))
    with pytest.raises(IntegrityError, match="ck_process_role_role"):
        await db.commit()
    await db.rollback()


async def test_migration_0039_up_down_up(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Вниз — таблица, версии правок и журнал ролей удалены, прочие записи целы; вверх — схема
    снова принимает роли."""
    await ready(client, db)
    ok(await patch(client, "2.1", {"note": "Синт-прим", **body_of(("executor", ENG))}))

    async def state() -> tuple[str | None, set[str], set[str]]:
        table = await db.scalar(text("SELECT to_regclass('process_role')::text"))
        edits = (await db.execute(text("SELECT field FROM process_edit"))).scalars()
        logs = await db.execute(text("SELECT field FROM change_log WHERE entity = 'process'"))
        found = table, set(edits), set(logs.scalars())
        await db.commit()
        return found

    table, edits, logs = await state()
    assert (table, edits) == ("process_role", {"note", "roles"}) and "roles" in logs
    try:
        alembic("downgrade", "0038")
        assert await state() == (None, {"note"}, logs - {"roles"})
    finally:
        alembic("upgrade", "head")
    assert (await state())[0] == "process_role"
    assert await set_roles(client, "2.1", ("executor", ENG)) == [("executor", ENG)]
