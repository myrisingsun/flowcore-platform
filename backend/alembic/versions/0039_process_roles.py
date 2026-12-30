"""Роли процесса «исполняет», «участвует», «информируется» (спринт 57, ADR-46).

process_role — строка «процесс — роль — должность»: номер процесса и ключ должности без FK
(процесс и должность могут исчезнуть из перечня и оргструктуры, строка остаётся), пара «роль —
должность» у процесса — один раз. Владельца в таблице нет: он — processes.owner_key, это держит
CHECK роли. ФИО не хранится (ADR-15). process_edit принимает поле 'roles'; change_log —
entity 'process', поле 'roles'.

Downgrade удаляет таблицу, версии правок поля 'roles' и записи change_log о ролях,
восстанавливает прежний список полей process_edit.

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-28
"""

import sqlalchemy as sa

from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None

TABLE = "process_role"
EDIT_FIELDS = (
    "'name','owner','manager','methodologist','map_code','business_unit',"
    "'responsible_unit','it_level','direction','note','duration','trigger','stages'"
)


def _set_fields(values: str) -> None:
    op.drop_constraint(op.f("ck_process_edit_field"), "process_edit", type_="check")
    op.create_check_constraint(
        op.f("ck_process_edit_field"), "process_edit", f"field IN ({values})"
    )


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("role", sa.String(20), nullable=False),
        sa.Column("position_key", sa.String(500), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_role")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_role_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_process_role_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            "role IN ('executor','participant','informed')", name=op.f("ck_process_role_role")
        ),
        sa.UniqueConstraint(
            "contour", "process_number", "role", "position_key", name="uq_process_role"
        ),
    )
    op.create_index("ix_process_role_position", TABLE, ["contour", "position_key"])
    _set_fields(f"{EDIT_FIELDS},'roles'")


def downgrade() -> None:
    op.execute("DELETE FROM change_log WHERE entity = 'process' AND field = 'roles'")
    op.execute("DELETE FROM process_edit WHERE field = 'roles'")
    _set_fields(EDIT_FIELDS)
    op.drop_table(TABLE)
