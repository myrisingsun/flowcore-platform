"""Запросы и расчёты: requests, calc_versions, calc_results

Revision ID: 0003
Revises: 0002
Create Date: 2026-09-29
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

NOW = sa.text("now()")
RES_NUM = sa.Numeric(24, 10)
EMPTY = sa.text("'{}'::jsonb")


def _ts() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "requests",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("number", sa.String(20), nullable=False),
        sa.Column("request_date", sa.Date(), nullable=False),
        sa.Column("initiator", sa.String(300), nullable=False),
        sa.Column("basis", sa.Text()),
        sa.Column("object_name", sa.String(300), nullable=False),
        sa.Column("object_type", sa.String(100)),
        sa.Column("params", JSONB(), server_default=EMPTY, nullable=False),
        sa.Column("milestones", JSONB(), server_default=EMPTY, nullable=False),
        sa.Column("special_conditions", sa.Text()),
        sa.Column("copied_from_id", sa.Integer()),
        sa.Column("created_by", sa.Uuid()),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_requests")),
        sa.UniqueConstraint("number", name=op.f("uq_requests_number")),
        sa.ForeignKeyConstraint(
            ["copied_from_id"], ["requests.id"], name=op.f("fk_requests_copied_from_id_requests")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_requests_created_by_users")
        ),
    )
    op.create_table(
        "calc_versions",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("request_id", sa.Integer(), nullable=False),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column("calculated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("calculated_by", sa.Uuid()),
        sa.Column("org_import_id", sa.Integer()),
        sa.Column("snapshot", JSONB(), nullable=False),
        sa.Column("driver_values", JSONB(), nullable=False),
        sa.Column("totals", JSONB(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_calc_versions")),
        sa.UniqueConstraint("request_id", "version_no", name=op.f("uq_calc_versions_request_id")),
        sa.ForeignKeyConstraint(
            ["request_id"], ["requests.id"], name=op.f("fk_calc_versions_request_id_requests")
        ),
        sa.ForeignKeyConstraint(
            ["calculated_by"], ["users.id"], name=op.f("fk_calc_versions_calculated_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["org_import_id"],
            ["org_imports.id"],
            name=op.f("fk_calc_versions_org_import_id_org_imports"),
        ),
    )
    op.create_table(
        "calc_results",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("version_id", sa.Integer(), nullable=False),
        sa.Column("position_key", sa.String(500), nullable=False),
        sa.Column("business_unit", sa.String(200), nullable=False),
        sa.Column("subdivision", sa.String(200), nullable=False),
        sa.Column("department", sa.String(200), nullable=False),
        sa.Column("block", sa.String(300), nullable=False),
        sa.Column("position", sa.String(300), nullable=False),
        sa.Column("fact", sa.Integer(), nullable=False),
        sa.Column("norm_applied", RES_NUM),
        sa.Column("norm_status", sa.String(20), nullable=False),
        sa.Column("driver_code", sa.String(10)),
        sa.Column("driver_s0", RES_NUM),
        sa.Column("driver_s1", RES_NUM),
        sa.Column("fte_s0", RES_NUM, nullable=False),
        sa.Column("fte_s1", RES_NUM, nullable=False),
        sa.Column("units_s0", sa.Integer(), nullable=False),
        sa.Column("units_s1", sa.Integer(), nullable=False),
        sa.Column("delta_units", sa.Integer(), nullable=False),
        sa.Column("delta_fte", RES_NUM, nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_calc_results")),
        sa.ForeignKeyConstraint(
            ["version_id"],
            ["calc_versions.id"],
            name=op.f("fk_calc_results_version_id_calc_versions"),
        ),
    )
    op.create_index(
        "ix_calc_results_version_bu_sub",
        "calc_results",
        ["version_id", "business_unit", "subdivision"],
    )
    # Версия и её результаты неизменяемы (ADR-04): страховка на уровне БД.
    op.execute(
        "CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ "
        "BEGIN RAISE EXCEPTION 'Таблица % неизменяема', TG_TABLE_NAME; END $$"
    )
    for table in ("calc_versions", "calc_results"):
        op.execute(
            f"CREATE TRIGGER {table}_immutable BEFORE UPDATE OR DELETE ON {table} "
            "FOR EACH ROW EXECUTE FUNCTION forbid_mutation()"
        )


def downgrade() -> None:
    op.drop_table("calc_results")
    op.drop_table("calc_versions")
    op.drop_table("requests")
    op.execute("DROP FUNCTION forbid_mutation()")
