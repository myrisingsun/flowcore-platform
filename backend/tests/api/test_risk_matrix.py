"""Матрица рисков (спринт 17, FR-R-01…13) на синтетической книге v3: реестр, карточка,
создание, оценка с историей, целевая оценка, статусы, флаги качества, мягкое удаление,
снимки, комитет, чек-лист и правила реагирования, вопросы калибровки, массовые операции,
журнал, изоляция контура и доступ. Данные вымышленные, без ФИО."""

import time
from datetime import date
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import (
    RiskAssessmentHintsOut,
    RiskAssessmentOut,
    RiskCardOut,
    RiskChecklistItemOut,
    RiskFlagOut,
    RiskGradeRuleRowOut,
    RiskJournalEntryOut,
    RiskLegalEntityOut,
    RiskListOut,
    RiskMeetingDetailOut,
    RiskQuestionOut,
    RiskRecordOut,
    RiskSnapshotBriefOut,
    RiskSnapshotOut,
)
from app.db import risk_models as rm
from app.db.models import ChangeLog
from app.services.risk_common import NO_ACTIVE
from tests.api.test_risk_import import DEV, MC, login, upload
from tests.fixtures.risk_v3_book import (
    FIN_CRITERIA,
    GD_RISKS,
    LEGAL_ENTITIES,
    OWNER_GD,
    BookOptions,
    build_book,
    risk_set,
)

API = "/api/v1/risk"
RISKS = f"{API}/risks"


async def imported(client: httpx.AsyncClient, opts: BookOptions | None = None) -> None:
    await login(client, "mc_admin")
    r = await upload(client, build_book(opts))
    assert r.status_code == 201, r.text


async def statuses(client: httpx.AsyncClient) -> dict[str, int]:
    r = await client.get(f"{API}/dictionaries/risk_statuses", headers=MC)
    return {s["name"]: s["id"] for s in r.json()}


async def card(client: httpx.AsyncClient, code: str) -> dict[str, Any]:
    r = await client.get(f"{RISKS}/{code}", headers=MC)
    assert r.status_code == 200, r.text
    RiskCardOut.model_validate(r.json())
    return r.json()


async def dict_id(client: httpx.AsyncClient, kind: str) -> int:
    return (await client.get(f"{API}/dictionaries/{kind}", headers=MC)).json()[0]["id"]


def new_risk(source_id: int, category_id: int, **kw: Any) -> dict[str, Any]:
    body = {
        "source_id": source_id,
        "category_id": category_id,
        "name": "Новый вымышленный риск",
        "owner_text": "Главный инженер",
        "scenario": "Сценарий [уточнить: частота]",
        "assessment": {
            "consequence_types": ["ОПЕР", "ФИН"],
            "level": 3,
            "probability_code": "C",
            "justification": "Экспертная оценка",
        },
    }
    body.update(kw)
    return body


# ---------- реестр (FR-R-01) ----------


async def test_registry_51_orange_16(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client, BookOptions(items=risk_set()))
    # лучший из трёх: один замер на общем раннере CI шумит (1,05 с при норме ≈ 0,1 с);
    # нагрузка на 1 000 рисков — в tests/perf
    timings = []
    for _ in range(3):
        t0 = time.perf_counter()
        r = await client.get(RISKS, headers=MC)
        timings.append(time.perf_counter() - t0)
        assert r.status_code == 200, r.text
    elapsed = min(timings)
    assert elapsed < 1.0, f"реестр 51 риска: {elapsed:.3f} с"
    assert r.headers["cache-control"] == "no-store"
    data = RiskListOut.model_validate(r.json())
    assert data.total == 51 and len(data.items) == 51
    assert [i.code for i in data.items[:3]] == ["R-01", "R-02", "R-03"]
    zones = [i.current.zone_code for i in data.items if i.current]
    assert (zones.count("yellow"), zones.count("orange"), zones.count("green")) == (33, 16, 2)

    orange = (await client.get(RISKS, params={"zone": "orange"}, headers=MC)).json()
    assert orange["total"] == 16
    assert {i["current"]["zone_code"] for i in orange["items"]} == {"orange"}
    two = await client.get(RISKS, params=[("zone", "orange"), ("zone", "green")], headers=MC)
    assert two.json()["total"] == 18

    # сортировка по баллу по убыванию, пагинация
    r = await client.get(RISKS, params={"sort": "-score", "limit": 5, "offset": 0}, headers=MC)
    page = r.json()
    scores = [i["current"]["score"] for i in page["items"]]
    assert page["total"] == 51 and len(scores) == 5 and scores == sorted(scores, reverse=True)
    assert scores[0] == 9  # C3 — наибольший балл набора
    assert (await client.get(RISKS, params={"sort": "bad"}, headers=MC)).status_code == 422

    # поиск, владелец, приоритет, справочник, статус
    r = await client.get(RISKS, params={"owner": "генеральный"}, headers=MC)
    assert r.json()["total"] == GD_RISKS
    r = await client.get(RISKS, params={"priority": "b4"}, headers=MC)
    assert [i["code"] for i in r.json()["items"]] == ["R-01", "R-02"]
    r = await client.get(RISKS, params={"q": "насосной"}, headers=MC)
    assert r.json()["total"] >= 1
    assert all("насосной" in i["name"].lower() for i in r.json()["items"])
    cat = (await client.get(RISKS, headers=MC)).json()["items"][0]["category"]
    r = await client.get(RISKS, params={"category_id": cat["id"]}, headers=MC)
    assert {i["category"]["name"] for i in r.json()["items"]} == {cat["name"]}
    r = await client.get(RISKS, params={"status_kind": "open"}, headers=MC)
    assert r.json()["total"] == 51
    r = await client.get(RISKS, params={"consequence": "ЮР", "flag": "clarify"}, headers=MC)
    assert all(
        "ЮР" in i["consequence_codes"] and "clarify" in i["flag_kinds"] for i in r.json()["items"]
    )


@pytest.mark.parametrize("n", [500])
async def test_registry_500_under_1s(
    client: httpx.AsyncClient, contour_users: dict[str, Any], n: int
):
    await imported(client, BookOptions(items=risk_set(n)))
    best = 10.0
    for _ in range(3):
        t0 = time.perf_counter()
        r = await client.get(RISKS, headers=MC)
        best = min(best, time.perf_counter() - t0)
        assert r.status_code == 200 and r.json()["total"] == n
    assert best < 1.0, f"реестр {n} рисков: {best:.3f} с"


# ---------- карточка (FR-R-02) ----------


async def test_card_r01(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    c = await card(client, "r-01")
    assert c["code"] == "R-01" and c["name"] == "Отказ насосной станции"
    assert c["source"]["name"] == "Подрядчики"
    assert c["category"]["name"] == "Операционные / техногенные"
    assert c["consequence_codes"] == ["ОПЕР", "ФИН"]
    assert c["measures_text"] == "Регламент обходов; Резервный насос; Договор с подрядчиком"
    assert c["control_text"] and c["oversight_text"] and c["kri_text"] and c["links_text"]
    assert c["status"]["name"] == "Открыт" and c["status_kind"] == "open"
    cur = c["current"]
    assert (cur["priority_code"], cur["score"], cur["zone_code"]) == ("B4", 8, "orange")
    assert cur["version_number"] == "1.0" and cur["zone_name"].startswith("Оранжевая")
    assert [(h["channel"], h["version_number"]) for h in c["history"]] == [("file", "1.0")]
    assert [a["code"] for a in c["actions"]][:3] == ["M-0001", "M-0002", "M-0003"]
    assert len(c["kri"]) == 2
    assert [i["number"] for i in c["checklist_items"]] == [1, 2]
    assert c["processes"] == [{"number": "2.2.4", "name": None, "status": "gap", "origin": "file"}]
    assert [v["code"] for v in c["vnd"]] == ["Р-2.3-01"]
    assert [q["number"] for q in c["questions"]] == [1]
    assert [r["code"] for r in c["committee_records"]] == ["K-001"]
    assert c["legal_entities"] == [] and c["legal_entity_ids"] == []
    assert c["target"]["priority_code"] is None and not c["deleted"]
    assert (await client.get(f"{RISKS}/R-99", headers=MC)).status_code == 404


# ---------- создание (FR-R-03) ----------


async def test_create_risk(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await login(client, "mc_admin")
    src, cat = 1, 1
    r = await client.post(RISKS, json=new_risk(src, cat), headers=MC)
    assert r.status_code == 409  # нет опубликованной методологии
    assert (await upload(client, build_book())).status_code == 201
    src, cat = await dict_id(client, "sources"), await dict_id(client, "categories")

    r = await client.post(RISKS, json=new_risk(src, cat), headers=MC)
    assert r.status_code == 201, r.text
    c = RiskCardOut.model_validate(r.json())
    assert c.code == "R-13" and c.status and c.status.name == "Открыт"
    assert c.current and (c.current.priority_code, c.current.score) == ("C3", 9)
    assert c.current.zone_code == "orange" and c.consequence_codes == ["ОПЕР", "ФИН"]
    assert [(h.channel, h.version_number, h.justification) for h in c.history] == [
        ("ui", "1.0", "Экспертная оценка")
    ]
    assert [(f.field, f.kind) for f in c.flags] == [("scenario", "clarify")]
    r = await client.post(RISKS, json=new_risk(src, cat), headers=MC)
    assert r.json()["code"] == "R-14"

    # обязательные поля
    for bad in (
        {k: v for k, v in new_risk(src, cat).items() if k != "owner_text"},
        {k: v for k, v in new_risk(src, cat).items() if k != "assessment"},
        {k: v for k, v in new_risk(src, cat).items() if k != "source_id"},
        new_risk(src, cat, owner_text="   "),
        new_risk(src, cat, assessment={**new_risk(src, cat)["assessment"], "justification": " "}),
        new_risk(src, cat, assessment={**new_risk(src, cat)["assessment"], "level": 6}),
        new_risk(src, cat, name="x" * 2001),
    ):
        assert (await client.post(RISKS, json=bad, headers=MC)).status_code == 422
    bad_type = new_risk(src, cat)
    bad_type["assessment"]["consequence_types"] = ["НЕТ"]
    r = await client.post(RISKS, json=bad_type, headers=MC)
    assert r.status_code == 422 and "НЕТ" in r.json()["detail"]
    r = await client.post(RISKS, json=new_risk(999999, cat), headers=MC)
    assert r.status_code == 422
    r = await client.post(RISKS, json=new_risk(src, cat, owner_position_key="нет"), headers=MC)
    assert r.status_code == 422
    assert (await client.get(RISKS, headers=MC)).json()["total"] == 14


# ---------- оценка, подсказки, целевая (FR-R-04, 05) ----------


async def test_assessment_history_and_hints(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client)
    body = {"consequence_types": ["ФИН"], "level": 2, "probability_code": "a",
            "justification": "После замены насоса"}  # fmt: skip
    r = await client.post(f"{RISKS}/R-01/assessments", json=body, headers=MC)
    assert r.status_code == 201, r.text
    a = RiskAssessmentOut.model_validate(r.json())
    assert (a.priority_code, a.score, a.zone_code, a.channel) == ("A2", 2, "green", "ui")
    assert a.version_number == "1.0" and a.assessed_by == "mc_admin"
    c = await card(client, "R-01")
    assert [h["priority_code"] for h in c["history"]] == ["A2", "B4"]  # новые сверху
    assert c["history"][1]["channel"] == "file"  # прежняя запись не изменилась
    assert c["consequence_codes"] == ["ФИН"] and c["current"]["zone_code"] == "green"
    n = await db.scalar(select(func.count()).select_from(rm.RiskAssessment))
    assert n == 13  # 12 импорта + 1

    for bad in ({**body, "justification": ""}, {**body, "probability_code": "F"},
                {**body, "consequence_types": []}, {**body, "level": 0}):  # fmt: skip
        assert (
            await client.post(f"{RISKS}/R-01/assessments", json=bad, headers=MC)
        ).status_code == 422

    r = await client.get(
        f"{API}/assessment-hints",
        params={"types": "ФИН", "level": 4, "probability": "B"},
        headers=MC,
    )
    assert r.status_code == 200, r.text
    h = RiskAssessmentHintsOut.model_validate(r.json())
    assert h.version_number == "1.0" and len(h.types) == 5 and len(h.probability) == 5
    assert [(lv.level, [(c.type_code, c.text) for c in lv.criteria]) for lv in h.levels] == [
        (4, [("ФИН", FIN_CRITERIA[3])])
    ]
    assert h.preview and (h.preview.priority_code, h.preview.zone_code) == ("B4", "orange")
    r = await client.get(f"{API}/assessment-hints", headers=MC)
    assert len(r.json()["levels"]) == 5 and len(r.json()["levels"][0]["criteria"]) == 5
    assert r.json()["preview"] is None

    # целевая оценка: «текущая A2 -> целевая A1», срок
    r = await client.patch(
        f"{RISKS}/R-01",
        json={"target_level": 1, "target_probability_code": "a", "target_due": "2026-12-31"},
        headers=MC,
    )
    assert r.status_code == 200, r.text
    t = r.json()["target"]
    assert (t["priority_code"], t["zone_code"], t["due"]) == ("A1", "green", "2026-12-31")
    jr = (await client.get(f"{RISKS}/R-01/journal", headers=MC)).json()
    fields = [e["field"] for e in jr]
    assert {"assessment", "consequence_types", "target_level", "target_due"} <= set(fields)


# ---------- статусы (FR-R-06) ----------


async def test_status_rules(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    st = await statuses(client)
    assert {"Открыт", "В работе", "Принят", "Закрыт"} <= set(st)

    r = await client.patch(f"{RISKS}/R-01", json={"status_id": st["Принят"]}, headers=MC)
    assert r.status_code == 422
    assert "требует ссылки на решение комитета" in r.json()["detail"]
    assert "Оранжевая" in r.json()["detail"]
    assert (await card(client, "R-01"))["status"]["name"] == "Открыт"
    r = await client.patch(
        f"{RISKS}/R-01",
        json={"status_id": st["Принят"], "decision_record_code": "K-002"},
        headers=MC,
    )
    assert r.status_code == 422 and "другому риску" in r.json()["detail"]
    r = await client.patch(
        f"{RISKS}/R-01",
        json={"status_id": st["Принят"], "decision_record_code": "k-001"},
        headers=MC,
    )
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["status_kind"] == "accepted" and c["decision_record"]["code"] == "K-001"

    r = await client.patch(f"{RISKS}/R-01", json={"status_id": st["Закрыт"]}, headers=MC)
    assert r.status_code == 422 and "причину" in r.json()["detail"]
    r = await client.patch(
        f"{RISKS}/R-01",
        json={"status_id": st["Закрыт"], "status_reason": "Насос заменён"},
        headers=MC,
    )
    c = r.json()
    assert c["status_kind"] == "closed" and c["status_reason"] == "Насос заменён"
    assert c["decision_record"] is None

    # зелёная зона (R-04, A1): «Принят» без решения допустим
    r = await client.patch(f"{RISKS}/R-04", json={"status_id": st["Принят"]}, headers=MC)
    assert r.status_code == 200 and r.json()["status_kind"] == "accepted"
    jr = (await client.get(f"{RISKS}/R-01/journal", headers=MC)).json()
    status_log = [(e["old_value"], e["new_value"]) for e in jr if e["field"] == "status"]
    assert status_log == [("Принят", "Закрыт"), ("Открыт", "Принят")]
    r = await client.patch(f"{RISKS}/R-01", json={"name": None}, headers=MC)
    assert r.status_code == 422


# ---------- флаги качества (FR-R-07) ----------


async def test_flags_removed_by_edit(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    r = await client.get(f"{API}/flags", headers=MC)
    assert r.status_code == 200
    flags = [RiskFlagOut.model_validate(f) for f in r.json()]
    entities = {f.entity for f in flags}
    assert {"risk", "committee_record", "question", "grade_rule"} <= entities
    r02 = [(f.field, f.kind) for f in flags if f.risk_code == "R-02"]
    assert ("scenario", "clarify") in r02

    r = await client.patch(f"{RISKS}/R-02", json={"scenario": "Рост долгов за квартал"}, headers=MC)
    assert r.status_code == 200 and ("scenario", "clarify") not in [
        (f["field"], f["kind"]) for f in r.json()["flags"]
    ]
    r = await client.patch(
        f"{RISKS}/R-02", json={"legal_basis": "Закон [разрыв: нет ВНД]"}, headers=MC
    )
    assert [(f["field"], f["kind"]) for f in r.json()["flags"] if not f["from_import"]] == [
        ("legal_basis", "gap")
    ]
    r = await client.get(f"{API}/flags", params={"kind": "gap", "risk_code": "R-02"}, headers=MC)
    assert [(f["field"], f["text"]) for f in r.json()] == [
        ("legal_basis", "[разрыв: нет ВНД]"),
        ("processes", "Процесс 1.1.1 отсутствует в перечне"),  # пометка импорта остаётся
    ]

    # повторный импорт: тексты из книги, пометки — по книге, без дублей
    assert (await upload(client, build_book())).status_code == 201
    r = await client.get(f"{API}/flags", params={"risk_code": "R-02"}, headers=MC)
    assert [(f["field"], f["kind"]) for f in r.json()] == [
        ("processes", "gap"),
        ("scenario", "clarify"),
    ]


# ---------- мягкое удаление (FR-R-13) ----------


async def test_soft_delete(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    r = await client.request("DELETE", f"{RISKS}/R-12", headers=MC)
    assert r.status_code == 422  # без причины
    r = await client.request("DELETE", f"{RISKS}/R-12", json={"reason": " "}, headers=MC)
    assert r.status_code == 422
    r = await client.request("DELETE", f"{RISKS}/R-12", json={"reason": "Дубль R-08"}, headers=MC)
    assert r.status_code == 204
    assert (await client.get(RISKS, headers=MC)).json()["total"] == 11
    only = (await client.get(RISKS, params={"deleted": "only"}, headers=MC)).json()
    assert [(i["code"], i["deleted_reason"]) for i in only["items"]] == [("R-12", "Дубль R-08")]
    assert (await client.get(RISKS, params={"deleted": "include"}, headers=MC)).json()[
        "total"
    ] == 12
    c = await card(client, "R-12")
    assert c["deleted"] and c["deleted_by"] == "mc_admin"
    assert (await client.patch(f"{RISKS}/R-12", json={"name": "x"}, headers=MC)).status_code == 409
    r = await client.request("DELETE", f"{RISKS}/R-12", json={"reason": "ещё раз"}, headers=MC)
    assert r.status_code == 409
    src, cat = await dict_id(client, "sources"), await dict_id(client, "categories")
    r = await client.post(RISKS, json=new_risk(src, cat), headers=MC)
    assert r.json()["code"] == "R-13"  # номер удалённого не переиспользуется
    jr = (await client.get(f"{RISKS}/R-12/journal", headers=MC)).json()
    assert [(e["field"], e["new_value"]) for e in jr] == [("deleted", "Дубль R-08")]


# ---------- снимки (FR-R-09) ----------


async def test_snapshot_is_immutable(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client)
    r = await client.post(f"{API}/snapshots", json={"snapshot_date": "2026-10-01"}, headers=MC)
    assert r.status_code == 201, r.text
    snap = RiskSnapshotOut.model_validate(r.json())
    assert snap.kind == "manual" and snap.version_number == "1.0" and snap.risks == 12
    assert snap.zones.orange + snap.zones.yellow + snap.zones.green + snap.zones.red == 12
    r01 = next(i for i in snap.items if i.code == "R-01")
    assert (r01.name, r01.priority_code, r01.zone_code) == (
        "Отказ насосной станции",
        "B4",
        "orange",
    )

    await client.patch(f"{RISKS}/R-01", json={"name": "Переименован"}, headers=MC)
    body = {"consequence_types": ["ОПЕР"], "level": 1, "probability_code": "A",
            "justification": "Проверка"}  # fmt: skip
    assert (
        await client.post(f"{RISKS}/R-01/assessments", json=body, headers=MC)
    ).status_code == 201
    again = (await client.get(f"{API}/snapshots/{snap.id}", headers=MC)).json()
    assert again == r.json()  # правка риска после снимка не меняет снимок
    listed = (await client.get(f"{API}/snapshots", headers=MC)).json()
    assert [RiskSnapshotBriefOut.model_validate(s).id for s in listed] == [snap.id]
    assert (await client.get(f"{API}/snapshots/999999", headers=MC)).status_code == 404
    r = await client.post(f"{API}/snapshots", json={"kind": "other"}, headers=MC)
    assert r.status_code == 422

    with pytest.raises(DBAPIError):  # триггер неизменяемости
        await db.execute(text("UPDATE risk.snapshots SET kind = 'committee'"))
    await db.rollback()
    with pytest.raises(DBAPIError):
        await db.execute(text("DELETE FROM risk.snapshots"))
    await db.rollback()


# ---------- комитет (FR-R-10) ----------


async def test_committee(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    r = await client.get(f"{API}/committee/records", headers=MC)
    records = [RiskRecordOut.model_validate(x) for x in r.json()]
    assert [x.code for x in records] == ["K-001", "K-002", "K-003"]
    k1 = records[0]
    # K-001 связана с R-01 и показывает приоритет B4
    assert (k1.risk_code, k1.priority_code, k1.current_priority_code) == ("R-01", "B4", "B4")
    assert k1.zone_code == "orange" and k1.snapshot_priority_code is None

    meetings = (await client.get(f"{API}/committee/meetings", headers=MC)).json()
    assert [(m["origin"], m["records"]) for m in meetings] == [("import", 3)]

    r = await client.post(
        f"{API}/committee/meetings",
        json={
            "meeting_date": "2026-10-15",
            "protocol_ref": "Протокол № 5",
            "participants": "Генеральный директор; Финансовый директор",
        },  # fmt: skip
        headers=MC,
    )
    assert r.status_code == 201, r.text
    m = RiskMeetingDetailOut.model_validate(r.json())
    assert m.snapshot_id and m.snapshot_date == date(2026, 10, 15) and m.items == []
    snap = (await client.get(f"{API}/snapshots/{m.snapshot_id}", headers=MC)).json()
    assert snap["kind"] == "committee" and snap["meeting_id"] == m.id

    r = await client.post(
        f"{API}/committee/records",
        json={
            "meeting_id": m.id,
            "risk_code": "R-01",
            "event": "Повторный отказ",
            "status": "Открыт",
            "due_text": "[уточнить]",
        },  # fmt: skip
        headers=MC,
    )
    assert r.status_code == 201, r.text
    k4 = RiskRecordOut.model_validate(r.json())
    assert (k4.code, k4.priority_code, k4.snapshot_priority_code) == ("K-004", "B4", "B4")
    flags = await client.get(f"{API}/flags", params={"entity": "committee_record"}, headers=MC)
    assert ("K-004", "due") in [(f["entity_key"], f["field"]) for f in flags.json()]

    # переоценка R-01 после заседания: снимок заседания хранит B4, текущая — новая
    body = {"consequence_types": ["ОПЕР"], "level": 3, "probability_code": "A",
            "justification": "Проверка"}  # fmt: skip
    await client.post(f"{RISKS}/R-01/assessments", json=body, headers=MC)
    k4 = RiskRecordOut.model_validate(
        (await client.get(f"{API}/committee/records/k-004", headers=MC)).json()
    )
    assert (k4.priority_code, k4.current_priority_code, k4.snapshot_priority_code) == (
        "B4", "A3", "B4"
    )  # fmt: skip

    r = await client.patch(
        f"{API}/committee/records/K-004",
        json={"monthly_result": "Резервный насос установлен", "due_text": "11.2026"},
        headers=MC,
    )
    assert r.status_code == 200 and r.json()["monthly_result"] == "Резервный насос установлен"
    r = await client.get(f"{API}/committee/records", params={"risk_code": "R-01"}, headers=MC)
    assert [x["code"] for x in r.json()] == ["K-001", "K-004"]
    detail = (await client.get(f"{API}/committee/meetings/{m.id}", headers=MC)).json()
    assert [x["code"] for x in detail["items"]] == ["K-004"]
    r = await client.patch(
        f"{API}/committee/meetings/{m.id}", json={"protocol_ref": "Протокол № 5а"}, headers=MC
    )
    assert r.json()["protocol_ref"] == "Протокол № 5а" and r.json()["snapshot_id"] == m.snapshot_id

    # «Принят» по решению заседания
    st = await statuses(client)
    r = await client.patch(
        f"{RISKS}/R-03",
        json={"status_id": st["Принят"], "decision_meeting_id": m.id},
        headers=MC,
    )
    assert r.status_code == 200 and r.json()["decision_meeting"]["id"] == m.id

    assert (await client.delete(f"{API}/committee/meetings/{m.id}", headers=MC)).status_code == 409
    assert (await client.delete(f"{API}/committee/records/K-004", headers=MC)).status_code == 204
    assert (await client.get(f"{API}/committee/records/K-004", headers=MC)).status_code == 404
    jr = (await client.get(f"{RISKS}/R-01/journal", headers=MC)).json()
    links = [(e["old_value"], e["new_value"]) for e in jr if e["field"] == "committee_records"]
    assert links == [("K-004", None), (None, "K-004")]
    r = await client.post(
        f"{API}/committee/records", json={"meeting_id": 999999, "risk_code": "R-01"}, headers=MC
    )
    assert r.status_code == 404


# ---------- чек-лист и правила реагирования (FR-R-11) ----------


async def test_checklist_and_rules(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    r = await client.get(f"{API}/checklist", headers=MC)
    items = [RiskChecklistItemOut.model_validate(x) for x in r.json()]
    assert len(items) == 6 and items[0].risk_codes == ["R-01", "R-05"]
    assert (
        len((await client.get(f"{API}/checklist", params={"grade": "A"}, headers=MC)).json()) == 2
    )
    r = await client.get(f"{API}/checklist", params={"risk_code": "R-12"}, headers=MC)
    assert [x["number"] for x in r.json()] == [3]
    r = await client.get(f"{API}/checklist", params={"q": "пломб"}, headers=MC)
    assert [x["number"] for x in r.json()] == [2]

    r = await client.patch(f"{API}/checklist/1", json={"update_note": "Актуально"}, headers=MC)
    assert r.status_code == 200 and r.json()["update_note"] == "Актуально"
    r = await client.put(
        f"{API}/checklist/1/risks", json={"risk_codes": ["R-03", "r-01"]}, headers=MC
    )
    assert r.json()["risk_codes"] == ["R-01", "R-03"]
    r = await client.put(f"{API}/checklist/1/risks", json={"risk_codes": ["R-99"]}, headers=MC)
    assert r.status_code == 422
    assert (await client.patch(f"{API}/checklist/999", json={}, headers=MC)).status_code == 404
    c3 = await card(client, "R-03")
    assert [i["number"] for i in c3["checklist_items"]] == [1]
    jr5 = (await client.get(f"{RISKS}/R-05/journal", headers=MC)).json()
    assert [(e["field"], e["old_value"], e["new_value"]) for e in jr5] == [
        ("checklist_items", "№ 1", None)
    ]
    jr1 = (await client.get(f"{RISKS}/R-01/journal", headers=MC)).json()
    assert ("risk_checklist", "update_note") in [(e["entity"], e["field"]) for e in jr1]

    r = await client.get(f"{API}/grade-rules", headers=MC)
    rules = [RiskGradeRuleRowOut.model_validate(x) for x in r.json()]
    assert [x.rule_no for x in rules] == [1, 2, 3, 4] and rules[0].version_number == "1.0"
    r = await client.put(f"{API}/grade-rules/1/risks", json={"risk_codes": ["R-01"]}, headers=MC)
    assert r.status_code == 200 and r.json()["risk_codes"] == ["R-01"]
    assert [g["rule_no"] for g in (await card(client, "R-01"))["grade_rules"]] == [1]
    r = await client.get(f"{API}/grade-rules", params={"grade": "B"}, headers=MC)
    assert [x["rule_no"] for x in r.json()] == [2, 3]
    r = await client.get(f"{API}/grade-rules", params={"risk_code": "R-01"}, headers=MC)
    assert [x["rule_no"] for x in r.json()] == [1]
    r = await client.put(f"{API}/grade-rules/99/risks", json={"risk_codes": []}, headers=MC)
    assert r.status_code == 404


# ---------- вопросы калибровки (FR-R-08) ----------


async def test_questions(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    r = await client.get(f"{API}/questions", headers=MC)
    qs = [RiskQuestionOut.model_validate(x) for x in r.json()]
    assert [(q.number, q.status, q.risk_codes) for q in qs] == [
        (1, "open", ["R-01"]),
        (2, "open", ["R-02", "R-11"]),
        (3, "open", []),
    ]
    assert qs[2].flag_kinds == ["clarify"]
    r = await client.patch(
        f"{API}/questions/1",
        json={
            "status": "answered",
            "answer": "Уровень 3",
            "answered_on": "2026-10-10",
            "risk_codes": ["R-01", "R-05"],
        },  # fmt: skip
        headers=MC,
    )
    assert r.status_code == 200, r.text
    q = r.json()
    assert (q["status"], q["answered_on"], q["risk_codes"]) == (
        "answered", "2026-10-10", ["R-01", "R-05"]
    )  # fmt: skip
    r = await client.patch(
        f"{API}/questions/3", json={"addressee": "Финансовый директор"}, headers=MC
    )
    assert r.json()["flag_kinds"] == []
    r = await client.get(f"{API}/questions", params={"risk_code": "R-05"}, headers=MC)
    assert [x["number"] for x in r.json()] == [1]
    assert (await client.patch(f"{API}/questions/99", json={}, headers=MC)).status_code == 404
    assert (
        await client.patch(f"{API}/questions/1", json={"status": "x"}, headers=MC)
    ).status_code == 422
    jr = (await client.get(f"{RISKS}/R-01/journal", headers=MC)).json()
    assert {"status", "answer", "answered_on"} <= {
        e["field"] for e in jr if e["entity"] == "risk_question"
    }


# ---------- массовые операции и журнал (FR-R-12, 13) ----------


async def test_bulk_owner_19(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client, BookOptions(items=risk_set()))
    rows = (await client.get(RISKS, params={"owner": OWNER_GD}, headers=MC)).json()["items"]
    codes = [i["code"] for i in rows]
    assert len(codes) == GD_RISKS == 19
    before = await db.scalar(select(func.count()).select_from(ChangeLog))
    r = await client.post(
        f"{RISKS}/bulk", json={"codes": codes, "owner_text": "Технический директор"}, headers=MC
    )
    assert r.status_code == 200, r.text
    assert r.json() == {"risks": 19, "changed": 19, "journal_entries": 19}
    after = await db.scalar(select(func.count()).select_from(ChangeLog))
    assert after - before == 19  # смена владельца 19 рисков — 19 записей журнала
    entries = (
        await db.execute(
            select(ChangeLog.entity_key, ChangeLog.old_value, ChangeLog.new_value).where(
                ChangeLog.field == "owner_text"
            )
        )
    ).all()
    assert sorted(e[0] for e in entries) == sorted(codes)
    assert {(e[1], e[2]) for e in entries} == {(OWNER_GD, "Технический директор")}
    r = await client.get(RISKS, params={"owner": "технический"}, headers=MC)
    assert r.json()["total"] == 19

    # статус «Принят» массово: у не-зелёных нет решения — 422, ничего не меняется
    st = await statuses(client)
    r = await client.post(
        f"{RISKS}/bulk", json={"codes": ["R-02", "R-03"], "status_id": st["Принят"]}, headers=MC
    )
    assert r.status_code == 422 and [e["code"] for e in r.json()["errors"]] == ["R-02"]
    assert (await card(client, "R-03"))["status_kind"] == "open"  # R-03 — A1, но откат

    r = await client.post(
        f"{RISKS}/bulk", json={"codes": ["R-01", "R-02"], "status_id": st["В работе"]}, headers=MC
    )
    assert r.json()["journal_entries"] == 2

    ids = [
        e.id
        for e in (
            await db.execute(select(rm.LegalEntity).where(rm.LegalEntity.contour == "mc"))
        ).scalars()
    ][:2]
    r = await client.post(
        f"{RISKS}/bulk", json={"codes": ["R-01", "R-04"], "legal_entity_ids": ids}, headers=MC
    )
    assert r.status_code == 200 and r.json()["journal_entries"] == 2
    assert (await card(client, "R-01"))["legal_entity_ids"] == sorted(ids)
    r = await client.get(RISKS, params={"legal_entity_id": ids[0]}, headers=MC)
    assert r.json()["total"] == 51  # без отметок риск применим ко всем юрлицам
    other = [
        e.id
        for e in (
            await db.execute(select(rm.LegalEntity).where(rm.LegalEntity.contour == "mc"))
        ).scalars()
        if e.id not in ids
    ]
    r = await client.get(RISKS, params={"legal_entity_id": other[0]}, headers=MC)
    assert r.json()["total"] == 49

    for bad in ({"codes": ["R-01"]}, {"codes": [], "owner_text": "x"},
                {"codes": ["R-99"], "owner_text": "x"}):  # fmt: skip
        assert (await client.post(f"{RISKS}/bulk", json=bad, headers=MC)).status_code == 422

    jr = (await client.get(f"{RISKS}/R-01/journal", headers=MC)).json()
    assert all(RiskJournalEntryOut.model_validate(e) for e in jr)
    assert [e["field"] for e in jr][:3] == ["legal_entities", "status", "owner_text"]


async def test_journal_has_no_names_in_brackets(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    """Текст владельца из книги со скобками (там бывают ФИО) пишется в журнал без скобок."""
    await imported(client)
    r = await client.post(
        f"{RISKS}/bulk", json={"codes": ["R-01"], "owner_text": "Финансовый директор"}, headers=MC
    )
    assert r.status_code == 200
    old = await db.scalar(select(ChangeLog.old_value).where(ChangeLog.field == "owner_text"))
    assert old == "Главный инженер"  # в книге «Главный инженер (врио)»


# ---------- контур и доступ (ADR-08) ----------


async def test_contour_isolation_by_id(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client)
    dev_risk = rm.Risk(contour="developer", code="R-77", name="Чужой риск")
    db.add(dev_risk)
    meeting = rm.CommitteeMeeting(contour="developer", origin="manual")
    db.add(meeting)
    await db.flush()
    db.add(rm.CommitteeRecord(contour="developer", meeting_id=meeting.id, code="K-077",
                              risk_id=dev_risk.id))  # fmt: skip
    db.add(rm.ChecklistItem(contour="developer", number=777, violation="Чужая позиция"))
    db.add(rm.CalibrationQuestion(contour="developer", number=77, question="Чужой вопрос"))
    db.add(rm.DataQualityFlag(contour="developer", entity="risk", entity_key="R-77",
                              field="name", kind="gap", text="[разрыв]"))  # fmt: skip
    version = rm.MethodologyVersion(contour="developer", number="9.9", status="draft")
    db.add(version)
    await db.flush()
    db.add(rm.Snapshot(contour="developer", snapshot_date=date(2026, 1, 1), kind="manual",
                       version_id=version.id, payload={"risks": []}))  # fmt: skip
    await db.commit()
    snap_id = await db.scalar(select(rm.Snapshot.id).where(rm.Snapshot.contour == "developer"))

    for path in (
        f"{RISKS}/R-77",
        f"{RISKS}/R-77/journal",
        f"{API}/committee/records/K-077",
        f"{API}/committee/meetings/{meeting.id}",
        f"{API}/snapshots/{snap_id}",
    ):
        assert (await client.get(path, headers=MC)).status_code == 404, path
    body = {"consequence_types": ["ОПЕР"], "level": 1, "probability_code": "A",
            "justification": "x"}  # fmt: skip
    assert (
        await client.post(f"{RISKS}/R-77/assessments", json=body, headers=MC)
    ).status_code == 404
    assert (await client.patch(f"{RISKS}/R-77", json={"name": "x"}, headers=MC)).status_code == 404
    assert (await client.patch(f"{API}/checklist/777", json={}, headers=MC)).status_code == 404
    assert (await client.patch(f"{API}/questions/77", json={}, headers=MC)).status_code == 404
    r = await client.post(f"{RISKS}/bulk", json={"codes": ["R-77"], "owner_text": "x"}, headers=MC)
    assert r.status_code == 422
    r = await client.put(f"{API}/checklist/1/risks", json={"risk_codes": ["R-77"]}, headers=MC)
    assert r.status_code == 422
    r = await client.patch(
        f"{RISKS}/R-01",
        json={"status_id": (await statuses(client))["Принят"], "decision_meeting_id": meeting.id},
        headers=MC,
    )
    assert r.status_code == 422  # заседание другого контура не найдено
    assert (await client.get(RISKS, headers=MC)).json()["total"] == 12
    assert "R-77" not in [
        f["entity_key"] for f in (await client.get(f"{API}/flags", headers=MC)).json()
    ]
    meetings = (await client.get(f"{API}/committee/meetings", headers=MC)).json()
    assert meeting.id not in [m["id"] for m in meetings]
    assert [s["id"] for s in (await client.get(f"{API}/snapshots", headers=MC)).json()] == []
    assert 777 not in [
        x["number"] for x in (await client.get(f"{API}/checklist", headers=MC)).json()
    ]


async def test_access(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
):
    await imported(client)
    await client.post("/api/v1/auth/logout")
    paths = (RISKS, f"{RISKS}/R-01", f"{API}/flags", f"{API}/snapshots", f"{API}/checklist",
             f"{API}/committee/records", f"{API}/questions", f"{API}/grade-rules")  # fmt: skip
    for path in paths:
        assert (await client.get(path, headers=MC)).status_code == 401, path
    await login(client, "mc_viewer")
    for path in paths:  # гость читает (ADR-22)
        assert (await client.get(path, headers=MC)).status_code == 200, path
    r = await client.post(f"{RISKS}/bulk", json={"codes": ["R-01"], "owner_text": "x"}, headers=MC)
    assert r.status_code == 403
    await client.post("/api/v1/auth/logout")
    await login(client, "both_admin")
    assert (await client.get(RISKS, headers=MC)).status_code == 200
    # данные mc в контуре developer не видны (ADR-08): риск mc — 404, списки — пустые
    assert (await client.get(f"{RISKS}/R-01", headers=DEV)).status_code == 404
    assert (await client.get(RISKS, headers=DEV)).json() == {"total": 0, "items": []}
    for path in (f"{API}/flags", f"{API}/snapshots", f"{API}/checklist",
                 f"{API}/committee/records", f"{API}/questions"):  # fmt: skip
        r = await client.get(path, headers=DEV)
        assert r.status_code == 200 and r.json() == [], path
    r = await client.get(f"{API}/grade-rules", headers=DEV)  # у developer книга не загружена
    assert r.status_code == 409 and r.json()["detail"] == NO_ACTIVE


async def test_risk_isolation_between_contours(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Риск, загруженный в mc, из developer не читается и не меняется (ADR-08, ADR-39)."""
    await imported(client)
    before = await card(client, "R-01")
    await client.post("/api/v1/auth/logout")
    await login(client, "both_admin")
    r = await client.get(f"{RISKS}/R-01", headers=DEV)
    assert r.status_code == 404
    r = await client.patch(f"{RISKS}/R-01", json={"scenario": "Синт-сценарий"}, headers=DEV)
    assert r.status_code == 404
    r = await client.get(f"{RISKS}/R-01/journal", headers=DEV)
    assert r.status_code == 404
    assert await card(client, "R-01") == before
    assert (await client.get(RISKS, headers=DEV)).json() == {"total": 0, "items": []}
    n = await db.scalar(
        select(func.count()).select_from(rm.Risk).where(rm.Risk.contour == "developer")
    )
    assert n == 0


# ---------- юрлица ----------


async def test_legal_entities(
    client: httpx.AsyncClient, contour_users: dict[str, Any], db: AsyncSession
):
    await imported(client)
    db.add(rm.LegalEntity(contour="developer", name="Чужое юрлицо", sort=0))
    await db.commit()
    r = await client.get(f"{API}/legal-entities", headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    items = [RiskLegalEntityOut.model_validate(x) for x in r.json()]
    assert [e.name for e in items] == list(LEGAL_ENTITIES)  # порядок листа 7, без чужого контура
    assert [e.sort for e in items] == [1, 2, 3]
    assert all(e.is_active and e.coefficient == 1 for e in items)
    await client.post("/api/v1/auth/logout")
    assert (await client.get(f"{API}/legal-entities", headers=MC)).status_code == 401
    await login(client, "mc_viewer")  # гость читает, но не меняет (ADR-22)
    assert (await client.get(f"{API}/legal-entities", headers=MC)).status_code == 200
    r = await client.post(f"{API}/legal-entities", json={"name": "Синт-ЮЛ"}, headers=MC)
    assert r.status_code == 403
    await client.post("/api/v1/auth/logout")
    await login(client, "both_admin")
    r = await client.get(f"{API}/legal-entities", headers=DEV)  # только юрлица developer
    assert r.status_code == 200 and [e["name"] for e in r.json()] == ["Чужое юрлицо"]
