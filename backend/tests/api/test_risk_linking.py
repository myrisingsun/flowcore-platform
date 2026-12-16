"""Увязка рисков с процессами, оргструктурой и юрлицами УК (спринт 19) на синтетике:
перечень процессов и оргструктура контура mc (обезличенные «Тестов Т.Т.»-подобные строки),
синтетическая книга v3. Ссылки на процессы и «разрыв», сопоставление владельцев, контроля
и «кто реагирует» (или отчёт), досопоставление, назначения и перевод владения, панель
процесса, срезы, справочники, отсутствие ФИО в ответах модуля рисков, изоляция контура,
доступ."""

import io
import zipfile
from datetime import date, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import (
    RiskAliasOut,
    RiskAssignmentOut,
    RiskCardOut,
    RiskGradeRuleRowOut,
    RiskLinkingReportOut,
    RiskListOut,
    RiskObjectOut,
    RiskPositionRefOut,
    RiskProcessPanelOut,
    RiskProcessProfileOut,
    RiskRelinkResultOut,
    RiskSlicesOut,
    RiskVndOut,
)
from app.api.schemas import OrgImportOut, ProcessImportOut
from app.core.clock import today_local
from app.db import risk_models as rm
from app.db.models import ChangeLog
from tests.api.test_risk_import import DEV, MC, XLSX, login, upload
from tests.fixtures.risk_linking_org import (
    CLIENT_KEY,
    DEV_KEYS,
    DISPATCHER_KEY,
    FD_KEY,
    GI_KEY,
    GI_PERSON_V2,
    ORG_V1,
    ORG_V2,
    PROCESSES_V2,
    SAFETY_KEY,
    SURNAMES,
    make_org,
    make_processes,
)
from tests.fixtures.risk_v3_book import PROCESS_KNOWN, PROCESS_MISSING, build_book

API = "/api/v1"
RISK = f"{API}/risk"
TODAY = today_local()
V1_DATE, V2_DATE = TODAY - timedelta(days=30), TODAY - timedelta(days=5)


async def org(client: httpx.AsyncClient, data: bytes, on: date, headers: dict[str, str] = MC):
    r = await client.post(
        f"{API}/imports/org",
        files={"file": ("Оргструктура_УК.xlsx", data, XLSX)},
        data={"structure_date": on.isoformat()},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    return OrgImportOut.model_validate(r.json())


async def processes(client: httpx.AsyncClient, data: bytes) -> ProcessImportOut:
    r = await client.post(
        f"{API}/imports/processes",
        files={"file": ("Перечень_БП_УК.xlsx", data, XLSX)},
        headers=MC,
    )
    assert r.status_code == 201, r.text
    return ProcessImportOut.model_validate(r.json())


async def setup(client: httpx.AsyncClient) -> dict[str, Any]:
    """Перечень процессов и оргструктура mc, затем книга v3."""
    await login(client, "mc_admin")
    await processes(client, make_processes())
    await org(client, make_org(), V1_DATE)
    r = await upload(client, build_book())
    assert r.status_code == 201, r.text
    return r.json()["report"]


async def card(client: httpx.AsyncClient, code: str) -> dict[str, Any]:
    r = await client.get(f"{RISK}/risks/{code}", headers=MC)
    assert r.status_code == 200, r.text
    RiskCardOut.model_validate(r.json())
    return r.json()


async def linking_report(client: httpx.AsyncClient) -> dict[str, Any]:
    r = await client.get(f"{RISK}/linking/report", headers=MC)
    assert r.status_code == 200, r.text
    RiskLinkingReportOut.model_validate(r.json())
    return r.json()


def texts(groups: list[dict[str, Any]]) -> set[str]:
    return {g["text"] for g in groups}


async def rules(client: httpx.AsyncClient) -> dict[int, dict[str, Any]]:
    r = await client.get(f"{RISK}/grade-rules", headers=MC)
    assert r.status_code == 200, r.text
    return {x["rule_no"]: RiskGradeRuleRowOut.model_validate(x).model_dump() for x in r.json()}


# ---------- процессы: ссылки и «разрыв» ----------


async def test_process_refs_and_gap(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    report = await setup(client)
    # ссылки колонки V разобраны: процесс вне перечня — в отчёте импорта
    assert report["unmatched"]["processes"] == [
        {"risk": "R-01", "text": PROCESS_MISSING, "rule": None}
    ]
    r01, r02 = await card(client, "R-01"), await card(client, "R-02")
    assert [(p["number"], p["status"], p["origin"]) for p in r01["processes"]] == [
        (PROCESS_MISSING, "gap", "file")
    ]
    assert r02["processes"] == [
        {
            "number": PROCESS_KNOWN,
            "name": "Работа с дебиторской задолженностью",
            "status": "linked",
            "origin": "file",
        }
    ]
    assert {(f["field"], f["kind"]) for f in r01["flags"]} >= {("processes", "gap")}
    rep = await linking_report(client)
    refs = rep["summary"]["references"]
    # синтетика: 2 упоминания регламентов (R-01, R-05) и 2 процессов (R-01, R-02) — 4 кода
    assert (refs["mentions"], refs["vnd_mentions"], refs["process_mentions"]) == (4, 2, 2)
    assert (refs["codes"], refs["process_links"], refs["vnd_links"]) == (4, 2, 2)
    assert refs["process_gaps"] == [PROCESS_MISSING]
    assert rep["processes"] == [{"number": PROCESS_MISSING, "risks": ["R-01"]}]

    # из процесса видны риски (с подпроцессами — вверх по дереву номеров)
    r = await client.get(f"{RISK}/processes/{PROCESS_KNOWN}/risks", headers=MC)
    panel = RiskProcessPanelOut.model_validate(r.json())
    assert panel.status == "linked" and [x.code for x in panel.risks] == ["R-02"]
    assert panel.profile.total == 1 and panel.profile.zones.yellow == 1
    assert panel.top[0].code == "R-02"
    r = await client.get(f"{RISK}/processes/1/risks", headers=MC)
    assert r.json()["risks"] == []
    r = await client.get(f"{RISK}/processes/1/risks", params={"descendants": True}, headers=MC)
    assert [x["code"] for x in r.json()["risks"]] == ["R-02"]
    r = await client.get(f"{RISK}/processes/{PROCESS_MISSING}/risks", headers=MC)
    assert r.json()["status"] == "gap" and r.json()["name"] is None
    assert [x["code"] for x in r.json()["risks"]] == ["R-01"]
    assert (await client.get(f"{RISK}/processes/9.9.9/risks", headers=MC)).status_code == 404
    profiles = (await client.get(f"{RISK}/processes", headers=MC)).json()
    for p in profiles:
        RiskProcessProfileOut.model_validate(p)
    by_number = {p["number"]: p for p in profiles}
    assert by_number["1"]["total"] == 1 and by_number["1"]["direct_risks"] == 0
    assert by_number[PROCESS_MISSING]["status"] == "gap"
    assert "2.2" in by_number and by_number["2.2"]["total"] == 1  # 2.2.4 — подпроцесс 2.2
    # реестр: фильтр по процессу (с подпроцессами)
    r = await client.get(f"{RISK}/risks", params={"process": "1"}, headers=MC)
    assert [i["code"] for i in r.json()["items"]] == ["R-02"]

    # ручная связь (n:m): номер вне перечня — тоже «разрыв»
    r = await client.put(
        f"{RISK}/risks/R-05/processes", json={"numbers": ["1.1.", "2.2.4"]}, headers=MC
    )
    assert r.status_code == 200, r.text
    assert [(p["number"], p["status"], p["origin"]) for p in r.json()["processes"]] == [
        ("1.1", "linked", "manual"),
        (PROCESS_MISSING, "gap", "manual"),
    ]
    # № БП — как в перечне: ASCII-цифры без ведущих нулей, до 50 символов
    for wrong in ("x", "１", "٣", "1.01", "1..2", "1." * 25 + "1"):
        bad = await client.put(
            f"{RISK}/risks/R-05/processes", json={"numbers": [wrong]}, headers=MC
        )
        assert bad.status_code == 422, wrong

    # перечень с 2.2.4 загружен позже — разрыв закрывается автоматически, отчёт в загрузке
    imp = await processes(client, make_processes(PROCESSES_V2))
    assert imp.report.risk_linking is not None
    assert imp.report.risk_linking.process_gaps == []
    r01 = await card(client, "R-01")
    assert r01["processes"][0]["status"] == "linked"
    assert ("processes", "gap") not in {(f["field"], f["kind"]) for f in r01["flags"]}
    assert (await linking_report(client))["processes"] == []

    # повторная загрузка книги: связь из файла и ручные связи сохраняются
    assert (await upload(client, build_book())).status_code == 201
    r05 = await card(client, "R-05")
    assert {p["number"] for p in r05["processes"]} == {"1.1", PROCESS_MISSING}


# ---------- владельцы, контроль, «кто реагирует»: сопоставление и отчёт ----------


async def test_owner_control_responders_matched_or_reported(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    report = await setup(client)
    u = report["unmatched"]
    # «Директор по развитию» — две должности с таким названием: неоднозначно -> отчёт
    assert {(x["risk"], x["text"]) for x in u["owners"]} == {("R-03", "Директор по развитию")}
    assert {x["text"] for x in u["controls"]} == {
        "Служба качества",
        "Отдел качества",
        "Внутренний аудит",
    }
    assert {(x["rule"], x["text"]) for x in u["responders"]} == {(2, "Клиентский сервис")}

    # все риски: владелец сопоставлен или в отчёте; контроль — так же
    items = (await client.get(f"{RISK}/risks", headers=MC)).json()["items"]
    RiskListOut.model_validate({"total": len(items), "items": items})
    owners = {i["code"]: i["owner_position_key"] for i in items}
    assert {c for c, k in owners.items() if k is None} == {"R-03"}
    assert owners["R-01"] == GI_KEY and owners["R-02"] == FD_KEY and owners["R-06"] == CLIENT_KEY
    r01 = next(i for i in items if i["code"] == "R-01")
    assert r01["owner_position"]["name"] == "Главный инженер"
    assert r01["owner_position"]["department"] == "Техническая служба"
    assert r01["owner_position"]["assigned"] and not r01["owner_vacant"]
    assert [p["key"] for p in r01["control_positions"]] == [SAFETY_KEY]

    rep = await linking_report(client)
    s = rep["summary"]
    assert s["risks"] == 12 and s["owners_linked"] == 11 and s["owners_vacant"] == 0
    # контроль: R-01, R-06 «Служба качества», R-03 «Отдел качества», R-09, R-11 «Внутренний
    # аудит»; юрлицо — запись K-002
    assert s["unmatched"] == {
        "owners": 1,
        "controls": 5,
        "responders": 1,
        "processes": 1,
        "legal_entities": 1,
    }
    assert s["rules"] == 4 and s["rules_linked"] == 3
    dev = next(g for g in rep["owners"] if g["text"] == "Директор по развитию")
    assert dev["risks"] == ["R-03"] and dev["ambiguous"]
    assert {c["key"] for c in dev["candidates"] if c["score"] == 1.0} == set(DEV_KEYS)
    quality = next(g for g in rep["controls"] if g["text"] == "Служба качества")
    assert quality["risks"] == ["R-01", "R-06"]
    # «кто реагирует»: правила 1, 3, 4 сопоставлены, 2 — в отчёте с кандидатом
    rr = await rules(client)
    assert len(rr) == 4
    assert [p["key"] for p in rr[1]["responder_positions"]] == [DISPATCHER_KEY]
    assert [p["key"] for p in rr[3]["responder_positions"]] == [GI_KEY]
    assert rr[3]["responder_positions"][0]["origin"] == "auto"
    assert rr[2]["responder_positions"] == [] and rr[2]["responders_unmatched"] == [
        "Клиентский сервис"
    ]
    client_grp = next(g for g in rep["responders"] if g["text"] == "Клиентский сервис")
    assert client_grp["rules"] == [2]
    assert client_grp["candidates"][0]["key"] == CLIENT_KEY  # «клиентск» + «сервис»
    for rule in rr.values():  # каждое правило: сопоставлено или в отчёте
        assert rule["responder_positions"] or rule["rule_no"] in client_grp["rules"]

    # массовое досопоставление: текст -> должность ко всем рискам и правилам
    r = await client.post(
        f"{RISK}/linking/match",
        json={"text": "Директор по развитию", "position_key": DEV_KEYS[0]},
        headers=MC,
    )
    assert r.status_code == 200, r.text
    res = RiskRelinkResultOut.model_validate(r.json())
    assert res.owners == 1 and res.alias is not None and res.alias.position_key == DEV_KEYS[0]
    assert (await card(client, "R-03"))["owner_position_key"] == DEV_KEYS[0]
    r = await client.post(
        f"{RISK}/linking/match",
        json={"text": "Клиентский сервис", "position_key": CLIENT_KEY},
        headers=MC,
    )
    assert r.json()["rules"] == 1
    assert [p["key"] for p in (await rules(client))[2]["responder_positions"]] == [CLIENT_KEY]
    # «Служба качества» — внешняя роль (не должность УК): уходит из несопоставленного
    r = await client.post(
        f"{RISK}/linking/match", json={"text": "Служба качества", "external": True}, headers=MC
    )
    assert r.status_code == 200, r.text
    rep = await linking_report(client)
    assert rep["owners"] == [] and rep["responders"] == []
    assert "Служба качества" not in texts(rep["controls"])
    assert "Служба качества" in texts(rep["external"])
    assert rep["summary"]["unmatched"]["owners"] == 0
    # повторное сопоставление того же текста с другой должностью переводит связи
    r = await client.post(
        f"{RISK}/linking/match",
        json={"text": "директор  по РАЗВИТИЮ", "position_key": DEV_KEYS[1]},
        headers=MC,
    )
    assert r.json()["moved"] == 1
    assert (await card(client, "R-03"))["owner_position_key"] == DEV_KEYS[1]
    aliases = (await client.get(f"{RISK}/linking/aliases", headers=MC)).json()
    for a in aliases:
        RiskAliasOut.model_validate(a)
    assert {a["text"] for a in aliases} == {
        "директор по РАЗВИТИЮ",
        "Клиентский сервис",
        "Служба качества",
    }
    # журнал досопоставления и правок рисков — без ФИО
    r = await client.get(f"{RISK}/risks/R-03/journal", headers=MC)
    assert any(e["field"] == "owner_position_key" for e in r.json())
    # ввод: ФИО в тексте, оба/ни одного адресата, неизвестная должность
    for body, code in (
        ({"text": "Тестов Т.Т.", "position_key": GI_KEY}, 422),
        ({"text": "Главный инженер"}, 422),
        ({"text": "Главный инженер", "position_key": GI_KEY, "external": True}, 422),
        ({"text": "Главный инженер", "position_key": "нет|такой|должности"}, 422),
        ({"text": "x" * 501, "position_key": GI_KEY}, 422),
    ):
        assert (
            await client.post(f"{RISK}/linking/match", json=body, headers=MC)
        ).status_code == code

    # повторная загрузка книги: досопоставленное сохраняется, отчёт пуст по владельцам
    report = (await upload(client, build_book())).json()["report"]
    assert report["unmatched"]["owners"] == [] and report["unmatched"]["responders"] == []
    assert (await card(client, "R-03"))["owner_position_key"] == DEV_KEYS[1]
    # удаление сопоставления: выбранная должность риска остаётся, автосвязь правила снимается
    alias_id = next(a["id"] for a in aliases if a["text"] == "Клиентский сервис")
    assert (
        await client.delete(f"{RISK}/linking/aliases/{alias_id}", headers=MC)
    ).status_code == 204
    assert (await rules(client))[2]["responder_positions"] == []
    assert (
        await client.delete(f"{RISK}/linking/aliases/{alias_id}", headers=MC)
    ).status_code == 404
    # ручные должности правила: автосопоставление их не снимает
    r = await client.put(
        f"{RISK}/grade-rules/2/positions", json={"position_keys": [CLIENT_KEY]}, headers=MC
    )
    assert r.status_code == 200, r.text
    assert r.json()["responder_positions"][0]["origin"] == "manual"
    assert (await client.post(f"{RISK}/linking/relink", headers=MC)).status_code == 200
    assert [p["key"] for p in (await rules(client))[2]["responder_positions"]] == [CLIENT_KEY]
    assert (
        await client.put(f"{RISK}/grade-rules/99/positions", json={"position_keys": []}, headers=MC)
    ).status_code == 404


async def test_org_loaded_after_book_relinks(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    """Книга загружена до оргструктуры: всё в отчёте; загрузка оргструктуры позже
    досопоставляет однозначное и отдаёт сводку в отчёте загрузки."""
    await login(client, "mc_admin")
    report = (await upload(client, build_book())).json()["report"]
    assert len({x["risk"] for x in report["unmatched"]["owners"]}) == 12
    assert len(report["unmatched"]["responders"]) == 4
    before = await linking_report(client)
    assert before["summary"]["owners_linked"] == 0
    imp = await org(client, make_org(), V1_DATE)
    linking = imp.report.risk_linking
    assert linking is not None
    assert linking.relink.owners == 11 and linking.relink.rules == 3
    assert linking.relink.unmatched.owners == 1 and linking.relink.unmatched.responders == 1
    assert linking.assignments.opened == 8 and linking.assignments.vacancies == 2
    assert (await card(client, "R-01"))["owner_position_key"] == GI_KEY


# ---------- назначения: смена переводит владение, вакансия даёт флаг ----------


async def test_assignment_change_transfers_ownership(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    r = await client.get(
        f"{RISK}/assignments", params={"position_key": GI_KEY, "active": True}, headers=MC
    )
    gi = [RiskAssignmentOut.model_validate(a) for a in r.json()]
    assert len(gi) == 1 and gi[0].source == "org" and gi[0].started_on == V1_DATE
    assert gi[0].org_row_id is not None and gi[0].position_name == "Главный инженер"
    owner = (await card(client, "R-01"))["owner_position"]
    assert (
        owner["assigned"] and owner["assignments"] == 1 and owner["assigned_since"] == str(V1_DATE)
    )

    # назначение закрыто — должность вакантна: «владелец не назначен», риск за должностью
    r = await client.patch(
        f"{RISK}/assignments/{gi[0].id}",
        json={"ended_on": str(TODAY - timedelta(days=1))},
        headers=MC,
    )
    assert r.status_code == 200 and not r.json()["active"]
    r01 = await card(client, "R-01")
    assert r01["owner_position_key"] == GI_KEY and r01["owner_vacant"]
    vacant = (await client.get(f"{RISK}/risks", params={"owner_vacant": True}, headers=MC)).json()
    assert "R-01" in {i["code"] for i in vacant["items"]}
    assert all(i["owner_vacant"] for i in vacant["items"])

    # новое ручное назначение — владение переходит, должность у риска та же
    r = await client.post(
        f"{RISK}/assignments",
        json={"position_key": GI_KEY, "started_on": str(TODAY), "employee_code": "EMP-0002"},
        headers=MC,
    )
    assert r.status_code == 201, r.text
    manual = RiskAssignmentOut.model_validate(r.json())
    assert manual.source == "manual" and manual.active
    r01 = await card(client, "R-01")
    assert r01["owner_position_key"] == GI_KEY and not r01["owner_vacant"]
    # ошибки ввода: даты, должность, строка оргструктуры чужого контура
    for body in (
        {"position_key": GI_KEY, "started_on": str(TODAY), "ended_on": str(V1_DATE)},
        {"position_key": "нет|такой|должности"},
        {"position_key": GI_KEY, "org_row_id": 999999},
        {"position_key": GI_KEY, "employee_code": "Тестов Т.Т."},
    ):
        assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 422
    # из оргструктуры — не удаляется (закрыть датой); ручное — удаляется
    assert (await client.delete(f"{RISK}/assignments/{gi[0].id}", headers=MC)).status_code == 409
    r = await client.patch(
        f"{RISK}/assignments/{gi[0].id}", json={"employee_code": "X-1"}, headers=MC
    )
    assert r.status_code == 409
    assert (await client.delete(f"{RISK}/assignments/{manual.id}", headers=MC)).status_code == 204
    assert (await client.delete(f"{RISK}/assignments/{manual.id}", headers=MC)).status_code == 404
    assert (await card(client, "R-01"))["owner_vacant"]

    # новая оргструктура: на должности ГИ другой сотрудник, ИОТ — вакансия
    imp = await org(client, make_org(ORG_V2), V2_DATE)
    sync = imp.report.risk_linking.assignments  # type: ignore[union-attr]
    # ГИ: прежний сотрудник исчез — его назначение (закрытое вручную позже даты структуры)
    # закрывается днём до структуры, открыто новое; ИОТ: закрыто (вакансия)
    assert (sync.opened, sync.closed, sync.kept, sync.vacancies) == (1, 2, 6, 3)
    r01 = await card(client, "R-01")
    assert not r01["owner_vacant"] and r01["owner_position"]["assigned_since"] == str(V2_DATE)
    r08 = await card(client, "R-08")  # владелец — инженер по охране труда
    assert r08["owner_position_key"] == SAFETY_KEY and r08["owner_vacant"]
    hist = (
        await client.get(f"{RISK}/assignments", params={"position_key": SAFETY_KEY}, headers=MC)
    ).json()
    assert [(a["active"], a["ended_on"]) for a in hist] == [
        (False, str(V2_DATE - timedelta(days=1)))
    ]
    # та же оргструктура повторно — без изменений назначений
    again = await org(client, make_org(ORG_V2), V2_DATE)
    sync = again.report.risk_linking.assignments  # type: ignore[union-attr]
    assert (sync.opened, sync.closed) == (0, 0)
    # журнал назначений без ФИО
    rows = (
        await db.execute(select(ChangeLog).where(ChangeLog.entity == "risk_assignment"))
    ).scalars()
    values = " ".join(f"{e.entity_key} {e.old_value} {e.new_value} {e.comment}" for e in rows)
    assert values and not any(s in values for s in SURNAMES)
    # снимок фиксирует признак «назначен» на дату
    snap = await client.post(f"{RISK}/snapshots", json={}, headers=MC)
    assert snap.status_code == 201, snap.text
    item = next(i for i in snap.json()["items"] if i["code"] == "R-08")
    assert item["owner_vacant"] is True and item["owner_position_key"] == SAFETY_KEY


# ---------- срезы ----------


async def test_subdivision_slices(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await setup(client)
    r = await client.get(f"{RISK}/slices/subdivisions", headers=MC)
    data = RiskSlicesOut.model_validate(r.json())
    assert data.total.total == 12 and data.without_position.risk_codes == ["R-03"]
    tech = next(n for n in data.nodes if n.name == "Техническая служба")
    # агрегация вверх: департамент = объединение блоков (риск — один раз)
    assert tech.total == len(set().union(*(set(c.risk_codes) for c in tech.children)))
    gi = next(p for c in tech.children for p in c.positions if p.key == GI_KEY)
    assert set(gi.risk_codes) <= set(tech.risk_codes) and not gi.vacant
    assert sum(n.total for n in data.nodes) + data.without_position.total == 12
    r = await client.get(
        f"{RISK}/slices/subdivisions", params={"role": "control", "tree": "summary"}, headers=MC
    )
    assert r.status_code == 200 and r.json()["tree"] == "summary"
    sub_id = (await card(client, "R-01"))["owner_position"]["subdivision_id"]
    r = await client.get(f"{RISK}/risks", params={"owner_subdivision_id": sub_id}, headers=MC)
    assert "R-01" in {i["code"] for i in r.json()["items"]}
    assert (
        await client.get(f"{RISK}/slices/subdivisions", params={"role": "x"}, headers=MC)
    ).status_code == 422


# ---------- справочники: ВНД, юрлица, объекты; связи риска ----------


async def test_references_and_risk_links(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await setup(client)
    vnd = (await client.get(f"{RISK}/vnd", headers=MC)).json()
    for v in vnd:
        RiskVndOut.model_validate(v)
    by_code = {v["code"]: v for v in vnd if v["code"]}
    assert by_code["Р-2.3-01"]["risk_codes"] == ["R-01"]
    r = await client.post(
        f"{RISK}/vnd",
        json={"code": "Р-9.1-01", "name": "Регламент обходов", "process_number": "2.2.4."},
        headers=MC,
    )
    assert r.status_code == 201, r.text
    new = r.json()
    assert (new["status"], new["process_number"], new["process_status"]) == (
        "draft",
        PROCESS_MISSING,
        "gap",
    )
    assert (await client.post(f"{RISK}/vnd", json={"code": "р-9.1-01", "name": "x"},
                              headers=MC)).status_code == 409  # fmt: skip
    bad = await client.post(
        f"{RISK}/vnd", json={"name": "x", "responsible_text": "Тестов Т.Т."}, headers=MC
    )
    assert bad.status_code == 422
    r = await client.patch(
        f"{RISK}/vnd/{new['id']}", json={"status": "approved", "process_number": "1.1"}, headers=MC
    )
    assert r.json()["status"] == "approved" and r.json()["process_status"] == "linked"
    # связь риска с ВНД (ручная) переживает повторную загрузку книги
    r = await client.put(f"{RISK}/risks/R-02/vnd", json={"vnd_ids": [new["id"]]}, headers=MC)
    assert [v["code"] for v in r.json()["vnd"]] == ["Р-9.1-01"]
    assert (await client.put(f"{RISK}/risks/R-02/vnd", json={"vnd_ids": [999999]},
                             headers=MC)).status_code == 422  # fmt: skip
    assert (await upload(client, build_book())).status_code == 201
    assert [v["code"] for v in (await card(client, "R-02"))["vnd"]] == ["Р-9.1-01"]
    r = await client.delete(f"{RISK}/vnd/{new['id']}", headers=MC)
    assert r.status_code == 409 and "R-02" in r.json()["detail"]
    await client.put(f"{RISK}/risks/R-02/vnd", json={"vnd_ids": []}, headers=MC)
    assert (await client.delete(f"{RISK}/vnd/{new['id']}", headers=MC)).status_code == 204
    assert (await client.delete(f"{RISK}/vnd/{new['id']}", headers=MC)).status_code == 404

    # юрлица и объекты
    r = await client.post(f"{RISK}/legal-entities", json={"name": "ООО «Синтетика-Объект»"},
                          headers=MC)  # fmt: skip
    assert r.status_code == 201, r.text
    le = r.json()
    assert le["objects"] == 0 and le["sort"] >= 1
    assert (await client.post(f"{RISK}/legal-entities", json={"name": "ооо «синтетика-объект»"},
                              headers=MC)).status_code == 409  # fmt: skip
    r = await client.post(
        f"{RISK}/objects",
        json={
            "name": "ЖК Синтетика, корпус 1",
            "legal_entity_id": le["id"],
            "address": "г. Москва, ул. Вымышленная, 1",
            "fund_type": "mkd",
            "mop_area": "1520.50",
        },
        headers=MC,
    )
    assert r.status_code == 201, r.text
    obj = RiskObjectOut.model_validate(r.json())
    assert obj.legal_entity_name == "ООО «Синтетика-Объект»" and obj.mop_area == 1520.5
    assert (await client.post(f"{RISK}/objects", json={"name": "x", "mop_area": -1},
                              headers=MC)).status_code == 422  # fmt: skip
    assert (await client.post(f"{RISK}/objects", json={"name": "x", "fund_type": "office"},
                              headers=MC)).status_code == 422  # fmt: skip
    r = await client.patch(f"{RISK}/objects/{obj.id}", json={"fund_type": "apartments"},
                           headers=MC)  # fmt: skip
    assert r.json()["fund_type"] == "apartments"
    objs = (await client.get(f"{RISK}/objects", params={"legal_entity_id": le["id"]},
                             headers=MC)).json()  # fmt: skip
    assert [o["id"] for o in objs] == [obj.id]
    # применимость риска: только исключения (пусто — все юрлица)
    r = await client.put(
        f"{RISK}/risks/R-04/legal-entities", json={"legal_entity_ids": [le["id"]]}, headers=MC
    )
    assert [e["name"] for e in r.json()["legal_entities"]] == ["ООО «Синтетика-Объект»"]
    r = await client.delete(f"{RISK}/legal-entities/{le['id']}", headers=MC)
    assert r.status_code == 409 and "R-04" in r.json()["detail"]
    r = await client.put(f"{RISK}/risks/R-04/legal-entities", json={"legal_entity_ids": []},
                         headers=MC)  # fmt: skip
    assert r.json()["legal_entities"] == []
    assert (await client.delete(f"{RISK}/objects/{obj.id}", headers=MC)).status_code == 204
    r = await client.patch(f"{RISK}/legal-entities/{le['id']}", json={"is_active": False},
                           headers=MC)  # fmt: skip
    assert r.json()["is_active"] is False
    assert (await client.delete(f"{RISK}/legal-entities/{le['id']}", headers=MC)).status_code == 204

    # юрлицо записи комитета: досопоставление текста
    rep = await linking_report(client)
    grp = rep["legal_entities"][0]
    assert grp["text"] == "Объект Альфа" and grp["records"] == ["K-002"]
    entities = (await client.get(f"{RISK}/legal-entities", headers=MC)).json()
    r = await client.post(
        f"{RISK}/linking/match-legal-entity",
        json={"text": "Объект Альфа", "legal_entity_id": entities[0]["id"]},
        headers=MC,
    )
    assert r.status_code == 200 and r.json()["legal_entities"] == 1
    assert (await linking_report(client))["legal_entities"] == []
    rec = (await client.get(f"{RISK}/committee/records/K-002", headers=MC)).json()
    assert rec["legal_entity_id"] == entities[0]["id"]
    assert (await upload(client, build_book())).status_code == 201  # переживает загрузку
    rec = (await client.get(f"{RISK}/committee/records/K-002", headers=MC)).json()
    assert rec["legal_entity_id"] == entities[0]["id"]


# ---------- ПДн: ни одного ФИО из оргструктуры в модуле рисков ----------


def _xlsx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return " ".join(
            z.read(n).decode("utf-8", "ignore") for n in z.namelist() if n.endswith(".xml")
        )


async def test_no_names_in_risk_module(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    await org(client, make_org(ORG_V2), V2_DATE)
    await client.post(f"{RISK}/linking/match",
                      json={"text": "Клиентский сервис", "position_key": CLIENT_KEY},
                      headers=MC)  # fmt: skip
    # органиграмма с ФИО (ADR-07) — сотрудники в фикстуре действительно есть
    names = await client.get(f"{API}/orgchart", params={"with_names": True}, headers=MC)
    assert names.status_code == 200
    assert GI_PERSON_V2 in names.text and "Тестов Т.Т." in names.text

    a_id = (await client.get(f"{RISK}/assignments", headers=MC)).json()[0]["id"]
    gets = [
        f"{RISK}/risks",
        f"{RISK}/risks/R-01",
        f"{RISK}/risks/R-08",
        f"{RISK}/risks/R-01/journal",
        f"{RISK}/positions",
        f"{RISK}/assignments",
        f"{RISK}/linking/report",
        f"{RISK}/linking/aliases",
        f"{RISK}/grade-rules",
        f"{RISK}/processes",
        f"{RISK}/processes/1/risks?descendants=true",
        f"{RISK}/slices/subdivisions",
        f"{RISK}/slices/subdivisions?role=control&tree=summary",
        f"{RISK}/vnd",
        f"{RISK}/objects",
        f"{RISK}/legal-entities",
        f"{RISK}/flags",
        f"{RISK}/imports",
        f"{RISK}/committee/records",
    ]
    bodies = []
    for url in gets:
        r = await client.get(url, headers=MC)
        assert r.status_code == 200, (url, r.text)
        bodies.append(r.text)
    r = await client.patch(f"{RISK}/assignments/{a_id}", json={"comment": "проверка"}, headers=MC)
    bodies.append(r.text)
    for kind in ("v3.xlsx", "registry.xlsx"):
        r = await client.get(f"{RISK}/exports/{kind}", headers=MC)
        assert r.status_code == 200, r.text
        bodies.append(_xlsx_text(r.content))
    r = await client.get(f"{RISK}/risks/R-01/passport.docx", headers=MC)
    assert r.status_code == 200
    passport = _xlsx_text(r.content)
    assert "Главный инженер" in passport and "назначен" in passport
    bodies.append(passport)
    snap = await client.post(f"{RISK}/snapshots", json={}, headers=MC)
    bodies.append(snap.text)
    blob = "\n".join(bodies)
    for surname in SURNAMES:
        assert surname not in blob, surname
    # журнал контура mc — без ФИО
    log = (await db.execute(select(ChangeLog).where(ChangeLog.contour == "mc"))).scalars()
    text = " ".join(f"{e.entity_key} {e.old_value} {e.new_value} {e.comment}" for e in log)
    assert not any(s in text for s in SURNAMES)
    # назначения ФИО не хранят — только ссылки
    cols = {c.name for c in rm.PositionAssignment.__table__.columns}
    assert not {"fio", "full_name", "name"} & cols
    # лист 12 выгрузки: признак «назначен / вакансия» и место должности
    from openpyxl import load_workbook

    wb = load_workbook(
        io.BytesIO((await client.get(f"{RISK}/exports/v3.xlsx", headers=MC)).content)
    )
    head = [c.value for c in wb.worksheets[12][2]]
    assert head[-2:] == ["Владелец назначен", "Должность владельца: департамент / блок"]
    links = {r[0]: r for r in wb.worksheets[12].iter_rows(min_row=3, values_only=True)}
    assert links["R-08"][-2] == "вакансия" and links["R-01"][-2] == "назначен"
    assert links["R-01"][-1] == "Техническая служба"
    assert links["R-01"][6] == f"{PROCESS_MISSING} (разрыв: нет в перечне)"


# ---------- изоляция контура и доступ ----------


async def test_contour_isolation_and_access(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    # оргструктура контура developer открывает назначения своего контура (ADR-39),
    # назначения и справочники mc из developer не видны и не меняются
    await login(client, "both_admin")

    async def assignments(contour: str) -> list[int]:
        rows = await db.execute(
            select(rm.PositionAssignment.id).where(rm.PositionAssignment.contour == contour)
        )
        return sorted(rows.scalars())

    mc_pa = await assignments("mc")
    assert mc_pa
    await org(client, make_org(), V1_DATE, headers=DEV)
    assert await assignments("mc") == mc_pa
    assert len(await assignments("developer")) == len(mc_pa)
    positions = (await client.get(f"{RISK}/positions", headers=MC)).json()
    for p in positions:
        RiskPositionRefOut.model_validate(p)
    assert len(positions) == len({(d, b, p) for d, b, p, _ in ORG_V1})
    for url in (f"{RISK}/vnd", f"{RISK}/objects"):  # справочники книги mc — только в mc
        r = await client.get(url, headers=DEV)
        assert r.status_code == 200 and r.json() == [], url
    r = await client.get(f"{RISK}/linking/report", headers=DEV)
    assert r.status_code == 200 and set(r.json()["summary"]["unmatched"].values()) == {0}
    r = await client.patch(f"{RISK}/assignments/{mc_pa[0]}", json={"comment": "x"}, headers=DEV)
    assert r.status_code == 404

    # доступ: аноним — 401, viewer контура читает, но не меняет (ADR-22), чужие id — 404
    await client.post(f"{API}/auth/logout")
    client.cookies.clear()
    assert (await client.get(f"{RISK}/linking/report", headers=MC)).status_code == 401
    await login(client, "mc_viewer")
    for url in (f"{RISK}/linking/report", f"{RISK}/assignments"):
        assert (await client.get(url, headers=MC)).status_code == 200, url
    assert (await client.get(f"{RISK}/processes/1/risks", headers=MC)).status_code not in (
        401,
        403,
    )
    assert (await client.post(f"{RISK}/linking/relink", headers=MC)).status_code == 403
    await login(client, "mc_admin")
    for method, url, body in (
        ("PATCH", f"{RISK}/assignments/999999", {"comment": "x"}),
        ("PATCH", f"{RISK}/vnd/999999", {"name": "x"}),
        ("PATCH", f"{RISK}/objects/999999", {"name": "x"}),
        ("PATCH", f"{RISK}/legal-entities/999999", {"name": "x"}),
        ("PUT", f"{RISK}/risks/R-99/processes", {"numbers": []}),
    ):
        assert (await client.request(method, url, json=body, headers=MC)).status_code == 404
    # удалённый риск — связи не меняются
    await client.request("DELETE", f"{RISK}/risks/R-12", json={"reason": "дубль"}, headers=MC)
    r = await client.put(f"{RISK}/risks/R-12/processes", json={"numbers": ["1"]}, headers=MC)
    assert r.status_code == 409
