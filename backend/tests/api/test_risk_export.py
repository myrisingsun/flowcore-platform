"""Выгрузка «v3+» и обратная загрузка (спринт 18, FR-E-01…06, 08) на синтетической книге v3:
совпадение выгрузки с исходником по листам 1–3, 5–10 (через parse_book), формулы и стиль,
маркер и метаданные, фильтры и снимок, обратная загрузка (дифф, конфликты, выборочное
применение, оценка канала file), плоские выгрузки, паспорт риска, formula injection,
изоляция контура и доступ. Данные вымышленные, без ФИО."""

import io
import re
from decimal import Decimal
from typing import Any
from urllib.parse import unquote

import httpx
from docx import Document
from openpyxl import load_workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.risk.schemas import RiskListOut, RiskReimportApplyOut, RiskReimportOut
from app.db import risk_models as rm
from app.db.models import ChangeLog
from app.domain.risk import parse_risk_refs, split_semicolon, strip_notes
from app.services.risk_book import ParsedBook, parse_book
from app.services.risk_common import NO_ACTIVE
from app.services.risk_export import (
    MARKER_AT,
    MARKER_CONTOUR,
    MARKER_ID,
    MARKER_SIG,
    SHEET_TITLES,
    marker_signature,
)
from app.services.risk_export import REGISTRY_HEADER as V3_HEADER
from tests.api.test_risk_import import DEV, MC, XLSX, login, seed_mc, upload
from tests.fixtures.risk_v3_book import (
    REGISTRY_HEADER,
    STRATEGY,
    TYPE_CODES,
    BookOptions,
    build_book,
    risk_set,
)

API = "/api/v1/risk"
BOOK = f"{API}/exports/v3.xlsx"
REIMPORT = f"{API}/exports/reimport"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
NAME = re.compile(r"\bТестов\b")  # синтетическое ФИО тестов (не «Тестовая книга»)


async def imported(
    client: httpx.AsyncClient, db: AsyncSession, opts: BookOptions | None = None
) -> bytes:
    await seed_mc(db)
    await login(client, "mc_admin")
    data = build_book(opts)
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    return data


async def export(client: httpx.AsyncClient, **params: Any) -> bytes:
    r = await client.get(BOOK, params=params, headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == XLSX
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-disposition"].startswith("attachment; filename=")
    return r.content


def comparable(book: ParsedBook) -> dict[int, Any]:
    """Значения листов 1–3, 5–10 так, как их хранит сервис: тексты владельца, контроля,
    надзора, ответственного, адресата — без скобок (ФИО не хранятся), меры и KRI — части
    через «;», связи чек-листа и плана — коды рисков; N/O/P — формулы (в выгрузке без кэша)."""

    def p(text: str | None) -> str | None:
        return strip_notes(text) or None

    return {
        1: (book.type_names, book.levels, sorted(book.criteria.items()), book.probability),
        2: (book.zones, sorted(book.zone_map.items())),
        3: [
            (
                r.code,
                r.source,
                r.category,
                r.name,
                r.scenario,
                r.legal_basis,
                sorted(r.consequences),
                r.level,
                r.probability,
                split_semicolon(r.measures_text),
                p(r.owner_text),
                p(r.control_text),
                p(r.oversight_text),
                split_semicolon(r.kri_text),
                r.links_text,
                r.origin,
                r.status,
            )
            for r in book.risks
        ],  # fmt: skip
        5: [
            (
                r.source,
                r.trigger,
                r.grade_code,
                r.norm_term,
                r.responders_text,
                r.action,
                r.recorded_in,
            )
            for r in book.rules
        ],  # fmt: skip
        6: [
            (
                i.number,
                i.grade_code,
                i.norm_term,
                i.area,
                i.violation_group,
                i.violation,
                i.category,
                i.legal_basis,
                i.update_note,
                sorted(parse_risk_refs(i.risks_text)),
            )
            for i in book.checklist
        ],  # fmt: skip
        7: (book.legal_entities, book.violation_groups, book.rating),
        8: [
            (
                r.code,
                r.risk_code,
                r.registered_text,
                r.event,
                r.legal_entity_text,
                p(r.owner_text),
                r.priority_code,
                r.status,
                r.plan_text,
                r.due_text,
                r.monthly_result,
                r.escalation,
            )
            for r in book.records
        ],  # fmt: skip
        9: [
            (
                i.number,
                i.name,
                i.purpose,
                sorted(parse_risk_refs(i.risks_text)),
                p(i.responsible_text),
                i.priority,
            )
            for i in book.plan
        ],  # fmt: skip
        10: [(q.number, q.question, q.purpose, p(q.addressee)) for q in book.questions],
    }


def edit(data: bytes, changes: dict[tuple[str, str], Any], sheet: int = 3) -> bytes:
    """Правка выгрузки: (код в колонке A, буква колонки) -> значение."""
    wb = load_workbook(io.BytesIO(data))
    ws = wb.worksheets[sheet]
    rows = {str(row[0].value): row[0].row for row in ws.iter_rows(min_row=3) if row[0].value}
    for (code, col), value in changes.items():
        ws[f"{col}{rows[code]}"] = value
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def append_row(data: bytes, values: list[Any], sheet: int) -> bytes:
    wb = load_workbook(io.BytesIO(data))
    wb.worksheets[sheet].append(values)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def reimport(client: httpx.AsyncClient, data: bytes, name: str = "v3plus.xlsx") -> Any:
    r = await client.post(REIMPORT, files={"file": (name, data, XLSX)}, headers=MC)
    return r


async def apply(client: httpx.AsyncClient, rid: int, ids: list[int]) -> httpx.Response:
    return await client.post(f"{REIMPORT}/{rid}/apply", json={"items": ids}, headers=MC)


async def history(client: httpx.AsyncClient, code: str) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/risks/{code}", headers=MC)
    assert r.status_code == 200, r.text
    return r.json()["history"]


# ---------- книга «v3+» = исходник ----------


async def test_roundtrip_synthetic(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    source = await imported(client, db)
    data = await export(client)
    assert comparable(parse_book(data)) == comparable(parse_book(source))

    wb = load_workbook(io.BytesIO(data))
    assert wb.sheetnames == list(SHEET_TITLES)
    props = {p.name: p.value for p in wb.custom_doc_props.props}
    exp = await db.scalar(select(rm.RiskExport))
    assert exp is not None and props[MARKER_ID] == str(exp.id) and props[MARKER_CONTOUR] == "mc"
    at = exp.created_at.isoformat()
    assert props[MARKER_AT] == at and props[MARKER_SIG] == marker_signature(exp.id, "mc", at)
    assert MARKER_ID == "hc_risk_export_id" and set(props) >= {
        "hc_risk_export_id", "hc_risk_contour", "hc_risk_exported_at", "hc_risk_signature",
    }  # fmt: skip
    assert all(name.startswith("hc_risk_") for name in props)
    assert wb.properties.creator == "Расчёт численности"
    assert exp.risks == 12 and exp.contour == "mc" and exp.snapshot_id is None
    assert set(exp.baseline["risks"]) == {f"R-{i:02d}" for i in range(1, 13)}
    assert exp.baseline["risks"]["R-01"]["owner"] == "Главный инженер"  # без скобок
    log = await db.scalar(select(ChangeLog).where(ChangeLog.entity == "risk_export"))
    assert log is not None and log.entity_key == str(exp.id) and "рисков 12" in log.comment

    # формулы N/P и зоны комитета — как в исходнике; O — формула исходника в IFERROR(…; "")
    # (FR-E-04: риск без оценки не даёт #N/A, решение S18 в REQUIREMENTS)
    src = load_workbook(io.BytesIO(source))
    reg, src_reg = wb.worksheets[3], src.worksheets[3]
    header = [c.value for c in reg[2]]
    assert header == [*V3_HEADER[:6], *TYPE_CODES, *V3_HEADER[6:]]  # шапка книги заказчика
    assert len(header) == len(REGISTRY_HEADER) == 24
    for row in range(3, 15):
        for col in "NP":
            assert reg[f"{col}{row}"].value == src_reg[f"{col}{row}"].value
        assert reg[f"O{row}"].value == f'=IFERROR({src_reg[f"O{row}"].value[1:]},"")'
    assert wb.worksheets[8]["H3"].value == src.worksheets[8]["H3"].value
    summary = wb.worksheets[4]
    assert summary["B4"].value.startswith("=COUNTIF('3. Реестр рисков'!C3:C14,")
    assert summary["C4"].value.startswith("=IFERROR(ROUND(AVERAGEIF('3. Реестр рисков'!C3:C14,")
    assert summary["D4"].value == (
        "=SUMPRODUCT(MAX(('3. Реестр рисков'!C3:C14=$A4)*(\"0\"&'3. Реестр рисков'!O3:O14)))"
    )
    assert wb.worksheets[7]["F12"].value == "=10-B12*$D$5/3"  # балл группы

    # списки, условное форматирование зон, стиль исходника
    lists = {str(d.sqref): d.formula1 for d in reg.data_validations.dataValidation}
    assert lists["L3:L14"] == '"1,2,3,4,5"' and lists["M3:M14"] == '"A,B,C,D,E"'
    assert "Открыт" in lists["X3:X14"]
    rules = [r.formula[0] for cf in reg.conditional_formatting for r in cf.rules]
    assert rules == [f'LEFT($P3,3)="{p}"' for p in ("Зел", "Жёл", "Ора", "Кра")]
    assert reg.freeze_panes == "E3" and reg.auto_filter.ref == "A2:X14"
    assert reg["A2"].fill.fgColor.rgb == "007AB648" and reg["A2"].font.b
    assert reg["A4"].fill.fgColor.rgb == "00E8F5D9" and reg["L3"].fill.fgColor.rgb == "00FFF2CC"
    assert wb.worksheets[2]["B4"].fill.fgColor.rgb == "00C6EFCE"  # A1 — зелёная

    # листы 11–13
    actions = list(wb.worksheets[11].iter_rows(min_row=3, values_only=True))
    assert len(actions) == await db.scalar(select(func.count()).select_from(rm.Action))
    history_rows = list(wb.worksheets[13].iter_rows(min_row=3, values_only=True))
    assert len(history_rows) == 12 and {r[8] for r in history_rows} == {"Файл"}
    links = {r[0]: r for r in wb.worksheets[12].iter_rows(min_row=3, values_only=True)}
    assert links["R-01"][3] == "Главный инженер" and links["R-01"][8] == "все"

    # выгрузку понимает импорт S15: повтор без изменений
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    reg_diff = next(s for s in r.json()["report"]["sheets"] if s["object"] == "risks")
    assert (reg_diff["new"], reg_diff["changed"]) == (0, 0)


async def test_strategy_refs_follow_zones(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Справочник «код → зона» на листе 2 — там, куда ссылаются формулы P реестра."""
    await imported(client, db)
    wb = load_workbook(io.BytesIO(await export(client)))
    s2 = wb[STRATEGY]
    p3 = wb.worksheets[3]["P3"].value
    assert "$A$19:$A$43" in p3 and s2["A19"].value == "A1" and s2["A43"].value == "E5"
    assert [c.value for c in s2[3]][1:6] == ["A", "B", "C", "D", "E"]


async def test_export_filters(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db, BookOptions(items=risk_set()))
    entities = (await client.get(f"{API}/legal-entities", headers=MC)).json()
    alpha, beta = entities[0]["id"], entities[1]["id"]
    # R-01…R-05 применимы только к БЕТА (исключения), остальные — ко всем
    r = await client.post(
        f"{API}/risks/bulk",
        json={"codes": [f"R-0{i}" for i in range(1, 6)], "legal_entity_ids": [beta]},
        headers=MC,
    )
    assert r.status_code == 200, r.text

    def codes(data: bytes) -> list[str]:
        return [r.code for r in parse_book(data).risks]

    alpha_codes = codes(await export(client, legal_entity_id=alpha))
    assert len(alpha_codes) == 46 and "R-01" not in alpha_codes
    assert len(codes(await export(client, legal_entity_id=beta))) == 51
    orange = codes(await export(client, zone="orange"))
    screen = RiskListOut.model_validate(
        (await client.get(f"{API}/risks", params={"zone": "orange"}, headers=MC)).json()
    )
    assert orange == [i.code for i in screen.items] and len(orange) == 16
    gd = codes(await export(client, owner="Генеральный"))
    assert len(gd) == 19
    exp = await db.scalar(select(rm.RiskExport).order_by(rm.RiskExport.id.desc()))
    # текст фильтра владельца не хранится ни в filters, ни в журнале
    assert exp is not None and exp.filters["owner"] is True and exp.risks == 19
    entry = await db.scalar(
        select(ChangeLog).where(
            ChangeLog.entity == "risk_export", ChangeLog.entity_key == str(exp.id)
        )
    )
    assert entry is not None and "owner=<задан>" in entry.comment
    assert "Генеральный" not in entry.comment and "Генеральный" not in str(exp.filters)
    # лист 4 и реестр комитета — только по выгруженным рискам
    wb = load_workbook(io.BytesIO(await export(client, zone="green")))  # R-03, R-04
    assert [r[:2] for r in wb.worksheets[8].iter_rows(min_row=3, values_only=True)] == [
        ("K-002", "R-03")  # K-001 (R-01) и K-003 (R-05) — оранжевые риски
    ]
    assert wb.worksheets[4]["B4"].value.endswith('C3:C4,"Операционные / техногенные")')

    bad = await client.get(BOOK, params={"zone": "purple"}, headers=MC)
    assert bad.status_code == 422


async def test_export_snapshot(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    snap = (await client.post(f"{API}/snapshots", json={}, headers=MC)).json()
    r = await client.post(
        f"{API}/risks/R-08/assessments",
        json={"consequence_types": ["БЕЗ"], "level": 5, "probability_code": "E",
              "justification": "Переоценка после снимка"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 201, r.text
    book = parse_book(await export(client, snapshot_id=snap["id"]))
    r08 = next(r for r in book.risks if r.code == "R-08")
    assert (r08.level, r08.probability) == (4, "A")  # из снимка, не текущая E5
    current = next(r for r in parse_book(await export(client)).risks if r.code == "R-08")
    assert (current.level, current.probability) == (5, "E")
    assert (await client.get(BOOK, params={"snapshot_id": 999}, headers=MC)).status_code == 404
    assert (await client.get(BOOK, params={"version_id": 999}, headers=MC)).status_code == 404

    # выгрузка снимка обратно не загружается — и после удаления снимка (FK SET NULL)
    data = await export(client, snapshot_id=snap["id"])
    r = await reimport(client, data)
    assert r.status_code == 422 and "снимка" in r.json()["detail"]
    exp = await db.scalar(select(rm.RiskExport).order_by(rm.RiskExport.id.desc()))
    assert exp is not None and exp.filters["snapshot_id"] == snap["id"]
    exp.snapshot_id = None
    await db.commit()
    r = await reimport(client, data)
    assert r.status_code == 422 and "снимка" in r.json()["detail"]


# ---------- обратная загрузка ----------


async def test_reimport_r08_level_is_new_assessment(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await export(client)
    r = await reimport(client, edit(data, {("R-08", "L"): 5}))
    assert r.status_code == 201, r.text
    diff = RiskReimportOut.model_validate(r.json())
    assert diff.summary.assessments == 1 and diff.summary.fields == 0
    assert diff.summary.conflicts == 0 and diff.uploaded_by == "mc_admin"
    (item,) = diff.items
    assert (item.kind, item.risk_code, item.conflict, item.applicable) == (
        "assessment", "R-08", False, True,
    )  # fmt: skip
    assert item.file_value == "A5 (БЕЗ, ЮР)" and item.service_value == "A4 (БЕЗ, ЮР)"
    assert item.assessment is not None
    assert (item.assessment.priority_code, item.assessment.zone_code) == ("A5", "orange")
    assert len(await history(client, "R-08")) == 1  # дифф ничего не применяет

    r = await apply(client, diff.id, [item.id])
    assert r.status_code == 200, r.text
    out = RiskReimportApplyOut.model_validate(r.json())
    assert out.assessments == 1 and out.applied == 1
    hist = await history(client, "R-08")
    assert len(hist) == 2
    assert (hist[0]["channel"], hist[0]["priority_code"], hist[0]["level"]) == ("file", "A5", 5)
    assert hist[0]["justification"].startswith("Из файла выгрузки №")
    assert hist[1]["priority_code"] == "A4"  # прежняя запись сохранена
    logs = (
        await db.execute(
            select(ChangeLog).where(
                ChangeLog.entity == "risk_assessment", ChangeLog.entity_key == "R-08"
            )
        )
    ).scalars()
    assert any("из файла" in (e.comment or "") for e in logs)

    again = await apply(client, diff.id, [item.id])
    assert again.status_code == 409


async def test_reimport_conflict_and_selective_apply(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await export(client)
    # после выгрузки в сервисе: сценарий R-08 и база R-03
    for code, body in (("R-08", {"scenario": "Сценарий из сервиса"}),
                       ("R-03", {"legal_basis": "База из сервиса"})):  # fmt: skip
        r = await client.patch(f"{API}/risks/{code}", json=body, headers=MC)
        assert r.status_code == 200, r.text
    edited = edit(
        data,
        {
            ("R-08", "E"): "Сценарий из файла",  # конфликт
            ("R-02", "D"): "Рост долгов собственников",  # только в файле
            ("R-04", "R"): "Инженер по охране труда",
        },
    )
    r = await reimport(client, edited)
    assert r.status_code == 201, r.text
    diff = RiskReimportOut.model_validate(r.json())
    items = {(i.risk_code, i.field): i for i in diff.items}
    assert set(items) == {("R-08", "scenario"), ("R-02", "name"), ("R-04", "owner")}
    conflict = items[("R-08", "scenario")]
    assert conflict.conflict and conflict.service_changed_at is not None
    assert (conflict.file_value, conflict.service_value, conflict.exported_value) == (
        "Сценарий из файла", "Сценарий из сервиса", "Вымышленный сценарий для теста",
    )  # fmt: skip
    assert not items[("R-02", "name")].conflict
    assert diff.summary.conflicts == 1
    # правка только в сервисе (R-03) файлом не откатывается — её нет в диффе

    r = await apply(client, diff.id, [items[("R-02", "name")].id, items[("R-04", "owner")].id])
    assert r.status_code == 200, r.text
    assert r.json()["fields"] == 2
    cards = {c: (await client.get(f"{API}/risks/{c}", headers=MC)).json() for c in ("R-02", "R-08")}
    assert cards["R-02"]["name"] == "Рост долгов собственников"
    assert cards["R-08"]["scenario"] == "Сценарий из сервиса"  # не выбран — не применён
    journal = (await client.get(f"{API}/risks/R-02/journal", headers=MC)).json()
    assert journal[0]["field"] == "name" and "из файла" in journal[0]["comment"]


async def test_reimport_stale_and_bad_files(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    source = await imported(client, db)
    data = await export(client)
    r = await reimport(client, source)  # книга v3 без маркера
    assert r.status_code == 422 and "импорт" in r.json()["detail"]

    wb = load_workbook(io.BytesIO(data))
    for p in wb.custom_doc_props.props:
        if p.name == MARKER_ID:
            p.value = "999"
    buf = io.BytesIO()
    wb.save(buf)
    assert (await reimport(client, buf.getvalue())).status_code == 422

    r = await reimport(client, edit(data, {("R-05", "D"): "Авария узла учёта"}))
    diff = r.json()
    (item,) = diff["items"]
    # между проверкой файла и применением поле изменили в сервисе
    r = await client.patch(f"{API}/risks/R-05", json={"name": "Другое название"}, headers=MC)
    assert r.status_code == 200
    r = await apply(client, diff["id"], [item["id"]])
    assert r.status_code == 409 and "R-05" in r.json()["detail"]
    assert (await apply(client, diff["id"], [999])).status_code == 422
    assert (await apply(client, 999, [1])).status_code == 404
    assert (await client.post(f"{REIMPORT}/{diff['id']}/apply", json={"items": []},
                              headers=MC)).status_code == 422  # fmt: skip
    r = await client.post(REIMPORT, files={"file": ("a.txt", b"x", "text/plain")}, headers=MC)
    assert r.status_code == 400


async def test_reimport_new_risk_and_actions(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await export(client)
    wb = load_workbook(io.BytesIO(data))
    reg = wb.worksheets[3]
    new_row = ["R-13", "Подрядчики", "Финансовые", "Новый риск из файла", "Сценарий", None,
               None, "ДА", None, None, None, 3, "C", None, None, None,
               "Мера один; Мера два", "Финансовый директор", None, None, "Индикатор", None,
               None, "Открыт"]  # fmt: skip
    reg.append(new_row)
    r01 = next(row[0].row for row in reg.iter_rows(min_row=3) if row[0].value == "R-01")
    reg[f"Q{r01}"] = reg[f"Q{r01}"].value + "; Новая мера R-01"
    reg[f"X{r01}"] = "В работе"  # статус из файла не применяется
    acts = wb.worksheets[11]
    first = next(row for row in acts.iter_rows(min_row=3) if row[0].value == "M-0001")
    first[4].value = "Запланировано"
    acts.append([None, "Новое мероприятие из файла", None, None, "В работе", "R-02, R-03",
                 "Главный инженер"])  # fmt: skip
    acts.append([None, "Мероприятие без риска", None, None, None, "R-99", None])
    buf = io.BytesIO()
    wb.save(buf)

    r = await reimport(client, buf.getvalue())
    assert r.status_code == 201, r.text
    diff = RiskReimportOut.model_validate(r.json())
    by_kind: dict[str, list[Any]] = {}
    for i in diff.items:
        by_kind.setdefault(i.kind, []).append(i)
    (new_risk,) = by_kind["risk_new"]
    assert new_risk.risk_code == "R-13" and new_risk.applicable
    assert new_risk.assessment is not None and new_risk.assessment.priority_code == "C3"
    fields = {(i.risk_code, i.field): i for i in by_kind["field"]}
    assert set(fields) == {("R-01", "measures"), ("R-01", "status")}
    assert not fields[("R-01", "status")].applicable
    (status_change,) = by_kind["action_field"]
    assert (status_change.action_code, status_change.file_value) == ("M-0001", "Запланировано")
    # S20: статус из файла — только по допустимым переходам; без ответственного и срока
    # «Запланировано» недопустимо
    assert not status_change.applicable and "ответственного" in (status_change.note or "")
    new_actions = {i.file_value: i for i in by_kind["action_new"]}
    assert new_actions["Новое мероприятие из файла"].applicable
    assert "Не назначено" in (new_actions["Новое мероприятие из файла"].note or "")
    assert not new_actions["Мероприятие без риска"].applicable

    blocked = await apply(client, diff.id, [fields[("R-01", "status")].id])
    assert blocked.status_code == 422
    ids = [i.id for i in diff.items if i.applicable]
    r = await apply(client, diff.id, ids)
    assert r.status_code == 200, r.text
    out = RiskReimportApplyOut.model_validate(r.json())
    assert out.risks_created == ["R-13"] and out.actions_changed == 0
    assert len(out.actions_created) == 4  # 2 меры R-13, 1 мера R-01, 1 мероприятие листа 11

    card = (await client.get(f"{API}/risks/R-13", headers=MC)).json()
    assert card["history"][0]["channel"] == "file" and card["current"]["priority_code"] == "C3"
    assert card["status"]["name"] == "Открыт" and card["owner_text"] == "Финансовый директор"
    assert [a["name"] for a in card["actions"]] == ["Мера один", "Мера два"]
    assert [k["name"] for k in card["kri"]] == ["Индикатор"]
    r01 = (await client.get(f"{API}/risks/R-01", headers=MC)).json()
    assert "Новая мера R-01" in [a["name"] for a in r01["actions"]]
    assert r01["status"]["name"] == "Открыт"
    m1 = await db.scalar(select(rm.Action).where(rm.Action.code == "M-0001"))
    assert m1 is not None and m1.status == "unassigned"
    manual = await db.scalar(select(rm.Action).where(rm.Action.origin == "manual"))
    assert manual is not None and manual.status == "unassigned"


# ---------- плоские выгрузки, паспорт ----------


def xlsx_rows(content: bytes) -> list[tuple[Any, ...]]:
    ws = load_workbook(io.BytesIO(content)).worksheets[0]
    return [r for r in ws.iter_rows(min_row=2, values_only=True) if any(v is not None for v in r)]


async def test_flat_exports(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db, BookOptions(items=risk_set()))
    for params in ({}, {"zone": "orange"}, {"sort": "-score", "limit": 5, "offset": 3},
                   {"q": "насос", "owner": "Генеральный"}, {"owner": "Генеральный"}):  # fmt: skip
        screen = (await client.get(f"{API}/risks", params=params, headers=MC)).json()
        r = await client.get(f"{API}/exports/registry.xlsx", params=params, headers=MC)
        assert r.status_code == 200, r.text
        rows = xlsx_rows(r.content)
        assert len(rows) == len(screen["items"]), params
        assert [row[0] for row in rows] == [i["code"] for i in screen["items"]]

    r = await client.get(f"{API}/exports/actions.xlsx", headers=MC)
    total = await db.scalar(select(func.count()).select_from(rm.Action))
    assert r.status_code == 200 and len(xlsx_rows(r.content)) == total
    r = await client.get(f"{API}/exports/actions.xlsx", params={"risk": "r-1"}, headers=MC)
    assert all("R-01" in row[5] for row in xlsx_rows(r.content))
    r = await client.get(f"{API}/exports/actions.xlsx", params={"origin": "dev_plan"}, headers=MC)
    assert len(xlsx_rows(r.content)) == 4

    a = (await client.post(f"{API}/snapshots", json={}, headers=MC)).json()
    await client.post(
        f"{API}/risks/R-02/assessments",
        json={"consequence_types": ["ФИН"], "level": 5, "probability_code": "E",
              "justification": "Рост"},
        headers=MC,
    )  # fmt: skip
    b = (await client.post(f"{API}/snapshots", json={}, headers=MC)).json()
    r = await client.get(
        f"{API}/exports/snapshots-compare.xlsx", params={"a": a["id"], "b": b["id"]}, headers=MC
    )
    rows = xlsx_rows(r.content)
    assert len(rows) == 51
    changed = [row for row in rows if row[-1] != "без изменений"]
    assert [(row[0], row[-1]) for row in changed] == [("R-02", "зона выше")]
    bad = await client.get(
        f"{API}/exports/snapshots-compare.xlsx", params={"a": a["id"], "b": 999}, headers=MC
    )
    assert bad.status_code == 404
    kinds = (
        await db.execute(select(ChangeLog.entity_key).where(ChangeLog.entity == "risk_export"))
    ).scalars()
    assert {"registry", "actions", "snapshots"} <= set(kinds)
    comments = (
        await db.execute(select(ChangeLog.comment).where(ChangeLog.entity_key == "registry"))
    ).scalars()
    joined = " ".join(c or "" for c in comments)
    assert "q=<задан>" in joined and "owner=<задан>" in joined
    assert "насос" not in joined and "Генеральный" not in joined


async def test_passport_r01(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    r = await client.get(f"{API}/risks/R-01/passport.docx", headers=MC)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == DOCX
    assert r.headers["cache-control"] == "no-store"
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    name = unquote(r.headers["content-disposition"].split("filename*=UTF-8''")[1])
    assert name == "Паспорт риска R-01 mc.docx"
    doc = Document(io.BytesIO(r.content))
    text = "\n".join(p.text for p in doc.paragraphs)
    cells = "\n".join(c.text for t in doc.tables for row in t.rows for c in row.cells)
    assert "Паспорт риска R-01" in text and "Отказ насосной станции" in text
    card = (await client.get(f"{API}/risks/R-01", headers=MC)).json()
    assert len(card["actions"]) == 5  # 3 меры, решение комитета K-001, пункт плана 1
    for a in card["actions"]:
        assert a["code"] in cells and a["name"] in cells
    assert "B4" in text and "Файл" in cells  # текущая оценка и история
    assert "(врио)" not in cells  # владелец без скобок
    assert "{{" not in text + cells and "{%" not in text + cells
    assert (await client.get(f"{API}/risks/R-99/passport.docx", headers=MC)).status_code == 404


# ---------- безопасность ----------


async def test_formula_injection(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    payload = '=HYPERLINK("http://evil","x")'
    r = await client.patch(
        f"{API}/risks/R-02", json={"name": payload, "scenario": "+cmd|' /C calc'!A0"}, headers=MC
    )
    assert r.status_code == 200, r.text
    wb = load_workbook(io.BytesIO(await export(client)))
    reg = wb.worksheets[3]
    row = next(r[0].row for r in reg.iter_rows(min_row=3) if r[0].value == "R-02")
    for col in "DE":
        cell = reg[f"{col}{row}"]
        assert cell.data_type == "s" and cell.quotePrefix, col
    assert reg[f"D{row}"].value == payload
    links = wb.worksheets[12]
    cell = next(r[1] for r in links.iter_rows(min_row=3) if r[0].value == "R-02")
    assert cell.data_type == "s" and cell.quotePrefix
    flat = await client.get(f"{API}/exports/registry.xlsx", headers=MC)
    ws = load_workbook(io.BytesIO(flat.content)).worksheets[0]
    cell = next(r[1] for r in ws.iter_rows(min_row=2) if r[0].value == "R-02")
    assert cell.data_type == "s" and cell.quotePrefix


async def test_budget_not_number_exported_empty(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Бюджет NaN в БД (обход API) — пустая ячейка выгрузки, без 500."""
    await imported(client, db)
    action = await db.scalar(select(rm.Action).order_by(rm.Action.id).limit(1))
    assert action is not None
    action.budget = Decimal("NaN")
    await db.commit()
    for url in (f"{API}/exports/actions.xlsx", BOOK):
        r = await client.get(url, headers=MC)
        assert r.status_code == 200, url
    rows = xlsx_rows((await client.get(f"{API}/exports/actions.xlsx", headers=MC)).content)
    assert next(row for row in rows if row[0] == action.code)[14] is None


async def test_contour_isolation(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    # данные контура developer в схеме risk не попадают в выгрузку mc
    db.add(rm.Risk(contour="developer", code="R-77", name="Чужой риск", sort=1))
    await db.commit()
    codes = [r.code for r in parse_book(await export(client)).risks]
    assert "R-77" not in codes and len(codes) == 12
    # маркер выгрузки другого контура не принимается
    data = await export(client)
    exp = await db.scalar(select(rm.RiskExport).order_by(rm.RiskExport.id.desc()))
    assert exp is not None
    exp.contour = "developer"
    await db.commit()
    r = await reimport(client, edit(data, {("R-05", "D"): "Другое"}))
    assert r.status_code == 422

    await login(client, "both_admin")
    r = await client.get(BOOK, headers=DEV)  # методика mc в developer не используется
    assert r.status_code == 409 and r.json()["detail"] == NO_ACTIVE
    r = await client.get(f"{API}/risks/R-01/passport.docx", headers=DEV)
    assert r.status_code == 404


async def test_access(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    routes = (
        ("GET", BOOK),
        ("GET", f"{API}/exports/registry.xlsx"),
        ("GET", f"{API}/exports/actions.xlsx"),
        ("GET", f"{API}/risks/R-01/passport.docx"),
        ("POST", f"{REIMPORT}/1/apply"),
    )
    for method, url in routes:
        assert (await client.request(method, url, headers=MC)).status_code == 401
    await login(client, "mc_viewer")
    for method, url in routes:
        r = await client.request(method, url, headers=MC, json={"items": [1]})
        # гость выгружает (чтение), обратную загрузку не применяет (ADR-22)
        if method == "GET":
            assert r.status_code not in (401, 403), url
        else:
            assert r.status_code == 403, url


# ---------- обратная загрузка: доработки по ревью ----------


def with_actions(data: bytes, rows: list[list[Any]]) -> bytes:
    wb = load_workbook(io.BytesIO(data))
    for row in rows:
        wb.worksheets[11].append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def test_reimport_manual_actions_unique(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Две новые строки листа 11 в одном файле и новая строка в следующей загрузке — без
    нарушения uq_actions_contour_origin; повтор той же загрузки — новые мероприятия."""
    await imported(client, db)
    data = await export(client)
    two = with_actions(data, [[None, "Первое", None, None, None, "R-02"],
                              [None, "Второе", None, None, None, "R-03"]])  # fmt: skip
    r = await reimport(client, two)
    assert r.status_code == 201, r.text
    ids = [i["id"] for i in r.json()["items"] if i["kind"] == "action_new"]
    assert len(ids) == 2
    r = await apply(client, r.json()["id"], ids)
    assert r.status_code == 200, r.text
    first = r.json()["actions_created"]
    assert len(first) == 2

    for _ in range(2):  # тот же файл выгрузки ещё раз (новая строка не помнит прежней)
        r = await reimport(client, with_actions(data, [[None, "Третье", None, None, None,
                                                         "R-04"]]))  # fmt: skip
        assert r.status_code == 201, r.text
        ids = [i["id"] for i in r.json()["items"] if i["kind"] == "action_new"]
        r = await apply(client, r.json()["id"], ids)
        assert r.status_code == 200, r.text
    manual = (
        (await db.execute(select(rm.Action).where(rm.Action.origin == "manual"))).scalars().all()
    )
    assert len(manual) == 4
    assert all(a.origin_ref == a.code and a.norm_hash for a in manual)


async def test_reimport_assessment_without_types(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await export(client)
    wb = load_workbook(io.BytesIO(edit(data, {("R-08", c): None for c in "GHIJK"})))
    wb.worksheets[3].append(["R-13", "Подрядчики", "Финансовые", "Риск без типов", None, None,
                             None, None, None, None, None, 3, "C", None, None, None, None,
                             "Финансовый директор"])  # fmt: skip
    buf = io.BytesIO()
    wb.save(buf)
    r = await reimport(client, buf.getvalue())
    assert r.status_code == 201, r.text
    items = {i["kind"]: i for i in r.json()["items"]}
    assert not items["assessment"]["applicable"]
    assert items["assessment"]["note"] == "Не заданы типы последствий"
    assert not items["risk_new"]["applicable"]
    assert "не заданы типы последствий" in items["risk_new"]["note"]
    assert (await apply(client, r.json()["id"], [items["assessment"]["id"]])).status_code == 422


async def test_reimport_person_names_not_applied(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """ФИО во владельце риска и ответственном из файла: элемент не применяется, в диффе —
    без ФИО; должность без ФИО применяется."""
    await imported(client, db)
    data = await export(client)
    data = edit(data, {("R-04", "R"): "Инженер Тестов Т.Т.",
                       ("R-05", "R"): "Инженер по охране труда"})  # fmt: skip
    data = edit(data, {("M-0001", "G"): "Тестов Т.Т.", ("M-0002", "G"): "Энергетик"}, sheet=11)
    data = with_actions(data, [[None, "Обход", None, None, None, "R-02", "Т.Т. Тестов"]])
    r = await reimport(client, data)
    assert r.status_code == 201, r.text
    assert not NAME.search(r.text)
    rec = await db.get(rm.RiskReimport, r.json()["id"])
    assert rec is not None and not NAME.search(str(rec.diff))
    items = r.json()["items"]
    by_key = {(i["kind"], i["risk_code"] or i["action_code"]): i for i in items}
    blocked = [by_key[("field", "R-04")], by_key[("action_field", "M-0001")],
               next(i for i in items if i["kind"] == "action_new")]  # fmt: skip
    for item in blocked:
        assert not item["applicable"] and "Уберите ФИО — укажите должность" in item["note"]
    assert by_key[("field", "R-04")]["file_value"] == "Инженер"  # замаскированное
    ok = [by_key[("field", "R-05")]["id"], by_key[("action_field", "M-0002")]["id"]]
    r = await apply(client, r.json()["id"], ok)
    assert r.status_code == 200, r.text
    m2 = await db.scalar(select(rm.Action).where(rm.Action.code == "M-0002"))
    assert m2 is not None and m2.responsible_text == "Энергетик"
    texts = (await db.execute(select(rm.Action.responsible_text))).scalars()
    assert all("ФИО" not in (t or "") for t in texts)


async def test_reimport_marker_must_match(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = await export(client)
    other = await export(client)  # вторая выгрузка: id 2

    def patched(src: bytes, **values: str | None) -> bytes:
        wb = load_workbook(io.BytesIO(src))
        props = wb.custom_doc_props
        for p in list(props.props):
            if p.name in values:
                if values[p.name] is None:
                    props.props.remove(p)
                else:
                    p.value = values[p.name]
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue()

    assert (await reimport(client, data)).status_code == 201
    first = await db.scalar(select(rm.RiskExport).where(rm.RiskExport.id == 1))
    assert first is not None
    for bad in (
        patched(data, **{MARKER_SIG: None}),  # без подписи
        patched(data, **{MARKER_SIG: "0" * 64}),  # чужая подпись
        patched(data, **{MARKER_AT: "2020-01-01T00:00:00+00:00"}),  # время не то
        patched(other, **{MARKER_ID: "1"}),  # id другой выгрузки с её подписью
    ):
        r = await reimport(client, bad)
        assert r.status_code == 422 and "импорт" in r.json()["detail"]


async def test_reimport_action_conflict_by_field(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Правка ответственного в сервисе после выгрузки не делает конфликтом правку названия."""
    await imported(client, db)
    data = await export(client)
    r = await reimport(client, edit(data, {("M-0001", "G"): "Энергетик"}, sheet=11))
    (item,) = r.json()["items"]
    assert (await apply(client, r.json()["id"], [item["id"]])).status_code == 200
    r = await reimport(client, edit(data, {("M-0001", "B"): "Новое название"}, sheet=11))
    (item,) = r.json()["items"]
    assert (item["field"], item["conflict"]) == ("name", False)
    r = await reimport(client, edit(data, {("M-0001", "G"): "Инженер"}, sheet=11))
    (item,) = r.json()["items"]
    assert (item["field"], item["conflict"]) == ("responsible", True)


async def test_reimport_bad_action_code(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    data = with_actions(await export(client), [["X-12", "Чужая строка", None, None, None, "R-02"]])
    r = await reimport(client, data)
    (item,) = r.json()["items"]
    assert item["kind"] == "action_new" and not item["applicable"]
    assert "M-NNNN" in item["note"] and "X-12" in item["note"]


async def test_reimport_new_dictionary_value(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await imported(client, db)
    r = await reimport(client, edit(await export(client), {("R-02", "C"): "Новая категория"}))
    (item,) = r.json()["items"]
    assert item["applicable"] and item["note"] == (
        "Будет создано значение справочника «Категория»: Новая категория"
    )
    assert (await apply(client, r.json()["id"], [item["id"]])).status_code == 200
    cat = await db.scalar(select(rm.Category).where(rm.Category.name == "Новая категория"))
    assert cat is not None and cat.contour == "mc"
    log = await db.scalar(
        select(ChangeLog).where(
            ChangeLog.entity == "risk_methodology",
            ChangeLog.entity_key == f"dictionary:categories:{cat.id}",
        )
    )
    assert log is not None and log.field == "created" and "из файла" in (log.comment or "")


async def test_reimport_zip_bomb(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Zip-бомба (большой sharedStrings из повторяющихся символов) — 422 до разбора книги,
    в обратной загрузке, импорте книги v3 и импорте оргструктуры."""
    import zipfile

    await imported(client, db)
    data = await export(client)
    src = zipfile.ZipFile(io.BytesIO(data))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
        for item in src.infolist():
            if item.filename != "xl/sharedStrings.xml":
                out.writestr(item, src.read(item))
        with out.open("xl/sharedStrings.xml", "w") as f:
            for _ in range(300):
                f.write(b"<" * (1024 * 1024))
    bomb = buf.getvalue()
    assert len(bomb) < 10 * 1024 * 1024
    for r in (
        await reimport(client, bomb),
        await upload(client, bomb),
        await client.post(
            "/api/v1/imports/org", files={"file": ("o.xlsx", bomb, XLSX)}, headers=MC
        ),  # fmt: skip
    ):
        assert r.status_code == 422, r.text
        assert r.json()["detail"] == "Файл повреждён или слишком велик"


# ---------- ПДн и сводка ----------


async def test_exports_mask_person_names(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Синтетическое «Тестов Т.Т.» без скобок во владельце риска и в записи комитета не
    попадает в книгу «v3+», срез реестра, паспорт и baseline выгрузки."""
    await imported(client, db)
    risk = await db.scalar(select(rm.Risk).where(rm.Risk.code == "R-02"))
    rec = await db.scalar(select(rm.CommitteeRecord).order_by(rm.CommitteeRecord.id))
    assert risk is not None and rec is not None
    risk.owner_text = "Начальник участка Тестов Т.Т."
    risk.control_text = "Т.Т. Тестов"
    rec.owner_text = "Тестов Т.Т."
    rec.event = "Доложил Тестов Т.Т."
    rec.plan_text = "Проверка, отв. Т. Т. Тестов"
    rec.monthly_result = "Тестов Т.Т. — без замечаний"
    rec.escalation = "нет (Тестов Т.Т.)"
    await db.commit()

    def cells(content: bytes) -> str:
        wb = load_workbook(io.BytesIO(content))
        return "\n".join(
            str(c.value) for ws in wb.worksheets for row in ws.iter_rows() for c in row if c.value
        )

    book = await export(client)
    text = cells(book)
    assert not NAME.search(text) and "Начальник участка" in text
    exp = await db.scalar(select(rm.RiskExport).order_by(rm.RiskExport.id.desc()))
    assert exp is not None and not NAME.search(str(exp.baseline))
    flat = await client.get(f"{API}/exports/registry.xlsx", headers=MC)
    assert flat.status_code == 200 and not NAME.search(cells(flat.content))
    r = await client.get(f"{API}/risks/R-02/passport.docx", headers=MC)
    doc = Document(io.BytesIO(r.content))
    passport = "\n".join(p.text for p in doc.paragraphs) + "\n".join(
        c.text for t in doc.tables for row in t.rows for c in row.cells
    )
    assert not NAME.search(passport) and "Начальник участка" in passport
    # неизменённая выгрузка — пустой дифф (маскированное значение = baseline)
    r = await reimport(client, book)
    assert r.status_code == 201 and r.json()["items"] == []


async def test_summary_groups_follow_exported_risks(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Лист 4: группы — по значениям выгруженных рисков; без категории — «Без категории»;
    ИТОГО = числу рисков; спецсимволы критерия экранируются, длинное название — ссылкой."""
    await imported(client, db)
    r03 = await db.scalar(select(rm.Risk).where(rm.Risk.code == "R-03"))
    assert r03 is not None
    r03.category_id = None
    cats = {c.name: c for c in (await db.execute(select(rm.Category))).scalars()}
    cats["Финансовые"].name = "Финансовые * ?~"
    long_name = "Д" * 290
    cats["Безопасность"].name = long_name
    await db.commit()
    ws = load_workbook(io.BytesIO(await export(client))).worksheets[4]
    rows = {r[0].value: r for r in ws.iter_rows() if r[0].value}
    total = rows["ИТОГО"][1].value
    groups = [r for r in ws.iter_rows(min_row=4) if r[0].value and r[0].row < rows["ИТОГО"][0].row]
    assert total == f"=SUM(B4:B{3 + len(groups)})"
    assert groups[-1][0].value == "Без категории"
    assert groups[-1][1].value == "=SUMPRODUCT(--('3. Реестр рисков'!C3:C14=\"\"))"
    assert rows["Финансовые * ?~"][1].value.endswith(',"Финансовые ~* ~?~~")')
    row = rows[long_name]
    assert row[1].value == f"=SUMPRODUCT(--('3. Реестр рисков'!C3:C14=$A{row[0].row}))"
    assert long_name not in "".join(str(c.value) for c in row[1:])


async def test_new_export_has_only_hc_props(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Новая выгрузка несёт только свойства hc_risk_* — других префиксов нет."""
    await imported(client, db)
    wb = load_workbook(io.BytesIO(await export(client)))
    names = {p.name for p in wb.custom_doc_props.props}
    assert names == {
        "hc_risk_export_id",
        "hc_risk_contour",
        "hc_risk_exported_at",
        "hc_risk_signature",
    }


async def test_legacy_prefix_import_accepted(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Файл выгрузки с прежним префиксом свойств (здесь вымышленный legacy_risk_*, подпись та
    же) принимается; подделка подписи отклоняется."""
    await imported(client, db)
    data = await export(client)
    wb = load_workbook(io.BytesIO(data))
    for p in wb.custom_doc_props.props:
        assert p.name.startswith("hc_risk_")
        p.name = "legacy_risk_" + p.name.removeprefix("hc_risk_")
    buf = io.BytesIO()
    wb.save(buf)
    r = await reimport(client, buf.getvalue())
    assert r.status_code == 201, r.text
    # отклоняется поддельная подпись
    wb = load_workbook(io.BytesIO(buf.getvalue()))
    for p in wb.custom_doc_props.props:
        if p.name.endswith("signature"):
            p.value = "0" * 64
    buf2 = io.BytesIO()
    wb.save(buf2)
    assert (await reimport(client, buf2.getvalue())).status_code == 422


async def test_export_names_include_contour(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Имена выгрузок содержат код контура (реестр, мероприятия) — в обоих контурах."""
    await login(client, "both_admin")
    for contour in ("developer", "mc"):
        for path, title in (
            (f"{API}/exports/registry.xlsx", "Реестр рисков"),
            (f"{API}/exports/actions.xlsx", "Мероприятия по рискам"),
        ):
            r = await client.get(path, headers={"X-Contour": contour})
            assert r.status_code == 200, (path, r.text)
            disposition = unquote(r.headers["content-disposition"].split("filename*=UTF-8''")[1])
            assert disposition.startswith(f"{title} {contour} "), disposition
