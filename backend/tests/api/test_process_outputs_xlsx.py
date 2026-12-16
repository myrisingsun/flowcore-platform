"""Выходы процесса на листе Excel «Входы и выходы» (спринт 43, ADR-33): строка «процесс +
название, без получателя» — выход без передач; выгрузка пишет такие строки после передач;
загрузка заменяет выходы контура (id сохраняется по процессу и названию, выходы вне листа
удаляются с подтверждением), передачи получают output_id своего выхода и его название; ошибки
no_recipient и pair_mixed; отчёт, журнал и логи — без названий. Названия — только «Синт-…»."""

import logging
from typing import Any

import httpx
import pytest
from openpyxl import Workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, ProcessFlow
from app.services import process_flows
from app.services.process_import import fingerprint, removal_fingerprint
from tests.api.test_process_edit import DEV, MC
from tests.api.test_process_editor import server_dump, wb_bytes
from tests.api.test_process_flows import (
    COL,
    REMOVED_409,
    SHEET,
    add_ok,
    book,
    empty_report,
    export,
    flows,
    flows_report,
    frow,
    send,
    setup,
)
from tests.api.test_process_outputs import link_ok, model, output_ok
from tests.fixtures.process_forms import ROWS, make_process_xlsx

O1, O2, O3 = "Синт-выход 1", "Синт-выход 2", "Синт-выход 3"
PARTY = "Синт-подрядчик"


async def outputs(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> list[dict[str, Any]]:
    return list((await model(client, headers))["outputs"])


def sheet_rows(wb: Workbook) -> list[list[Any]]:
    return [list(r) for r in wb[SHEET].iter_rows(min_row=2, values_only=True) if any(r)]


def output_line(number: str, process: str | None, name: str) -> list[Any]:
    """Строка выхода без передач в выгрузке: код пуст, получателя нет."""
    return [None, number, process, None, name, None, None, None, None, None, None]


async def test_output_row_creates_unused_output(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    data = book(
        [
            frow("2.1", O1, "3.1"),
            frow("2.1", f"  {O2} ", None),  # выход без передач
            frow("3.1", O1, None),  # то же название у другого процесса — свой выход
        ]
    )
    expected = empty_report(added=1, outputs_added=3, outputs_unused=2, artifacts_added=2)
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    assert r.json()["removed_fingerprint"] is None
    assert await outputs(client) == []  # предпросмотр ничего не пишет
    r = await send(client, data)
    assert flows_report(r) == expected
    got = await model(client)
    assert [(o["process_number"], o["name"], o["sort"]) for o in got["outputs"]] == [
        ("2.1", O1, 1),
        ("2.1", O2, 2),
        ("3.1", O1, 1),
    ]
    [flow] = got["flows"]
    assert (flow["output_id"], flow["name"]) == (got["outputs"][0]["id"], O1)
    assert await db.scalar(select(func.count()).select_from(ProcessFlow)) == 1


async def test_round_trip_keeps_outputs(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Выгрузка и загрузка без изменений: те же передачи и выходы с теми же id и порядком."""
    await setup(client)
    unused_31 = await output_ok(client, "3.1", O1)
    used = await output_ok(client, "2.1", O1, targets=["3.1"], external=[PARTY])
    unused_21 = await output_ok(client, "2.1", O2)
    unused_11 = await output_ok(client, "1.1", O3)
    await output_ok(client, "1.1.1", O2, targets=["2.1.2"])
    await link_ok(client, "1.1", "2.1.2", [])  # связь без выходов — безымянная передача
    await add_ok(client, source_number="2.1", target_text=f"{PARTY} 2")  # вовне без названия
    await add_ok(client, source_text=PARTY, target_number="2.1", name=O3)  # вход извне
    before = await model(client)
    assert len(before["flows"]) == 6 and len(before["outputs"]) == 5

    wb = await export(client)
    lines = sheet_rows(wb)
    assert [line[COL["id"]] for line in lines[:6]] == [f["id"] for f in before["flows"]]
    # после передач — выходы без передач: по номеру процесса, затем порядку у процесса
    assert lines[6:] == [
        output_line("1.1", "Стратегическое управление", O3),
        output_line("2.1", "Девелопмент", O2),
        output_line("3.1", "Персонал", O1),
    ]
    assert {unused_11["id"], unused_21["id"], unused_31["id"]}.isdisjoint(
        {f["output_id"] for f in before["flows"]}
    )
    cell = wb[SHEET].cell(row=8, column=COL["source_number"] + 1)
    assert (cell.value, cell.number_format) == ("1.1", "@")

    data = wb_bytes(wb)
    expected = empty_report(unchanged=6, outputs_unused=3)
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    assert r.json()["removed_fingerprint"] is None
    r = await send(client, data)
    assert flows_report(r) == expected
    after = await model(client)
    assert after["outputs"] == before["outputs"]
    assert after["flows"] == before["flows"]
    assert {f["output_id"] for f in after["flows"]} - {None} == {
        used["id"],
        *(o["id"] for o in after["outputs"] if o["process_number"] == "1.1.1"),
    }


async def test_spelling_variants_make_one_output(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Варианты написания — один выход. Есть запись справочника — её написание (ADR-35), новая
    запись — написание первой строки листа с ним."""
    await setup(client)
    made = await output_ok(client, "2.1", O1, targets=["3.1"])
    variant = f"  {O1.upper()}   "
    data = book(
        [
            frow("2.1", variant, "1.1"),  # запись O1 уже есть — её написание
            frow("2.1", O1, "3.1"),
            frow("2.1", O1.lower(), None),  # выход уже есть в передаче — ничего не добавляет
            frow("2.1", f"{O2}", None),  # новая запись — написание первой строки
            frow("2.1", O2.upper(), "1.1"),
        ]
    )
    r = await send(client, data)
    assert flows_report(r) == empty_report(added=2, unchanged=1, outputs_added=1, artifacts_added=1)
    got = await model(client)
    assert [(o["id"] == made["id"], o["name"]) for o in got["outputs"]] == [
        (True, O1),
        (False, O2),
    ]
    by_output = {o["id"]: o["name"] for o in got["outputs"]}
    assert [(f["target_number"], f["name"]) for f in got["flows"]] == [
        ("1.1", O1),
        ("3.1", O1),
        ("1.1", O2),
    ]
    assert all(f["name"] == by_output[f["output_id"]] for f in got["flows"])


async def test_output_outside_sheet_is_removed_with_confirmation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Выход, все передачи которого убраны с листа, удаляется вместе с ними — с подтверждением.
    Смена источника по «Коду связи» переносит передачу на выход нового источника."""
    await setup(client)
    assert (await send(client, make_process_xlsx(), headers=MC)).status_code == 201
    foreign = await output_ok(client, "2.1", O1, MC)
    gone = await output_ok(client, "2.1", O1, targets=["3.1"])
    kept = await output_ok(client, "2.1", O2, targets=["3.1", "1.1"])
    moved = await output_ok(client, "2.1.2", O3, targets=["3.1"])
    flows_before = {(f["source_number"], f["output_id"], f["target_number"]): f["id"]
                    for f in await flows(client)}  # fmt: skip
    gone_flow = flows_before[("2.1", gone["id"], "3.1")]
    moved_flow = flows_before[("2.1.2", moved["id"], "3.1")]
    data = book(
        [
            frow("2.1", O2, "3.1", code=flows_before[("2.1", kept["id"], "3.1")]),
            frow("2.1", O2, "1.1", code=flows_before[("2.1", kept["id"], "1.1")]),
            frow("1.1", O3, "3.1", code=moved_flow),  # источник сменился: выход 1.1 «O3»
        ]
    )
    expected = empty_report(
        unchanged=2,
        updated=1,
        removed=1,
        removed_items=[{"id": gone_flow, "source_number": "2.1", "target_number": "3.1"}],
        outputs_added=1,
        outputs_removed=2,
        removed_outputs=[
            {"id": gone["id"], "process_number": "2.1"},
            {"id": moved["id"], "process_number": "2.1.2"},
        ],
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    fp = r.json()["removed_fingerprint"]
    assert fp == removal_fingerprint([], [gone_flow], [], [gone["id"], moved["id"]])
    for confirm in (None, removal_fingerprint([], [gone_flow])):
        r = await send(client, data, confirm=confirm)
        assert (r.status_code, r.json()["detail"]) == (409, REMOVED_409)
    assert len(await outputs(client)) == 3
    r = await send(client, data, confirm=fp)
    assert flows_report(r) == expected
    got = await model(client)
    assert [(o["process_number"], o["name"]) for o in got["outputs"]] == [
        ("1.1", O3),
        ("2.1", O2),
    ]
    assert got["outputs"][1]["id"] == kept["id"]
    [move] = [f for f in got["flows"] if f["id"] == moved_flow]
    assert (move["source_number"], move["output_id"]) == ("1.1", got["outputs"][0]["id"])
    assert await outputs(client, MC) == [foreign]  # другой контур не тронут


async def test_sheet_without_output_rows_removes_unused_outputs(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Лист без строк выходов (например, выгрузка до спринта 43): выходы без передач
    удаляются — загрузка, удаляющая только выходы, требует подтверждения."""
    await setup(client)
    used = await output_ok(client, "2.1", O1, targets=["3.1"])
    spare = [await output_ok(client, "2.1", O2), await output_ok(client, "3.1", O3)]
    wb = await export(client)
    wb[SHEET].delete_rows(3, 2)  # строки выходов без передач
    data = wb_bytes(wb)
    expected = empty_report(
        unchanged=1,
        outputs_removed=2,
        removed_outputs=[{"id": o["id"], "process_number": o["process_number"]} for o in spare],
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    fp = r.json()["removed_fingerprint"]
    assert fp == removal_fingerprint([], [], [], [o["id"] for o in spare])
    assert (await send(client, data)).status_code == 409
    assert len(await outputs(client)) == 3
    r = await send(client, data, confirm=fp)
    assert flows_report(r) == expected
    assert await outputs(client) == [used]


async def test_without_sheet_outputs_are_kept(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    await output_ok(client, "2.1", O1, targets=["3.1"])
    await output_ok(client, "2.1", O2)
    before = await model(client)
    r = await send(client, book(None))
    assert flows_report(r) == empty_report(sheet=False, applied=False)
    assert r.json()["removed_fingerprint"] is None
    assert await model(client) == before


async def test_row_errors_keep_outputs(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """no_recipient — строка без получателя и без названия; pair_mixed — безымянная строка
    «процесс → процесс» в паре со строками с названием. Ошибка — ничего не меняется."""
    await setup(client)
    await output_ok(client, "2.1", O1, targets=["3.1"])
    await output_ok(client, "1.1", O2)
    before = await model(client)
    data = book(
        [
            frow("2.1", O1, "3.1"),
            frow("2.1", None, None, note="Синт"),  # 3
            frow("2.1", None, "3.1", trigger="да"),  # 4 — пара 2.1 → 3.1 уже с выходом
            frow("1.1", "   ", None),  # 5
        ]
    )
    expected = empty_report(
        applied=False,
        errors=[
            {"row": 3, "code": "no_recipient"},
            {"row": 4, "code": "pair_mixed"},
            {"row": 5, "code": "no_recipient"},
        ],
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    assert r.json()["removed_fingerprint"] is None  # выход 1.1 не удаляется: план пуст
    r = await send(client, data)
    assert flows_report(r) == expected
    assert await model(client) == before


async def test_contour_output_limit(
    client: httpx.AsyncClient, users: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Выходов в листе больше предела контура — ошибка строки too_many_outputs_total: лист
    не применяется, выходы и связи контура не меняются."""
    await setup(client)
    await output_ok(client, "2.1", O1, targets=["3.1"])
    before = await model(client)
    monkeypatch.setattr(process_flows, "MAX_CONTOUR_OUTPUTS", 2)
    data = book([frow("2.1", O1, "3.1"), frow("3.1", O2, None), frow("1.1", O3, None)])
    expected = empty_report(applied=False, errors=[{"row": 4, "code": "too_many_outputs_total"}])
    for dry_run in (True, False):
        assert flows_report(await send(client, data, dry_run=dry_run)) == expected
    assert await model(client) == before


async def test_external_recipient_without_name(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """«Процесс → внешняя сторона» без названия — передача без выхода, как в API."""
    await setup(client)
    r = await send(client, book([frow("2.1", None, None, target_text=PARTY)]))
    assert flows_report(r) == empty_report(added=1, parties_added=1)
    got = await model(client)
    assert got["outputs"] == []
    [flow] = got["flows"]
    assert (flow["source_number"], flow["name"], flow["output_id"]) == ("2.1", "", None)
    r = await send(client, wb_bytes(await export(client)))
    assert flows_report(r) == empty_report(unchanged=1)


async def test_report_journal_and_logs_without_names(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await setup(client)
    gone = await output_ok(client, "3.1", O3)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    data = book([frow("2.1", O1, "3.1"), frow("2.1", O2, None), frow("1.1", O1, None)])
    r = await send(client, data, dry_run=True)
    fp = r.json()["removed_fingerprint"]
    r = await send(client, data, confirm=fp)
    report = flows_report(r)
    assert (report["outputs_added"], report["outputs_removed"], report["outputs_unused"]) == (
        3,
        1,
        2,
    )
    assert report["removed_outputs"] == [{"id": gone["id"], "process_number": "3.1"}]
    assert "Синт" not in r.text
    record = next(x for x in caplog.records if x.getMessage() == "process_import")
    assert (
        record.__dict__["flows_outputs_added"],
        record.__dict__["flows_outputs_removed"],
        record.__dict__["flows_outputs_unused"],
    ) == (3, 1, 2)
    assert "Синт" not in server_dump(caplog)
    journal = await db.execute(select(ChangeLog.comment, ChangeLog.old_value, ChangeLog.new_value))
    assert all("Синт" not in str(row) for row in journal.all())
    history = (await client.get("/api/v1/imports/processes", headers=DEV)).json()
    assert history[0]["report"]["flows"]["outputs_added"] == 3
    assert "Синт-выход" not in str(history[0]["report"])


# --- правки после ревью --------------------------------------------------------------------


async def test_sheet_spelling_keeps_entry_spelling(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Другое написание названия на листе (регистр, пробелы) — написание записи справочника
    (ADR-35): выходы и связи не меняются, outputs_renamed = 0; переименовать запись можно только
    на странице справочников."""
    await setup(client)
    unused = await output_ok(client, "2.1", O1)
    used = await output_ok(client, "2.1", O2, targets=["3.1"])
    before = await model(client)
    wb = await export(client)
    r = await send(client, wb_bytes(wb), dry_run=True)
    assert flows_report(r) == empty_report(unchanged=1, outputs_unused=1)
    ws = wb[SHEET]
    ws.cell(row=2, column=COL["name"] + 1).value = O2.upper()  # передача выхода used
    ws.cell(row=3, column=COL["name"] + 1).value = f"  {O1.upper()} "  # выход без передач
    data = wb_bytes(wb)
    expected = empty_report(unchanged=1, outputs_unused=1)
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    assert r.json()["removed_fingerprint"] is None
    r = await send(client, data)
    assert flows_report(r) == expected
    assert await model(client) == before
    assert [(o["id"], o["name"]) for o in await outputs(client)] == [
        (unused["id"], O1),
        (used["id"], O2),
    ]


async def test_output_row_with_number_outside_list(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Строка выхода с процессом вне перечня (опечатка или процесс, удалённый той же
    загрузкой) — предупреждение flow_break, как у передачи; выход сохраняется у номера."""
    await setup(client)
    data = book(
        [
            frow("2.9", O1, None),  # опечатка: такого процесса нет
            frow("3.1", O2, None),  # 3.1 удаляется этой же загрузкой
            frow("2.1", O3, None),
            frow("2.1", O1, "2.9"),  # передача с тем же разрывом — для сравнения
        ],
        ROWS[:9],
    )
    expected = empty_report(
        added=1,
        breaks=1,  # только передачи
        outputs_added=4,
        outputs_unused=3,
        artifacts_added=3,
        warnings=[
            {"row": 2, "code": "flow_break", "number": "2.9"},
            {"row": 3, "code": "flow_break", "number": "3.1"},
            {"row": 5, "code": "flow_break", "number": "2.9"},
        ],
    )
    r = await send(client, data, dry_run=True)
    assert flows_report(r) == expected
    fp = r.json()["removed_fingerprint"]
    assert fp == fingerprint(["3.1"])  # удаляется только процесс
    r = await send(client, data, confirm=fp)
    assert flows_report(r) == expected
    assert [(o["process_number"], o["name"]) for o in await outputs(client)] == [
        ("2.1", O3),
        ("2.1", O1),
        ("2.9", O1),
        ("3.1", O2),
    ]


async def test_pair_mixed_wins_over_other_row_errors(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Безымянная строка пары со строкой с названием — pair_mixed даже при втором триггере:
    после удаления безымянных строк лист применяется с первого раза."""
    await setup(client)
    rows = [
        frow("2.1", None, "3.1", trigger="да"),  # 2
        frow("2.1", O1, "3.1", trigger="да"),  # 3 — без строки 2 корректна
        frow("2.1", None, "3.1"),  # 4 — повтор безымянной строки
    ]
    r = await send(client, book(rows))
    assert flows_report(r) == empty_report(
        applied=False,
        errors=[{"row": 2, "code": "pair_mixed"}, {"row": 4, "code": "pair_mixed"}],
    )
    assert (await model(client))["flows"] == []
    r = await send(client, book([rows[1]]))
    assert flows_report(r) == empty_report(added=1, outputs_added=1, artifacts_added=1)
    [flow] = (await model(client))["flows"]
    assert (flow["name"], flow["is_trigger"]) == (O1, True)
