"""Срезы и аналитика (спринт 21, FR-S-01…07, FR-E-07, FR-E-09) на синтетической книге v3
(набор risk_set — распределение оценок книги заказчика): тепловая карта (14 в A4, 9 в B3,
7 в A5 и C3), сводная «категория × зона» = лист 4, концентрация владельцев (ГД — 19 из
51), переход из ячейки в реестр и список, режимы целевой оценки и снимка, сравнение
снимков (с самим собой — пустой дифф), профиль юрлица и объекта, выгрузки (строк — как на
экране), пакет к комитету (состав, PDF, DOCX, без ФИО), JSON по процессам, изоляция
контура и доступ, время на 500 рисках. Данные вымышленные."""

import io
import re
import time
import zipfile
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pdfplumber
import pytest
from docx import Document
from openpyxl import load_workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import (
    RiskDashboardOut,
    RiskHeatmapOut,
    RiskLegalEntityProfileOut,
    RiskObjectProfileOut,
    RiskPivotOut,
    RiskProcessesJsonOut,
    RiskSliceListOut,
    RiskSnapshotCompareOut,
)
from app.core.clock import today_local
from app.db import risk_models as rm
from app.db.models import ChangeLog
from app.services.risk_common import NO_ACTIVE
from tests.api.test_risk_import import DEV, MC, login, seed_mc, upload
from tests.fixtures.risk_v3_book import (
    GD_RISKS,
    LEGAL_ENTITIES,
    OWNER_GD,
    BookOptions,
    build_book,
    risk_set,
    summary_rows,
)

API = "/api/v1/risk"
AN = f"{API}/analytics"
NAME = re.compile(r"\bТестов\b")  # синтетическое ФИО тестов
DIMS = (
    "category", "source", "zone", "priority", "consequence", "owner", "subdivision",
    "legal_entity", "process", "status", "action_origin", "flag", "actions", "version",
)  # fmt: skip


async def imported(
    client: httpx.AsyncClient, db: AsyncSession, opts: BookOptions | None = None
) -> None:
    await seed_mc(db)
    await login(client, "mc_admin")
    r = await upload(client, build_book(opts or BookOptions(items=risk_set())))
    assert r.status_code == 201, r.text


async def get(client: httpx.AsyncClient, path: str, **params: Any) -> dict[str, Any]:
    r = await client.get(f"{AN}/{path}", params=params, headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()


async def registry_total(client: httpx.AsyncClient, base: dict[str, Any], over: dict) -> int:
    r = await client.get(f"{API}/risks", params={**base, **over}, headers=MC)
    assert r.status_code == 200, r.text
    return int(r.json()["total"])


async def list_total(client: httpx.AsyncClient, base: dict[str, Any], cell: list[str]) -> int:
    data = await get(client, "risks", **base, cell=cell)
    RiskSliceListOut.model_validate(data)
    return int(data["total"])


# ---------- тепловая карта (FR-S-01) ----------


async def test_heatmap_current_v3_counts(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await get(client, "heatmap")
    RiskHeatmapOut.model_validate(data)
    cells = {c["code"]: c for c in data["cells"]}
    assert len(cells) == 25 and data["total"] == 51 and data["outside"] == 0
    # как лист 2 книги v3 и экран: уровень 1 сверху, 5 снизу; вероятность A…E слева направо
    assert [c["code"] for c in data["cells"][:5]] == ["A1", "B1", "C1", "D1", "E1"]
    assert data["cells"][-1]["code"] == "E5" and [lv["level"] for lv in data["levels"]] == [
        1, 2, 3, 4, 5,
    ]  # fmt: skip
    assert data["current_fields"] == []
    counts = {k: c["count"] for k, c in cells.items() if c["count"]}
    assert counts == {"A4": 14, "B3": 9, "A5": 7, "C3": 7, "C2": 10, "B4": 2, "A1": 2}
    assert (cells["A5"]["zone_code"], cells["C2"]["zone_code"]) == ("orange", "yellow")
    assert cells["A4"]["zone_name"].startswith("Жёлтая")
    assert {z["code"] for z in data["zones"]} == {"green", "yellow", "orange", "red"}
    # клик -> реестр с фильтром priority и список ячейки — те же риски
    a4 = cells["A4"]
    assert a4["registry"] == {"priority": ["A4"]} and a4["cell"] == ["priority:A4"]
    r = await client.get(f"{API}/risks", params=a4["registry"], headers=MC)
    assert sorted(i["code"] for i in r.json()["items"]) == sorted(a4["risk_codes"])
    assert await list_total(client, {}, a4["cell"]) == 14
    # фильтры реестра работают и на карте
    orange = await get(client, "heatmap", zone="orange")
    assert orange["total"] == 16
    assert {c["code"] for c in orange["cells"] if c["count"]} == {"B4", "A5", "C3"}


async def test_heatmap_target_mode(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    for code in ("R-01", "R-02"):
        r = await client.patch(
            f"{API}/risks/{code}",
            json={"target_level": 2, "target_probability_code": "a"},
            headers=MC,
        )
        assert r.status_code == 200, r.text
    data = await get(client, "heatmap", mode="target")
    cells = {c["code"]: c for c in data["cells"]}
    assert cells["A2"]["count"] == 2 and data["outside"] == 49
    assert cells["A2"]["registry"] == {"target_priority": ["A2"]}
    assert await registry_total(client, {}, cells["A2"]["registry"]) == 2
    assert await registry_total(client, {}, {"target_zone": "green"}) == 2
    assert await list_total(client, {"mode": "target"}, ["priority:A2"]) == 2


# ---------- сводная (FR-S-02) ----------


async def test_pivot_category_zone_equals_sheet4(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await get(client, "pivot", rows="category", cols="zone")
    RiskPivotOut.model_validate(data)
    labels = {r["key"]: r["label"] for r in data["rows"]}
    totals = {labels[t["key"]]: t for t in data["row_totals"]}
    expected = summary_rows(risk_set(), "category")
    assert set(totals) == {name for name, *_ in expected}
    for name, cnt, avg, mx, orange, red in expected:
        t = totals[name]
        assert (t["count"], Decimal(str(t["avg_score"])), t["max_score"], t["orange"], t["red"]) \
            == (cnt, avg, mx, orange, red), name  # fmt: skip
    assert data["total"]["count"] == 51
    assert [c["key"] for c in data["cols"]] == ["green", "yellow", "orange"]
    # каждая ячейка и итог раскрываются: реестр и список дают то же число
    for c in [*data["cells"], *data["row_totals"], *data["col_totals"]]:
        assert c["registry"] is not None
        assert await registry_total(client, {}, c["registry"]) == c["count"]
        assert await list_total(client, {}, c["cell"]) == c["count"]


async def test_pivot_every_dimension(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    for dim in DIMS:
        data = await get(client, "pivot", rows=dim, cols="zone" if dim != "zone" else "category")
        RiskPivotOut.model_validate(data)
        assert data["total"]["count"] == 51, dim
        for t in data["row_totals"]:
            assert await list_total(client, {}, t["cell"]) == t["count"], (dim, t["key"])
            if t["registry"] is not None:
                assert await registry_total(client, {}, t["registry"]) == t["count"], dim
    # юрлица: «пусто = все» — каждый риск в каждом юрлице
    ents = await get(client, "pivot", rows="legal_entity")
    assert [t["count"] for t in ents["row_totals"]] == [51] * len(LEGAL_ENTITIES)
    assert ents["cols"] == [{"key": "__total__", "label": "Всего"}]
    # измерения с несколькими значениями при фильтре того же параметра — без реестра
    data = await get(client, "pivot", rows="consequence", consequence="ФИН")
    other = [t for t in data["row_totals"] if t["key"] != "ФИН"]
    assert other and all(t["registry"] is None for t in other)
    for t in other:
        assert await list_total(client, {"consequence": "ФИН"}, t["cell"]) == t["count"]
    # ошибки параметров
    for params in ({"rows": "nope"}, {"rows": "zone", "cols": "zone"},
                   {"rows": "snapshot"}, {"rows": "zone", "mode": "snapshot"}):  # fmt: skip
        r = await client.get(f"{AN}/pivot", params=params, headers=MC)
        assert r.status_code == 422, params
    r = await client.get(f"{AN}/risks", params={"cell": "bad"}, headers=MC)
    assert r.status_code == 422


# ---------- дашборд (FR-S-03) ----------


async def test_dashboard_owner_concentration(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    # исполнение: одна мера выполнена сегодня, одна просрочена (срок в прошлом месяце)
    acts = (await client.get(f"{API}/actions", params={"risk_code": "R-01"}, headers=MC)).json()
    m1, m2 = acts["items"][0]["code"], acts["items"][1]["code"]
    today = today_local()
    past = today.replace(day=1) - timedelta(days=3)
    for code, due in ((m1, today), (m2, past)):
        body = {"responsible_position_key": "mc-chief", "due_plan": due.isoformat()}
        if code == m1:
            body["result_comment"] = "Акт обхода"
        r = await client.patch(f"{API}/actions/{code}", json=body, headers=MC)
        assert r.status_code == 200, r.text
    for st in ("in_progress", "done"):
        r = await client.post(f"{API}/actions/{m1}/status", json={"status": st}, headers=MC)
        assert r.status_code == 200, r.text
    data = await get(client, "dashboard")
    RiskDashboardOut.model_validate(data)
    assert data["total"] == 51
    assert data["by_zone"] == {"green": 2, "yellow": 33, "orange": 16, "red": 0, "none": 0}
    assert data["no_plan"] == 16 and data["overdue_actions"] == 1
    assert data["open_questions"] >= 1 and data["open_flags"] >= data["risks_with_flags"] > 0
    top = data["owners"][0]
    assert (top["label"], top["count"]) == (OWNER_GD, GD_RISKS)
    assert top["share"] == pytest.approx(19 / 51, abs=1e-4)
    assert top["key"].startswith("t:") and top["registry"] is None
    assert await list_total(client, {}, top["cell"]) == GD_RISKS
    assert sum(o["count"] for o in data["owners"]) == 51
    assert len(data["top"]) == 10
    scores = [t["score"] for t in data["top"]]
    assert scores == sorted(scores, reverse=True) and scores[0] == 9
    months = data["execution"]
    assert len(months) == 12 and months[-1]["month"] == f"{today:%Y-%m}"
    assert months[-1]["done"] == 1 and months[-2]["overdue"] == 1
    assert await registry_total(client, {}, data["no_plan_drill"]["registry"]) == 16


# ---------- снимки и сравнение (FR-S-04) ----------


async def _snapshot(client: httpx.AsyncClient) -> int:
    r = await client.post(f"{API}/snapshots", json={}, headers=MC)
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


async def test_snapshot_mode_and_compare(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    a = await _snapshot(client)
    r = await client.post(
        f"{API}/risks/R-01/assessments",
        json={"level": 5, "probability_code": "E", "consequence_types": ["ОПЕР"],
              "justification": "Переоценка"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 201, r.text
    b = await _snapshot(client)

    same = await get(client, "snapshots/compare", a=a, b=a)
    RiskSnapshotCompareOut.model_validate(same)
    assert same["new"] == same["closed"] == same["changes"] == []
    assert same["unchanged"] == 51
    assert all(t["count"] == 0 for t in same["transitions"] if t["from_zone"] != t["to_zone"])
    assert len(same["transitions"]) == 16

    diff = await get(client, "snapshots/compare", a=a, b=b)
    assert [c["code"] for c in diff["changes"]] == ["R-01"]
    ch = diff["changes"][0]
    assert ch["change"] == "зона выше" and ch["score_delta"] == 25 - 8
    moved = [t for t in diff["transitions"] if t["count"] and t["from_zone"] != t["to_zone"]]
    assert moved == [{"from_zone": "orange", "to_zone": "red", "count": 1,
                      "risk_codes": ["R-01"]}]  # fmt: skip
    xlsx = await client.get(f"{API}/exports/snapshots-compare.xlsx", params={"a": a, "b": b},
                            headers=MC)  # fmt: skip
    ws = load_workbook(io.BytesIO(xlsx.content)).active
    changes = {r[0].value: r[-1].value for r in ws.iter_rows(min_row=2)}
    assert changes["R-01"] == "зона выше" and list(changes.values()).count("без изменений") == 50

    # карта снимка — по снимку, а не по текущему состоянию
    heat_a = await get(client, "heatmap", mode="snapshot", snapshot_id=a)
    assert {c["code"]: c["count"] for c in heat_a["cells"]}["B4"] == 2
    assert all(c["registry"] is None for c in heat_a["cells"])
    assert await list_total(client, {"mode": "snapshot", "snapshot_id": a}, ["priority:B4"]) == 2
    heat_now = await get(client, "heatmap")
    assert {c["code"]: c["count"] for c in heat_now["cells"]}["B4"] == 1
    # сводная «зона × снимок»
    pv = await client.get(f"{AN}/pivot", headers=MC, params=[
        ("rows", "zone"), ("cols", "snapshot"), ("mode", "snapshot"),
        ("snapshot_id", a), ("snapshot_id", b)])  # fmt: skip
    assert pv.status_code == 200, pv.text
    cells = {(c["row"], c["col"]): c["count"] for c in pv.json()["cells"]}
    assert cells[("red", str(b))] == 1 and ("red", str(a)) not in cells
    assert pv.json()["total"]["count"] == 102
    # ошибки: снимок без режима, режим без снимка, чужой/несуществующий снимок
    assert (await client.get(f"{AN}/heatmap", params={"snapshot_id": a}, headers=MC)
            ).status_code == 422  # fmt: skip
    assert (await client.get(f"{AN}/heatmap", params={"mode": "snapshot"}, headers=MC)
            ).status_code == 422  # fmt: skip
    r = await client.get(f"{AN}/snapshots/compare", params={"a": a, "b": 999999}, headers=MC)
    assert r.status_code == 404


# ---------- профиль юрлица и объекта (FR-S-05) ----------


async def test_legal_entity_and_object_profile(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    ents = {e["name"]: e["id"] for e in (await client.get(f"{API}/legal-entities",
                                                          headers=MC)).json()}  # fmt: skip
    alpha, beta = ents[LEGAL_ENTITIES[0]], ents[LEGAL_ENTITIES[1]]
    r = await client.put(f"{API}/risks/R-02/legal-entities", json={"legal_entity_ids": [alpha]},
                         headers=MC)  # fmt: skip
    assert r.status_code == 200, r.text
    pa = await get(client, f"legal-entities/{alpha}")
    RiskLegalEntityProfileOut.model_validate(pa)
    pb = await get(client, f"legal-entities/{beta}")
    assert (pa["total"], pa["excluded"]) == (51, 0)
    assert (pb["total"], pb["excluded"]) == (50, 1)
    assert "R-02" not in {x["code"] for x in pb["risks"]}
    r02 = next(x for x in pa["risks"] if x["code"] == "R-02")
    assert r02["applies"] == "explicit"
    assert {x["applies"] for x in pb["risks"]} == {"all"}
    assert sum(pb["zones"].values()) == 50
    assert pb["registry"] == {"legal_entity_id": [str(beta)]}
    assert await registry_total(client, {}, pb["registry"]) == 50
    assert pa["actions"]["total"] > pb["actions"]["total"] > 0
    # объект — профиль его юрлица
    r = await client.post(f"{API}/objects", json={"name": "Дом 1", "legal_entity_id": beta},
                          headers=MC)  # fmt: skip
    assert r.status_code == 201, r.text
    po = await get(client, f"objects/{r.json()['id']}")
    RiskObjectProfileOut.model_validate(po)
    assert po["total"] == 50 and po["legal_entity"]["id"] == beta
    assert (await get(client, f"legal-entities/{beta}"))["objects"][0]["name"] == "Дом 1"
    r = await client.post(f"{API}/objects", json={"name": "Дом 2"}, headers=MC)
    nobody = await get(client, f"objects/{r.json()['id']}")
    assert nobody["total"] == 50 and nobody["legal_entity"] is None
    for path in ("legal-entities/999999", "objects/999999"):
        assert (await client.get(f"{AN}/{path}", headers=MC)).status_code == 404


# ---------- выгрузка срезов (FR-S-07): строк — как на экране ----------


def _sheet(content: bytes, title: str | None = None) -> list[tuple[Any, ...]]:
    wb = load_workbook(io.BytesIO(content))
    ws = wb[title] if title else wb.worksheets[0]
    return [tuple(c.value for c in row) for row in ws.iter_rows()]


async def _xlsx(client: httpx.AsyncClient, path: str, params: Any) -> bytes:
    r = await client.get(f"{AN}/{path}", params=params, headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["content-disposition"].startswith("attachment; filename=")
    return r.content


async def test_slice_exports_match_screen(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    pv = await get(client, "pivot", rows="category", cols="zone")
    rows = _sheet(await _xlsx(client, "pivot.xlsx", {"rows": "category", "cols": "zone"}))
    assert len(rows) == 1 + len(pv["rows"]) + 1  # шапка, строки экрана, ИТОГО
    assert rows[-1][0] == "ИТОГО" and rows[-1][-1] == 51
    assert [r[0] for r in rows[1:-1]] == [r["label"] for r in pv["rows"]]

    heat = _sheet(await _xlsx(client, "heatmap.xlsx", {}), "Ячейки")
    assert len(heat) == 1 + 25
    assert {r[0]: r[4] for r in heat[1:]}["A4"] == 14

    dash = await get(client, "dashboard")
    content = await _xlsx(client, "dashboard.xlsx", {})
    assert len(_sheet(content, "Владельцы")) == 1 + len(dash["owners"])
    assert len(_sheet(content, "Топ-10")) == 1 + len(dash["top"])
    assert len(_sheet(content, "Исполнение")) == 1 + 12

    params = {"cell": "zone:orange", "limit": 5, "offset": 2}
    page = await get(client, "risks", **params)
    lst = _sheet(await _xlsx(client, "risks.xlsx", params))
    assert page["total"] == 16 and len(lst) == 1 + len(page["items"]) == 6
    assert [r[0] for r in lst[1:]] == [i["code"] for i in page["items"]]
    # каждая выгрузка — в журнале (без текста фильтров владельца)
    logs = (
        await db.execute(select(ChangeLog.entity_key).where(ChangeLog.entity == "risk_export"))
    ).scalars()
    assert sorted(logs) == ["dashboard", "heatmap", "pivot", "slice"]


# ---------- пакет к комитету (FR-E-07) ----------


async def test_committee_package(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    first = await _snapshot(client)
    r = await client.post(
        f"{API}/risks/R-01/assessments",
        json={"level": 5, "probability_code": "E", "consequence_types": ["ОПЕР"],
              "justification": "Переоценка"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 201
    risk = await db.scalar(select(rm.Risk).where(rm.Risk.code == "R-02"))
    assert risk is not None
    risk.owner_text = "Начальник участка Тестов Т.Т."
    await db.commit()
    r = await client.post(
        f"{API}/committee/meetings",
        json={"meeting_date": today_local().isoformat(), "protocol_ref": "П-21",
              "participants": "Генеральный директор, Тестов Т.Т."},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 201, r.text
    meeting = r.json()
    r = await client.post(
        f"{API}/committee/records",
        json={"meeting_id": meeting["id"], "risk_code": "R-01", "event": "Авария насоса",
              "plan_text": "Резервный насос"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 201, r.text
    record = r.json()["code"]
    rec = await db.scalar(select(rm.CommitteeRecord).where(rm.CommitteeRecord.code == record))
    assert rec is not None
    rec.monthly_result = "Доложил Тестов Т.Т."
    await db.commit()

    t0 = time.perf_counter()
    r = await client.get(f"{API}/committee/meetings/{meeting['id']}/package.zip", headers=MC)
    elapsed = time.perf_counter() - t0
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/zip"
    assert r.headers["cache-control"] == "no-store"
    assert elapsed < 10.0
    assert 'filename="Paket_k_komitetu_mc_' in r.headers["content-disposition"]
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = zf.namelist()
    day = today_local().isoformat()
    assert len(names) == 4
    assert any(n.startswith("Матрица рисков v3+") and n.endswith(".xlsx") for n in names)
    assert {f"Тепловая карта {day}.pdf", f"Мероприятия {day}.xlsx",
            f"Протокол (черновик) {day}.docx"} <= set(names)  # fmt: skip
    pdf_bytes = zf.read(f"Тепловая карта {day}.pdf")
    assert pdf_bytes.startswith(b"%PDF")
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        assert len(pdf.pages) == 1
        text = pdf.pages[0].extract_text()
    assert "Тепловая карта" in text and "A4" in text and not NAME.search(text)
    doc = Document(io.BytesIO(zf.read(f"Протокол (черновик) {day}.docx")))
    proto = (
        "\n".join(p.text for p in doc.paragraphs)
        + "\n"
        + "\n".join(c.text for t in doc.tables for row in t.rows for c in row.cells)
    )
    assert record in proto and "П-21" in proto and "R-01" in proto
    assert "зона выше" in proto and f"{today_local():%d.%m.%Y}" in proto
    actions = load_workbook(io.BytesIO(zf.read(f"Мероприятия {day}.xlsx")))
    assert actions.sheetnames == ["Просроченные", "Все мероприятия"]
    for name in names:  # ФИО нет ни в одном файле пакета
        raw = zf.read(name)
        if name.endswith((".xlsx", ".docx")):
            inner = zipfile.ZipFile(io.BytesIO(raw))
            blob = b"".join(inner.read(n) for n in inner.namelist() if n.endswith(".xml"))
            assert not NAME.search(blob.decode("utf-8", "ignore")), name
    # пакет по снимку и предыдущий снимок
    r = await client.get(f"{API}/snapshots/{first}/package.zip", headers=MC)
    assert r.status_code == 200
    zf2 = zipfile.ZipFile(io.BytesIO(r.content))
    doc2 = Document(io.BytesIO(zf2.read(f"Протокол (черновик) {day}.docx")))
    assert "Предыдущего снимка нет" in "\n".join(p.text for p in doc2.paragraphs)
    for path in ("committee/meetings/999999/package.zip", "snapshots/999999/package.zip"):
        assert (await client.get(f"{API}/{path}", headers=MC)).status_code == 404


# ---------- JSON «риски по процессам» (FR-E-09) ----------


async def test_processes_json(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db, BookOptions())
    data = await get(client, "processes.json")
    RiskProcessesJsonOut.model_validate(data)
    assert data["schema_version"] == "risk-processes/1" and data["contour"] == "mc"
    procs = {p["number"]: p for p in data["processes"]}
    assert procs["1.1.1"]["status"] == "linked"
    assert [x["code"] for x in procs["1.1.1"]["risks"]] == ["R-02"]
    assert procs["2.2.4"]["status"] == "gap"
    assert [x["code"] for x in procs["2.2.4"]["risks"]] == ["R-01"]


# ---------- доступ и изоляция контура ----------


async def test_access_and_contour_isolation(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    paths = ("heatmap", "pivot?rows=zone", "dashboard", "risks", "processes.json",
             "heatmap.xlsx", "snapshots/compare?a=1&b=1")  # fmt: skip
    for p in paths:
        assert (await client.get(f"{AN}/{p}", headers=MC)).status_code == 401
    await imported(client, db)
    await login(client, "mc_viewer")
    for p in paths:  # гость читает срезы (ADR-22)
        assert (await client.get(f"{AN}/{p}", headers=MC)).status_code not in (401, 403), p
    await login(client, "both_admin")
    r = await client.get(f"{AN}/dashboard", headers=DEV)  # своя методика: книга не загружена
    assert r.status_code == 409 and r.json()["detail"] == NO_ACTIVE
    # данные mc не видны в developer: снимок контура mc — 404 из любого другого контура
    snap = rm.Snapshot(contour="developer", snapshot_date=today_local(), kind="manual",
                       version_id=(await db.scalar(select(rm.MethodologyVersion.id))),
                       payload={"risks": []})  # fmt: skip
    db.add(snap)
    await db.commit()
    r = await client.get(f"{AN}/heatmap", params={"mode": "snapshot", "snapshot_id": snap.id},
                         headers=MC)  # fmt: skip
    assert r.status_code == 404
    r = await client.get(f"{AN}/snapshots/compare", params={"a": snap.id, "b": snap.id},
                         headers=MC)  # fmt: skip
    assert r.status_code == 404


# ---------- время на 500 рисках ----------


@pytest.mark.parametrize("n", [500])
async def test_slices_500_timing(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any], n: int
):
    await imported(client, db, BookOptions(items=risk_set(n)))
    for path, params in (("heatmap", {}), ("pivot", {"rows": "category", "cols": "zone"}),
                         ("pivot", {"rows": "owner", "cols": "legal_entity"}),
                         ("dashboard", {})):  # fmt: skip
        best = 10.0
        for _ in range(2):
            t0 = time.perf_counter()
            r = await client.get(f"{AN}/{path}", params=params, headers=MC)
            best = min(best, time.perf_counter() - t0)
            assert r.status_code == 200, r.text
        assert best < 1.0, f"{path} {params} на {n} рисках: {best:.3f} с"
    r = await client.post(f"{API}/committee/meetings",
                          json={"meeting_date": today_local().isoformat()}, headers=MC)  # fmt: skip
    t0 = time.perf_counter()
    r = await client.get(f"{API}/committee/meetings/{r.json()['id']}/package.zip", headers=MC)
    elapsed = time.perf_counter() - t0
    assert r.status_code == 200, r.text
    assert elapsed < 10.0, f"пакет к комитету на {n} рисках: {elapsed:.3f} с"


# ---------- правки по ревью: ячейка, реестр, флаги, режим снимка, пакет ----------

FIO = "Тестов Тест Тестович"


async def test_cell_strict_validation_without_echo(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    for path in ("risks", "risks.xlsx"):
        for cell in (f"owner:{FIO}", f"owner:p:{FIO}", "priority:Z9", "zone:purple",
                     "category:" + "1" * 11, "process:" + "1." * 60,
                     "consequence:ТЕСТОВ"):  # fmt: skip
            r = await client.get(f"{AN}/{path}", params={"cell": cell}, headers=MC)
            assert r.status_code == 422, (path, cell)
            assert "Тестов" not in r.text and cell.partition(":")[2] not in r.text
    logs = (await db.execute(select(ChangeLog.new_value, ChangeLog.comment))).all()
    assert not any("Тестов" in f"{v} {c}" for v, c in logs)
    # ключи ответа проходят проверку: владелец-должность и текст — хэши, без текста
    dash = await get(client, "dashboard")
    for o in dash["owners"]:
        assert re.fullmatch(r"[pt]:[0-9a-f]{16}", o["key"]), o["key"]
        assert await list_total(client, {}, o["cell"]) == o["count"]
    # журнал и лист «Параметры» выгрузки списка — ключ ячейки, не текст
    key = dash["owners"][0]["key"]
    content = await _xlsx(client, "risks.xlsx", {"cell": f"owner:{key}"})
    params = dict(r[:2] for r in _sheet(content, "Параметры")[1:])
    assert f"owner:{key}" in params["Фильтры"]


async def test_registry_drill_conflicts_with_slice_filter(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    heat = await get(client, "heatmap", priority="A4")
    cells = {c["code"]: c for c in heat["cells"]}
    assert cells["A4"]["registry"] == {"priority": ["A4"]} and cells["A4"]["count"] == 14
    assert cells["B4"]["registry"] is None and cells["B4"]["count"] == 0
    assert await list_total(client, {"priority": "A4"}, cells["B4"]["cell"]) == 0
    dash = await get(client, "dashboard", no_plan="false")
    assert dash["no_plan"] == 0 and dash["no_plan_drill"]["registry"] is None
    assert await list_total(client, {"no_plan": "false"}, dash["no_plan_drill"]["cell"]) == 0
    pv = await get(client, "pivot", rows="zone", zone="orange")
    assert [(t["key"], t["registry"]) for t in pv["row_totals"]] == [
        ("orange", {"zone": ["orange"]})
    ]
    pv = await get(client, "pivot", rows="zone", cols="category", zone="yellow")
    for c in pv["cells"]:
        assert c["registry"] is not None
        assert await registry_total(client, {"zone": "yellow"}, c["registry"]) == c["count"]


async def test_dashboard_open_flags_counts_marks(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    before = await get(client, "dashboard")
    reg = (await client.get(f"{API}/risks", headers=MC)).json()["items"]
    assert before["open_flags"] == sum(i["flag_count"] for i in reg)
    clean = next(i["code"] for i in reg if i["flag_count"] == 0)
    for text in ("уточнить срок", "уточнить владельца"):  # две пометки одного типа
        db.add(rm.DataQualityFlag(contour="mc", entity="risk", entity_key=clean, field="name",
                                  kind="clarify", text=text))  # fmt: skip
    await db.commit()
    after = await get(client, "dashboard")
    assert after["open_flags"] == before["open_flags"] + 2
    assert after["risks_with_flags"] == before["risks_with_flags"] + 1
    reg = (await client.get(f"{API}/risks", headers=MC)).json()["items"]
    assert after["open_flags"] == sum(i["flag_count"] for i in reg)


async def test_snapshot_mode_current_fields_and_deleted_risk(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    snap = await _snapshot(client)
    base = {"mode": "snapshot", "snapshot_id": snap}
    before = await get(client, "risks", **base, cell="actions:with_actions")
    victim = before["items"][0]["code"]  # риск с мероприятиями
    r = await client.request(
        "DELETE", f"{API}/risks/{victim}", json={"reason": "дубль"}, headers=MC
    )
    assert r.status_code == 204, r.text

    dash = await get(client, "dashboard", **base)
    RiskDashboardOut.model_validate(dash)
    assert dash["current_fields"] == ["no_plan", "overdue_actions", "risks_with_flags",
                                      "open_flags", "open_questions", "execution"]  # fmt: skip
    assert dash["total"] == 51  # состав — из снимка
    assert (await get(client, "dashboard"))["current_fields"] == []
    heat = await get(client, "heatmap", **base, has_flags="true")
    assert heat["current_fields"] == ["has_flags"]
    pv = await get(client, "pivot", **base, rows="actions", cols="zone")
    assert pv["current_fields"] == ["overdue_actions", "actions"]
    # удалён после снимка — текущие мероприятия, флаги и «Нет плана» не подтягиваются
    after = await get(client, "risks", **base, cell="actions:no_actions")
    gone = next(i for i in after["items"] if i["code"] == victim)
    assert gone["overdue_actions"] == 0
    flags = await get(client, "risks", **base, cell="flag:none")
    assert victim in {i["code"] for i in flags["items"]}
    content = await _xlsx(client, "dashboard.xlsx", base)
    params = dict(r[:2] for r in _sheet(content, "Параметры")[1:])
    assert "просроченные мероприятия" in params["На сегодня (не из снимка)"]
    # дашборд по нескольким снимкам — 422 до сборки среза
    second = await _snapshot(client)
    r = await client.get(f"{AN}/dashboard", headers=MC,
                         params=[("mode", "snapshot"), ("snapshot_id", snap),
                                 ("snapshot_id", second)])  # fmt: skip
    assert r.status_code == 422


async def test_heatmap_exports_orientation(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    grid = _sheet(await _xlsx(client, "heatmap.xlsx", {}), "Карта")
    assert [str(r[0])[:2] for r in grid[1:]] == ["1.", "2.", "3.", "4.", "5."]
    assert grid[0][1:] == ("A", "B", "C", "D", "E")
    assert grid[4][1] == 14  # A4
    # метка колонки сводной с «формулой» — текст, а не формула
    cat = await db.scalar(select(rm.Category).where(rm.Category.contour == "mc"))
    assert cat is not None
    cat.name = '=HYPERLINK("http://example.invalid","x")'
    await db.commit()
    content = await _xlsx(client, "pivot.xlsx", {"rows": "zone", "cols": "category"})
    ws = load_workbook(io.BytesIO(content))["Сводная"]
    head = next(c for c in ws[1] if str(c.value).startswith("=HYPERLINK"))
    assert head.data_type == "s"


async def test_package_decisions_masking_and_latest_meeting(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    snap = await _snapshot(client)
    meetings = []
    for day, ref in ((date(2026, 9, 1), "П-1"), (date(2026, 9, 20), f"П-2 (секретарь {FIO})")):
        body = {"meeting_date": day.isoformat(), "protocol_ref": ref}
        r = await client.post(f"{API}/committee/meetings", json=body, headers=MC)
        assert r.status_code == 201, r.text
        meetings.append(r.json()["id"])
    for mid in meetings:  # снимок у двух заседаний
        m = await db.get(rm.CommitteeMeeting, mid)
        assert m is not None
        m.snapshot_id = snap
    r = await client.post(f"{API}/committee/records", headers=MC,
                          json={"meeting_id": meetings[1], "risk_code": "R-03",
                                "event": "Протечка"})  # fmt: skip
    assert r.status_code == 201, r.text
    record = r.json()
    r02 = await db.scalar(select(rm.Risk).where(rm.Risk.code == "R-02"))
    r03 = await db.scalar(select(rm.Risk).where(rm.Risk.code == "R-03"))
    assert r02 is not None and r03 is not None
    r02.accepted_meeting_id = meetings[1]
    r02.name = f"Риск согласован с {FIO}"
    r03.accepted_record_id = record["id"]
    act = await db.scalar(
        select(rm.Action)
        .join(rm.ActionRisk, rm.ActionRisk.action_id == rm.Action.id)
        .where(rm.ActionRisk.risk_id == r02.id)
    )
    assert act is not None
    act.name, act.purpose = f"Проверка ({FIO})", f"Доложить {FIO}"
    await db.commit()

    r = await client.get(f"{API}/snapshots/{snap}/package.zip", headers=MC)
    assert r.status_code == 200, r.text
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    day = today_local().isoformat()
    doc = Document(io.BytesIO(zf.read(f"Протокол (черновик) {day}.docx")))
    paras = "\n".join(p.text for p in doc.paragraphs)
    cells = [[c.text for c in row.cells] for t in doc.tables for row in t.rows]
    assert "П-2 (секретарь [ФИО скрыто])" in paras  # последнее заседание снимка
    decisions = {row[0]: row for row in cells if row[0] in ("R-02", "R-03")}
    assert decisions["R-02"][1:] == ["Риск согласован с [ФИО скрыто]",
                                     "Риск принят решением заседания"]  # fmt: skip
    assert decisions["R-03"][2] == f"Риск принят (запись {record['code']})"
    assert "Тестов" not in paras + repr(cells)
    acts = load_workbook(io.BytesIO(zf.read(f"Мероприятия {day}.xlsx")))["Все мероприятия"]
    texts = " ".join(str(c.value) for row in acts.iter_rows() for c in row if c.value)
    assert "Проверка ([ФИО скрыто])" in texts and "Доложить [ФИО скрыто]" in texts
    assert "Тестов" not in texts
    with pdfplumber.open(io.BytesIO(zf.read(f"Тепловая карта {day}.pdf"))) as pdf:
        text = pdf.pages[0].extract_text()
    assert text.index("A1") < text.index("A3") < text.index("A5")  # уровень 1 сверху
