import json
import logging
import time
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import literal, select, union_all, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CalcResultRow, CalcVersion, OrgImport, OrgRow, Request
from app.domain.process_roles import is_vacant
from app.services import orgchart_cache
from app.services.orgchart import _block_key, vacant_sql
from app.services.seed import load_seed
from tests.api.test_org_matrix import matrix_xlsx
from tests.api.test_reference import FIO_MARK, XLSX, make_org_xlsx
from tests.api.test_requests import (
    add_org_import,
    body,
    case_01,
    case_facts,
    login,
)
from tests.conftest import SEED_DIR
from tests.unit.test_process_roles import NOT_VACANT, VACANT

API = "/api/v1"
FIO = "Синт-Сотрудник "  # синтетический маркер ФИО
# синтетические контакты (ADR-16): synt-NNN@example.invalid, +7 000 000-00-NN
MAIL = "@example.invalid"
PHONE = "+7 000 000-00-"


@pytest.fixture(autouse=True)
def _clean_cache() -> Iterator[None]:
    orgchart_cache.invalidate_cache()
    yield
    orgchart_cache.invalidate_cache()


@pytest.fixture
async def seeded(db: AsyncSession, users: dict[str, str]) -> None:
    await load_seed(db, SEED_DIR)


async def add_rows(db: AsyncSession, rows: list[tuple[str, str, int | None, str]]) -> int:
    """Синтетическая загрузка: (департамент, блок, уровень, должность); ФИО вымышленные."""
    imp = OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=len(rows))
    db.add(imp)
    await db.flush()
    for n, (dep, block, level, pos) in enumerate(rows, start=1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=dep,
                block=block or None,
                level=level,
                position_raw=pos,
                position_norm=pos,
                key=f"{dep}|{block}|{pos}",
                fio=f"{FIO}{n:03d}",
                manager_fio=f"Синт-Руководитель {n:03d}",
                email=f"synt-{n:03d}{MAIL}",
                phone=f"{PHONE}{n % 100:02d}",
            )
        )
    await db.commit()
    return imp.id


ROWS: list[tuple[str, str, int | None, str]] = [
    ("Деп А", "", 1, "Директор департамента А"),
    ("Деп А", "Блок 1", 3, "Специалист"),
    ("Деп А", "Блок 1", 2, "Начальник блока"),
    ("Деп А", "Блок 1", 2, "Заместитель"),
    ("Деп А", "Блок 1", None, "Стажёр"),
    ("Деп А", "Блок 1", 3, "Специалист"),
    ("Деп Б", "Блок 2", 4, "Аналитик"),
]


async def get(client: httpx.AsyncClient, **params: Any) -> httpx.Response:
    q = {k: str(v).lower() if isinstance(v, bool) else v for k, v in params.items()}
    return await client.get(f"{API}/orgchart", params=q)


def units(node: dict[str, Any]) -> tuple[Any, Any, Any]:
    return node["units_s0"], node["units_s1"], node["delta_units"]


async def test_tree_structure_head_and_empty_block(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    imp_id = await add_rows(db, ROWS)
    await login(client, "viewer")
    r = await get(client)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["import"]["id"] == imp_id and data["import"]["file_name"] == "synthetic.xlsx"
    assert data["with_names"] is False and data["overlay"] is None
    root = data["root"]
    assert root["name"] == "Акционер / руководство" and root["total_fact"] == len(ROWS)
    assert units(root) == (None, None, None)
    assert [d["name"] for d in root["departments"]] == ["Деп А", "Деп Б"]
    dep_a = root["departments"][0]
    assert [b["name"] for b in dep_a["blocks"]] == ["Руководство департамента", "Блок 1"]
    empty, blk = dep_a["blocks"]
    assert empty["head"] == {
        "key": "Деп А||Директор департамента А",
        "keys": ["Деп А||Директор департамента А"],
        "position": "Директор департамента А",
        "level": 1,
        "vacant": False,
    }
    assert blk["headcount"] == 5 and dep_a["total_fact"] == 6
    # руководитель блока — наименьший уровень; при равенстве — по порядку строк
    assert blk["head"] == {
        "key": "Деп А|Блок 1|Начальник блока",
        "keys": ["Деп А|Блок 1|Начальник блока"],
        "position": "Начальник блока",
        "level": 2,
        "vacant": False,
    }
    assert [(p["position"], p["fact"]) for p in blk["positions"]] == [
        ("Специалист", 2),
        ("Начальник блока", 1),
        ("Заместитель", 1),
        ("Стажёр", 1),
    ]
    assert all(units(p) == (None, None, None) for p in blk["positions"])
    assert all(p["keys"] == [p["key"]] for p in blk["positions"])
    # сумма по блокам = число строк загрузки
    total = sum(b["headcount"] for d in root["departments"] for b in d["blocks"])
    assert total == len(ROWS)


async def test_default_import_is_latest_and_404s(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await login(client, "viewer")
    r = await get(client)
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/problem+json")
    first = await add_rows(db, ROWS)
    second = await add_rows(db, ROWS[:3])
    assert (await get(client)).json()["root"]["total_fact"] == 3
    assert (await get(client, import_id=first)).json()["root"]["total_fact"] == len(ROWS)
    assert (await get(client, import_id=second)).status_code == 200
    assert (await get(client, import_id=9999)).status_code == 404
    assert (await get(client, overlay_version_id=9999)).status_code == 404
    assert (await get(client, department="Нет такого")).status_code == 404


LEAD = "Руководство департамента"
MERGE_ROWS: list[tuple[str, str, int | None, str]] = [
    ("Деп В", "", 2, "Заместитель директора"),
    ("Деп В", "Блок 3", 3, "Инженер"),
    ("Деп В", LEAD, 1, "Директор департамента В"),
    ("Деп В", LEAD, 3, "Помощник директора"),
    ("Деп В", "", 4, "Секретарь"),
]


async def test_empty_and_literal_lead_block_merged(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    imp_id = await add_rows(db, MERGE_ROWS)
    # пустой блок бывает и NULL, и '' — один ключ
    await db.execute(
        update(OrgRow).where(OrgRow.import_id == imp_id, OrgRow.row_no == 5).values(block="")
    )
    await db.commit()
    await login(client, "viewer")
    for params in ({}, {"department": "Деп В"}, {"with_names": True}):
        r = await get(client, **params)
        assert r.status_code == 200, r.text
        dep = r.json()["root"]["departments"][0]
        assert [(b["id"], b["name"]) for b in dep["blocks"]] == [("", LEAD), ("Блок 3", "Блок 3")]
        lead = dep["blocks"][0]
        # позиции и численность суммируются, руководитель — наименьший уровень из обоих
        assert lead["headcount"] == 4 and dep["total_fact"] == 5
        assert sorted(p["position"] for p in lead["positions"]) == [
            "Директор департамента В",
            "Заместитель директора",
            "Помощник директора",
            "Секретарь",
        ]
        assert lead["head"]["position"] == "Директор департамента В"
        assert lead["head"]["level"] == 1
        if params.get("with_names"):
            assert lead["head"]["fio"] == f"{FIO}003"
            fios = [e["fio"] for p in lead["positions"] for e in p["employees"]]
            assert sorted(fios) == [f"{FIO}{n:03d}" for n in (1, 3, 4, 5)]


SAME_ROWS: list[tuple[str, str, int | None, str]] = [
    ("Деп Г", "", 1, "Директор департамента Г"),
    ("Деп Г", LEAD, 3, "Помощник директора"),
    ("Деп Г", "", 3, "Помощник директора"),
    ("Деп Г", "Блок 4", 3, "Инженер"),
]


async def add_overlay(db: AsyncSession, units: dict[str, tuple[str, str, int, int]]) -> int:
    """Синтетическая версия расчёта: ключ -> (блок, должность, units_s0, units_s1)."""
    req = Request(
        contour="developer",
        number="ЧС-2026-900",
        request_date=date(2026, 1, 1),
        initiator="Синт-Инициатор",
        object_name="Синт-объект",
    )
    db.add(req)
    await db.flush()
    ver = CalcVersion(
        contour="developer",
        request_id=req.id,
        version_no=1,
        snapshot={},
        driver_values={},
        totals={},
    )
    db.add(ver)
    await db.flush()
    zero = Decimal(0)
    for key, (block, position, s0, s1) in units.items():
        db.add(
            CalcResultRow(
                version_id=ver.id,
                position_key=key,
                business_unit="БЮ",
                subdivision="Подразделение",
                department="Деп Г",
                block=block,
                position=position,
                fact=s0,
                norm_status="ok",
                fte_s0=zero,
                fte_s1=zero,
                units_s0=s0,
                units_s1=s1,
                delta_units=s1 - s0,
                delta_fte=zero,
            )
        )
    await db.commit()
    return ver.id


async def test_merged_lead_block_same_position_one_row(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    """Одна должность в пустом и буквальном «Руководстве департамента» — одна строка:
    факт, сотрудники и численность расчёта суммируются, ключ — первый по файлу."""
    await add_rows(db, SAME_ROWS)
    lit, empty = f"Деп Г|{LEAD}|Помощник директора", "Деп Г||Помощник директора"
    ver_id = await add_overlay(
        db,
        {
            lit: (LEAD, "Помощник директора", 1, 2),
            empty: ("", "Помощник директора", 1, 1),
            "Деп Г||Аналитик": ("", "Аналитик", 0, 1),  # только в расчёте
        },
    )
    await login(client, "viewer")
    for params in ({}, {"with_names": True}, {"overlay_version_id": ver_id, "with_names": True}):
        r = await get(client, department="Деп Г", **params)
        assert r.status_code == 200, r.text
        lead = r.json()["root"]["departments"][0]["blocks"][0]
        assert lead["name"] == LEAD and lead["headcount"] == 3
        names = [p["position"] for p in lead["positions"]]
        assert len(names) == len(set(names)), names
        helper = next(p for p in lead["positions"] if p["position"] == "Помощник директора")
        assert helper["key"] == lit and helper["fact"] == 2
        assert helper["keys"] == [lit, empty]  # все ключи слитых строк, первый — key
        if params.get("with_names"):
            assert [e["fio"] for e in helper["employees"]] == [f"{FIO}002", f"{FIO}003"]
        if "overlay_version_id" in params:
            assert units(helper) == (2, 3, 1)
            assert names == ["Директор департамента Г", "Помощник директора", "Аналитик"]
            assert units(lead) == (2, 4, 2)
            assert units(r.json()["root"]) == (2, 4, 2)
        else:
            assert units(helper) == (None, None, None)


HEAD_ROWS: list[tuple[str, str, int | None, str]] = [
    ("Деп Д", LEAD, 1, "Директор департамента Д"),
    ("Деп Д", "", 1, "Директор департамента Д"),
    ("Деп Д", "", 2, "Заместитель директора"),
]


async def test_merged_head_has_all_keys(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    """Руководитель слитого «Руководства департамента» — все ключи его должности: кнопка
    руководителя открывает окно должности по обоим ключам."""
    await add_rows(db, HEAD_ROWS)
    lit, empty = f"Деп Д|{LEAD}|Директор департамента Д", "Деп Д||Директор департамента Д"
    await login(client, "viewer")
    for params in ({}, {"with_names": True}):
        r = await get(client, department="Деп Д", **params)
        assert r.status_code == 200, r.text
        lead = r.json()["root"]["departments"][0]["blocks"][0]
        assert lead["head"]["key"] == lit and lead["head"]["keys"] == [lit, empty]
        director = next(p for p in lead["positions"] if p["key"] == lit)
        assert director["keys"] == lead["head"]["keys"]


async def test_block_ids_unique(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await add_rows(db, ROWS + MERGE_ROWS)
    await login(client, "viewer")
    root = (await get(client)).json()["root"]
    for dep in root["departments"]:
        ids = [b["id"] for b in dep["blocks"]]
        names = [b["name"] for b in dep["blocks"]]
        assert len(set(ids)) == len(ids) and len(set(names)) == len(names), dep["name"]
    assert [b["id"] for b in root["departments"][0]["blocks"]] == ["", "Блок 1"]
    # id стабилен: тот же при фильтре по департаменту
    one = (await get(client, department="Деп В")).json()["root"]["departments"][0]
    assert [b["id"] for b in one["blocks"]] == [b["id"] for b in root["departments"][2]["blocks"]]


def test_block_key_normalizes_empty() -> None:
    assert _block_key(None) == _block_key("") == _block_key(LEAD) == ""
    assert _block_key("Блок 1") == "Блок 1"


async def test_department_filter(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await add_rows(db, ROWS)
    await login(client, "viewer")
    root = (await get(client, department="Деп Б")).json()["root"]
    assert [d["name"] for d in root["departments"]] == ["Деп Б"]
    assert root["total_fact"] == 1


async def test_overlay_case_01(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    case = case_01()
    facts = case_facts(case)
    await add_org_import(db, facts)
    await login(client, "admin")
    for code, value in case["portfolio_params"].items():
        if value is not None:
            r = await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
            assert r.status_code == 200, r.text
    req = (await client.post(f"{API}/requests", json=body(case["object_params"]))).json()
    version = (await client.post(f"{API}/requests/{req['id']}/calculate")).json()
    exp = {p["key"]: p for p in case["expected"]["positions"]}

    started = time.perf_counter()
    r = await get(client, overlay_version_id=version["id"])
    elapsed = time.perf_counter() - started
    assert r.status_code == 200, r.text
    assert elapsed <= 2
    data = r.json()
    assert data["overlay"] == {
        "version_id": version["id"],
        "request_number": req["number"],
        "version_no": 1,
    }
    root = data["root"]
    assert root["total_fact"] == 368
    assert units(root) == (368, 378, 10)
    assert sum(b["headcount"] for d in root["departments"] for b in d["blocks"]) == 368

    # позиции совпадают с эталоном, суммы блоков и департаментов сходятся с позициями
    grown: list[str] = []
    for dep in root["departments"]:
        for blk in dep["blocks"]:
            for p in blk["positions"]:
                e = exp[p["key"]]
                assert units(p) == (e["units_s0"], e["units_s1"], e["delta_units"]), p["key"]
            assert blk["units_s1"] == sum(p["units_s1"] for p in blk["positions"])
            assert blk["delta_units"] == sum(p["delta_units"] for p in blk["positions"])
            if blk["delta_units"]:
                grown.append(f"{dep['name']}|{blk['name']}")
        assert dep["delta_units"] == sum(b["delta_units"] for b in dep["blocks"])
    assert grown  # приросты видны в блоках
    grown_positions = {k for k, e in exp.items() if e["delta_units"] > 0}
    assert {p["key"].split("|")[0] for p in _all_positions(root) if p["delta_units"]} == {
        k.split("|")[0] for k in grown_positions
    }

    # с ФИО и наложением: должности только из расчёта (факт 0) — пустой список сотрудников
    named = _all_positions(
        (await get(client, overlay_version_id=version["id"], with_names=True)).json()["root"]
    )
    assert any(p["fact"] == 0 for p in named)
    assert all(len(p["employees"]) == p["fact"] for p in named)

    # без наложения — у узлов и должностей null
    plain = (await get(client)).json()["root"]
    assert units(plain) == (None, None, None)


def _all_positions(root: dict[str, Any]) -> list[dict[str, Any]]:
    return [p for d in root["departments"] for b in d["blocks"] for p in b["positions"]]


async def test_names_for_all_roles(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await add_rows(db, ROWS)
    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        r = await get(client, with_names=True)
        assert r.status_code == 200, role
        assert r.headers["cache-control"] == "no-store", role
        assert r.json()["with_names"] is True
        assert FIO in r.text
        # без флага ответ кэшировать клиенту не запрещено — ФИО там нет
        assert "no-store" not in (await get(client)).headers.get("cache-control", "")
        await client.post(f"{API}/auth/logout")
    r = await client.get(f"{API}/orgchart?with_names=true")
    assert r.status_code == 401
    assert FIO not in r.text


async def test_names_in_head_and_employees(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await add_rows(db, ROWS)
    await login(client, "viewer")
    r = await get(client, with_names=True)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    data = r.json()
    blocks = [b for d in data["root"]["departments"] for b in d["blocks"]]
    heads = [b["head"] for b in blocks]
    assert all(h["fio"].startswith(FIO) for h in heads)
    # ФИО руководителя блока = ФИО строки с наименьшим уровнем (строка 3 «Начальник блока»)
    assert heads[1]["fio"] == f"{FIO}003"
    # сотрудники по должностям: число = факт, порядок — по строкам файла
    blk1 = blocks[1]
    assert [(p["position"], [e["fio"] for e in p["employees"]]) for p in blk1["positions"]] == [
        ("Специалист", [f"{FIO}002", f"{FIO}006"]),
        ("Начальник блока", [f"{FIO}003"]),
        ("Заместитель", [f"{FIO}004"]),
        ("Стажёр", [f"{FIO}005"]),
    ]
    positions = _all_positions(data["root"])
    assert all(len(p["employees"]) == p["fact"] for p in positions)
    assert all(set(e) == {"fio"} for p in positions for e in p["employees"])
    # ФИО — только у head и в employees; manager_fio не отдаётся
    text = json.dumps(data, ensure_ascii=False)
    assert text.count(FIO) == len(heads) + len(ROWS)
    assert "Синт-Руководитель" not in text
    assert '"manager_fio"' not in text


async def test_no_names_without_flag(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await add_rows(db, ROWS)
    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        r = await get(client)
        assert r.status_code == 200
        assert '"fio"' not in r.text and "manager" not in r.text
        assert '"employees"' not in r.text
        assert FIO not in r.text and "Синт-" not in r.text
        assert "fio" not in r.json()["root"]["departments"][0]["blocks"][0]["head"]
        assert all("employees" not in p for p in _all_positions(r.json()["root"]))
        await client.post(f"{API}/auth/logout")


async def test_cache_does_not_mix_variants(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await add_rows(db, ROWS)
    await login(client, "admin")
    # сначала с ФИО, потом без
    assert FIO in (await get(client, with_names=True)).text
    plain = await get(client)
    assert FIO not in plain.text and '"fio"' not in plain.text
    assert FIO in (await get(client, with_names=True)).text  # и снова с ФИО
    # обратный порядок на пустом кэше
    orgchart_cache.invalidate_cache()
    assert FIO not in (await get(client)).text
    assert FIO in (await get(client, with_names=True)).text
    assert FIO not in (await get(client)).text
    # ключи разные, ФИО есть только у ключа с with_names=True
    keys = list(orgchart_cache._cache)
    assert {k[4] for k in keys} == {True, False}
    assert {k[0] for k in keys} == {"developer"}  # контур — в ключе
    for k, v in orgchart_cache._cache.items():
        assert (FIO in json.dumps(v, ensure_ascii=False, default=str)) == k[4]
    # другой роли кэш отдаёт те же варианты: с ФИО — только по флагу
    await client.post(f"{API}/auth/logout")
    await login(client, "viewer")
    assert FIO in (await get(client, with_names=True)).text
    assert FIO not in (await get(client)).text


async def test_cache_is_lru_bounded(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await add_rows(db, ROWS)
    await login(client, "viewer")
    for i in range(orgchart_cache.CACHE_SIZE + 5):
        await get(client, department="Деп А" if i % 2 else None)
    assert len(orgchart_cache._cache) <= orgchart_cache.CACHE_SIZE
    orgchart_cache.cache_put(("developer", 1, None, None, False, False), {})
    for i in range(orgchart_cache.CACHE_SIZE + 1):
        orgchart_cache.cache_put(("developer", 2, None, i, False, False), {})
    assert len(orgchart_cache._cache) == orgchart_cache.CACHE_SIZE


async def test_no_names_in_logs(
    client: httpx.AsyncClient,
    seeded: None,
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
):
    await add_rows(db, ROWS)
    caplog.set_level(logging.DEBUG)
    await login(client, "admin")
    await get(client, with_names=True)
    await get(client, with_names=True)  # из кэша
    await get(client)
    await client.post(f"{API}/auth/logout")
    await login(client, "viewer")
    assert (await get(client, with_names=True)).status_code == 200
    await get(client, with_names=True, department="Нет такого")  # ошибка — без ФИО
    assert caplog.records
    dump = caplog.text + json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in caplog.records], ensure_ascii=False
    )
    assert "Синт-" not in dump


async def test_cache_invalidated_by_new_import(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    first = await add_rows(db, ROWS)
    await login(client, "admin")
    a = (await get(client, with_names=True)).json()
    assert a["import"]["id"] == first and orgchart_cache._cache
    up = await client.post(
        f"{API}/imports/org", files={"file": ("org-17092026.xlsx", make_org_xlsx(), XLSX)}
    )
    assert up.status_code == 201, up.text
    assert not orgchart_cache._cache  # сброшен при импорте
    b = (await get(client)).json()
    assert b["import"]["id"] == up.json()["id"] != first
    assert b["root"]["total_fact"] == up.json()["rows_count"]
    assert FIO_MARK not in json.dumps(b, ensure_ascii=False)
    # прежняя загрузка остаётся доступной по id
    assert (await get(client, import_id=first)).json()["root"]["total_fact"] == len(ROWS)


async def test_368_rows_within_two_seconds(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await add_org_import(db, case_facts(case_01()))
    await login(client, "calc_user")
    started = time.perf_counter()
    r = await get(client, with_names=True)
    assert time.perf_counter() - started <= 2
    root = r.json()["root"]
    assert root["total_fact"] == 368
    positions = _all_positions(root)
    assert sum(len(p["employees"]) for p in positions) == 368
    assert all(len(p["employees"]) == p["fact"] for p in positions)


# --- вакансии: штат / занято / вакансии (спринт 28) -------------------------------------------


async def test_vacant_sql_matches_domain_rule(db: AsyncSession):
    """SQL-двойник правила вакансии совпадает с is_vacant на одних и тех же значениях."""
    values: list[str | None] = [*VACANT, *NOT_VACANT]
    sub = union_all(
        *(select(literal(i).label("i"), literal(v).label("fio")) for i, v in enumerate(values))
    ).subquery()
    rows = (await db.execute(select(sub.c.i, vacant_sql(sub.c.fio)).order_by(sub.c.i))).all()
    assert [bool(v) for _, v in rows] == [is_vacant(v) for v in values]


async def _vacate(db: AsyncSession, imp_id: int, fios: dict[int, str | None]) -> None:
    for row_no, fio in fios.items():
        await db.execute(
            update(OrgRow)
            .where(OrgRow.import_id == imp_id, OrgRow.row_no == row_no)
            .values(fio=fio)
        )
    await db.commit()


def _vac(node: dict[str, Any]) -> int:
    return int(node["vacancies"])


async def test_vacancies_on_all_levels(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    """Вакансия — пустое ФИО или «вакансия»; суммируется как факт в блок, департамент и
    корень, в т.ч. в слитом «Руководстве департамента» (одна должность под двумя ключами)."""
    imp_id = await add_rows(db, ROWS + SAME_ROWS)
    # строка 2 — Специалист (Блок 1), 7 — Аналитик (Деп Б), 9 и 10 — Помощник директора
    # в буквальном и пустом «Руководстве департамента» Деп Г
    await _vacate(db, imp_id, {2: None, 7: "Вакансия", 9: "  ", 10: "вакансия (декрет)"})
    await login(client, "viewer")
    for params in ({}, {"with_names": True}, {"department": "Деп Г"}):
        root = (await get(client, **params)).json()["root"]
        deps = {d["name"]: d for d in root["departments"]}
        assert _vac(root) == sum(_vac(d) for d in root["departments"])
        for dep in root["departments"]:
            assert _vac(dep) == sum(_vac(b) for b in dep["blocks"])
            for blk in dep["blocks"]:
                assert _vac(blk) == sum(_vac(p) for p in blk["positions"])
                assert all(0 <= _vac(p) <= p["fact"] for p in blk["positions"])
        lead_g = deps["Деп Г"]["blocks"][0]
        helper = next(p for p in lead_g["positions"] if p["position"] == "Помощник директора")
        assert (helper["fact"], _vac(helper)) == (2, 2)
        assert (lead_g["headcount"], _vac(lead_g)) == (3, 2)
        assert _vac(deps["Деп Г"]) == 2
        if "department" in params:
            assert _vac(root) == 2
            continue
        assert _vac(root) == 4
        spec = deps["Деп А"]["blocks"][1]["positions"][0]
        assert (spec["position"], spec["fact"], _vac(spec)) == ("Специалист", 2, 1)
        assert _vac(deps["Деп А"]) == 1 and _vac(deps["Деп Б"]) == 1


async def test_vacancies_with_overlay_by_fact(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    """В режиме расчёта вакансии — по факту загрузки; должности только из расчёта — 0."""
    imp_id = await add_rows(db, SAME_ROWS)
    await _vacate(db, imp_id, {2: None})
    lit, empty = f"Деп Г|{LEAD}|Помощник директора", "Деп Г||Помощник директора"
    ver_id = await add_overlay(
        db,
        {
            lit: (LEAD, "Помощник директора", 1, 2),
            empty: ("", "Помощник директора", 1, 1),
            "Деп Г||Аналитик": ("", "Аналитик", 0, 1),
        },
    )
    await login(client, "viewer")
    root = (await get(client, overlay_version_id=ver_id)).json()["root"]
    lead = root["departments"][0]["blocks"][0]
    by_name = {p["position"]: p for p in lead["positions"]}
    assert _vac(by_name["Помощник директора"]) == 1 and _vac(by_name["Аналитик"]) == 0
    assert _vac(lead) == 1 and _vac(root) == 1


async def test_vacancies_without_names_no_pii(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    imp_id = await add_rows(db, ROWS)
    await _vacate(db, imp_id, {7: None})
    await login(client, "calc_user")
    r = await get(client)
    assert _vac(r.json()["root"]) == 1
    assert "Синт-" not in r.text and MAIL not in r.text and PHONE not in r.text


# --- контакты сотрудников (спринт 28, ADR-16) -----------------------------------------------


def _employees(root: dict[str, Any]) -> list[dict[str, Any]]:
    return [e for p in _all_positions(root) for e in p["employees"]]


def _heads(root: dict[str, Any]) -> list[dict[str, Any]]:
    return [b["head"] for d in root["departments"] for b in d["blocks"]]


async def test_contacts_with_names_for_all_roles(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await add_rows(db, ROWS)
    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        r = await get(client, with_names=True, with_contacts=True)
        assert r.status_code == 200, role
        assert r.headers["cache-control"] == "no-store", role
        data = r.json()
        assert data["with_names"] is True and data["with_contacts"] is True
        emps = _employees(data["root"])
        assert len(emps) == len(ROWS)
        assert all(set(e) == {"fio", "email", "phone"} for e in emps)
        # контакты — той же строки оргструктуры, что и ФИО
        for e in emps:
            n = int(e["fio"].removeprefix(FIO))
            assert e["email"] == f"synt-{n:03d}{MAIL}" and e["phone"] == f"{PHONE}{n:02d}"
        heads = _heads(data["root"])
        assert all(h["email"].endswith(MAIL) and h["phone"].startswith(PHONE) for h in heads)
        assert heads[1]["email"] == f"synt-003{MAIL}"  # руководитель «Блок 1» — строка 3
        await client.post(f"{API}/auth/logout")
    r = await client.get(f"{API}/orgchart?with_names=true&with_contacts=true")
    assert r.status_code == 401
    assert r.headers["cache-control"] == "no-store"
    assert MAIL not in r.text and PHONE not in r.text and FIO not in r.text


async def test_contacts_require_names(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    """with_contacts без with_names игнорируется: ни ФИО, ни контактов, with_contacts=false;
    ответ всё равно no-store. С ФИО без флага контактов — только ФИО."""
    await add_rows(db, ROWS)
    await login(client, "viewer")
    r = await get(client, with_contacts=True)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    data = r.json()
    assert data["with_names"] is False and data["with_contacts"] is False
    assert MAIL not in r.text and PHONE not in r.text and FIO not in r.text
    assert '"email"' not in r.text and '"phone"' not in r.text
    r = await get(client, with_names=True)
    assert r.json()["with_contacts"] is False
    assert '"email"' not in r.text and '"phone"' not in r.text and MAIL not in r.text
    assert all(set(e) == {"fio"} for e in _employees(r.json()["root"]))
    assert all("email" not in h for h in _heads(r.json()["root"]))


async def test_cache_does_not_mix_contact_variants(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await add_rows(db, ROWS)
    await login(client, "admin")
    variants = [(False, False), (True, False), (True, True), (False, True)]
    for _ in range(2):  # второй проход — из кэша
        for names, contacts in variants + variants[::-1]:
            text = (await get(client, with_names=names, with_contacts=contacts)).text
            assert (FIO in text) == names, (names, contacts)
            assert (MAIL in text) == (PHONE in text) == (names and contacts), (names, contacts)
    keys = set(orgchart_cache._cache)
    assert {(k[4], k[5]) for k in keys} == {(False, False), (True, False), (True, True)}
    for k, v in orgchart_cache._cache.items():
        dump = json.dumps(v, ensure_ascii=False, default=str)
        assert (FIO in dump) == k[4] and (MAIL in dump) == k[5]


async def test_no_contacts_in_logs(
    client: httpx.AsyncClient,
    seeded: None,
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
):
    await add_rows(db, ROWS)
    caplog.set_level(logging.DEBUG)
    await login(client, "viewer")
    assert (await get(client, with_names=True, with_contacts=True)).status_code == 200
    await get(client, with_names=True, with_contacts=True)  # из кэша
    await get(client, with_names=True, with_contacts=True, department="Нет такого")
    assert caplog.records
    dump = caplog.text + json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in caplog.records], ensure_ascii=False
    )
    assert MAIL not in dump and PHONE not in dump and "Синт-" not in dump


# --- дерево должностей для выбора роли процесса (спринт 27) ----------------------------------


async def tree(client: httpx.AsyncClient, headers: dict[str, str] | None = None) -> httpx.Response:
    return await client.get(f"{API}/orgchart/positions-tree", headers=headers or {})


async def test_positions_tree(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    imp_id = await add_rows(db, ROWS + SAME_ROWS)
    # вакансия: строка без сотрудника и с пометкой «вакансия» — в employees не попадают
    await db.execute(
        update(OrgRow).where(OrgRow.import_id == imp_id, OrgRow.row_no == 7).values(fio=None)
    )
    await db.execute(
        update(OrgRow).where(OrgRow.import_id == imp_id, OrgRow.row_no == 11).values(fio="Вакансия")
    )
    await db.commit()
    await login(client, "admin")
    r = await tree(client)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    data = r.json()
    assert data["import"]["id"] == imp_id
    deps = {d["name"]: d for d in data["departments"]}
    assert list(deps) == ["Деп А", "Деп Б", "Деп Г"]
    a = deps["Деп А"]
    assert [(b["id"], b["name"]) for b in a["blocks"]] == [
        ("", "Руководство департамента"),
        ("Блок 1", "Блок 1"),
    ]
    spec = a["blocks"][1]["positions"][0]
    assert spec == {
        "key": "Деп А|Блок 1|Специалист",
        "keys": ["Деп А|Блок 1|Специалист"],
        "name": "Специалист",
        "employees": [{"fio": f"{FIO}002"}, {"fio": f"{FIO}006"}],
    }
    assert deps["Деп Б"]["blocks"][0]["positions"][0]["employees"] == []  # вакансия
    # пустой и буквальный «Руководство департамента» — один блок, должность по названию — одна
    g = deps["Деп Г"]
    assert [b["id"] for b in g["blocks"]] == ["", "Блок 4"]
    helper = g["blocks"][0]["positions"][1]
    assert helper["name"] == "Помощник директора"
    assert helper["keys"] == [f"Деп Г|{LEAD}|Помощник директора", "Деп Г||Помощник директора"]
    assert helper["employees"] == [{"fio": f"{FIO}009"}, {"fio": f"{FIO}010"}]
    assert g["blocks"][1]["positions"][0]["employees"] == []  # «Вакансия»
    assert "Синт-Руководитель" not in r.text


async def test_positions_tree_roles_and_contour(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession, contour_users: dict[str, Any]
):
    await add_rows(db, ROWS)
    assert (await tree(client)).status_code == 401
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        assert (await tree(client)).status_code == 403, role
        await client.post(f"{API}/auth/logout")
    await login(client, "mc_admin")
    r = await tree(client, {"X-Contour": "mc"})
    assert r.status_code == 200 and r.json() == {"import": None, "departments": []}
    assert (await tree(client, {"X-Contour": "developer"})).status_code == 403


async def test_positions_tree_not_logged(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession, caplog: pytest.LogCaptureFixture
):
    await add_rows(db, ROWS)
    await login(client, "admin")
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    assert (await tree(client)).status_code == 200
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    dump = json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in server], ensure_ascii=False
    )
    assert "Синт-" not in dump


# --- матричное подчинение, руководитель-вакансия, уровень должности (спринт 30, ADR-19) -------

M1, M2, M3 = "Синт-Деп 1", "Синт-Деп 2", "Синт-Деп 3"
M_ROWS = [
    (M1, "", "Синт-Директор", 1, f"{FIO_MARK}001", None),
    (M1, LEAD, "Синт-Директор", 1, f"{FIO_MARK}002", None),  # та же должность
    (M1, "Синт-Блок 1", "Синт-Инженер", 2, f"{FIO_MARK}003", f"Синт-Директор — {LEAD} — {M1}"),
    # вторая строка той же должности с той же целью (набрана иначе) — одна связь
    (M1, "Синт-Блок 1", "Синт-Инженер", 2, f"{FIO_MARK}004", f"синт-директор - {LEAD} - {M1}"),
    # связь с должностью другого департамента
    (M2, "Синт-Блок 2", "Синт-Аналитик", 3, f"{FIO_MARK}005", f"Синт-Инженер — Синт-Блок 1 — {M1}"),
    (M3, "Синт-Блок 3", "Синт-Юрист", 3, f"{FIO_MARK}006", None),
]
M_DIRECTOR = {
    "key": f"{M1}||Синт-Директор",
    "keys": [f"{M1}||Синт-Директор", f"{M1}|{LEAD}|Синт-Директор"],
    "position": "Синт-Директор",
    "department": M1,
    "block": LEAD,
}
M_ENGINEER = {
    "key": f"{M1}|Синт-Блок 1|Синт-Инженер",
    "keys": [f"{M1}|Синт-Блок 1|Синт-Инженер"],
    "position": "Синт-Инженер",
    "department": M1,
    "block": "Синт-Блок 1",
}
M_ANALYST = {
    "key": f"{M2}|Синт-Блок 2|Синт-Аналитик",
    "keys": [f"{M2}|Синт-Блок 2|Синт-Аналитик"],
    "position": "Синт-Аналитик",
    "department": M2,
    "block": "Синт-Блок 2",
}


async def _upload_matrix(client: httpx.AsyncClient) -> None:
    await login(client, "admin")
    r = await client.post(
        f"{API}/imports/org",
        files={"file": ("org-17092026.xlsx", matrix_xlsx(M_ROWS), XLSX)},
    )
    assert r.status_code == 201, r.text
    assert r.json()["report"]["matrix_links"] == 2
    await client.post(f"{API}/auth/logout")


async def test_matrix_links_in_orgchart(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await _upload_matrix(client)
    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        for params in ({}, {"with_names": True}, {"with_names": True, "with_contacts": True}):
            r = await get(client, **params)
            assert r.status_code == 200, r.text
            # различные пары по слитым ключам, в порядке строк файла; без ФИО
            assert r.json()["matrix"] == [
                {"source": M_ENGINEER, "target": M_DIRECTOR},
                {"source": M_ANALYST, "target": M_ENGINEER},
            ]
            assert FIO_MARK not in json.dumps(r.json()["matrix"], ensure_ascii=False)
            if not params:
                assert FIO_MARK not in r.text
        await client.post(f"{API}/auth/logout")


async def test_matrix_department_filter_keeps_cross_links(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await _upload_matrix(client)
    await login(client, "viewer")
    by_dep = {d: (await get(client, department=d)).json()["matrix"] for d in (M1, M2, M3)}
    # связь остаётся, если хоть один конец в департаменте; подписи обоих концов — полные
    assert by_dep[M1] == [
        {"source": M_ENGINEER, "target": M_DIRECTOR},
        {"source": M_ANALYST, "target": M_ENGINEER},
    ]
    assert by_dep[M2] == [{"source": M_ANALYST, "target": M_ENGINEER}]
    assert by_dep[M3] == []
    # без связей в загрузке — пустой список, поле есть всегда
    await add_rows(db, ROWS)
    orgchart_cache.invalidate_cache()
    r = await get(client)
    assert r.json()["matrix"] == []


async def test_head_vacant_and_position_level(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    """head.vacant — строка руководителя без сотрудника (не ПДн, и без ФИО); level должности —
    наименьший «Уровень» её строк, у слитой — по всем ключам, у должности только из расчёта —
    null."""
    rows = [
        *ROWS,
        ("Деп Г", "", 1, "Директор департамента Г"),  # строка 8
        ("Деп Г", LEAD, 4, "Помощник директора"),
        ("Деп Г", "", 2, "Помощник директора"),
    ]
    imp_id = await add_rows(db, rows)
    await _vacate(db, imp_id, {3: None, 8: "Вакансия"})
    ver_id = await add_overlay(db, {"Деп Г||Аналитик": ("", "Аналитик", 0, 1)})
    await login(client, "viewer")
    for params in ({}, {"with_names": True}, {"overlay_version_id": ver_id}):
        r = await get(client, **params)
        assert r.status_code == 200, r.text
        deps = {d["name"]: d for d in r.json()["root"]["departments"]}
        heads = {(d, b["name"]): b["head"] for d, dep in deps.items() for b in dep["blocks"]}
        assert {k: h["vacant"] for k, h in heads.items()} == {
            ("Деп А", LEAD): False,
            ("Деп А", "Блок 1"): True,  # «Начальник блока» — строка 3 без ФИО
            ("Деп Б", "Блок 2"): False,
            ("Деп Г", LEAD): True,
        }
        if not params:
            assert all("fio" not in h for h in heads.values())
            assert FIO not in r.text
        levels = {
            (d, p["position"]): p["level"]
            for d, dep in deps.items()
            for b in dep["blocks"]
            for p in b["positions"]
        }
        expected = {
            ("Деп А", "Директор департамента А"): 1,
            ("Деп А", "Специалист"): 3,
            ("Деп А", "Начальник блока"): 2,
            ("Деп А", "Заместитель"): 2,
            ("Деп А", "Стажёр"): None,
            ("Деп Б", "Аналитик"): 4,
            ("Деп Г", "Директор департамента Г"): 1,
            ("Деп Г", "Помощник директора"): 2,  # слитая: min(4, 2)
        }
        if "overlay_version_id" in params:
            expected[("Деп Г", "Аналитик")] = None  # только в расчёте
        assert levels == expected
