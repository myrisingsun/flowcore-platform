"""Матрица рисков (спринт 17), доработки по ревью и аудиту: ПДн (тексты в скобках, ФИО в
журнале и снимках), фиксация приоритета записи K-NNN, мягкое удаление записей, снятие
«Принят» без решения при уходе из зелёной зоны, выдача кодов под блокировкой, ограничения
снимков и фильтров, изоляция контура. ФИО — синтетические («Тестов Т.Т.»)."""

import asyncio
import io
from dataclasses import replace
from datetime import timedelta
from typing import Any

import httpx
from openpyxl import load_workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.db import risk_models as rm
from app.db.models import ChangeLog
from tests.api.test_risk_import import MC, login, upload
from tests.api.test_risk_matrix import (
    API,
    RISKS,
    dict_id,
    imported,
    new_risk,
    statuses,
)
from tests.fixtures.risk_v3_book import RISKS as SYNTH
from tests.fixtures.risk_v3_book import BookOptions, build_book

NAME = "Тестов"
REASSESS_A3 = {"consequence_types": ["ОПЕР"], "level": 3, "probability_code": "A",
               "justification": "Проверка"}  # fmt: skip


def book_with_names(status_r01: str | None = None) -> bytes:
    """Синтетическая книга, где у R-01 в владельце/контроле/надзоре, у K-001 во владельце и
    у вопроса 1 в адресате — ФИО в скобках (как в книге заказчика)."""
    items = list(SYNTH)
    items[0] = replace(
        items[0],
        owner="Главный инженер (Тестов Т.Т.) [уточнить: Т. Т. Тестов]",
        control="Служба качества (Т.Т. Тестов); Инженер по охране труда",
        oversight="Вымышленный надзор (Тестова Т. Т.)",
    )
    wb = load_workbook(io.BytesIO(build_book(BookOptions(items=items))))
    wb.worksheets[8].cell(3, 6).value = "Главный инженер (Тестов Т.Т.)"
    wb.worksheets[10].cell(3, 4).value = "Главный инженер (Тестов Т.Т.) [уточнить]"
    if status_r01:
        wb.worksheets[3].cell(3, 24).value = status_r01
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---------- ПДн ----------


async def test_no_names_in_responses_and_journal(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await login(client, "mc_admin")
    assert (await upload(client, book_with_names())).status_code == 201
    snap = await client.post(f"{API}/snapshots", json={}, headers=MC)
    assert snap.status_code == 201
    responses = {
        "risks": await client.get(RISKS, headers=MC),
        "card": await client.get(f"{RISKS}/R-01", headers=MC),
        "snapshot": await client.get(f"{API}/snapshots/{snap.json()['id']}", headers=MC),
        "records": await client.get(f"{API}/committee/records", headers=MC),
        "questions": await client.get(f"{API}/questions", headers=MC),
        "flags": await client.get(f"{API}/flags", headers=MC),
    }
    for name, r in responses.items():
        assert r.status_code == 200, name
        assert NAME not in r.text, name
    card = responses["card"].json()
    assert card["owner_text"] == "Главный инженер"
    assert card["control_text"] == "Служба качества; Инженер по охране труда"
    assert card["oversight_text"] == "Вымышленный надзор"
    owner_flags = [f["text"] for f in card["flags"] if f["field"] == "owner"]
    assert owner_flags == ["[уточнить: [ФИО скрыто]]"]
    k1 = next(x for x in responses["records"].json() if x["code"] == "K-001")
    q1 = next(x for x in responses["questions"].json() if x["number"] == 1)
    assert (k1["owner_text"], q1["addressee"]) == ("Главный инженер", "Главный инженер")
    for item in responses["snapshot"].json()["items"]:
        assert "(" not in (item["owner_text"] or "") + (item["control_text"] or "")

    # журнал: ФИО маскируются во всех свободных текстах
    st = await statuses(client)
    await client.patch(
        f"{RISKS}/R-01",
        json={
            "owner_text": "Директор (Тестов Т.Т.)",
            "status_id": st["Закрыт"],
            "status_reason": "Решение Тестов Т. Т.",
        },  # fmt: skip
        headers=MC,
    )
    r = await client.post(
        f"{API}/committee/meetings",
        json={"meeting_date": "2026-10-01", "participants": "ГД Тестов Т.Т.; ФД"},
        headers=MC,
    )
    assert r.json()["participants"] == "ГД [ФИО скрыто]; ФД"  # хранится маскированным
    await client.patch(
        f"{API}/committee/records/K-001", json={"monthly_result": "Доложил Т.Т. Тестов"},
        headers=MC,
    )  # fmt: skip
    await client.patch(f"{API}/questions/1", json={"answer": "Ответил Тестов Т.Т."}, headers=MC)
    logged = (
        await db.execute(select(ChangeLog.old_value, ChangeLog.new_value, ChangeLog.comment))
    ).all()
    assert logged
    for row in logged:
        text = " ".join(v or "" for v in row)
        assert NAME not in text and "(" not in text, row


async def test_reimport_accepted_rules(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    # «Принят» из файла вне зелёной зоны без решения — пометка качества, статус не меняется
    await login(client, "mc_admin")
    assert (await upload(client, book_with_names("Принят"))).status_code == 201
    c = (await client.get(f"{RISKS}/R-01", headers=MC)).json()
    assert c["status_kind"] == "accepted"
    assert ("status", "mismatch") in [(f["field"], f["kind"]) for f in c["flags"]]
    # решение комитета есть, затем файл переводит в «Открыт» — ссылка на решение снимается
    st = await statuses(client)
    r = await client.patch(
        f"{RISKS}/R-01",
        json={"status_id": st["Принят"], "decision_record_code": "K-1"},
        headers=MC,
    )
    assert r.status_code == 200 and r.json()["decision_record"]["code"] == "K-001"
    assert (await upload(client, build_book())).status_code == 201
    c = (await client.get(f"{RISKS}/R-01", headers=MC)).json()
    assert c["status_kind"] == "open" and c["decision_record"] is None


# ---------- записи комитета ----------


async def test_record_priority_and_soft_delete(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await imported(client)
    meetings = (await client.get(f"{API}/committee/meetings", headers=MC)).json()
    mid = meetings[0]["id"]
    r = await client.post(
        f"{API}/committee/records", json={"meeting_id": mid, "risk_code": "R-1"}, headers=MC
    )
    assert r.status_code == 201 and (r.json()["code"], r.json()["priority_code"]) == ("K-004", "B4")
    assert (await client.post(f"{RISKS}/R-01/assessments", json=REASSESS_A3,
                              headers=MC)).status_code == 201  # fmt: skip
    # правка результата (и тот же риск) не перефиксирует приоритет
    r = await client.patch(
        f"{API}/committee/records/k-4",
        json={"monthly_result": "Без изменений", "risk_code": "R-01"},
        headers=MC,
    )
    assert (r.json()["priority_code"], r.json()["current_priority_code"]) == ("B4", "A3")
    # перенос на другой риск — перефиксация по его оценке
    r = await client.patch(f"{API}/committee/records/K-004", json={"risk_code": "R-02"}, headers=MC)
    assert (r.json()["risk_code"], r.json()["priority_code"]) == ("R-02", "C2")

    # K-001 — решение о принятии R-01: перенос на другой риск запрещён
    st = await statuses(client)
    await client.patch(
        f"{RISKS}/R-01", json={"status_id": st["Принят"], "decision_record_code": "K-001"},
        headers=MC,
    )  # fmt: skip
    r = await client.patch(f"{API}/committee/records/K-001", json={"risk_code": "R-02"}, headers=MC)
    assert r.status_code == 409

    # мягкое удаление: код не переиспользуется, история записи — по id
    assert (await client.delete(f"{API}/committee/records/K-004", headers=MC)).status_code == 204
    assert (await client.get(f"{API}/committee/records/K-004", headers=MC)).status_code == 404
    r = await client.post(
        f"{API}/committee/records", json={"meeting_id": mid, "risk_code": "R-03"}, headers=MC
    )
    assert r.json()["code"] == "K-005"
    codes = [x["code"] for x in (await client.get(f"{API}/committee/records", headers=MC)).json()]
    assert codes == ["K-001", "K-002", "K-003", "K-005"]
    jr2 = (await client.get(f"{RISKS}/R-02/journal", headers=MC)).json()
    keys = {e["entity_key"] for e in jr2 if e["entity"] == "risk_committee"}
    assert len(keys) == 1 and next(iter(keys)).startswith("K-004#")
    jr3 = (await client.get(f"{RISKS}/R-03/journal", headers=MC)).json()
    assert all(not e["entity_key"].startswith("K-004") for e in jr3)
    # заседание с записями (и удалёнными) не удаляется
    assert (await client.delete(f"{API}/committee/meetings/{mid}", headers=MC)).status_code == 409


# ---------- «Принят» и зона ----------


async def test_acceptance_revoked_when_zone_leaves_green(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await imported(client)
    st = await statuses(client)
    for code in ("R-04", "R-10"):  # A1 и B1 — зелёные
        r = await client.patch(f"{RISKS}/{code}", json={"status_id": st["Принят"]}, headers=MC)
        assert r.status_code == 200 and r.json()["status_kind"] == "accepted"

    # ручная переоценка R-04 в жёлтую зону
    r = await client.post(f"{RISKS}/R-04/assessments", json=REASSESS_A3, headers=MC)
    assert r.status_code == 201
    c = (await client.get(f"{RISKS}/R-04", headers=MC)).json()
    assert c["status"]["name"] == "В работе"
    jr = (await client.get(f"{RISKS}/R-04/journal", headers=MC)).json()
    assert ("Принят", "В работе", "статус снят: зона вне зелёной без решения комитета") in [
        (e["old_value"], e["new_value"], e["comment"]) for e in jr if e["field"] == "status"
    ]

    # пересчёт по методологии: B1 становится жёлтой — R-10 теряет «Принят»
    versions = (await client.get(f"{API}/methodology/versions", headers=MC)).json()
    draft = (await client.post(f"{API}/methodology/drafts", headers=MC)).json()
    assert versions and draft["status"] == "draft"
    r = await client.put(
        f"{API}/methodology/drafts/{draft['id']}/zone-map/B1",
        json={"zone_code": "yellow"},
        headers=MC,
    )
    assert r.status_code == 200
    r = await client.post(
        f"{API}/methodology/drafts/{draft['id']}/publish", json={"comment": "B1"}, headers=MC
    )
    assert r.status_code == 200, r.text
    c = (await client.get(f"{RISKS}/R-10", headers=MC)).json()
    assert (c["current"]["zone_code"], c["status"]["name"]) == ("yellow", "В работе")


# ---------- коды, снимки, лимиты, мелочи ----------


async def test_parallel_create_gets_distinct_codes(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await imported(client)
    src, cat = await dict_id(client, "sources"), await dict_id(client, "categories")
    results = await asyncio.gather(
        *(client.post(RISKS, json=new_risk(src, cat), headers=MC) for _ in range(3))
    )
    assert [r.status_code for r in results] == [201, 201, 201]
    assert sorted(r.json()["code"] for r in results) == ["R-13", "R-14", "R-15"]
    mid = (await client.get(f"{API}/committee/meetings", headers=MC)).json()[0]["id"]
    recs = await asyncio.gather(
        *(
            client.post(
                f"{API}/committee/records", json={"meeting_id": mid, "risk_code": c}, headers=MC
            )  # fmt: skip
            for c in ("R-01", "R-02")
        )
    )
    assert sorted(r.json()["code"] for r in recs) == ["K-004", "K-005"]


async def test_snapshot_limits_filters_and_small_rules(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client)
    tomorrow = (today_local() + timedelta(days=1)).isoformat()
    for body in ({"kind": "committee"}, {"snapshot_date": tomorrow}):
        assert (await client.post(f"{API}/snapshots", json=body, headers=MC)).status_code == 422
    r = await client.post(f"{API}/snapshots", json={"snapshot_date": "2026-01-01"}, headers=MC)
    assert r.status_code == 201 and r.json()["kind"] == "manual"

    # лимиты элементов фильтров и массовой операции
    long_code = "B" * 21
    assert (await client.get(RISKS, params={"priority": long_code}, headers=MC)).status_code == 422
    r = await client.get(f"{API}/checklist", params={"grade": long_code}, headers=MC)
    assert r.status_code == 422
    codes = [f"R-{i:02d}" for i in range(1, 202)]
    r = await client.post(f"{RISKS}/bulk", json={"codes": codes, "owner_text": "x"}, headers=MC)
    assert r.status_code == 422

    # нормализация кодов: «r-1» -> R-01, «k-1» -> K-001
    assert (await client.get(f"{RISKS}/r-1", headers=MC)).json()["code"] == "R-01"
    assert (await client.get(f"{API}/committee/records/k-1", headers=MC)).json()["code"] == "K-001"

    # решение без статуса — 422; уход из «Закрыт» снимает причину
    r = await client.patch(f"{RISKS}/R-01", json={"decision_record_code": "K-001"}, headers=MC)
    assert r.status_code == 422
    st = await statuses(client)
    await client.patch(
        f"{RISKS}/R-02", json={"status_id": st["Закрыт"], "status_reason": "Погашено"}, headers=MC
    )
    r = await client.patch(f"{RISKS}/R-02", json={"status_id": st["В работе"]}, headers=MC)
    assert (r.json()["status_kind"], r.json()["status_reason"]) == ("in_progress", None)

    # массово: явный null снимает ссылку на должность
    await db.execute(
        rm.Risk.__table__.update()
        .where(rm.Risk.code.in_(["R-01", "R-02"]))
        .values(owner_position_key="any-key")
    )
    await db.commit()
    r = await client.post(
        f"{RISKS}/bulk", json={"codes": ["R-01", "R-02"], "owner_position_key": None}, headers=MC
    )
    assert r.status_code == 200 and r.json()["journal_entries"] == 2
    assert (await client.get(f"{RISKS}/R-01", headers=MC)).json()["owner_position_key"] is None

    # связи правил — в журнале правила (risk_grade_rule)
    await client.put(f"{API}/grade-rules/2/risks", json={"risk_codes": ["R-06"]}, headers=MC)
    logged = (
        await db.execute(
            select(ChangeLog.entity_key, ChangeLog.new_value).where(
                ChangeLog.entity == "risk_grade_rule"
            )
        )
    ).all()
    assert [tuple(x) for x in logged] == [("2", "R-06")]


async def test_isolation_foreign_ids(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client)
    dev_risk = rm.Risk(contour="developer", code="R-77", name="Чужой риск")
    meeting = rm.CommitteeMeeting(contour="developer", origin="manual")
    entity = rm.LegalEntity(contour="developer", name="Чужое юрлицо")
    db.add_all([dev_risk, meeting, entity])
    await db.flush()
    db.add(rm.CommitteeRecord(contour="developer", meeting_id=meeting.id, code="K-077",
                              risk_id=dev_risk.id))  # fmt: skip
    await db.commit()

    r = await client.put(f"{API}/grade-rules/1/risks", json={"risk_codes": ["R-77"]}, headers=MC)
    assert r.status_code == 422
    r = await client.post(
        f"{RISKS}/bulk", json={"codes": ["R-01"], "legal_entity_ids": [entity.id]}, headers=MC
    )
    assert r.status_code == 422
    mc_meeting = (await client.get(f"{API}/committee/meetings", headers=MC)).json()[0]["id"]
    r = await client.post(
        f"{API}/committee/records", json={"meeting_id": meeting.id, "risk_code": "R-01"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 404
    r = await client.post(
        f"{API}/committee/records",
        json={"meeting_id": mc_meeting, "risk_code": "R-01", "legal_entity_id": entity.id},
        headers=MC,
    )
    assert r.status_code == 422
    st = await statuses(client)
    r = await client.patch(
        f"{RISKS}/R-01", json={"status_id": st["Принят"], "decision_record_code": "K-077"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 422 and "K-077" in r.json()["detail"]
