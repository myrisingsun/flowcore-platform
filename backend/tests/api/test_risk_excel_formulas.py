"""FR-E-04: выгрузка «v3+» пересчитывается headless LibreOffice без ошибок формул, значения
приоритета, балла и зоны (N/O/P) и сводки листа 4 совпадают с сервисом. Отдельно: риск без
оценки и без категории (O и P — пусто / «проверить код», сводка без #N/A и #VALUE!), выгрузка
с фильтром и выгрузка снимка.

Только CI (job excel-formulas, ADR-09: LibreOffice не входит в образ api и не ставится
локально): без soffice тест пропускается; REQUIRE_SOFFICE=1 превращает пропуск в ошибку,
чтобы job не стал зелёным без проверки."""

import io
import subprocess
from pathlib import Path
from typing import Any

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import risk_models as rm
from tests.api.conftest import SOFFICE
from tests.api.test_risk_export import API, BOOK, imported
from tests.api.test_risk_import import MC, groups
from tests.fixtures.risk_v3_book import BookOptions, read_summary, risk_set

pytestmark = pytest.mark.excel_formulas

ERRORS = ("#VALUE!", "#REF!", "#NAME?", "#DIV/0!", "#N/A", "#NUM!", "#NULL!", "Err:")
# пересчёт формул при загрузке .xlsx — всегда (иначе LibreOffice может взять пустой кэш)
RECALC_PROFILE = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry"
  xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode"
  oor:op="fuse"><value>0</value></prop></item>
</oor:items>
"""


def recalc(data: bytes, tmp: Path) -> bytes:
    """Книга, пересчитанная и сохранённая LibreOffice (значения формул — в кэше ячеек)."""
    assert SOFFICE
    profile = tmp / "profile"
    (profile / "user").mkdir(parents=True)
    (profile / "user" / "registrymodifications.xcu").write_text(RECALC_PROFILE, encoding="utf-8")
    src, out = tmp / "in", tmp / "out"
    src.mkdir()
    (src / "book.xlsx").write_bytes(data)
    subprocess.run(  # noqa: S603
        [SOFFICE, f"-env:UserInstallation={profile.as_uri()}", "--headless", "--norestore",
         "--convert-to", "xlsx", "--outdir", str(out), str(src / "book.xlsx")],
        check=True,
        timeout=180,
        capture_output=True,
    )  # fmt: skip
    return (out / "book.xlsx").read_bytes()


def formula_errors(data: bytes) -> list[str]:
    wb = load_workbook(io.BytesIO(data), data_only=True)
    found = []
    for ws in wb.worksheets:
        for row in ws.iter_rows():
            for cell in row:
                value = cell.value
                if cell.data_type == "e" or (isinstance(value, str) and value.startswith(ERRORS)):
                    found.append(f"{ws.title}!{cell.coordinate}: {value}")
    return found


def registry(data: bytes) -> dict[str, tuple[Any, Any, Any]]:
    """N/O/P листа 3 пересчитанной книги по коду риска."""
    ws = load_workbook(io.BytesIO(data), data_only=True).worksheets[3]
    return {
        row[0]: (row[13], row[14], row[15])
        for row in ws.iter_rows(min_row=3, values_only=True)
        if row[0]
    }


def summary_totals(data: bytes) -> list[tuple[Any, ...]]:
    ws = load_workbook(io.BytesIO(data), data_only=True).worksheets[4]
    return [row[:6] for row in ws.iter_rows(values_only=True) if row and row[0] == "ИТОГО"]


async def test_libreoffice_recalc_matches_service(
    soffice: str,
    client: httpx.AsyncClient,
    db: AsyncSession,
    contour_users: dict[str, Any],
    tmp_path: Path,
):
    await imported(client, db, BookOptions(items=risk_set()))
    r = await client.get(BOOK, headers=MC)
    assert r.status_code == 200, r.text
    data = recalc(r.content, tmp_path)

    assert formula_errors(data) == []

    # N/O/P каждого риска = текущая оценка сервиса
    screen = (await client.get(f"{API}/risks", headers=MC)).json()["items"]
    service = {
        i["code"]: (i["current"]["priority_code"], i["current"]["score"], i["current"]["zone_name"])
        for i in screen
    }
    ws = load_workbook(io.BytesIO(data), data_only=True).worksheets[3]
    book = {
        row[0]: (row[13], int(row[14]), row[15])
        for row in ws.iter_rows(min_row=3, values_only=True)
        if row[0]
    }
    assert book == service and len(book) == 51

    # сводка листа 4 = сводке сервиса (отчёт импорта считается ядром app.domain.risk)
    imports = (await client.get(f"{API}/imports", headers=MC)).json()
    summary = imports[0]["report"]["summary"]
    sheet4 = read_summary(data)
    assert groups(summary["by_category"]) == sheet4["category"]
    assert groups(summary["by_source"]) == sheet4["source"]
    assert summary["zones"] == {code: int(n) for code, n in sheet4["zone"].items()}


async def test_libreoffice_recalc_unassessed_filter_snapshot(
    soffice: str,
    client: httpx.AsyncClient,
    db: AsyncSession,
    contour_users: dict[str, Any],
    tmp_path: Path,
):
    """Риск без оценки и без категории; выгрузка с фильтром; выгрузка снимка — 0 ошибок."""
    await imported(client, db, BookOptions(items=risk_set()))
    source = await db.scalar(select(rm.Source).where(rm.Source.contour == "mc"))
    assert source is not None
    db.add(rm.Risk(contour="mc", code="R-60", name="Риск без оценки", sort=60,
                   source_id=source.id))  # fmt: skip
    await db.commit()
    screen = (await client.get(f"{API}/risks", headers=MC)).json()["items"]
    service = {
        i["code"]: (i["current"]["priority_code"], i["current"]["score"], i["current"]["zone_name"])
        for i in screen
        if i["current"] and i["current"]["priority_code"]
    }
    zone_names = {i["current"]["zone_code"]: i["current"]["zone_name"] for i in screen
                  if i["current"] and i["current"]["zone_code"]}  # fmt: skip

    # текущее состояние: 52 риска, R-60 без оценки и без категории
    r = await client.get(BOOK, headers=MC)
    assert r.status_code == 200, r.text
    data = recalc(r.content, tmp_path / "current")
    assert formula_errors(data) == []
    book = registry(data)
    assert len(book) == 52
    assert book["R-60"][1] in (None, "") and book["R-60"][2] == "проверить код"
    assert {c: (n, int(o), p) for c, (n, o, p) in book.items() if c != "R-60"} == service
    (total,) = summary_totals(data)
    assert total[1] == 52  # ИТОГО = число рисков (с группой «Без категории»)
    ws = load_workbook(io.BytesIO(data), data_only=True).worksheets[4]
    no_cat = next(row for row in ws.iter_rows(values_only=True) if row[0] == "Без категории")
    assert no_cat[1] == 1 and no_cat[2] in (None, "") and no_cat[3] == 0

    # фильтр: только оранжевая зона
    r = await client.get(BOOK, params={"zone": "orange"}, headers=MC)
    data = recalc(r.content, tmp_path / "orange")
    assert formula_errors(data) == []
    book = registry(data)
    orange = {c: v for c, v in service.items() if v[2] == zone_names["orange"]}
    assert {c: (n, int(o), p) for c, (n, o, p) in book.items()} == orange
    (total,) = summary_totals(data)
    assert total[1] == len(orange)

    # снимок: значения N/O/P — из снимка, не текущие
    snap = (await client.post(f"{API}/snapshots", json={}, headers=MC)).json()
    r = await client.post(
        f"{API}/risks/R-02/assessments",
        json={"consequence_types": ["ФИН"], "level": 5, "probability_code": "E",
              "justification": "Переоценка после снимка"},
        headers=MC,
    )  # fmt: skip
    assert r.status_code == 201, r.text
    r = await client.get(BOOK, params={"snapshot_id": snap["id"]}, headers=MC)
    data = recalc(r.content, tmp_path / "snapshot")
    assert formula_errors(data) == []
    payload = (await db.get(rm.Snapshot, snap["id"])).payload["risks"]  # type: ignore[union-attr]
    expected = {
        i["code"]: (i["priority_code"], i["score"], zone_names.get(i["zone_code"]))
        for i in payload
        if i.get("priority_code")
    }
    book = registry(data)
    assert {c: (n, int(o), p) for c, (n, o, p) in book.items() if c != "R-60"} == expected
    assert book["R-02"][0] == service["R-02"][0]  # снимок — до переоценки
