"""ИТ-зрелость (спринт 12): справочник ИТ-систем контура, «касание функционала» (системы ×
процессы), история оценок автоматизации процесса 0–3 и текущий набор систем процесса;
change_log принимает entity 'it_system' и 'process_it'.

Номера процессов хранятся без FK на processes (перечень заменяется при импорте целиком,
как в 0008). Связи с системой — составным FK (it_system_id, contour): система выбирается
только в своём контуре (ADR-08); удаление системы удаляет её связи.

Revision ID: 0009
Revises: 0008
Create Date: 2026-09-29
"""

import sqlalchemy as sa

from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "it_systems",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("vendor", sa.String(300)),
        sa.Column("kind", sa.String(200)),
        sa.Column("description", sa.Text()),
        sa.Column("owner", sa.Text()),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_it_systems")),
        sa.UniqueConstraint("id", "contour", name=op.f("uq_it_systems_id_contour")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_it_systems_contour_contours")
        ),
    )
    op.create_index(
        "uq_it_systems_contour_lower_name",
        "it_systems",
        ["contour", sa.text("lower(name)")],
        unique=True,
    )

    op.create_table(
        "it_system_functions",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("it_system_id", sa.Integer(), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("note", sa.Text()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_it_system_functions")),
        sa.ForeignKeyConstraint(
            ["it_system_id"],
            ["it_systems.id"],
            name=op.f("fk_it_system_functions_it_system_id_it_systems"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "it_system_id", "process_number", name=op.f("uq_it_system_functions_system_number")
        ),
    )

    op.create_table(
        "process_it_assessments",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("automation", sa.SmallInteger(), nullable=False),
        sa.Column("comment", sa.Text()),
        sa.Column("assessed_by", sa.Uuid()),
        sa.Column(
            "assessed_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_it_assessments")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_it_assessments_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["assessed_by"],
            ["users.id"],
            name=op.f("fk_process_it_assessments_assessed_by_users"),
        ),
        sa.CheckConstraint(
            "automation BETWEEN 0 AND 3", name=op.f("ck_process_it_assessments_automation")
        ),
    )
    op.create_index(
        "ix_process_it_assessments_contour_number_at",
        "process_it_assessments",
        ["contour", "process_number", sa.text("assessed_at DESC")],
    )

    op.create_table(
        "process_it_systems",
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("it_system_id", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint(
            "contour", "process_number", "it_system_id", name=op.f("pk_process_it_systems")
        ),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_it_systems_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["it_system_id", "contour"],
            ["it_systems.id", "it_systems.contour"],
            name=op.f("fk_process_it_systems_system_contour_it_systems"),
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_process_it_systems_it_system_id", "process_it_systems", ["it_system_id"])

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"),
        "change_log",
        "entity IN ('position','driver','setting','process_maturity','it_system','process_it')",
    )


def downgrade() -> None:
    op.execute("DELETE FROM change_log WHERE entity IN ('it_system','process_it')")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"),
        "change_log",
        "entity IN ('position','driver','setting','process_maturity')",
    )
    op.drop_index("ix_process_it_systems_it_system_id", table_name="process_it_systems")
    op.drop_table("process_it_systems")
    op.drop_index(
        "ix_process_it_assessments_contour_number_at", table_name="process_it_assessments"
    )
    op.drop_table("process_it_assessments")
    op.drop_table("it_system_functions")
    op.drop_index("uq_it_systems_contour_lower_name", table_name="it_systems")
    op.drop_table("it_systems")
