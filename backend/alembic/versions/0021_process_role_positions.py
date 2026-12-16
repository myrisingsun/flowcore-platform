"""Роли процесса — ссылки на должности (спринт 27, ADR-15); ссылки на документы процесса.

processes: owner_key / manager_key / methodologist_key — ключи должностей (OrgRow.key /
Position.key, без FK: перечень и оргструктура заменяются загрузками). ФИО в processes не
хранится — подставляется при чтении из последней загрузки оргструктуры контура.

process_edit: old_key / new_key — ключи должностей версии правки роли; via_person —
«выбрано через сотрудника Фамилия И.О.» (ФИО, разрешено ADR-14/ADR-15; в логи и change_log
не пишется).

process_link: ссылки на нормативные документы и схемы процесса; без FK на processes, связь по
(contour, process_number) — ссылки переживают перезагрузку перечня. change_log — entity
'process' (уже разрешена 0020), без URL.

Downgrade удаляет таблицу process_link, колонки и записи change_log по ссылкам.

Revision ID: 0021
Revises: 0020
Create Date: 2026-10-23
"""

import sqlalchemy as sa

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None

ROLE_KEYS = ("owner_key", "manager_key", "methodologist_key")


def upgrade() -> None:
    for col in ROLE_KEYS:
        op.add_column("processes", sa.Column(col, sa.String(500)))
    op.add_column("process_edit", sa.Column("old_key", sa.String(500)))
    op.add_column("process_edit", sa.Column("new_key", sa.String(500)))
    op.add_column("process_edit", sa.Column("via_person", sa.Text()))

    op.create_table(
        "process_link",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("url", sa.String(2000), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_link")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_link_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_process_link_created_by_users")
        ),
        sa.CheckConstraint("kind IN ('normative','scheme')", name=op.f("ck_process_link_kind")),
    )
    op.create_index("ix_process_link_contour_number", "process_link", ["contour", "process_number"])


def downgrade() -> None:
    op.execute("DELETE FROM change_log WHERE entity = 'process' AND field = 'link'")
    op.drop_index("ix_process_link_contour_number", table_name="process_link")
    op.drop_table("process_link")
    for col in ("via_person", "new_key", "old_key"):
        op.drop_column("process_edit", col)
    for col in ROLE_KEYS:
        op.drop_column("processes", col)
