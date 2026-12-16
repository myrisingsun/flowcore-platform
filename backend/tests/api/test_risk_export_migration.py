"""Миграция 0015: таблицы выгрузок и обратной загрузки появляются и удаляются, change_log
принимает entity risk_export (при откате записи удаляются). Данные синтетические."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from tests.api.test_risk_migration import alembic

TABLES = {"exports", "export_reimports"}
LOG = (
    "INSERT INTO change_log (contour, entity, entity_key, field) "
    "VALUES ('mc', 'risk_export', '1', 'book_v3')"
)


async def tables(db: AsyncSession) -> set[str]:
    rows = await db.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'risk'"))
    await db.commit()
    return set(rows.scalars()) & TABLES


async def test_upgrade_downgrade(db: AsyncSession):
    try:
        assert await tables(db) == TABLES
        export_id = await db.scalar(
            text(
                "INSERT INTO risk.exports (contour, file_name) VALUES ('mc', 'v3plus.xlsx') "
                "RETURNING id"
            )
        )
        await db.execute(
            text(
                "INSERT INTO risk.export_reimports (contour, export_id, file_name) "
                "VALUES ('mc', :e, 'v3plus.xlsx')"
            ),
            {"e": export_id},
        )
        await db.execute(text(LOG))
        await db.commit()
        baseline = await db.scalar(text("SELECT baseline FROM risk.exports"))
        applied = await db.scalar(text("SELECT applied FROM risk.export_reimports"))
        await db.commit()
        assert (baseline, applied) == ({}, [])

        alembic("downgrade", "0014")
        assert await tables(db) == set()
        n = await db.scalar(text("SELECT count(*) FROM change_log WHERE entity = 'risk_export'"))
        await db.commit()
        assert n == 0
        with pytest.raises(IntegrityError):
            await db.execute(text(LOG))
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await tables(db) == TABLES
