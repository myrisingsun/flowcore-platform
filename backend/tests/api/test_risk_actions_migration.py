"""Миграция 0018 (спринт 20): поля мероприятий, статус «Подтверждено», происхождение связей
с рисками, таблицы переносов, доказательств, задач, уведомлений и настроек, флаг «Нет
плана» у риска; откат переводит «Подтверждено» в «Выполнено» и удаляет добавленное.
Данные синтетические."""

from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import CheckConstraint, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db import models, risk_models  # noqa: F401  (регистрация моделей)
from app.db.base import Base
from tests.api.test_risk_migration import alembic

TABLES = {
    "action_legal_entities",
    "action_due_changes",
    "action_evidence",
    "risk_tasks",
    "notifications",
    "notification_settings",
}
ACTION_COLUMNS = {"due_plan", "responsible_position_key", "merged_into_id", "confirmed_at"}


async def state(db: AsyncSession) -> tuple[set[str], set[str], bool]:
    tables = set(
        (
            await db.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'risk'"))
        ).scalars()
    )
    columns = set(
        (
            await db.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = 'risk' AND table_name = 'actions'"
                )
            )
        ).scalars()
    )
    plan = await db.scalar(
        text(
            "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'risk' "
            "AND table_name = 'risks' AND column_name = 'plan_gaps'"
        )
    )
    await db.commit()
    return tables & TABLES, columns & ACTION_COLUMNS, bool(plan)


async def test_upgrade_downgrade(db: AsyncSession):
    insert = (
        "INSERT INTO risk.actions (contour, code, name, origin, status) "
        "VALUES ('mc', :code, 'Мера', 'manual', :status)"
    )
    try:
        assert await state(db) == (TABLES, ACTION_COLUMNS, True)
        await db.execute(text(insert), {"code": "M-0001", "status": "confirmed"})
        await db.commit()
        with pytest.raises(IntegrityError):
            await db.execute(text("UPDATE risk.actions SET budget = -1 WHERE code = 'M-0001'"))
        await db.rollback()

        alembic("downgrade", "0017")
        assert await state(db) == (set(), set(), False)
        status = await db.scalar(text("SELECT status FROM risk.actions WHERE code = 'M-0001'"))
        await db.commit()
        assert status == "done"
        with pytest.raises(IntegrityError):
            await db.execute(text(insert), {"code": "M-0002", "status": "confirmed"})
        await db.rollback()
    finally:
        await db.execute(text("DELETE FROM risk.actions"))
        await db.commit()
        alembic("upgrade", "head")
    assert await state(db) == (TABLES, ACTION_COLUMNS, True)


S20_TABLES = {*TABLES, "actions", "action_risks"}


def _schema(item: Any) -> str | None:
    if isinstance(item, list):  # правки колонки: [(op, schema, table, column, ...)]
        return _schema(item[0])
    obj = item[1]
    if obj is None or isinstance(obj, str):  # (op, schema, table, ...)
        return obj
    table = getattr(obj, "table", obj)
    return getattr(table, "schema", None)


def _risk_diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn, opts={"include_schemas": True})
    return [d for d in compare_metadata(ctx, Base.metadata) if _schema(d) == "risk"]


async def test_models_match_migrations(db: AsyncSession, engine: AsyncEngine):
    """Модели схемы risk совпадают с миграциями (autogenerate не видит расхождений), а
    check-ограничения таблиц спринта 20 объявлены в моделях с теми же именами."""
    async with engine.connect() as conn:
        assert await conn.run_sync(_risk_diff) == []
    rows = await db.execute(
        text(
            "SELECT t.relname, c.conname FROM pg_constraint c "
            "JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace "
            "WHERE n.nspname = 'risk' AND c.contype = 'c' AND t.relname = ANY(:tables)"
        ),
        {"tables": sorted(S20_TABLES)},
    )
    in_db = {(t, c) for t, c in rows.all()}
    await db.commit()
    declared = {
        (table.name, str(c.name))
        for table in Base.metadata.tables.values()
        if table.schema == "risk" and table.name in S20_TABLES
        for c in table.constraints
        if isinstance(c, CheckConstraint)
    }
    assert in_db == declared
