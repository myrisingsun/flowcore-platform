"""Миграция 0023 (спринт 29): юридические должности, формы ДИ и очередь заданий; change_log
принимает сущности legal_position и jd_template. Данные синтетические."""

from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db import models  # noqa: F401  (регистрация моделей)
from app.db.base import Base
from tests.api.test_risk_migration import alembic

TABLES = {"legal_positions", "legal_imports", "jd_templates", "jobs", "user_notifications"}
NEW_ENTITIES = ("legal_position", "jd_template")

INSERT_LOG = (
    "INSERT INTO change_log (contour, entity, entity_key, field) "
    "VALUES ('mc', :entity, '1', 'created')"
)
INSERT_POSITION = (
    "INSERT INTO legal_positions (contour, legal_entity, subdivision, name, source) "
    "VALUES ('mc', 'ООО «Синт-1»', :subdivision, 'Синт-Инженер', 'file')"
)


async def tables(db: AsyncSession) -> set[str]:
    names = set(
        (
            await db.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"))
        ).scalars()
    )
    await db.commit()
    return names & TABLES


async def entity_check(db: AsyncSession) -> str:
    definition = await db.scalar(
        text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = :n"),
        {"n": "ck_change_log_entity"},
    )
    await db.commit()
    assert definition
    return definition


async def test_upgrade_downgrade_0023(db: AsyncSession) -> None:
    try:
        assert await tables(db) == TABLES
        definition = await entity_check(db)
        assert all(f"'{e}'" in definition for e in NEW_ENTITIES)
        for entity in NEW_ENTITIES:
            await db.execute(text(INSERT_LOG), {"entity": entity})
        await db.execute(text(INSERT_POSITION), {"subdivision": ""})
        await db.commit()

        alembic("downgrade", "0022")
        assert await tables(db) == set()
        old = await entity_check(db)
        assert not any(f"'{e}'" in old for e in NEW_ENTITIES)
        assert "'process'" in old and "'risk_notification'" in old
        left = await db.scalar(
            text("SELECT count(*) FROM change_log WHERE entity IN ('legal_position','jd_template')")
        )
        await db.commit()
        assert left == 0  # записи новых сущностей удалены, ограничение пересоздано
        with pytest.raises(IntegrityError):
            await db.execute(text(INSERT_LOG), {"entity": "legal_position"})
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await tables(db) == TABLES
    assert await entity_check(db) == definition


async def test_unique_and_checks(db: AsyncSession) -> None:
    await db.execute(text(INSERT_POSITION), {"subdivision": ""})
    await db.commit()
    # то же юрлицо, подразделение и название в контуре — дубль
    with pytest.raises(IntegrityError):
        await db.execute(text(INSERT_POSITION), {"subdivision": ""})
    await db.rollback()
    # другое подразделение — отдельная запись
    await db.execute(text(INSERT_POSITION), {"subdivision": "Синт-Отдел"})
    await db.commit()
    for bad in (
        "INSERT INTO legal_positions (contour, legal_entity, name, source) "
        "VALUES ('mc', 'ООО «Синт-1»', 'Синт-Бухгалтер', 'other')",
        "INSERT INTO jobs (contour, kind, params, status) VALUES ('mc', 'jd', '{}', 'paused')",
        "INSERT INTO jobs (contour, kind, params, status) VALUES ('mc', 'xx', '{}', 'queued')",
        "INSERT INTO legal_positions (contour, legal_entity, name, source) "
        "VALUES ('nope', 'ООО «Синт-1»', 'Синт-Юрист', 'file')",
    ):
        with pytest.raises(IntegrityError):
            await db.execute(text(bad))
        await db.rollback()
    default = (
        await db.execute(
            text("SELECT subdivision, is_active FROM legal_positions WHERE subdivision = ''")
        )
    ).one()
    await db.execute(text("DELETE FROM legal_positions"))
    await db.commit()
    assert tuple(default) == ("", True)


async def test_notification_job_set_null(db: AsyncSession) -> None:
    user_id = await db.scalar(
        text("INSERT INTO users (login, password_hash) VALUES ('synt-admin', 'x') RETURNING id")
    )
    job_id = await db.scalar(
        text(
            "INSERT INTO jobs (contour, kind, params, created_by) "
            "VALUES ('mc', 'jd', '{}', :u) RETURNING id"
        ),
        {"u": user_id},
    )
    await db.execute(
        text(
            "INSERT INTO user_notifications (contour, user_id, kind, title, body, job_id) "
            "VALUES ('mc', :u, 'job_done', 'Готово', 'Пакет собран', :j)"
        ),
        {"u": user_id, "j": job_id},
    )
    await db.commit()
    status = await db.scalar(text("SELECT status FROM jobs WHERE id = :j"), {"j": job_id})
    assert status == "queued"
    await db.execute(text("DELETE FROM jobs WHERE id = :j"), {"j": job_id})
    await db.commit()
    row = (await db.execute(text("SELECT job_id, read_at FROM user_notifications"))).one()
    await db.commit()
    assert tuple(row) == (None, None)  # уведомление переживает удаление задания
    await db.execute(text("DELETE FROM user_notifications"))
    await db.commit()


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if any(t in repr(d) for t in TABLES) or "ck_change_log_entity" in repr(d)
    ]


async def test_models_match_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []


# --- 0024: индексы ленты уведомлений и поиска уведомления задания ---

NOTIFICATION_INDEXES = {
    "ix_user_notifications_user_id_contour_created_at": "(user_id, contour, created_at)",
    "ix_user_notifications_job_id": "(job_id)",
}


async def notification_indexes(db: AsyncSession) -> dict[str, str]:
    rows = await db.execute(
        text("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'user_notifications'")
    )
    await db.commit()
    return {name: definition for name, definition in rows.all() if name in NOTIFICATION_INDEXES}


async def test_upgrade_downgrade_0024(db: AsyncSession) -> None:
    try:
        found = await notification_indexes(db)
        assert set(found) == set(NOTIFICATION_INDEXES)
        for name, columns in NOTIFICATION_INDEXES.items():
            assert found[name].endswith(columns), found[name]
        alembic("downgrade", "0023")
        assert await notification_indexes(db) == {}
        assert await tables(db) == TABLES  # таблицы 0023 на месте
    finally:
        alembic("upgrade", "head")
    assert set(await notification_indexes(db)) == set(NOTIFICATION_INDEXES)
