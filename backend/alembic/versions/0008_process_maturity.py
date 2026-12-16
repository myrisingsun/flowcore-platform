"""Зрелость процессов (спринт 11): process_assessments — история оценок 0–5 (CMMI) по номеру
процесса в контуре; change_log принимает entity 'process_maturity'.

FK на processes нет намеренно: перечень заменяется при импорте целиком, а оценки по номеру
переживают повторный импорт. Оценки номеров, которых нет в текущем перечне, в API не участвуют.

Revision ID: 0008
Revises: 0007
Create Date: 2026-09-29
"""

import sqlalchemy as sa

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "process_assessments",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("level", sa.SmallInteger(), nullable=False),
        sa.Column("comment", sa.Text()),
        sa.Column("assessed_by", sa.Uuid()),
        sa.Column(
            "assessed_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_assessments")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_assessments_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["assessed_by"], ["users.id"], name=op.f("fk_process_assessments_assessed_by_users")
        ),
        sa.CheckConstraint("level BETWEEN 0 AND 5", name=op.f("ck_process_assessments_level")),
    )
    op.create_index(
        "ix_process_assessments_contour_number_at",
        "process_assessments",
        ["contour", "process_number", sa.text("assessed_at DESC")],
    )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"),
        "change_log",
        "entity IN ('position','driver','setting','process_maturity')",
    )


def downgrade() -> None:
    op.execute("DELETE FROM change_log WHERE entity = 'process_maturity'")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", "entity IN ('position','driver','setting')"
    )
    op.drop_index("ix_process_assessments_contour_number_at", table_name="process_assessments")
    op.drop_table("process_assessments")
