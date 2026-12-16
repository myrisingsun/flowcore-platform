"""Контуры «Застройщик» / «УК» (ADR-08): доступ по роли в контуре и изоляция данных."""

import asyncio
from datetime import date
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.cli import main as cli_main
from app.db.models import CalcVersion, Request, User, UserContourRole
from app.services.requests import _next_number
from app.services.seed import load_seed
from tests.api.conftest import PASSWORD
from tests.api.test_processes import removal_confirmation
from tests.api.test_reference import XLSX, make_org_xlsx
from tests.api.test_requests import YEAR, add_org_import, body
from tests.conftest import SEED_DIR
from tests.fixtures.process_forms import ROWS, make_process_xlsx

API = "/api/v1"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}


async def login(client: httpx.AsyncClient, who: str) -> None:
    r = await client.post(f"{API}/auth/login", json={"login": who, "password": PASSWORD})
    assert r.status_code == 200, r.text


# ---------- пользователь и контуры ----------


async def test_me_and_contours(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
):
    await login(client, "both_admin")
    me = (await client.get(f"{API}/auth/me")).json()
    assert me["contours"] == [
        {
            "code": "developer",
            "name": "Застройщик",
            "short_name": "Застройщик",
            "org_name": None,
            "role": "admin",
        },
        {
            "code": "mc",
            "name": "Управляющая компания",
            "short_name": "УК",
            "org_name": None,
            "role": "admin",
        },
    ]
    assert me["role"] == "admin"  # устаревшее поле: роль в контуре по умолчанию
    assert (await client.get(f"{API}/contours")).json() == me["contours"]

    await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")
    me = (await client.get(f"{API}/auth/me")).json()
    assert [c["code"] for c in me["contours"]] == ["mc"] and me["role"] == "viewer"

    await client.post(f"{API}/auth/logout")
    await login(client, "viewer")
    assert (await client.get(f"{API}/auth/me")).json()["contours"] == [
        {
            "code": "developer",
            "name": "Застройщик",
            "short_name": "Застройщик",
            "org_name": None,
            "role": "viewer",
        }
    ]


async def test_contour_header_access(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await load_seed(db, SEED_DIR)
    await login(client, "mc_viewer")
    # без заголовка — первый доступный контур (mc): справочники УК пусты
    assert (await client.get(f"{API}/drivers")).json() == []
    assert (await client.get(f"{API}/drivers", headers=MC)).json() == []
    # роль только в mc: данные Застройщика недоступны
    r = await client.get(f"{API}/drivers", headers=DEV)
    assert r.status_code == 403 and r.json()["detail"] == "Нет доступа к контуру"
    # неизвестный контур — ошибка валидации
    r = await client.get(f"{API}/drivers", headers={"X-Contour": "other"})
    assert r.status_code == 422
    # запись в чужой контур невозможна
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_admin")
    r = await client.patch(f"{API}/settings/G01", json={"value": "1"}, headers=DEV)
    assert r.status_code == 403


async def test_role_is_checked_in_current_contour(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """viewer в developer и admin в mc: править можно только в mc."""
    await load_seed(db, SEED_DIR)
    await load_seed(db, SEED_DIR, "mc")
    user = (await db.execute(select(User).where(User.login == "mc_admin"))).scalar_one()
    db.add(UserContourRole(user_id=user.id, contour="developer", role="viewer"))
    await db.commit()
    await login(client, "mc_admin")
    patch = {"value": "0.5"}
    assert (await client.patch(f"{API}/settings/G01", json=patch, headers=DEV)).status_code == 403
    assert (await client.patch(f"{API}/settings/G01", json=patch, headers=MC)).status_code == 200
    # по умолчанию — developer (первый по sort): там только чтение
    assert (await client.get(f"{API}/auth/me")).json()["role"] == "viewer"
    assert (await client.patch(f"{API}/settings/G01", json=patch)).status_code == 403


# ---------- изоляция данных ----------


async def test_reference_and_audit_are_separate(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await load_seed(db, SEED_DIR)
    await load_seed(db, SEED_DIR, "mc")
    await login(client, "both_admin")
    for h in (DEV, MC):
        assert len((await client.get(f"{API}/drivers", headers=h)).json()) == 25
        assert len((await client.get(f"{API}/positions", headers=h)).json()) == 218

    r = await client.patch(f"{API}/drivers/D01", json={"base_value": "777"}, headers=MC)
    assert r.status_code == 200
    dev = (await client.get(f"{API}/drivers/D01", headers=DEV)).json()
    mc = (await client.get(f"{API}/drivers/D01", headers=MC)).json()
    assert dev["base_value"] != mc["base_value"] and float(mc["base_value"]) == 777

    key = (await client.get(f"{API}/positions", headers=DEV)).json()[0]["key"]
    r = await client.patch(f"{API}/positions/{key}", json={"base_min": 42}, headers=DEV)
    assert r.status_code == 200
    assert (await client.get(f"{API}/positions/{key}", headers=MC)).json()["base_min"] != 42

    dev_log = (await client.get(f"{API}/audit", headers=DEV)).json()
    mc_log = (await client.get(f"{API}/audit", headers=MC)).json()
    assert [(i["entity"], i["entity_key"]) for i in dev_log["items"]] == [("position", key)]
    assert [(i["entity"], i["entity_key"]) for i in mc_log["items"]] == [("driver", "D01")]


async def test_org_import_is_separate(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await load_seed(db, SEED_DIR)
    await login(client, "both_admin")
    files = {"file": ("org-17092026.xlsx", make_org_xlsx(), XLSX)}
    up = await client.post(f"{API}/imports/org", files=files, headers=MC)
    assert up.status_code == 201, up.text
    imp_id = up.json()["id"]
    # в УК справочников не было: все должности новые, создаются в контуре УК
    assert up.json()["report"]["new"] and not up.json()["report"]["missing"]

    assert [i["id"] for i in (await client.get(f"{API}/imports/org", headers=MC)).json()] == [
        imp_id
    ]
    assert (await client.get(f"{API}/imports/org", headers=DEV)).json() == []
    r = await client.get(f"{API}/imports/org/{imp_id}/report", headers=DEV)
    assert r.status_code == 404
    assert (await client.get(f"{API}/orgchart", headers=DEV)).status_code == 404
    r = await client.get(f"{API}/orgchart", headers=MC)
    assert r.status_code == 200 and r.json()["import"]["id"] == imp_id
    r = await client.get(f"{API}/orgchart", params={"import_id": imp_id}, headers=DEV)
    assert r.status_code == 404

    # справочник Застройщика не тронут импортом в УК, журнал Застройщика пуст
    dev_positions = (await client.get(f"{API}/positions", headers=DEV)).json()
    assert len(dev_positions) == 218 and all(p["fact"] == 0 for p in dev_positions)
    assert (await client.get(f"{API}/audit", headers=DEV)).json()["total"] == 0
    assert (await client.get(f"{API}/audit", headers=MC)).json()["total"] > 0

    # и наоборот: загрузка в developer не видна в УК
    up2 = await client.post(f"{API}/imports/org", files=files, headers=DEV)
    assert up2.status_code == 201
    assert [i["id"] for i in (await client.get(f"{API}/imports/org", headers=MC)).json()] == [
        imp_id
    ]
    r = await client.get(f"{API}/orgchart", headers=MC)
    assert r.json()["import"]["id"] == imp_id


async def test_processes_and_fm_are_separate(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await login(client, "both_admin")
    files = {"file": ("bp.xlsx", make_process_xlsx(), XLSX)}
    r = await client.post(f"{API}/imports/processes", files=files, headers=MC)
    assert r.status_code == 201, r.text
    assert (await client.get(f"{API}/processes", headers=DEV)).json() == []
    assert (await client.get(f"{API}/imports/processes", headers=DEV)).json() == []
    mc = (await client.get(f"{API}/processes", headers=MC)).json()
    assert mc
    number = mc[0]["number"]
    assert (await client.get(f"{API}/processes/{number}", headers=DEV)).status_code == 404
    assert (await client.get(f"{API}/processes/{number}", headers=MC)).status_code == 200

    # тот же перечень в developer — независимая полная замена, УК не затронута
    r = await client.post(f"{API}/imports/processes", files=files, headers=DEV)
    assert r.status_code == 201 and len(r.json()["report"]["new"]) == len(mc)
    # повторная загрузка в developer с урезанным перечнем заменяет только developer
    small = {"file": ("bp.xlsx", make_process_xlsx(ROWS[:2]), XLSX)}
    confirm = await removal_confirmation(client, make_process_xlsx(ROWS[:2]), DEV)
    assert (
        await client.post(f"{API}/imports/processes", params=confirm, files=small, headers=DEV)
    ).status_code == (201)
    assert len((await client.get(f"{API}/processes", headers=DEV)).json()) == 2
    assert len((await client.get(f"{API}/processes", headers=MC)).json()) == len(mc)

    # ФМ в УК сверяет номера процессов только с перечнем УК
    fm = make_fm({1: f"Владеет: {number}"})
    r = await client.post(f"{API}/imports/fm", files={"file": ("fm.xlsx", fm, XLSX)}, headers=MC)
    assert r.status_code == 201 and r.json()["unmatched_processes"] == []


def make_fm(texts: dict[int, str]) -> bytes:
    from tests.api.test_position_profile import make_fm as _make_fm

    return _make_fm(dict(texts))


async def test_request_numbering_is_per_contour(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await load_seed(db, SEED_DIR)
    await login(client, "both_admin")
    for _ in range(2):
        assert (await client.post(f"{API}/requests", json=body(), headers=DEV)).status_code == 201
    assert await _next_number(db, "developer") == f"ЧС-{YEAR}-003"
    assert await _next_number(db, "mc") == f"УК-ЧС-{YEAR}-001"
    await db.rollback()
    db.add(mc_request(f"УК-ЧС-{YEAR}-001"))
    await db.commit()
    assert await _next_number(db, "mc") == f"УК-ЧС-{YEAR}-002"
    assert await _next_number(db, "developer") == f"ЧС-{YEAR}-003"
    await db.rollback()

    dev = (await client.get(f"{API}/requests", headers=DEV)).json()
    mc = (await client.get(f"{API}/requests", headers=MC)).json()
    assert dev["total"] == 2 and mc["total"] == 1
    assert mc["items"][0]["number"] == f"УК-ЧС-{YEAR}-001"
    assert (
        await client.get(f"{API}/requests/{dev['items'][0]['id']}", headers=MC)
    ).status_code == (404)


def mc_request(number: str) -> Request:
    return Request(
        contour="mc",
        number=number,
        request_date=date.today(),
        initiator="Инициатор УК",
        object_name="Объект УК",
        params={},
        milestones={},
    )


async def test_calc_in_mc_is_409(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    db.add(mc_request(f"УК-ЧС-{YEAR}-001"))
    await db.commit()
    rid = (await db.execute(select(Request.id))).scalar_one()
    await login(client, "mc_admin")
    detail = "Методика расчёта УК не загружена"
    for method, path, kw in (
        ("POST", "/requests", {"json": body()}),
        ("PUT", f"/requests/{rid}", {"json": body()}),
        ("POST", f"/requests/{rid}/copy", {}),
        ("POST", f"/requests/{rid}/calculate", {}),
        ("GET", "/params/schema", {}),
    ):
        r = await client.request(method, f"{API}{path}", **kw)
        assert r.status_code == 409 and r.json()["detail"] == detail, (path, r.text)
    # чтение реестра в УК работает
    assert (await client.get(f"{API}/requests")).json()["total"] == 1


async def test_compare_across_contours_is_422(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await load_seed(db, SEED_DIR)
    await add_org_import(db, {})
    await login(client, "both_admin")
    rid = (await client.post(f"{API}/requests", json=body(), headers=DEV)).json()["id"]
    v1 = (await client.post(f"{API}/requests/{rid}/calculate", headers=DEV)).json()["id"]
    v2 = (await client.post(f"{API}/requests/{rid}/calculate", headers=DEV)).json()["id"]
    src = await db.get(CalcVersion, v1)
    assert src is not None
    req = mc_request(f"УК-ЧС-{YEAR}-001")
    db.add(req)
    await db.flush()
    mv = CalcVersion(
        contour="mc",
        request_id=req.id,
        version_no=1,
        snapshot=src.snapshot,
        driver_values=src.driver_values,
        totals=src.totals,
    )
    db.add(mv)
    await db.commit()

    ok = await client.get(f"{API}/compare", params={"left": v1, "right": v2}, headers=DEV)
    assert ok.status_code == 200
    for h in (DEV, MC):
        for path in ("/compare", "/compare/export/xlsx"):
            r = await client.get(f"{API}{path}", params={"left": v1, "right": mv.id}, headers=h)
            assert r.status_code == 422, r.text
    # версия чужого контура не видна
    assert (await client.get(f"{API}/versions/{v1}", headers=MC)).status_code == 404
    assert (await client.get(f"{API}/versions/{mv.id}", headers=DEV)).status_code == 404
    r = await client.get(f"{API}/versions/{v1}/documents/catalog", headers=MC)
    assert r.status_code == 404
    assert (await client.get(f"{API}/versions/{mv.id}", headers=MC)).status_code == 200


# ---------- CLI ----------


async def test_cli_grant_and_revoke_role(db: AsyncSession, users: dict[str, str]):
    async def roles() -> dict[str, str]:
        rows = await db.execute(
            select(UserContourRole.contour, UserContourRole.role)
            .join(User, User.id == UserContourRole.user_id)
            .where(User.login == "viewer")
        )
        db.expire_all()
        return dict(rows.all())

    assert await roles() == {"developer": "viewer"}
    await asyncio.to_thread(
        cli_main, ["grant-role", "--login", "viewer", "--contour", "mc", "--role", "calc_user"]
    )
    assert await roles() == {"developer": "viewer", "mc": "calc_user"}
    await asyncio.to_thread(cli_main, ["revoke-role", "--login", "viewer", "--contour", "mc"])
    assert await roles() == {"developer": "viewer"}
    # роль admin — администратор сервиса (ADR-22): флаг is_admin, строки ролей снимаются;
    # контур не нужен (и не проверяется), логин — без учёта регистра
    await asyncio.to_thread(cli_main, ["grant-role", "--login", "VIEWER", "--role", "admin"])
    assert await roles() == {}
    assert await db.scalar(select(User.is_admin).where(User.login == "viewer")) is True
    # роль в контуре администратору сервиса не выдаётся — понятная ошибка
    try:
        await asyncio.to_thread(
            cli_main, ["grant-role", "--login", "viewer", "--contour", "mc", "--role", "viewer"]
        )
    except SystemExit as exc:
        assert "администратор сервиса" in str(exc)
    else:
        raise AssertionError("grant-role в контуре для администратора сервиса — ошибка")
    db.expire_all()
    assert await roles() == {}
    try:
        await asyncio.to_thread(
            cli_main, ["grant-role", "--login", "calc_user", "--role", "viewer"]
        )
    except SystemExit as exc:
        assert "--contour" in str(exc)
    else:
        raise AssertionError("grant-role без контура для роли в контуре — ошибка")
    try:
        await asyncio.to_thread(
            cli_main, ["grant-role", "--login", "nobody", "--contour", "mc", "--role", "viewer"]
        )
    except SystemExit as exc:
        assert "не найден" in str(exc)
    else:
        raise AssertionError("grant-role для неизвестного логина должен завершаться ошибкой")
