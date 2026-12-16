"""Критерии спринта 21 на книге заказчика v3 (только агрегаты; файл книги в git не хранится):
тепловая карта (14 в A4, 9 в B3, 7 в A5 и C3), «категория × зона» = лист 4 книги,
концентрация владельцев (ГД — 19 из 51, ТД — 12). Запуск локально:
RISK_V3_BOOK=<путь к книге .xlsx> pytest tests/api/test_risk_analytics_v3_book.py."""

import io
import os
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from tests.api.test_risk_import import MC, login, upload

BOOK = os.environ.get("RISK_V3_BOOK")
AN = "/api/v1/risk/analytics"
pytestmark = pytest.mark.skipif(
    not BOOK or not Path(BOOK).is_file(), reason="RISK_V3_BOOK не задан: книга заказчика v3"
)


def book_bytes() -> bytes:
    assert BOOK
    return Path(BOOK).read_bytes()


def sheet4_categories(data: bytes) -> dict[str, tuple[Any, ...]]:
    """Лист 4 книги: строки раздела «Категория» (число, средний, макс., оранжевых, красных)."""
    ws = load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[4]
    out: dict[str, tuple[Any, ...]] = {}
    section = False
    for row in ws.iter_rows(values_only=True):
        head = row[0] if row else None
        if head == "Категория":
            section = True
        elif section and (head is None or head == "ИТОГО"):
            break
        elif section:
            out[str(head).strip()] = tuple(row[1:6])
    return out


async def test_v3_book_slices(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    data = book_bytes()
    await login(client, "mc_admin")
    r = await upload(client, data)
    assert r.status_code == 201, r.text

    heat = (await client.get(f"{AN}/heatmap", headers=MC)).json()
    counts = {c["code"]: c["count"] for c in heat["cells"]}
    assert heat["total"] == 51
    assert (counts["A4"], counts["B3"], counts["A5"], counts["C3"]) == (14, 9, 7, 7)

    pv = (await client.get(f"{AN}/pivot", params={"rows": "category", "cols": "zone"},
                           headers=MC)).json()  # fmt: skip
    labels = {r["key"]: r["label"] for r in pv["rows"]}
    got = {
        labels[t["key"]]: (t["count"], t["avg_score"], t["max_score"], t["orange"], t["red"])
        for t in pv["row_totals"]
    }
    sheet = sheet4_categories(data)
    assert set(got) == set(sheet)
    for name, (cnt, avg, mx, orange, red) in sheet.items():
        g = got[name]
        assert (g[0], Decimal(str(g[1])), g[2], g[3], g[4]) == (
            cnt, Decimal(str(avg)).quantize(Decimal("0.1")), mx, orange, red
        ), name  # fmt: skip

    dash = (await client.get(f"{AN}/dashboard", headers=MC)).json()
    owners = {o["label"]: o["count"] for o in dash["owners"]}
    assert dash["total"] == 51
    assert owners.get("Генеральный директор") == 19
    assert owners.get("Технический директор") == 12
    # ключи владельцев реальной книги проходят строгую проверку cell; флаги — пометки реестра
    for o in dash["owners"]:
        r = await client.get(f"{AN}/risks", params={"cell": o["cell"]}, headers=MC)
        assert r.status_code == 200 and r.json()["total"] == o["count"]
    reg = (await client.get("/api/v1/risk/risks", headers=MC)).json()["items"]
    assert dash["open_flags"] == sum(i["flag_count"] for i in reg)
    for dim in ("category", "source", "status", "consequence", "process", "subdivision"):
        pv = (await client.get(f"{AN}/pivot", params={"rows": dim}, headers=MC)).json()
        for t in pv["row_totals"]:
            r = await client.get(f"{AN}/risks", params={"cell": t["cell"]}, headers=MC)
            assert r.status_code == 200 and r.json()["total"] == t["count"], dim
