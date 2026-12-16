"""Настройки сервиса и контуров (спринт 47): миграция 0035, тексты, /public/settings, /auth/me,
журнал без значений. Данные синтетические."""

from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
import pytest
import pytest_asyncio
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.db.base import Base
from app.db.models import ChangeLog
from app.db.session import get_session
from app.main import create_app
from tests.api.conftest import PASSWORD
from tests.api.test_risk_migration import alembic

API = "/api/v1"
PUBLIC = f"{API}/public/settings"
ADMIN = f"{API}/admin/settings"
SLOTS = {"login_logo", "login_photo_1", "login_photo_2", "login_photo_3"}
DEFAULT_NAME = "Расчёт численности"
DEFAULT_TAGLINE = "HR-функция · внутренний инструмент"

Factory = Callable[[str], Awaitable[httpx.AsyncClient]]


@pytest_asyncio.fixture
async def login_as(
    engine: AsyncEngine, db: AsyncSession, users: dict[str, str]
) -> AsyncIterator[Factory]:
    maker = async_sessionmaker(engine, expire_on_commit=False)
    opened: list[httpx.AsyncClient] = []

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    async def factory(login: str) -> httpx.AsyncClient:
        app = create_app()
        app.dependency_overrides[get_session] = _session
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test")
        opened.append(c)
        if login != "anonymous":
            r = await c.post(f"{API}/auth/login", json={"login": login, "password": PASSWORD})
            assert r.status_code == 200
        return c

    yield factory
    for c in opened:
        await c.aclose()


# ---- миграция и модель ----


async def _short_names(db: AsyncSession) -> dict[str, str]:
    rows = await db.execute(text("SELECT code, short_name FROM contours"))
    result = {c: s for c, s in rows.all()}
    await db.commit()
    return result


async def test_migration_upgrade_downgrade(db: AsyncSession) -> None:
    try:
        alembic("downgrade", "0034")
        tables = await db.scalar(
            text(
                "SELECT count(*) FROM pg_tables "
                "WHERE tablename IN ('service_settings','service_images')"
            )
        )
        await db.commit()
        assert tables == 0
    finally:
        alembic("upgrade", "head")
    # таблицы и короткие названия контуров после повторного подъёма
    assert await _short_names(db) == {"developer": "Застройщик", "mc": "УК"}
    assert await db.scalar(text("SELECT count(*) FROM service_settings")) == 0
    assert await db.scalar(text("SELECT count(*) FROM service_images")) == 0
    await db.commit()


async def test_checks(db: AsyncSession) -> None:
    for bad in (
        "INSERT INTO service_settings (id, service_name) VALUES (2, 'Синт')",
        "INSERT INTO service_settings (id, service_name) VALUES (1, '  ')",
        "INSERT INTO service_images (slot, image, media_type, width, height) "
        "VALUES ('other', '\\x00', 'image/png', 1, 1)",
        "INSERT INTO service_images (slot, image, media_type, width, height) "
        "VALUES ('login_logo', '\\x00', 'image/gif', 1, 1)",
    ):
        with pytest.raises(IntegrityError):
            await db.execute(text(bad))
        await db.rollback()


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if any(k in repr(d) for k in ("service_", "ck_change_log_entity", "short_name", "org_name"))
    ]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


# ---- API ----


async def test_public_defaults(login_as: Factory) -> None:
    anon = await login_as("anonymous")
    r = await anon.get(PUBLIC)
    assert r.status_code == 200
    body = r.json()
    assert body["service_name"] == DEFAULT_NAME
    assert body["tagline"] == DEFAULT_TAGLINE
    assert body["images"] == {slot: 0 for slot in SLOTS}
    assert r.headers["cache-control"] == "no-cache"
    assert "updated_by" not in body and "updated_at" not in body


async def test_admin_roundtrip(login_as: Factory) -> None:
    admin = await login_as("admin")
    r = await admin.put(ADMIN, json={"service_name": "  Синт-Сервис  ", "tagline": ""})
    assert r.status_code == 200
    assert r.json()["service_name"] == "Синт-Сервис"
    assert r.json()["tagline"] == ""
    assert set(r.json()["images"]) == SLOTS
    assert {c["code"] for c in r.json()["contours"]} == {"developer", "mc"}
    got = await admin.get(ADMIN)
    assert got.json()["service_name"] == "Синт-Сервис"
    anon = await login_as("anonymous")
    assert (await anon.get(PUBLIC)).json()["service_name"] == "Синт-Сервис"
    assert (await admin.get(f"{API}/auth/me")).json()["service_name"] == "Синт-Сервис"


async def test_admin_validation(login_as: Factory) -> None:
    admin = await login_as("admin")
    for body in (
        {"service_name": "", "tagline": ""},
        {"service_name": "   ", "tagline": ""},
        {"service_name": "а" * 81, "tagline": ""},
        {"service_name": "Синт", "tagline": "б" * 121},
        {"service_name": "Синт", "tagline": "", "extra": 1},
    ):
        assert (await admin.put(ADMIN, json=body)).status_code == 422, body
    contour = f"{ADMIN}/contours/developer"
    ok = {"name": "Синт", "short_name": "Синт", "org_name": None}
    for patch in (
        {"short_name": "в" * 21},
        {"name": ""},
        {"name": "г" * 61},
        {"org_name": "д" * 121},
    ):
        assert (await admin.put(contour, json={**ok, **patch})).status_code == 422, patch
    assert (await admin.put(contour, json={**ok, "extra": 1})).status_code == 422
    assert (await admin.put(contour, json=ok)).status_code == 200


async def test_contour_settings(login_as: Factory) -> None:
    admin = await login_as("admin")
    url = f"{ADMIN}/contours/mc"
    r = await admin.put(url, json={"name": "Синт-УК", "short_name": "Синт", "org_name": "  "})
    assert r.status_code == 200
    mc = next(c for c in r.json()["contours"] if c["code"] == "mc")
    assert mc["name"] == "Синт-УК" and mc["org_name"] is None
    assert mc["logo"] == {"mode": "default", "version": 0}

    def mc_role(me: dict[str, Any]) -> dict[str, Any]:
        return next(c for c in me["contours"] if c["code"] == "mc")

    role = mc_role((await admin.get(f"{API}/auth/me")).json())
    assert (role["name"], role["short_name"], role["org_name"]) == ("Синт-УК", "Синт", None)
    await admin.put(
        url, json={"name": "Синт-УК", "short_name": "Синт", "org_name": "ООО Синт-Пример"}
    )
    role = mc_role((await admin.get(f"{API}/auth/me")).json())
    assert role["org_name"] == "ООО Синт-Пример"
    r = await admin.put(
        f"{ADMIN}/contours/xx", json={"name": "Синт", "short_name": "Синт", "org_name": None}
    )
    assert r.status_code == 404


_REQUESTS: list[tuple[str, str, dict[str, Any] | None]] = [
    ("GET", ADMIN, None),
    ("PUT", ADMIN, {"service_name": "Синт", "tagline": ""}),
    (
        "PUT",
        f"{ADMIN}/contours/developer",
        {"name": "Синт", "short_name": "Синт", "org_name": None},
    ),
]


async def test_roles(login_as: Factory) -> None:
    for login, status in (("calc_user", 403), ("viewer", 403), ("anonymous", 401)):
        c = await login_as(login)
        for method, url, body in _REQUESTS:
            r = await c.request(method, url, json=body)
            assert r.status_code == status, (login, method, url)


async def test_no_store(login_as: Factory) -> None:
    admin = await login_as("admin")
    for method, url, body in _REQUESTS:
        r = await admin.request(method, url, json=body)
        assert r.headers["cache-control"] == "no-store", (method, url)
    r = await admin.put(f"{ADMIN}/contours/xx", json=_REQUESTS[2][2])
    assert r.headers["cache-control"] == "no-store"
    anon = await login_as("anonymous")
    assert (await anon.get(ADMIN)).headers["cache-control"] == "no-store"


async def test_change_log_without_values(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    await admin.put(ADMIN, json={"service_name": "Синт-Сервис", "tagline": "Синт-подпись"})
    # то же самое второй раз — изменений нет, записей не прибавится
    await admin.put(ADMIN, json={"service_name": "Синт-Сервис", "tagline": "Синт-подпись"})
    await admin.put(
        f"{ADMIN}/contours/mc",
        json={"name": "Синт-УК", "short_name": "Синт", "org_name": "ООО Синт-Пример"},
    )
    rows = (await db.scalars(select(ChangeLog).where(ChangeLog.entity == "service"))).all()
    await db.commit()
    assert {(r.entity_key, r.field) for r in rows} == {
        ("settings", "service_name"),
        ("settings", "tagline"),
        ("mc", "name"),
        ("mc", "short_name"),
        ("mc", "org_name"),
    }
    assert len(rows) == 5
    assert all(r.old_value is None and r.new_value is None for r in rows)
    assert {r.contour for r in rows if r.entity_key == "settings"} == {"developer"}
    assert {r.contour for r in rows if r.entity_key == "mc"} == {"mc"}
    for contour in ("developer", "mc"):
        page = await admin.get(f"{API}/audit", headers={"X-Contour": contour})
        assert page.status_code == 200
        assert all(i["entity"] != "service" for i in page.json()["items"])
