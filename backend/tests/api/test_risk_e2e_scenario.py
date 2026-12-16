"""Сквозной сценарий модуля рисков (спринт 22) на синтетической книге v3 (12 рисков, данные
вымышленные), одной цепочкой через API, как администратор на пилотном комитете:

импорт книги → переоценка риска → черновик методологии (ячейка карты) → анализ влияния →
публикация (пересчёт) → снимок → заседание комитета и запись K-NNN → мероприятие
(назначение, исполнение, подтверждение контролем) → выгрузка книги «v3+» → правка уровня в
файле → обратная загрузка (дифф) → применение → история риска с оценкой из файла → пакет
к комитету (книга, карта PDF, мероприятия, протокол DOCX)."""

import io
import re
import zipfile
from typing import Any

import httpx
from docx import Document
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import RiskReimportApplyOut, RiskReimportOut
from app.core.clock import today_local
from tests.api.test_risk_export import apply, edit, export, history, reimport
from tests.api.test_risk_import import MC, login, seed_mc, upload
from tests.fixtures.risk_v3_book import EXPECTED_COUNTS, ZONE_CODES, ZONE_MAP, build_book

API = "/api/v1/risk"
METHOD = f"{API}/methodology"
CHIEF, SAFETY = "mc-chief", "mc-safety"  # должности seed_mc: R-01 — контроль «охрана труда»
NAME = re.compile(r"\bТестов\b")  # синтетическое ФИО тестов: в выгрузках его быть не должно


def zone(code: str) -> str:
    return ZONE_CODES[ZONE_MAP[code]]


async def ok(r: httpx.Response, status: int = 200) -> Any:
    assert r.status_code == status, f"{r.request.method} {r.request.url.path}: {r.text[:500]}"
    return r.json()


async def test_pilot_committee_scenario(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
) -> None:
    today = today_local()
    await seed_mc(db)
    await login(client, "mc_admin")

    # 1. импорт книги v3
    report = await ok(await upload(client, build_book()), 201)
    registry = await ok(await client.get(f"{API}/risks", headers=MC))
    assert registry["total"] == EXPECTED_COUNTS["risks"] == 12
    assert report["report"]["summary"]["no_plan"] >= 1  # оранжевые без плана — флаг

    # 2. переоценка R-01: B4 (из файла) → C3 в интерфейсе, новая запись истории
    body = {"consequence_types": ["ОПЕР", "ФИН"], "level": 3, "probability_code": "C",
            "justification": "Переоценка после обхода насосной"}  # fmt: skip
    a = await ok(await client.post(f"{API}/risks/R-01/assessments", json=body, headers=MC), 201)
    assert (a["priority_code"], a["score"], a["zone_code"], a["channel"]) == (
        "C3", 9, zone("C3"), "ui",
    )  # fmt: skip
    assert [h["priority_code"] for h in await history(client, "R-01")] == ["C3", "B4"]

    # 3. методология: черновик, ячейка B2 → оранжевая, влияние — ровно R-07, публикация
    draft = await ok(await client.post(f"{METHOD}/drafts", headers=MC), 201)
    await ok(
        await client.put(
            f"{METHOD}/drafts/{draft['id']}/zone-map/B2", json={"zone_code": "orange"}, headers=MC
        )
    )
    impact = await ok(await client.get(f"{METHOD}/drafts/{draft['id']}/impact", headers=MC))
    assert [row["risk"] for row in impact["rows"]] == ["R-07"]
    assert (impact["rows"][0]["old_zone"], impact["rows"][0]["new_zone"]) == ("yellow", "orange")
    published = await ok(
        await client.post(
            f"{METHOD}/drafts/{draft['id']}/publish",
            json={"comment": "Решение пилотного комитета", "protocol_ref": "Протокол № 1"},
            headers=MC,
        )
    )
    assert (published["number"], published["status"]) == ("1.1", "published")
    assert published["published_at"] == today.isoformat()  # «сегодня» по поясу сервиса
    r07 = await history(client, "R-07")
    assert [(h["channel"], h["zone_code"], h["version_number"]) for h in r07] == [
        ("recalc", "orange", "1.1"),
        ("file", "yellow", "1.0"),
    ]

    # 4. снимок вручную: неизменяемая копия на сегодня
    snap = await ok(await client.post(f"{API}/snapshots", json={}, headers=MC), 201)
    assert snap["snapshot_date"] == today.isoformat() and snap["risks"] == 12

    # 5. заседание (снимок вида committee) и запись K-NNN по R-01
    meeting = await ok(
        await client.post(
            f"{API}/committee/meetings",
            json={
                "meeting_date": today.isoformat(),
                "protocol_ref": "Протокол № 1",
                "participants": "Генеральный директор; Финансовый директор",
            },  # fmt: skip
            headers=MC,
        ),
        201,
    )
    assert meeting["snapshot_id"] and meeting["snapshot_id"] != snap["id"]
    record = await ok(
        await client.post(
            f"{API}/committee/records",
            json={
                "meeting_id": meeting["id"],
                "risk_code": "R-01",
                "event": "Повторный отказ насоса",
                "status": "Открыт",
            },  # fmt: skip
            headers=MC,
        ),
        201,
    )
    assert re.fullmatch(r"K-\d{3}", record["code"]) and record["code"] == "K-004"
    assert (record["risk_code"], record["priority_code"]) == ("R-01", "C3")

    # 6. мероприятие по R-01: назначение → в работе → выполнено → подтверждено контролем
    act = await ok(
        await client.post(
            f"{API}/actions",
            json={"name": "Ревизия насосной станции", "risk_codes": ["R-01"]},
            headers=MC,
        ),
        201,
    )
    code = act["code"]
    assert act["status"] == "unassigned" and re.fullmatch(r"M-\d{4,}", code)
    patch = {"responsible_position_key": CHIEF, "due_plan": today.isoformat()}
    act = await ok(await client.patch(f"{API}/actions/{code}", json=patch, headers=MC))
    assert act["status"] == "planned"
    status = f"{API}/actions/{code}/status"
    await ok(await client.post(status, json={"status": "in_progress"}, headers=MC))
    patch = {"result_comment": "Акт ревизии"}
    await ok(await client.patch(f"{API}/actions/{code}", json=patch, headers=MC))
    act = await ok(await client.post(status, json={"status": "done"}, headers=MC))
    assert act["status"] == "done" and act["requires_confirmation"]  # R-01 — оранжевая
    r = await client.post(status, json={"status": "confirmed"}, headers=MC)
    assert r.status_code == 422  # без должности контроля риска — нельзя
    act = await ok(
        await client.post(
            status,
            json={"status": "confirmed", "control_position_key": SAFETY, "comment": "Принято"},
            headers=MC,
        )
    )
    assert act["status"] == "confirmed" and act["confirmation"]["position_key"] == SAFETY

    # 7. выгрузка «v3+» → правка уровня R-08 в файле (A4 → A5) → дифф → применение
    data = await export(client)
    diff = RiskReimportOut.model_validate(
        await ok(await reimport(client, edit(data, {("R-08", "L"): 5})), 201)
    )
    assert diff.summary.assessments == 1 and diff.summary.conflicts == 0
    (item,) = diff.items
    assert (item.kind, item.risk_code, item.applicable) == ("assessment", "R-08", True)
    out = RiskReimportApplyOut.model_validate(await ok(await apply(client, diff.id, [item.id])))
    assert out.applied == 1 and out.assessments == 1

    # 8. история R-08: оценка из файла сверху, прежняя сохранена
    r08 = await history(client, "R-08")
    assert (r08[0]["channel"], r08[0]["priority_code"], r08[0]["level"]) == ("file", "A5", 5)
    assert r08[0]["zone_code"] == zone("A5") and r08[0]["version_number"] == "1.1"
    assert r08[1]["priority_code"] == "A4"

    # 9. пакет к комитету по заседанию: книга, карта PDF, мероприятия, протокол
    r = await client.get(f"{API}/committee/meetings/{meeting['id']}/package.zip", headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    day = f"{today:%Y-%m-%d}"
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        names = z.namelist()
        assert {f"Тепловая карта {day}.pdf", f"Мероприятия {day}.xlsx",
                f"Протокол (черновик) {day}.docx"} <= set(names)  # fmt: skip
        assert any(n.startswith("Матрица рисков v3+") and n.endswith(".xlsx") for n in names)
        assert z.read(f"Тепловая карта {day}.pdf")[:4] == b"%PDF"
        ws = load_workbook(io.BytesIO(z.read(f"Мероприятия {day}.xlsx")))["Все мероприятия"]
        assert code in {row[0] for row in ws.iter_rows(min_row=2, values_only=True)}
        doc = Document(io.BytesIO(z.read(f"Протокол (черновик) {day}.docx")))
        text = "\n".join(p.text for p in doc.paragraphs) + "\n".join(
            c.text for t in doc.tables for row in t.rows for c in row.cells
        )
        assert record["code"] in text and "Протокол № 1" in text
        assert not NAME.search(text)
