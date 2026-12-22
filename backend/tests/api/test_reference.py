import io
import json
import logging
from pathlib import Path
from typing import Any

import httpx
import pytest
from openpyxl import Workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, OrgRow, Position
from app.services.seed import load_seed
from tests.api.conftest import PASSWORD
from tests.api.test_requests import body, case_01
from tests.conftest import SEED_DIR

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEADERS = [
    "№",
    "Департамент",
    "Уровень",
    "ФИО",
    "Должность",
    "Блок / направление",
    "Непосредственный руководитель",
    "Юридическая иерархия",
    "Юридическое лицо",
    "Примечание",
]
FIO_MARK = "Синт-Сотрудник "
MGR_MARK = "Синт-Руководитель "
# синтетические контакты (ADR-16)
MAIL = "@example.invalid"
PHONE = "+7 000 000-00-"


def _seed_positions() -> list[dict[str, Any]]:
    data = json.loads((Path(SEED_DIR) / "positions.json").read_text(encoding="utf-8"))
    return [p for p in data["positions"] if "[нет в оргструктуре]" not in (p["block"] or "")]


def make_org_xlsx(
    extra: list[tuple[str, str, str]] | None = None,
    skip_keys: set[str] | None = None,
    extra_columns: bool = False,
    contacts: tuple[str, str] | None = None,
    bad_emails: frozenset[int] = frozenset(),
) -> bytes:
    """Синтетическая оргструктура: вымышленные «Сотрудник NNN», первая должность — 2 строки.
    contacts — заголовки столбцов почты и телефона (в конец): «SYNT-NNN@Example.invalid »
    с пробелами и « +7 000 000-00-NN »; строки bad_emails — почта без «@»."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Оргструктура"
    heads = list(HEADERS)
    if extra_columns:  # заказчик добавил столбец в начало: поиск по заголовкам, не по номерам
        heads.insert(0, "Новая колонка")
    if contacts:
        heads += list(contacts)
    ws.append(heads)
    rows: list[tuple[str, str, str]] = []
    for i, p in enumerate(_seed_positions()):
        dep = "" if p["department"] == "Операционная дирекция" else p["department"]
        raw = p["position"] + (" (в оргструктуре)" if i == 1 else "")
        rows.append((dep, p["block"] or "", raw))
        if i == 0:
            rows.append((dep, p["block"] or "", raw))
    rows += extra or []
    n = 0
    for dep, block, pos in rows:
        if (
            skip_keys
            and f"{dep or 'Операционная дирекция'}|{block}|{pos.split('(')[0].strip()}" in skip_keys
        ):
            continue
        n += 1
        line = [n, dep, 2, f"{FIO_MARK}{n:03d}", pos, block, f"{MGR_MARK}{n:03d}", None, None, None]
        if extra_columns:
            line.insert(0, "x")
        if contacts:
            email = f"synt-{n:03d}" if n in bad_emails else f" SYNT-{n:03d}@Example.invalid "
            line += [email, f" {PHONE}{n % 100:02d} "]
        ws.append(line)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def make_fm_xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Функциональная матрица"
    ws.append(["Функциональная матрица (синтетика)"])
    ws.append([])
    ws.append(
        ["№ п/п", "Дирекция", "Отдел", "Группа", "Должность", "Фамилия, имя сотрудника",
         "Функционал", "Требования к должности", "Бизнес-процессы", "Драйвер численности"]
    )  # fmt: skip
    for n in (1, 2, 999):
        ws.append([n, "Дирекция", "Отдел", "-", "Должность", f"{FIO_MARK}{n:03d}",
                   f"Функции {n}", "-", f"Процессы {n}", "Драйвер"])  # fmt: skip
    ws.append(["Примечание: служебная строка без номера"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def login(client: httpx.AsyncClient, role: str) -> None:
    r = await client.post("/api/v1/auth/login", json={"login": role, "password": PASSWORD})
    assert r.status_code == 200


@pytest.fixture
async def seeded(db: AsyncSession, users: dict[str, str]) -> None:
    await load_seed(db, Path(SEED_DIR))


async def upload(client: httpx.AsyncClient, data: bytes, name: str = "Оргструктура-17092026.xlsx"):
    return await client.post("/api/v1/imports/org", files={"file": (name, data, XLSX)})


def assert_no_pii(*responses: httpx.Response) -> None:
    for r in responses:
        assert FIO_MARK not in r.text
        assert MGR_MARK not in r.text


async def test_import_first_and_repeat(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await login(client, "admin")
    data = make_org_xlsx()
    r1 = await upload(client, data)
    assert r1.status_code == 201, r1.text
    body = r1.json()
    n_pos = len(_seed_positions())
    assert body["rows_count"] == n_pos + 1
    assert body["structure_date"] == "2026-09-17"
    rep = body["report"]
    assert rep["new"] == [] and rep["missing"] == [] and rep["changed"] == []
    assert rep["unchanged"] == n_pos  # «[нет в оргструктуре]» не считаются исчезнувшими

    r2 = await upload(client, data)
    rep2 = r2.json()["report"]
    assert rep2["new"] == [] and rep2["missing"] == [] and rep2["changed"] == []
    assert rep2["unchanged"] == n_pos

    lst = await client.get("/api/v1/imports/org")
    assert [i["id"] for i in lst.json()] == [r2.json()["id"], body["id"]]
    rp = await client.get(f"/api/v1/imports/org/{body['id']}/report")
    assert rp.json()["report"] == rep
    assert_no_pii(r1, r2, lst, rp)
    # ПДн лежат только в org_rows
    assert (await db.execute(select(func.count()).select_from(OrgRow))).scalar_one() > 0


async def test_new_position_missing_and_changed_fact(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await login(client, "admin")
    first = _seed_positions()[0]
    await upload(client, make_org_xlsx())
    gone = _seed_positions()[5]
    gone_key = gone["key"]
    r = await upload(
        client,
        make_org_xlsx(
            extra=[("Отдел новостроя", "Новый блок", "Новая должность (тест)")],
            skip_keys={gone_key, first["key"]},
        ),
    )
    rep = r.json()["report"]
    assert [x["key"] for x in rep["new"]] == ["Отдел новостроя|Новый блок|Новая должность"]
    assert rep["new"][0]["fact"] == 1
    assert [x["key"] for x in rep["missing"]] == [first["key"], gone_key] or {
        x["key"] for x in rep["missing"]
    } == {first["key"], gone_key}
    assert next(x for x in rep["missing"] if x["key"] == first["key"])["fact_prev"] == 2

    pos = (
        await db.execute(select(Position).where(Position.key.like("Отдел новостроя|%")))
    ).scalar_one()
    assert (pos.is_active, pos.calc_type, pos.base_min) == (False, "fixed", 1)

    need = await client.get("/api/v1/positions", params={"needs_driver": "true"})
    assert pos.key in [p["key"] for p in need.json()]
    assert_no_pii(r, need)

    # факт изменился: снова добавляем первую должность (1 строка вместо 2 в предыдущей загрузке)
    r3 = await upload(client, make_org_xlsx(skip_keys={gone_key}))
    ch = r3.json()["report"]["changed"]
    assert any(c["key"] == first["key"] and c["old"] == 0 and c["new"] == 2 for c in ch)


async def test_uploaded_position_joins_calculation(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    """Должность из загрузки не считается, пока её не включили; прежние версии не меняются."""
    await login(client, "calc_user")
    await upload(
        client, make_org_xlsx(extra=[("Отдел новостроя", "Новый блок", "Новая должность")])
    )
    key = "Отдел новостроя|Новый блок|Новая должность"
    case = case_01()
    rid = (await client.post("/api/v1/requests", json=body(case["object_params"]))).json()["id"]

    async def calc() -> tuple[int, dict[str, dict[str, Any]]]:
        r = await client.post(f"/api/v1/requests/{rid}/calculate")
        assert r.status_code == 201, r.text
        return r.json()["id"], await rows(r.json()["id"])

    async def rows(version: int) -> dict[str, dict[str, Any]]:
        r = await client.get(f"/api/v1/versions/{version}/results")
        return {x["position_key"]: x for x in r.json()}

    async def switch(value: bool) -> dict[str, int]:
        r = await client.patch(
            "/api/v1/positions/bulk", json={"keys": [key], "fields": {"is_active": value}}
        )
        assert r.status_code == 200, r.text
        return r.json()

    first, before = await calc()
    assert key not in before
    assert await switch(True) == {"updated": 1, "log_entries": 1}
    assert await switch(True) == {"updated": 1, "log_entries": 0}  # уже включена
    _, after = await calc()
    assert after.keys() - before.keys() == {key}
    # фиксированная: численность — базовая (по факту загрузки), прироста нет
    assert (after[key]["fact"], after[key]["units_s1"], after[key]["delta_units"]) == (1, 1, 0)
    assert key not in await rows(first)
    await switch(False)
    assert key not in (await calc())[1]
    log = (
        await db.execute(
            select(ChangeLog.old_value, ChangeLog.new_value)
            .where(ChangeLog.entity_key == key, ChangeLog.field == "is_active")
            .order_by(ChangeLog.id)
        )
    ).all()
    assert len(log) == 2


async def test_columns_found_by_header(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    r = await upload(client, make_org_xlsx(extra_columns=True))
    assert r.status_code == 201
    assert r.json()["report"]["new"] == []


async def test_upload_validation(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    r = await client.post("/api/v1/imports/org", files={"file": ("a.csv", b"x", "text/csv")})
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")
    r = await client.post("/api/v1/imports/org", files={"file": ("a.xlsx", b"not zip", XLSX)})
    assert r.status_code == 400
    big = b"0" * (10 * 1024 * 1024 + 1)
    r = await client.post("/api/v1/imports/org", files={"file": ("a.xlsx", big, XLSX)})
    assert r.status_code == 413
    wb = Workbook()
    wb.active.title = "Другой лист"  # type: ignore[union-attr]
    buf = io.BytesIO()
    wb.save(buf)
    r = await upload(client, buf.getvalue())
    assert r.status_code == 422
    assert "Оргструктура" in r.json()["detail"]


async def test_fm_import_and_position_detail(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    r = await client.post("/api/v1/imports/fm", files={"file": ("fm.xlsx", make_fm_xlsx(), XLSX)})
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["rows_count"], body["matched"], body["unmatched"]) == (3, 2, 1)
    assert_no_pii(r)
    key = next(p["key"] for p in _seed_positions() if p["fm_row"] == 1)
    d = await client.get(f"/api/v1/positions/{key}")
    assert d.status_code == 200
    assert d.json()["fm"] == {
        "n": 1, "functions": "Функции 1", "processes": "Процессы 1", "driver_text": "Драйвер",
        "requirements": "-",
    }  # fmt: skip
    assert_no_pii(d)


async def test_tree_and_status(client: httpx.AsyncClient, seeded: None):
    await login(client, "admin")
    await upload(client, make_org_xlsx())
    r = await client.get("/api/v1/structure/tree")
    tree = r.json()
    assert len(tree) == 7
    assert sum(b["fact_total"] for b in tree) == len(_seed_positions()) + 1
    poss = [p for b in tree for s in b["subdivisions"] for p in s["positions"]]
    assert len(poss) == 218
    assert {p["norm_status"] for p in poss} <= {"fixed", "input", "from_fact", "undefined"}
    assert_no_pii(r)


async def test_bulk_patch_writes_log(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await login(client, "admin")
    pos = (
        (
            await db.execute(
                select(Position)
                .where(Position.calc_type == "driver")
                .order_by(Position.id)
                .limit(5)
            )
        )
        .scalars()
        .all()
    )
    keys = [p.key for p in pos]
    olds = {p.key: p.norm_input for p in pos}
    r = await client.patch(
        "/api/v1/positions/bulk", json={"keys": keys, "fields": {"norm_input": 7.25}}
    )
    assert r.status_code == 200, r.text
    assert r.json()["updated"] == 5
    rows = (
        (await db.execute(select(ChangeLog).where(ChangeLog.entity == "position"))).scalars().all()
    )
    assert len(rows) == 5
    assert {x.entity_key for x in rows} == set(keys)
    assert all(x.field == "norm_input" and x.new_value == "7.25" and x.user_id for x in rows)
    for x in rows:
        old = olds[x.entity_key]
        assert x.old_value == (None if old is None else format(old.normalize(), "f"))
    audit = await client.get("/api/v1/audit", params={"entity": "position", "limit": 3})
    assert audit.json()["total"] == 5 and len(audit.json()["items"]) == 3
    assert audit.json()["items"][0]["user_login"] == "admin"
    # повтор с тем же значением — новых записей нет
    await client.patch(
        "/api/v1/positions/bulk", json={"keys": keys, "fields": {"norm_input": 7.25}}
    )
    assert (await db.execute(select(func.count()).select_from(ChangeLog))).scalar_one() == 5


async def test_patch_validation_and_fixed_ignores(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await login(client, "admin")
    p = (
        await db.execute(select(Position).where(Position.calc_type == "driver").limit(1))
    ).scalar_one()
    url = f"/api/v1/positions/{p.key}"
    assert (await client.patch(url, json={"norm_input": 0})).status_code == 422
    assert (await client.patch(url, json={"norm_input": -3})).status_code == 422
    assert (await client.patch(url, json={"base_min": -1})).status_code == 422
    assert (await client.patch(url, json={"base_min": 1.5})).status_code == 422
    assert (await client.patch(url, json={"driver_code": "D26"})).status_code == 422
    assert (await client.patch(url, json={"driver_code": "X"})).status_code == 422
    assert (await client.patch("/api/v1/positions/нет|такой|должности", json={})).status_code == 404
    assert (await db.execute(select(func.count()).select_from(ChangeLog))).scalar_one() == 0

    r = await client.patch(url, json={"calc_type": "fixed", "driver_code": "D05", "norm_input": 9})
    assert r.status_code == 200
    await db.refresh(p)
    assert p.calc_type == "fixed" and p.driver_code != "D05" and p.norm_input != 9
    fields = (await db.execute(select(ChangeLog.field))).scalars().all()
    assert fields == ["calc_type"]
    assert r.json()["norm_status"] == "fixed"


async def test_drivers_and_settings(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    await login(client, "admin")
    ds = (await client.get("/api/v1/drivers")).json()
    assert len(ds) == 25 and ds[0]["code"] == "D01"
    assert sum(d["positions_count"] for d in ds) > 0
    r = await client.patch(
        "/api/v1/drivers/D01", json={"base_value": 12.5, "base_value_source": "тест"}
    )
    assert r.status_code == 200 and r.json()["base_value"] == 12.5
    assert (await client.patch("/api/v1/drivers/D01", json={"base_value": -1})).status_code == 422
    assert (await client.get("/api/v1/drivers/D99")).status_code == 404
    ss = (await client.get("/api/v1/settings")).json()
    assert len(ss) == 9
    code = ss[0]["code"]
    r = await client.patch(f"/api/v1/settings/{code}", json={"value": 3})
    assert r.status_code == 200 and r.json()["value"] == 3
    log = (await client.get("/api/v1/audit", params={"entity": "driver"})).json()
    assert {i["field"] for i in log["items"]} == {"base_value", "base_value_source"}
    assert (await client.get("/api/v1/audit", params={"entity": "setting"})).json()["total"] == 1
    assert (await client.get("/api/v1/audit", params={"entity": "bad"})).status_code == 422
    today = await client.get("/api/v1/audit", params={"from": "2000-01-01", "to": "2099-01-01"})
    assert today.json()["total"] == 3


async def test_driver_count_skips_excluded_positions(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await login(client, "admin")
    ds = (await client.get("/api/v1/drivers")).json()
    used = next(d for d in ds if d["positions_count"] > 0)
    pos = (
        await db.execute(
            select(Position)
            .where(Position.driver_code == used["code"], Position.is_active)
            .limit(1)
        )
    ).scalar_one()
    await client.patch(f"/api/v1/positions/{pos.key}", json={"is_active": False})
    again = (await client.get(f"/api/v1/drivers/{used['code']}")).json()
    assert again["positions_count"] == used["positions_count"] - 1


async def test_rbac_viewer_reads_but_cannot_write(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
):
    await login(client, "admin")
    await upload(client, make_org_xlsx())
    # загрузка admin пишет журнал (назначения модуля рисков, ADR-39) — отказы гостя не пишут
    logged = (await db.execute(select(func.count()).select_from(ChangeLog))).scalar_one()
    key = _seed_positions()[0]["key"]
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        for url in (
            "/api/v1/structure/tree",
            "/api/v1/positions",
            f"/api/v1/positions/{key}",
            "/api/v1/drivers",
            "/api/v1/drivers/D01",
            "/api/v1/settings",
            "/api/v1/audit",
            "/api/v1/imports/org",
        ):
            r = await client.get(url)
            assert r.status_code == 200, url
            assert_no_pii(r)
        writes = [
            await client.patch(f"/api/v1/positions/{key}", json={"base_min": 3}),
            await client.patch(
                "/api/v1/positions/bulk", json={"keys": [key], "fields": {"base_min": 3}}
            ),
            await client.patch("/api/v1/drivers/D01", json={"base_value": 1}),
            await client.patch("/api/v1/settings/G01", json={"value": 1}),
            await upload(client, make_org_xlsx()),
            await client.post(
                "/api/v1/imports/fm", files={"file": ("f.xlsx", make_fm_xlsx(), XLSX)}
            ),
        ]
        for w in writes:
            assert w.status_code == 403
            assert w.headers["content-type"].startswith("application/problem+json")
            assert "Недостаточно прав" in w.json()["detail"]
    assert (await db.execute(select(func.count()).select_from(ChangeLog))).scalar_one() == logged


async def test_unauthenticated_is_401(client: httpx.AsyncClient, seeded: None):
    assert (await client.get("/api/v1/structure/tree")).status_code == 401


async def _contacts(db: AsyncSession, import_id: int) -> list[tuple[int, str | None, str | None]]:
    rows = await db.execute(
        select(OrgRow.row_no, OrgRow.email, OrgRow.phone)
        .where(OrgRow.import_id == import_id)
        .order_by(OrgRow.row_no)
    )
    return [(n, e, p) for n, e, p in rows.all()]


@pytest.mark.parametrize(
    "heads",
    [
        ("Почта", "Телефон"),
        ("E-mail", "Моб. телефон"),
        ("Электронная почта", "Тел."),
        ("Эл.  почта", "ТЕЛЕФОН"),
        ("email", "телефон"),
    ],
)
async def test_import_contacts(
    client: httpx.AsyncClient,
    seeded: None,
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    heads: tuple[str, str],
):
    """Почта и телефон по заголовкам-синонимам: почта — без пробелов и в нижнем регистре,
    телефон — как есть без пробелов по краям; значения не в ответе и не в логах."""
    await login(client, "admin")
    caplog.set_level(logging.DEBUG)
    r = await upload(client, make_org_xlsx(contacts=heads))
    assert r.status_code == 201, r.text
    assert r.json()["report"]["invalid_emails"] == 0
    rows = await _contacts(db, r.json()["id"])
    assert rows and all(
        e == f"synt-{n - 1:03d}{MAIL}" and p == f"{PHONE}{(n - 1) % 100:02d}" for n, e, p in rows
    )
    rp = await client.get(f"/api/v1/imports/org/{r.json()['id']}/report")
    for resp in (r, rp):
        assert MAIL not in resp.text and PHONE not in resp.text
    dump = caplog.text + json.dumps(
        [{k: str(v) for k, v in rec.__dict__.items()} for rec in caplog.records],
        ensure_ascii=False,
    )
    assert "synt-" not in dump.lower() and PHONE not in dump


async def test_import_invalid_email(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    """Почта без «@» сохраняется пустой и считается в отчёте загрузки (без значений)."""
    await login(client, "admin")
    r = await upload(
        client, make_org_xlsx(contacts=("Почта", "Телефон"), bad_emails=frozenset({2, 5}))
    )
    assert r.status_code == 201, r.text
    assert r.json()["report"]["invalid_emails"] == 2
    assert "synt-" not in r.text
    rows = {n - 1: (e, p) for n, e, p in await _contacts(db, r.json()["id"])}
    assert rows[2] == (None, f"{PHONE}02") and rows[5] == (None, f"{PHONE}05")
    assert rows[3][0] == f"synt-003{MAIL}"


async def test_import_without_contacts(client: httpx.AsyncClient, seeded: None, db: AsyncSession):
    """Файл без столбцов «Почта» / «Телефон» загружается как раньше: контакты пустые."""
    await login(client, "admin")
    r = await upload(client, make_org_xlsx())
    assert r.status_code == 201, r.text
    assert r.json()["report"]["invalid_emails"] == 0
    rows = await _contacts(db, r.json()["id"])
    assert rows and all(e is None and p is None for _, e, p in rows)
