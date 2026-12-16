"""Формы ДИ: Application в docProps/app.xml приводится к нормализованному (спринт 47).

jd_templates.docx — сохранённые формы. Если Application в app.xml отличается от
«Расчёт численности», app.xml заменяется на нормализованный (тот же, что пишет загрузка формы),
остальные части архива копируются без изменений (имена, порядок, сжатие, даты, атрибуты).
Миграция — замороженный снимок: код приложения не импортируется; совпадение константы с
jd_form проверяет тест. Лог — только число исправленных форм. Downgrade — без действий.

Revision ID: 0037
Revises: 0036
Create Date: 2026-12-17
"""

import io
import logging
import re
import zipfile

import sqlalchemy as sa

from alembic import op

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

APP_PART = "docProps/app.xml"
APPLICATION = "Расчёт численности"
APP_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"'
    ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    f"<Application>{APPLICATION}</Application></Properties>"
).encode()
APPLICATION_TAG = re.compile(rb"<Application>(.*?)</Application>", re.DOTALL)


def fix_form(data: bytes) -> bytes | None:
    """Форма с исправленным app.xml; None — менять нечего (нет app.xml, не zip, Application свой)."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as src:
            if APP_PART not in src.namelist():
                return None
            found = APPLICATION_TAG.search(src.read(APP_PART))
            if found and found.group(1) == APPLICATION.encode():
                return None
            out = io.BytesIO()
            with zipfile.ZipFile(out, "w") as dst:
                for info in src.infolist():
                    body = APP_XML if info.filename == APP_PART else src.read(info)
                    dst.writestr(info, body)
            return out.getvalue()
    except zipfile.BadZipFile:
        return None


def upgrade() -> None:
    bind = op.get_bind()
    fixed = 0
    for row_id, docx in bind.execute(sa.text("SELECT id, docx FROM jd_templates")).all():
        new = fix_form(bytes(docx))
        if new is not None:
            bind.execute(
                sa.text("UPDATE jd_templates SET docx = :d WHERE id = :i"),
                {"d": new, "i": row_id},
            )
            fixed += 1
    log.info("jd_templates: исправлено форм %d", fixed)


def downgrade() -> None:
    pass
