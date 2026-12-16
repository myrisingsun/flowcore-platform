"""Начальная схема: users, settings, business_units, subdivisions, drivers, positions, change_log

Revision ID: 0001
Revises:
Create Date: 2026-09-29
"""

import sqlalchemy as sa

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

NUM = sa.Numeric(18, 6)
NOW = sa.text("now()")


def _ts() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("login", sa.String(100), nullable=False),
        sa.Column("full_name", sa.String(200)),
        sa.Column("role", sa.String(20), nullable=False),
        sa.Column("password_hash", sa.String(255), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("failed_attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True)),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
        sa.UniqueConstraint("login", name=op.f("uq_users_login")),
        sa.CheckConstraint("role IN ('admin','calc_user','viewer')", name=op.f("ck_users_role")),
    )
    op.create_table(
        "settings",
        sa.Column("code", sa.String(10), nullable=False),
        sa.Column("name", sa.Text()),
        sa.Column("value", NUM),
        sa.Column("unit", sa.String(50)),
        sa.Column("comment", sa.Text()),
        *_ts(),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_settings")),
    )
    op.create_table(
        "business_units",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_business_units")),
        sa.UniqueConstraint("name", name=op.f("uq_business_units_name")),
    )
    op.create_table(
        "subdivisions",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("business_unit_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_subdivisions")),
        sa.ForeignKeyConstraint(
            ["business_unit_id"],
            ["business_units.id"],
            name=op.f("fk_subdivisions_business_unit_id_business_units"),
        ),
        sa.UniqueConstraint(
            "business_unit_id", "name", name=op.f("uq_subdivisions_business_unit_id")
        ),
    )
    op.create_table(
        "drivers",
        sa.Column("code", sa.String(10), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("unit", sa.String(50)),
        sa.Column("logic", sa.Text()),
        sa.Column("base_value", NUM),
        sa.Column("base_value_source", sa.Text()),
        *_ts(),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_drivers")),
    )
    op.create_table(
        "positions",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("key", sa.String(500), nullable=False),
        sa.Column("subdivision_id", sa.Integer(), nullable=False),
        sa.Column("department", sa.String(200), nullable=False),
        sa.Column("block", sa.String(300)),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("calc_type", sa.String(10), nullable=False),
        sa.Column("driver_code", sa.String(10)),
        sa.Column("norm_input", NUM),
        sa.Column("norm_source", sa.Text()),
        sa.Column("base_min", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("load_phase", sa.Text()),
        sa.Column("rationale", sa.Text()),
        sa.Column("fm_row_n", sa.Integer()),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_positions")),
        sa.UniqueConstraint("key", name=op.f("uq_positions_key")),
        sa.ForeignKeyConstraint(
            ["subdivision_id"],
            ["subdivisions.id"],
            name=op.f("fk_positions_subdivision_id_subdivisions"),
        ),
        sa.ForeignKeyConstraint(
            ["driver_code"], ["drivers.code"], name=op.f("fk_positions_driver_code_drivers")
        ),
        sa.CheckConstraint("calc_type IN ('fixed','driver')", name=op.f("ck_positions_calc_type")),
    )
    op.create_index(op.f("ix_positions_subdivision_id"), "positions", ["subdivision_id"])
    op.create_table(
        "change_log",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("ts", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("user_id", sa.Uuid()),
        sa.Column("entity", sa.String(20), nullable=False),
        sa.Column("entity_key", sa.String(500), nullable=False),
        sa.Column("field", sa.String(100), nullable=False),
        sa.Column("old_value", sa.Text()),
        sa.Column("new_value", sa.Text()),
        sa.Column("comment", sa.Text()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_change_log")),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_change_log_user_id_users")
        ),
        sa.CheckConstraint(
            "entity IN ('position','driver','setting')", name=op.f("ck_change_log_entity")
        ),
    )
    op.create_index("ix_change_log_entity_key", "change_log", ["entity", "entity_key", "ts"])


def downgrade() -> None:
    op.drop_table("change_log")
    op.drop_table("positions")
    op.drop_table("drivers")
    op.drop_table("subdivisions")
    op.drop_table("business_units")
    op.drop_table("settings")
    op.drop_table("users")
