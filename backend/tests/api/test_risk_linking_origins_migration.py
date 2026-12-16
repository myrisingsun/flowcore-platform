"""Миграция 0017: у рисков — происхождение должности владельца и ручные/снятые должности
контроля, у «кто реагирует» — исключения (origin excluded); откат удаляет колонки
и исключения. Данные синтетические."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from tests.api.test_risk_migration import alembic

COLUMNS = {"owner_position_origin", "control_positions_manual", "control_positions_excluded"}
EXCLUDED = (
    "INSERT INTO risk.grade_rule_positions (contour, rule_no, position_key, origin) "
    "VALUES ('mc', 1, 'k', 'excluded')"
)


async def risk_columns(db: AsyncSession) -> set[str]:
    rows = await db.execute(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'risk' AND table_name = 'risks'"
        )
    )
    await db.commit()
    return set(rows.scalars()) & COLUMNS


async def test_upgrade_downgrade(db: AsyncSession):
    try:
        assert await risk_columns(db) == COLUMNS
        await db.execute(text(EXCLUDED))
        await db.commit()
        with pytest.raises(IntegrityError):
            await db.execute(
                text(
                    "INSERT INTO risk.risks (contour, code, name, owner_position_origin) "
                    "VALUES ('mc', 'R-01', 'Риск', 'file')"
                )
            )
        await db.rollback()

        alembic("downgrade", "0016")
        assert await risk_columns(db) == set()
        n = await db.scalar(text("SELECT count(*) FROM risk.grade_rule_positions"))
        await db.commit()
        assert n == 0
        with pytest.raises(IntegrityError):
            await db.execute(text(EXCLUDED))
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await risk_columns(db) == COLUMNS
