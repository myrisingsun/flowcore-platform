"""Карта бизнес-процессов: process_imports, processes

Revision ID: 0005
Revises: 0004
Create Date: 2026-09-29
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

NOW = sa.text("now()")


def upgrade() -> None:
    op.create_table(
        "process_imports",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column("uploaded_by", sa.Uuid()),
        sa.Column("rows_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("report", JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_imports")),
        sa.ForeignKeyConstraint(
            ["uploaded_by"], ["users.id"], name=op.f("fk_process_imports_uploaded_by_users")
        ),
    )
    op.create_table(
        "processes",
        sa.Column("number", sa.String(50), nullable=False),
        sa.Column("parent_number", sa.String(50)),
        sa.Column("depth", sa.Integer(), nullable=False),
        sa.Column("sort", sa.Integer(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("kind", sa.String(200)),
        sa.Column("business_unit", sa.String(200)),
        sa.Column("responsible_unit", sa.Text()),
        sa.Column("owner", sa.Text()),
        sa.Column("manager", sa.Text()),
        sa.Column("methodologist", sa.Text()),
        sa.Column("it_level", sa.Text()),
        sa.Column("direction", sa.Text()),
        sa.Column("map_code", sa.String(100)),
        sa.Column("note", sa.Text()),
        sa.Column(
            "needs_clarification", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
        sa.PrimaryKeyConstraint("number", name=op.f("pk_processes")),
    )
    op.create_index("ix_processes_sort", "processes", ["sort"])


def downgrade() -> None:
    op.drop_table("processes")
    op.drop_table("process_imports")
