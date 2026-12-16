"""Модуль рисков, спринт 16 — методология как версионируемый объект (FR-M-01, 05, 07, 12).

- risk.zones: правило эскалации (на кого, за какой срок) и требования к мероприятиям
  (обязателен план, срок, подтверждение контролем);
- risk.grades: нормо-срок числом и единицей (minutes | hours | work_days | months),
  текст norm_term остаётся;
- risk.methodology_versions: коэффициенты объектов (JSONB) и версия-основа черновика;
  частичные уникальные индексы «одна опубликованная и один черновик на контур».

Downgrade удаляет добавленные колонки и индексы (значения теряются).

Revision ID: 0013
Revises: 0012
Create Date: 2026-10-17
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

S = "risk"
NORM_UNITS = ("minutes", "hours", "work_days", "months")
ZONE_FLAGS = ("requires_plan", "requires_deadline", "requires_control_confirmation")


def upgrade() -> None:
    op.add_column("zones", sa.Column("escalation_to", sa.Text()), schema=S)
    op.add_column("zones", sa.Column("escalation_term", sa.Text()), schema=S)
    for name in ZONE_FLAGS:
        op.add_column(
            "zones",
            sa.Column(name, sa.Boolean(), server_default=sa.text("false"), nullable=False),
            schema=S,
        )

    op.add_column("grades", sa.Column("norm_value", sa.Integer()), schema=S)
    op.add_column("grades", sa.Column("norm_unit", sa.String(20)), schema=S)
    units = ", ".join(f"'{u}'" for u in NORM_UNITS)
    op.create_check_constraint(
        op.f("ck_grades_norm_unit"), "grades", f"norm_unit IN ({units})", schema=S
    )
    op.create_check_constraint(op.f("ck_grades_norm_value"), "grades", "norm_value > 0", schema=S)

    op.add_column(
        "methodology_versions",
        sa.Column(
            "object_coefficients",
            JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        schema=S,
    )
    op.add_column(
        "methodology_versions",
        sa.Column(
            "based_on_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.methodology_versions.id",
                ondelete="SET NULL",
                name="fk_methodology_versions_based_on_id_methodology_versions",
            ),
        ),
        schema=S,
    )
    for status in ("published", "draft"):
        op.create_index(
            f"uq_methodology_versions_one_{status}",
            "methodology_versions",
            ["contour"],
            unique=True,
            schema=S,
            postgresql_where=sa.text(f"status = '{status}'"),
        )


def downgrade() -> None:
    for status in ("published", "draft"):
        op.drop_index(f"uq_methodology_versions_one_{status}", "methodology_versions", schema=S)
    op.drop_column("methodology_versions", "based_on_id", schema=S)
    op.drop_column("methodology_versions", "object_coefficients", schema=S)
    op.drop_constraint(op.f("ck_grades_norm_value"), "grades", schema=S)
    op.drop_constraint(op.f("ck_grades_norm_unit"), "grades", schema=S)
    op.drop_column("grades", "norm_unit", schema=S)
    op.drop_column("grades", "norm_value", schema=S)
    for name in (*reversed(ZONE_FLAGS), "escalation_term", "escalation_to"):
        op.drop_column("zones", name, schema=S)
