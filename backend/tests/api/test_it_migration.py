"""Миграция 0010: ИТ-шкала 0–3 -> 1–5 по методологии заказчика (пересчёт и пометка в comment),
downgrade — обратно. Данные синтетические."""

import os
import subprocess
import sys

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import BACKEND_DIR, TEST_DB_URL

MARK = "[пересчитано со шкалы 0–3: было {}]"


def alembic(*args: str) -> None:
    env = {**os.environ, "DATABASE_URL": TEST_DB_URL or ""}
    subprocess.run(  # noqa: S603
        [sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR, env=env, check=True
    )


async def rows(db: AsyncSession) -> list[tuple[str, int, str | None]]:
    r = await db.execute(
        text("SELECT process_number, automation, comment FROM process_it_assessments ORDER BY id")
    )
    await db.commit()
    return [tuple(x) for x in r.all()]  # type: ignore[misc]


async def insert(db: AsyncSession, values: list[tuple[str, int, str | None]]) -> None:
    for number, automation, comment in values:
        await db.execute(
            text(
                "INSERT INTO process_it_assessments (contour, process_number, automation, comment) "
                "VALUES ('developer', :n, :a, :c)"
            ),
            {"n": number, "a": automation, "c": comment},
        )
    await db.commit()


async def test_upgrade_downgrade_rescales(db: AsyncSession):
    try:
        alembic("downgrade", "0009")
        await insert(
            db,
            [("1.1", 0, None), ("1.2", 1, "Excel"), ("1.3", 2, "  "), ("1.4", 3, "Полная")],
        )
        await db.execute(
            text(
                "INSERT INTO change_log (contour, entity, entity_key, field, old_value, new_value)"
                " VALUES ('developer', 'process_it', '1.4', 'automation', NULL, '3')"
            )
        )
        await db.commit()

        alembic("upgrade", "0010")
        assert await rows(db) == [
            ("1.1", 1, MARK.format(0)),
            ("1.2", 2, "Excel " + MARK.format(1)),
            ("1.3", 3, MARK.format(2)),
            ("1.4", 5, "Полная " + MARK.format(3)),
        ]
        # журнал не пересчитывается
        log = await db.execute(text("SELECT new_value FROM change_log WHERE entity_key = '1.4'"))
        assert log.scalar_one() == "3"
        await db.rollback()
        # новая шкала: 4 допустим, 0 и 6 — нет
        await insert(db, [("1.5", 4, None)])
        for bad in (0, 6):
            with pytest.raises(IntegrityError):
                await insert(db, [("1.6", bad, None)])
            await db.rollback()

        alembic("downgrade", "0009")
        assert await rows(db) == [
            ("1.1", 0, None),
            ("1.2", 1, "Excel"),
            ("1.3", 2, None),
            ("1.4", 3, "Полная"),
            ("1.5", 2, None),  # 4 -> 2
        ]
        with pytest.raises(IntegrityError):
            await insert(db, [("1.6", 4, None)])
        await db.rollback()
    finally:
        alembic("upgrade", "head")
