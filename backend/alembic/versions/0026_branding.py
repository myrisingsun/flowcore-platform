"""Логотип контура (спринт 31, ADR-21).

- branding: contour (PK, FK contours), mode (default / hidden / custom), image (PNG,
  перекодированный сервером), width, height, updated_at, updated_by (FK users, SET NULL);
  при mode = custom изображение обязательно. Нет строки — стандартный логотип.
- change_log принимает entity 'branding' (поле logo, старый и новый режим; байтов нет).

ПДн в таблице нет. Downgrade удаляет таблицу и записи change_log сущности branding.

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-04
"""

import sqlalchemy as sa

from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template'"
)
NEW_ENTITIES = "'branding'"


def upgrade() -> None:
    op.create_table(
        "branding",
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("mode", sa.String(10), nullable=False),
        sa.Column("image", sa.LargeBinary()),
        sa.Column("width", sa.Integer()),
        sa.Column("height", sa.Integer()),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("updated_by", sa.Uuid()),
        sa.PrimaryKeyConstraint("contour", name=op.f("pk_branding")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_branding_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["updated_by"],
            ["users.id"],
            ondelete="SET NULL",
            name=op.f("fk_branding_updated_by_users"),
        ),
        sa.CheckConstraint("mode IN ('default','hidden','custom')", name=op.f("ck_branding_mode")),
        sa.CheckConstraint(
            "mode <> 'custom' OR image IS NOT NULL", name=op.f("ck_branding_custom_image")
        ),
    )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")  # noqa: S608
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_table("branding")
