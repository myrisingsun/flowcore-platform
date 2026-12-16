"""Миграция 0016: таблицы увязки появляются и удаляются, назначения получают ссылки на
оргструктуру и проверку дат, связи рисков с процессами и ВНД — происхождение, change_log
принимает новые сущности (при откате их записи удаляются). Данные синтетические."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from tests.api.test_risk_migration import alembic

TABLES = {"match_aliases", "grade_rule_positions", "objects"}
LOG = (
    "INSERT INTO change_log (contour, entity, entity_key, field) "
    "VALUES ('mc', 'risk_assignment', 'k', 'created')"
)


async def tables(db: AsyncSession) -> set[str]:
    rows = await db.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'risk'"))
    await db.commit()
    return set(rows.scalars()) & TABLES


async def columns(db: AsyncSession, table: str) -> set[str]:
    rows = await db.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'risk' AND table_name = :t"
        ),
        {"t": table},
    )
    await db.commit()
    return set(rows.scalars())


async def test_upgrade_downgrade(db: AsyncSession):
    try:
        assert await tables(db) == TABLES
        assert {"org_row_id", "org_import_id", "employee_code"} <= await columns(
            db, "position_assignments"
        )
        assert "origin" in await columns(db, "risk_processes")
        await db.execute(text(LOG))
        await db.execute(
            text(
                "INSERT INTO risk.position_assignments (contour, position_key, source) "
                "VALUES ('mc', 'k', 'org')"
            )
        )
        await db.commit()
        with pytest.raises(IntegrityError):  # окончание раньше начала
            await db.execute(
                text(
                    "INSERT INTO risk.position_assignments "
                    "(contour, position_key, started_on, ended_on) "
                    "VALUES ('mc', 'k', '2026-10-02', '2026-10-01')"
                )
            )
        await db.rollback()
        with pytest.raises(IntegrityError):
            await db.execute(
                text(
                    "INSERT INTO risk.objects (contour, name, fund_type) "
                    "VALUES ('mc', 'Объект', 'office')"
                )
            )
        await db.rollback()

        alembic("downgrade", "0015")
        assert await tables(db) == set()
        assert "org_row_id" not in await columns(db, "position_assignments")
        assert "origin" not in await columns(db, "risk_vnd")
        n = await db.scalar(
            text("SELECT count(*) FROM change_log WHERE entity = 'risk_assignment'")
        )
        await db.commit()
        assert n == 0
        with pytest.raises(IntegrityError):
            await db.execute(text(LOG))
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await tables(db) == TABLES
