"""Главная контура GET /api/v1/home/summary (спринт 23): блоки собраны сервисами разделов
(значения = ответам источников), роли и контуры, пустые данные, независимость блоков,
отсутствие ФИО (синтетическое «Тестов Т.Т.»), no-store."""

import logging
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.db.models import ChangeLog, OrgImport, OrgRow, Process
from app.services import it_systems, reference, risk_actions
from app.services.seed import load_seed
from tests.api.test_requests import body
from tests.api.test_risk_import import DEV, MC, login, seed_mc, upload
from tests.conftest import SEED_DIR
from tests.fixtures.risk_v3_book import BookOptions, build_book, risk_set

API = "/api/v1"
URL = f"{API}/home/summary"
FIO = "Тестов Т.Т."  # синтетическое ФИО: в ответе главной появляться не должно
SURNAME = "Тестов Т"  # «ЖК Тестовый» (объект запроса) — не ФИО
CONTOUR_BLOCKS = ("structure", "processes", "it_systems", "audit")
RISK_BLOCKS = ("registry", "execution", "my_tasks", "notifications", "committee", "linking")


async def summary(client: httpx.AsyncClient, headers: dict[str, str] | None = None) -> Any:
    r = await client.get(URL, headers=headers or {})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert SURNAME not in r.text
    return r.json()


async def get(client: httpx.AsyncClient, path: str, headers: dict[str, str], **params: Any) -> Any:
    r = await client.get(f"{API}/{path}", headers=headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def add_org(db: AsyncSession, contour: str, keys: list[str]) -> int:
    """Загрузка оргструктуры с синтетическим ФИО в каждой строке."""
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=len(keys))
    db.add(imp)
    await db.flush()
    for n, key in enumerate(keys, start=1):
        dep, block, pos = key.split("|") if "|" in key else ("Отдел", "", key)
        db.add(
            OrgRow(
                import_id=imp.id, row_no=n, department=dep, block=block or None,
                position_raw=pos, position_norm=pos, key=key, fio=FIO, manager_fio=FIO,
            )
        )  # fmt: skip
    await db.commit()
    return imp.id


def assert_empty(block: dict[str, Any]) -> None:
    assert block["available"] is False and block["error"] is None


# ---------- доступ ----------


async def test_anonymous_is_401(client: httpx.AsyncClient, users: dict[str, str]):
    r = await client.get(URL)
    assert r.status_code == 401
    assert r.headers["cache-control"] == "no-store"  # и ошибки не кэшируются
    r = await client.get(URL, headers=MC)
    assert r.status_code == 401


async def test_role_without_contour_is_403(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
):
    await login(client, "mc_admin")
    assert (await client.get(URL, headers=DEV)).status_code == 403


# ---------- пустые данные ----------


async def test_empty_developer(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "viewer")
    data = await summary(client)
    assert data["contour"] == "developer" and data["role"] == "viewer"
    risks = data["risks"]  # модуль рисков и у Застройщика (ADR-39): до загрузки книги — пусто
    assert risks["loaded"] is False and risks["available"] is False and risks["error"] is None
    assert all(risks[name] is None for name in RISK_BLOCKS)
    for name in ("requests", *CONTOUR_BLOCKS):
        assert_empty(data[name])
    assert data["requests"]["requests_in_year"] == 0 and data["requests"]["latest"] == []
    assert data["structure"]["import_id"] is None and data["structure"]["business_units"] == []
    assert data["processes"]["maturity"] == {"avg": None, "assessed": 0, "total": 0}


async def test_empty_mc_admin_book_not_loaded(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await login(client, "mc_admin")
    data = await summary(client, MC)
    assert data["contour"] == "mc" and data["requests"] is None  # в УК методики расчёта нет
    for name in CONTOUR_BLOCKS:
        assert_empty(data[name])
    risks = data["risks"]
    assert risks["loaded"] is False and risks["available"] is False and risks["error"] is None
    assert all(risks[name] is None for name in RISK_BLOCKS)


# ---------- Застройщик ----------


async def test_developer_blocks_match_sources(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
):
    await load_seed(db, SEED_DIR)
    tree = await reference.structure_tree(db, "developer")
    keys = [p["key"] for b in tree for s in b["subdivisions"] for p in s["positions"]][:3]
    import_id = await add_org(db, "developer", [keys[0], keys[0], keys[1], keys[2]])
    db.add(Process(contour="developer", number="1.1", depth=2, sort=1, name="Процесс А"))
    db.add(Process(contour="developer", number="1.2", depth=2, sort=2, name="Процесс Б",
                   needs_clarification=True))  # fmt: skip
    await db.commit()

    await login(client, "admin")
    for i in range(6):
        initiator = f"{FIO} {i}"  # инициатор — свободный текст: на главной не отдаётся
        r = await client.post(f"{API}/requests", json=body(initiator=initiator))
        assert r.status_code == 201, r.text
    r = await client.put(f"{API}/processes/1.1/maturity", json={"level": 3})
    assert r.status_code == 200, r.text
    r = await client.post(f"{API}/it-systems", json={"name": "1С:ERP"})
    assert r.status_code == 201, r.text
    r = await client.patch(f"{API}/positions/{keys[0]}", json={"base_min": 2})
    assert r.status_code == 200, r.text

    for who in ("admin", "viewer"):
        await login(client, who)
        data = await summary(client, DEV)
        assert data["role"] == who and data["risks"]["loaded"] is False

        req = data["requests"]
        stats = await get(client, "requests/stats", DEV)
        assert {k: req[k] for k in stats} == stats and req["available"]
        page = await get(client, "requests", DEV, limit=5)
        assert [x["number"] for x in req["latest"]] == [x["number"] for x in page["items"]]
        assert "initiator" not in req["latest"][0]

        st = data["structure"]
        assert st["available"] and st["import_id"] == import_id
        src_tree = await get(client, "structure/tree", DEV)
        units = [{**b["business_unit"], "fact_total": b["fact_total"]} for b in src_tree]
        assert st["business_units"] == units and st["fact_total"] == 4

        pr = data["processes"]
        assert pr["available"] and pr["total"] == 2 and pr["needs_clarification"] == 1
        overall = (await get(client, "maturity/processes", DEV))["overall"]
        assert pr["maturity"] == overall
        it = (await get(client, "maturity/it", DEV))["overall"]
        assert pr["it_maturity"] == it

        assert data["it_systems"] == {"available": True, "error": None, "active": 1}

        au = data["audit"]
        src = await get(client, "audit", DEV, limit=5)
        assert au["total"] == src["total"] and len(au["items"]) == len(src["items"]) > 0
        assert [(i["entity"], i["field"], i["author_login"]) for i in au["items"]] == [
            (i["entity"], i["field"], i["user_login"]) for i in src["items"]
        ]
        assert set(au["items"][0]) == {"at", "entity", "entity_key", "field", "author_login"}


async def test_audit_block_shows_all_entities_to_every_role(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
):
    """Блок журнала главной — как /audit: юридические должности, форма ДИ и модуль рисков
    видны любой роли контура, включая гостя (ADR-22); записи об учётных записях — никому."""
    entities = ("position", "process", "risk", "risk_action", "legal_position", "jd_template")
    for entity in (*entities, "user"):
        db.add(ChangeLog(contour="developer", entity=entity, entity_key="Синт", field="x"))
    await db.commit()
    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        audit = (await summary(client, DEV))["audit"]
        assert audit["total"] == len(entities), role
        src = await get(client, "audit", DEV, limit=5)
        assert [i["entity"] for i in audit["items"]] == [i["entity"] for i in src["items"]]
        assert all(i["entity"] != "user" for i in audit["items"]), role


# ---------- УК и модуль рисков ----------


async def _mc_with_book(client: httpx.AsyncClient, db: AsyncSession) -> None:
    await seed_mc(db)
    await add_org(db, "mc", ["mc-chief", "mc-safety"])
    items = risk_set()
    items[0].owner = f"{FIO}; Главный инженер"  # ФИО в тексте владельца книги
    await login(client, "mc_admin")
    r = await upload(client, build_book(BookOptions(items=items)))
    assert r.status_code == 201, r.text


async def test_mc_admin_risk_blocks_match_sources(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await _mc_with_book(client, db)
    today = today_local()
    meetings = {}
    for name, day in (("past", today - timedelta(days=10)), ("next", today + timedelta(days=7)),
                      ("later", today + timedelta(days=30))):  # fmt: skip
        r = await client.post(
            f"{API}/risk/committee/meetings", headers=MC,
            json={"meeting_date": day.isoformat(), "protocol_ref": f"П-{name} (секретарь {FIO})"},
        )  # fmt: skip
        assert r.status_code == 201, r.text
        meetings[name] = r.json()

    data = await summary(client, MC)
    assert data["requests"] is None
    risks = data["risks"]
    assert risks["loaded"] and risks["available"] and risks["error"] is None

    reg = risks["registry"]
    dash = await get(client, "risk/analytics/dashboard", MC)
    for k in ("total", "by_zone", "no_plan", "overdue_actions", "risks_with_flags",
              "open_flags", "open_questions"):  # fmt: skip
        assert reg[k] == dash[k], k
    assert reg["total"] == 51 and reg["by_zone"]["orange"] == 16
    heat = await get(client, "risk/analytics/heatmap", MC)
    assert len(reg["heatmap"]) == 25
    assert [(c["code"], c["zone_code"], c["count"]) for c in reg["heatmap"]] == [
        (c["code"], c["zone_code"], c["count"]) for c in heat["cells"]
    ]
    assert reg["heatmap_outside"] == heat["outside"]
    assert "risk_codes" not in reg["heatmap"][0]

    metrics = (await get(client, "risk/actions", MC, limit=1))["metrics"]
    ex = risks["execution"]
    assert {k: ex[k] for k in ("total", "on_time_share", "overdue", "without_responsible")} == {
        k: metrics[k] for k in ("total", "on_time_share", "overdue", "without_responsible")
    }
    mine = await get(client, "risk/my-tasks", MC)
    assert risks["my_tasks"]["counts"] == mine["counts"]
    assert risks["my_tasks"]["scope"] == mine["scope"]
    feed = await get(client, "risk/notifications", MC)
    assert risks["notifications"]["unread"] == feed["unread"]
    report = await get(client, "risk/linking/report", MC)
    assert risks["linking"]["unmatched"] == report["summary"]["unmatched"]

    com = risks["committee"]
    assert com["available"]
    assert com["upcoming"]["id"] == meetings["next"]["id"]
    assert com["upcoming"]["records"] == meetings["next"]["records"]
    assert com["last"]["meeting_date"] == meetings["past"]["meeting_date"]
    assert com["upcoming"]["protocol_ref"].startswith("П-next (секретарь [ФИО скрыто]")

    st = data["structure"]
    assert st["available"] and st["fact_total"] == 2
    assert data["processes"]["total"] == 1  # процесс контура mc из seed_mc


async def test_mc_viewer_sees_risks_developer_empty(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str],
    contour_users: dict[str, Any],
):  # fmt: skip
    await _mc_with_book(client, db)
    await login(client, "mc_viewer")
    data = await summary(client, MC)
    # гость видит блоки рисков (только чтение, ADR-22) — те же, что у роли с правкой
    assert data["role"] == "viewer"
    risks = data["risks"]
    assert risks["loaded"] and risks["available"] and risks["error"] is None
    assert risks["registry"]["total"] == 51
    dash = await get(client, "risk/analytics/dashboard", MC)
    assert risks["registry"]["by_zone"] == dash["by_zone"]
    await login(client, "mc_admin")
    assert (await summary(client, MC))["risks"]["registry"] == risks["registry"]
    await login(client, "both_admin")
    data = await summary(client, DEV)  # риски mc в сводке developer не видны (ADR-08)
    assert data["contour"] == "developer" and data["risks"]["loaded"] is False
    assert all(data["risks"][name] is None for name in RISK_BLOCKS)
    assert data["requests"] is not None


async def test_contours_are_isolated(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str],
    contour_users: dict[str, Any],
):  # fmt: skip
    await load_seed(db, SEED_DIR)
    await add_org(db, "developer", ["А||Б"])
    db.add(Process(contour="developer", number="1.1", depth=2, sort=1, name="Процесс"))
    await db.commit()
    await login(client, "both_admin")
    r = await client.post(f"{API}/requests", json=body(), headers=DEV)
    assert r.status_code == 201, r.text
    r = await client.post(f"{API}/it-systems", json={"name": "Система"}, headers=DEV)
    assert r.status_code == 201, r.text

    dev = await summary(client, DEV)
    assert dev["structure"]["available"] and dev["processes"]["total"] == 1
    assert dev["it_systems"]["active"] == 1 and dev["audit"]["total"] > 0

    mc = await summary(client, MC)
    for name in CONTOUR_BLOCKS:
        assert_empty(mc[name])
    assert mc["requests"] is None and mc["risks"]["loaded"] is False


# ---------- независимость блоков ----------


async def test_failed_block_does_not_break_summary(
    client: httpx.AsyncClient,
    db: AsyncSession,
    contour_users: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    await _mc_with_book(client, db)

    async def broken(*_: Any, **__: Any) -> Any:
        raise RuntimeError(f"сбой с данными {FIO}")

    async def conflict(*_: Any, **__: Any) -> Any:
        raise AppError(409, "Нет опубликованной методологии")

    async def db_error(session: AsyncSession, *_: Any, **__: Any) -> Any:
        await session.execute(text("SELECT 1 / 0"))  # ошибка БД: транзакция блока прервана

    monkeypatch.setattr(reference, "audit", broken)
    monkeypatch.setattr(it_systems, "list_systems", db_error)
    monkeypatch.setattr(risk_actions, "my_task_counts", conflict)
    with caplog.at_level(logging.WARNING, logger="app.services.home"):
        data = await summary(client, MC)
    assert data["audit"] == {"available": False, "error": "Блок временно недоступен",
                             "total": 0, "items": []}  # fmt: skip
    # в error — только общий текст, не сообщение исключения (даже AppError)
    assert data["risks"]["my_tasks"]["error"] == "Блок временно недоступен"
    assert data["risks"]["my_tasks"]["counts"] is None
    # остальные блоки собраны (в т.ч. после ошибки в той же транзакции)
    assert data["structure"]["available"] and data["risks"]["registry"]["total"] == 51
    assert data["risks"]["execution"]["error"] is None
    failed = [r for r in caplog.records if r.getMessage() == "home_block_failed"]
    assert data["it_systems"]["error"] == "Блок временно недоступен"
    assert {r.__dict__["block"] for r in failed} == {"audit", "it_systems", "risks.my_tasks"}
    assert all(SURNAME not in str(r.__dict__) for r in failed)
