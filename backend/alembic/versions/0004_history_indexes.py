"""Индексы реестра запросов: период, сортировка, поиск подстрокой

Revision ID: 0004
Revises: 0003
Create Date: 2026-09-29
"""

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

TRGM_COLUMNS = ("number", "object_name", "initiator", "basis")


def upgrade() -> None:
    op.create_index("ix_requests_request_date", "requests", ["request_date"])
    op.create_index("ix_requests_created_at", "requests", ["created_at"])
    # ILIKE '%текст%' по номеру, объекту, инициатору и основанию ускоряет pg_trgm (contrib PG 16).
    # Если расширения нет (урезанная сборка PostgreSQL), поиск работает без индекса.
    indexes = "; ".join(
        f"CREATE INDEX IF NOT EXISTS ix_requests_{col}_trgm ON requests USING gin "
        f"({col} gin_trgm_ops)"
        for col in TRGM_COLUMNS
    )
    op.execute(
        "DO $$ BEGIN "  # noqa: S608
        "IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm') THEN "
        f"CREATE EXTENSION IF NOT EXISTS pg_trgm; {indexes}; "
        "END IF; END $$"
    )


def downgrade() -> None:
    for col in TRGM_COLUMNS:
        op.execute(f"DROP INDEX IF EXISTS ix_requests_{col}_trgm")
    op.drop_index("ix_requests_created_at", table_name="requests")
    op.drop_index("ix_requests_request_date", table_name="requests")
