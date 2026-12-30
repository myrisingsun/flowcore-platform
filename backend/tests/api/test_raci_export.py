"""Выгрузка матрицы RACI (спринты 61, 64 и 65, ADR-48, ADR-49): GET
/process-model/raci.xlsx. Данные — общий с vitest набор docs/tests/raci/cases.json,
записанный в БД."""

import asyncio
import io
import json
import logging
import re
from collections.abc import Iterator
from typing import Any
from urllib.parse import quote, unquote

import httpx
import pytest
import uvicorn
from openpyxl import load_workbook
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import configure_logging
from app.db.models import (
    ChangeLog,
    Contour,
    GateArtifact,
    GateArtifactCondition,
    OrgImport,
    OrgRow,
    Process,
    ProcessApplicability,
    ProcessArtifact,
    ProcessCondition,
    ProcessConditionValue,
    ProcessRole,
    ProcessScenario,
    ProcessScenarioValue,
    ProcessStage,
    ProjectGate,
    ProjectStage,
)
from tests.api.test_demo_stages import filled, read
from tests.api.test_processes import API, login
from tests.unit.test_raci import CASES, INPUT, PARTICIPANT_CASES, STAGE_CASES, case_id

__all__ = ["filled"]

URL = f"{API}/process-model/raci.xlsx"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}
LEVELS = ["block", "direction", "position"]
SCENARIO = 1
FIOS = {
    e["fio"]
    for b in INPUT["structure"]["blocks"]
    for d in b["directions"]
    for p in d["positions"]
    for e in p["employees"]
}


async def fill(db: AsyncSession, contour: str = "developer", **changed: Any) -> None:
    """Общий набор — в БД; интервал с неизвестным этапом внешний ключ не пропустит."""
    data = {**INPUT, **changed}
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=0)
    db.add(imp)
    await db.flush()
    row_no = 0
    for block in INPUT["structure"]["blocks"]:
        for direction in block["directions"]:
            for p in direction["positions"]:
                fios = [e["fio"] for e in p["employees"]] or [None]
                for i, fio in enumerate(fios):
                    row_no += 1
                    key = p["keys"][min(i, len(p["keys"]) - 1)]
                    db.add(
                        OrgRow(
                            import_id=imp.id,
                            row_no=row_no,
                            department=block["name"],
                            block=key.split("|")[1] or None,
                            position_raw=p["name"],
                            position_norm=p["name"],
                            key=key,
                            fio=fio,
                        )
                    )
    for sort, p in enumerate(INPUT["processes"]):
        number = p["number"]
        db.add(
            Process(
                contour=contour,
                number=number,
                parent_number=None,
                depth=number.count(".") + 1,
                sort=sort,
                name=p["name"],
                map_code=p["map_code"],
                owner=p["owner"],
                owner_key=p["owner_key"],
            )
        )
    for s in data["stages"]:
        db.add(
            ProjectStage(
                id=s["id"],
                contour=contour,
                name=s["name"],
                name_key=s["name"].lower(),
                sort=s["number"],
            )
        )
    for c in INPUT["conditions"]:
        db.add(
            ProcessCondition(
                id=c["id"],
                contour=contour,
                name=c["name"],
                name_key=c["name"].lower(),
                sort=c["sort"],
            )
        )
    db.add(
        ProcessScenario(
            id=SCENARIO, contour=contour, name="Синт-Сценарий", name_key="синт-сценарий", sort=1
        )
    )
    await db.flush()
    for c in INPUT["conditions"]:
        for v in c["values"]:
            db.add(
                ProcessConditionValue(
                    id=v["id"],
                    contour=contour,
                    condition_id=c["id"],
                    name=v["name"],
                    name_key=v["name"],
                    sort=v["sort"],
                )
            )
    await db.flush()
    db.add(ProcessScenarioValue(contour=contour, scenario_id=SCENARIO, condition_id=1, value_id=12))
    for row in INPUT["process_conditions"]:
        for value in row["value_ids"]:
            db.add(
                ProcessApplicability(
                    contour=contour, process_number=row["process_number"], value_id=value
                )
            )
    for g in data["gates"]:
        db.add(
            ProjectGate(
                contour=contour,
                code_key=g["code"].lower(),
                **{k: g[k] for k in ("id", "stage_id", "code", "name", "decided_by")},
            )
        )
        for a in g["artifacts"]:
            db.add(
                ProcessArtifact(
                    id=a["artifact_id"], contour=contour, name=a["name"], name_key=a["name"].lower()
                )
            )
    await db.flush()
    for g in data["gates"]:
        for sort, a in enumerate(g["artifacts"]):
            db.add(
                GateArtifact(
                    id=a["id"],
                    contour=contour,
                    gate_id=g["id"],
                    artifact_id=a["artifact_id"],
                    source_number=a["source_number"],
                    sort=sort,
                )
            )
    await db.flush()
    for g in data["gates"]:
        for a in g["artifacts"]:
            for value in a["condition_value_ids"]:
                db.add(
                    GateArtifactCondition(contour=contour, gate_artifact_id=a["id"], value_id=value)
                )
    known = {s["id"] for s in data["stages"]}
    for row in data["process_stages"]:
        for i in row["intervals"]:
            if i["from_stage_id"] in known:
                db.add(
                    ProcessStage(
                        contour=contour,
                        process_number=row["process_number"],
                        from_stage_id=i["from_stage_id"],
                        to_stage_id=i["to_stage_id"],
                    )
                )
    for row in INPUT["process_roles"]:
        for r in row["roles"]:
            db.add(
                ProcessRole(
                    contour=contour,
                    process_number=row["process_number"],
                    role=r["role"],
                    position_key=r["position_key"],
                )
            )
    await db.commit()


async def get(client: httpx.AsyncClient, headers: dict[str, str] = DEV, **params: Any) -> Any:
    return await client.get(URL, params=params, headers=headers)


def sheet(r: httpx.Response) -> Worksheet:
    assert r.status_code == 200, r.text
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Матрица RACI"]
    return wb["Матрица RACI"]


def values(ws: Worksheet, row: int, first: int = 1, last: int | None = None) -> list[Any]:
    return [ws.cell(row=row, column=c).value for c in range(first, (last or ws.max_column) + 1)]


def texts(ws: Worksheet) -> list[str]:
    return [str(c.value) for row in ws.iter_rows() for c in row if c.value is not None]


def stages_value(stages: list[list[int]]) -> str | int | None:
    """Один этап — число, диапазоны и повторы — текст."""
    if len(stages) == 1 and stages[0][0] == stages[0][1]:
        return stages[0][0]
    return "; ".join(str(a) if a == b else f"{a}–{b}" for a, b in stages) or None


def process_line(p: dict[str, Any]) -> list[Any]:
    name = f"{p['code']} · {p['name']}"
    return [
        f"{name}\n{p['mark']}" if p["mark"] else name,
        stages_value(p["stages"]),
        *(letter or None for letter in p["cells"]),
    ]


def body(expected: dict[str, Any]) -> list[list[Any]]:
    """Строки листа между шапкой и итогами: процессы или группы этапов с гейтами."""
    if not expected.get("groups"):
        return [process_line(p) for p in expected["rows"]]
    blank: list[Any] = [None] * (1 + len(expected["columns"]))
    by_number = {p["number"]: p for p in expected["rows"]}
    out: list[list[Any]] = []
    for g in expected["groups"]:
        title = f"Этап {g['stage']} · {g['name']}" if g["stage"] else "Без этапа"
        out.append([title, *blank])
        out += [process_line(by_number[n]) for n in g["rows"]]
        if not (gate := g["gate"]):
            continue
        who = f"решает: {gate['decided_by']}" if gate["decided_by"] else "кто решает, не указано"
        out.append([f"{gate['code']} {gate['name']} — {who}", *blank])
        for d in gate["documents"]:
            source = [x for x in (d["code"], d["process"], d["note"], d["mark"]) if x]
            cells = [x or None for x in d["cells"]]
            out.append([f"{d['name']}\n{' · '.join(source)}", None, *cells])
        if not gate["documents"]:
            out.append(["обязательных документов нет", *blank])
    return out


def check_file(ws: Worksheet, expected: dict[str, Any]) -> None:
    """Лист совпадает с таблицей: столбцы с путём, строки, пометки, буквы, итоги, закрепление.
    Столбец не самой большой глубины занимает шапку от своей строки до низа."""
    columns, rows = expected["columns"], body(expected)
    last = 2 + len(columns)
    head = 4 + max((len(c["path"]) for c in columns), default=0)
    merged = {
        cell: m for m in ws.merged_cells.ranges for row in m.cells for cell in [(row[0], row[1])]
    }
    for at, column in enumerate(columns, 3):
        top = 4 + len(column["path"])
        title = f"{column['name']}\n{column['person']}" if column["person"] else column["name"]
        assert ws.cell(row=top, column=at).value == title
        if top < head:
            assert merged[top, at].bounds == (at, top, at, head)
        for depth, name in enumerate(column["path"]):
            row = 4 + depth
            band = merged.get((row, at))
            assert band is None or band.min_row == band.max_row == row
            assert ws.cell(row=row, column=band.min_col if band else at).value == name
    assert values(ws, 4, 1, 2) == ["Процесс", "Этапы"]
    assert ws.freeze_panes == f"B{head + 1}"
    for row, line in enumerate(rows, head + 1):
        assert values(ws, row, 1, last) == line
    # объединения — только в шапке: строки этапов и гейтов не мешают закреплению и печати
    assert all(m.max_row <= head for m in ws.merged_cells.ranges)
    for row, letter in enumerate("ARCI", head + 1 + len(rows)):
        assert values(ws, row, 1, last) == [f"Итого {letter}", None, *expected["totals"][letter]]
    assert ws.max_column == last


@pytest.mark.parametrize("case", CASES, ids=case_id)
async def test_file_equals_shared_case(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, case: dict[str, Any]
) -> None:
    """Три уровня, со сценарием и без, с пустыми столбцами и без них."""
    await fill(db)
    await login(client, "viewer")
    params: dict[str, Any] = {"level": case["level"], "show_empty": case["show_empty"]}
    if case["value_ids"] == [12]:
        params["scenario_id"] = SCENARIO
    elif case["value_ids"]:
        params["value_ids"] = case["value_ids"]
    check_file(sheet(await get(client, **params)), case["expected"])


async def test_title_legend_and_name(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await fill(db)
    await db.execute(
        update(Contour).where(Contour.code == "developer").values(org_name="Синт-Организация")
    )
    await db.commit()
    await login(client, "viewer")
    r = await get(client, level="position", scenario_id=SCENARIO)
    ws = sheet(r)
    assert ws["A1"].value == "Матрица RACI"
    assert ws["A2"].value == "Синт-Организация · Застройщик"
    assert re.fullmatch(
        r"Столбцы: Должность · Сценарий: Синт-Сценарий · недействующие процессы не показаны"
        r" · Дата: \d\d\.\d\d\.\d{4}"
        r" · Скрыто пустых столбцов: 2",
        ws["A3"].value,
    )
    found = texts(ws)
    for line in ("A — владеет", "R — исполняет", "C — участвует", "I — информируется"):
        assert line in found
    disposition = r.headers["content-disposition"]
    name = unquote(disposition.split("filename*=UTF-8''")[1])
    assert re.fullmatch(r"Матрица_RACI-Застройщик-\d{8}\.xlsx", name)
    ws = sheet(await get(client, level="block", show_empty=True))
    assert re.fullmatch(r"Столбцы: Блок · Сценарий не выбран · Дата: [\d.]{10}", ws["A3"].value)
    ws = sheet(await get(client, level="direction", value_ids=[21, 12]))
    assert "Выбор условий: Синт-Генподряд: внешний; Синт-Паркинг: есть · " in ws["A3"].value
    # выбор, в котором действуют все процессы, об этом не говорит
    await db.execute(delete(ProcessApplicability))
    await db.commit()
    ws = sheet(await get(client, level="block", scenario_id=SCENARIO))
    assert "Сценарий: Синт-Сценарий · Дата: " in ws["A3"].value


async def test_values_give_the_same_rows_as_scenario(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await fill(db)
    await login(client, "viewer")
    case = next(c for c in CASES if case_id(c) == "position-12-used")
    check_file(sheet(await get(client, level="position", value_ids=[12])), case["expected"])


@pytest.mark.parametrize("case", PARTICIPANT_CASES, ids=lambda c: c["name"])
async def test_file_equals_participant_case(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, case: dict[str, Any]
) -> None:
    """Участники: столбцы разной глубины, строки с ролью, подписи и пояснение — гостю."""
    await fill(db)
    await login(client, "viewer")
    params = {k: case[k] for k in ("level", "show_empty", "all_rows", "value_ids")}
    ws = sheet(await get(client, who=case["participants"], **params))
    expected = case["expected"]
    check_file(ws, expected)
    found = len(case["participants"]) - expected["unknown"]
    title = f" · Участники: {found} · "
    if expected["unknown"]:
        title += f"Не найдено участников: {expected['unknown']} · "
    every = case["all_rows"] and found
    title += "все процессы" if every else f"Скрыто процессов без участия: {expected['hidden_rows']}"
    assert title + " · " in ws["A3"].value
    # «недействующие не показаны» — только о сценарии, не об участниках
    assert ("недействующие" in ws["A3"].value) == bool(case["value_ids"])
    notes = {
        "Участники не найдены в оргструктуре: столбцов и строк нет": not found,
        "У выбранных участников нет ролей в этих процессах": found and not expected["rows"],
    }
    for note, shown in notes.items():
        assert (note in texts(ws)) == bool(shown)


STAGE_NAMES = {None: "", 106: " · Этап: 6 · Синт-Этап 6", "none": " · Этап: без этапа"}


@pytest.mark.parametrize("case", STAGE_CASES, ids=lambda c: c["name"])
async def test_file_equals_stage_case(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, case: dict[str, Any]
) -> None:
    """Группы этапов и гейтов: порядок строк, повторы процесса, документы, подписи шапки."""
    await fill(db, **case.get("input", {}))
    await login(client, "viewer")
    params = {k: case[k] for k in ("level", "show_empty", "all_rows", "value_ids")}
    params |= {"rows": case["rows_mode"], "who": case["participants"]}
    if case["stage"] is not None:
        params["stage"] = case["stage"]
    ws = sheet(await get(client, **params))
    expected = case["expected"]
    check_file(ws, expected)
    title, mode = ws["A3"].value, case["rows_mode"]
    modes = {"stages": " · Строки: по этапам", "gates": " · Строки: этапы и гейты"}
    if mode == "processes":
        assert "Строки:" not in title and "Этап:" not in title
    else:
        assert modes[mode] in title
        assert ("Этап: " in title) == (case["stage"] is not None)
        assert STAGE_NAMES.get(case["stage"], "") in title
    every = case["all_rows"] and not expected["unknown"]
    if case["participants"] and not every:
        hidden = f"Скрыто процессов без участия: {expected['hidden_rows']}"
        if mode == "gates":
            hidden = (
                f"Скрыто без участия: процессов {expected['hidden_rows']}, "
                f"документов {expected['hidden_documents']}"
            )
        assert f" · {hidden} · " in title
    # выбранный этап — не повод сказать о недействующих процессах
    assert ("недействующие" in title) == bool(case["value_ids"])
    notes = {
        "На этом этапе нет процессов": case["stage"] == 106,
        "Этапы не заведены": "input" in case and not case["input"].get("stages", True),
        "В этом сценарии нет применимых процессов": False,
        # буква в документе — тоже участие
        "У выбранных участников нет ролей в этих процессах": bool(case["participants"])
        and not expected["unknown"]
        and not expected["rows"]
        and not expected["groups"],
    }
    for note, shown in notes.items():
        assert (note in texts(ws)) == shown, note


async def test_group_styles(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Заголовок этапа выделен на всю ширину; документы — с отступом; повтор — с теми же этапами."""
    await fill(db)
    await login(client, "viewer")
    ws = sheet(await get(client, level="block", rows="gates"))
    rows = {str(ws.cell(row=r, column=1).value): r for r in range(5, ws.max_row + 1)}
    stage = [ws.cell(row=rows["Этап 1 · Синт-Этап 1"], column=c) for c in range(1, 5)]
    assert all(c.fill.fill_type == "solid" and c.font.bold for c in stage)
    gate = ws.cell(row=rows["G1 Синт-Гейт 1 — решает: Синт-Комитет"], column=1)
    assert gate.font.bold and gate.fill.fill_type is None
    document = ws.cell(row=rows["Синт-Документ A\n1.2 · Синт-Процесс 1.2"], column=1)
    process = ws.cell(row=rows["1.10 · Синт-Процесс 1.10"], column=1)
    assert document.alignment.indent > process.alignment.indent == 0
    repeats = [
        ws.cell(row=r, column=2).value
        for r in range(5, ws.max_row + 1)
        if str(ws.cell(row=r, column=1).value).startswith("Б.1 · ")
    ]
    assert repeats == ["1; 4–5"] * 3


async def test_bad_rows_and_stage(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await fill(db)
    db.add(ProjectStage(id=900, contour="mc", name="Синт-Чужой", name_key="синт-чужой", sort=1))
    await db.commit()
    await login(client, "viewer")
    for status, params in (
        (422, {"rows": "gate"}),
        (422, {"rows": "stages", "stage": 0}),
        (422, {"rows": "stages", "stage": -1}),
        (422, {"rows": "stages", "stage": 2**63}),
        (422, {"rows": "stages", "stage": "Синт-Этап"}),
        (422, {"rows": "stages", "stage": ""}),
        (422, {"stage": "all"}),
        (404, {"rows": "stages", "stage": 999}),
        (404, {"rows": "gates", "stage": 900}),  # этап другого контура
        (200, {"rows": "processes", "stage": 999}),  # у процессов этап не действует
        (200, {"stage": 999}),
    ):
        r = await get(client, level="block", **params)
        assert r.status_code == status, (params, r.text)
        assert r.headers["cache-control"] == "no-store"
        if status != 200:
            assert "Синт-" not in r.text and "input" not in r.text


async def test_block_beside_its_position(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Отмеченный блок — столбец во всю высоту шапки, полоса «блок» над его должностью отдельна."""
    await fill(db)
    await login(client, "viewer")
    who = ["p:Синт-Деп 1|Синт-Блок 1|Синт-Инженер", "b:Синт-Деп 1"]
    ws = sheet(await get(client, level="block", who=who))
    assert values(ws, 4, 3) == ["Синт-Деп 1", "Синт-Деп 1"]
    assert values(ws, 5, 3) == [None, "Синт-Блок 1"]
    assert values(ws, 6, 3) == [None, "Синт-Инженер\nСинт-Второй И.И."]
    assert {str(m) for m in ws.merged_cells.ranges} == {"A4:A6", "B4:B6", "C4:C6"}
    assert ws.freeze_panes == "B7"


async def test_participants_of_empty_contour(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "viewer")
    found = texts(sheet(await get(client, level="block", who=["b:Синт-Деп 1"])))
    assert "В перечне нет процессов" in found
    db.add(Process(contour="developer", number="1.1", depth=2, sort=1, name="Синт-Процесс"))
    await db.commit()
    found = texts(sheet(await get(client, level="block", who=["b:Синт-Деп 1"])))
    assert "Оргструктура не загружена: столбцов нет" in found


BAD_WHO = {
    "31 участник": [f"b:Синт-Деп {n}" for n in range(31)],
    "повтор": ["b:Синт-Деп 1", "p:Синт-Д", "b:Синт-Деп 1"],
    "нет префикса": ["Синт-Деп 1"],
    "чужой префикс": ["x:Синт-Деп 1"],
    "пусто": [""],
    "пустой блок": ["b:"],
    "направление без разделителя": ["d:Синт-Деп 1"],
    "пустой ключ": ["p:"],
    "нулевой символ": ["p:Синт-Деп 1|\x00|Синт-Д"],
    "управляющий символ": ["b:Синт-Деп\x1f1"],
    "длина": ["b:Синт-" + "я" * 604],
}


@pytest.mark.parametrize("who", BAD_WHO.values(), ids=BAD_WHO.keys())
async def test_bad_participants(
    client: httpx.AsyncClient,
    users: dict[str, str],
    caplog: pytest.LogCaptureFixture,
    who: list[str],
) -> None:
    """422 без значения в ответе и в логах сервера."""
    await login(client, "viewer")
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    r = await get(client, level="block", who=who)
    assert r.status_code == 422 and r.headers["cache-control"] == "no-store"
    assert "Синт" not in r.text and "\\u0421" not in r.text and "input" not in r.text
    assert r.json()["errors"][0]["field"].startswith("query.who")
    server = [x for x in caplog.records if not x.name.startswith(("httpx", "httpcore"))]
    assert server and "Синт" not in str([x.__dict__ for x in server])


async def test_participant_limits_are_inclusive(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """30 участников, 610 символов и перенос строки в ключе (бывает в ячейке Excel) — допустимы."""
    await fill(db)
    await login(client, "viewer")
    who = ["b:" + "я" * 608, "p:Синт\nД", *(f"b:Синт-Нет {n}" for n in range(28))]
    ws = sheet(await get(client, level="block", who=who))
    assert "Участники: 0 · Не найдено участников: 30" in ws["A3"].value


@pytest.fixture
def server_log() -> Iterator[io.StringIO]:
    """Журнал, как его пишет работающий сервис; прежние обработчики возвращаются."""
    names = (None, "uvicorn", "uvicorn.error", "uvicorn.access")
    before = [(x, x.handlers, x.propagate, x.level) for x in map(logging.getLogger, names)]
    configure_logging()
    stream = io.StringIO()
    logging.getLogger().handlers[0].setStream(stream)  # type: ignore[attr-defined]
    yield stream
    for logger, handlers, propagate, level in before:
        logger.handlers, logger.propagate = handlers, propagate
        logger.setLevel(level)


async def test_long_query_through_uvicorn(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    server_log: io.StringIO,
) -> None:
    """30 длинных кириллических ключей проходят через настоящий uvicorn; в журнале — путь без
    query, access-лога uvicorn нет."""
    await fill(db)
    await login(client, "viewer")
    key = "p:Синт-Департамент строительства|Синт-Блок организации работ|Синт-Главный инженер {}"
    who = ["b:Синт-Деп 1", *(key.format(n) for n in range(29))]
    query = "&".join(f"who={quote(w)}" for w in who)
    assert len(query) > 12_000
    app = client._transport.app  # type: ignore[attr-defined]
    server = uvicorn.Server(uvicorn.Config(app, port=0, lifespan="off", log_config=None))
    task = asyncio.create_task(server.serve())
    try:
        while not server.started:
            assert not task.done()
            await asyncio.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        cookie = "; ".join(f"{k}={v}" for k, v in client.cookies.items())
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as real:
            r = await real.get(f"{URL}?level=block&{query}", headers={**DEV, "Cookie": cookie})
    finally:
        server.should_exit = True
        await task
    ws = sheet(r)
    assert "Участники: 1 · Не найдено участников: 29" in ws["A3"].value
    out = [x for x in server_log.getvalue().splitlines() if "httpx" not in x]
    assert any(f'"path": "{URL}"' in x for x in out)
    assert not any("Синт" in x or "who=" in x or "%D0" in x for x in out)


async def test_bad_params(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await fill(db)
    await login(client, "viewer")
    for status, params in (
        (422, {}),
        (422, {"level": "department"}),
        (422, {"level": "block", "scenario_id": 0}),
        (422, {"level": "block", "scenario_id": SCENARIO, "value_ids": [12]}),
        (422, {"level": "block", "value_ids": [12, 12]}),
        (422, {"level": "block", "value_ids": [11, 12]}),  # два значения одного условия
        (404, {"level": "block", "scenario_id": 999}),
        (404, {"level": "block", "value_ids": [999]}),
    ):
        r = await get(client, **params)
        assert r.status_code == status, (params, r.text)
        assert r.headers["cache-control"] == "no-store"
        assert "Синт-" not in r.text


async def test_formulas_stay_text(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Тексты с =, +, -, @ — строки, не формулы: организация, код процесса, узлы структуры."""
    db.add(imp := OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=1))
    await db.flush()
    db.add(
        OrgRow(
            import_id=imp.id,
            row_no=1,
            department="=1+1",
            block="@SUM(1)",
            position_raw="-2+3",
            position_norm="-2+3",
            key="=1+1|@SUM(1)|-2+3",
            fio="+Синт-Первый",
        )
    )
    db.add(
        Process(
            contour="developer",
            number="1.1",
            depth=2,
            sort=1,
            name="=1+1",
            map_code="=HYPERLINK(1)",
            owner_key="=1+1|@SUM(1)|-2+3",
        )
    )
    await db.execute(update(Contour).where(Contour.code == "developer").values(org_name="=2+2"))
    db.add(ProjectStage(id=1, contour="developer", name="=4+4", name_key="=4+4", sort=1))
    db.add(ProcessArtifact(id=1, contour="developer", name="-5+5", name_key="-5+5"))
    await db.flush()
    db.add(
        ProjectGate(
            id=1,
            contour="developer",
            stage_id=1,
            code="@6",
            code_key="@6",
            name="=6+6",
            decided_by="=7+7",
        )
    )
    await db.flush()
    db.add(GateArtifact(contour="developer", gate_id=1, artifact_id=1, source_number="1.1"))
    await db.commit()
    await login(client, "viewer")
    ws = sheet(await get(client, level="position", rows="gates"))
    assert "Этап 1 · =4+4" in texts(ws)
    cells = [c for row in ws.iter_rows() for c in row if c.value is not None]
    assert all(c.data_type != "f" for c in cells)
    risky = {str(c.value): c for c in cells if str(c.value)[0] in "=+-@"}
    assert set(risky) == {
        "=2+2 · Застройщик",
        "=1+1",
        "@SUM(1)",
        "-2+3\n+Синт-Первый",
        "=HYPERLINK(1) · =1+1",
        "@6 =6+6 — решает: =7+7",
        "-5+5\n=HYPERLINK(1) · =1+1",
    }
    assert all(c.data_type == "s" and c.quotePrefix for c in risky.values())


async def test_header_heights(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Высота строк шапки — по длинным названиям; над группой столбцов текст занимает меньше."""
    long = "Синт-Департамент " + "очень длинного названия " * 5
    db.add(imp := OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=4))
    await db.flush()
    for n, (dep, name) in enumerate([(long, "Синт-А"), *(("Синт-Б", f"Синт-{i}") for i in "123")]):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=dep,
                block="Синт-Блок",
                position_raw=name,
                position_norm=name,
                key=f"{dep}|Синт-Блок|{name}",
                fio="Синт-Первый Иван Иванович",
            )
        )
    db.add(Process(contour="developer", number="1.1", depth=2, sort=1, name="Синт-Процесс"))
    await db.commit()
    await login(client, "viewer")

    async def heights() -> list[float]:
        ws = sheet(await get(client, level="position", show_empty=True))
        return [ws.row_dimensions[r].height for r in (4, 5, 6)]

    single = await heights()
    assert single[0] > 100 and single[1] < 30 and 30 <= single[2] < 60
    await db.execute(update(OrgRow).values(department=long))
    await db.commit()
    merged = await heights()  # тот же текст над четырьмя столбцами
    assert merged[0] < single[0] / 2


@pytest.mark.parametrize("role", ["viewer", "calc_user", "admin"])
async def test_roles(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, role: str
) -> None:
    """Файл с ФИО — любой роли контура, в том числе гостю; no-store."""
    await fill(db)
    await login(client, role)
    r = await get(client, level="position")
    assert r.headers["cache-control"] == "no-store"
    assert any("Синт-Второй И.И." in t for t in texts(sheet(r)))
    # выше уровня «Должность» ФИО нет
    assert not any("Синт-Второй" in t for t in texts(sheet(await get(client, level="direction"))))


async def test_access_and_contours(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, dict[str, str]],
    db: AsyncSession,
) -> None:
    await fill(db)
    r = await get(client, level="position")
    assert r.status_code == 401 and r.headers["cache-control"] == "no-store"
    assert "Синт-" not in r.text
    await login(client, "mc_viewer")
    r = await get(client, level="position")
    assert r.status_code == 403 and r.headers["cache-control"] == "no-store"
    # в своём контуре чужих процессов, структуры и сценария нет
    ws = sheet(await get(client, MC, level="position", show_empty=True))
    assert not any("Синт-" in t for t in texts(ws))
    assert (await get(client, MC, level="block", scenario_id=SCENARIO)).status_code == 404
    assert (await get(client, MC, level="block", value_ids=[12])).status_code == 404


@pytest.mark.parametrize("level", LEVELS)
@pytest.mark.parametrize("show_empty", [False, True])
async def test_empty_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    level: str,
    show_empty: bool,
) -> None:
    """Нет процессов, затем нет оргструктуры — файл с пояснением, не ошибка."""
    await login(client, "viewer")
    ws = sheet(await get(client, level=level, show_empty=show_empty))
    assert "В перечне нет процессов" in texts(ws)
    db.add(Process(contour="developer", number="1.1", depth=2, sort=1, name="Синт-Процесс"))
    await db.commit()
    found = texts(sheet(await get(client, level=level, show_empty=show_empty)))
    assert "Оргструктура не загружена: столбцов нет" in found
    assert "1.1 · Синт-Процесс\nA нет" in found


async def test_nothing_personal_logged(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await fill(db)
    await login(client, "viewer")
    before = await db.scalar(select(func.count()).select_from(ChangeLog))
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    who = ["p:Синт-Деп 1||Синт-Директор", "b:Синт-Деп 2", "b:Синт-Нет"]
    params = {"level": "position", "scenario_id": SCENARIO, "who": who, "all_rows": True}
    r = await get(client, rows="gates", **params)
    assert r.status_code == 200
    server = [x for x in caplog.records if not x.name.startswith(("httpx", "httpcore"))]
    record = next(x for x in server if x.getMessage() == "raci_export")
    assert (record.contour, record.level, record.rows, record.columns, record.roles) == (  # type: ignore[attr-defined]
        "developer",
        "position",
        11,
        2,
        8,
    )
    assert (record.rows_mode, record.stage) == ("gates", None)  # type: ignore[attr-defined]
    assert (record.gates, record.documents) == (4, 6)  # type: ignore[attr-defined]
    assert (record.participants, record.all_rows) == (3, True)  # type: ignore[attr-defined]
    dump = json.dumps(
        [{k: str(v) for k, v in x.__dict__.items()} for x in server], ensure_ascii=False
    )
    assert "Синт-" not in dump and "G1" not in dump
    disposition = unquote(r.headers["content-disposition"])
    assert "Синт-" not in disposition and not any(fio in disposition for fio in FIOS)
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == before


async def test_demo_owner_sum(
    client: httpx.AsyncClient,
    filled: None,  # noqa: F811
) -> None:
    """Демо-набор обоих контуров: A по столбцам и строки с пометкой о владельце — все процессы."""
    for contour in ("developer", "mc"):
        _, numbers = await read(client, contour)
        for level in LEVELS:
            ws = sheet(await get(client, {"X-Contour": contour}, level=level))
            rows = {str(ws.cell(row=r, column=1).value): r for r in range(1, ws.max_row + 1)}
            total = sum(v for v in values(ws, rows["Итого A"], 3) if v)
            marked = [t for t in rows if "\nA" in t]
            assert total + len(marked) == sum("." in n for n in numbers), (contour, level)
            assert total > 0
