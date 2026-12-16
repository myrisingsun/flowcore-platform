"""Настройки сервиса и организаций (спринт 47): таблицы service_settings и service_images,
contours.short_name / org_name, сущность журнала service.

service_settings — не больше одной строки (id = 1): название сервиса и подпись страницы входа.
service_images — слоты страницы входа (логотип и три фото); нет строки — слот пуст.
contours.short_name — короткое название для переключателя контура (developer — «Застройщик»,
mc — «УК»), contours.org_name — название организации для шапки (NULL — шапка показывает
название сервиса). Значения change_log для entity = 'service' — NULL (тексты не логируются).

Downgrade: удаляются записи change_log о настройках, таблицы и столбцы, возвращается CHECK.

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-11
"""

import sqlalchemy as sa

from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template','branding','user',"
    "'control_point','condition','condition_value','scenario','process_artifact',"
    "'external_party'"
)
NEW_ENTITIES = "'service'"
S = "service_settings"
I = "service_images"  # noqa: E741


def upgrade() -> None:
    op.create_table(
        S,
        sa.Column("id", sa.SmallInteger(), nullable=False),
        sa.Column("service_name", sa.String(80), nullable=False),
        sa.Column("tagline", sa.String(120), server_default="", nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{S}")),
        sa.ForeignKeyConstraint(
            ["updated_by"], ["users.id"], name=op.f(f"fk_{S}_updated_by_users"), ondelete="SET NULL"
        ),
        sa.CheckConstraint("id = 1", name=op.f(f"ck_{S}_single_row")),
        sa.CheckConstraint(
            "char_length(btrim(service_name)) BETWEEN 1 AND 80", name=op.f(f"ck_{S}_service_name")
        ),
    )
    op.create_table(
        I,
        sa.Column("slot", sa.String(20), nullable=False),
        sa.Column("image", sa.LargeBinary(), nullable=False),
        sa.Column("media_type", sa.String(20), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        sa.PrimaryKeyConstraint("slot", name=op.f(f"pk_{I}")),
        sa.ForeignKeyConstraint(
            ["updated_by"], ["users.id"], name=op.f(f"fk_{I}_updated_by_users"), ondelete="SET NULL"
        ),
        sa.CheckConstraint(
            "slot IN ('login_logo','login_photo_1','login_photo_2','login_photo_3')",
            name=op.f(f"ck_{I}_slot"),
        ),
        sa.CheckConstraint(
            "media_type IN ('image/png','image/jpeg')", name=op.f(f"ck_{I}_media_type")
        ),
    )
    op.add_column("contours", sa.Column("short_name", sa.String(20), nullable=True))
    op.add_column("contours", sa.Column("org_name", sa.String(120), nullable=True))
    op.execute(
        "UPDATE contours SET short_name = CASE code WHEN 'developer' THEN 'Застройщик' ELSE 'УК' END"
    )
    op.alter_column("contours", "short_name", nullable=False)

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_column("contours", "org_name")
    op.drop_column("contours", "short_name")
    op.drop_table(I)
    op.drop_table(S)
