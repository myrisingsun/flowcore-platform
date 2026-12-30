"""Примеры загрузок (спринт 54): вымышленные данные одного контура согласованы между собой,
загружаются по порядку в пустой контур без ошибок и не зависят от рабочих данных. Рабочие
данные теста — «Синт-…»."""

import io
import json
import logging
import re
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import unquote
from xml.etree import ElementTree

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import RequestIn
from app.core.config import get_settings
from app.demo import mc
from app.demo.examples import SYSTEM_PROCESSES
from app.services.documents import DOCX_MIME
from app.services.export import XLSX_MIME
from app.services.xlsx import HELP_SHEET
from tests.api.test_import_templates import (
    CASES,
    POS,
    _legal,
    _process_clean,
    add_position,
    saved,
    send,
)
from tests.api.test_processes import API, login

URL = f"{API}/imports/examples"
FILES = {
    "org": "Пример_Оргструктура.xlsx",
    "processes": "Пример_Карта_процессов.xlsx",
    "fm": "Пример_Функциональная_матрица.xlsx",
    "it-systems": "Пример_ИТ-системы.xlsx",
    "legal": "Пример_Связка_должностей.xlsx",
    "artifacts": "Пример_Документы_и_информация.xlsx",
    "parties": "Пример_Внешние_стороны.xlsx",
    "points": "Пример_Контрольные_точки.xlsx",
    "conditions": "Пример_Условия.xlsx",
    "stages": "Пример_Этапы_и_гейты.xlsx",
    "risks": "Пример_Матрица_рисков.xlsx",
    "request": "Пример_Запрос.docx",
    "diagram": "Пример_Схема_процесса.bpmn",
}
CALC_ONLY = ("fm", "request")  # только контур с методикой расчёта
DICTIONARIES = ("artifacts", "parties", "points", "conditions", "stages")
DIAGRAM_PROCESS = {"developer": "4.3.1", "mc": "4.1"}  # демо-процессы обработки обращений
CONTOURS = ("developer", "mc")


def kinds(contour: str) -> list[str]:
    return [k for k in FILES if contour == "developer" or k not in CALC_ONLY]


@pytest.fixture
def reset_allowed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Очистка данных включена, каталоги заданий и доказательств — временные."""
    monkeypatch.setenv("JOBS_DIR", str(tmp_path / "jobs"))
    monkeypatch.setenv("RISK_EVIDENCE_DIR", str(tmp_path / "evidence"))
    monkeypatch.setenv("ALLOW_DATA_RESET", "true")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


async def example(client: httpx.AsyncClient, contour: str, kind: str) -> bytes:
    r = await client.get(f"{URL}/{kind}", headers={"X-Contour": contour})
    assert r.status_code == 200, r.text
    return r.content


async def upload(client: httpx.AsyncClient, contour: str, kind: str) -> dict[str, Any]:
    """Скачанный пример — в загрузку своего вида; ответ загрузки."""
    data = await example(client, contour, kind)
    r = await client.post(
        CASES[kind].upload,
        files={"file": (FILES[kind], data, XLSX_MIME)},
        headers={"X-Contour": contour},
    )
    assert r.status_code == 201, f"{kind}: {r.text}"
    out: dict[str, Any] = r.json()
    return out


async def empty_service(client: httpx.AsyncClient) -> None:
    """«Очистить данные»: пустые контуры и нейтральная конфигурация расчёта."""
    r = await client.post(f"{API}/admin/data/reset", json={"mode": "empty", "confirm": "ОЧИСТИТЬ"})
    assert r.status_code == 200, r.text


def check_report(contour: str, kind: str, body: dict[str, Any]) -> None:
    """Без ошибок, предупреждений и несопоставленного; что-то загружено."""
    if kind == "org":
        report = body["report"]
        assert body["rows_count"] > 20
        # должности Застройщика уже есть в конфигурации расчёта, в УК все новые
        assert (report["new"] == []) is (contour == "developer")
        assert report["missing"] == [] and report["invalid_emails"] == 0
        assert report["matrix_not_found"] == [] and report["matrix_ambiguous"] == []
    elif kind == "processes":
        report = body["report"]
        assert len(report["new"]) >= 12 and _process_clean(report)
        assert report["roles_text_only"] == [] and report["orphans"] == []
    elif kind == "fm":
        assert body["matched"] == body["rows_count"] > 0 and body["unmatched"] == 0
        assert body["links_total"] > 0 and body["unmatched_processes"] == []
    elif kind == "it-systems":
        assert len(body["new"]) >= 4 and body["errors"] == []
    elif kind == "legal":
        report = body["report"]
        assert report["added"] > 0 and _legal(report, added=report["added"]), report
        assert report["management_only"] == 0
    elif kind in DICTIONARIES:
        assert body["errors"] == []
        assert body["created"] + body["updated"] + body["unchanged"] >= 3
    else:
        report = body["report"]
        assert report["summary"]["risks"] > 0
        assert {"owners", "controls", "processes", "responders"} <= set(report["unmatched"])
        assert {k: v for k, v in report["unmatched"].items() if v} == {}
        for part in ("errors", "warnings", "mismatches"):
            assert report[part] == [], part


@pytest.mark.parametrize("contour", CONTOURS)
async def test_examples_load_in_order(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    reset_allowed: None,
    contour: str,
) -> None:
    await login(client, "admin")
    await empty_service(client)
    for kind in kinds(contour):
        if kind in CASES:
            check_report(contour, kind, await upload(client, contour, kind))
    # номера процессов систем — все, что заданы в примере: неизвестный номер загрузка пропускает
    systems = (await client.get(f"{API}/it-systems", headers={"X-Contour": contour})).json()
    expected = SYSTEM_PROCESSES if contour == "developer" else {s[0]: s[5] for s in mc.SYSTEMS}
    loaded = {s["name"]: "; ".join(f["process_number"] for f in s["functions"]) for s in systems}
    assert loaded == expected
    assert all(f["process_name"] for s in systems for f in s["functions"])


def _month(iso: str) -> int:
    year, month, _ = iso.split("-")
    return int(year) * 12 + int(month)


def check_milestones(milestones: dict[str, dict[str, str]], params: dict[str, Any]) -> None:
    """График вех согласован с параметрами: начало — P11, длительности — P12…P16."""
    rows = list(milestones.values())
    assert len(rows) >= 5 and all(m["name"] and m["start"] for m in rows)
    starts = [m["start"] for m in rows]
    assert starts[0] == params["P11"] and starts == sorted(starts)
    periods = [m for m in rows if m["end"]]
    months = [_month(m["end"]) - _month(m["start"]) + 1 for m in periods]
    assert months == [params[p] for p in ("P12", "P13", "P14", "P15", "P16")]
    design, building, _, handover, warranty = periods  # этапы идут друг за другом
    for before, after in ((design, building), (building, handover), (handover, warranty)):
        assert _month(after["start"]) == _month(before["end"]) + 1


async def test_fm_example_content(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Функции — по процессам строки, требования — по уровню должности; должностей, которых
    нет в оргструктуре, в примере нет."""
    await login(client, "admin")
    data = await example(client, "developer", "processes")
    sheet = load_workbook(io.BytesIO(data))["Бизнес-процессы"]
    names = {str(r[0]).rstrip("."): str(r[1]) for r in sheet.iter_rows(min_row=2, values_only=True)}
    wb = load_workbook(io.BytesIO(await example(client, "developer", "fm")))
    head, *rows = wb[CASES["fm"].sheet].iter_rows(values_only=True)
    lines = [dict(zip(head, r, strict=True)) for r in rows]
    assert len(lines) > 30
    assert not [v for r in rows for v in r if "[нет в оргструктуре]" in str(v)]
    for line in lines:
        numbers = re.findall(r"\d+(?:\.\d+)+", line["Бизнес-процессы"])
        assert numbers, line["№ п/п"]
        assert all(f"«{names[n]}»" in line["Функционал"] for n in numbers), line["№ п/п"]
    assert len({line["Функционал"] for line in lines}) > len(lines) / 2
    needs = {line["Должность"]: line["Требования к должности"] for line in lines}
    assert needs["Финансовый директор"] != needs["Дизайнер"]


async def test_request_example(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, reset_allowed: None
) -> None:
    """Форма разбирается без пропусков; черновик сохраняется и считается."""
    await login(client, "admin")
    await empty_service(client)
    await upload(client, "developer", "org")
    data = await example(client, "developer", "request")
    r = await client.post(
        f"{API}/requests/parse", files={"file": (FILES["request"], data, DOCX_MIME)}
    )
    assert r.status_code == 200, r.text
    draft = r.json()
    assert set(draft["params"]) == {f"P{i:02d}" for i in range(1, 27)}
    assert draft["unrecognized"] == [] and draft["warnings"] == []
    assert draft["object_type"] == "Отдельный объект"
    assert draft["phases"] is None  # в форме фаз нет: их отмечают на экране, до расчёта
    check_milestones(draft["milestones"], draft["params"])
    schema = (await client.get(f"{API}/params/schema")).json()
    codes = [p["code"] for p in schema["phases"]]
    phases = [m["phase"] for m in draft["milestones"].values()]
    # столбец «Примечание» формы — список «Фаза» на экране: иной текст показался бы пустым
    assert set(phases) - {""} == set(codes), phases
    body = {k: draft[k] for k in RequestIn.model_fields}
    # как пользователь, отметивший все «Фазы объекта»: из файла они не приходят
    body["params"] = draft["params"] | dict.fromkeys(codes, 1)
    r = await client.post(f"{API}/requests", json=body)
    assert r.status_code == 201 and r.json()["warnings"] == [], r.text
    assert r.json()["milestones"] == draft["milestones"]
    r = await client.post(f"{API}/requests/{r.json()['id']}/calculate")
    assert r.status_code == 201, r.text
    totals = r.json()["totals"]
    assert totals["fact"] > 0 and totals["units_s1"] > totals["units_s0"]


NS = {
    "m": "http://www.omg.org/spec/BPMN/20100524/MODEL",
    "di": "http://www.omg.org/spec/BPMN/20100524/DI",
    "dc": "http://www.omg.org/spec/DD/20100524/DC",
    "w": "http://www.omg.org/spec/DD/20100524/DI",
}


@pytest.mark.parametrize("contour", CONTOURS)
async def test_diagram_example(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, contour: str
) -> None:
    await login(client, "admin")
    await upload(client, contour, "org")
    await upload(client, contour, "processes")
    data = await example(client, contour, "diagram")
    r = await client.post(
        f"{API}/processes/{DIAGRAM_PROCESS[contour]}/diagram",
        files={"file": (FILES["diagram"], data, "application/xml")},
        headers={"X-Contour": contour},
    )
    assert r.status_code == 200 and r.json()["kind"] == "bpmn", r.text

    root = ElementTree.fromstring(data)  # noqa: S314 — файл из репозитория
    process = root.find("m:process", NS)
    assert process is not None
    model = f"{{{NS['m']}}}"
    tags = [e.tag.removeprefix(model) for e in process]
    assert (tags.count("startEvent"), tags.count("task")) == (1, 3)
    assert (tags.count("exclusiveGateway"), tags.count("endEvent")) == (1, 2)
    flows = {e.get("id"): e for e in process.findall("m:sequenceFlow", NS)}
    nodes = {e.get("id"): e for e in process if e.get("id") not in flows}
    assert all(e.get("name") for e in nodes.values())
    # разметка с координатами — у каждого узла и каждой связи
    bounds = {
        s.get("bpmnElement"): s.find("dc:Bounds", NS) for s in root.iterfind(".//di:BPMNShape", NS)
    }
    edges = {
        s.get("bpmnElement"): s.findall("w:waypoint", NS)
        for s in root.iterfind(".//di:BPMNEdge", NS)
    }
    assert set(bounds) == set(nodes) and all(b is not None for b in bounds.values())
    assert set(edges) == set(flows) and all(len(w) >= 2 for w in edges.values())
    for flow_id, flow in flows.items():  # концы линии — на границах своих узлов
        for node, point in (("sourceRef", edges[flow_id][0]), ("targetRef", edges[flow_id][-1])):
            box = bounds[flow.get(node)]
            assert box is not None
            x, y, w, h = (float(box.get(a, "")) for a in ("x", "y", "width", "height"))
            assert x <= float(point.get("x", "")) <= x + w, flow_id
            assert y <= float(point.get("y", "")) <= y + h, flow_id


def content(data: bytes) -> dict[str, bytes]:
    """Содержимое файла без метаданных (дата сборки в docProps): части архива или весь BPMN."""
    if not data.startswith(b"PK"):
        return {"file": data}
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {n: z.read(n) for n in z.namelist() if not n.startswith("docProps/")}


@pytest.mark.parametrize("contour", CONTOURS)
async def test_examples_do_not_read_working_data(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, contour: str
) -> None:
    await login(client, "admin")
    before = {k: content(await example(client, contour, k)) for k in kinds(contour)}
    headers = {"X-Contour": contour}
    if contour == "developer":
        await add_position(db, 1, POS)  # номер матрицы — у должности контура
    for kind in kinds(contour):
        if kind not in CASES:
            continue
        case = CASES[kind]
        r = await client.get(case.template, headers=headers)
        wb = load_workbook(io.BytesIO(r.content))
        wb[case.sheet].append(case.row)
        r = await send(client, case.upload, saved(wb), headers)
        assert r.status_code == 201, f"{kind}: {r.text}"
    for kind, expected in before.items():
        after = content(await example(client, contour, kind))
        assert after == expected, kind
        assert not [n for n, part in after.items() if "Синт" in part.decode("utf-8", "ignore")]


async def test_mc_has_no_calc_examples(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    for kind in CALC_ONLY:
        r = await client.get(f"{URL}/{kind}", headers={"X-Contour": "mc"})
        assert r.status_code == 404, kind
        assert r.json()["detail"] == "Для этого контура примера нет"


@pytest.mark.parametrize("contour", CONTOURS)
async def test_examples_have_help_sheet(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, contour: str
) -> None:
    await login(client, "admin")
    for kind in kinds(contour):
        if not FILES[kind].endswith(".xlsx"):
            continue
        wb = load_workbook(io.BytesIO(await example(client, contour, kind)))
        assert wb.sheetnames[-1] == HELP_SHEET, kind
        assert wb.sheetnames.count(HELP_SHEET) == 1, kind
        # описание — именно этого вида: названы листы книги
        described = {r[0] for r in wb[HELP_SHEET].iter_rows(min_row=2, values_only=True)}
        assert CASES[kind].sheet in described, kind
        if kind == "risks":  # разбор v3 читает первые 11 листов по порядку
            assert len(wb.sheetnames) == 12


@pytest.mark.parametrize("contour", CONTOURS)
async def test_example_response(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    contour: str,
) -> None:
    """Имя файла, тип, no-store; в логе — контур, пользователь и вид, без значений."""
    await login(client, "admin")
    mime = {"xlsx": XLSX_MIME, "docx": DOCX_MIME, "bpmn": "application/xml"}
    for kind in kinds(contour):
        caplog.clear()
        with caplog.at_level(logging.INFO):
            r = await client.get(f"{URL}/{kind}", headers={"X-Contour": contour})
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store", kind
        name = unquote(r.headers["content-disposition"].split("filename*=UTF-8''")[1])
        assert name == FILES[kind]
        assert r.headers["content-type"].split(";")[0] == mime[name.rsplit(".", 1)[1]]
        records = [x for x in caplog.records if x.getMessage() == "import_example"]
        assert len(records) == 1, kind
        assert (records[0].contour, records[0].kind) == (contour, kind)  # type: ignore[attr-defined]
        dump = json.dumps([str(x.__dict__) for x in caplog.records], ensure_ascii=False)
        assert "example.invalid" not in dump and "Демо" not in dump


@pytest.mark.parametrize(("login_name", "contour"), [("viewer", "developer"), ("mc_viewer", "mc")])
async def test_guest_gets_examples(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
    login_name: str,
    contour: str,
) -> None:
    """Примеры — всем ролям контура, гостю тоже."""
    await login(client, login_name)
    for kind in kinds(contour):
        assert await example(client, contour, kind), kind


async def test_unknown_example(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    assert (await client.get(f"{URL}/categories")).status_code == 422
