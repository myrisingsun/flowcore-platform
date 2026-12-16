"""Миграция 0037: Application в app.xml сохранённых форм ДИ приводится к нормализованному;
остальные части архива не меняются. Данные синтетические («Синт-…»)."""

import importlib.util
import io
import zipfile
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import jd_form
from app.services.jd_render import SAMPLE_CONTEXT, render_docx
from tests.api.test_risk_migration import alembic
from tests.conftest import BACKEND_DIR
from tests.unit.test_jd_form import accept, make_docx, members, rebuild

FOREIGN = "Синт-Офис"
APP = "docProps/app.xml"
MIGRATION = Path(BACKEND_DIR) / "alembic/versions/0037_jd_forms_app_props.py"


def load_migration():
    spec = importlib.util.spec_from_file_location("migration_0037", MIGRATION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def foreign_form() -> bytes:
    stored = accept(make_docx("{{ position }}"))
    app = members(stored)[APP]
    return rebuild(stored, {APP: app.replace(jd_form.APPLICATION.encode(), FOREIGN.encode())})


def infos(data: bytes) -> list[tuple[str, int, tuple[int, ...], int]]:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return [(i.filename, i.compress_type, i.date_time, i.external_attr) for i in z.infolist()]


async def add_form(db: AsyncSession, version: int, docx: bytes) -> None:
    await db.execute(
        text(
            "INSERT INTO jd_templates (contour, version, file_name, docx, sections) "
            "VALUES ('mc', :v, 'Синт-форма.docx', :d, '{}')"
        ),
        {"v": version, "d": docx},
    )


async def stored(db: AsyncSession, version: int) -> bytes:
    data = (
        await db.execute(
            text("SELECT docx FROM jd_templates WHERE contour = 'mc' AND version = :v"),
            {"v": version},
        )
    ).scalar_one()
    await db.commit()
    return bytes(data)


def test_frozen_constants_match_jd_form() -> None:
    """Замороженный снимок миграции совпадает с тем, что пишет загрузка формы сегодня."""
    migration = load_migration()
    assert migration.APP_XML == jd_form._APP_XML
    assert migration.APPLICATION == jd_form.APPLICATION


def test_fix_form_unit() -> None:
    migration = load_migration()
    own = accept(make_docx("{{ position }}"))
    assert migration.fix_form(own) is None
    assert migration.fix_form(b"not a zip") is None


async def test_foreign_application_normalized(db: AsyncSession) -> None:
    try:
        alembic("downgrade", "0036")
        old = foreign_form()
        own = accept(make_docx("{{ position }}"))
        await add_form(db, 1, old)
        await add_form(db, 2, own)
        await db.commit()

        alembic("upgrade", "head")
        fixed = await stored(db, 1)
        jd_form.assert_normalized(fixed)  # проверка пакета проходит
        assert render_docx(fixed, SAMPLE_CONTEXT)  # ДИ собирается
        before, after = members(old), members(fixed)
        assert after[APP] == jd_form._APP_XML
        assert {k: v for k, v in after.items() if k != APP} == {
            k: v for k, v in before.items() if k != APP
        }
        assert infos(fixed) == infos(old)  # имена, порядок, сжатие, даты, атрибуты
        assert await stored(db, 2) == own  # своя форма не тронута

        alembic("downgrade", "0036")  # downgrade — без действий
        assert await stored(db, 1) == fixed
        alembic("upgrade", "head")  # повторный подъём идемпотентен
        assert await stored(db, 1) == fixed
        assert await stored(db, 2) == own
    finally:
        await db.rollback()
        await db.execute(text("DELETE FROM jd_templates"))
        await db.commit()
        alembic("upgrade", "head")


async def test_empty_table(db: AsyncSession) -> None:
    try:
        await db.execute(text("DELETE FROM jd_templates"))
        await db.commit()
        alembic("downgrade", "0036")
        alembic("upgrade", "head")
    finally:
        alembic("upgrade", "head")
