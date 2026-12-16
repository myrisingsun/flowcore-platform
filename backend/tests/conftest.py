import os
import secrets
import subprocess
import sys
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

BACKEND_DIR = Path(__file__).resolve().parent.parent
SEED_DIR = BACKEND_DIR.parent / "docs" / "seed"
TEST_DB_URL = os.environ.get("TEST_DATABASE_URL")

# Секреты для тестов генерируются на лету, в репозитории значений нет.
os.environ.setdefault("SECRET_KEY", secrets.token_hex(32))
os.environ.setdefault("DATABASE_URL", TEST_DB_URL or "postgresql+asyncpg://unused@localhost/unused")
os.environ.setdefault("COOKIE_SECURE", "true")

requires_db = pytest.mark.skipif(
    not TEST_DB_URL,
    reason="TEST_DATABASE_URL не задан: нужен PostgreSQL 16 (postgresql+asyncpg://...)",
)


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--shard",
        default=None,
        help="Шард i/n (1 <= i <= n): round-robin по отсортированному nodeid. "
        "Альтернатива — PYTEST_SHARD_INDEX / PYTEST_SHARD_TOTAL.",
    )


def _shard(config: pytest.Config) -> tuple[int, int] | None:
    raw = config.getoption("--shard")
    if raw is None and os.environ.get("PYTEST_SHARD_TOTAL"):
        raw = f"{os.environ.get('PYTEST_SHARD_INDEX', '')}/{os.environ['PYTEST_SHARD_TOTAL']}"
    if raw is None:
        return None
    try:
        index, total = (int(part) for part in raw.split("/"))
    except ValueError:
        raise pytest.UsageError(f"--shard: ожидается i/n, получено {raw!r}") from None
    if not 1 <= index <= total:
        raise pytest.UsageError(f"--shard: нужно 1 <= i <= n, получено {raw!r}")
    return index, total


def pytest_configure(config: pytest.Config) -> None:
    _shard(config)  # неверный --shard — ошибка при старте, а не тихий полный прогон


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    for item in items:
        if "db" in item.fixturenames:
            item.add_marker(requires_db)

    shard = _shard(config)
    if shard is None:
        return
    index, total = shard
    order = {nodeid: pos for pos, nodeid in enumerate(sorted(item.nodeid for item in items))}
    keep = [item for item in items if order[item.nodeid] % total == index - 1]
    keep_ids = {id(item) for item in keep}
    deselected = [item for item in items if id(item) not in keep_ids]
    if deselected:
        config.hook.pytest_deselected(items=deselected)
    items[:] = keep


@pytest.fixture(scope="session")
def _migrated() -> None:
    """Чистая схема из миграций Alembic (downgrade base -> upgrade head)."""
    if not TEST_DB_URL:
        return
    env = {**os.environ, "DATABASE_URL": TEST_DB_URL}
    for target in (["downgrade", "base"], ["upgrade", "head"]):
        subprocess.run(  # noqa: S603
            [sys.executable, "-m", "alembic", *target], cwd=BACKEND_DIR, env=env, check=True
        )


@pytest_asyncio.fixture
async def engine(_migrated: None) -> AsyncIterator[AsyncEngine]:
    assert TEST_DB_URL
    eng = create_async_engine(TEST_DB_URL, poolclass=NullPool)
    async with eng.begin() as conn:
        await conn.execute(
            text(
                "TRUNCATE change_log, positions, drivers, subdivisions, business_units, "
                "settings, users, user_contour_roles, org_imports, org_rows, fm_imports, fm_rows, "
                "process_imports, processes, process_assessments, it_systems, it_system_functions, "
                "process_it_assessments, process_it_systems, process_edit, process_link, "
                "process_flow, process_output, "
                "legal_imports, legal_positions, jobs, user_notifications, branding, "
                "service_settings, service_images "
                "RESTART IDENTITY CASCADE"
            )
        )
        await conn.execute(  # настройки контуров, меняемые тестами S47, — к исходным значениям
            text(
                "UPDATE contours SET short_name = CASE code WHEN 'developer' THEN 'Застройщик' "
                "ELSE 'УК' END, org_name = NULL, name = CASE code WHEN 'developer' "
                "THEN 'Застройщик' ELSE 'Управляющая компания' END"
            )
        )
        risk_tables = (
            await conn.execute(
                text(
                    "SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') "
                    "FROM pg_tables WHERE schemaname = 'risk'"
                )
            )
        ).scalar()
        if risk_tables:  # схема модуля рисков (ADR-09)
            await conn.execute(text(f"TRUNCATE {risk_tables} RESTART IDENTITY CASCADE"))
    yield eng
    await eng.dispose()


@pytest_asyncio.fixture
async def db(engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    async with async_sessionmaker(engine, expire_on_commit=False)() as session:
        yield session
