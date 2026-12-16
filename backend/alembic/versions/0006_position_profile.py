"""Профиль должности: fm_rows.requirements, fm_row_processes, positions.requirements_note

Revision ID: 0006
Revises: 0005
Create Date: 2026-09-29
"""

import sqlalchemy as sa

from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("fm_rows", sa.Column("requirements", sa.Text()))
    op.add_column("positions", sa.Column("requirements_note", sa.Text()))
    op.create_table(
        "fm_row_processes",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("fm_row_id", sa.BigInteger(), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("role", sa.String(20), nullable=False),
        sa.Column("raw", sa.Text()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fm_row_processes")),
        sa.ForeignKeyConstraint(
            ["fm_row_id"],
            ["fm_rows.id"],
            name=op.f("fk_fm_row_processes_fm_row_id_fm_rows"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "fm_row_id", "process_number", name=op.f("uq_fm_row_processes_fm_row_id")
        ),
        sa.CheckConstraint(
            "role IN ('owner','participant')", name=op.f("ck_fm_row_processes_role")
        ),
    )
    op.create_index("ix_fm_row_processes_number", "fm_row_processes", ["process_number"])


def downgrade() -> None:
    op.drop_table("fm_row_processes")
    op.drop_column("positions", "requirements_note")
    op.drop_column("fm_rows", "requirements")
