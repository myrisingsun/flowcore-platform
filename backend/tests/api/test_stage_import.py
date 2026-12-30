"""Загрузка этапов и гейтов из Excel (спринт 56, ADR-45): предпросмотр и применение трёх листов,
шаблон без изменений, порядок этапов, коды ошибок с листом и строкой без значений ячеек, роли,
контуры и журнал. Названия — только синтетика «Синт-…»."""

import io
import json
import logging
from datetime import datetime
from typing import Any

import httpx
import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import DictionaryImportOut
from app.db.models import ChangeLog
from app.services import process_stages
from app.services.dictionary_import import HAS_ERRORS, SPECS
from tests.api.test_dictionary_import import send as send_kind
from tests.api.test_process_edit import DEV, MC, relogin
from tests.api.test_process_editor import delete, impact, server_dump, wb_bytes
from tests.api.test_process_flows import setup
from tests.api.test_process_stages import (
    ACT,
    GATES,
    NAMES,
    REF,
    STAGES,
    add_gate,
    artifacts,
    condition,
    five,
    model,
    ok,
    set_stages,
)
from tests.api.test_processes import login

SPEC = SPECS["stages"]
STAGE_SHEET, GATE_SHEET, ARTIFACT_SHEET = (s.sheet for s in (SPEC, *SPEC.more))

Rows = list[list[Any]]


def book(stages: Rows, gates: Rows | None = None, items: Rows | None = None) -> bytes:
    """Книга загрузки; None — листа нет."""
    wb = Workbook()
    wb.remove(wb.worksheets[0])
    for spec, rows in zip((SPEC, *SPEC.more), (stages, gates, items), strict=True):
        if rows is None:
            continue
        ws = wb.create_sheet(spec.sheet)
        for row in (list(spec.titles.values()), *rows):
            ws.append(row)
    return wb_bytes(wb)


async def load(
    client: httpx.AsyncClient, data: bytes, dry_run: bool = False, headers: dict[str, str] = DEV
) -> httpx.Response:
    return await send_kind(client, "stages", data, dry_run=dry_run, headers=headers)


def report(r: httpx.Response, status: int) -> dict[str, Any]:
    return DictionaryImportOut.model_validate(ok(r, status)).model_dump(exclude_unset=True)


def errors(body: dict[str, Any]) -> list[tuple[str, int, str]]:
    return [(e["sheet"], e["row"], e["code"]) for e in body["errors"]]


async def test_preview_apply_and_template_round_trip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Предпросмотр ничего не пишет, применение создаёт этапы, гейты и артефакты; шаблон
    заполненного контура (и с «разрывом» источника) загружается обратно без изменений."""
    await setup(client)
    await condition(client)
    data = book(
        [[2, NAMES[1], None], [1, NAMES[0], "Синт-о"], [None, NAMES[2], None]],
        [["Синт-G1", "Синт-Гейт", "Синт-Комитет", NAMES[0].upper()]],
        [["синт-g1", ACT, "2.1.2", "Синт-Класс: Синт-премиум"], ["Синт-G1", REF, None, None]],
    )
    preview = report(await load(client, data, dry_run=True), 200)
    assert preview["sheets"] == [
        {"sheet": STAGE_SHEET, "created": 3, "updated": 0, "unchanged": 0},
        {"sheet": GATE_SHEET, "created": 1, "updated": 0, "unchanged": 0},
        {"sheet": ARTIFACT_SHEET, "created": 2, "updated": 0, "unchanged": 0},
    ]
    assert (preview["created"], preview["errors"]) == (6, [])
    assert (await model(client))["stages"] == []
    assert report(await load(client, data), 201) == preview
    out = await model(client)
    assert [(s["number"], s["name"], s["description"]) for s in out["stages"]] == [
        (1, NAMES[0], "Синт-о"),
        (2, NAMES[1], None),
        (3, NAMES[2], None),
    ]
    [gate] = out["gates"]
    assert (gate["code"], gate["decided_by"]) == ("Синт-G1", "Синт-Комитет")
    assert gate["stage_id"] == out["stages"][0]["id"]
    assert [(a["name"], a["source_number"]) for a in gate["artifacts"]] == [
        (ACT, "2.1.2"),
        (REF, None),
    ]
    assert [len(a["condition_value_ids"]) for a in gate["artifacts"]] == [1, 0]

    state = await impact(client, "2.1.2")  # источник удалён: «разрыв» выгружается и принимается
    assert (await delete(client, "2.1.2", state["fingerprint"])).status_code == 204
    before = await model(client)
    r = await client.get(f"{STAGES}/template.xlsx", headers=DEV)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    again = report(await load(client, r.content), 201)
    assert (again["created"], again["updated"], again["unchanged"]) == (0, 0, 6)
    assert await model(client) == before


async def test_update_by_file(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Пустая ячейка не меняет поле, записей файла не хватает — ничего не удаляется; «№»
    переставляет этапы; гейты меняются этапами одной загрузкой."""
    await login(client, "admin")
    s = await five(client)
    await client.patch(f"{STAGES}/{s[0]}", json={"description": "Синт-о"}, headers=DEV)
    one = await add_gate(client, s[0], "Синт-G1", decided_by="Синт-Комитет")
    two = await add_gate(client, s[1], "Синт-G2")
    ok(await artifacts(client, one, ACT))
    data = book(
        [[2, NAMES[0], None], [1, NAMES[1], None]],
        [["Синт-G1", None, None, NAMES[1]], ["Синт-G2", "Синт-Новый", None, NAMES[0]]],
    )
    body = report(await load(client, data), 201)
    assert (body["created"], body["updated"], body["unchanged"]) == (0, 4, 0)
    out = await model(client)
    assert [x["id"] for x in out["stages"]] == [s[1], s[0], *s[2:]]
    assert out["stages"][1]["description"] == "Синт-о"
    gates = {g["id"]: g for g in out["gates"]}
    assert (gates[one]["stage_id"], gates[two]["stage_id"]) == (s[1], s[0])
    assert (gates[one]["decided_by"], gates[two]["name"]) == ("Синт-Комитет", "Синт-Новый")
    assert [a["name"] for a in gates[one]["artifacts"]] == [ACT]


async def test_error_codes(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Ошибки — лист, строка и код без значений; при любой ошибке ничего не записано."""
    await setup(client)
    s = await five(client)
    await add_gate(client, s[0], "Синт-G1")
    before = await model(client)
    data = book(
        [
            [None, None, "Синт-без названия"],
            ["Синт", "Синт-А", None],
            [1, "Синт-Б", None],
            [None, "С" * 201, None],
            [None, "Синт-В", "С" * 2001],
        ],
        [
            [None, "Синт", None, NAMES[1]],
            ["С" * 21, "Синт", None, NAMES[1]],
            ["Синт-G2", None, None, NAMES[1]],
            ["Синт-G3", "Синт", None, None],
            ["Синт-G4", "Синт", None, "Синт-нет такого"],
            ["Синт-G5", "Синт", None, NAMES[0]],
            ["Синт-G6", "Синт", "С" * 301, NAMES[2]],
        ],
        [
            ["Синт-нет", ACT, None, None],
            ["Синт-G1", None, None, None],
            ["Синт-G1", ACT, "9.9", None],
            ["Синт-G1", REF, "2", None],
            ["Синт-G1", "Синт-3", 2.1, None],
            ["Синт-G1", "Синт-4", None, "Синт-Класс: Синт-нет"],
        ],
    )
    expected = [
        (STAGE_SHEET, 2, "empty_name"),
        (STAGE_SHEET, 3, "bad_stage_number"),
        (STAGE_SHEET, 4, "number_taken"),
        (STAGE_SHEET, 5, "name_too_long"),
        (STAGE_SHEET, 6, "description_too_long"),
        (GATE_SHEET, 2, "empty_code"),
        (GATE_SHEET, 3, "code_too_long"),
        (GATE_SHEET, 4, "empty_name"),
        (GATE_SHEET, 5, "no_stage"),
        (GATE_SHEET, 6, "unknown_stage"),
        (GATE_SHEET, 7, "stage_taken"),
        (GATE_SHEET, 8, "decided_by_too_long"),
        (ARTIFACT_SHEET, 2, "unknown_gate"),
        (ARTIFACT_SHEET, 3, "empty_name"),
        (ARTIFACT_SHEET, 4, "no_process"),
        (ARTIFACT_SHEET, 5, "bad_process"),
        (ARTIFACT_SHEET, 6, "number_not_text"),
        (ARTIFACT_SHEET, 7, "bad_conditions"),
    ]
    r = await load(client, data, dry_run=True)
    assert errors(report(r, 200)) == expected and "Синт-" not in r.text
    r = await load(client, data)
    assert (r.status_code, r.json()["detail"]) == (422, HAS_ERRORS) and "Синт-" not in r.text
    assert errors(r.json()) == expected
    assert await model(client) == before


async def test_code_as_date_is_refused(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Код гейта, который Excel превратил в дату или дробь, — code_not_text; в шаблоне оба
    столбца «Код гейта» текстовые, в том числе для новых строк."""
    await setup(client)
    s = await five(client)
    ok(await artifacts(client, await add_gate(client, s[0], "1-2"), ACT))
    date = datetime(2026, 2, 1)
    data = book(
        [[None, NAMES[0], None]],
        [[date, "Синт", None, NAMES[1]], [2.1, "Синт", None, NAMES[1]]],
        [[date, REF, None, None]],
    )
    for dry_run, status in ((True, 200), (False, 422)):
        r = await load(client, data, dry_run)
        assert r.status_code == status and "2026" not in r.text
        assert errors(r.json()) == [
            (GATE_SHEET, 2, "code_not_text"),
            (GATE_SHEET, 3, "code_not_text"),
            (ARTIFACT_SHEET, 2, "code_not_text"),
        ]
    r = await client.get(f"{STAGES}/template.xlsx", headers=DEV)
    wb = load_workbook(io.BytesIO(r.content))
    for sheet in (GATE_SHEET, ARTIFACT_SHEET):
        ws = wb[sheet]
        assert (ws["A2"].value, ws["A2"].number_format) == ("1-2", "@")
        assert ws.column_dimensions["A"].number_format == "@"


async def test_template_with_formula_like_texts(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Тексты с «=» в начале: в шаблоне — текст, обратная загрузка ничего не меняет."""
    await setup(client)
    stage = await client.post(
        STAGES, json={"name": "=Синт(1)", "description": "=Синт(2)"}, headers=DEV
    )
    gate = await add_gate(client, ok(stage, 201)["id"], "=G1", decided_by="=Синт(3)")
    ok(await artifacts(client, gate, "=Синт(4)"))
    before = await model(client)
    r = await client.get(f"{STAGES}/template.xlsx", headers=DEV)
    wb = load_workbook(io.BytesIO(r.content))
    for cell in (wb[STAGE_SHEET]["B2"], wb[GATE_SHEET]["A2"], wb[ARTIFACT_SHEET]["B2"]):
        assert cell.data_type == "s" and cell.quotePrefix
    body = report(await load(client, r.content), 201)
    assert (body["created"], body["updated"], body["unchanged"]) == (0, 0, 3)
    assert await model(client) == before


async def test_conflict_limit_and_order(
    client: httpx.AsyncClient, users: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    await setup(client)
    s = await five(client)
    await set_stages(client, "2.1", (s[0], s[1]))
    swap = book([[2, NAMES[0], None], [1, NAMES[1], None]])
    assert errors(report(await load(client, swap, dry_run=True), 200)) == [
        (STAGE_SHEET, 2, "order_conflict"),
        (STAGE_SHEET, 3, "order_conflict"),
    ]
    twice = book([[None, "Синт-А", "Синт-1"], [None, "синт-а", "Синт-2"]])
    assert {e[2] for e in errors(report(await load(client, twice, dry_run=True), 200))} == {
        "conflict"
    }
    same = book([[None, "Синт-А", "Синт-1"], [None, "синт-а", None]])
    assert report(await load(client, same, dry_run=True), 200)["created"] == 1
    monkeypatch.setattr(process_stages, "MAX_STAGES", 6)
    many = book([[None, "Синт-А", None], [None, "Синт-Б", None]])
    assert errors(report(await load(client, many, dry_run=True), 200)) == [
        (STAGE_SHEET, 3, "limit")
    ]


async def test_roles_contours_and_logs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Гость скачивает шаблон, но не загружает; загрузка в УК не трогает Застройщика; в логах
    и журнале — только id, коды и счётчики."""
    await login(client, "admin")
    caplog.set_level(logging.DEBUG)
    data = book([[1, NAMES[0], None]], [["Синт-G1", "Синт", "Синт-Комитет", NAMES[0]]])
    assert report(await load(client, data, headers=MC), 201)["created"] == 2
    assert (await model(client))["stages"] == []
    assert len((await model(client, MC))["gates"]) == 1
    await relogin(client, "viewer")
    assert (await client.get(f"{STAGES}/template.xlsx", headers=DEV)).status_code == 200
    for dry_run in (True, False):
        assert (await load(client, data, dry_run)).status_code == 403
    await relogin(client, "calc_user")
    assert report(await load(client, data), 201)["created"] == 2
    r = await client.get(f"{GATES}/template.xlsx", headers=DEV)
    assert r.status_code == 422  # вид справочника один — stages
    dump = server_dump(caplog)
    assert "Синт-" not in dump
    rows = (await db.execute(select(ChangeLog))).scalars().all()
    texts = [[r.entity_key, r.old_value, r.new_value, r.comment] for r in rows]
    assert "Синт-" not in json.dumps(texts, ensure_ascii=False, default=str)
    assert {(x.contour, x.entity) for x in rows} >= {
        (c, e) for c in ("developer", "mc") for e in ("project_stage", "project_gate")
    }
