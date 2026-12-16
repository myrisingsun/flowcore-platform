"""Индексы уведомлений о заданиях (спринт 29).

Лента колокольчика читает свои уведомления контура новыми сверху — индекс
(user_id, contour, created_at); проверка «одно уведомление на задание» ищет по job_id —
индекс (job_id). Данные не меняются.

Revision ID: 0024
Revises: 0023
Create Date: 2026-11-02
"""

from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_user_notifications_user_id_contour_created_at",
        "user_notifications",
        ["user_id", "contour", "created_at"],
    )
    op.create_index("ix_user_notifications_job_id", "user_notifications", ["job_id"])


def downgrade() -> None:
    op.drop_index("ix_user_notifications_job_id", table_name="user_notifications")
    op.drop_index(
        "ix_user_notifications_user_id_contour_created_at", table_name="user_notifications"
    )
