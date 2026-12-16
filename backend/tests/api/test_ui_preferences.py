"""Настройки интерфейса пользователя (спринт 25): столбцы таблиц — только свои, без контура."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
import pytest
import pytest_asyncio
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.db.base import Base
from app.db.models import ChangeLog, UiPreference, User
from app.db.session import get_session
from app.main import create_app
from app.services.ui_preferences import MAX_PER_USER
from tests.api.conftest import PASSWORD
from tests.api.test_risk_migration import alembic

URL = "/api/v1/me/ui-preferences"
KEY = "table:risk.registry"
VALUE = {"hidden": ["owner", "due_plan"], "widths": {"name": 320, "code": 96}}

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
            r = await c.post("/api/v1/auth/login", json={"login": login, "password": PASSWORD})
            assert r.status_code == 200
        return c

    yield factory
    for c in opened:
        await c.aclose()


async def test_put_get_list_delete(login_as: Factory, db: AsyncSession) -> None:
    c = await login_as("viewer")
    assert (await c.get(f"{URL}/{KEY}")).status_code == 404

    r = await c.put(f"{URL}/{KEY}", json=VALUE)
    assert r.status_code == 200
    body = r.json()
    assert body["key"] == KEY and body["value"] == VALUE and body["updated_at"]
    assert r.headers["cache-control"] == "no-store"

    r = await c.get(f"{URL}/{KEY}")
    assert r.status_code == 200 and r.json()["value"] == VALUE
    assert r.headers["cache-control"] == "no-store"

    # upsert: та же строка, новое значение и время
    first = body["updated_at"]
    r = await c.put(f"{URL}/{KEY}", json={"hidden": [], "widths": {"name": 40}})
    assert r.status_code == 200
    assert r.json()["value"] == {"hidden": [], "widths": {"name": 40}}
    assert r.json()["updated_at"] >= first
    count = await db.scalar(select(func.count()).select_from(UiPreference))
    await db.commit()
    assert count == 1

    # поля по умолчанию — пустые
    r = await c.put(f"{URL}/table:requests", json={})
    assert r.json()["value"] == {"hidden": [], "widths": {}}

    r = await c.get(URL, params={"prefix": "table:"})
    assert r.status_code == 200
    assert [p["key"] for p in r.json()] == ["table:requests", KEY]
    assert r.headers["cache-control"] == "no-store"
    assert [p["key"] for p in (await c.get(URL)).json()] == ["table:requests", KEY]
    r = await c.get(URL, params={"prefix": "table:risk."})
    assert [p["key"] for p in r.json()] == [KEY]

    assert (await c.delete(f"{URL}/{KEY}")).status_code == 204
    assert (await c.get(f"{URL}/{KEY}")).status_code == 404
    assert (await c.delete(f"{URL}/{KEY}")).status_code == 204  # сброс идемпотентен

    # UI-предпочтения не пишутся в журнал изменений
    logged = await db.scalar(select(func.count()).select_from(ChangeLog))
    await db.commit()
    assert logged == 0


async def test_prefix_is_literal(login_as: Factory) -> None:
    """«_» в префиксе — не шаблон LIKE."""
    c = await login_as("viewer")
    await c.put(f"{URL}/table:a_b", json={})
    await c.put(f"{URL}/table:axb", json={})
    r = await c.get(URL, params={"prefix": "table:a_"})
    assert [p["key"] for p in r.json()] == ["table:a_b"]


@pytest.mark.parametrize("contour", [None, "developer", "mc"])
async def test_any_role_without_contour(login_as: Factory, contour: str | None) -> None:
    """Не данные контура: роль и X-Contour не влияют; настройки одни на пользователя."""
    headers = {"X-Contour": contour} if contour else {}
    for login in ("viewer", "calc_user", "admin"):
        c = await login_as(login)
        r = await c.put(f"{URL}/{KEY}", json=VALUE, headers=headers)
        assert r.status_code == 200, login
        other = {"X-Contour": "mc"} if contour != "mc" else {}
        assert (await c.get(f"{URL}/{KEY}", headers=other)).json()["value"] == VALUE


async def test_isolation_between_users(login_as: Factory) -> None:
    viewer = await login_as("viewer")
    admin = await login_as("admin")
    await viewer.put(f"{URL}/{KEY}", json=VALUE)

    assert (await admin.get(f"{URL}/{KEY}")).status_code == 404
    assert (await admin.get(URL)).json() == []
    # admin сохраняет и сбрасывает свою — настройка viewer не меняется
    await admin.put(f"{URL}/{KEY}", json={"hidden": ["code"], "widths": {}})
    assert (await admin.delete(f"{URL}/{KEY}")).status_code == 204
    assert (await viewer.get(f"{URL}/{KEY}")).json()["value"] == VALUE


async def test_anonymous_401(login_as: Factory) -> None:
    c = await login_as("anonymous")
    for method, url in [
        ("GET", URL),
        ("GET", f"{URL}/{KEY}"),
        ("PUT", f"{URL}/{KEY}"),
        ("DELETE", f"{URL}/{KEY}"),
    ]:
        r = await c.request(method, url, json=VALUE if method == "PUT" else None)
        assert r.status_code == 401, (method, url)


@pytest.mark.parametrize(
    "key",
    [
        "risk.registry",  # без префикса
        "table:",  # пустой идентификатор
        "table:Risk",  # верхний регистр
        "table:-risk",  # первый символ
        "table:risk registry",
        "orgchart:view",  # пока только таблицы
        "table:%",
        "table:a%",
        "table:" + "a" * 102,  # длиннее шаблона (107 знаков)
    ],
)
async def test_invalid_key_422(login_as: Factory, key: str) -> None:
    c = await login_as("viewer")
    assert (await c.put(f"{URL}/{key}", json=VALUE)).status_code == 422
    assert (await c.get(f"{URL}/{key}")).status_code == 422
    assert (await c.delete(f"{URL}/{key}")).status_code == 422


async def test_key_length_limit(login_as: Factory) -> None:
    c = await login_as("viewer")
    key = "table:" + "a" * 101  # 107 знаков — предел шаблона
    assert (await c.put(f"{URL}/{key}", json=VALUE)).status_code == 200


@pytest.mark.parametrize("prefix", ["", "risk", "table:A", "orgchart:", "table:%", "table:a%"])
async def test_invalid_prefix_422(login_as: Factory, prefix: str) -> None:
    c = await login_as("viewer")
    assert (await c.get(URL, params={"prefix": prefix})).status_code == 422


@pytest.mark.parametrize(
    "value",
    [
        {**VALUE, "order": ["code"]},  # лишнее поле
        {"hidden": "code"},
        {"hidden": [""]},
        {"hidden": ["a" * 65]},
        {"hidden": ["bad key"]},
        {"hidden": [f"c{i}" for i in range(101)]},
        {"widths": {"name": 39}},
        {"widths": {"name": 2001}},
        {"widths": {"name": "300"}},
        {"widths": {"name": 300.5}},
        {"widths": {"name": True}},
        {"widths": {"bad key": 100}},
        {"widths": {f"c{i}": 100 for i in range(101)}},
        [],
    ],
)
async def test_invalid_value_422(login_as: Factory, value: Any) -> None:
    c = await login_as("viewer")
    assert (await c.put(f"{URL}/{KEY}", json=value)).status_code == 422
    assert (await c.get(f"{URL}/{KEY}")).status_code == 404


async def test_hidden_deduplicated(login_as: Factory) -> None:
    """Дубликаты в hidden убираются до проверки лимита; ширина скрытого столбца допустима."""
    c = await login_as("viewer")
    hidden = ["owner", "code", "owner", *[f"c{i}" for i in range(98)], "code"] * 2
    r = await c.put(f"{URL}/{KEY}", json={"hidden": hidden, "widths": {"owner": 120}})
    assert r.status_code == 200
    assert r.json()["value"] == {
        "hidden": ["owner", "code", *[f"c{i}" for i in range(98)]],
        "widths": {"owner": 120},
    }


async def test_value_limits_accepted(login_as: Factory) -> None:
    c = await login_as("viewer")
    value = {
        "hidden": [f"c{i}" for i in range(100)],
        "widths": {f"c.{i}-x_{'a' * 50}": 40 + i * 19 for i in range(100)},
    }
    r = await c.put(f"{URL}/{KEY}", json=value)
    assert r.status_code == 200 and r.json()["value"] == value


async def test_limit_per_user(login_as: Factory, db: AsyncSession) -> None:
    c = await login_as("viewer")
    other = await login_as("admin")
    user_id = await db.scalar(select(User.id).where(User.login == "viewer"))
    db.add_all(
        UiPreference(user_id=user_id, key=f"table:t{i}", value={"hidden": [], "widths": {}})
        for i in range(MAX_PER_USER - 1)
    )
    await db.commit()

    assert (await c.put(f"{URL}/{KEY}", json=VALUE)).status_code == 200  # 200-я
    r = await c.put(f"{URL}/table:extra", json=VALUE)
    assert r.status_code == 409
    assert r.headers["cache-control"] == "no-store"
    assert (await c.put(f"{URL}/{KEY}", json={})).status_code == 200  # изменение — можно
    assert len((await c.get(URL)).json()) == MAX_PER_USER
    assert (await other.put(f"{URL}/table:extra", json=VALUE)).status_code == 200  # лимит свой
    assert (await c.delete(f"{URL}/{KEY}")).status_code == 204
    assert (await c.put(f"{URL}/table:extra", json=VALUE)).status_code == 200


async def test_limit_parallel_inserts(login_as: Factory, db: AsyncSession) -> None:
    """Параллельные PUT на 200-й и 201-й ключ: ровно один проходит; обновления
    существующей настройки на пределе — без 409."""
    c = await login_as("viewer")
    user_id = await db.scalar(select(User.id).where(User.login == "viewer"))
    db.add_all(
        UiPreference(user_id=user_id, key=f"table:t{i}", value={"hidden": [], "widths": {}})
        for i in range(MAX_PER_USER - 1)
    )
    await db.commit()

    for attempt in range(3):
        keys = [f"table:new{attempt}-a", f"table:new{attempt}-b"]
        codes = sorted(
            r.status_code
            for r in await asyncio.gather(*(c.put(f"{URL}/{k}", json=VALUE) for k in keys))
        )
        assert codes == [200, 409], attempt
        count = await db.scalar(
            select(func.count()).select_from(UiPreference).where(UiPreference.user_id == user_id)
        )
        await db.commit()
        assert count == MAX_PER_USER
        await db.execute(delete(UiPreference).where(UiPreference.key.in_(keys)))
        await db.commit()

    await c.put(f"{URL}/{KEY}", json=VALUE)  # 200-я
    updates = await asyncio.gather(
        *(c.put(f"{URL}/{KEY}", json={"widths": {"name": 40 + i}}) for i in range(5))
    )
    assert [r.status_code for r in updates] == [200] * 5


async def test_cascade_on_user_delete(login_as: Factory, db: AsyncSession) -> None:
    c = await login_as("viewer")
    await c.put(f"{URL}/{KEY}", json=VALUE)
    await db.execute(delete(User).where(User.login == "viewer"))
    await db.commit()
    count = await db.scalar(select(func.count()).select_from(UiPreference))
    await db.commit()
    assert count == 0


async def _table_exists(db: AsyncSession) -> bool:
    n = await db.scalar(
        text("SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename = :t"),
        {"t": "ui_preferences"},
    )
    await db.commit()
    return bool(n)


async def test_migration_upgrade_downgrade(db: AsyncSession) -> None:
    try:
        assert await _table_exists(db)
        alembic("downgrade", "0018")
        assert not await _table_exists(db)
    finally:
        alembic("upgrade", "head")
    assert await _table_exists(db)


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [d for d in compare_metadata(ctx, Base.metadata) if "ui_preferences" in repr(d)]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    """Фикстура db — маркер requires_db: без TEST_DATABASE_URL тест пропускается."""
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []
