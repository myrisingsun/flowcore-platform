"""Юридические должности, формы должностных инструкций и очередь заданий (спринт 29).

legal_imports / legal_positions — связка «юрлицо — подразделение — должность — ставка»;
management_key — ключ должности оргструктуры без FK (ADR-15). jd_templates — версии формы ДИ
(.docx), текущая — с максимальной version. jobs — очередь фоновых заданий, user_notifications —
уведомления о их завершении (job_id обнуляется при удалении задания). change_log принимает
entity 'legal_position' и 'jd_template'.

ФИО в новых таблицах нет. Downgrade удаляет таблицы вместе с данными и записи change_log
новых сущностей.

Revision ID: 0023
Revises: 0022
Create Date: 2026-11-02
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process'"
)
NEW_ENTITIES = "'legal_position','jd_template'"


def upgrade() -> None:
    op.create_table(
        "legal_imports",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column("rows_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("uploaded_by", sa.Uuid()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_legal_imports")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_legal_imports_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by"], ["users.id"], name=op.f("fk_legal_imports_uploaded_by_users")
        ),
    )
    op.create_index("ix_legal_imports_contour_id", "legal_imports", ["contour", "id"])

    op.create_table(
        "legal_positions",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("legal_entity", sa.String(300), nullable=False),
        sa.Column("subdivision", sa.String(300), server_default=sa.text("''"), nullable=False),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("rate", sa.Numeric(7, 2)),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("management_key", sa.String(500)),
        sa.Column("functions", sa.Text()),
        sa.Column("requirements", sa.Text()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_legal_positions")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_legal_positions_contour_contours")
        ),
        sa.CheckConstraint("source IN ('file','manual')", name=op.f("ck_legal_positions_source")),
        sa.UniqueConstraint(
            "contour",
            "legal_entity",
            "subdivision",
            "name",
            name="uq_legal_positions_contour_entity_subdivision_name",
        ),
    )

    op.create_table(
        "jd_templates",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("file_name", sa.String(300), nullable=False),
        sa.Column("docx", sa.LargeBinary(), nullable=False),
        sa.Column("sections", JSONB(), nullable=False),
        sa.Column("created_by", sa.Uuid()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_jd_templates")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_jd_templates_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_jd_templates_created_by_users")
        ),
        sa.UniqueConstraint("contour", "version", name="uq_jd_templates_contour_version"),
    )

    op.create_table(
        "jobs",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("params", JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("status", sa.String(20), server_default=sa.text("'queued'"), nullable=False),
        sa.Column("total", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("done", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("summary", JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("error", sa.Text()),
        sa.Column("result_name", sa.String(300)),
        sa.Column("created_by", sa.Uuid()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_jobs")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_jobs_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_jobs_created_by_users")
        ),
        sa.CheckConstraint("kind IN ('jd')", name=op.f("ck_jobs_kind")),
        sa.CheckConstraint(
            "status IN ('queued','running','done','failed','canceled')",
            name=op.f("ck_jobs_status"),
        ),
    )
    op.create_index("ix_jobs_status_created_at", "jobs", ["status", "created_at"])

    op.create_table(
        "user_notifications",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("job_id", sa.Uuid()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("read_at", sa.DateTime(timezone=True)),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_notifications")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_user_notifications_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            ondelete="CASCADE",
            name=op.f("fk_user_notifications_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["jobs.id"],
            ondelete="SET NULL",
            name=op.f("fk_user_notifications_job_id_jobs"),
        ),
        sa.CheckConstraint(
            "kind IN ('job_done','job_failed')", name=op.f("ck_user_notifications_kind")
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
    op.drop_table("user_notifications")
    op.drop_table("jobs")
    op.drop_table("jd_templates")
    op.drop_table("legal_positions")
    op.drop_table("legal_imports")
