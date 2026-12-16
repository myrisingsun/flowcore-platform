"""Методология рисков (спринт 16, FR-M-01…12) на синтетической книге v3: версия 1.0 из импорта,
черновик, правка разделов, анализ влияния, публикация с пересчётом, дифф, выгрузка листов
0–2, 5 «туда-обратно», справочники, повторный импорт, контур и роли."""

import io
from decimal import Decimal
from typing import Any

import httpx
from openpyxl import load_workbook
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import (
    RiskMethodologyDiffOut,
    RiskMethodologyImpactOut,
    RiskMethodologyVersionBrief,
    RiskMethodologyVersionOut,
)
from app.db import risk_models as rm
from app.db.models import ChangeLog
from app.services.risk_book import parse_book, parse_methodology
from app.services.risk_methodology import NO_ACTIVE
from tests.api.test_risk_import import DEV, MC, XLSX, login, upload
from tests.fixtures.risk_v3_book import (
    FIN_CRITERIA,
    LEGAL_ENTITIES,
    PROBS,
    RED,
    SHEET_TITLES,
    TYPE_CODES,
    BookOptions,
    build_book,
    risks,
)

API = "/api/v1/risk/methodology"
DICT = "/api/v1/risk/dictionaries"


async def imported(client: httpx.AsyncClient) -> dict[str, Any]:
    """Вход mc_admin, импорт синтетической книги; возвращает версию 1.0."""
    await login(client, "mc_admin")
    assert (await upload(client, build_book())).status_code == 201
    versions = (await client.get(f"{API}/versions", headers=MC)).json()
    assert [(v["number"], v["status"]) for v in versions] == [("1.0", "published")]
    r = await client.get(f"{API}/versions/{versions[0]['id']}", headers=MC)
    assert r.status_code == 200, r.text
    return r.json()


async def new_draft(client: httpx.AsyncClient) -> dict[str, Any]:
    r = await client.post(f"{API}/drafts", headers=MC)
    assert r.status_code == 201, r.text
    return r.json()


def content(v: dict[str, Any]) -> dict[str, Any]:
    """Содержание версии без служебных полей."""
    skip = {"id", "number", "status", "published_at", "created_at", "updated_at", "comment",
            "protocol_ref", "based_on_id", "author"}  # fmt: skip
    return {k: val for k, val in v.items() if k not in skip}


async def history(db: AsyncSession, code: str) -> list[tuple[str, int, str | None, str, str]]:
    rows = await db.execute(
        select(
            rm.RiskAssessment.priority_code,
            rm.RiskAssessment.score,
            rm.RiskAssessment.zone_code,
            rm.RiskAssessment.channel,
            rm.MethodologyVersion.number,
        )
        .join(rm.Risk, rm.Risk.id == rm.RiskAssessment.risk_id)
        .join(rm.MethodologyVersion, rm.MethodologyVersion.id == rm.RiskAssessment.version_id)
        .where(rm.Risk.code == code)
        .order_by(rm.RiskAssessment.id)
    )
    return [tuple(r) for r in rows.all()]


# ---------- версия 1.0 из импорта ----------


async def test_import_gives_version_1_0(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    v = await imported(client)
    RiskMethodologyVersionOut.model_validate(v)
    assert v["author"] == "mc_admin" and v["based_on_id"] is None
    assert [t["code"] for t in v["consequence_types"]] == list(TYPE_CODES)
    assert [lv["level"] for lv in v["consequence_levels"]] == [1, 2, 3, 4, 5]
    assert len(v["criteria"]) == 25
    # пороги ФИН = лист 1: «до 100 тыс.», «100 тыс. – 1 млн», …, «> 40 млн»
    fin = [(f["min_rub"], f["max_rub"], f["text"]) for f in v["fin_thresholds"]]
    assert fin == [
        (None, 100_000, FIN_CRITERIA[0]),
        (100_000, 1_000_000, FIN_CRITERIA[1]),
        (1_000_000, 10_000_000, FIN_CRITERIA[2]),
        (10_000_000, 40_000_000, FIN_CRITERIA[3]),
        (40_000_000, None, FIN_CRITERIA[4]),
    ]
    assert [(p["code"], p["rank"]) for p in v["probability"]] == list(
        zip(PROBS, range(1, 6), strict=True)
    )
    assert len(v["zone_map"]) == 25 and v["warnings"] == []  # карта v3 без предупреждений
    cells = {c["code"]: c["zone_code"] for c in v["zone_map"]}
    assert (cells["A5"], cells["C2"]) == ("orange", "yellow")  # зона только по карте
    assert [z["code"] for z in v["zones"]] == ["green", "yellow", "orange", "red"]
    assert all(z["escalation_to"] is None and not z["requires_plan"] for z in v["zones"])
    grades = {g["code"]: (g["norm_term"], g["norm_value"], g["norm_unit"]) for g in v["grades"]}
    assert grades == {
        "A": ("≤ 3 р.д.", 3, "work_days"),
        "B": ("≤ 10 р.д.", 10, "work_days"),
        "C": ("≤ 30 дней", None, None),  # календарные дни — единицы нет, только текст
    }
    assert len(v["rules"]) == 4
    assert v["rating"] == {
        "rating_base": 10.0,
        "rating_divisor": 3.0,
        "object_coefficients": dict.fromkeys(LEGAL_ENTITIES, 1.0),
    }


# ---------- жизненный цикл ----------


async def test_lifecycle_impact_publish_history(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    v1 = await imported(client)
    draft = await new_draft(client)
    assert (draft["number"], draft["status"], draft["based_on_id"]) == ("1.1", "draft", v1["id"])
    assert content(draft) == content(v1)  # копия всех таблиц версии

    # второй черновик и правка опубликованной — 409
    assert (await client.post(f"{API}/drafts", headers=MC)).status_code == 409
    r = await client.put(
        f"{API}/drafts/{v1['id']}/zone-map/B2", json={"zone_code": "orange"}, headers=MC
    )
    assert r.status_code == 409

    # одна ячейка карты: B2 жёлтая -> оранжевая
    r = await client.put(
        f"{API}/drafts/{draft['id']}/zone-map/B2", json={"zone_code": "orange"}, headers=MC
    )
    assert r.status_code == 200, r.text
    edited = r.json()
    assert {c["code"]: c["zone_code"] for c in edited["zone_map"]}["B2"] == "orange"
    assert {(w["kind"], w["cell"]) for w in edited["warnings"]} == {
        ("non_monotonic", "B3"),
        ("non_monotonic", "C2"),
    }  # предупреждение, не запрет
    v1_after = (await client.get(f"{API}/versions/{v1['id']}", headers=MC)).json()
    assert content(v1_after) == content(v1)  # опубликованная не изменилась

    # анализ влияния: ровно риски с кодом B2
    r = await client.get(f"{API}/drafts/{draft['id']}/impact", headers=MC)
    assert r.status_code == 200, r.text
    impact = r.json()
    RiskMethodologyImpactOut.model_validate(impact)
    b2 = sorted(x.code for x in risks() if x.priority == "B2")
    assert [row["risk"] for row in impact["rows"]] == b2 == ["R-07"]
    assert (impact["total"], impact["changed"], impact["zone_changed"]) == (12, 1, 1)
    row = impact["rows"][0]
    assert (row["old_code"], row["old_zone"], row["new_code"], row["new_zone"]) == (
        "B2",
        "yellow",
        "B2",
        "orange",
    )
    assert impact["active_version_id"] == v1["id"]

    # публикация: комментарий обязателен
    pub = f"{API}/drafts/{draft['id']}/publish"
    assert (await client.post(pub, json={"comment": "  "}, headers=MC)).status_code == 422
    assert (await client.post(pub, json={}, headers=MC)).status_code == 422
    r = await client.post(
        pub, json={"comment": "Решение комитета", "protocol_ref": "Протокол № 7"}, headers=MC
    )
    assert r.status_code == 200, r.text
    published = r.json()
    assert (published["status"], published["number"]) == ("published", "1.1")
    assert published["protocol_ref"] == "Протокол № 7" and published["published_at"]
    versions = (await client.get(f"{API}/versions", headers=MC)).json()
    for item in versions:
        RiskMethodologyVersionBrief.model_validate(item)
    assert [(x["number"], x["status"]) for x in versions] == [
        ("1.1", "published"),
        ("1.0", "archived"),
    ]

    # история R-07: обе оценки с версиями, прежняя не изменилась
    assert await history(db, "R-07") == [
        ("B2", 4, "yellow", "file", "1.0"),
        ("B2", 4, "orange", "recalc", "1.1"),
    ]
    just = await db.scalar(
        select(rm.RiskAssessment.justification).where(rm.RiskAssessment.channel == "recalc")
    )
    assert just == "пересчёт по методологии v1.1"
    assert await db.scalar(select(func.count()).select_from(rm.RiskAssessment)) == 13
    assert await history(db, "R-01") == [("B4", 8, "orange", "file", "1.0")]

    # опубликованная и архивная неизменны, удаляется только черновик
    for vid in (v1["id"], draft["id"]):
        r = await client.put(f"{API}/drafts/{vid}/zones", json=v1["zones"][:1], headers=MC)
        assert r.status_code == 409
        assert (await client.delete(f"{API}/drafts/{vid}", headers=MC)).status_code == 409

    # дифф 1.0 -> 1.1: ровно одна ячейка карты
    r = await client.get(f"{API}/diff", params={"a": v1["id"], "b": draft["id"]}, headers=MC)
    assert r.status_code == 200, r.text
    d = r.json()
    RiskMethodologyDiffOut.model_validate(d)
    assert d["items"] == [
        {
            "section": "zone_map",
            "key": "B2",
            "field": "zone",
            "change": "changed",
            "a": "yellow",
            "b": "orange",
        }
    ]

    # журнал изменений
    logs = (await db.execute(select(ChangeLog.entity, ChangeLog.entity_key, ChangeLog.field))).all()
    assert ("risk_methodology", "1.1:zone_map:B2", "zone") in logs
    assert ("risk_methodology", "1.0:version", "status") in logs
    assert ("risk_assessment", "R-07", "recalc") in logs

    # следующий черновик — от 1.1, номер 1.2
    nxt = await new_draft(client)
    assert (nxt["number"], nxt["based_on_id"]) == ("1.2", draft["id"])


async def test_publish_custom_number(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    v1 = await imported(client)
    draft = await new_draft(client)
    pub = f"{API}/drafts/{draft['id']}/publish"
    r = await client.post(pub, json={"comment": "x", "number": "1.0"}, headers=MC)
    assert r.status_code == 409  # номер занят
    assert (
        await client.post(pub, json={"comment": "x", "number": "v2"}, headers=MC)
    ).status_code == 422
    r = await client.post(pub, json={"comment": "Новая редакция", "number": "2.0"}, headers=MC)
    assert r.status_code == 200 and r.json()["number"] == "2.0"
    assert (await new_draft(client))["number"] == "2.1"
    assert v1["number"] == "1.0"


async def test_delete_draft(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    draft = await new_draft(client)
    assert (await client.delete(f"{API}/drafts/{draft['id']}", headers=MC)).status_code == 204
    assert (await client.get(f"{API}/versions/{draft['id']}", headers=MC)).status_code == 404
    versions = (await client.get(f"{API}/versions", headers=MC)).json()
    assert [x["number"] for x in versions] == ["1.0"]
    assert (await new_draft(client))["number"] == "1.1"


async def test_no_published_version(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await login(client, "mc_admin")
    r = await client.post(f"{API}/drafts", headers=MC)
    assert r.status_code == 409
    assert (await client.get(f"{API}/versions", headers=MC)).json() == []
    assert (await client.get(f"{API}/versions/1", headers=MC)).status_code == 404


# ---------- правка разделов ----------


async def test_edit_sections(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client)
    draft = await new_draft(client)
    base = f"{API}/drafts/{draft['id']}"

    async def put(path: str, body: Any, status: int = 200) -> dict[str, Any]:
        r = await client.put(f"{base}/{path}", json=body, headers=MC)
        assert r.status_code == status, r.text
        return r.json()

    v = await put(
        "consequence-types",
        [{"code": "РЕП", "name": "Репутация", "sort": 5, "is_active": False}],
    )
    assert v["consequence_types"][-1] == {
        "code": "РЕП",
        "name": "Репутация",
        "sort": 5,
        "is_active": False,
    }
    await put(
        "consequence-types", [{"code": "НЕТ", "name": "x", "sort": 1, "is_active": True}], 422
    )

    v = await put("consequence-levels", [{"level": 3, "name": "Существенные"}])
    assert v["consequence_levels"][2]["name"] == "Существенные"

    v = await put("criteria", [{"level": 2, "type_code": "ОПЕР", "text": "Новый критерий"}])
    assert {(c["level"], c["type_code"]): c["text"] for c in v["criteria"]}[(2, "ОПЕР")] == (
        "Новый критерий"
    )
    await put("criteria", [{"level": 2, "type_code": "НЕТ", "text": "x"}], 422)

    v = await put(
        "fin-thresholds",
        [{"level": 2, "min_rub": "100000.00", "max_rub": "2000000.50", "text": "до 2 млн ₽"}],
    )
    assert v["fin_thresholds"][1] == {
        "level": 2,
        "min_rub": 100000.0,
        "max_rub": 2000000.5,
        "text": "до 2 млн ₽",
    }
    fin = await db.scalar(
        select(rm.FinThreshold.max_rub).where(
            rm.FinThreshold.version_id == draft["id"], rm.FinThreshold.level == 2
        )
    )
    assert fin == Decimal("2000000.50")
    await put("fin-thresholds", [{"level": 2, "min_rub": 5, "max_rub": 1}], 422)
    await put("fin-thresholds", [{"level": 2, "min_rub": "1.001"}], 422)

    v = await put("probability", [{"code": "A", "rank": 2, "definition": "Редко"},
                                  {"code": "B", "rank": 1}])  # fmt: skip
    assert [(p["code"], p["rank"]) for p in v["probability"]][:2] == [("B", 1), ("A", 2)]
    await put("probability", [{"code": "A", "rank": 5}], 422)  # ранги не перестановка

    zone = {**draft["zones"][3], "escalation_to": "Учредитель", "escalation_term": "24 ч",
            "requires_plan": True, "requires_deadline": True}  # fmt: skip
    v = await put("zones", [zone])
    red = v["zones"][3]
    assert (red["code"], red["escalation_to"], red["requires_plan"]) == ("red", "Учредитель", True)
    assert red["requires_control_confirmation"] is False

    v = await put(
        "grades",
        [{"code": "C", "norm_term": "1–3 мес.", "norm_value": 3, "norm_unit": "months"}],
    )
    assert {g["code"]: g["norm_unit"] for g in v["grades"]}["C"] == "months"
    await put("grades", [{"code": "C", "norm_value": 3}], 422)  # число без единицы
    await put("grades", [{"code": "C", "norm_value": 3, "norm_unit": "days"}], 422)

    rules = [{"source": "Собственники", "trigger": "Заявка", "grade_code": "a"},
             {"source": "Надзор", "trigger": "Предписание", "grade_code": "B"}]  # fmt: skip
    v = await put("rules", rules)
    assert [(r["sort"], r["trigger"], r["grade_code"]) for r in v["rules"]] == [
        (1, "Заявка", "A"),
        (2, "Предписание", "B"),
    ]
    await put("rules", [{"trigger": "x", "grade_code": "Z"}], 422)

    v = await put(
        "rating",
        {
            "rating_base": "12",
            "rating_divisor": "4",
            "object_coefficients": {LEGAL_ENTITIES[0]: "1.5"},
        },
    )
    assert v["rating"] == {
        "rating_base": 12.0,
        "rating_divisor": 4.0,
        "object_coefficients": {LEGAL_ENTITIES[0]: 1.5},
    }
    await put("rating", {"rating_base": 10, "rating_divisor": 0}, 422)

    await put("zone-map/F9", {"zone_code": "red"}, 404)
    await put("zone-map/A1", {"zone_code": "purple"}, 422)

    n = await db.scalar(
        select(func.count()).select_from(ChangeLog).where(ChangeLog.entity == "risk_methodology")
    )
    assert n and n > 10

    # ранги поменялись: анализ влияния — баллы рисков A/B, зоны те же
    impact = (await client.get(f"{base}/impact", headers=MC)).json()
    assert impact["zone_changed"] == 0
    assert {r["risk"] for r in impact["rows"]} == {x.code for x in risks() if x.prob in "AB"}

    # дифф черновика с 1.0 — по всем затронутым разделам
    d = (
        await client.get(
            f"{API}/diff", params={"a": draft["based_on_id"], "b": draft["id"]}, headers=MC
        )
    ).json()
    sections = {i["section"] for i in d["items"]}
    assert {"consequence_types", "consequence_levels", "criteria", "fin_thresholds",
            "probability", "zones", "grades", "rules", "rating",
            "object_coefficients"} <= sections  # fmt: skip


# ---------- выгрузка листов 0–2, 5 ----------


async def test_export_round_trip(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    data = build_book()
    v1 = await imported(client)
    r = await client.get(f"{API}/versions/{v1['id']}/export.xlsx", headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == XLSX
    assert "attachment" in r.headers["content-disposition"]
    src, out = parse_book(data), parse_methodology(r.content)
    assert out.titles == [SHEET_TITLES[i] for i in (0, 1, 2, 5)]
    assert out.passport == src.passport
    assert out.type_names == src.type_names
    assert out.levels == src.levels
    assert out.criteria == src.criteria
    assert out.probability == src.probability
    assert out.zones == src.zones
    assert out.zone_map == src.zone_map
    assert out.rules == src.rules
    assert out.errors == []

    # выгрузка черновика отражает правку
    draft = await new_draft(client)
    await client.put(
        f"{API}/drafts/{draft['id']}/zone-map/B2", json={"zone_code": "orange"}, headers=MC
    )
    r = await client.get(f"{API}/versions/{draft['id']}/export.xlsx", headers=MC)
    changed = parse_methodology(r.content).zone_map
    assert {k for k in changed if changed[k] != src.zone_map[k]} == {"B2"}


# ---------- повторный импорт ----------


async def test_reimport_keeps_service_methodology(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client)
    draft = await new_draft(client)
    r = await upload(client, build_book())  # есть черновик — листы методологии не читаются
    assert r.status_code == 201
    report = r.json()["report"]
    assert report["warnings"] == [
        "Методология ведётся в сервисе: листы 0–2, 5 пропущены, "
        "оценки рисков — по активной версии 1.0"
    ]
    assert not any(s["sheet"] in (0, 1, 2, 5) for s in report["sheets"])

    await client.put(
        f"{API}/drafts/{draft['id']}/zone-map/B2", json={"zone_code": "orange"}, headers=MC
    )
    r = await client.post(
        f"{API}/drafts/{draft['id']}/publish", json={"comment": "Комитет"}, headers=MC
    )
    assert r.status_code == 200
    r = await upload(client, build_book())
    report = r.json()["report"]
    assert "активной версии 1.1" in report["warnings"][0]
    reg = next(s for s in report["sheets"] if s["object"] == "risks")
    assert (reg["changed"], reg["unchanged"]) == (0, 12)  # оценки и связи не пересоздаются
    assert report["summary"]["zones"] == {"green": 2, "yellow": 4, "orange": 5, "red": 1}
    n = await db.scalar(select(func.count()).select_from(rm.MethodologyVersion))
    assert n == 2
    assert await db.scalar(select(func.count()).select_from(rm.RiskAssessment)) == 13


# ---------- справочники ----------


async def test_dictionaries(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client)
    r = await client.get(f"{DICT}/categories", headers=MC)
    assert r.status_code == 200
    cats = {c["name"]: c for c in r.json()}
    used = sorted(x.code for x in risks() if x.category == "Финансовые")

    # используемое значение — 409 со списком рисков
    r = await client.delete(f"{DICT}/categories/{cats['Финансовые']['id']}", headers=MC)
    assert r.status_code == 409
    assert r.json()["used_by"] == used
    assert all(code in r.json()["detail"] for code in used)

    r = await client.post(f"{DICT}/categories", json={"name": "Экологические"}, headers=MC)
    assert r.status_code == 201, r.text
    new = r.json()
    assert new["is_active"] and new["sort"] == len(cats) + 1
    r = await client.post(f"{DICT}/categories", json={"name": "экологические"}, headers=MC)
    assert r.status_code == 409

    r = await client.delete(f"{DICT}/categories/{new['id']}", headers=MC)
    assert r.status_code == 200 and r.json()["is_active"] is False
    names = [c["name"] for c in (await client.get(f"{DICT}/categories", headers=MC)).json()]
    assert "Экологические" not in names
    archived = (
        await client.get(f"{DICT}/categories", params={"include_archived": True}, headers=MC)
    ).json()
    assert "Экологические" in [c["name"] for c in archived]

    r = await client.put(
        f"{DICT}/categories/{new['id']}",
        json={"is_active": True, "name": "Экология", "sort": 99},
        headers=MC,
    )
    assert r.json() == {"id": new["id"], "name": "Экология", "sort": 99, "is_active": True}
    assert (await client.put(f"{DICT}/categories/999999", json={}, headers=MC)).status_code == 404
    assert (await client.get(f"{DICT}/unknown", headers=MC)).status_code == 422

    # прочие виды: тип мероприятия и область чек-листа — тоже по использованию
    types = (await client.get(f"{DICT}/action_types", headers=MC)).json()
    r = await client.delete(f"{DICT}/action_types/{types[0]['id']}", headers=MC)
    assert r.status_code == 409 and r.json()["used_by"][0].startswith("M-")
    areas = (await client.get(f"{DICT}/checklist_areas", headers=MC)).json()
    r = await client.delete(f"{DICT}/checklist_areas/{areas[0]['id']}", headers=MC)
    assert r.status_code == 409 and r.json()["used_by"][0].startswith("№ ")
    for kind in ("sources", "risk_statuses", "origins", "checklist_categories",
                 "violation_groups"):  # fmt: skip
        assert (await client.get(f"{DICT}/{kind}", headers=MC)).json()

    n = await db.scalar(
        select(func.count())
        .select_from(ChangeLog)
        .where(ChangeLog.entity_key == f"dictionary:categories:{new['id']}")
    )
    assert n == 5  # создание, архив, восстановление, имя, порядок


# ---------- контур и роли ----------


async def test_contour_and_roles(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
):
    v1 = await imported(client)
    await client.post("/api/v1/auth/logout")

    await login(client, "both_admin")
    # методика — по контуру (ADR-39): у developer своей ещё нет, методика mc не видна
    assert (await client.get(f"{API}/versions", headers=DEV)).json() == []
    for url in (f"{API}/versions/{v1['id']}", f"{API}/versions/{v1['id']}/export.xlsx"):
        assert (await client.get(url, headers=DEV)).status_code == 404, url
    r = await client.post(f"{API}/drafts", headers=DEV)
    assert r.status_code == 409 and r.json()["detail"] == NO_ACTIVE
    assert (await client.get(f"{DICT}/categories", headers=DEV)).json() == []
    assert (await client.get(f"{API}/versions/{v1['id']}", headers=MC)).status_code == 200
    await client.post("/api/v1/auth/logout")

    await login(client, "mc_viewer")
    # гость читает методологию и справочники, но не меняет (ADR-22)
    for r in (
        await client.get(f"{API}/versions", headers=MC),
        await client.get(f"{API}/versions/{v1['id']}/export.xlsx", headers=MC),
        await client.get(f"{DICT}/categories", headers=MC),
    ):
        assert r.status_code == 200
    for r in (
        await client.post(f"{API}/drafts", headers=MC),
        await client.post(f"{DICT}/categories", json={"name": "Синт"}, headers=MC),
    ):
        assert r.status_code == 403
    await client.post("/api/v1/auth/logout")
    assert (await client.get(f"{API}/versions", headers=MC)).status_code == 401
    assert (await client.get(f"{DICT}/categories", headers=MC)).status_code == 401


# ---------- доработки по ревью: импорт не меняет версию, дозаполнение 0013 ----------


def book_with_cell(code: str, zone_name: str, opts: BookOptions | None = None) -> bytes:
    """Синтетическая книга с другой зоной ячейки code в справочнике «код → зона» листа 2."""
    wb = load_workbook(io.BytesIO(build_book(opts)))
    ws = wb.worksheets[2]
    for row in ws.iter_rows(min_row=19, max_row=43):
        if row[0].value == code:
            row[1].value = zone_name
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def test_reimport_does_not_touch_published(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    v1 = await imported(client)
    r = await upload(client, book_with_cell("A1", RED))
    assert r.status_code == 201
    report = r.json()["report"]
    assert report["warnings"] == [
        "Методология ведётся в сервисе: листы 0–2, 5 пропущены, "
        "оценки рисков — по активной версии 1.0"
    ]
    assert not any(s["sheet"] in (0, 1, 2, 5) for s in report["sheets"])
    assert report["summary"]["rules"] == 0  # лист 5 не загружался
    after = (await client.get(f"{API}/versions/{v1['id']}", headers=MC)).json()
    assert after == v1  # опубликованная 1.0 не изменилась
    # пометки листов методологии от первой загрузки сохраняются
    n = await db.scalar(
        select(func.count())
        .select_from(rm.DataQualityFlag)
        .where(rm.DataQualityFlag.entity == "grade_rule")
    )
    assert n == 1


async def test_file_values_checked_by_book_map(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await imported(client)
    draft = await new_draft(client)
    await client.put(
        f"{API}/drafts/{draft['id']}/zone-map/B2", json={"zone_code": "orange"}, headers=MC
    )
    pub = f"{API}/drafts/{draft['id']}/publish"
    assert (await client.post(pub, json={"comment": "Комитет"}, headers=MC)).status_code == 200
    # кэш N/O/P файла — по карте книги (B2 жёлтая): смена карты в сервисе не даёт расхождений
    report = (await upload(client, build_book(BookOptions(cached=True)))).json()["report"]
    assert report["file_values_available"] is True
    assert report["mismatches"] == []


async def test_backfill_new_fields_of_1_0(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    v1 = await imported(client)
    # как у 1.0, развёрнутой до миграции 0013: новые поля пусты; у грейда A — своё значение
    await db.execute(update(rm.MethodologyVersion).values(object_coefficients={}))
    await db.execute(update(rm.Grade).values(norm_value=None, norm_unit=None))
    await db.execute(
        update(rm.Grade).where(rm.Grade.code == "A").values(norm_value=7, norm_unit="hours")
    )
    await db.commit()
    report = (await upload(client, book_with_cell("A1", RED))).json()["report"]
    assert report["warnings"][1] == (
        "Версия 1.0: дозаполнены новые поля: коэффициенты объектов, нормо-срок грейда B"
    )
    v = (await client.get(f"{API}/versions/{v1['id']}", headers=MC)).json()
    assert v["rating"]["object_coefficients"] == dict.fromkeys(LEGAL_ENTITIES, 1.0)
    grades = {g["code"]: (g["norm_value"], g["norm_unit"]) for g in v["grades"]}
    assert grades == {"A": (7, "hours"), "B": (10, "work_days"), "C": (None, None)}
    assert {c["code"]: c["zone_code"] for c in v["zone_map"]}["A1"] == "green"
    # повтор — дозаполнять нечего
    report = (await upload(client, build_book())).json()["report"]
    assert len(report["warnings"]) == 1


# ---------- доработки по ревью: ячейка, справочник, лимиты, кэш, публикация ----------


async def test_cell_code_strict(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    draft = await new_draft(client)
    for code in ("B04", "b2", "В2", "B0", "F1", "B2 ", "B22"):  # «В2» — кириллица
        r = await client.put(
            f"{API}/drafts/{draft['id']}/zone-map/{code}", json={"zone_code": "red"}, headers=MC
        )
        assert r.status_code == 404, code
    v = (await client.get(f"{API}/versions/{draft['id']}", headers=MC)).json()
    assert len(v["zone_map"]) == 25


async def test_violation_group_rename_keeps_usage(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client)
    groups = {
        g["name"]: g for g in (await client.get(f"{DICT}/violation_groups", headers=MC)).json()
    }
    gid = groups["Оборудование"]["id"]
    r = await client.put(f"{DICT}/violation_groups/{gid}", json={"name": "Техника"}, headers=MC)
    assert r.status_code == 200
    items = (
        await db.execute(
            select(rm.ChecklistItem.number).where(rm.ChecklistItem.violation_group == "Техника")
        )
    ).scalars()
    assert sorted(items) == [1, 2]
    r = await client.delete(f"{DICT}/violation_groups/{gid}", headers=MC)
    assert r.status_code == 409 and r.json()["used_by"] == ["№ 1", "№ 2"]


async def test_input_limits(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    draft = await new_draft(client)
    base = f"{API}/drafts/{draft['id']}"
    rule = {"trigger": "Заявка"}
    cases = [
        ("rules", [rule] * 101),
        ("rules", [{"responders_text": "x" * 5001}]),
        ("grades", [{"code": "A", "sort": 10001}]),
        ("grades", [{"code": "A", "norm_value": 100001, "norm_unit": "hours"}]),
        ("zones", [{**draft["zones"][0], "name": "x" * 301}]),
        ("rating", {"rating_base": 10, "rating_divisor": 3,
                    "object_coefficients": {f"Объект {i}": 1 for i in range(201)}}),
        ("rating", {"rating_base": 10, "rating_divisor": 3,
                    "object_coefficients": {"x" * 301: 1}}),
        ("rating", {"rating_base": 10, "rating_divisor": 3,
                    "object_coefficients": {"Объект": "1.0000001"}}),
    ]  # fmt: skip
    for path, body in cases:
        r = await client.put(f"{base}/{path}", json=body, headers=MC)
        assert r.status_code == 422, (path, r.status_code)
    assert (await client.put(f"{base}/rules", json=[rule] * 100, headers=MC)).status_code == 200
    r = await client.put(f"{base}/grades", json=[{"code": " c "}, {"code": "C"}], headers=MC)
    assert r.status_code == 422 and "C" in r.json()["detail"]  # повтор после нормализации
    r = await client.post(f"{base}/publish", json={"comment": "x" * 2001}, headers=MC)
    assert r.status_code == 422
    r = await client.post(f"{DICT}/categories", json={"name": "x" * 301}, headers=MC)
    assert r.status_code == 422


async def test_publish_twice_conflict(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await imported(client)
    draft = await new_draft(client)
    pub = f"{API}/drafts/{draft['id']}/publish"
    assert (await client.post(pub, json={"comment": "Первая"}, headers=MC)).status_code == 200
    r = await client.post(pub, json={"comment": "Повтор"}, headers=MC)
    assert r.status_code == 409
    versions = (await client.get(f"{API}/versions", headers=MC)).json()
    assert [v["status"] for v in versions] == ["published", "archived"]


async def test_no_store(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    v1 = await imported(client)
    for r in (
        await client.get(f"{API}/versions", headers=MC),
        await client.get(f"{API}/versions/{v1['id']}/export.xlsx", headers=MC),
        await client.get(f"{API}/versions/999999", headers=MC),  # ошибка — тоже
        await client.get(f"{DICT}/categories", headers=MC),
        await client.get("/api/v1/risk/imports", headers=MC),
    ):
        assert r.headers["cache-control"] == "no-store", r.request.url
    # /auth/* отдаёт своё ФИО — тоже no-store (pii.md); прочие разделы кэш не запрещают
    assert (await client.get("/api/v1/auth/me")).headers["cache-control"] == "no-store"
    assert "cache-control" not in (await client.get("/api/v1/contours")).headers


async def test_formula_text_exported_as_text(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await imported(client)
    draft = await new_draft(client)
    r = await client.put(
        f"{API}/drafts/{draft['id']}/criteria",
        json=[{"level": 1, "type_code": "ОПЕР", "text": "=SUM(A1:A9)"}],
        headers=MC,
    )
    assert r.status_code == 200
    data = (await client.get(f"{API}/versions/{draft['id']}/export.xlsx", headers=MC)).content
    cell = load_workbook(io.BytesIO(data)).worksheets[1]["B5"]
    assert (cell.value, cell.data_type) == ("=SUM(A1:A9)", "s")
    assert parse_methodology(data).criteria[(1, 0)] == "=SUM(A1:A9)"


async def test_other_contour_by_id_404(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    v1 = await imported(client)
    dev_version = await db.scalar(
        text(
            "INSERT INTO risk.methodology_versions (contour, number, status) "
            "VALUES ('developer', '9.0', 'draft') RETURNING id"
        )
    )
    dev_item = await db.scalar(
        text(
            "INSERT INTO risk.categories (contour, name) VALUES ('developer', 'Чужая') RETURNING id"
        )
    )
    # пустой текст из книги не ломает чтение версии (выходные схемы без входных валидаторов)
    await db.execute(
        update(rm.ConsequenceLevel).where(rm.ConsequenceLevel.level == 1).values(name="")
    )
    await db.commit()
    assert (await client.get(f"{API}/versions/{v1['id']}", headers=MC)).status_code == 200

    d = f"{API}/drafts/{dev_version}"
    for r in (
        await client.get(f"{API}/versions/{dev_version}", headers=MC),
        await client.get(f"{API}/versions/{dev_version}/export.xlsx", headers=MC),
        await client.get(f"{d}/impact", headers=MC),
        await client.put(f"{d}/zones", json=v1["zones"][:1], headers=MC),
        await client.put(f"{d}/zone-map/B2", json={"zone_code": "red"}, headers=MC),
        await client.post(f"{d}/publish", json={"comment": "x"}, headers=MC),
        await client.delete(d, headers=MC),
        await client.get(f"{API}/diff", params={"a": v1["id"], "b": dev_version}, headers=MC),
        await client.put(f"{DICT}/categories/{dev_item}", json={"name": "x"}, headers=MC),
        await client.delete(f"{DICT}/categories/{dev_item}", headers=MC),
    ):
        assert r.status_code == 404, (r.request.method, r.request.url, r.status_code)
    names = [c["name"] for c in (await client.get(f"{DICT}/categories", headers=MC)).json()]
    assert "Чужая" not in names
    assert (
        await db.scalar(text("SELECT name FROM risk.categories WHERE id = :i"), {"i": dev_item})
        == "Чужая"
    )
