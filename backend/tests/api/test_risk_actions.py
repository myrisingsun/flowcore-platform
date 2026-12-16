"""Мероприятия и контроль исполнения (спринт 20, FR-A-01…11) на синтетической книге v3:
происхождение после импорта, флаг «Нет плана» по правилам зон, статусы и подтверждение
контролем, перенос срока, «Неназначенные», массовое назначение, слияние дублей (и повторная
загрузка книги), задачи и «Мои задачи», уведомления, черновик «Результат за месяц»,
доказательства (файл/ссылка), ФИО, изоляция контура и доступ. Данные вымышленные."""

import asyncio
import io
import json
import zipfile
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import (
    RiskActionBulkOut,
    RiskActionCardOut,
    RiskActionListOut,
    RiskEvidenceOut,
    RiskMonthlyDraftOut,
    RiskMyTasksOut,
    RiskNotificationFeedOut,
    RiskNotificationRunOut,
    RiskTaskOut,
    RiskUnassignedGroupOut,
)
from app.cli import main as cli_main
from app.core.clock import today_local
from app.core.config import get_settings
from app.db import risk_models as rm
from app.db.models import ChangeLog, User
from app.domain.risk import contains_person_name
from app.services import risk_notifications
from tests.api.test_risk_export import apply, export, reimport
from tests.api.test_risk_import import DEV, MC, login, seed_mc, upload
from tests.fixtures.risk_v3_book import (
    COMMITTEE,
    EXPECTED_COUNTS,
    ORANGE,
    PLAN,
    RED,
    RISKS,
    BookOptions,
    build_book,
    risk_set,
)

API = "/api/v1/risk"
ACTIONS = f"{API}/actions"
CHIEF, SAFETY = "mc-chief", "mc-safety"  # должности seed_mc
FIO = "Тестов Т.Т."  # синтетическое ФИО (детектор ФИО)
TODAY = today_local()  # «сегодня» сервиса — по его часовому поясу


@pytest.fixture(autouse=True)
def evidence_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "evidence"
    monkeypatch.setenv("RISK_EVIDENCE_DIR", str(path))
    get_settings.cache_clear()
    yield path
    get_settings.cache_clear()


async def imported(
    client: httpx.AsyncClient, db: AsyncSession, opts: BookOptions | None = None
) -> dict[str, Any]:
    await seed_mc(db)
    await login(client, "mc_admin")
    r = await upload(client, build_book(opts))
    assert r.status_code == 201, r.text
    return r.json()


async def actions(client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
    r = await client.get(ACTIONS, params=params, headers=MC)
    assert r.status_code == 200, r.text
    RiskActionListOut.model_validate(r.json())
    return r.json()


async def card(client: httpx.AsyncClient, code: str) -> dict[str, Any]:
    r = await client.get(f"{ACTIONS}/{code}", headers=MC)
    assert r.status_code == 200, r.text
    RiskActionCardOut.model_validate(r.json())
    return r.json()


async def risk(client: httpx.AsyncClient, code: str) -> dict[str, Any]:
    r = await client.get(f"{API}/risks/{code}", headers=MC)
    assert r.status_code == 200, r.text
    return r.json()


async def codes_of(client: httpx.AsyncClient, risk_code: str, origin: str = "registry_q") -> list:
    items = (await actions(client, risk_code=risk_code, origin=origin))["items"]
    return [a["code"] for a in items]


async def assign(
    client: httpx.AsyncClient, code: str, due: date | None = None, **extra: Any
) -> dict[str, Any]:
    body = {"responsible_position_key": CHIEF, "due_plan": (due or TODAY).isoformat(), **extra}
    r = await client.patch(f"{ACTIONS}/{code}", json=body, headers=MC)
    assert r.status_code == 200, r.text
    return r.json()


async def status(client: httpx.AsyncClient, code: str, **body: Any) -> httpx.Response:
    return await client.post(f"{ACTIONS}/{code}/status", json=body, headers=MC)


def zone_of(r: Any) -> str:
    return {ORANGE: "orange", RED: "red"}.get(r.zone, "other")


# ---------- импорт: происхождение и «Нет плана» ----------


async def test_import_origins_and_no_plan(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    report = await imported(client, db)
    with_plan = sum(1 for c in COMMITTEE if c[6])
    counts = {o: (await actions(client, origin=o))["total"] for o in
              ("registry_q", "dev_plan", "committee", "manual")}  # fmt: skip
    assert counts == {
        "registry_q": EXPECTED_COUNTS["actions"],
        "dev_plan": len(PLAN),
        "committee": with_plan,
        "manual": 0,
    }
    all_items = await actions(client)
    assert all_items["total"] == sum(counts.values())
    assert {a["status"] for a in all_items["items"]} == {"unassigned"}
    assert all_items["metrics"]["without_responsible"] == all_items["total"]

    strict = {r.code for r in RISKS if zone_of(r) != "other"}
    flagged = (await client.get(f"{API}/risks", params={"no_plan": "true"}, headers=MC)).json()
    assert {r["code"] for r in flagged["items"]} == strict
    assert report["report"]["summary"]["no_plan"] == len(strict)
    r01 = await risk(client, "R-01")
    assert r01["no_plan"] and r01["plan_gaps"] == ["no_plan"]
    assert not (await risk(client, "R-12"))["no_plan"]  # жёлтая — план не обязателен
    assert {a["code"] for a in r01["actions"]} >= set(await codes_of(client, "R-01"))
    assert "due_plan" in r01["actions"][0] and "overdue" in r01["actions"][0]


async def test_import_risk_set_all_orange_flagged(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Критерий: после импорта все оранжевые риски (в книге v3 — 16) получают «Нет плана»."""
    report = await imported(client, db, BookOptions(items=risk_set()))
    orange = (await client.get(f"{API}/risks", params={"zone": "orange"}, headers=MC)).json()
    assert orange["total"] == 16
    assert all(r["no_plan"] for r in orange["items"])
    flagged = (await client.get(f"{API}/risks", params={"no_plan": "true"}, headers=MC)).json()
    assert flagged["total"] == 16 == report["report"]["summary"]["no_plan"]
    # повторная загрузка той же книги флаг сохраняет
    assert (await upload(client, build_book(BookOptions(items=risk_set())))).status_code == 201
    again = (await client.get(f"{API}/risks", params={"no_plan": "true"}, headers=MC)).json()
    assert again["total"] == 16


async def test_zone_rules_budget_escalation(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m = (await codes_of(client, "R-01"))[0]
    assigned = await assign(client, m, TODAY + timedelta(days=30))
    assert assigned["status"] == "planned"
    assert (await risk(client, "R-01"))["plan_gaps"] == ["no_budget"]  # оранжевая
    r = await client.patch(f"{ACTIONS}/{m}", json={"budget": "150000.50"}, headers=MC)
    assert r.status_code == 200 and r.json()["budget"] == 150000.5
    assert not (await risk(client, "R-01"))["no_plan"]
    assert (
        await status(client, m, status="cancelled", reason="Заменена другой мерой")
    ).status_code == 200
    assert (await risk(client, "R-01"))["plan_gaps"] == ["no_plan"]

    red = (await codes_of(client, "R-05"))[0]  # E3 — красная
    await assign(client, red, TODAY + timedelta(days=10))
    assert (await risk(client, "R-05"))["plan_gaps"] == ["no_escalation"]
    r = await client.patch(f"{ACTIONS}/{red}", json={"escalation": True}, headers=MC)
    assert r.status_code == 200
    assert not (await risk(client, "R-05"))["no_plan"]
    # переоценка в жёлтую зону снимает требования
    r = await client.patch(f"{ACTIONS}/{red}", json={"escalation": False}, headers=MC)
    assert (await risk(client, "R-05"))["no_plan"]
    body = {"consequence_types": ["ОПЕР"], "level": 2, "probability_code": "B",
            "justification": "Пересмотр после мер"}  # fmt: skip
    r = await client.post(f"{API}/risks/R-05/assessments", json=body, headers=MC)
    assert r.status_code == 201, r.text
    assert not (await risk(client, "R-05"))["no_plan"]


# ---------- статусы, подтверждение, задачи ----------


async def test_status_flow_and_confirmation(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m = (await codes_of(client, "R-01"))[0]  # оранжевая, контроль — mc-safety
    r = await status(client, m, status="in_progress")
    assert r.status_code == 422  # «Не назначено» -> «В работе» недопустимо
    r = await status(client, m, status="planned")
    assert r.status_code == 422 and "ответственного" in r.json()["detail"]
    c = await assign(client, m)
    # «Не назначено» — только снятием ответственного или срока
    assert c["status"] == "planned" and c["allowed_transitions"] == ["in_progress", "cancelled"]
    assert (await status(client, m, status="in_progress")).status_code == 200
    r = await status(client, m, status="done")
    assert r.status_code == 422 and "результат" in r.json()["detail"]
    r = await client.patch(f"{ACTIONS}/{m}", json={"result_comment": "Акт обхода"}, headers=MC)
    assert r.status_code == 200
    r = await status(client, m, status="done")
    assert r.status_code == 200 and r.json()["due_fact"] == TODAY.isoformat()
    assert r.json()["requires_confirmation"]
    assert r.json()["control_position_keys"] == [SAFETY]

    # критерий: мера оранжевого риска не уходит в «Подтверждено» без контроля
    r = await status(client, m, status="confirmed")
    assert r.status_code == 422 and "контрол" in r.json()["detail"]
    r = await status(client, m, status="confirmed", control_position_key=CHIEF)
    assert r.status_code == 422
    r = await status(client, m, status="confirmed", control_position_key=SAFETY, comment="Принято")
    assert r.status_code == 200, r.text
    conf = r.json()["confirmation"]
    assert conf["position_key"] == SAFETY and conf["position"]["name"] == "Инженер по охране труда"
    # возврат — только с комментарием, подтверждение снимается
    assert (await status(client, m, status="in_progress")).status_code == 422
    r = await status(client, m, status="in_progress", comment="Нужны фото")
    assert r.status_code == 200 and r.json()["confirmation"] is None
    assert r.json()["due_fact"] is None
    jr = (await client.get(f"{ACTIONS}/{m}/journal", headers=MC)).json()
    assert ("status", "confirmed", "in_progress") in [
        (e["field"], e["old_value"], e["new_value"]) for e in jr
    ]
    assert (await status(client, m, status="cancelled")).status_code == 422  # без причины
    r = await status(client, m, status="cancelled", reason=f"Решил {FIO}")
    assert r.status_code == 422  # ФИО в причине


async def test_reassess_task_and_my_tasks(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    (m,) = await codes_of(client, "R-12")  # жёлтая, одна мера
    await assign(client, m, result_comment="Обход выполнен")
    for st in ("in_progress", "done"):
        assert (await status(client, m, status=st)).status_code == 200
    r = await status(client, m, status="confirmed")  # жёлтая — подтверждение без должности
    assert r.status_code == 200 and not r.json()["requires_confirmation"]
    tasks = (await client.get(f"{API}/tasks", params={"status": "open"}, headers=MC)).json()
    (task,) = [RiskTaskOut.model_validate(t) for t in tasks]
    assert (task.risk_code, task.kind, task.position_key) == ("R-12", "reassess", CHIEF)

    mine = (await client.get(f"{API}/my-tasks", headers=MC)).json()
    RiskMyTasksOut.model_validate(mine)
    assert mine["scope"] == "all" and mine["position_keys"] == []
    assert [t["risk_code"] for t in mine["pending"]["reassess"]] == ["R-12"]
    assert mine["counts"]["unassigned"] > 0 and mine["counts"]["risks"] == len(RISKS)

    # назначение учётной записи на должность -> «Мои задачи» по должности
    admin_id = await db.scalar(select(User.id).where(User.login == "mc_admin"))
    body = {"position_key": SAFETY, "user_id": str(admin_id), "started_on": TODAY.isoformat()}
    assert (await client.post(f"{API}/assignments", json=body, headers=MC)).status_code == 201
    other = (await codes_of(client, "R-08"))[0]  # владелец — охрана труда
    await assign(client, other, responsible_position_key=SAFETY)
    mine = (await client.get(f"{API}/my-tasks", headers=MC)).json()
    assert mine["scope"] == "positions" and mine["position_keys"] == [SAFETY]
    assert [a["code"] for a in mine["actions"]] == [other]
    assert {r["owner_position_key"] for r in mine["risks"]} == {SAFETY}
    assert mine["pending"]["reassess"] == []  # задача — у главного инженера

    # переоценка закрывает задачу
    body = {"consequence_types": ["БЕЗ"], "level": 2, "probability_code": "A",
            "justification": "После мер"}  # fmt: skip
    assert (
        await client.post(f"{API}/risks/R-12/assessments", json=body, headers=MC)
    ).status_code == 201
    tasks = (await client.get(f"{API}/tasks", headers=MC)).json()
    assert [t["status"] for t in tasks] == ["done"]
    jr = (await client.get(f"{API}/risks/R-12/journal", headers=MC)).json()
    assert ("risk_task", "reassess", "open", "done") in [
        (e["entity"], e["field"], e["old_value"], e["new_value"]) for e in jr
    ]
    r = await client.patch(f"{API}/tasks/{tasks[0]['id']}", json={"status": "done"}, headers=MC)
    assert r.status_code == 409


# ---------- просрочка, перенос срока ----------


async def test_overdue_and_reschedule(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    m1, m2 = (await codes_of(client, "R-05"))[:2]
    await assign(client, m1, TODAY - timedelta(days=4))
    await assign(client, m2, TODAY + timedelta(days=4))
    c = await card(client, m1)
    assert c["overdue"] and c["overdue_days"] == 4
    late = await actions(client, overdue="true")
    assert [a["code"] for a in late["items"]] == [m1] and late["metrics"]["overdue"] == 1
    # срок назначен — меняется только переносом с причиной
    r = await client.patch(f"{ACTIONS}/{m2}", json={"due_plan": TODAY.isoformat()}, headers=MC)
    assert r.status_code == 422 and "reschedule" in r.json()["detail"]
    r = await client.post(f"{ACTIONS}/{m2}/reschedule", json={"due_plan": TODAY.isoformat()},
                          headers=MC)  # fmt: skip
    assert r.status_code == 422  # без причины
    for i in range(1, 4):
        body = {"due_plan": (TODAY + timedelta(days=4 + i)).isoformat(), "reason": f"Поставка {i}"}
        r = await client.post(f"{ACTIONS}/{m2}/reschedule", json=body, headers=MC)
        assert r.status_code == 200, r.text
        assert (r.json()["transfers"], r.json()["frequent_transfers"]) == (i, i >= 3)
    c = await card(client, m2)
    assert [d["number"] for d in c["due_changes"]] == [1, 2, 3]
    assert c["due_changes"][0]["reason"] == "Поставка 1"
    frequent = await actions(client, frequent_transfers="true")
    assert [a["code"] for a in frequent["items"]] == [m2]
    assert frequent["metrics"]["avg_transfers"] == 3
    body = {"due_plan": TODAY.isoformat(), "reason": f"Просил {FIO}"}
    r = await client.post(f"{ACTIONS}/{m2}/reschedule", json=body, headers=MC)
    assert r.status_code == 422  # ФИО в причине
    rows = await db.scalar(select(func.count()).select_from(rm.ActionDueChange))
    assert rows == 3


# ---------- «Неназначенные», массовое назначение, слияние ----------


async def test_unassigned_bulk_and_merge(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    book = await imported(client, db)
    assert book
    r = await client.get(f"{ACTIONS}/unassigned", headers=MC)
    groups = [RiskUnassignedGroupOut.model_validate(g) for g in r.json()]
    chief = next(g for g in groups if g.owner_position_key == CHIEF)
    assert chief.label == "Главный инженер" and "R-01" in chief.risks
    r = await client.get(f"{ACTIONS}/unassigned", params={"owner_position_key": SAFETY},
                         headers=MC)  # fmt: skip
    assert {g["owner_position_key"] for g in r.json()} == {SAFETY}

    codes = [a.code for a in chief.actions[:3]]
    body = {"codes": codes, "responsible_position_key": CHIEF,
            "due_plan": (TODAY + timedelta(days=20)).isoformat()}  # fmt: skip
    r = await client.post(f"{ACTIONS}/bulk-assign", json=body, headers=MC)
    out = RiskActionBulkOut.model_validate(r.json())
    assert (out.actions, out.changed, out.planned) == (3, 3, 3)
    entries = await db.scalar(
        select(func.count()).where(ChangeLog.entity == "risk_action", ChangeLog.field == "status")
    )
    assert entries == 3  # журнал — на каждое мероприятие
    # смена назначенного срока без причины — 422, ничего не меняется
    body["due_plan"] = (TODAY + timedelta(days=40)).isoformat()
    r = await client.post(f"{ACTIONS}/bulk-assign", json=body, headers=MC)
    assert r.status_code == 422 and len(r.json()["errors"]) == 3
    r = await client.post(f"{ACTIONS}/bulk-assign", json={**body, "reason": "Перенос плана"},
                          headers=MC)  # fmt: skip
    assert r.status_code == 200 and (await card(client, codes[0]))["transfers"] == 1
    r = await client.post(f"{ACTIONS}/bulk-assign", json={"codes": ["M-9999"],
                          "due_plan": TODAY.isoformat()}, headers=MC)  # fmt: skip
    assert r.status_code == 422
    too_many = {"codes": [f"M-{i:04d}" for i in range(1, 202)], "due_plan": TODAY.isoformat()}
    assert (
        await client.post(f"{ACTIONS}/bulk-assign", json=too_many, headers=MC)
    ).status_code == 422

    # критерий: слияние двух мер оставляет одну с двумя рисками
    target, source = (await codes_of(client, "R-02"))[0], (await codes_of(client, "R-07"))[0]
    r = await client.post(f"{ACTIONS}/merge", json={"target_code": target,
                          "source_codes": [source]}, headers=MC)  # fmt: skip
    assert r.status_code == 200, r.text
    merged = r.json()
    assert [x["code"] for x in merged["risks"]] == ["R-02", "R-07"]
    assert merged["merged_from"] == [source]
    src = await card(client, source)
    assert src["merged_into"] == target and src["risks"] == []
    assert source not in [a["code"] for a in (await actions(client))["items"]]
    assert [a["code"] for a in (await actions(client, merged="only"))["items"]] == [source]
    assert source not in [a["code"] for a in (await risk(client, "R-07"))["actions"]]
    r = await client.patch(f"{ACTIONS}/{source}", json={"name": "Правка"}, headers=MC)
    assert r.status_code == 409  # слитая мера не правится
    r = await client.post(f"{ACTIONS}/merge", json={"target_code": target,
                          "source_codes": [target]}, headers=MC)  # fmt: skip
    assert r.status_code == 422
    # повторная загрузка книги: связи слитой меры остаются у приёмника
    assert (await upload(client, build_book())).status_code == 201
    again = await card(client, target)
    assert [x["code"] for x in again["risks"]] == ["R-02", "R-07"]
    assert (await card(client, source))["risks"] == []
    n = await db.scalar(select(func.count()).select_from(rm.Action))
    assert n == (await actions(client, merged="include"))["total"]  # мера не удалена


async def test_create_patch_delete_manual(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    types = (await client.get(f"{API}/dictionaries/action_types", headers=MC)).json()
    body = {"name": "Страхование ответственности", "risk_codes": ["R-01", "r-3"],
            "effect": "consequence", "responsible_position_key": CHIEF,
            "co_executor_keys": [SAFETY], "due_plan": (TODAY + timedelta(days=60)).isoformat(),
            "budget": "250000", "legal_entity_ids": []}  # fmt: skip
    r = await client.post(ACTIONS, json=body, headers=MC)
    assert r.status_code == 201, r.text
    c = r.json()
    assert c["origin"] == "manual" and c["status"] == "planned"
    assert [x["code"] for x in c["risks"]] == ["R-01", "R-03"]
    assert c["co_executors"][0]["key"] == SAFETY and c["budget"] == 250000
    # типы мероприятий FR-A-01: три из книги + недостающие по смыслу базовые
    assert {t["name"] for t in types} == {
        "Мера предупреждения (контроль)", "Превентивная мера комитета",
        "Разработка ВНД / реестра", "Переложение — страхование", "Переложение — договор",
        "Решение комитета", "Реагирование",
    }  # fmt: skip
    ins = next(t for t in types if t["name"] == "Переложение — страхование")
    r = await client.patch(f"{ACTIONS}/{c['code']}", json={"action_type_id": ins["id"]},
                           headers=MC)  # fmt: skip
    assert r.json()["action_type"]["kind"] == "transfer_insurance"
    entity = (await client.get(f"{API}/legal-entities", headers=MC)).json()[0]
    r = await client.patch(f"{ACTIONS}/{c['code']}", json={"legal_entity_ids": [entity["id"]]},
                           headers=MC)  # fmt: skip
    assert [e["id"] for e in r.json()["legal_entities"]] == [entity["id"]]
    flt = await actions(client, legal_entity_id=entity["id"], origin="manual")
    assert flt["total"] == 1
    assert (await actions(client, subdivision_id=999999, origin="manual"))["total"] == 0
    assert (await actions(client, zone="orange", origin="manual"))["total"] == 1

    for bad in ({"name": f"Мера {FIO}", "risk_codes": ["R-01"]},
                {"name": "Мера", "risk_codes": []},
                {"name": "Мера", "risk_codes": ["R-99"]},
                {"name": "Мера", "risk_codes": ["R-01"], "responsible_position_key": "nope"},
                {"name": "Мера", "risk_codes": ["R-01"], "budget": "-1"},
                {"name": "Мера", "risk_codes": ["R-01"], "budget": "Infinity"},
                {"name": "Мера", "risk_codes": ["R-01"], "budget": "NaN"},
                {"name": "Мера", "risk_codes": ["R-01"], "budget": "1e400"},
                {"name": "Мера", "risk_codes": ["R-01"], "budget": "1234567890123456"},
                {"name": "Мера", "risk_codes": ["R-01"], "budget": "1.005"}):  # fmt: skip
        assert (await client.post(ACTIONS, json=bad, headers=MC)).status_code == 422, bad

    imported_code = (await codes_of(client, "R-01"))[0]
    r = await client.delete(f"{ACTIONS}/{imported_code}", headers=MC)
    assert r.status_code == 409
    r = await client.delete(f"{ACTIONS}/{c['code']}", headers=MC)
    assert r.status_code == 204
    assert (await client.get(f"{ACTIONS}/{c['code']}", headers=MC)).status_code == 404
    jr = await db.scalar(
        select(func.count()).where(
            ChangeLog.entity == "risk_action", ChangeLog.entity_key == c["code"]
        )  # fmt: skip
    )
    assert jr and jr > 0


# ---------- уведомления ----------


async def test_notifications(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any], capsys: Any
):
    await imported(client, db)
    monday = date(2026, 10, 19)
    m1, m2, m3 = (await codes_of(client, "R-05"))[:3]
    await assign(client, m1, monday - timedelta(days=2))  # просрочено
    await assign(client, m2, monday + timedelta(days=3))  # напоминание за 7 дней
    await assign(client, m3, monday + timedelta(days=20), result_comment="Готово")
    for st in ("in_progress", "done"):
        assert (await status(client, m3, status=st)).status_code == 200  # ждёт подтверждения

    res = await risk_notifications.run(db, "mc", monday, digest=None)
    RiskNotificationRunOut.model_validate(res)
    assert res["reminders"] == [m2]
    assert res["digest"] == {"key": "digest:2026-W43", "created": True, "overdue": 1,
                             "due_soon": 1, "awaiting_confirmation": 1}  # fmt: skip
    again = await risk_notifications.run(db, "mc", monday, digest=None)
    assert again["reminders"] == [] and again["digest"]["created"] is False
    tuesday = await risk_notifications.run(db, "mc", monday + timedelta(days=1), digest=None)
    assert tuesday["digest"] is None  # дайджест — в день недели из настроек

    feed = (await client.get(f"{API}/notifications", headers=MC)).json()
    RiskNotificationFeedOut.model_validate(feed)
    assert feed["unread"] == 2 and {n["kind"] for n in feed["items"]} == {"digest", "reminder"}
    for n in feed["items"]:
        assert not contains_person_name(n["body"]) and n["deliveries"]["in_app"]["status"]
    digest = next(n for n in feed["items"] if n["kind"] == "digest")
    assert m1 in digest["body"] and "Просрочено: 1" in digest["body"]
    r = await client.post(f"{API}/notifications/{digest['id']}/read", headers=MC)
    assert r.status_code == 200 and r.json()["read"]
    unread = (await client.get(f"{API}/notifications", params={"unread_only": "true"},
                               headers=MC)).json()  # fmt: skip
    assert [n["kind"] for n in unread["items"]] == ["reminder"]
    assert (await client.post(f"{API}/notifications/read-all", headers=MC)).json() == {"marked": 1}
    assert (await client.post(f"{API}/notifications/999999/read", headers=MC)).status_code == 404

    # N настраивается: за 2 дня напоминания по сроку через 3 дня нет
    s = await client.put(f"{API}/notifications/settings", json={"reminder_days": 2}, headers=MC)
    assert s.status_code == 200 and s.json()["reminder_days"] == 2
    assert s.json()["channels"] == ["in_app"]
    m4 = (await codes_of(client, "R-01"))[0]
    await assign(client, m4, monday + timedelta(days=3))
    res = await risk_notifications.run(db, "mc", monday, digest=False)
    assert res["reminders"] == [] and res["digest"] is None
    res = await risk_notifications.run(db, "mc", monday + timedelta(days=1), digest=False)
    assert res["reminders"] == [m4]

    # «сформировать сейчас» — обновляет дайджест недели
    r = await client.post(f"{API}/notifications/run", json={"digest": True}, headers=MC)
    assert r.status_code == 200 and r.json()["digest"]["key"].startswith("digest:")
    logged = await db.scalar(select(func.count()).where(ChangeLog.entity == "risk_notification"))
    assert logged and logged >= 3
    # CLI для планировщика: только счётчики. Дата — понедельник прошедшей недели, которая не
    # совпадёт с текущей («сформировать сейчас» выше создаёт дайджест сегодняшней недели)
    args = ["risk-digest", "--contour", "mc", "--date", "2026-01-05"]
    await asyncio.to_thread(cli_main, [*args, "--no-digest"])
    out = capsys.readouterr().out
    assert "Контур mc, 2026-01-05" in out and "дайджест не формировался" in out
    await asyncio.to_thread(cli_main, args)  # понедельник — день дайджеста
    assert "дайджест digest:2026-W02 (создан)" in capsys.readouterr().out
    keys = set((await db.execute(select(rm.Notification.dedup_key))).scalars())
    assert "digest:2026-W02" in keys


async def test_cli_digest_contours_independent(
    db: AsyncSession,
    contour_users: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
):
    """Сбой одного контура не мешает другому: mc получает дайджест, CLI завершается с кодом 1,
    в журнале — контур и класс исключения."""
    real = risk_notifications.run

    async def flaky(session: AsyncSession, contour: str, *a: Any, **kw: Any) -> dict[str, Any]:
        if contour == "developer":
            raise RuntimeError("Синт-текст не для журнала")
        return await real(session, contour, *a, **kw)

    monkeypatch.setattr(risk_notifications, "run", flaky)
    argv = ["risk-digest", "--date", "2026-02-02", "--digest"]
    with pytest.raises(SystemExit) as exc:
        await asyncio.to_thread(cli_main, argv)
    assert exc.value.code == 1
    cap = capsys.readouterr()
    assert "Контур mc, 2026-02-02" in cap.out and "developer" in cap.err
    keys = set(
        (
            await db.execute(
                select(rm.Notification.contour).where(
                    rm.Notification.dedup_key == "digest:2026-W06"
                )
            )
        ).scalars()
    )
    assert keys == {"mc"}
    rec = next(
        json.loads(ln) for ln in cap.out.splitlines() if "risk_digest_failed" in ln
    )  # JSON-лог CLI идёт в stdout
    assert (rec["contour"], rec["error"]) == ("developer", "RuntimeError")
    assert "Синт" not in cap.out + cap.err


# ---------- выгрузка «v3+» (лист 11) и обратная загрузка ----------


async def test_export_sheet_and_reimport_status_rules(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    planned, done, late = (await codes_of(client, "R-05"))[:3]
    await assign(client, planned, TODAY + timedelta(days=5))
    await assign(client, done, result_comment="Готово")
    for st in ("in_progress", "done"):
        assert (await status(client, done, status=st)).status_code == 200
    await assign(client, late, TODAY - timedelta(days=2))
    body = {"due_plan": (TODAY - timedelta(days=1)).isoformat(), "reason": "Задержка"}
    assert (
        await client.post(f"{ACTIONS}/{late}/reschedule", json=body, headers=MC)
    ).status_code == 200
    data = await export(client)
    wb = load_workbook(io.BytesIO(data))
    ws = wb.worksheets[11]
    rows = {r[0].value: r for r in ws.iter_rows(min_row=3) if r[0].value}
    head = next(r for r in ws.iter_rows(min_row=1, max_row=5) if r[0].value == "Код")
    tail = ["Ответственный (должность)", "Срок план", "Срок факт", "Переносов", "Просрочено",
            "Бюджет, ₽"]  # fmt: skip
    assert [c.value for c in head][-6:] == tail
    assert rows[late][9].value == "Главный инженер" and rows[late][12].value == 1
    assert rows[late][13].value == "да" and rows[planned][13].value is None
    assert rows[done][4].value == "Выполнено"

    rows[planned][4].value = "В работе"  # допустимый переход
    rows[done][4].value = "Подтверждено"  # подтверждение — только в карточке
    rows[late][4].value = "Отменено"  # отмена — с причиной, из файла нельзя
    buf = io.BytesIO()
    wb.save(buf)
    r = await reimport(client, buf.getvalue())
    assert r.status_code == 201, r.text
    items = {i["action_code"]: i for i in r.json()["items"] if i["kind"] == "action_field"}
    assert items[planned]["applicable"]
    assert not items[done]["applicable"] and "карточке" in items[done]["note"]
    assert not items[late]["applicable"] and "причину" in items[late]["note"]
    ok = await apply(client, r.json()["id"], [items[planned]["id"]])
    assert ok.status_code == 200 and ok.json()["actions_changed"] == 1
    assert (await card(client, planned))["status"] == "in_progress"
    assert (await card(client, done))["status"] == "done"


# ---------- черновик «Результат за месяц» ----------


async def test_monthly_result_draft(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    done, late = (await codes_of(client, "R-01"))[:2]
    await assign(client, done, result_comment="Сделано")
    for st in ("in_progress", "done"):
        assert (await status(client, done, status=st)).status_code == 200
    await assign(client, late, TODAY - timedelta(days=3))
    r = await client.get(f"{API}/committee/records/K-001/monthly-result-draft", headers=MC)
    assert r.status_code == 200, r.text
    d = RiskMonthlyDraftOut.model_validate(r.json())
    assert [x.code for x in d.done] == [done] and [x.code for x in d.overdue] == [late]
    assert f"Выполнено: {done}" in d.draft and f"Просрочено: {late}" in d.draft
    r = await client.patch(f"{API}/committee/records/K-001", json={"monthly_result": d.draft},
                           headers=MC)  # fmt: skip
    assert r.status_code == 200 and r.json()["monthly_result"] == d.draft
    r = await client.get(f"{API}/committee/records/K-099/monthly-result-draft", headers=MC)
    assert r.status_code == 404


# ---------- доказательства ----------


def office(kind: str, *, macro: bool = False) -> bytes:
    if kind == "xlsx":
        buf = io.BytesIO()
        Workbook().save(buf)
        return buf.getvalue()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", "<document/>")
        if macro:
            z.writestr("word/vbaProject.bin", b"\x00")
    return buf.getvalue()


PDF = b"%PDF-1.4\n%synthetic\n"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


async def test_evidence_files_and_links(
    client: httpx.AsyncClient,
    db: AsyncSession,
    contour_users: dict[str, Any],
    evidence_dir: Path,
):
    await imported(client, db)
    m = (await codes_of(client, "R-01"))[0]
    url = f"{ACTIONS}/{m}/evidence"
    r = await client.post(url, files={"file": (f"Акт {FIO}.pdf", PDF, "application/pdf")},
                          headers=MC)  # fmt: skip
    assert r.status_code == 201, r.text
    ev = RiskEvidenceOut.model_validate(r.json())
    assert ev.kind == "file" and ev.content_type == "application/pdf" and ev.size_bytes == len(PDF)
    assert ev.file_name is not None and "Тестов" not in ev.file_name  # ФИО маскированы
    stored = list((evidence_dir / "mc").iterdir())
    assert len(stored) == 1 and len(stored[0].name) == 32 and "Акт" not in stored[0].name
    assert stored[0].read_bytes() == PDF
    jr = (await client.get(f"{ACTIONS}/{m}/journal", headers=MC)).json()
    assert all("Тестов" not in (e["new_value"] or "") for e in jr)

    r = await client.get(f"{url}/{ev.id}", headers=MC)
    assert r.status_code == 200 and r.content == PDF
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-disposition"].startswith("attachment;")
    assert r.headers["content-type"].startswith("application/pdf")

    jpg = b"\xff\xd8\xff\xe0" + b"0" * 10
    for name, data in (("photo.png", PNG), ("note.docx", office("docx")),
                       ("table.xlsx", office("xlsx")), ("photo.JPG", jpg)):  # fmt: skip
        r = await client.post(url, files={"file": (name, data, "application/octet-stream")},
                              headers=MC)  # fmt: skip
        assert r.status_code == 201, (name, r.text)
    for name, data, code in (
        ("fake.pdf", PNG, 422),  # сигнатура не совпадает с расширением
        ("script.exe", PDF, 422),
        ("macro.docx", office("docx", macro=True), 422),
        ("empty.pdf", b"", 422),
        ("big.pdf", PDF + b"0" * (20 * 1024 * 1024), 413),
    ):
        r = await client.post(url, files={"file": (name, data, "application/pdf")}, headers=MC)
        assert r.status_code == code, (name, r.status_code)
    assert len(list((evidence_dir / "mc").iterdir())) == 5

    r = await client.post(f"{url}/link", json={"url": "https://docs.example/act/1",
                          "title": "Акт в СЭД"}, headers=MC)  # fmt: skip
    assert r.status_code == 201 and r.json()["kind"] == "link"
    link_id = r.json()["id"]
    bad = await client.post(f"{url}/link", json={"url": "ftp://x/y"}, headers=MC)
    assert bad.status_code == 422
    assert (await client.get(f"{url}/{link_id}", headers=MC)).status_code == 404
    c = await card(client, m)
    assert len(c["evidence"]) == 6

    # доказательство открывается только по своему мероприятию и в контуре mc
    other = (await codes_of(client, "R-02"))[0]
    assert (await client.get(f"{ACTIONS}/{other}/evidence/{ev.id}", headers=MC)).status_code == 404
    r = await client.get(f"{url}/{ev.id}", headers=DEV)
    assert r.status_code in (403, 404)

    r = await client.delete(f"{url}/{ev.id}", headers=MC)
    assert r.status_code == 204
    assert len(list((evidence_dir / "mc").iterdir())) == 4
    assert (await client.get(f"{url}/{ev.id}", headers=MC)).status_code == 404
    # результат выполненной меры: последнее доказательство не удаляется
    await assign(client, m)
    assert (await status(client, m, status="in_progress")).status_code == 200
    assert (await status(client, m, status="done")).status_code == 200  # результат — файлы
    ids = [e["id"] for e in (await card(client, m))["evidence"]]
    for eid in ids[:-1]:
        assert (await client.delete(f"{url}/{eid}", headers=MC)).status_code == 204
    assert (await client.delete(f"{url}/{ids[-1]}", headers=MC)).status_code == 409


# ---------- доступ и изоляция контура ----------


async def test_access_and_isolation(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    assert (await client.get(ACTIONS, headers=MC)).status_code == 401
    await imported(client, db)
    m = (await codes_of(client, "R-01"))[0]
    assert (await client.get(f"{ACTIONS}/M-9999", headers=MC)).status_code == 404
    assert (await client.get(f"{ACTIONS}/x", headers=MC)).status_code == 404
    await login(client, "both_admin")
    # мероприятия mc из developer не видны и не меняются (ADR-08, ADR-39)
    assert (await client.get(f"{ACTIONS}/{m}", headers=DEV)).status_code == 404
    r = await client.post(f"{ACTIONS}/{m}/status", json={"status": "cancelled", "reason": "x"},
                          headers=DEV)  # fmt: skip
    assert r.status_code == 404
    r = await client.get(ACTIONS, headers=DEV)
    assert r.status_code == 200 and r.json()["items"] == []
    for path in (f"{API}/my-tasks", f"{API}/notifications"):
        assert (await client.get(path, headers=DEV)).status_code == 200, path
    await login(client, "mc_viewer")
    for path in (ACTIONS, f"{ACTIONS}/{m}", f"{API}/my-tasks", f"{API}/tasks"):
        assert (await client.get(path, headers=MC)).status_code == 200  # гость читает (ADR-22)
    r = await client.post(f"{ACTIONS}/{m}/status", json={"status": "cancelled", "reason": "x"},
                          headers=MC)  # fmt: skip
    assert r.status_code == 403
    contours = set((await db.execute(select(rm.Action.contour).distinct())).scalars())
    assert contours == {"mc"}
