"""Контакты сотрудников в оргструктуре (спринт 28, ADR-16).

org_rows.email / org_rows.phone — ПДн из столбцов «Почта» и «Телефон» файла оргструктуры;
отдаются в органиграмме только вместе с ФИО по флагу with_contacts. Существующие строки
остаются без контактов до новой загрузки. Downgrade удаляет колонки вместе с данными.

Revision ID: 0022
Revises: 0021
Create Date: 2026-10-27
"""

import sqlalchemy as sa

from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("org_rows", sa.Column("email", sa.String(320), nullable=True))
    op.add_column("org_rows", sa.Column("phone", sa.String(50), nullable=True))


def downgrade() -> None:
    op.drop_column("org_rows", "phone")
    op.drop_column("org_rows", "email")
