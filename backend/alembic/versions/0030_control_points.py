"""Контрольные точки процессной модели (спринт 38, ADR-28).

control_point — справочник точек контура: название, вид (milestone / control / decision —
«Веха», «Контроль», «Решение»), описание, порядок создания. Уникальность — (contour, name_key):
name_key — нормализованное название (trim, пробелы, casefold — считает только
services.control_points.name_key).

process_control_point — привязка точки к процессу: номер процесса без FK на processes
(удаление процесса привязку не трогает — «разрыв», как связи ADR-25), точка (FK с ON DELETE
CASCADE: удаление точки с привязками сервис пропускает только с подтверждением),
ответственная должность ключом (responsible_key, пусто — владелец процесса), примечание,
порядок в процессе. Одна точка у процесса — один раз.

change_log принимает entity 'control_point' (действие и id точки); привязки — entity
'process', поле 'control_point' (счётчики, без названий). name, description и note —
свободные тексты: в логи и change_log не пишутся.

Downgrade удаляет обе таблицы и записи change_log о точках и привязках.

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-06
"""

import sqlalchemy as sa

from alembic import op

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template','branding','user'"
)
NEW_ENTITIES = "'control_point'"

POINT_CHECKS = {
    "kind": "kind IN ('milestone','control','decision')",
    "name_length": "char_length(name) BETWEEN 1 AND 200",
    "description_length": "description IS NULL OR char_length(description) <= 2000",
}
LINK_CHECKS = {
    "note_length": "note IS NULL OR char_length(note) <= 2000",
}


def _common_columns() -> list[sa.Column[object]]:
    return [
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "control_point",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        *_common_columns(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_control_point")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_control_point_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_control_point_created_by_users"),
            ondelete="SET NULL",
        ),
        *(
            sa.CheckConstraint(expr, name=op.f(f"ck_control_point_{name}"))
            for name, expr in POINT_CHECKS.items()
        ),
        sa.UniqueConstraint("contour", "name_key", name="uq_control_point_name"),
    )
    op.create_table(
        "process_control_point",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("control_point_id", sa.BigInteger(), nullable=False),
        sa.Column("responsible_key", sa.String(500), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        *_common_columns(),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_control_point")),
        sa.ForeignKeyConstraint(
            ["contour"],
            ["contours.code"],
            name=op.f("fk_process_control_point_contour_contours"),
        ),
        sa.ForeignKeyConstraint(
            ["control_point_id"],
            ["control_point.id"],
            name=op.f("fk_process_control_point_control_point_id_control_point"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_process_control_point_created_by_users"),
            ondelete="SET NULL",
        ),
        *(
            sa.CheckConstraint(expr, name=op.f(f"ck_process_control_point_{name}"))
            for name, expr in LINK_CHECKS.items()
        ),
        sa.UniqueConstraint(
            "contour", "process_number", "control_point_id", name="uq_process_control_point"
        ),
    )
    op.create_index("ix_process_control_point_point", "process_control_point", ["control_point_id"])
    op.create_index(
        "ix_process_control_point_responsible",
        "process_control_point",
        ["contour", "responsible_key"],
    )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")  # noqa: S608
    op.execute("DELETE FROM change_log WHERE entity = 'process' AND field = 'control_point'")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_index("ix_process_control_point_responsible", table_name="process_control_point")
    op.drop_index("ix_process_control_point_point", table_name="process_control_point")
    op.drop_table("process_control_point")
    op.drop_table("control_point")
