"""Загрузки: org_imports, org_rows, fm_imports, fm_rows

Revision ID: 0002
Revises: 0001
Create Date: 2026-09-29
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

NOW = sa.text("now()")


def _ts() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "org_imports",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column("structure_date", sa.Date()),
        sa.Column("uploaded_by", sa.Uuid()),
        sa.Column("rows_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("report", JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_org_imports")),
        sa.ForeignKeyConstraint(
            ["uploaded_by"], ["users.id"], name=op.f("fk_org_imports_uploaded_by_users")
        ),
    )
    op.create_table(
        "org_rows",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("import_id", sa.Integer(), nullable=False),
        sa.Column("row_no", sa.Integer(), nullable=False),
        sa.Column("department", sa.String(200), nullable=False),
        sa.Column("level", sa.Integer()),
        sa.Column("fio", sa.String(300)),
        sa.Column("position_raw", sa.String(500), nullable=False),
        sa.Column("position_norm", sa.String(300), nullable=False),
        sa.Column("block", sa.String(300)),
        sa.Column("manager_fio", sa.String(300)),
        sa.Column("legal_entity", sa.String(300)),
        sa.Column("note", sa.Text()),
        sa.Column("key", sa.String(500), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_org_rows")),
        sa.ForeignKeyConstraint(
            ["import_id"],
            ["org_imports.id"],
            name=op.f("fk_org_rows_import_id_org_imports"),
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_org_rows_import_key", "org_rows", ["import_id", "key"])
    op.create_table(
        "fm_imports",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column("uploaded_by", sa.Uuid()),
        sa.Column("rows_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("matched", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("unmatched", sa.Integer(), server_default=sa.text("0"), nullable=False),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fm_imports")),
        sa.ForeignKeyConstraint(
            ["uploaded_by"], ["users.id"], name=op.f("fk_fm_imports_uploaded_by_users")
        ),
    )
    op.create_table(
        "fm_rows",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("import_id", sa.Integer(), nullable=False),
        sa.Column("n", sa.Integer(), nullable=False),
        sa.Column("block_bu", sa.Text()),
        sa.Column("department", sa.Text()),
        sa.Column("level", sa.Text()),
        sa.Column("head_position", sa.Text()),
        sa.Column("positions", sa.Text()),
        sa.Column("functions", sa.Text()),
        sa.Column("processes", sa.Text()),
        sa.Column("driver_text", sa.Text()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fm_rows")),
        sa.ForeignKeyConstraint(
            ["import_id"],
            ["fm_imports.id"],
            name=op.f("fk_fm_rows_import_id_fm_imports"),
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_fm_rows_import_n", "fm_rows", ["import_id", "n"])


def downgrade() -> None:
    op.drop_table("fm_rows")
    op.drop_table("fm_imports")
    op.drop_table("org_rows")
    op.drop_table("org_imports")
