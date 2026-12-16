"""Модуль рисков, спринт 18 — выгрузка «v3+» и обратная загрузка (FR-E-01…06).

- risk.exports: метаданные выгрузки книги «v3+» (кто, когда, снимок, версия методологии,
  фильтры, число рисков) и значения листа 3 на момент выгрузки (baseline JSONB) — по ним
  обратная загрузка отличает правку в файле от правки в сервисе после выгрузки;
- risk.export_reimports: загруженный обратно файл — дифф (JSONB) и выборочное применение
  (кто, когда, какие элементы);
- change_log принимает entity 'risk_export' (выгрузки и применение файла).

Downgrade удаляет таблицы и записи журнала выгрузок.

Revision ID: 0015
Revises: 0014
Create Date: 2026-10-17
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

S = "risk"
ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question'"
)
NEW_ENTITY = "'risk_export'"


def _jsonb(name: str) -> sa.Column:
    return sa.Column(name, JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False)


def _ts(name: str = "created_at") -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def _contour(table: str) -> sa.Column:
    return sa.Column(
        "contour",
        sa.String(20),
        sa.ForeignKey("contours.code", name=f"fk_{table}_contour_contours"),
        nullable=False,
    )


def upgrade() -> None:
    op.create_table(
        "exports",
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour("exports"),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column(
            "created_by", sa.Uuid(), sa.ForeignKey("users.id", name="fk_exports_created_by_users")
        ),
        _ts(),
        sa.Column(
            "version_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.methodology_versions.id",
                ondelete="SET NULL",
                name="fk_exports_version_id_methodology_versions",
            ),
        ),
        sa.Column(
            "snapshot_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.snapshots.id", ondelete="SET NULL", name="fk_exports_snapshot_id_snapshots"
            ),
        ),
        _jsonb("filters"),
        sa.Column("risks", sa.Integer(), server_default=sa.text("0"), nullable=False),
        _jsonb("baseline"),
        sa.PrimaryKeyConstraint("id", name="pk_exports"),
        schema=S,
    )
    op.create_index("ix_exports_contour_id", "exports", ["contour", "id"], schema=S)

    op.create_table(
        "export_reimports",
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour("export_reimports"),
        sa.Column(
            "export_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.exports.id", ondelete="CASCADE", name="fk_export_reimports_export_id_exports"
            ),
            nullable=False,
        ),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column(
            "uploaded_by",
            sa.Uuid(),
            sa.ForeignKey("users.id", name="fk_export_reimports_uploaded_by_users"),
        ),
        _ts(),
        _jsonb("diff"),
        sa.Column("applied_at", sa.DateTime(timezone=True)),
        sa.Column(
            "applied_by",
            sa.Uuid(),
            sa.ForeignKey("users.id", name="fk_export_reimports_applied_by_users"),
        ),
        sa.Column("applied", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_export_reimports"),
        schema=S,
    )
    op.create_index(
        "ix_export_reimports_contour_id", "export_reimports", ["contour", "id"], schema=S
    )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITY})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITY})")  # noqa: S608
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_index("ix_export_reimports_contour_id", "export_reimports", schema=S)
    op.drop_table("export_reimports", schema=S)
    op.drop_index("ix_exports_contour_id", "exports", schema=S)
    op.drop_table("exports", schema=S)
