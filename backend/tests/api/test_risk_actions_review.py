"""Мероприятия (спринт 20) — доработки по итогам ревью и аудита: повторная загрузка книги
после слияния мер разного происхождения, массовое назначение и срок, задача «Переоценить
риск» при любом изменении мер, снятие подтверждения при смене рисков, ручные переходы в
«Не назначено», «ждёт подтверждения», слияние (юрлица, доказательства, переносы, запись
комитета, ВНД), фактическая дата, напоминания соисполнителям, ссылки и имена файлов
доказательств, очистка тома, лимиты списков. Данные вымышленные."""

import os
import time
from datetime import timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import risk_models as rm
from app.db.models import User
from app.services import risk_evidence, risk_notifications
from tests.api.test_risk_actions import (
    ACTIONS,
    API,
    CHIEF,
    FIO,
    PDF,
    SAFETY,
    TODAY,
    assign,
    card,
    codes_of,
    imported,
    status,
)
from tests.api.test_risk_actions import evidence_dir as evidence_dir  # noqa: F401  (фикстура)
from tests.api.test_risk_import import MC, upload
from tests.fixtures.risk_v3_book import build_book


async def merge(client: httpx.AsyncClient, target: str, *sources: str) -> dict[str, Any]:
    r = await client.post(
        f"{ACTIONS}/merge", json={"target_code": target, "source_codes": list(sources)},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 200, r.text
    return r.json()


async def tasks(client: httpx.AsyncClient, risk_code: str) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/tasks", params={"risk_code": risk_code}, headers=MC)
    assert r.status_code == 200, r.text
    return r.json()


async def confirm_yellow(client: httpx.AsyncClient, code: str) -> None:
    """Мера жёлтого риска (R-12): назначить, выполнить, подтвердить (без должности)."""
    await assign(client, code, result_comment="Обход выполнен")
    for st in ("in_progress", "done", "confirmed"):
        r = await status(client, code, status=st)
        assert r.status_code == 200, r.text


# ---------- 1. повторная загрузка после слияния мер разного происхождения ----------


async def test_reimport_keeps_links_after_mixed_origin_merge(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    (plan,) = await codes_of(client, "R-10", origin="dev_plan")  # «Реестр подрядчиков»
    q_r02 = (await codes_of(client, "R-02"))[0]
    q_r07 = (await codes_of(client, "R-07"))[0]
    plan_r05 = await codes_of(client, "R-05", origin="dev_plan")
    # приёмник из плана разработки, источник — из колонки Q
    assert [r["code"] for r in (await merge(client, plan, q_r02))["risks"]] == ["R-02", "R-10"]
    # приёмник из колонки Q, источник — из плана разработки
    merged = await merge(client, q_r07, plan_r05[-1])
    expected = sorted({"R-07", *(r["code"] for r in merged["risks"])})
    assert "R-05" in expected
    assert (await upload(client, build_book())).status_code == 201
    assert [r["code"] for r in (await card(client, plan))["risks"]] == ["R-02", "R-10"]
    assert sorted(r["code"] for r in (await card(client, q_r07))["risks"]) == expected
    # и ещё раз — связи стабильны
    assert (await upload(client, build_book())).status_code == 201
    assert [r["code"] for r in (await card(client, plan))["risks"]] == ["R-02", "R-10"]


# ---------- 2. массовое назначение: срок ----------


async def test_bulk_assign_due_rules(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m1, m2 = (await codes_of(client, "R-05"))[:2]
    await assign(client, m1, TODAY + timedelta(days=10))
    url = f"{ACTIONS}/bulk-assign"
    # снять назначенный срок нельзя — ни с причиной, ни без
    for body in ({"codes": [m1, m2], "due_plan": None},
                 {"codes": [m1], "due_plan": None, "reason": "Пересмотр"}):  # fmt: skip
        r = await client.post(url, json=body, headers=MC)
        assert r.status_code == 422 and r.json()["errors"][0]["code"] == m1, r.text
    assert (await card(client, m1))["due_plan"] == (TODAY + timedelta(days=10)).isoformat()
    # смена срока — перенос с причиной: история и счётчик; мере без срока — назначение
    new_due = (TODAY + timedelta(days=30)).isoformat()
    body = {"codes": [m1, m2], "due_plan": new_due, "reason": "Поставка оборудования"}
    r = await client.post(url, json=body, headers=MC)
    assert r.status_code == 200, r.text
    c1, c2 = await card(client, m1), await card(client, m2)
    assert c1["due_plan"] == new_due and c1["transfers"] == 1
    assert c1["due_changes"][0]["reason"] == "Поставка оборудования"
    assert c2["due_plan"] == new_due and c2["transfers"] == 0 and c2["due_changes"] == []


# ---------- 3. задача «Переоценить риск» ----------


async def test_reassess_task_follows_actions(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    (m,) = await codes_of(client, "R-12")
    await confirm_yellow(client, m)
    assert [t["status"] for t in await tasks(client, "R-12")] == ["open"]

    # новая мера: условие нарушено — задача отменяется с пометкой
    r = await client.post(ACTIONS, json={"name": "Замена ограждения", "risk_codes": ["R-12"]},
                          headers=MC)  # fmt: skip
    assert r.status_code == 201, r.text
    extra = r.json()["code"]
    (voided,) = await tasks(client, "R-12")
    assert voided["status"] == "cancelled" and voided["note"] == "условие не выполняется"
    jr = (await client.get(f"{API}/risks/R-12/journal", headers=MC)).json()
    assert ("risk_task", "reassess", "open", "cancelled") in [
        (e["entity"], e["field"], e["old_value"], e["new_value"]) for e in jr
    ]

    # отмена последней неподтверждённой меры — задача снова ставится
    r = await status(client, extra, status="cancelled", reason="Не требуется")
    assert r.status_code == 200, r.text
    assert [t["status"] for t in await tasks(client, "R-12")] == ["open", "cancelled"]

    # возврат подтверждённой меры в работу — открытая задача отменяется
    r = await status(client, m, status="in_progress", comment="Нужны фото")
    assert r.status_code == 200, r.text
    assert [t["status"] for t in await tasks(client, "R-12")] == ["cancelled", "cancelled"]
    assert (await client.get(f"{API}/my-tasks", headers=MC)).json()["pending"]["reassess"] == []

    # повторное подтверждение — новая задача; удаление новой меры ручного ввода — тоже
    for st in ("done", "confirmed"):
        assert (await status(client, m, status=st)).status_code == 200
    assert [t["status"] for t in await tasks(client, "R-12")][0] == "open"
    r = await client.post(ACTIONS, json={"name": "Покраска", "risk_codes": ["R-12"]},
                          headers=MC)  # fmt: skip
    other = r.json()["code"]
    assert [t["status"] for t in await tasks(client, "R-12")][0] == "cancelled"
    assert (await client.delete(f"{ACTIONS}/{other}", headers=MC)).status_code == 204
    assert [t["status"] for t in await tasks(client, "R-12")][0] == "open"

    # закрытая переоценкой задача не возвращается от посторонних правок
    body = {"consequence_types": ["БЕЗ"], "level": 2, "probability_code": "A",
            "justification": "После мер"}  # fmt: skip
    assert (
        await client.post(f"{API}/risks/R-12/assessments", json=body, headers=MC)
    ).status_code == 201
    r = await client.patch(f"{ACTIONS}/{m}", json={"purpose": "Безопасность кровли"}, headers=MC)
    assert r.status_code == 200
    assert "open" not in [t["status"] for t in await tasks(client, "R-12")]


# ---------- 4. FR-A-06: новые риски подтверждённой меры ----------


async def test_confirmation_dropped_when_stricter_risk_added(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    (m,) = await codes_of(client, "R-12")
    await confirm_yellow(client, m)
    assert (await card(client, m))["confirmation"]["position_key"] is None
    r = await client.patch(f"{ACTIONS}/{m}", json={"risk_codes": ["R-12", "R-01"]}, headers=MC)
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["status"] == "done" and c["confirmation"] is None and c["requires_confirmation"]
    jr = (await client.get(f"{ACTIONS}/{m}/journal", headers=MC)).json()
    assert ("status", "confirmed", "done") in [
        (e["field"], e["old_value"], e["new_value"]) for e in jr
    ]
    # подтверждение должностью контроля новых рисков сохраняется
    r = await status(client, m, status="confirmed", control_position_key=SAFETY)
    assert r.status_code == 200, r.text
    r = await client.patch(f"{ACTIONS}/{m}", json={"risk_codes": ["R-01", "R-05"]}, headers=MC)
    assert r.json()["status"] == "confirmed"

    # слияние: приёмник подтверждён без должности, источник — оранжевого риска
    q12 = (await client.post(ACTIONS, json={"name": "Осмотр", "risk_codes": ["R-12"]},
                             headers=MC)).json()["code"]  # fmt: skip
    await confirm_yellow(client, q12)
    source = next(c for c in await codes_of(client, "R-01") if c != m)  # оранжевый риск
    merged = await merge(client, q12, source)
    assert merged["status"] == "done" and merged["confirmation"] is None


# ---------- 6. ручные переходы в «Не назначено» ----------


async def test_manual_unassign_forbidden_when_assigned(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m = (await codes_of(client, "R-05"))[0]
    await assign(client, m, TODAY + timedelta(days=5))
    r = await status(client, m, status="unassigned")
    assert r.status_code == 422
    assert "«Запланировано» → «Не назначено»" in r.json()["detail"]
    assert "снимите ответственного или срок" in r.json()["detail"]
    r = await status(client, m, status="cancelled", reason="Дубль")
    assert r.status_code == 200 and "unassigned" not in r.json()["allowed_transitions"]
    r = await status(client, m, status="unassigned")
    assert r.status_code == 422 and "«Отменено» → «Не назначено»" in r.json()["detail"]
    assert (await status(client, m, status="planned")).status_code == 200
    # «Не назначено» — снятием ответственного
    r = await client.patch(f"{ACTIONS}/{m}", json={"responsible_position_key": None}, headers=MC)
    assert r.status_code == 200 and r.json()["status"] == "unassigned"


# ---------- 7. «ждёт подтверждения» ----------


async def test_awaiting_confirmation_only_when_required(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    (yellow,) = await codes_of(client, "R-12")
    orange = (await codes_of(client, "R-01"))[0]
    for code in (yellow, orange):
        await assign(client, code, TODAY + timedelta(days=30), result_comment="Готово")
        for st in ("in_progress", "done"):
            assert (await status(client, code, status=st)).status_code == 200
    mine = (await client.get(f"{API}/my-tasks", headers=MC)).json()
    assert [a["code"] for a in mine["pending"]["confirmations"]] == [orange]
    res = await risk_notifications.run(db, "mc", TODAY, digest=True)
    assert res["digest"]["awaiting_confirmation"] == 1
    n = await db.scalar(select(rm.Notification).where(rm.Notification.kind == "digest"))
    assert n is not None and n.payload["awaiting_confirmation"] == [orange]


# ---------- 8. слияние: юрлица, доказательства, переносы, комитет, ВНД ----------


async def test_merge_carries_entities_evidence_history_refs(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    target = (await codes_of(client, "R-02"))[0]
    (committee,) = await codes_of(client, "R-01", origin="committee")
    (plan,) = await codes_of(client, "R-10", origin="dev_plan")
    entity = (await client.get(f"{API}/legal-entities", headers=MC)).json()[0]
    r = await client.patch(f"{ACTIONS}/{target}", json={"legal_entity_ids": [entity["id"]]},
                           headers=MC)  # fmt: skip
    assert [e["id"] for e in r.json()["legal_entities"]] == [entity["id"]]
    # у источника — доказательство и перенос срока
    r = await client.post(f"{ACTIONS}/{committee}/evidence/link",
                          json={"url": "https://docs.example/act/7"}, headers=MC)  # fmt: skip
    assert r.status_code == 201
    await assign(client, committee, TODAY + timedelta(days=5))
    body = {"due_plan": (TODAY + timedelta(days=9)).isoformat(), "reason": "Ждём подрядчика"}
    assert (
        await client.post(f"{ACTIONS}/{committee}/reschedule", json=body, headers=MC)
    ).status_code == 200

    c = await merge(client, target, committee, plan)
    assert c["legal_entities"] == []  # у источников «все» — у приёмника тоже «все»
    assert [e["url"] for e in c["evidence"]] == ["https://docs.example/act/7"]
    assert [d["reason"] for d in c["due_changes"]] == ["Ждём подрядчика"]
    assert c["committee_record_code"] == "K-001" and c["vnd_id"] is not None
    src = await card(client, committee)
    assert src["evidence"] == [] and src["due_changes"] == []


# ---------- 13. фактическая дата, напоминания соисполнителям ----------


async def test_due_fact_not_in_future(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m = (await codes_of(client, "R-05"))[0]
    await assign(client, m, result_comment="Готово")
    assert (await status(client, m, status="in_progress")).status_code == 200
    tomorrow = (TODAY + timedelta(days=1)).isoformat()
    r = await status(client, m, status="done", due_fact=tomorrow)
    assert r.status_code == 422 and "позже сегодняшней" in r.json()["detail"]
    assert (await status(client, m, status="done", due_fact=TODAY.isoformat())).status_code == 200
    r = await client.patch(f"{ACTIONS}/{m}", json={"due_fact": tomorrow}, headers=MC)
    assert r.status_code == 422
    r = await client.patch(f"{ACTIONS}/{m}", json={"priority": f"Срочно, {FIO}"}, headers=MC)
    assert r.status_code == 422  # ФИО в приоритете


async def test_reminder_reaches_co_executors(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m = (await codes_of(client, "R-05"))[0]
    await assign(client, m, TODAY + timedelta(days=2), co_executor_keys=[SAFETY])
    res = await risk_notifications.run(db, "mc", TODAY, digest=False)
    assert res["reminders"] == [m]
    admin_id = await db.scalar(select(User.id).where(User.login == "mc_admin"))
    body = {"position_key": SAFETY, "user_id": str(admin_id), "started_on": TODAY.isoformat()}
    assert (await client.post(f"{API}/assignments", json=body, headers=MC)).status_code == 201
    feed = (await client.get(f"{API}/notifications", headers=MC)).json()
    (n,) = [x for x in feed["items"] if x["kind"] == "reminder"]
    assert n["position_key"] == CHIEF and n["payload"]["position_keys"] == [CHIEF, SAFETY]


# ---------- 10. доказательства: имя файла, ссылки, очистка тома ----------


async def test_evidence_name_masked_in_download_and_links(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m = (await codes_of(client, "R-01"))[0]
    url = f"{ACTIONS}/{m}/evidence"
    r = await client.post(url, files={"file": (f"Акт {FIO}.pdf", PDF, "application/pdf")},
                          headers=MC)  # fmt: skip
    assert r.status_code == 201, r.text
    r = await client.get(f"{url}/{r.json()['id']}", headers=MC)
    disposition = r.headers["content-disposition"]
    assert "Тестов" not in disposition and quote("Тестов") not in disposition
    assert quote("[ФИО скрыто]", safe="") in disposition
    assert all(32 <= ord(c) < 127 for c in disposition)

    for bad in ("javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi",
                "https://user:pass@docs.example/a", "https://user@docs.example/a",
                "https://docs.example/Тестов%20Т.Т./act", "https://docs.example/a b",
                "https://docs.example:99999/a"):  # fmt: skip
        r = await client.post(f"{url}/link", json={"url": bad}, headers=MC)
        assert r.status_code == 422, (bad, r.text)
    r = await client.post(f"{url}/link", json={"url": "HTTPS://Docs.Example/act?id=1"},
                          headers=MC)  # fmt: skip
    assert r.status_code == 201 and r.json()["url"] == "https://Docs.Example/act?id=1"


async def test_evidence_gc(
    client: httpx.AsyncClient,
    db: AsyncSession,
    contour_users: dict[str, Any],
    evidence_dir: Path,  # noqa: F811
):
    await imported(client, db)
    m = (await codes_of(client, "R-01"))[0]
    files = {"file": ("a.pdf", PDF, "application/pdf")}
    r = await client.post(f"{ACTIONS}/{m}/evidence", files=files, headers=MC)
    assert r.status_code == 201
    base = evidence_dir / "mc"
    (kept,) = list(base.iterdir())
    assert oct(base.stat().st_mode & 0o777) == oct(0o700)
    assert oct(kept.stat().st_mode & 0o777) == oct(0o600)
    old = time.time() - 2 * 3600
    orphan, tmp, fresh = base / ("a" * 32), base / ("b" * 32 + ".tmp"), base / ("c" * 32)
    for p in (orphan, tmp, fresh):
        p.write_bytes(b"x")
    for p in (orphan, tmp, kept):
        os.utime(p, (old, old))
    dry = await risk_evidence.collect_garbage(db, dry_run=True)
    assert dry == {"orphans": 1, "tmp": 1, "kept": 2} and orphan.exists() and tmp.exists()
    assert await risk_evidence.collect_garbage(db) == dry
    assert sorted(p.name for p in base.iterdir()) == sorted([kept.name, fresh.name])


async def test_list_limits(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    assert (await client.get(ACTIONS, params={"limit": 5001}, headers=MC)).status_code == 422
    page = (await client.get(ACTIONS, params={"limit": 2}, headers=MC)).json()
    assert len(page["items"]) == 2 and page["total"] > 2
    r = await client.get(f"{API}/tasks", params={"limit": 5001}, headers=MC)
    assert r.status_code == 422
