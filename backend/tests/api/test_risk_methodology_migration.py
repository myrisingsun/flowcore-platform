"""Миграция 0013: поля зон, грейдов и версии методологии появляются и удаляются; частичные
уникальные индексы — одна опубликованная и один черновик на контур. Данные синтетические."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from tests.api.test_risk_migration import alembic

NEW_COLUMNS = {
    ("zones", "escalation_to"),
    ("zones", "escalation_term"),
    ("zones", "requires_plan"),
    ("zones", "requires_deadline"),
    ("zones", "requires_control_confirmation"),
    ("grades", "norm_value"),
    ("grades", "norm_unit"),
    ("methodology_versions", "object_coefficients"),
    ("methodology_versions", "based_on_id"),
}
INDEXES = {"uq_methodology_versions_one_published", "uq_methodology_versions_one_draft"}
VERSION = "INSERT INTO risk.methodology_versions (contour, number, status) VALUES ('mc', :n, :s)"


async def columns(db: AsyncSession) -> set[tuple[str, str]]:
    rows = await db.execute(
        text(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_schema = 'risk'"
        )
    )
    await db.commit()
    return {(t, c) for t, c in rows.all()} & NEW_COLUMNS


async def indexes(db: AsyncSession) -> set[str]:
    rows = await db.execute(text("SELECT indexname FROM pg_indexes WHERE schemaname = 'risk'"))
    await db.commit()
    return set(rows.scalars()) & INDEXES


async def insert(db: AsyncSession, number: str, status: str) -> None:
    await db.execute(text(VERSION), {"n": number, "s": status})
    await db.commit()


async def test_upgrade_downgrade(db: AsyncSession):
    try:
        assert await columns(db) == NEW_COLUMNS
        assert await indexes(db) == INDEXES
        await insert(db, "1.0", "published")
        await insert(db, "1.1", "draft")
        await insert(db, "0.9", "archived")
        await insert(db, "0.8", "archived")  # архивных — сколько угодно
        for number, status in (("2.0", "published"), ("2.1", "draft")):
            with pytest.raises(IntegrityError):
                await insert(db, number, status)
            await db.rollback()
        coefs = await db.scalar(
            text("SELECT object_coefficients FROM risk.methodology_versions WHERE number = '1.0'")
        )
        await db.commit()
        assert coefs == {}

        alembic("downgrade", "0012")
        assert await columns(db) == set() and await indexes(db) == set()
        await insert(db, "2.0", "published")  # без индекса вторая опубликованная возможна
        await db.execute(text("DELETE FROM risk.methodology_versions WHERE number = '2.0'"))
        await db.commit()

        alembic("upgrade", "0013")
        assert await columns(db) == NEW_COLUMNS
        assert await indexes(db) == INDEXES
        flags = await db.scalar(
            text(
                "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'risk' "
                "AND table_name = 'zones' AND column_name LIKE 'requires_%' "
                "AND is_nullable = 'NO' AND column_default = 'false'"
            )
        )
        await db.commit()
        assert flags == 3
        with pytest.raises(IntegrityError):  # единица нормо-срока — из перечня
            await db.execute(
                text(
                    "INSERT INTO risk.grades (contour, version_id, code, norm_value, norm_unit) "
                    "SELECT 'mc', id, 'A', 3, 'days' FROM risk.methodology_versions LIMIT 1"
                )
            )
        await db.rollback()
    finally:
        alembic("upgrade", "head")
