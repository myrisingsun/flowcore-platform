import asyncio
import json
import re
import time
from datetime import datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CalcVersion, OrgImport, OrgRow, Request
from app.services.requests import MSK
from app.services.seed import load_seed
from tests.api.conftest import PASSWORD
from tests.conftest import SEED_DIR
from tests.golden.loader import GOLDEN_DIR, load_case

API = "/api/v1"
FIO = "Синт-Сотрудник "
YEAR = datetime.now(MSK).year


async def login(client: httpx.AsyncClient, role: str) -> None:
    r = await client.post(f"{API}/auth/login", json={"login": role, "password": PASSWORD})
    assert r.status_code == 200


@pytest.fixture
async def seeded(db: AsyncSession, users: dict[str, str]) -> None:
    await load_seed(db, SEED_DIR)


def body(params: dict[str, Any] | None = None, **kw: Any) -> dict[str, Any]:
    return {
        "request_date": "2026-09-29",
        "initiator": "Синтетический инициатор",
        "basis": "Решение по объекту",
        "object_name": "ЖК Тестовый",
        "object_type": "жилой",
        "params": params if params is not None else {},
        "milestones": {"start": "2027-01-01"},
        "special_conditions": None,
    } | kw


async def add_org_import(db: AsyncSession, facts: dict[str, int]) -> int:
    """Синтетическая загрузка оргструктуры: n строк на ключ должности, ФИО вымышленные."""
    imp = OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=sum(facts.values()))
    db.add(imp)
    await db.flush()
    n = 0
    for key, count in facts.items():
        dep, block, pos = key.split("|")
        for _ in range(count):
            n += 1
            db.add(
                OrgRow(
                    import_id=imp.id,
                    row_no=n,
                    department=dep,
                    block=block or None,
                    position_raw=pos,
                    position_norm=pos,
                    key=key,
                    fio=f"{FIO}{n:03d}",
                )
            )
    await db.commit()
    return imp.id


def case_01() -> dict[str, Any]:
    return load_case(GOLDEN_DIR / "case_01_all_phases.json")


def case_facts(case: dict[str, Any]) -> dict[str, int]:
    return {p["key"]: int(p["fact"]) for p in case["expected"]["positions"] if p["fact"]}


def num(x: Any) -> Decimal:
    return Decimal(str(x))


# ---------- CRUD, нумерация, копия ----------


async def test_params_schema_is_seed_file(client: httpx.AsyncClient, seeded: None):
    await login(client, "viewer")
    r = await client.get(f"{API}/params/schema")
    assert r.status_code == 200
    assert r.json() == json.loads((SEED_DIR / "params.json").read_text(encoding="utf-8"))


async def test_numbering_sequential_per_year(client: httpx.AsyncClient, seeded: None):
    await login(client, "calc_user")
    numbers = [
        (await client.post(f"{API}/requests", json=body())).json()["number"] for _ in range(3)
    ]
    assert numbers == [f"ЧС-{YEAR}-00{i}" for i in (1, 2, 3)]


async def test_numbering_continues_after_gap_and_widens(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await login(client, "admin")
    r = await client.post(f"{API}/requests", json=body())
    req = await db.get(Request, r.json()["id"])
    assert req is not None
    req.number = f"ЧС-{YEAR}-999"
    await db.commit()
    r2 = await client.post(f"{API}/requests", json=body())
    assert r2.json()["number"] == f"ЧС-{YEAR}-1000"
    other = await db.get(Request, r.json()["id"])
    assert other is not None
    other.number = f"ЧС-{YEAR - 1}-042"  # другой год не влияет на нумерацию текущего
    await db.commit()
    r3 = await client.post(f"{API}/requests", json=body())
    assert r3.json()["number"] == f"ЧС-{YEAR}-1001"


async def test_numbering_no_races(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    rs = await asyncio.gather(*(client.post(f"{API}/requests", json=body()) for _ in range(6)))
    assert all(r.status_code == 201 for r in rs)
    numbers = sorted(r.json()["number"] for r in rs)
    assert numbers == [f"ЧС-{YEAR}-{i:03d}" for i in range(1, 7)]


async def test_get_put_list_and_copy(client: httpx.AsyncClient, seeded: None):
    await login(client, "calc_user")
    params = {"P01": 3, "P10": "бизнес"}
    created = (await client.post(f"{API}/requests", json=body(params))).json()
    assert created["created_by"] == "calc_user" and created["warnings"] == []
    assert re.fullmatch(r"ЧС-\d{4}-\d{3}", created["number"])

    got = await client.get(f"{API}/requests/{created['id']}")
    assert got.json()["params"] == params

    upd = await client.put(
        f"{API}/requests/{created['id']}", json=body({"P01": 5}, object_name="ЖК Новый")
    )
    assert upd.status_code == 200
    assert upd.json()["object_name"] == "ЖК Новый" and upd.json()["number"] == created["number"]

    copy = await client.post(f"{API}/requests/{created['id']}/copy")
    assert copy.status_code == 201
    c = copy.json()
    assert c["id"] != created["id"] and c["number"] != created["number"]
    assert c["copied_from_id"] == created["id"]
    assert c["params"] == {"P01": 5} and c["object_name"] == "ЖК Новый"

    page = (await client.get(f"{API}/requests")).json()
    lst = page["items"]
    assert page["total"] == 2
    assert [i["id"] for i in lst] == [c["id"], created["id"]]
    assert lst[0]["version_no"] is None and lst[0]["units_s1"] is None
    assert lst[0]["versions_count"] == 0
    assert (await client.get(f"{API}/requests/9999")).status_code == 404


async def test_invalid_params_rejected_but_warnings_saved(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    bad = await client.post(f"{API}/requests", json=body({"P10": "люкс", "P01": "abc"}))
    assert bad.status_code == 422
    assert bad.headers["content-type"].startswith("application/problem+json")
    assert {e["field"] for e in bad.json()["errors"]} == {"P10", "P01"}

    warn = await client.post(
        f"{API}/requests", json=body({"P03": 100, "P04": 80, "P05": 40, "P06": 10, "P07": 4})
    )
    assert warn.status_code == 201  # предупреждения не блокируют сохранение
    codes = {w["code"]: w for w in warn.json()["warnings"]}
    assert set(codes) == {"P04+P05<=P03", "P07+P08+P09==P06"}
    assert codes["P04+P05<=P03"]["fields"] == ["P04", "P05", "P03"]


async def test_viewer_reads_but_cannot_write(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    rid = (await client.post(f"{API}/requests", json=body())).json()["id"]
    await client.post(f"{API}/auth/logout")
    await login(client, "viewer")
    assert (await client.get(f"{API}/requests")).status_code == 200
    assert (await client.get(f"{API}/requests/{rid}")).status_code == 200
    assert (await client.post(f"{API}/requests", json=body())).status_code == 403
    assert (await client.put(f"{API}/requests/{rid}", json=body())).status_code == 403
    assert (await client.post(f"{API}/requests/{rid}/copy")).status_code == 403
    denied = await client.post(f"{API}/requests/{rid}/calculate")
    assert denied.status_code == 403
    assert denied.headers["content-type"].startswith("application/problem+json")


async def test_unauthenticated_is_401(client: httpx.AsyncClient, seeded: None):
    assert (await client.get(f"{API}/requests")).status_code == 401
    assert (await client.get(f"{API}/params/schema")).status_code == 401


# ---------- расчёт ----------


async def test_calculate_blocked_by_warnings(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await add_org_import(db, {})
    await login(client, "calc_user")
    rid = (await client.post(f"{API}/requests", json=body({"P03": 10, "P04": 20}))).json()["id"]
    r = await client.post(f"{API}/requests/{rid}/calculate")
    assert r.status_code == 422
    assert r.headers["content-type"].startswith("application/problem+json")
    data = r.json()
    assert {"P04", "P03"} <= {e["field"] for e in data["errors"]}
    assert data["warnings"][0]["code"] == "P04+P05<=P03"
    assert (await client.get(f"{API}/requests/{rid}/versions")).json() == []


async def test_calculate_without_org_import_is_409(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    rid = (await client.post(f"{API}/requests", json=body())).json()["id"]
    r = await client.post(f"{API}/requests/{rid}/calculate")
    assert r.status_code == 409
    assert "оргструктур" in r.json()["detail"]


async def test_case_01_via_api_and_snapshot_immutability(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    case = case_01()
    exp = case["expected"]
    import_id = await add_org_import(db, case_facts(case))

    await login(client, "admin")
    # портфельные параметры эталона: в seed G03 не задан (остальные G совпадают с эталоном)
    for code, value in case["portfolio_params"].items():
        if value is not None:
            r = await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
            assert r.status_code == 200, r.text

    rid = (await client.post(f"{API}/requests", json=body(case["object_params"]))).json()["id"]
    started = time.perf_counter()
    r = await client.post(f"{API}/requests/{rid}/calculate")
    elapsed = time.perf_counter() - started
    assert r.status_code == 201, r.text
    assert elapsed <= 3
    v1 = r.json()
    assert v1["version_no"] == 1 and v1["calculated_by"] == "admin"
    assert v1["org_import_id"] == import_id
    t = v1["totals"]
    assert (t["fact"], t["units_s0"], t["units_s1"], t["delta_units"]) == (368, 368, 378, 10)
    assert abs(num(t["delta_fte"]) - num(exp["by_business_unit"]["ИТОГО"]["delta_fte"])) < 1e-6
    by_bu = {b["name"]: b for b in v1["by_business_unit"]}
    assert {n: b["delta_units"] for n, b in by_bu.items() if b["delta_units"]} == {
        "Клиентский сервис": 7,
        "Проектировщики": 2,
        "Управление и бэк-офис": 1,
    }
    for name, e in exp["by_business_unit"].items():
        if name != "ИТОГО":
            assert by_bu[name]["units_s1"] == e["units_s1"]
            assert by_bu[name]["fact"] == e["fact"]

    # результаты по должностям совпадают с эталоном
    pos = (await client.get(f"{API}/versions/{v1['id']}/results?group_by=position")).json()
    assert len(pos) == len(exp["positions"])
    by_key = {p["position_key"]: p for p in pos}
    for e in exp["positions"]:
        got = by_key[e["key"]]
        assert (got["units_s0"], got["units_s1"], got["fact"]) == (
            e["units_s0"],
            e["units_s1"],
            e["fact"],
        ), e["key"]
        assert abs(num(got["fte_s1"]) - num(e["fte_s1"])) < 1e-6, e["key"]

    # своды: по БЮ и по подразделениям дают те же итоги
    bu = (await client.get(f"{API}/versions/{v1['id']}/results?group_by=bu")).json()
    assert sum(g["units_s1"] for g in bu) == 378 and all(g["subdivision"] is None for g in bu)
    sub = (await client.get(f"{API}/versions/{v1['id']}/results?group_by=subdivision")).json()
    assert sum(g["delta_units"] for g in sub) == 10 and all(g["subdivision"] for g in sub)
    assert (await client.get(f"{API}/versions/{v1['id']}/results?group_by=zzz")).status_code == 422

    # изменение норматива после расчёта не меняет версию 1; пересчёт даёт версию 2
    target = next(
        p for p in exp["positions"] if p["norm_status"] == "Ввод" and p["delta_units"] > 0
    )
    norm = num(target["norm_applied"])
    r = await client.patch(
        f"{API}/positions/{target['key']}", json={"norm_input": float(norm * 10)}
    )
    assert r.status_code == 200, r.text
    assert (await client.get(f"{API}/versions/{v1['id']}")).json() == v1
    pos_again = (await client.get(f"{API}/versions/{v1['id']}/results")).json()
    assert pos_again == pos
    snap = (
        await db.execute(select(CalcVersion.snapshot).where(CalcVersion.id == v1["id"]))
    ).scalar_one()
    snap_pos = next(p for p in snap["positions"] if p["key"] == target["key"])
    assert Decimal(snap_pos["norm_input"]) == norm

    v2 = (await client.post(f"{API}/requests/{rid}/calculate")).json()
    assert v2["version_no"] == 2 and v2["id"] != v1["id"]
    assert v2["totals"]["units_s1"] < 378
    versions = (await client.get(f"{API}/requests/{rid}/versions")).json()
    assert [v["version_no"] for v in versions] == [2, 1]
    assert versions[1] == v1

    lst = (await client.get(f"{API}/requests")).json()["items"]
    assert lst[0]["version_no"] == 2 and lst[0]["units_s1"] == v2["totals"]["units_s1"]
    assert lst[0]["versions_count"] == 2 and lst[0]["latest_version_id"] == v2["id"]

    # ФИО из оргструктуры нигде не попадают в ответы
    for resp in (r, await client.get(f"{API}/versions/{v1['id']}/results")):
        assert FIO not in resp.text
    assert FIO not in json.dumps(v1) + json.dumps(v2) + json.dumps(snap)


async def test_versions_are_immutable_in_db(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    await add_org_import(db, {})
    await login(client, "admin")
    rid = (await client.post(f"{API}/requests", json=body())).json()["id"]
    v = (await client.post(f"{API}/requests/{rid}/calculate")).json()
    with pytest.raises(DBAPIError):
        await db.execute(text("UPDATE calc_versions SET version_no = 9"))
    await db.rollback()
    with pytest.raises(DBAPIError):
        await db.execute(text("DELETE FROM calc_results WHERE version_id = :v"), {"v": v["id"]})
    await db.rollback()
