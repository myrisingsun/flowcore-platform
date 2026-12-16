"""Матричное подчинение в оргструктуре (спринт 30, ADR-19).

org_rows.matrix_key — ключ должности матричного (функционального) руководителя из столбца
«Матричное подчинение» файла оргструктуры. Это связь должностей, не ПДн; текст ячейки не
хранится. Существующие строки остаются без связи до новой загрузки. Downgrade удаляет колонку
вместе с данными.

Revision ID: 0025
Revises: 0024
Create Date: 2026-11-03
"""

import sqlalchemy as sa

from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("org_rows", sa.Column("matrix_key", sa.String(500), nullable=True))


def downgrade() -> None:
    op.drop_column("org_rows", "matrix_key")
