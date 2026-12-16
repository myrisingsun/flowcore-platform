"""Ручные правки процесса (спринт 26, ADR-14): process_edit — версии правок полей
«название / владелец / менеджер / методолог» по номеру процесса в контуре; change_log
принимает entity 'process'.

FK на processes нет намеренно: перечень заменяется при импорте целиком (delete + insert),
связь логическая по (contour, process_number). Правки накладываются на перечень после
каждой загрузки; правки номеров, которых нет в файле, остаются в истории.

Значения правок (old_value / new_value) могут содержать ФИО (ADR-12, ADR-14): в change_log
пишется только поле и версия.

Downgrade удаляет таблицу и записи change_log с entity 'process'.

Revision ID: 0020
Revises: 0019
Create Date: 2026-10-23
"""

import sqlalchemy as sa

from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification'"
)
NEW_ENTITY = "'process'"


def upgrade() -> None:
    op.create_table(
        "process_edit",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("field", sa.String(20), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("old_value", sa.Text()),
        sa.Column("new_value", sa.Text()),
        sa.Column("author_login", sa.String(100)),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_edit")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_edit_contour_contours")
        ),
        sa.CheckConstraint(
            "field IN ('name','owner','manager','methodologist')",
            name=op.f("ck_process_edit_field"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_process_edit_version")),
        sa.UniqueConstraint(
            "contour",
            "process_number",
            "field",
            "version",
            name="uq_process_edit_contour_number_field_version",
        ),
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
    op.drop_table("process_edit")
