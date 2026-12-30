"""Контрольные точки процессной модели (спринт 38, ADR-28): справочник /process-model/
control-points (создание, правка, удаление с подтверждением), точки процесса (PUT замены),
GET /process-model, блок точек в окне должности, сводка влияния и номер с уцелевшими
привязками, лист Excel «Контрольные точки» (выгрузка, загрузка, отпечаток удалений), изоляция
контуров, роли, утечки свободных текстов, ограничения БД, миграция 0030.

Названия, описания и примечания — только синтетика «Синт-…»."""

import json
import logging
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from openpyxl import Workbook
from openpyxl.utils import get_column_letter
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.schemas import (
    ControlPointOut,
    PositionDetail,
    ProcessImportOut,
    ProcessImportResult,
    ProcessModelOut,
    ProcessPointOut,
)
from app.db.base import Base
from app.db.models import (
    ChangeLog,
    ControlPoint,
    OrgImport,
    OrgRow,
    Position,
    ProcessControlPoint,
    ProcessImport,
)
from app.services import control_points
from app.services.control_points import SHEET, TITLES, name_key
from app.services.process_import import fingerprint, removal_fingerprint
from app.services.seed import load_seed
from tests.api.test_process_edit import (
    DEV,
    DIR_TEXT,
    ENG_TEXT,
    MC,
    ORG,
    VAC,
    VAC_TEXT,
    add_org,
    get_process,
    patch,
    relogin,
)
from tests.api.test_process_editor import create, delete, impact, next_number, server_dump, wb_bytes
from tests.api.test_process_flows import export, send, setup
from tests.api.test_risk_migration import alembic
from tests.conftest import SEED_DIR
from tests.fixtures.process_forms import HEADERS, ROWS, make_process_xlsx

API = "/api/v1"
POINTS = f"{API}/process-model/control-points"
REMOVED_409 = (
    "Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — "
    "повторите предпросмотр"
)
MILESTONE = "Синт-веха"
CONTROL = "Синт-контроль"
DECISION = "=СИНТ(1)"  # защита от формул при выгрузке
DESCRIPTION = "Синт-описание\nвторая строка"
NOTE = "Синт-примечание"
# синтетическая оргструктура test_process_edit.ORG: ключ «департамент||должность»
DIR = "Дирекция||Директор по развитию"
ENG = "Стройка||Инженер"
DIR_LABEL = "Директор по развитию — Блок А — Дирекция"
ENG_LABEL = "Инженер — Руководство департамента — Стройка"


async def add(
    client: httpx.AsyncClient, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(POINTS, json=body, headers=headers)


async def add_ok(
    client: httpx.AsyncClient, headers: dict[str, str] = DEV, **body: Any
) -> dict[str, Any]:
    r = await add(client, body, headers)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return ControlPointOut.model_validate(r.json()).model_dump()


async def edit(
    client: httpx.AsyncClient, point_id: int, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{POINTS}/{point_id}", json=body, headers=headers)


async def remove(
    client: httpx.AsyncClient,
    point_id: int,
    confirm: bool | None = None,
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    params = {} if confirm is None else {"confirm": str(confirm).lower()}
    return await client.delete(f"{POINTS}/{point_id}", params=params, headers=headers)


async def put(
    client: httpx.AsyncClient,
    number: str,
    items: list[dict[str, Any]],
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    return await client.put(
        f"{API}/process-model/processes/{number}/control-points",
        json={"items": items},
        headers=headers,
    )


async def put_ok(
    client: httpx.AsyncClient, number: str, items: list[dict[str, Any]], **kw: Any
) -> list[dict[str, Any]]:
    r = await put(client, number, items, **kw)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return [ProcessPointOut.model_validate(x).model_dump() for x in r.json()]


async def model(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, Any]:
    r = await client.get(f"{API}/process-model", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessModelOut.model_validate(r.json()).model_dump()


async def links(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> list[dict[str, Any]]:
    return list((await model(client, headers))["process_points"])


async def dictionary(
    client: httpx.AsyncClient, headers: dict[str, str] = DEV
) -> list[dict[str, Any]]:
    return list((await model(client, headers))["control_points"])


async def journal(db: AsyncSession) -> list[tuple[Any, ...]]:
    rows = await db.execute(select(ChangeLog).order_by(ChangeLog.id))
    return [
        (c.entity, c.entity_key, c.field, c.old_value, c.new_value, c.comment)
        for c in rows.scalars()
    ]


async def count(db: AsyncSession, model_: Any) -> int:
    return int(await db.scalar(select(func.count()).select_from(model_)) or 0)


# --- справочник -----------------------------------------------------------------------------


async def test_dictionary_crud_roles_journal_and_logs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    assert (await model(client))["control_points"] == []
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    a = await add_ok(client, name=f"  {MILESTONE}  ", kind="milestone", description=DESCRIPTION)
    assert a == {
        "id": a["id"],
        "name": MILESTONE,
        "kind": "milestone",
        "description": DESCRIPTION,
        "sort": 1,
        "uses": 0,
    }
    b = await add_ok(client, name=CONTROL, kind="control")
    assert (b["description"], b["sort"]) == (None, 2)
    # многострочное название — в одну строку
    c = await add_ok(client, name="Синт-\nрешение", kind="decision", description="  ")
    assert (c["name"], c["description"], c["sort"]) == ("Синт- решение", None, 3)
    assert [p["id"] for p in await dictionary(client)] == [a["id"], b["id"], c["id"]]

    # то же название без учёта регистра и пробелов — 409
    for name in (MILESTONE.upper(), " Синт-веха ", "СИНТ-ВЕХА"):
        r = await add(client, {"name": name, "kind": "control"})
        assert r.status_code == 409, name
        assert r.json()["detail"] == "Такая контрольная точка уже есть"
    for body in (
        {"name": "", "kind": "control"},
        {"name": "   ", "kind": "control"},
        {"name": "я" * 201, "kind": "control"},
        {"name": "Синт-икс", "kind": "nope"},
        {"name": "Синт-икс"},
        {"name": "Синт-икс", "kind": "control", "description": "я" * 2001},
        {"name": "Синт-икс", "kind": "control", "sort": 5},
    ):
        assert (await add(client, body)).status_code == 422, body
    assert (await add(client, {"name": "я" * 200, "kind": "control"})).status_code == 201

    # правка: переданные поля; null у описания — очистить
    r = await edit(client, a["id"], {"name": "Синт-веха 2", "description": None})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert ControlPointOut.model_validate(r.json()).model_dump() == {
        **a,
        "name": "Синт-веха 2",
        "description": None,
    }
    r = await edit(client, a["id"], {"name": "СИНТ-ВЕХА 2", "kind": "decision"})  # регистр
    assert r.status_code == 200 and (r.json()["name"], r.json()["kind"]) == (
        "СИНТ-ВЕХА 2",
        "decision",
    )
    logs_before = await count(db, ChangeLog)
    assert (await edit(client, a["id"], {"name": "СИНТ-ВЕХА 2"})).status_code == 200
    assert (await edit(client, a["id"], {})).status_code == 200
    assert await count(db, ChangeLog) == logs_before  # без изменений — без записи
    r = await edit(client, a["id"], {"name": f"  {CONTROL.lower()} "})
    assert r.status_code == 409 and r.json()["detail"] == "Такая контрольная точка уже есть"
    for body in ({"name": None}, {"kind": None}, {"kind": "nope"}, {"name": ""}, {"x": 1}):
        assert (await edit(client, a["id"], body)).status_code == 422, body
    r = await edit(client, 999999, {"kind": "control"})
    assert r.status_code == 404 and r.json()["detail"] == "Контрольная точка не найдена"

    # гость читает, не правит; пользователь правит
    await relogin(client, "viewer")
    assert len(await dictionary(client)) == 4
    assert (await add(client, {"name": "Синт-гость", "kind": "control"})).status_code == 403
    assert (await edit(client, a["id"], {"kind": "control"})).status_code == 403
    assert (await remove(client, a["id"])).status_code == 403
    assert (await remove(client, a["id"], confirm=True)).status_code == 403
    assert (await put(client, "2.1", [])).status_code == 403
    await relogin(client, "calc_user")
    assert (await edit(client, b["id"], {"description": "Синт"})).status_code == 200
    r = await remove(client, c["id"])
    assert r.status_code == 204 and r.headers["cache-control"] == "no-store"
    assert (await remove(client, c["id"])).status_code == 404
    d = await add_ok(client, name="Синт-новая", kind="milestone")
    assert d["sort"] == 5  # после наибольшего sort контура

    # журнал: сущность, действие, id и коды полей — без названий и описаний
    rows = await journal(db)
    expected = [
        ("control_point", str(a["id"]), "created", None, None, None),
        ("control_point", str(b["id"]), "created", None, None, None),
        ("control_point", str(c["id"]), "created", None, None, None),
        ("control_point", rows[3][1], "created", None, None, None),  # «я» × 200
        ("control_point", str(a["id"]), "updated", None, None, "поля: name, description"),
        ("control_point", str(a["id"]), "updated", None, None, "поля: name, kind"),
        ("control_point", str(b["id"]), "updated", None, None, "поля: description"),
        ("control_point", str(c["id"]), "deleted", None, None, None),
        ("control_point", str(d["id"]), "created", None, None, None),
    ]
    assert rows == expected
    dump = server_dump(caplog)
    assert "control_point_created" in dump and "control_point_deleted" in dump
    assert "Синт" not in dump and "СИНТ" not in dump and "синт" not in dump


async def test_delete_with_links_needs_confirmation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    b = await add_ok(client, name=CONTROL, kind="control")
    await put_ok(client, "2.1", [{"control_point_id": a["id"]}, {"control_point_id": b["id"]}])
    await put_ok(client, "3.1", [{"control_point_id": a["id"]}])
    assert {p["id"]: p["uses"] for p in await dictionary(client)} == {a["id"]: 2, b["id"]: 1}

    for confirm in (None, False):
        r = await remove(client, a["id"], confirm=confirm)
        assert r.status_code == 409, r.text
        assert r.headers["cache-control"] == "no-store"
        body = r.json()
        assert body["detail"] == "Точка привязана к процессам: 2"
        assert body["uses"] == 2
    assert await count(db, ProcessControlPoint) == 3
    logs_before = len(await journal(db))
    r = await remove(client, a["id"], confirm=True)
    assert r.status_code == 204, r.text
    # у каждого затронутого процесса — запись, как у PUT, снявшего точку: только счётчики
    assert (await journal(db))[logs_before:] == [
        ("control_point", str(a["id"]), "deleted", None, None, "привязок: 2"),
        ("process", "2.1", "control_point", None, None, "контрольные точки: +0 −1"),
        ("process", "3.1", "control_point", None, None, "контрольные точки: +0 −1"),
    ]
    assert [(x["process_number"], x["control_point_id"]) for x in await links(client)] == [
        ("2.1", b["id"])
    ]
    assert [p["id"] for p in await dictionary(client)] == [b["id"]]
    # без привязок — без подтверждения; подтверждение без привязок не мешает
    c = await add_ok(client, name="Синт-без привязок", kind="decision")
    assert (await remove(client, c["id"])).status_code == 204
    assert (await remove(client, b["id"], confirm=True)).status_code == 204
    assert await count(db, ProcessControlPoint) == 0
    rows = await journal(db)
    deleted = [r for r in rows if r[2] == "deleted"]
    assert [(r[1], r[5]) for r in deleted] == [
        (str(a["id"]), "привязок: 2"),
        (str(c["id"]), None),
        (str(b["id"]), "привязок: 1"),
    ]
    assert [r for r in rows if r[0] == "process"] == [
        ("process", "2.1", "control_point", None, None, "контрольные точки: +2 −0"),
        ("process", "3.1", "control_point", None, None, "контрольные точки: +1 −0"),
        ("process", "2.1", "control_point", None, None, "контрольные точки: +0 −1"),
        ("process", "3.1", "control_point", None, None, "контрольные точки: +0 −1"),
        ("process", "2.1", "control_point", None, None, "контрольные точки: +0 −1"),
    ]
    assert "синт" not in json.dumps(rows, ensure_ascii=False).casefold()


# --- точки процесса -------------------------------------------------------------------------


async def test_process_points_replace(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", ORG)
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    b = await add_ok(client, name=CONTROL, kind="control")
    c = await add_ok(client, name="Синт-решение", kind="decision")
    logs_before = await count(db, ChangeLog)

    got = await put_ok(
        client,
        "2.1.",  # номер нормализуется
        [
            {"control_point_id": b["id"], "responsible_key": DIR, "note": f"  {NOTE}  "},
            {"control_point_id": a["id"], "responsible_key": None},
            {"control_point_id": c["id"]},
        ],
    )
    assert [{k: v for k, v in x.items() if k != "id"} for x in got] == [
        {
            "process_number": "2.1",
            "control_point_id": b["id"],
            "responsible_key": DIR,
            "responsible": DIR_LABEL,
            "responsible_text": DIR_TEXT,
            "note": NOTE,
            "sort": 1,
            "process_missing": False,
        },
        {
            "process_number": "2.1",
            "control_point_id": a["id"],
            "responsible_key": None,
            "responsible": None,
            "responsible_text": None,
            "note": None,
            "sort": 2,
            "process_missing": False,
        },
        {
            "process_number": "2.1",
            "control_point_id": c["id"],
            "responsible_key": None,
            "responsible": None,
            "responsible_text": None,
            "note": None,
            "sort": 3,
            "process_missing": False,
        },
    ]
    first = {x["control_point_id"]: x["id"] for x in got}
    # замена: порядок, новый ответственный, одна точка ушла, точка добавлена — id сохраняются
    got = await put_ok(
        client,
        "2.1",
        [
            {"control_point_id": a["id"], "responsible_key": ENG},
            {"control_point_id": b["id"], "responsible_key": DIR, "note": NOTE},
        ],
    )
    assert [(x["id"], x["control_point_id"], x["responsible"], x["sort"]) for x in got] == [
        (first[a["id"]], a["id"], ENG_LABEL, 1),
        (first[b["id"]], b["id"], DIR_LABEL, 2),
    ]
    await put_ok(client, "1.1", [{"control_point_id": c["id"]}])
    await put_ok(client, "1.1.1", [{"control_point_id": c["id"]}, {"control_point_id": a["id"]}])
    # GET /process-model: точки — порядок номеров, затем sort
    listed = await links(client)
    assert [(x["process_number"], x["control_point_id"]) for x in listed] == [
        ("1.1", c["id"]),
        ("1.1.1", c["id"]),
        ("1.1.1", a["id"]),
        ("2.1", a["id"]),
        ("2.1", b["id"]),
    ]
    assert {p["id"]: p["uses"] for p in await dictionary(client)} == {
        a["id"]: 2,
        b["id"]: 1,
        c["id"]: 2,
    }
    # без изменений — без записи; пустой список — все точки процесса уходят
    same = await put_ok(
        client,
        "2.1",
        [
            {"control_point_id": a["id"], "responsible_key": ENG},
            {"control_point_id": b["id"], "responsible_key": DIR, "note": NOTE},
        ],
    )
    assert same == got
    assert await put_ok(client, "1.1", []) == []
    rows = [r for r in await journal(db)][logs_before:]
    assert rows == [
        ("process", "2.1", "control_point", None, None, "контрольные точки: +3 −0"),
        ("process", "2.1", "control_point", None, None, "контрольные точки: +0 −1, изменено 2"),
        ("process", "1.1", "control_point", None, None, "контрольные точки: +1 −0"),
        ("process", "1.1.1", "control_point", None, None, "контрольные точки: +2 −0"),
        ("process", "1.1", "control_point", None, None, "контрольные точки: +0 −1"),
    ]

    # проверки
    async def fails(number: str, items: list[dict[str, Any]], status: int, detail: str) -> None:
        r = await put(client, number, items)
        assert r.status_code == status, r.text
        assert r.headers["cache-control"] == "no-store"
        assert r.json()["detail"] == detail

    one = [{"control_point_id": a["id"]}]
    await fails("2.9", one, 422, "Процесс 2.9 не найден в перечне")
    await fails("2", one, 422, "Тип процессов не может иметь контрольных точек")
    await fails("2", [], 422, "Тип процессов не может иметь контрольных точек")
    await fails("2.1", [*one, *one], 422, "Точка указана дважды")
    await fails("2.1", [{"control_point_id": 999999}], 404, "Контрольная точка не найдена")
    unknown = [{"control_point_id": a["id"], "responsible_key": "Синт|нет|должности"}]
    await fails("2.1", unknown, 422, "Должность не найдена в оргструктуре")
    for body in (
        {"items": [{"control_point_id": a["id"], "responsible_key": ""}]},
        {"items": [{"control_point_id": a["id"], "note": "я" * 2001}]},
        {"items": [{"control_point_id": "1"}]},
        {"items": [{"control_point_id": 0}]},
        {"items": [{"control_point_id": a["id"], "extra": 1}]},
        {"items": [{"control_point_id": a["id"]}] * 51},
        {},
    ):
        r = await client.put(
            f"{API}/process-model/processes/2.1/control-points", json=body, headers=DEV
        )
        assert r.status_code == 422, body
    r = await put(client, "2.x", one)
    assert r.status_code == 422
    assert r.json()["detail"] == "Некорректный № БП: цифры через точку, например 1.2.3"
    assert len(await links(client)) == 4  # ничего не изменено

    # ключ, уже сохранённый у привязки, не перепроверяется: должность ушла из оргструктуры
    await add_org(db, "developer", [p for p in ORG if p[1] != "Инженер"])
    kept = await put_ok(
        client,
        "2.1",
        [
            {"control_point_id": b["id"], "responsible_key": DIR, "note": NOTE},
            {"control_point_id": a["id"], "responsible_key": ENG},
        ],
    )
    assert [(x["responsible_key"], x["responsible"], x["responsible_text"]) for x in kept] == [
        (DIR, DIR_LABEL, DIR_TEXT),
        (ENG, None, None),  # подписи нет: должности нет в текущей оргструктуре
    ]
    await fails(
        "1.1",
        [{"control_point_id": a["id"], "responsible_key": ENG}],
        422,
        "Должность не найдена в оргструктуре",
    )


async def test_responsible_text_with_names(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """responsible_text — как владелец в перечне (ADR-27): «Должность — Фамилия И.О.»,
    вакансия — «Должность — вакансия»; в PUT и GET /process-model всем ролям, не в логах
    и не в change_log."""
    await add_org(db, "developer", ORG)
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    b = await add_ok(client, name=CONTROL, kind="control")
    c = await add_ok(client, name="Синт-решение", kind="decision")
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    got = await put_ok(
        client,
        "2.1",
        [
            {"control_point_id": a["id"], "responsible_key": ENG},
            {"control_point_id": b["id"], "responsible_key": VAC},
            {"control_point_id": c["id"]},
        ],
    )
    expected = [ENG_TEXT, VAC_TEXT, None]
    assert [x["responsible_text"] for x in got] == expected
    assert "Синт-Орлов Б.Б." in ENG_TEXT
    await relogin(client, "viewer")
    assert [x["responsible_text"] for x in await links(client)] == expected
    assert "Синт" not in server_dump(caplog)
    assert "Синт" not in json.dumps(await journal(db), ensure_ascii=False)


async def test_contour_isolation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    dev = await add_ok(client, name=MILESTONE, kind="milestone")
    mc = await add_ok(client, MC, name=MILESTONE, kind="control")  # то же название — другой контур
    assert mc["sort"] == 1
    await put_ok(client, "2.1", [{"control_point_id": dev["id"]}])
    await put_ok(client, "3.1", [{"control_point_id": mc["id"]}], headers=MC)
    assert [p["id"] for p in await dictionary(client)] == [dev["id"]]
    assert [p["id"] for p in await dictionary(client, MC)] == [mc["id"]]
    assert [x["process_number"] for x in await links(client)] == ["2.1"]
    assert [x["process_number"] for x in await links(client, MC)] == ["3.1"]

    # чужой id — 404 во всех эндпоинтах, ничего не тронуто
    assert (await edit(client, mc["id"], {"kind": "decision"})).status_code == 404
    assert (await remove(client, mc["id"])).status_code == 404
    assert (await remove(client, mc["id"], confirm=True)).status_code == 404
    r = await put(client, "3.1", [{"control_point_id": mc["id"]}])
    assert r.status_code == 404 and r.json()["detail"] == "Контрольная точка не найдена"
    assert (await edit(client, dev["id"], {"kind": "decision"}, MC)).status_code == 404
    assert (await put(client, "2.1", [{"control_point_id": dev["id"]}], MC)).status_code == 404
    assert await dictionary(client, MC) == [{**mc, "uses": 1}]
    assert (await impact(client, "3.1", MC))["control_points"] == 1
    assert (await impact(client, "3.1"))["control_points"] == 0

    # пользователь одного контура: чужой контур закрыт
    await relogin(client, "calc_user")
    assert (await client.get(f"{API}/process-model", headers=MC)).status_code == 403
    assert (await add(client, {"name": CONTROL, "kind": "control"}, MC)).status_code == 403
    assert (await remove(client, mc["id"], True, MC)).status_code == 403
    assert (await put(client, "3.1", [], MC)).status_code == 403
    assert (await remove(client, mc["id"], True)).status_code == 404
    assert await count(db, ControlPoint) == 2 and await count(db, ProcessControlPoint) == 2
    await client.post(f"{API}/auth/logout")
    r = await client.put(
        f"{API}/process-model/processes/2.1/control-points", json={"items": []}, headers=DEV
    )
    assert r.status_code == 401


async def test_foreign_contour_link_is_ignored(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Защита в глубину (ADR-08): привязка другого контура к точке контура (в обход API)
    не считается в uses, не попадает в журнал удаления и в окно должности другого контура."""
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    await put_ok(client, "2.1", [{"control_point_id": a["id"]}])
    db.add(
        ProcessControlPoint(
            contour="mc", process_number="3.1", control_point_id=a["id"], responsible_key=CEO
        )
    )
    await db.commit()
    r = await edit(client, a["id"], {"kind": "control"})
    assert r.status_code == 200 and r.json()["uses"] == 1
    r = await remove(client, a["id"])
    assert r.status_code == 409 and r.json()["uses"] == 1
    assert await control_points.position_points(db, "mc", CEO) == []
    logs_before = len(await journal(db))
    assert (await remove(client, a["id"], confirm=True)).status_code == 204
    assert [r[:3] for r in (await journal(db))[logs_before:]] == [
        ("control_point", str(a["id"]), "deleted"),
        ("process", "2.1", "control_point"),
    ]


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

    monkeypatch.setattr(control_points, "contour_lock", spy)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    assert (await edit(client, a["id"], {"kind": "control"})).status_code == 200
    await put_ok(client, "2.1", [{"control_point_id": a["id"]}])
    assert (await remove(client, a["id"], confirm=True)).status_code == 204
    await model(client)  # чтение блокировку не берёт
    assert taken == ["developer"] * 4


# --- окно должности -------------------------------------------------------------------------

STRATEGY = "Стратегическое управление"
CEO = "Акционер|Руководство|CEO"  # должности seed (справочник positions)
OTHER = "Управление делами акционера|Отдел развития и инвестиций|Инвестиционный менеджер"


async def test_position_detail_block(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await load_seed(db, Path(SEED_DIR))
    imp = OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=2)
    db.add(imp)
    await db.flush()
    for n, (key, fio) in enumerate(((CEO, "Синт-Глава А.А."), (OTHER, "Синт-Зам Б.Б.")), 1):
        department, block, position = key.split("|")
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=department,
                block=block,
                position_raw=position,
                position_norm=position,
                key=key,
                fio=fio,
            )
        )
    await db.commit()
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    b = await add_ok(client, name=CONTROL, kind="control")
    c = await add_ok(client, name="Синт-решение", kind="decision")
    assert (await patch(client, "1.1", {"owner_key": CEO})).status_code == 200
    assert (await patch(client, "3.1", {"owner_key": OTHER})).status_code == 200
    # 1.1 — владелец CEO: a без ответственного (как владелец), b у другой должности (нет),
    # c с ответственным CEO; 2.1 — CEO ответственный; 3.1 — владелец другой (нет)
    await put_ok(
        client,
        "1.1",
        [
            {"control_point_id": c["id"], "responsible_key": CEO},
            {"control_point_id": a["id"]},
            {"control_point_id": b["id"], "responsible_key": OTHER},
        ],
    )
    await put_ok(client, "2.1.1.1", [{"control_point_id": b["id"], "responsible_key": CEO}])
    await put_ok(client, "2.1", [{"control_point_id": a["id"], "responsible_key": CEO}])
    await put_ok(client, "3.1", [{"control_point_id": c["id"]}])

    await relogin(client, "viewer")
    r = await client.get(f"{API}/positions/{CEO}", headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    detail = PositionDetail.model_validate(r.json())
    expected = [
        ("1.1", STRATEGY, "А", c["id"], "Синт-решение", "decision", "responsible"),
        ("1.1", STRATEGY, "А", a["id"], MILESTONE, "milestone", "owner"),
        ("2.1", "Девелопмент", "Д", a["id"], MILESTONE, "milestone", "responsible"),
        ("2.1.1.1", "Подпроцесс", "Д.9*", b["id"], CONTROL, "control", "responsible"),
    ]  # fmt: skip
    fields = ("process_number", "process_name", "map_code", "control_point_id", "name", "kind")
    got = [(*(getattr(x, f) for f in fields), x.via) for x in detail.control_points]
    assert got == expected
    # «разрыв»: процесс удалён — точка с ответственным остаётся, названия процесса нет
    await relogin(client, "admin")
    assert (await delete(client, "2.1.1.1", fingerprint(["2.1.1.1"]))).status_code == 204
    detail = PositionDetail.model_validate(
        (await client.get(f"{API}/positions/{CEO}", headers=DEV)).json()
    )
    assert [(x.process_number, x.process_name, x.map_code) for x in detail.control_points][-1] == (
        "2.1.1.1",
        None,
        None,
    )
    # владелец сменился — точка «как владелец» уходит
    assert (await patch(client, "1.1", {"owner_key": OTHER})).status_code == 200
    other = PositionDetail.model_validate(
        (await client.get(f"{API}/positions/{OTHER}", headers=DEV)).json()
    )
    assert [(x.process_number, x.control_point_id, x.via) for x in other.control_points] == [
        ("1.1", a["id"], "owner"),
        ("1.1", b["id"], "responsible"),
        ("3.1", c["id"], "owner"),
    ]
    detail = PositionDetail.model_validate(
        (await client.get(f"{API}/positions/{CEO}", headers=DEV)).json()
    )
    assert [x.via for x in detail.control_points] == ["responsible"] * 3
    # другой контур не виден
    mc = (await client.get(f"{API}/positions/{CEO}", headers=MC)).json()
    assert mc.get("control_points", []) == []


async def test_position_detail_merged_keys(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Слитая должность (спринт 60): окно по одному ключу показывает точки, где ответственный
    или владелец записан ключом-братом."""
    await load_seed(db, Path(SEED_DIR))
    department, _, name = CEO.split("|")
    sibling = f"{department}|Руководство департамента|{name}"
    own = f"{department}||{name}"
    imp = OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=2)
    db.add(imp)
    await db.flush()
    for n, (key, block) in enumerate(((own, None), (sibling, "Руководство департамента")), 1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=department,
                block=block,
                position_raw=name,
                position_norm=name,
                key=key,
                fio=f"Синт-Глава {n}",
            )
        )
    await db.execute(update(Position).where(Position.key == CEO).values(key=own))
    await db.commit()
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    assert (await patch(client, "1.1", {"owner_key": sibling})).status_code == 200
    await put_ok(client, "1.1", [{"control_point_id": a["id"]}])
    await put_ok(client, "2.1", [{"control_point_id": a["id"], "responsible_key": sibling}])
    r = await client.get(f"{API}/positions/{own}", headers=DEV)
    assert r.status_code == 200, r.text
    assert [(x["process_number"], x["via"]) for x in r.json()["control_points"]] == [
        ("1.1", "owner"),
        ("2.1", "responsible"),
    ]


# --- удаление процесса: разрыв, сводка влияния, номер ---------------------------------------


async def test_branch_delete_keeps_links_as_breaks(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    a = await add_ok(client, name=MILESTONE, kind="milestone")
    b = await add_ok(client, name=CONTROL, kind="control")
    await put_ok(client, "2.1", [{"control_point_id": a["id"]}])
    await put_ok(client, "2.1.1", [{"control_point_id": a["id"]}, {"control_point_id": b["id"]}])
    await put_ok(client, "2.1.1.1", [{"control_point_id": b["id"]}])
    await put_ok(client, "3.1", [{"control_point_id": b["id"]}])
    await relogin(client, "viewer")
    assert (await impact(client, "2.1"))["control_points"] == 4
    assert (await impact(client, "2.1.1"))["control_points"] == 3
    assert (await impact(client, "3.1"))["control_points"] == 1
    assert (await impact(client, "1.1"))["control_points"] == 0

    await relogin(client, "admin")
    branch = ["2.1", "2.1.1", "2.1.1.1", "2.1.2"]
    assert (await delete(client, "2.1", fingerprint(branch))).status_code == 204
    after = await links(client)
    assert [(x["process_number"], x["process_missing"]) for x in after] == [
        ("2.1", True),
        ("2.1.1", True),
        ("2.1.1", True),
        ("2.1.1.1", True),
        ("3.1", False),
    ]
    # точки удалённого процесса не правятся
    r = await put(client, "2.1.1", [])
    assert r.status_code == 422 and r.json()["detail"] == "Процесс 2.1.1 не найден в перечне"

    # номер с уцелевшими привязками новому процессу не предлагается
    r = await create(client, {"number": "2.1", "name": "Синт-повторно"})
    assert r.status_code == 201, r.text
    assert (await next_number(client, "2.1")).json()["number"] == "2.1.2"  # 2.1.1 — с точками
    for contour, number in (("developer", "2.1.2"), ("mc", "2.1.3")):
        db.add(
            ProcessControlPoint(contour=contour, process_number=number, control_point_id=b["id"])
        )
    await db.commit()
    assert (await next_number(client, "2.1")).json()["number"] == "2.1.3"  # mc не считается
    # введённый номер с привязками принимается: разрыв закрыт
    r = await create(client, {"number": "2.1.1", "name": "Синт-снова"})
    assert r.status_code == 201, r.text
    after = {(x["process_number"], x["control_point_id"]): x for x in await links(client)}
    assert after[("2.1.1", a["id"])]["process_missing"] is False
    assert after[("2.1.1.1", b["id"])]["process_missing"] is True
    got = await put_ok(client, "2.1.1", [{"control_point_id": b["id"]}])
    assert [x["control_point_id"] for x in got] == [b["id"]]
    r = await create(client, {"parent_number": "2.1", "name": "Синт-следующий"})
    assert r.status_code == 201 and r.json()["number"] == "2.1.3"


# --- Excel: выгрузка и загрузка --------------------------------------------------------------

COL = {f: i for i, f in enumerate(TITLES)}


def prow(
    number: Any,
    name: str | None,
    kind: str | None = None,
    *,
    description: str | None = None,
    responsible: str | None = None,
    note: str | None = None,
) -> list[Any]:
    """Строка листа «Контрольные точки» в порядке столбцов выгрузки."""
    return [number, None, name, kind, description, responsible, note]


def book(point_rows: list[list[Any]] | None, process_rows: list[list[Any]] | None = None) -> bytes:
    """Книга загрузки: лист «Бизнес-процессы» (10 процессов) и, если заданы строки, лист
    «Контрольные точки»."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(HEADERS)
    for r in ROWS[:10] if process_rows is None else process_rows:
        ws.append(r)
    if point_rows is not None:
        sheet = wb.create_sheet(SHEET)
        sheet.append(list(TITLES.values()))
        for r in point_rows:
            sheet.append(r)
        for line in sheet.iter_rows():
            for cell in line:  # «=…» — текст, как в выгрузке (export.write_text)
                if isinstance(cell.value, str) and cell.value.startswith("="):
                    cell.data_type = "s"
                    cell.quotePrefix = True
    return wb_bytes(wb)


def points_report(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code in (200, 201), r.text
    assert r.headers["cache-control"] == "no-store"
    return ProcessImportResult.model_validate(r.json()).report.control_points.model_dump()


def report(sheet: bool = True, applied: bool = True, **counts: Any) -> dict[str, Any]:
    base = {
        "sheet": sheet,
        "applied": applied,
        "added": 0,
        "updated": 0,
        "unchanged": 0,
        "removed": 0,
        "breaks": 0,
        "points_created": 0,
        "points_updated": 0,
        "removed_items": [],
        "errors": [],
        "warnings": [],
    }
    return {**base, **counts}


async def sample(client: httpx.AsyncClient, db: AsyncSession) -> dict[str, dict[str, Any]]:
    """Оргструктура, перечень и три точки: с описанием, без, с «формулой» в названии;
    привязки с ответственным и примечанием, без них и с разрывом (2.1.1.1 удалён)."""
    await add_org(db, "developer", ORG)
    await setup(client)
    out = {
        "a": await add_ok(client, name=MILESTONE, kind="milestone", description=DESCRIPTION),
        "b": await add_ok(client, name=CONTROL, kind="control"),
        "c": await add_ok(client, name=DECISION, kind="decision"),
    }
    a, b, c = (out[k]["id"] for k in "abc")
    await put_ok(
        client,
        "2.1",
        [
            {"control_point_id": a, "responsible_key": DIR, "note": NOTE},
            {"control_point_id": b},
        ],
    )
    await put_ok(client, "3.1", [{"control_point_id": c}, {"control_point_id": a}])
    await put_ok(client, "2.1.1.1", [{"control_point_id": b, "responsible_key": ENG}])
    assert (await delete(client, "2.1.1.1", fingerprint(["2.1.1.1"]))).status_code == 204
    return out


async def test_export_and_round_trip_without_changes(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    made = await sample(client, db)
    before = await model(client)
    assert [x["process_missing"] for x in before["process_points"]] == [
        False,
        False,
        True,
        False,
        False,
    ]

    await relogin(client, "viewer")  # выгрузка — всем ролям
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    wb = await export(client)
    record = next(x for x in caplog.records if x.getMessage() == "process_export")
    assert record.__dict__["control_points"] == 5
    assert "Синт" not in server_dump(caplog)
    assert wb.sheetnames == [
        "Бизнес-процессы",
        "Входы и выходы",
        SHEET,
        "Условия",
        "Роли",
        "Должности",
        "Как заполнять",
    ]
    ws = wb[SHEET]
    rows = [list(r) for r in ws.iter_rows(values_only=True) if any(r)]
    assert rows[0] == [
        "Процесс (№ БП)",
        "Процесс — название",
        "Контрольная точка",
        "Вид",
        "Описание точки",
        "Ответственная должность",
        "Примечание",
    ]
    assert rows[1:] == [
        ["2.1", "Девелопмент", MILESTONE, "Веха", DESCRIPTION, DIR_LABEL, NOTE],
        ["2.1", "Девелопмент", CONTROL, "Контроль", None, None, None],
        # разрыв: номер есть, названия процесса нет; подпись должности — из оргструктуры
        ["2.1.1.1", None, CONTROL, "Контроль", None, ENG_LABEL, None],
        ["3.1", "Персонал", DECISION, "Решение", None, None, None],
        ["3.1", "Персонал", MILESTONE, "Веха", DESCRIPTION, None, None],
    ]
    cell = ws.cell(row=5, column=COL["name"] + 1)  # защита от формул
    assert cell.data_type == "s" and cell.quotePrefix
    # № БП — текстом: столбец целиком и ячейки данных
    letter = get_column_letter(COL["process_number"] + 1)
    formats = [ws.cell(row=r, column=COL["process_number"] + 1).number_format for r in (1, 2, 6)]
    assert formats == ["General", "@", "@"]
    assert ws.column_dimensions[letter].number_format == "@"
    # «Вид» — строгий список
    kind_letter = get_column_letter(COL["kind"] + 1)
    (validation,) = ws.data_validations.dataValidation
    assert validation.formula1 == '"Веха,Контроль,Решение"'
    assert validation.showErrorMessage and validation.errorStyle in (None, "stop")
    assert str(validation.sqref).startswith(f"{kind_letter}2:{kind_letter}")

    await relogin(client, "admin")
    data = wb_bytes(wb)
    logs_before = await count(db, ChangeLog)
    caplog.clear()
    r = await send(client, data, dry_run=True)
    assert r.status_code == 200, r.text
    out = ProcessImportResult.model_validate(r.json())
    assert out.removed_fingerprint is None
    expected = report(
        unchanged=5, breaks=1, warnings=[{"row": 4, "code": "point_break", "number": "2.1.1.1"}]
    )
    assert out.report.control_points.model_dump() == expected
    r = await send(client, data)
    assert points_report(r) == expected
    assert await model(client) == before  # точки, привязки и порядок — те же
    assert await count(db, ChangeLog) == logs_before
    dump = server_dump(caplog)
    assert "Синт" not in dump and "СИНТ" not in dump
    record = next(x for x in caplog.records if x.getMessage() == "process_import")
    assert (record.__dict__["points_sheet"], record.__dict__["points_applied"]) == (True, True)
    listed = (await client.get(f"{API}/imports/processes", headers=DEV)).json()
    assert ProcessImportOut.model_validate(listed[0]).report.control_points.model_dump() == (
        expected
    )

    # листа нет — привязки не тронуты
    del wb[SHEET]
    r = await send(client, wb_bytes(wb))
    assert points_report(r) == report(sheet=False, applied=False)
    assert await model(client) == before
    # контур без привязок — лист с одной шапкой; загрузка такого файла ничего не меняет
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    wb_mc = await export(client, MC)
    assert wb_mc.sheetnames == [
        "Бизнес-процессы",
        "Входы и выходы",
        SHEET,
        "Условия",
        "Роли",
        "Как заполнять",
    ]
    assert [list(r) for r in wb_mc[SHEET].iter_rows(values_only=True) if any(r)] == [rows[0]]
    r = await send(client, wb_bytes(wb_mc), headers=MC)
    assert points_report(r) == report()
    assert made["a"]["id"] in {p["id"] for p in await dictionary(client)}


async def test_old_report_without_points_loads(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Отчёт загрузки до спринта 38 (без ключа control_points) читается: листа не было."""
    await setup(client)
    old = {"new": [], "removed": [], "changed": [], "unchanged": 3, "errors": [], "flows": {}}
    db.add(ProcessImport(contour="developer", file_name="old.xlsx", rows_count=3, report=old))
    await db.commit()
    r = await client.get(f"{API}/imports/processes", headers=DEV)
    assert r.status_code == 200, r.text
    newest = ProcessImportOut.model_validate(r.json()[0])
    assert newest.file_name == "old.xlsx"
    assert newest.report.control_points.model_dump() == report(sheet=False, applied=False)


async def test_import_creates_and_updates_dictionary(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    made = await sample(client, db)
    a, b, c = (made[k]["id"] for k in "abc")
    data = book(
        [
            # описание точки a обновлено, ответственный — по подписи с другим регистром
            prow(
                "2.1",
                MILESTONE.upper(),
                "веха",
                description="Синт-новое описание",
                responsible=DIR_LABEL.upper(),
                note=NOTE,
            ),
            prow("2.1.1", "Синт-новая", "Решение", description="Синт-описание новой"),
            prow("2.1.2", " синт-новая ", None),  # вид и описание — от первой строки
            prow("3.1", DECISION, "Контроль"),  # вид точки c сменён
            prow("3.1", CONTROL, None, responsible="Инженер — Руководство департамента — Стройка"),
        ]  # fmt: skip
    )
    r = await send(client, data, dry_run=True)
    fp = r.json()["removed_fingerprint"]
    removed = await db.scalar(
        select(ProcessControlPoint.id).where(
            ProcessControlPoint.process_number == "3.1", ProcessControlPoint.control_point_id == a
        )
    )
    removed_b = await db.scalar(
        select(ProcessControlPoint.id).where(
            ProcessControlPoint.process_number == "2.1", ProcessControlPoint.control_point_id == b
        )
    )
    removed_break = await db.scalar(
        select(ProcessControlPoint.id).where(ProcessControlPoint.process_number == "2.1.1.1")
    )
    assert fp == removal_fingerprint([], [], [removed_b, removed_break, removed])
    # 2.1/a и 3.1/c — тот же ответственный, примечание и порядок: без изменений
    expected = report(
        added=3,
        unchanged=2,
        removed=3,
        points_created=1,
        points_updated=2,  # описание a и вид c
        removed_items=[
            {"process_number": "2.1", "control_point_id": b},
            {"process_number": "2.1.1.1", "control_point_id": b},
            {"process_number": "3.1", "control_point_id": a},
        ],
    )
    assert points_report(r) == expected
    assert (await send(client, data)).status_code == 409
    logs_before = await count(db, ChangeLog)
    r = await send(client, data, confirm=fp)
    assert points_report(r) == expected
    assert await count(db, ChangeLog) == logs_before  # загрузка в change_log не пишет
    points = {p["name"]: p for p in await dictionary(client)}
    assert set(points) == {MILESTONE, CONTROL, DECISION, "Синт-новая"}
    assert points[MILESTONE]["description"] == "Синт-новое описание"
    assert points[MILESTONE]["kind"] == "milestone"
    assert points[DECISION]["kind"] == "control"
    new = points["Синт-новая"]
    assert (new["kind"], new["description"], new["sort"], new["uses"]) == (
        "decision",
        "Синт-описание новой",
        4,
        2,
    )
    got = [
        (x["process_number"], x["control_point_id"], x["responsible_key"], x["note"], x["sort"])
        for x in await links(client)
    ]
    assert got == [
        ("2.1", a, DIR, NOTE, 1),
        ("2.1.1", new["id"], None, None, 1),
        ("2.1.2", new["id"], None, None, 1),
        ("3.1", c, None, None, 1),
        ("3.1", b, ENG, None, 2),
    ]
    # точка, которой нет в листе, не удаляется
    assert c in {p["id"] for p in await dictionary(client)}
    # повтор того же файла — без изменений
    assert points_report(await send(client, data)) == report(unchanged=5)


@pytest.mark.parametrize(
    ("rows", "errors"),
    [
        ([prow(2.1, CONTROL)], [{"row": 2, "code": "number_not_text"}]),
        ([prow("2.x", CONTROL)], [{"row": 2, "code": "bad_number"}]),
        ([prow(None, CONTROL)], [{"row": 2, "code": "bad_number"}]),
        ([prow("2", CONTROL)], [{"row": 2, "code": "type_end"}]),
        ([prow("2.1", None, "Веха")], [{"row": 2, "code": "no_point"}]),
        ([prow("2.1", "я" * 201)], [{"row": 2, "code": "name_too_long"}]),
        ([prow("2.1", "Синт-новая"), prow("3.1", "Синт-новая")], [{"row": 2, "code": "no_kind"}]),
        ([prow("2.1", CONTROL, "Этап")], [{"row": 2, "code": "bad_kind"}]),
        (
            [prow("2.1", CONTROL, "Веха"), prow("3.1", CONTROL, "Решение")],
            [{"row": 3, "code": "point_conflict"}],
        ),
        (
            [prow("2.1", CONTROL, description="Синт-1"), prow("3.1", CONTROL, description="С-2")],
            [{"row": 3, "code": "point_conflict"}],
        ),
        (
            [prow("2.1", CONTROL, description="я" * 2001)],
            [{"row": 2, "code": "description_too_long"}],
        ),
        (
            [prow("2.1", CONTROL, responsible="Синт-нет такой")],
            [{"row": 2, "code": "unknown_position"}],
        ),
        ([prow("2.1", CONTROL), prow("2.1", CONTROL.upper())], [{"row": 3, "code": "duplicate"}]),
        ([prow("2.1", CONTROL, note="я" * 2001)], [{"row": 2, "code": "note_too_long"}]),
        (
            [prow("2.1", f"Синт-{i}", "Веха") for i in range(51)],
            [{"row": 52, "code": "too_many"}],
        ),
    ],  # fmt: skip
)
async def test_import_row_error_applies_nothing(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    rows: list[list[Any]],
    errors: list[dict[str, Any]],
) -> None:
    made = await sample(client, db)
    before = await model(client)
    processes = [list(r) for r in ROWS[:10] if r[0] != "2.1.1.1"]  # разрыв остаётся
    processes[0][1] = "Синт-процесс переименован"
    data = book(rows, processes)
    r = await send(client, data, dry_run=True)
    assert points_report(r) == report(applied=False, errors=errors)
    assert r.json()["removed_fingerprint"] is None  # привязки не удаляются — подтверждать нечего
    r = await send(client, data)
    assert r.status_code == 201, r.text
    got = points_report(r)
    assert (got["applied"], got["errors"], got["removed_items"]) == (False, errors, [])
    # процессы загружены, привязки и справочник — нет
    assert (await get_process(client, "1"))["name"] == "Синт-процесс переименован"
    after = await model(client)
    assert after["control_points"] == before["control_points"]
    assert after["process_points"] == before["process_points"]
    assert made["a"]["id"] in {p["id"] for p in after["control_points"]}
    assert "Синт-нет такой" not in r.text and CONTROL not in r.text


async def test_import_named_sheet_with_bad_header(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await sample(client, db)
    before = await model(client)
    wb = await export(client)
    wb[SHEET].cell(row=1, column=COL["kind"] + 1).value = "Тип"
    r = await send(client, wb_bytes(wb), dry_run=True)
    expected = report(applied=False, errors=[{"row": 1, "code": "bad_header"}])
    assert points_report(r) == expected
    assert r.json()["removed_fingerprint"] is None
    r = await send(client, wb_bytes(wb))
    assert r.status_code == 201 and points_report(r) == expected
    assert await model(client) == before


async def test_import_numbers_must_be_text_and_breaks(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    processes = [*ROWS[:10], ["2.10.", "Синт-десятый", ROWS[4][2], *[None] * 9]]
    r = await send(client, book([prow("2.10", CONTROL, "Контроль")], processes))
    assert points_report(r) == report(added=1, points_created=1)
    (link,) = await links(client)
    assert (link["process_number"], link["process_missing"]) == ("2.10", False)
    wb = await export(client)
    assert wb[SHEET].cell(row=2, column=1).value == "2.10"
    # номер вне перечня — «разрыв» с предупреждением; номер числом — ошибка
    data = book([prow("2.10", CONTROL), prow("2.1.9", CONTROL)], processes)
    r = await send(client, data)
    assert points_report(r) == report(
        added=1,
        unchanged=1,
        breaks=1,
        warnings=[{"row": 3, "code": "point_break", "number": "2.1.9"}],
    )
    assert [x["process_missing"] for x in await links(client)] == [True, False]
    r = await send(client, book([prow(2.10, CONTROL), prow("2.1.9", CONTROL)], processes))
    assert points_report(r)["errors"] == [{"row": 2, "code": "number_not_text"}]
    assert len(await links(client)) == 2


async def test_import_removing_only_links_needs_confirmation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    made = await sample(client, db)
    wb = await export(client)
    wb[SHEET].delete_rows(3)  # 2.1 / CONTROL
    data = wb_bytes(wb)
    gone = await db.scalar(
        select(ProcessControlPoint.id).where(
            ProcessControlPoint.process_number == "2.1",
            ProcessControlPoint.control_point_id == made["b"]["id"],
        )
    )
    r = await send(client, data, dry_run=True)
    fp = r.json()["removed_fingerprint"]
    assert fp == removal_fingerprint([], [], [gone]) and fp != removal_fingerprint([], [gone])
    rep = points_report(r)
    assert (rep["removed"], rep["unchanged"], rep["breaks"]) == (1, 4, 1)
    assert rep["removed_items"] == [{"process_number": "2.1", "control_point_id": made["b"]["id"]}]
    for confirm in (None, "0" * 16, fingerprint([]), removal_fingerprint([], [gone])):
        r = await send(client, data, confirm=confirm)
        assert r.status_code == 409, (confirm, r.text)
        assert r.json()["detail"] == REMOVED_409
    assert len(await links(client)) == 5
    r = await send(client, data, confirm=fp)
    assert r.status_code == 201, r.text
    assert len(await links(client)) == 4
    # процессы и привязки вместе: отпечаток — по номерам и id
    processes = [list(r) for r in ROWS[:9] if r[0] != "2.1.1.1"]  # без 3.1
    ids = sorted(
        (await db.execute(select(ProcessControlPoint.id).order_by(ProcessControlPoint.id)))
        .scalars()
        .all()
    )
    data = book([], processes)  # лист с одной шапкой — все привязки удаляются
    r = await send(client, data, dry_run=True)
    assert r.json()["removed_fingerprint"] == removal_fingerprint(["3.1"], [], ids)
    r = await send(client, data, confirm=removal_fingerprint(["3.1"], [], ids))
    assert r.status_code == 201, r.text
    assert await links(client) == []
    assert len(await dictionary(client)) == 3  # справочник не чистится


# --- утечки свободных текстов ---------------------------------------------------------------

LEAK_NAME = "Синт-ТочкаУтечка-7731"
LEAK_RENAMED = "Синт-ТочкаУтечка-8842"
LEAK_DESCRIPTION = "Синт-ОписаниеУтечка-5519"
LEAK_NOTE = "Синт-ПримечаниеУтечка-6620"
LEAK_SHEET_NAME = "Синт-ЛистУтечка-4410"
LEAK_SHEET_NOTE = "Синт-ЛистПримечание-3301"
LEAKS = (
    LEAK_NAME,
    LEAK_RENAMED,
    LEAK_DESCRIPTION,
    LEAK_NOTE,
    LEAK_SHEET_NAME,
    LEAK_SHEET_NOTE,
    "Утечка",
)


async def test_free_texts_do_not_leak(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await add_org(db, "developer", ORG)
    await setup(client)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    payloads: list[str] = []

    def keep(r: httpx.Response, status: int) -> None:
        assert r.status_code == status, r.text
        if status >= 400:
            payloads.append(r.text)

    point = await add_ok(client, name=LEAK_NAME, kind="decision", description=LEAK_DESCRIPTION)
    keep(await add(client, {"name": LEAK_NAME.upper(), "kind": "control"}), 409)
    keep(await add(client, {"name": LEAK_NAME, "kind": LEAK_NAME}), 422)
    keep(await edit(client, point["id"], {"name": LEAK_RENAMED, "description": LEAK_NOTE}), 200)
    other = await add_ok(client, name=LEAK_NAME, kind="control")
    keep(await edit(client, other["id"], {"name": LEAK_RENAMED}), 409)
    items = [{"control_point_id": point["id"], "note": LEAK_NOTE, "responsible_key": DIR}]
    keep(await put(client, "2.1", items), 200)
    keep(await put(client, "2", items), 422)
    keep(await put(client, "2.1", [*items, *items]), 422)
    bad_key = [{"control_point_id": point["id"], "responsible_key": LEAK_NAME}]
    keep(await put(client, "2.1", bad_key), 422)
    keep(await remove(client, point["id"]), 409)
    # загрузка: строка с ошибкой (подпись должности — свободный текст) и успешная
    rows = [
        prow("2.1", LEAK_SHEET_NAME, "Веха", description=LEAK_DESCRIPTION, note=LEAK_SHEET_NOTE),
        prow("3.1", LEAK_SHEET_NAME, "Решение", responsible=LEAK_NAME),
    ]
    r = await send(client, book(rows))
    keep(r, 201)
    payloads.append(r.text)
    r = await send(client, book(rows[:1]), dry_run=True)
    keep(r, 200)
    payloads.append(r.text)
    keep(await send(client, book(rows[:1]), confirm=r.json()["removed_fingerprint"]), 201)
    payloads.append((await client.get(f"{API}/imports/processes", headers=DEV)).text)
    keep(await remove(client, point["id"], confirm=True), 204)
    keep(await remove(client, other["id"], confirm=True), 204)

    journal_dump = json.dumps(await journal(db), ensure_ascii=False)
    dump = server_dump(caplog)
    for leak in LEAKS:
        assert leak not in journal_dump, leak
        assert leak not in dump, leak
        for payload in payloads:
            assert leak not in payload, leak
    assert "process_import" in dump and "control_point_created" in dump


# --- ограничения БД и миграция ---------------------------------------------------------------

INSERT_POINT = text(
    "INSERT INTO control_point (contour, name, name_key, kind, description) "
    "VALUES (:contour, :name, :key, :kind, :description) RETURNING id"
)
INSERT_LINK = text(
    "INSERT INTO process_control_point (contour, process_number, control_point_id, note) "
    "VALUES (:contour, :number, :point, :note)"
)


def point(**over: Any) -> dict[str, Any]:
    base = {
        "contour": "developer",
        "name": MILESTONE,
        "key": name_key(MILESTONE),
        "kind": "milestone",
        "description": None,
    }
    return {**base, **over}


def link(contour: str, number: str, point_id: int, note: str | None = None) -> dict[str, Any]:
    return {"contour": contour, "number": number, "point": point_id, "note": note}


@pytest.mark.parametrize(
    ("row", "constraint"),
    [
        (point(kind="nope"), "ck_control_point_kind"),
        (point(name=""), "ck_control_point_name_length"),
        (point(name="я" * 201), "ck_control_point_name_length"),
        (point(description="я" * 2001), "ck_control_point_description_length"),
        (point(contour="nope"), "fk_control_point_contour_contours"),
    ],
)
async def test_db_point_checks(db: AsyncSession, row: dict[str, Any], constraint: str) -> None:
    with pytest.raises(IntegrityError, match=constraint):
        await db.execute(INSERT_POINT, row)
    await db.rollback()


async def test_db_unique_and_cascade(db: AsyncSession) -> None:
    a = (await db.execute(INSERT_POINT, point())).scalar_one()
    mc = (await db.execute(INSERT_POINT, point(contour="mc"))).scalar_one()
    await db.execute(INSERT_POINT, point(name="я" * 200, key="я" * 200, description="я" * 2000))
    for contour, number, point_id, note in (
        ("developer", "2.1", a, None),
        ("developer", "3.1", a, None),
        ("mc", "2.1", mc, "я" * 2000),
    ):
        await db.execute(INSERT_LINK, link(contour, number, point_id, note))
    await db.commit()
    with pytest.raises(IntegrityError, match="uq_control_point_name"):
        await db.execute(INSERT_POINT, point())
    await db.rollback()
    for row, constraint in (
        (link("developer", "2.1", a), "uq_process_control_point"),
        (link("developer", "1.1", a, "я" * 2001), "ck_process_control_point_note_length"),
        (link("developer", "1.1", 999999), "fk_process_control_point_control_point_id_"),
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(INSERT_LINK, row)
        await db.rollback()
    defaults = await db.execute(
        text("SELECT sort, created_at = updated_at FROM process_control_point WHERE contour = 'mc'")
    )
    assert tuple(defaults.one()) == (0, True)
    await db.execute(text("DELETE FROM control_point WHERE id = :id"), {"id": a})
    await db.commit()
    assert await db.scalar(text("SELECT count(*) FROM process_control_point")) == 1


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if "control_point" in repr(d) or "change_log" in repr(d)
    ]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


async def test_migration_0030_up_down_up(db: AsyncSession) -> None:
    journal_row = text(
        "INSERT INTO change_log (contour, entity, entity_key, field) "
        "VALUES ('developer', :e, '2.1', :f)"
    )

    async def tables() -> list[str | None]:
        found = [
            await db.scalar(text(f"SELECT to_regclass('{t}')::text"))
            for t in ("control_point", "process_control_point")
        ]
        await db.commit()
        return found

    try:
        a = (await db.execute(INSERT_POINT, point())).scalar_one()
        await db.execute(INSERT_LINK, link("developer", "2.1", a))
        for entity, fld in (
            ("control_point", "created"),
            ("process", "control_point"),
            ("process", "flow"),
            ("process", "created"),
        ):
            await db.execute(journal_row, {"e": entity, "f": fld})
        await db.commit()
        assert await tables() == ["control_point", "process_control_point"]

        alembic("downgrade", "0029")
        assert await tables() == [None, None]
        rows = await db.execute(text("SELECT entity, field FROM change_log ORDER BY field"))
        assert [tuple(r) for r in rows.all()] == [("process", "created"), ("process", "flow")]
        await db.commit()
        with pytest.raises(IntegrityError, match="ck_change_log_entity"):
            await db.execute(journal_row, {"e": "control_point", "f": "created"})
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await tables() == ["control_point", "process_control_point"]
    assert await db.scalar(text("SELECT count(*) FROM control_point")) == 0
    a = (await db.execute(INSERT_POINT, point())).scalar_one()
    await db.execute(INSERT_LINK, link("developer", "2.1", a))
    await db.execute(journal_row, {"e": "control_point", "f": "created"})
    await db.commit()
