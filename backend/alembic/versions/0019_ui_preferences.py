"""Настройки интерфейса пользователя (спринт 25): столбцы таблиц.

- ui_preferences: user_id (FK users, ON DELETE CASCADE), key (`table:<таблица>`),
  value (JSONB: скрытые столбцы и ширины), updated_at; UNIQUE(user_id, key).
  Контура нет — настройки общие для пользователя; в change_log не пишутся.

Downgrade удаляет таблицу.

Revision ID: 0019
Revises: 0018
Create Date: 2026-10-22
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ui_preferences",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("key", sa.String(120), nullable=False),
        sa.Column("value", JSONB(), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_ui_preferences_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ui_preferences")),
        sa.UniqueConstraint("user_id", "key", name="uq_ui_preferences_user_id_key"),
    )


def downgrade() -> None:
    op.drop_table("ui_preferences")
