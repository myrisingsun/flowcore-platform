"""Миграция 0012: схема risk создаётся и удаляется, change_log принимает сущности модуля,
снимки неизменяемы. Данные синтетические."""

import importlib.util
import os
import subprocess
import sys
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import risk_models as rm
from app.domain.risk import strip_notes, strip_parens
from tests.conftest import BACKEND_DIR, TEST_DB_URL

TABLES = sum(1 for t in rm.Base.metadata.tables.values() if t.schema == rm.SCHEMA)
TABLES_0012 = TABLES - 12  # 0014: grade_rule_risks; 0015: exports, export_reimports;
# 0016: match_aliases, grade_rule_positions, objects; 0018: action_legal_entities,
# action_due_changes, action_evidence, risk_tasks, notifications, notification_settings

LOG = (
    "INSERT INTO change_log (contour, entity, entity_key, field) "
    "VALUES ('mc', 'risk_import', '1', 'created')"
)


def alembic(*args: str) -> None:
    env = {**os.environ, "DATABASE_URL": TEST_DB_URL or ""}
    subprocess.run(  # noqa: S603
        [sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR, env=env, check=True
    )


async def risk_tables(db: AsyncSession) -> int:
    n = await db.scalar(text("SELECT count(*) FROM pg_tables WHERE schemaname = 'risk'"))
    await db.commit()
    return int(n or 0)


async def test_upgrade_downgrade(db: AsyncSession):
    try:
        assert await risk_tables(db) == TABLES
        await db.execute(text(LOG))
        version = await db.scalar(
            text(
                "INSERT INTO risk.methodology_versions (contour, number, status) "
                "VALUES ('mc', '1.0', 'published') RETURNING id"
            )
        )
        await db.execute(
            text(
                "INSERT INTO risk.snapshots (contour, snapshot_date, kind, version_id, payload) "
                "VALUES ('mc', current_date, 'committee', :v, '{}')"
            ),
            {"v": version},
        )
        await db.commit()
        with pytest.raises(DBAPIError):
            await db.execute(text("UPDATE risk.snapshots SET kind = 'manual'"))
        await db.rollback()

        alembic("downgrade", "0011")
        assert await risk_tables(db) == 0
        n = await db.scalar(text("SELECT count(*) FROM change_log WHERE entity = 'risk_import'"))
        assert n == 0  # записи модуля удаляются вместе со схемой
        with pytest.raises(IntegrityError):
            await db.execute(text(LOG))
        await db.rollback()

        alembic("upgrade", "0012")
        assert await risk_tables(db) == TABLES_0012
    finally:
        alembic("upgrade", "head")


def _migration_0014() -> Any:
    path = BACKEND_DIR / "alembic" / "versions" / "0014_risk_matrix.py"
    spec = importlib.util.spec_from_file_location("migration_0014", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SAMPLES = (
    "Главный инженер (Тестов Т.Т.)",
    "Главный инженер (врио) [уточнить]",
    "Служба качества (Т.Т. Тестов); Инженер  по охране труда",
    "  Директор [уточнить: статус] (Тестов Т. Т.), ",
    "(Тестов Т.Т.)",
    "Без скобок.",
    "Двойные ((вложенные)) скобки",
)


async def test_0014_strip_notes_sql_matches_python(db: AsyncSession):
    """SQL очистки ПДн в 0014 даёт тот же результат, что strip_notes (и strip_parens)."""
    m = _migration_0014()
    for sample in SAMPLES:
        notes = await db.scalar(
            text(f"SELECT {m.STRIP_NOTES_SQL.format(col='CAST(:v AS text)')}"), {"v": sample}
        )
        assert notes == (strip_notes(sample) or None), sample
        parens = await db.scalar(
            text(f"SELECT {m.STRIP_PARENS_SQL.format(col='CAST(:v AS text)')}"), {"v": sample}
        )
        assert parens == strip_parens(sample), sample


async def test_0014_cleans_loaded_personal_data(db: AsyncSession):
    """Данные, загруженные до 0014, очищаются миграцией: тексты и пометки без скобок."""
    try:
        alembic("downgrade", "0013")
        await db.execute(
            text(
                "INSERT INTO risk.risks (contour, code, name, owner_text, control_text) "
                "VALUES ('mc', 'R-01', 'Риск', 'Главный инженер (Тестов Т.Т.) [уточнить]', "
                "'Служба (Т.Т. Тестов)')"
            )
        )
        await db.execute(
            text(
                "INSERT INTO risk.data_quality_flags (contour, entity, entity_key, field, kind, "
                "text) VALUES ('mc', 'risk', 'R-01', 'owner', 'clarify', "
                "'Директор [уточнить (Тестов Т.Т.)')"
            )
        )
        await db.commit()
        alembic("upgrade", "head")
        row = (await db.execute(text("SELECT owner_text, control_text FROM risk.risks"))).one()
        assert tuple(row) == ("Главный инженер", "Служба")
        flag = await db.scalar(text("SELECT text FROM risk.data_quality_flags"))
        assert flag == "Директор [уточнить"
        await db.commit()
    finally:
        alembic("upgrade", "head")
