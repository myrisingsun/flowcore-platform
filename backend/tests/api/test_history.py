import io
import time
import zipfile
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import CalcVersion, Request
from app.services.export import XLSX_MIME
from app.services.requests import MSK
from app.services.seed import load_seed
from tests.api.test_requests import (
    API,
    FIO,
    add_org_import,
    body,
    case_01,
    case_facts,
    login,
    num,
)
from tests.conftest import SEED_DIR

GIP = "Операционная дирекция|Отдел проектирования|Главный инженер проекта"


@pytest.fixture
async def seeded_db(db: AsyncSession, users: dict[str, str]) -> None:
    await load_seed(db, SEED_DIR)


async def calculated(client: httpx.AsyncClient, db: AsyncSession) -> tuple[int, dict, dict]:
    """case_01: v1, затем норматив ГИП +5% и v2 (шт. ед. не меняются, иначе сдвинется D20)."""
    case = case_01()
    await add_org_import(db, case_facts(case))
    await login(client, "admin")
    for code, value in case["portfolio_params"].items():
        if value is not None:
            r = await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
            assert r.status_code == 200, r.text
    rid = (await client.post(f"{API}/requests", json=body(case["object_params"]))).json()["id"]
    v1 = (await client.post(f"{API}/requests/{rid}/calculate")).json()
    pos = next(p for p in case["expected"]["positions"] if p["key"] == GIP)
    r = await client.patch(
        f"{API}/positions/{GIP}",
        json={"norm_input": float(num(pos["norm_applied"]) * Decimal("1.05"))},
    )
    assert r.status_code == 200, r.text
    v2 = (await client.post(f"{API}/requests/{rid}/calculate")).json()
    return rid, v1, v2


# ---------- реестр ----------


async def make_requests(client: httpx.AsyncClient) -> None:
    today = date.today()
    data = [
        (today - timedelta(days=10), "ЖК Северный", "Иванов отдел", "Строительство корпуса"),
        (today - timedelta(days=5), "ЖК Южный", "Отдел продаж", "Расширение 100% площадей"),
        (today - timedelta(days=5), "Апарт Северный", "Отдел продаж", "Новая площадка"),
        (today - timedelta(days=1), "ЖК Восточный", "Иванов отдел", "Смена фазы"),
    ]
    for d, obj, ini, basis in data:
        r = await client.post(
            f"{API}/requests",
            json=body(request_date=d.isoformat(), object_name=obj, initiator=ini, basis=basis),
        )
        assert r.status_code == 201


async def test_registry_filters_together_and_pagination(client: httpx.AsyncClient, seeded_db: None):
    await login(client, "calc_user")
    await make_requests(client)
    today = date.today()

    page = (await client.get(f"{API}/requests")).json()
    assert page["total"] == 4
    # новые сверху: по дате, затем по id
    assert [i["object_name"] for i in page["items"]] == [
        "ЖК Восточный",
        "Апарт Северный",
        "ЖК Южный",
        "ЖК Северный",
    ]
    item = page["items"][0]
    assert set(item) == {
        "id", "number", "request_date", "object_name", "initiator", "versions_count",
        "latest_version_id", "version_no", "fact_total", "units_s0", "units_s1",
        "delta_units", "fte_s0", "fte_s1", "delta_fte",
    }  # fmt: skip

    def names(page: dict[str, Any]) -> list[str]:
        return [i["object_name"] for i in page["items"]]

    async def get(**params: Any) -> dict[str, Any]:
        r = await client.get(f"{API}/requests", params=params)
        assert r.status_code == 200, r.text
        return r.json()

    assert names(await get(object="северн")) == ["Апарт Северный", "ЖК Северный"]
    assert names(await get(initiator="иванов")) == ["ЖК Восточный", "ЖК Северный"]
    assert names(await get(object="северн", initiator="иванов")) == ["ЖК Северный"]
    both = await get(
        object="северн", date_from=(today - timedelta(days=6)).isoformat(), initiator="продаж"
    )
    assert names(both) == ["Апарт Северный"] and both["total"] == 1
    period = await get(
        date_from=(today - timedelta(days=5)).isoformat(),
        date_to=(today - timedelta(days=5)).isoformat(),
    )
    assert names(period) == ["Апарт Северный", "ЖК Южный"]
    assert names(await get(q="ЧС-", initiator="иванов")) == ["ЖК Восточный", "ЖК Северный"]
    assert names(await get(q="смена фазы")) == ["ЖК Восточный"]  # по основанию
    assert names(await get(q="100%")) == ["ЖК Южный"]  # % — литерал, не шаблон
    assert (await get(q="%"))["total"] == 1
    assert (await get(q="_"))["total"] == 0

    p1 = await get(limit=3, offset=0)
    p2 = await get(limit=3, offset=3)
    assert p1["total"] == p2["total"] == 4
    assert len(p1["items"]) == 3 and len(p2["items"]) == 1
    assert names(p1) + names(p2) == names(page)
    filtered = await get(initiator="иванов", limit=1, offset=1)
    assert filtered["total"] == 2 and names(filtered) == ["ЖК Северный"]

    for bad in ({"limit": 201}, {"limit": 0}, {"offset": -1}, {"date_from": "вчера"}):
        r = await client.get(f"{API}/requests", params=bad)
        assert r.status_code == 422
        assert r.headers["content-type"].startswith("application/problem+json")


async def test_registry_50_requests_fast_without_n_plus_one(
    client: httpx.AsyncClient, seeded_db: None, db: AsyncSession, engine: AsyncEngine
):
    await add_org_import(db, {})
    await login(client, "admin")
    rid = (await client.post(f"{API}/requests", json=body())).json()["id"]
    v1 = (await client.post(f"{API}/requests/{rid}/calculate")).json()
    src = await db.get(CalcVersion, v1["id"])
    assert src is not None
    base = await db.get(Request, rid)
    assert base is not None
    for i in range(49):
        req = Request(
            contour="developer",
            number=f"ЧС-2099-{i + 1:03d}",
            request_date=date.today() - timedelta(days=i),
            initiator=f"Инициатор {i}",
            object_name=f"Объект {i}",
            params={},
            milestones={},
        )
        db.add(req)
        await db.flush()
        for n in (1, 2):
            db.add(
                CalcVersion(
                    contour="developer",
                    request_id=req.id,
                    version_no=n,
                    org_import_id=src.org_import_id,
                    snapshot=src.snapshot,
                    driver_values=src.driver_values,
                    totals=src.totals,
                )
            )
    await db.commit()

    statements: list[str] = []

    def spy(conn: Any, cursor: Any, statement: str, *_: Any) -> None:
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", spy)
    try:
        started = time.perf_counter()
        r = await client.get(f"{API}/requests", params={"limit": 50})
        elapsed = time.perf_counter() - started
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", spy)
    assert r.status_code == 200
    page = r.json()
    assert page["total"] == 50 and len(page["items"]) == 50
    assert elapsed <= 1, elapsed
    assert all(i["versions_count"] >= 1 and i["units_s1"] is not None for i in page["items"])
    registry_sql = [s for s in statements if "FROM requests" in s]
    assert len(registry_sql) <= 2, registry_sql
    print(f"registry_50_ms={elapsed * 1000:.1f}")  # noqa: T201


async def test_stats(client: httpx.AsyncClient, seeded_db: None, db: AsyncSession):
    await login(client, "viewer")
    empty = (await client.get(f"{API}/requests/stats")).json()
    year = datetime.now(MSK).year
    assert empty["year"] == year and empty["requests_in_year"] == 0
    assert empty["total_delta_units"] == 0 and empty["total_delta_fte"] == 0
    # без загрузки оргструктуры факта нет: недоопределены fixed=нет, driver без норматива = да
    assert empty["positions_undefined_norm"] >= 0
    await client.post(f"{API}/auth/logout")

    rid, v1, v2 = await calculated(client, db)
    await client.post(
        f"{API}/requests",
        json=body(request_date=f"{year - 1}-06-01", object_name="Прошлогодний"),
    )
    st = (await client.get(f"{API}/requests/stats")).json()
    assert st["requests_in_year"] == 1  # прошлогодний не считается
    assert st["total_delta_units"] == v2["totals"]["delta_units"]  # только последняя версия
    assert abs(num(st["total_delta_fte"]) - num(v2["totals"]["delta_fte"])) < 1e-6
    last = (await client.get(f"{API}/requests/stats", params={"year": year - 1})).json()
    assert last["year"] == year - 1 and last["requests_in_year"] == 1
    assert last["total_delta_units"] == 0

    # число неопределённых нормативов совпадает со справочником структуры
    tree = (await client.get(f"{API}/structure/tree")).json()
    undefined = 0
    for bu in tree:
        for sub in bu["subdivisions"]:
            undefined += sum(
                1 for p in sub["positions"] if p["is_active"] and p["norm_status"] == "undefined"
            )
    assert st["positions_undefined_norm"] == undefined
    assert (await client.get(f"{API}/requests/stats", params={"year": "x"})).status_code == 422


# ---------- срезы ----------


async def test_bu_slice_matches_golden_case_01(
    client: httpx.AsyncClient, seeded_db: None, db: AsyncSession
):
    case = case_01()
    await add_org_import(db, case_facts(case))
    await login(client, "admin")
    for code, value in case["portfolio_params"].items():
        if value is not None:
            await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
    rid = (await client.post(f"{API}/requests", json=body(case["object_params"]))).json()["id"]
    v = (await client.post(f"{API}/requests/{rid}/calculate")).json()

    rows = (await client.get(f"{API}/versions/{v['id']}/results", params={"group_by": "bu"})).json()
    got = {r["business_unit"]: r for r in rows}
    expected = {k: e for k, e in case["expected"]["by_business_unit"].items() if k != "ИТОГО"}
    assert set(got) == set(expected)
    for name, e in expected.items():
        for field in ("fact", "units_s0", "units_s1", "delta_units"):
            assert got[name][field] == e[field], (name, field)
        assert abs(num(got[name]["delta_fte"]) - num(e["delta_fte"])) < 1e-6, name
        assert got[name]["subdivision"] is None
    itogo = case["expected"]["by_business_unit"]["ИТОГО"]
    assert sum(r["units_s1"] for r in rows) == itogo["units_s1"]
    assert abs(sum(num(r["delta_fte"]) for r in rows) - num(itogo["delta_fte"])) < Decimal("1e-6")


# ---------- сравнение ----------

ZERO_SIDE = {"fact", "units_s0", "units_s1", "delta_units", "fte_s0", "fte_s1", "delta_fte"}


async def test_compare_versions_only_gip_changes(
    client: httpx.AsyncClient, seeded_db: None, db: AsyncSession
):
    rid, v1, v2 = await calculated(client, db)
    r = await client.get(
        f"{API}/compare", params={"left": v1["id"], "right": v2["id"], "group_by": "position"}
    )
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["left"] == {
        "version_id": v1["id"],
        "request_number": data["left"]["request_number"],
        "version_no": 1,
        "object_name": "ЖК Тестовый",
    }
    assert data["right"]["version_no"] == 2 and data["right"]["version_id"] == v2["id"]
    assert len(data["rows"]) == len(case_01()["expected"]["positions"])
    assert {r["presence"] for r in data["rows"]} == {"both"}

    changed = [
        r
        for r in data["rows"]
        if any(num(v) != 0 for v in r["diff"].values())
        or any(r["left"][k] != r["right"][k] for k in ZERO_SIDE)
    ]
    assert [r["key"] for r in changed] == [GIP], [(r["key"], r["diff"]) for r in changed]
    gip = changed[0]
    assert set(gip["diff"]) == {"units_s1", "delta_units", "fte_s1", "delta_fte"}
    assert gip["position"] == "Главный инженер проекта"
    assert num(gip["diff"]["fte_s1"]) == num(gip["right"]["fte_s1"]) - num(gip["left"]["fte_s1"])
    assert num(gip["diff"]["fte_s1"]) < 0

    tot = data["totals"]
    assert tot["diff"] == {k: gip["diff"][k] for k in tot["diff"]}  # итоги меняются на ту же дельту
    assert tot["left"]["units_s1"] == v1["totals"]["units_s1"]
    assert tot["right"]["units_s1"] == v2["totals"]["units_s1"]

    # свод по БЮ и подразделению: тот же результат, изменение только в одной строке
    for group in ("bu", "subdivision"):
        d = (
            await client.get(
                f"{API}/compare", params={"left": v1["id"], "right": v2["id"], "group_by": group}
            )
        ).json()
        moved = [r for r in d["rows"] if any(num(v) != 0 for v in r["diff"].values())]
        assert len(moved) == 1 and moved[0]["business_unit"] == "Проектировщики"
        assert (moved[0]["subdivision"] is None) == (group == "bu")
        assert moved[0]["position"] is None
        assert d["totals"]["diff"] == data["totals"]["diff"]

    swapped = (
        await client.get(f"{API}/compare", params={"left": v2["id"], "right": v1["id"]})
    ).json()
    assert num(swapped["totals"]["diff"]["fte_s1"]) == -num(tot["diff"]["fte_s1"])


async def test_compare_left_only_right_only_and_errors(
    client: httpx.AsyncClient, seeded_db: None, db: AsyncSession
):
    case = case_01()
    await add_org_import(db, case_facts(case))
    await login(client, "admin")
    rid = (await client.post(f"{API}/requests", json=body(case["object_params"]))).json()["id"]
    v1 = (await client.post(f"{API}/requests/{rid}/calculate")).json()
    r = await client.patch(f"{API}/positions/{GIP}", json={"is_active": False})
    assert r.status_code == 200, r.text
    rid2 = (await client.post(f"{API}/requests", json=body(case["object_params"]))).json()["id"]
    v2 = (await client.post(f"{API}/requests/{rid2}/calculate")).json()

    d = (await client.get(f"{API}/compare", params={"left": v1["id"], "right": v2["id"]})).json()
    assert d["left"]["request_number"] != d["right"]["request_number"]  # версии разных запросов
    only = [r for r in d["rows"] if r["presence"] != "both"]
    assert [(r["key"], r["presence"]) for r in only] == [(GIP, "left_only")]
    row = only[0]
    assert row["right"] is None and row["left"]["fact"] == 8
    assert row["diff"]["units_s1"] == -row["left"]["units_s1"]
    assert num(row["diff"]["fte_s1"]) == -num(row["left"]["fte_s1"])

    d2 = (await client.get(f"{API}/compare", params={"left": v2["id"], "right": v1["id"]})).json()
    only2 = [r for r in d2["rows"] if r["presence"] != "both"]
    assert [(r["key"], r["presence"]) for r in only2] == [(GIP, "right_only")]
    assert only2[0]["left"] is None
    assert only2[0]["diff"]["units_s1"] == only2[0]["right"]["units_s1"]
    assert d2["rows"][-1]["key"] == GIP  # «только справа» — в конце

    for params in (
        {"left": v1["id"], "right": 99999},
        {"left": 99999, "right": v1["id"]},
    ):
        resp = await client.get(f"{API}/compare", params=params)
        assert resp.status_code == 404
        assert resp.headers["content-type"].startswith("application/problem+json")
    bad = await client.get(
        f"{API}/compare", params={"left": v1["id"], "right": v2["id"], "group_by": "x"}
    )
    assert bad.status_code == 422
    assert (await client.get(f"{API}/compare", params={"left": v1["id"]})).status_code == 422


# ---------- экспорт ----------


def open_xlsx(content: bytes) -> Any:
    return load_workbook(io.BytesIO(content))  # не read_only


def raw_parts(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        assert not any("vba" in n.lower() for n in z.namelist())
        return "".join(z.read(n).decode("utf-8", "ignore") for n in z.namelist())


def check_headers(resp: httpx.Response, ascii_name: str, utf_name: str) -> None:
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"] == XLSX_MIME
    cd = resp.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert f'filename="{ascii_name}"' in cd
    from urllib.parse import quote

    assert f"filename*=UTF-8''{quote(utf_name, safe='')}" in cd
    cd.encode("ascii")  # заголовок целиком ASCII


async def test_export_version_registry_compare(
    client: httpx.AsyncClient, seeded_db: None, db: AsyncSession
):
    rid, v1, v2 = await calculated(client, db)
    number = (await client.get(f"{API}/requests/{rid}")).json()["number"]
    ascii_number = number.replace("ЧС", "ChS")

    # выгрузка версии
    resp = await client.get(f"{API}/versions/{v1['id']}/export/xlsx")
    check_headers(resp, f"{ascii_number}_v1.xlsx", f"{number}_v1.xlsx")
    wb = open_xlsx(resp.content)
    assert wb.sheetnames == ["По должностям", "По подразделениям", "По БЮ", "Параметры запроса"]
    heads = {
        "По должностям": ("Бизнес-юнит", "Подразделение", "Отдел", "Блок", "Должность"),
        "По подразделениям": ("Бизнес-юнит", "Подразделение", "Факт"),
        "По БЮ": ("Бизнес-юнит", "Факт", "Шт. ед. S0"),
        "Параметры запроса": ("Параметр", "Значение", "Ед. изм."),
    }
    for title, head in heads.items():
        ws = wb[title]
        assert ws.freeze_panes == "A2"
        assert tuple(c.value for c in ws[1][: len(head)]) == head
        assert ws["A1"].font.name == "Arial" and ws["A1"].font.b
        assert ws["A1"].fill.start_color.rgb.endswith("D9D9D9")
        assert ws.column_dimensions["A"].width > 10
    pos_ws = wb["По должностям"]
    exp = case_01()["expected"]["positions"]
    assert pos_ws.max_row == len(exp) + 2  # шапка + строки + ИТОГО
    assert pos_ws.cell(row=pos_ws.max_row, column=1).value == "ИТОГО"
    bu_ws = wb["По БЮ"]
    assert bu_ws.cell(row=bu_ws.max_row, column=4).value == v1["totals"]["units_s1"]
    assert bu_ws["B2"].number_format == "#,##0" and bu_ws["F2"].number_format == "#,##0.000"
    params_ws = wb["Параметры запроса"]
    values = {row[0].value: row[1].value for row in params_ws.iter_rows(min_row=2)}
    assert values["Номер запроса"] == number and values["Версия расчёта"] == 1
    assert values["Объект"] == "ЖК Тестовый"
    parts = raw_parts(resp.content)
    assert FIO not in parts and "Синт-Сотрудник" not in parts
    assert "<f>" not in parts  # формул нет вовсе

    # реестр
    resp = await client.get(f"{API}/requests/export/xlsx", params={"object": "тестов"})
    today = datetime.now(MSK).date().isoformat()
    check_headers(
        resp,
        f"Reestr_zaprosov_{today}.xlsx",
        f"Реестр_запросов_{today}.xlsx",
    )
    ws = open_xlsx(resp.content).active
    assert ws.freeze_panes == "A2" and ws["A1"].value == "Номер" and ws["A1"].font.name == "Arial"
    assert ws["A2"].value == number and ws.max_row == 2
    assert ws["J2"].value == v2["totals"]["delta_units"]
    empty = await client.get(f"{API}/requests/export/xlsx", params={"object": "нет-такого"})
    assert open_xlsx(empty.content).active.max_row == 1  # только шапка
    assert FIO not in raw_parts(resp.content)

    # сравнение
    resp = await client.get(
        f"{API}/compare/export/xlsx",
        params={"left": v1["id"], "right": v2["id"], "group_by": "position"},
    )
    check_headers(
        resp,
        f"Sravnenie_{ascii_number}_v1_{ascii_number}_v2.xlsx",
        f"Сравнение_{number}_v1_{number}_v2.xlsx",
    )
    ws = open_xlsx(resp.content).active
    assert ws.title == "Сравнение" and ws.freeze_panes == "A2"
    assert [c.value for c in ws[1][:5]] == [
        "Бизнес-юнит", "Подразделение", "Должность", "Наличие", f"Факт · {number}_v1",
    ]  # fmt: skip
    assert ws.max_row == len(exp) + 2
    assert FIO not in raw_parts(resp.content)
    for url in (
        f"{API}/versions/99999/export/xlsx",
        f"{API}/compare/export/xlsx?left=1&right=99999",
    ):
        r404 = await client.get(url)
        assert r404.status_code == 404
        assert r404.headers["content-type"].startswith("application/problem+json")


async def test_export_escapes_formula_injection(client: httpx.AsyncClient, seeded_db: None):
    await login(client, "admin")
    evil = {
        '=HYPERLINK("http://evil","x")': "=1+1",
        "+SUM(A1)": "-2",
        "@cmd": "\t=x",
    }
    for i, (obj, ini) in enumerate(evil.items()):
        r = await client.post(
            f"{API}/requests",
            json=body(object_name=obj, initiator=ini, basis="=cmd|' /C calc'!A0"),
        )
        assert r.status_code == 201, (i, r.text)
    resp = await client.get(f"{API}/requests/export/xlsx")
    assert resp.status_code == 200
    ws = open_xlsx(resp.content).active
    seen = {(ws.cell(row=r, column=3).value, ws.cell(row=r, column=4).value) for r in range(2, 5)}
    assert seen == set(evil.items())
    for r in range(2, 5):
        for col in (3, 4):
            cell = ws.cell(row=r, column=col)
            assert cell.data_type == "s" and cell.quotePrefix
    parts = raw_parts(resp.content)
    assert "<f>" not in parts and "<f " not in parts


async def test_export_read_access_and_auth(client: httpx.AsyncClient, seeded_db: None):
    assert (await client.get(f"{API}/requests/export/xlsx")).status_code == 401
    assert (await client.get(f"{API}/requests/stats")).status_code == 401
    assert (await client.get(f"{API}/compare?left=1&right=2")).status_code == 401
    await login(client, "viewer")
    assert (await client.get(f"{API}/requests/export/xlsx")).status_code == 200
    latest = (await client.get(f"{API}/requests")).json()
    assert latest == {"items": [], "total": 0}
