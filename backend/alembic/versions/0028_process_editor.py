"""Редактор карты процессов (спринт 33, ADR-23).

processes: нормативный срок исполнения — duration_value (numeric(8,2), ≥ 0, пусто — не задан)
и duration_unit (days — календарные дни, workdays — рабочие дни, hours — часы; по умолчанию
days); trigger — условие или инициирующее событие (свободный текст как поля ADR-12: в логи
и change_log не пишется).

process_edit.field: версии правок всех полей карточки, кроме номера, родителя и типа —
к name / owner / manager / methodologist добавляются map_code, business_unit,
responsible_unit, it_level, direction, note, duration (значение и единица одной версией),
trigger.

Downgrade удаляет версии правок новых полей, возвращает CHECK и удаляет столбцы.

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-05
"""

import sqlalchemy as sa

from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None

OLD_FIELDS = "'name','owner','manager','methodologist'"
NEW_FIELDS = (
    "'map_code','business_unit','responsible_unit','it_level','direction','note',"
    "'duration','trigger'"
)


def upgrade() -> None:
    op.add_column("processes", sa.Column("duration_value", sa.Numeric(8, 2)))
    op.add_column(
        "processes",
        sa.Column("duration_unit", sa.String(10), server_default=sa.text("'days'"), nullable=False),
    )
    op.add_column("processes", sa.Column("trigger", sa.Text()))
    op.create_check_constraint(
        op.f("ck_processes_duration_value"), "processes", "duration_value >= 0"
    )
    op.create_check_constraint(
        op.f("ck_processes_duration_unit"),
        "processes",
        "duration_unit IN ('days','workdays','hours')",
    )

    op.drop_constraint(op.f("ck_process_edit_field"), "process_edit", type_="check")
    op.create_check_constraint(
        op.f("ck_process_edit_field"), "process_edit", f"field IN ({OLD_FIELDS},{NEW_FIELDS})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM process_edit WHERE field IN ({NEW_FIELDS})")
    op.drop_constraint(op.f("ck_process_edit_field"), "process_edit", type_="check")
    op.create_check_constraint(
        op.f("ck_process_edit_field"), "process_edit", f"field IN ({OLD_FIELDS})"
    )
    op.drop_constraint(op.f("ck_processes_duration_unit"), "processes", type_="check")
    op.drop_constraint(op.f("ck_processes_duration_value"), "processes", type_="check")
    for col in ("trigger", "duration_unit", "duration_value"):
        op.drop_column("processes", col)
