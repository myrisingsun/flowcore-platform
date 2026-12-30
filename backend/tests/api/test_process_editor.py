"""Редактор карты процессов (спринт 33, ADR-23): создание (номер, тип, место, роли, история),
следующий номер, правка всех полей, impact и удаление ветки (история по номеру, «разрыв» в УК),
выгрузка Excel и загрузка как применение разницы (столбцы, ошибки в ячейках, роли по подписям,
предпросмотр), блокировка, изоляция контуров, миграция 0028.

ФИО — только вымышленные «Синт-…»."""

import asyncio
import io
import json
import logging
from typing import Any
from urllib.parse import quote

import httpx
import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.api.schemas import ProcessImpactOut, ProcessImportResult, ProcessOut
from app.core.clock import today_local
from app.db.models import (
    ChangeLog,
    FmImport,
    FmRow,
    FmRowProcess,
    ItSystem,
    ItSystemFunction,
    ProcessAssessment,
    ProcessEdit,
    ProcessImport,
    ProcessItSystem,
    ProcessLink,
)
from app.services.process_import import TITLES, contour_lock, fingerprint
from tests.api.test_process_edit import (
    DEV,
    DIR,
    DIR_TEXT,
    ENG,
    ENG_TEXT,
    MC,
    ORG,
    add_org,
    find,
    get_process,
    history,
    patch,
    relogin,
    row_id,
)
from tests.api.test_processes import XLSX, login, upload
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_forms import MAIN, MGMT, ROWS, make_process_xlsx

API = "/api/v1"
DIR_LABEL = "Директор по развитию — Блок А — Дирекция"
ENG_LABEL = "Инженер — Руководство департамента — Стройка"


async def create(
    client: httpx.AsyncClient, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(f"{API}/processes", json=body, headers=headers)


async def numbers(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> list[str]:
    r = await client.get(f"{API}/processes", headers=headers)
    assert r.status_code == 200, r.text
    return [p["number"] for p in r.json()]


async def next_number(client: httpx.AsyncClient, parent: str | None = None) -> httpx.Response:
    params = {"parent": parent} if parent is not None else {}
    return await client.get(f"{API}/processes/next-number", params=params, headers=DEV)


async def impact(client: httpx.AsyncClient, number: str, headers: dict[str, str] = DEV):
    r = await client.get(f"{API}/processes/{number}/impact", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessImpactOut.model_validate(r.json()).model_dump()


async def delete(
    client: httpx.AsyncClient, number: str, expected: str | None, headers: dict[str, str] = DEV
) -> httpx.Response:
    params = {"expected": expected} if expected is not None else {}
    return await client.delete(f"{API}/processes/{number}", params=params, headers=headers)


async def preview(client: httpx.AsyncClient, data: bytes, headers: dict[str, str] = DEV):
    return await client.post(
        f"{API}/imports/processes",
        params={"dry_run": "true"},
        files={"file": ("p.xlsx", data, XLSX)},
        headers=headers,
    )


def make_xlsx(headers: list[str], rows: list[list[Any]]) -> bytes:
    """Лист «Бизнес-процессы» с шапкой в первой строке (формат выгрузки)."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def server_dump(caplog: pytest.LogCaptureFixture) -> str:
    """Записи логов сервиса (без логгеров тестового клиента httpx) одной строкой."""
    records = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    return json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in records], ensure_ascii=False
    )


# --- создание -------------------------------------------------------------------------------


async def test_create_numbers_kind_and_sort(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())

    r = await create(client, {"parent_number": "2.1", "name": "Новый подпроцесс"})
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    body = ProcessOut.model_validate(r.json())
    assert (body.number, body.parent_number, body.depth, body.kind) == ("2.1.3", "2.1", 3, MAIN)
    assert body.duration_value is None and body.duration_unit == "days" and body.trigger is None
    # введённый номер: после поддерева предыдущего по номеру брата (2.1.3 < 2.1.10)
    r = await create(client, {"parent_number": "2.1.", "number": "2.1.10", "name": "Десятый"})
    assert r.status_code == 201, r.text
    # без parent_number родитель — по номеру; тип — от родителя
    r = await create(client, {"number": "1.5", "name": "Через номер"})
    assert r.status_code == 201 and r.json()["kind"] == MGMT and r.json()["parent_number"] == "1"
    # корень: следующий номер, тип — название; со своим типом; в начало перечня
    r = await create(client, {"name": "Новый вид"})
    assert (r.json()["number"], r.json()["kind"], r.json()["depth"]) == ("4", "Новый вид", 1)
    r = await create(client, {"name": "Ещё вид", "number": "10", "kind": "Свой тип"})
    assert r.status_code == 201 and r.json()["kind"] == "Свой тип"
    assert (await create(client, {"name": "Нулевой", "number": "0", "parent_number": ""})).json()[
        "parent_number"
    ] is None

    listed = (await client.get(f"{API}/processes", headers=DEV)).json()
    assert [p["number"] for p in listed] == [
        "0", "1", "1.1", "1.1.1", "1.5", "2", "2.1", "2.1.1", "2.1.1.1", "2.1.2", "2.1.3",
        "2.1.10", "3", "3.1", "4", "10",
    ]  # fmt: skip
    assert [p["sort"] for p in listed] == list(range(1, 17))
    tree = (await client.get(f"{API}/processes/tree", headers=DEV)).json()
    assert [c["number"] for c in find(tree, "2.1")["children"]] == [
        "2.1.1", "2.1.2", "2.1.3", "2.1.10",
    ]  # fmt: skip

    # ошибки: номер занят — 409; не под родителем, нет родителя, тип у подпроцесса — 422
    bad = [
        ({"parent_number": "2.1", "number": "2.1.1", "name": "Повтор"}, 409),
        ({"parent_number": "2.1", "number": "2.2.1", "name": "Не там"}, 422),
        ({"parent_number": "2.1", "number": "2.1", "name": "Сам себе"}, 422),
        ({"parent_number": "9.9", "name": "Нет родителя"}, 422),
        ({"number": "9.9.1", "name": "Нет родителя"}, 422),
        ({"parent_number": "2.1", "name": "Тип", "kind": "Свой"}, 422),
        ({"number": "3.x", "name": "Кривой"}, 422),
        ({"number": "3.01", "name": "Ведущий ноль"}, 422),
        ({"number": "３", "name": "Полноширинная цифра"}, 422),
        ({"number": "1." * 25 + "1", "name": "Длиннее 50 символов"}, 422),
        ({"name": ""}, 422),
        ({"name": "Глубина", "depth": 2}, 422),
        ({"name": "Срок", "duration_value": -1}, 422),
        ({"name": "Срок", "duration_value": "1.234"}, 422),
        ({"name": "Срок", "duration_unit": "weeks"}, 422),
        ({"name": "Код", "map_code": "x" * 101}, 422),
    ]
    for body_in, status in bad:
        r = await create(client, body_in)
        assert r.status_code == status, (body_in, r.text)
    assert len(await numbers(client)) == 16
    logs = (await db.execute(select(ChangeLog.field, func.count()).group_by(ChangeLog.field))).all()
    assert dict(logs) == {"created": 6}


async def test_next_number_skips_history(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    r = await next_number(client, "3")
    assert r.status_code == 200
    assert r.json() == {"parent_number": "3", "number": "3.2", "map_code": "Б"}
    assert r.headers["cache-control"] == "no-store"
    # номера с историей (оценка, документ, правка, ИТ-касание, строка ФМ) пропускаются;
    # история другого контура не мешает
    db.add(ProcessAssessment(contour="developer", process_number="3.2", level=1))
    db.add(ProcessLink(contour="developer", process_number="3.3", kind="scheme", title="Схема",
                       url="https://example.invalid/s"))  # fmt: skip
    db.add(ProcessEdit(contour="developer", process_number="3.4", field="name", version=1))
    system = ItSystem(contour="developer", name="ERP")
    db.add(system)
    imp = FmImport(contour="developer", file_name="fm.xlsx")
    db.add(imp)
    await db.flush()
    db.add(ItSystemFunction(it_system_id=system.id, process_number="3.5"))
    fm_row = FmRow(import_id=imp.id, n=1)
    db.add(fm_row)
    await db.flush()
    db.add(FmRowProcess(fm_row_id=fm_row.id, process_number="3.6", role="owner"))
    db.add(ProcessAssessment(contour="mc", process_number="3.7", level=1))
    db.add(ProcessAssessment(contour="developer", process_number="3.1.8", level=1))  # не дети 3
    await db.commit()
    assert (await next_number(client, "3")).json()["number"] == "3.7"
    assert (await next_number(client)).json() == {
        "parent_number": None,
        "number": "4",
        "map_code": None,
    }
    assert (await next_number(client, " ")).json()["number"] == "4"  # пусто — верхний уровень
    assert (await next_number(client, "2.1.1.1")).json()["number"] == "2.1.1.1.1"
    assert (await next_number(client, "9.9")).status_code == 422
    # введённый номер: собственная история процесса (оценка, документ, правка) — 409,
    # внешние ссылки (функция ИТ-системы, строка ФМ) и история другого контура не мешают
    for number in ("3.2", "3.3", "3.4"):
        r = await create(client, {"number": number, "name": "Повторно"})
        assert r.status_code == 409, (number, r.text)
        assert r.json()["detail"] == (
            f"У номера {number} есть история удалённого процесса — выберите другой номер"
        )
    for number in ("3.5", "3.6"):
        assert (await create(client, {"number": number, "name": "Новый"})).status_code == 201
    assert (await next_number(client, "3")).json()["number"] == "3.7"
    r = await create(client, {"parent_number": "3", "name": "Новый"})
    assert r.json()["number"] == "3.7"
    await relogin(client, "viewer")  # чтение — любой роли
    assert (await next_number(client, "3")).json()["number"] == "3.8"


async def test_create_all_fields_versions_journal(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    org = await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    body = {
        "parent_number": "1.1",
        "name": "Планирование\nбюджета",
        "map_code": "А.9",
        "business_unit": "Управление и бэк-офис",
        "responsible_unit": "Дирекция\nотдел планирования",
        "it_level": "Высокий",
        "direction": "Стратегия",
        "note": "Согласует Синт-Иванов И.И.",
        "duration_value": 2.5,
        "duration_unit": "workdays",
        "trigger": "Запрос Синт-Петровой А.А.",
        "owner_key": DIR,
        "manager_key": ENG,
        "via_person": {"owner": await row_id(db, org, ORG[0][0])},
    }
    r = await create(client, body)
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["number"] == "1.1.2" and p["name"] == "Планирование бюджета"
    assert p["kind"] == MGMT and p["depth"] == 3
    assert p["owner"] == DIR_TEXT and p["manager"] == ENG_TEXT and p["methodologist"] is None
    assert (p["duration_value"], p["duration_unit"]) == (2.5, "workdays")
    assert p["trigger"] == "Запрос Синт-Петровой А.А."
    assert p["responsible_unit"] == "Дирекция\nотдел планирования"
    assert p["needs_clarification"] is False
    assert p["roles_meta"][0]["via_person"] == "Синт-Петрова А.А."
    # заполненные поля — версия 1 в истории правок
    items = await history(client, "1.1.2")
    assert sorted(h["field"] for h in items) == sorted(
        ["name", "owner", "manager", "map_code", "business_unit", "responsible_unit",
         "it_level", "direction", "note", "duration", "trigger"]
    )  # fmt: skip
    assert all(h["version"] == 1 and h["old_value"] is None for h in items)
    by = {h["field"]: h for h in items}
    assert by["duration"]["new_value"] == "2.5 workdays"
    assert by["owner"]["new_key"] == DIR and by["owner"]["via_person"] == "Синт-Петрова А.А."
    # журнал — одна запись «created» без значений
    logs = list((await db.execute(select(ChangeLog))).scalars())
    assert [(c.entity, c.entity_key, c.field, c.old_value, c.new_value) for c in logs] == [
        ("process", "1.1.2", "created", None, None)
    ]
    dump = server_dump(caplog)
    assert "Синт-" not in dump and "Планирование" not in dump and "Запрос" not in dump
    # новый процесс сразу виден в дереве, зрелости и ИТ-зрелости
    tree = (await client.get(f"{API}/processes/tree", headers=DEV)).json()
    assert find(tree, "1.1.2")["trigger"] == "Запрос Синт-Петровой А.А."
    for path in ("maturity/processes", "maturity/it"):
        r = await client.get(f"{API}/{path}", params={"parent": "1.1"}, headers=DEV)
        assert [a["number"] for a in r.json()["axes"]] == ["1.1.1", "1.1.2"], path


async def test_create_rights_roles_and_contours(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await relogin(client, "viewer")
    assert (await create(client, {"name": "Гость"})).status_code == 403
    await relogin(client, "calc_user")  # «Пользователь» создаёт (ADR-22)
    assert (await create(client, {"parent_number": "3", "name": "Пользовательский"})).json()[
        "number"
    ] == "3.2"
    # роль — только должность текущей оргструктуры; значение в ошибку не попадает
    r = await create(client, {"parent_number": "3", "name": "Роль", "owner_key": "Нет||Синт-ключ"})
    assert r.status_code == 422 and "Синт-" not in r.text
    r = await create(client, {"parent_number": "3", "name": "Роль", "owner": "Синт-Текст"})
    assert r.status_code == 422
    assert "3.3" not in await numbers(client)

    # контуры: родитель другого контура не найден; процесс mc не виден в developer
    await relogin(client, "mc_admin")
    assert (await create(client, {"parent_number": "1.1", "name": "Чужой"}, MC)).status_code == 422
    r = await create(client, {"name": "Процесс УК"}, MC)
    assert r.status_code == 201 and r.json()["number"] == "1"
    assert (await create(client, {"name": "Процесс УК"}, DEV)).status_code == 403
    await relogin(client, "both_admin")
    assert await numbers(client, MC) == ["1"]
    assert (await get_process(client, "1", DEV))["name"] == MGMT
    assert (await client.get(f"{API}/processes/1.1/impact", headers=MC)).status_code == 404


# --- правка всех полей ----------------------------------------------------------------------


async def test_patch_all_fields_versions(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    changes = {
        "map_code": "Б",
        "business_unit": "Продукт",
        "responsible_unit": "Отдел",
        "it_level": "Средний",
        "direction": "Новое",
        "note": "Заметка Синт-Иванова И.И.",
        "duration_value": 5,
        "trigger": "Событие [уточнить]",
    }
    r = await patch(client, "1.1", changes)
    assert r.status_code == 200, r.text
    p = r.json()
    assert {k: p[k] for k in changes} == {**changes, "duration_value": 5.0}
    assert p["duration_unit"] == "days" and "trigger" in p["clarify_fields"]
    items = await history(client, "1.1")
    by = {h["field"]: h for h in items}
    assert set(by) == {*changes.keys() - {"duration_value"}, "duration"}
    assert by["map_code"]["old_value"] == "А" and by["duration"]["new_value"] == "5 days"
    assert by["direction"]["old_value"] == "Стратегия"

    # единица — новая версия срока; очистка срока; единица без срока — без версии
    assert (await patch(client, "1.1", {"duration_unit": "hours"})).json()["duration_value"] == 5
    r = await patch(client, "1.1", {"duration_value": None})
    assert (r.json()["duration_value"], r.json()["duration_unit"]) == (None, "days")
    r = await patch(client, "1.1", {"duration_unit": "workdays"})
    assert r.status_code == 200 and r.json()["duration_unit"] == "days"
    r = await patch(client, "1.1", {"note": ""})
    assert r.json()["note"] is None
    durations = [
        (h["version"], h["old_value"], h["new_value"])
        for h in await history(client, "1.1")
        if h["field"] == "duration"
    ]
    assert durations == [(3, "5 hours", None), (2, "5 days", "5 hours"), (1, None, "5 days")]

    logs = list((await db.execute(select(ChangeLog).order_by(ChangeLog.id))).scalars())
    assert all(c.old_value is None and c.new_value is None for c in logs)
    assert ("duration", "версия 3") in [(c.field, c.comment) for c in logs]
    assert ("note", "версия 2") in [(c.field, c.comment) for c in logs]
    dump = server_dump(caplog)
    assert "Синт-" not in dump and "Событие" not in dump and "Заметка" not in dump


# --- impact и удаление ветки ----------------------------------------------------------------


async def test_impact_and_delete_branch_keeps_history(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    system = ItSystem(contour="developer", name="ERP")
    db.add(system)
    fm = FmImport(contour="developer", file_name="fm.xlsx")
    db.add(fm)
    await db.flush()
    fm_row = FmRow(import_id=fm.id, n=1)
    db.add(fm_row)
    await db.flush()
    db.add(FmRowProcess(fm_row_id=fm_row.id, process_number="2.1.1", role="owner"))
    db.add(ItSystemFunction(it_system_id=system.id, process_number="2.1.1.1"))
    await db.commit()
    assert (await patch(client, "2.1.1", {"name": "Стройка новая"})).status_code == 200
    r = await client.put(f"{API}/processes/2.1.1/maturity", json={"level": 3}, headers=DEV)
    assert r.status_code == 200, r.text
    r = await client.put(
        f"{API}/processes/2.1.2/it",
        json={"automation": 2, "it_system_ids": [system.id]},
        headers=DEV,
    )
    assert r.status_code == 200, r.text
    r = await client.post(
        f"{API}/processes/2.1/links",
        json={"kind": "normative", "title": "Регламент", "url": "https://example.invalid/d"},
        headers=DEV,
    )
    assert r.status_code == 201, r.text

    await relogin(client, "viewer")  # impact — чтение любой роли
    branch = ["2.1", "2.1.1", "2.1.1.1", "2.1.2"]
    assert await impact(client, "2.1") == {
        "number": "2.1",
        "fingerprint": fingerprint(branch),
        "stages": 0,
        "gate_artifacts": 0,
        "roles": 0,
        "processes": 4,
        "subprocesses": 3,
        "maturity_assessments": 1,
        "it_assessments": 1,
        "it_systems": 1,
        "documents": 1,
        "edits": 1,
        "fm_rows": 1,
        "risks": 0,
        "flows": 0,
        "control_points": 0,
        "conditions": 0,
        "diagrams": 0,
    }
    assert (await impact(client, "2.1.1.1"))["processes"] == 1
    assert (await client.get(f"{API}/processes/9.9/impact", headers=DEV)).status_code == 404
    assert (await delete(client, "2.1", fingerprint(branch))).status_code == 403

    await relogin(client, "admin")
    assert (await delete(client, "2.1", None)).status_code == 422
    # состав ветки другой (тот же размер — тоже) — 409, ничего не удалено
    for stale in (branch[:3], [*branch[:3], "2.1.3"], ["4"]):
        r = await delete(client, "2.1", fingerprint(stale))
        assert r.status_code == 409 and r.headers["cache-control"] == "no-store"
    assert len(await numbers(client)) == 10
    assert (await delete(client, "9.9", fingerprint(["9.9"]))).status_code == 404
    r = await delete(client, "2.1", fingerprint(branch))
    assert r.status_code == 204, r.text
    assert await numbers(client) == ["1", "1.1", "1.1.1", "2", "3", "3.1"]
    assert (await client.get(f"{API}/processes/2.1.1", headers=DEV)).status_code == 404

    # история остаётся по номеру
    for model, number in (
        (ProcessEdit, "2.1.1"),
        (ProcessAssessment, "2.1.1"),
        (ProcessItSystem, "2.1.2"),
        (ProcessLink, "2.1"),
    ):
        count = await db.scalar(select(func.count()).where(model.process_number == number))
        assert count == 1, model
    assert await db.scalar(select(func.count()).select_from(FmRowProcess)) == 1
    logs = list((await db.execute(select(ChangeLog).where(ChangeLog.field == "deleted"))).scalars())
    assert sorted(c.entity_key for c in logs) == ["2.1", "2.1.1", "2.1.1.1", "2.1.2"]
    assert all(c.old_value is None and c.new_value is None for c in logs)

    # номер с историей — не предлагается; с собственной историей (документ 2.1) не вводится
    # вручную (409: история перешла бы к другому процессу); загрузка файла с этим номером
    # возвращает процесс и его историю
    assert (await next_number(client, "2")).json()["number"] == "2.2"
    r = await create(client, {"number": "2.1", "name": "Повторно"})
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == (
        "У номера 2.1 есть история удалённого процесса — выберите другой номер"
    )
    assert "2.1" not in await numbers(client)
    r = await create(client, {"number": "2.2", "name": "Без истории"})  # введённый свободный
    assert r.status_code == 201, r.text
    r = await upload(client, make_process_xlsx(), confirm=True)  # 2.2 нет в файле
    assert r.status_code == 201 and len(r.json()["report"]["new"]) == 4
    assert len((await client.get(f"{API}/processes/2.1/links", headers=DEV)).json()) == 1
    assert (await get_process(client, "2.1.1"))["maturity_level"] == 3
    assert [(h["field"], h["version"]) for h in await history(client, "2.1.1")] == [("name", 1)]


async def test_delete_and_recreate_gap_flag_mc(
    client: httpx.AsyncClient, contour_users: dict[str, Any], caplog: pytest.LogCaptureFixture
) -> None:
    """УК: удаление процесса со связанным риском — «разрыв», создание номера (связь риска —
    не история процесса) снимает пометку; предпросмотр загрузки пометок не меняет."""
    from tests.api.test_risk_linking import card, setup  # noqa: PLC0415
    from tests.fixtures.risk_linking_org import (  # noqa: PLC0415
        PROCESSES_V1,
        PROCESSES_V2,
        make_processes,
    )
    from tests.fixtures.risk_v3_book import PROCESS_KNOWN, PROCESS_MISSING  # noqa: PLC0415

    def gap(c: dict[str, Any]) -> bool:
        return ("processes", "gap") in {(f["field"], f["kind"]) for f in c["flags"]}

    await setup(client)  # mc_admin, перечень mc, оргструктура, книга рисков
    assert (await card(client, "R-02"))["processes"][0]["status"] == "linked"
    assert (await impact(client, PROCESS_KNOWN, MC))["risks"] == 1
    # предпросмотр без процесса: разрыв в отчёте, но не записан
    without = [r for r in PROCESSES_V1 if str(r[0]).rstrip(".") != PROCESS_KNOWN]
    caplog.set_level(logging.INFO)
    caplog.clear()
    r = await preview(client, make_processes(without), MC)
    assert r.status_code == 200, r.text
    gaps = r.json()["report"]["risk_linking"]["process_gaps"]
    assert gaps == [PROCESS_KNOWN, PROCESS_MISSING]
    # досопоставление предпросмотра — в логе с пометкой dry_run (запись откатывается)
    relinks = [x for x in caplog.records if x.getMessage() == "risk_relink"]
    assert [(x.__dict__["contour"], x.__dict__["dry_run"]) for x in relinks] == [("mc", True)]
    r02 = await card(client, "R-02")
    assert r02["processes"][0]["status"] == "linked" and not gap(r02)

    known = (await impact(client, PROCESS_KNOWN, MC))["fingerprint"]
    assert (await delete(client, PROCESS_KNOWN, known, MC)).status_code == 204
    r01, r02 = await card(client, "R-01"), await card(client, "R-02")
    assert r02["processes"][0]["status"] == "gap" and gap(r02)
    assert r01["processes"][0]["status"] == "gap" and gap(r01)  # номера не было в перечне
    # связь риска — внешняя ссылка на номер, не история процесса: номер создаётся вручную,
    # пометка «разрыв» снимается — у удалённого номера и у номера, которого не было
    for number, name in (
        (PROCESS_KNOWN, "Работа с дебиторской задолженностью"),
        (PROCESS_MISSING, "Аварийное обслуживание"),
    ):
        r = await create(client, {"number": number, "name": name}, MC)
        assert r.status_code == 201, r.text
    for code in ("R-01", "R-02"):
        c = await card(client, code)
        assert c["processes"][0]["status"] == "linked" and not gap(c), code
    # загрузка файла — досопоставление без пометки dry_run
    caplog.clear()
    r = await client.post(
        f"{API}/imports/processes",
        files={"file": ("p.xlsx", make_processes(PROCESSES_V2), XLSX)},
        headers=MC,
    )
    assert r.status_code == 201 and r.json()["report"]["removed"] == [], r.text
    relinks = [x for x in caplog.records if x.getMessage() == "risk_relink"]
    assert [x.__dict__["dry_run"] for x in relinks] == [False]
    r02 = await card(client, "R-02")
    assert r02["processes"][0]["status"] == "linked" and not gap(r02)


async def test_branch_by_number_prefix_with_orphans(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Ветка N — N и все номера «N.…», включая процессы без родителя в перечне (2.5.1 без
    2.5): impact, удаление, следующий номер и место нового процесса."""
    await login(client, "admin")
    rows = [["1", "Первый", "Т"], ["2", "Второй", "Т"], ["2.1", "Подпроцесс", "Т"],
            ["2.5.1", "Сирота", "Т"], ["2.5.1.1", "Под сиротой", "Т"], ["3", "Третий", "Т"],
            ["7.1", "Сирота верхнего уровня", "Т"]]  # fmt: skip
    rep = (await upload(client, make_xlsx(list(TITLES.values())[:3], rows))).json()["report"]
    assert [o["number"] for o in rep["orphans"]] == ["2.5.1", "7.1"]

    branch = ["2", "2.1", "2.5.1", "2.5.1.1"]
    got = await impact(client, "2")
    assert (got["processes"], got["subprocesses"]) == (4, 3)
    assert got["fingerprint"] == fingerprint(branch)
    assert (await impact(client, "2.5.1"))["fingerprint"] == fingerprint(["2.5.1", "2.5.1.1"])
    # номер занят, если под его префиксом есть процесс: 2.5 и 7 — заняты
    assert (await next_number(client, "2")).json()["number"] == "2.6"
    assert (await next_number(client)).json()["number"] == "8"
    # место нового процесса — после веток братьев с меньшим номером, включая сироты
    assert (await create(client, {"number": "2.3", "name": "Между"})).status_code == 201
    assert (await create(client, {"parent_number": "2", "name": "После сироты"})).json()[
        "number"
    ] == "2.6"
    assert (await create(client, {"number": "5", "name": "Пятый"})).status_code == 201
    listed = (await client.get(f"{API}/processes", headers=DEV)).json()
    assert [p["number"] for p in listed] == [
        "1", "2", "2.1", "2.3", "2.5.1", "2.5.1.1", "2.6", "3", "5", "7.1",
    ]  # fmt: skip
    assert [p["sort"] for p in listed] == list(range(1, 11))

    # отпечаток прежнего состава ветки — 409; текущий — удаляется вся ветка с сиротами
    assert (await delete(client, "2", fingerprint(branch))).status_code == 409
    current = await impact(client, "2")
    assert current["processes"] == 6
    assert (await delete(client, "2", current["fingerprint"])).status_code == 204
    assert await numbers(client) == ["1", "3", "5", "7.1"]


# --- блокировка -----------------------------------------------------------------------------


async def test_changes_take_contour_lock(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Создание, правка, удаление, загрузка и оценки зрелости и ИТ берут блокировку перечня
    контура (оценка не пишется в процесс, удаляемый в этот момент)."""
    from app.services import it_maturity, maturity, process_editor, process_import  # noqa: PLC0415

    taken: list[str] = []
    real = process_import.contour_lock

    async def spy(session: AsyncSession, contour: str) -> None:
        taken.append(contour)
        await real(session, contour)

    for module in (process_import, process_editor, maturity, it_maturity):
        monkeypatch.setattr(module, "contour_lock", spy)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await create(client, {"parent_number": "3", "name": "Новый"})
    await patch(client, "3.2", {"note": "Заметка"})
    await client.put(f"{API}/processes/3.2/maturity", json={"level": 1}, headers=DEV)
    await client.put(f"{API}/processes/3.2/it", json={"automation": 1, "it_system_ids": []})
    await delete(client, "3.2", fingerprint(["3.2"]))
    await preview(client, make_process_xlsx())
    assert taken == ["developer"] * 7


# --- выгрузка Excel и загрузка обратно ------------------------------------------------------


async def test_export_round_trip_without_changes(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Выгрузка → загрузка без правок: изменений нет — роли с ключом, с устаревшим ключом
    (должности нет в последней оргструктуре) и текстом; защита от формул."""
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    assert (await patch(client, "1.1", {"owner_key": DIR})).status_code == 200
    assert (await patch(client, "2.1", {"manager_key": ENG})).status_code == 200
    r = await patch(
        client,
        "3.1",
        {"duration_value": 3, "duration_unit": "hours", "trigger": '=HYPERLINK("x")'},
    )
    assert r.status_code == 200, r.text
    assert (await patch(client, "2.1.2", {"name": "@SUM(1)", "note": "-1"})).status_code == 200
    # новая оргструктура без «Инженер»: ключ ENG устарел
    await add_org(db, "developer", [("Синт-Петрова Анна Андреевна", "Директор по развитию",
                                     "Дирекция")])  # fmt: skip
    before = {p["number"]: p for p in (await client.get(f"{API}/processes")).json()}

    await relogin(client, "viewer")  # выгрузка — всем ролям (ADR-12)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    r = await client.get(f"{API}/processes/export/xlsx", headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-type"] == XLSX
    name = f"Карта_процессов-{today_local():%d%m%Y}.xlsx"
    assert f"filename*=UTF-8''{quote(name, safe='')}" in r.headers["content-disposition"]
    record = next(x for x in caplog.records if x.getMessage() == "process_export")
    assert (record.__dict__["contour"], record.__dict__["rows"]) == ("developer", 10)
    assert "Синт-" not in server_dump(caplog)

    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == [
        "Бизнес-процессы",
        "Входы и выходы",
        "Контрольные точки",
        "Условия",
        "Роли",
        "Должности",
        "Как заполнять",
    ]
    ws = wb["Бизнес-процессы"]
    rows = list(ws.iter_rows(values_only=True))
    assert list(rows[0]) == [*TITLES.values(), "Условия", "Этапы"]  # спринты 39 и 56
    col = {f: i for i, f in enumerate(TITLES)}
    by = {row[0]: row for row in rows[1:]}
    assert [row[0] for row in rows[1:]] == list(before)  # порядок перечня
    assert by["1.1"][col["owner"]] == DIR_LABEL  # ключ — подпись должности
    assert by["2.1"][col["manager"]] == ENG_LABEL  # устаревший ключ — подпись из ключа
    assert by["1.1"][col["manager"]] == "Синт-Менеджер В.В."  # текст без ключа
    assert by["3.1"][col["duration_value"]] == 3
    assert by["3.1"][col["duration_unit"]] == "часы"
    assert by["1.1"][col["duration_unit"]] is None  # срок не задан — единица пустая
    for number, fld in (("3.1", "trigger"), ("2.1.2", "name"), ("2.1.2", "note")):
        cell = ws.cell(row=list(by).index(number) + 2, column=col[fld] + 1)
        assert cell.data_type == "s" and cell.quotePrefix, (number, fld)
    assert [c.value for c in wb["Должности"]["A"]] == ["Должность — Блок — Департамент", DIR_LABEL]
    rules = {dv.formula1: dv for dv in ws.data_validations.dataValidation}
    units = rules['"календарные дни,рабочие дни,часы"']
    assert units.errorStyle in (None, "stop") and str(units.sqref) == "N2:N511"
    roles = rules["'Должности'!$A$2:$A$2"]
    assert roles.errorStyle == "warning"
    assert {str(r) for r in roles.sqref.ranges} == {"F2:F511", "G2:G511", "H2:H511"}

    await relogin(client, "admin")
    r = await preview(client, r.content)
    assert r.status_code == 200, r.text
    out = ProcessImportResult.model_validate(r.json())
    assert out.id is None and out.dry_run is True
    rep = out.report
    assert (rep.new, rep.removed, rep.changed, rep.unchanged) == ([], [], [], 10)
    assert (rep.warnings, rep.orphans, rep.kept_columns, rep.errors) == ([], [], [], [])
    r = await upload(client, wb_bytes(wb))
    assert r.status_code == 201 and r.json()["report"]["changed"] == []
    assert r.json()["dry_run"] is False and r.json()["id"]
    after = {p["number"]: p for p in (await client.get(f"{API}/processes")).json()}
    assert after == before
    assert after["2.1"]["manager_key"] == ENG and after["1.1"]["owner_key"] == DIR


def wb_bytes(wb: Workbook) -> bytes:
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def test_export_empty_and_without_org(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "viewer")
    r = await client.get(f"{API}/processes/export/xlsx", headers=DEV)
    assert r.status_code == 200
    wb = load_workbook(io.BytesIO(r.content))
    # без оргструктуры — без листа «Должности»; лист связей есть всегда
    assert wb.sheetnames == [
        "Бизнес-процессы",
        "Входы и выходы",
        "Контрольные точки",
        "Условия",
        "Роли",
        "Как заполнять",
    ]
    assert [c.value for c in wb.active[1]] == [*TITLES.values(), "Условия", "Этапы"]


async def test_old_file_keeps_duration_and_trigger(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "1.1", {"duration_value": 10, "duration_unit": "hours", "trigger": "Старт"})
    rep = (await upload(client, make_process_xlsx())).json()["report"]
    assert rep["kept_columns"] == [
        "duration_value",
        "duration_unit",
        "trigger",
        "conditions",
        "stages",
    ]
    assert rep["changed"] == [] and rep["unchanged"] == 10
    p = await get_process(client, "1.1")
    assert (p["duration_value"], p["duration_unit"], p["trigger"]) == (10, "hours", "Старт")
    # нет столбца «Примечание» — примечания сохраняются
    headers = list(TITLES.values())
    rows = [[*r, 7, "рабочие дни", None] for r in ROWS[:10]]
    full = (await upload(client, make_xlsx(headers, rows))).json()["report"]
    assert full["kept_columns"] == ["conditions", "stages"]  # этих столбцов в файле нет
    no_note = [[*r[:11], *r[12:]] for r in rows]
    rep = (await upload(client, make_xlsx(headers[:11] + headers[12:], no_note))).json()["report"]
    assert rep["kept_columns"] == ["note", "conditions", "stages"] and rep["changed"] == []
    assert (await get_process(client, "2.1.1"))["note"] == "Многострочное\nпримечание"


async def test_import_cells_warnings_orphans_unnamed(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await login(client, "admin")
    headers = list(TITLES.values())
    good = [
        ["1.", "Процесс", "Тип", None, None, None, None, None, None, None, "Б", None,
         2, "часы", "Событие"],
        ["1.1.", "Подпроцесс", "Тип", None, None, None, None, None, None, None, "В", None,
         4, "рабочие дни", None],
        ["7.1", "Сирота", "Тип"],
    ]  # fmt: skip
    rep = (await upload(client, make_xlsx(headers, good))).json()["report"]
    assert [n["number"] for n in rep["new"]] == ["1", "1.1", "7.1"]
    assert rep["orphans"] == [{"number": "7.1", "name": "Сирота"}]
    tree = (await client.get(f"{API}/processes/tree")).json()
    assert [n["number"] for n in tree] == ["1", "7.1"]  # без родителя — корень

    bad = [list(r) for r in good]
    bad[1][10] = "x" * 101  # код по карте длиннее столбца
    bad[1][12] = "пять"
    bad[1][13] = "недели"
    bad[0][1] = None  # 1 без названия — процесс не удаляется, ошибка строки
    rep = (await upload(client, make_xlsx(headers, bad))).json()["report"]
    assert rep["warnings"] == [
        {"row": 3, "number": "1.1", "field": "map_code", "error": "Значение длиннее 100 символов"},
        {"row": 3, "number": "1.1", "field": "duration_value",
         "error": "Нормативный срок — число не меньше 0 и не больше 999 999,99"},
        {"row": 3, "number": "1.1", "field": "duration_unit",
         "error": "Единица срока — календарные дни, рабочие дни или часы"},
    ]  # fmt: skip
    assert rep["errors"] == [{"row": 2, "number": "1", "error": "Нет наименования"}]
    assert (
        rep["removed"] == []
        and rep["changed"] == []
        and rep["orphans"] == [{"number": "7.1", "name": "Сирота"}]
    )
    p = await get_process(client, "1.1")
    assert (p["map_code"], p["duration_value"], p["duration_unit"]) == ("В", 4, "workdays")
    assert (await get_process(client, "1"))["trigger"] == "Событие"
    assert await numbers(client) == ["1", "1.1", "7.1"]


async def test_import_roles_by_labels_and_via(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    org = await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    via = await row_id(db, org, "Синт-Сидоров Виктор")
    await patch(client, "2.1", {"owner_key": ENG, "via_person": {"owner": via}})
    assert (await get_process(client, "2.1"))["roles_meta"][0]["via_person"] == "Синт-Сидоров В."

    def rows_with(**cells: str) -> bytes:
        rows = [list(r) for r in ROWS[:10]]
        for number, value in cells.items():
            row = next(r for r in rows if str(r[0]).strip().rstrip(".") == number.replace("_", "."))
            row[5] = value
        return make_process_xlsx(rows)

    # подпись — без учёта регистра и вида тире; должность другая — ключ сменился
    data = rows_with(**{"1_1": "директор по развитию - блок а - дирекция", "2_1": DIR_LABEL,
                        "3_1": "Синт-Никто Н.Н."})  # fmt: skip
    rep = (await upload(client, data)).json()["report"]
    assert [c["number"] for c in rep["changed"]] == ["1.1", "2.1", "3.1"]
    assert {"number": "3.1", "fields": ["owner"]} in rep["roles_text_only"]
    assert "Синт-" not in json.dumps(rep, ensure_ascii=False)
    p = await get_process(client, "1.1")
    assert (p["owner"], p["owner_key"]) == (DIR_TEXT, DIR)
    # ключ сменила загрузка — «выбрано через» прежней правки не показывается
    meta = (await get_process(client, "2.1"))["roles_meta"][0]
    assert (meta["key"], meta["via_person"], meta["via_at"]) == (DIR, None, None)
    # название должности текущего ключа — ключ сохраняется
    rep = (await upload(client, rows_with(**{"1_1": "Директор по развитию"}))).json()["report"]
    assert "1.1" not in [c["number"] for c in rep["changed"]]
    assert (await get_process(client, "1.1"))["owner_key"] == DIR
    # ключ снова тот, что в последней правке, — подпись «выбрано через» возвращается
    await upload(client, rows_with(**{"2_1": ENG_LABEL}))
    assert (await get_process(client, "2.1"))["roles_meta"][0]["via_person"] == "Синт-Сидоров В."


async def test_dry_run_writes_nothing(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "1.1", {"trigger": "Старт"})
    logs_before = await db.scalar(select(func.count()).select_from(ChangeLog))
    rows = [list(r) for r in ROWS[:9]]  # без 3.1
    rows[1][1] = "Новое название"
    r = await preview(client, make_process_xlsx(rows))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["id"] is None and body["dry_run"] is True and body["rows_count"] == 9
    assert body["report"]["removed"] == [{"number": "3.1", "name": "Персонал"}]
    assert body["report"]["changed"] == [
        {"number": "1.1", "name": "Новое название", "fields": ["name"]}
    ]
    assert body["report"]["kept_columns"] == [
        "duration_value",
        "duration_unit",
        "trigger",
        "conditions",
        "stages",
    ]
    # ничего не записано: перечень, история загрузок, журнал
    assert len(await numbers(client)) == 10
    assert (await get_process(client, "1.1"))["name"] == "Стратегическое управление"
    assert len((await client.get(f"{API}/imports/processes")).json()) == 1
    assert await db.scalar(select(func.count()).select_from(ProcessImport)) == 1
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs_before
    # предпросмотр — правка: гостю 403
    await relogin(client, "viewer")
    assert (await preview(client, make_process_xlsx())).status_code == 403


async def test_import_removal_needs_preview_fingerprint(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Удаления загрузкой — только с отпечатком предпросмотра: состав удаляемых изменился
    после предпросмотра (другой пользователь создал процесс) — 409, ничего не записано."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    assert (await preview(client, make_process_xlsx())).json()["removed_fingerprint"] is None
    data = make_process_xlsx([list(r) for r in ROWS[:9]])  # без 3.1
    seen = (await preview(client, data)).json()["removed_fingerprint"]
    assert seen == fingerprint(["3.1"])

    await relogin(client, "calc_user")
    assert (await create(client, {"parent_number": "3", "name": "Новый"})).json()["number"] == "3.2"
    logs_before = await db.scalar(select(func.count()).select_from(ChangeLog))
    for params in ({}, {"confirm_removed": seen}, {"confirm_removed": "0" * 16}):
        r = await client.post(
            f"{API}/imports/processes", params=params, files={"file": ("p.xlsx", data, XLSX)}
        )
        assert r.status_code == 409, (params, r.text)
        assert r.json()["detail"] == (
            "Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — "
            "повторите предпросмотр"
        )
    assert len(await numbers(client)) == 11
    assert await db.scalar(select(func.count()).select_from(ProcessImport)) == 1
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == logs_before

    r = await preview(client, data)
    assert [x["number"] for x in r.json()["report"]["removed"]] == ["3.1", "3.2"]
    fresh = r.json()["removed_fingerprint"]
    assert fresh == fingerprint(["3.1", "3.2"])
    r = await client.post(
        f"{API}/imports/processes",
        params={"confirm_removed": fresh},
        files={"file": ("p.xlsx", data, XLSX)},
    )
    assert r.status_code == 201, r.text
    assert r.json()["removed_fingerprint"] == fresh
    assert "3.1" not in await numbers(client) and "3.2" not in await numbers(client)
    # удалений нет — подтверждение не нужно, переданное значение не мешает
    r = await client.post(
        f"{API}/imports/processes",
        params={"confirm_removed": seen},
        files={"file": ("p.xlsx", data, XLSX)},
    )
    assert r.status_code == 201 and r.json()["report"]["removed"] == []


# --- проверка ввода и гигиена ответов (ревью спринта 33) ----------------------------------


async def test_root_long_name_needs_kind(client: httpx.AsyncClient, users: dict[str, str]):
    """Тип верхнего уровня по умолчанию — название; название длиннее 200 — тип обязателен."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    long = "Д" * 201
    r = await create(client, {"name": long})
    assert r.status_code == 422
    assert r.json()["detail"] == "Тип верхнего уровня — до 200 символов: укажите тип"
    r = await create(client, {"name": "Д" * 200})
    assert r.status_code == 201 and r.json()["kind"] == "Д" * 200
    r = await create(client, {"name": long, "kind": "Свой тип"})
    assert r.status_code == 201 and r.json()["kind"] == "Свой тип"
    r = await create(client, {"parent_number": "1", "name": long})  # подпроцесс — тип родителя
    assert r.status_code == 201 and r.json()["kind"] == MGMT


async def test_path_number_validated(client: httpx.AsyncClient, users: dict[str, str]):
    """№ БП в пути — как в загрузке и создании: ASCII-цифры без ведущих нулей, до 50."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    detail = "Некорректный № БП: цифры через точку, например 1.2.3"
    for bad in ("１", "1.01", "1." * 25 + "1"):
        for method, tail, kw in (
            ("GET", "", {}),
            ("PATCH", "", {"json": {"note": "x"}}),
            ("DELETE", "", {"params": {"expected": fingerprint([bad])}}),
            ("GET", "/impact", {}),
            ("GET", "/history", {}),
            ("GET", "/positions", {}),
            ("GET", "/links", {}),
            ("PUT", "/maturity", {"json": {"level": 1}}),
        ):
            r = await client.request(method, f"{API}/processes/{bad}{tail}", headers=DEV, **kw)
            assert r.status_code == 422, (bad, method, tail, r.text)
            assert r.json()["detail"] == detail
    assert (await client.get(f"{API}/processes/1.1.", headers=DEV)).status_code == 200
    assert (await client.get(f"{API}/processes/9.9", headers=DEV)).status_code == 404


async def test_process_imports_no_store_and_report_numbers(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Ответы /imports/processes (отчёт с названиями процессов) — no-store, включая ошибки;
    в errors[] номер — только корректный № БП."""
    await login(client, "admin")
    rows = [["１", "Полноширинный"], ["1.01", "Ведущий ноль"], ["1", "Процесс"], ["1", "Повтор"]]
    data = make_xlsx(list(TITLES.values())[:2], rows)
    errors = [
        {"row": 2, "number": None, "error": "Некорректный № БП"},
        {"row": 3, "number": None, "error": "Некорректный № БП"},
        {"row": 5, "number": "1", "error": "Повтор № БП"},
    ]
    for r in (await preview(client, data), await upload(client, data)):
        assert r.status_code in (200, 201), r.text
        assert r.headers["cache-control"] == "no-store"
        assert r.json()["report"]["errors"] == errors
    r = await client.get(f"{API}/imports/processes", headers=DEV)
    assert r.headers["cache-control"] == "no-store"
    assert r.json()[0]["report"]["errors"] == errors
    r = await upload(client, make_xlsx(list(TITLES.values())[:2], [["2", "Другой"]]))
    assert r.status_code == 409 and r.headers["cache-control"] == "no-store"
    await relogin(client, "viewer")
    r = await preview(client, data)
    assert r.status_code == 403 and r.headers["cache-control"] == "no-store"


async def test_text_normalized_like_round_trip(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Тексты правки и создания — как после выгрузки и загрузки: неразрывный пробел, CRLF/CR,
    символы, недопустимые в XML; выгрузка → предпросмотр загрузки — изменений нет."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    dirty = "Старт\xa0процесса\r\nшаг\x0b 2\rшаг 3"
    r = await patch(
        client, "1.1", {"trigger": dirty, "note": "примечание\xa0\x0b", "name": "Новое\r\nназвание"}
    )
    assert r.status_code == 200, r.text
    p = r.json()
    assert (p["trigger"], p["note"], p["name"]) == (
        "Старт процесса\nшаг 2\nшаг 3",
        "примечание",
        "Новое название",
    )
    by = {h["field"]: h for h in await history(client, "1.1")}
    assert by["trigger"]["new_value"] == "Старт процесса\nшаг 2\nшаг 3"
    body = {"parent_number": "3", "name": "Подбор\x0b", "direction": "a\r\nb"}
    r = await create(client, {**body, "responsible_unit": "\xa0HR\x0c"})
    assert r.status_code == 201, r.text
    assert (r.json()["name"], r.json()["direction"], r.json()["responsible_unit"]) == (
        "Подбор",
        "a\nb",
        "HR",
    )

    exported = await client.get(f"{API}/processes/export/xlsx", headers=DEV)
    assert exported.status_code == 200
    r = await preview(client, exported.content)
    rep = r.json()["report"]
    assert (rep["new"], rep["removed"], rep["changed"], rep["warnings"]) == ([], [], [], [])
    assert rep["unchanged"] == 11


async def test_unit_column_without_duration_column(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Файл со столбцом «Единица срока» без «Нормативный срок исполнения»: срок процесса
    сохраняется, единица — из файла (срока нет — единица по умолчанию)."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "1.1", {"duration_value": 10, "duration_unit": "hours"})
    headers = [t for f, t in TITLES.items() if f != "duration_value"]
    rows = [[*r, "рабочие дни" if str(r[0]).startswith(("1.1.", "2.")) else None, None]
            for r in ROWS[:10]]  # fmt: skip
    rep = (await upload(client, make_xlsx(headers, rows))).json()["report"]
    assert (
        rep["kept_columns"] == ["duration_value", "conditions", "stages"] and rep["warnings"] == []
    )
    assert rep["changed"] == [
        {"number": "1.1", "name": "Стратегическое управление", "fields": ["duration_unit"]}
    ]
    p = await get_process(client, "1.1")
    assert (p["duration_value"], p["duration_unit"]) == (10, "workdays")
    p = await get_process(client, "2")
    assert (p["duration_value"], p["duration_unit"]) == (None, "days")


async def test_risk_flags_wait_for_process_lock(
    client: httpx.AsyncClient, contour_users: dict[str, Any], engine: AsyncEngine
) -> None:
    """УК: связи процессов риска, досопоставление по запросу и после загрузки оргструктуры
    пересчитывают пометки «разрыв» под блокировкой перечня процессов контура (как создание
    и удаление процессов); повторная блокировка в той же транзакции не ждёт."""
    from tests.api.test_risk_linking import RISK, org, setup  # noqa: PLC0415
    from tests.fixtures.risk_linking_org import make_org  # noqa: PLC0415

    await setup(client)

    async with async_sessionmaker(engine)() as s:
        await asyncio.wait_for(contour_lock(s, "mc"), 5)
        await asyncio.wait_for(contour_lock(s, "mc"), 5)  # реентерабельна в своей транзакции
        await s.rollback()

    async def blocked(call: Any) -> Any:
        async with engine.connect() as conn:  # другой сеанс держит блокировку перечня mc
            await conn.execute(select(func.pg_advisory_xact_lock(func.hashtext("process:mc"))))
            task = asyncio.create_task(call)
            await asyncio.sleep(0.5)
            assert not task.done()
            await conn.rollback()
        return await asyncio.wait_for(task, 30)

    r = await blocked(
        client.put(f"{RISK}/risks/R-05/processes", json={"numbers": ["1.1"]}, headers=MC)
    )
    assert r.status_code == 200, r.text
    r = await blocked(client.post(f"{RISK}/linking/relink", headers=MC))
    assert r.status_code == 200, r.text
    imp = await blocked(org(client, make_org(), today_local()))
    assert imp.report.risk_linking is not None


# --- миграция ------------------------------------------------------------------------------


async def test_migration_0028_up_down_up(db: AsyncSession) -> None:
    insert_process = text(
        "INSERT INTO processes (contour, number, depth, sort, name, duration_value, "
        "duration_unit, trigger) VALUES ('developer', :n, 1, 1, 'Процесс', :v, :u, 'Событие')"
    )
    insert_edit = text(
        "INSERT INTO process_edit (contour, process_number, field, version) "
        "VALUES ('developer', '1', :f, 1)"
    )

    async def columns() -> set[str]:
        found = await db.execute(
            text("SELECT column_name FROM information_schema.columns WHERE table_name='processes'")
        )
        await db.commit()
        return set(found.scalars()) & {"duration_value", "duration_unit", "trigger"}

    try:
        await db.execute(insert_process, {"n": "1", "v": 1.5, "u": "hours"})
        for f in ("name", "duration", "trigger", "map_code"):
            await db.execute(insert_edit, {"f": f})
        await db.commit()
        for bad in ({"n": "2", "v": -1, "u": "days"}, {"n": "3", "v": 1, "u": "weeks"}):
            with pytest.raises(IntegrityError):
                await db.execute(insert_process, bad)
            await db.rollback()
        with pytest.raises(IntegrityError):
            await db.execute(insert_edit, {"f": "kind"})
        await db.rollback()
        default = await db.scalar(
            text(
                "INSERT INTO processes (contour, number, depth, sort, name) "
                "VALUES ('developer', '4', 1, 2, 'П') RETURNING duration_unit"
            )
        )
        await db.commit()
        assert default == "days"

        alembic("downgrade", "0027")
        assert await columns() == set()
        fields = await db.execute(text("SELECT field FROM process_edit"))
        assert list(fields.scalars()) == ["name"]  # версии новых полей удалены
        await db.commit()
        with pytest.raises(IntegrityError):
            await db.execute(insert_edit, {"f": "trigger"})
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await columns() == {"duration_value", "duration_unit", "trigger"}
