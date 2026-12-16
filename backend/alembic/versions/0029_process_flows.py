"""Связи процессов — входы и выходы (спринт 35, ADR-25).

process_flow: одна запись на передачу — источник → получатель и название выхода. Сторона —
номер процесса (source_number / target_number), внешняя сторона текстом (source_text /
target_text) или пусто; хотя бы один конец — процесс. Без FK на processes: удаление процесса
связь не трогает, конец без процесса — «разрыв». is_trigger — вход запускает получателя
(частичный уникальный индекс: не больше одного на процесс). name_key — нормализованное
название (trim, пробелы, casefold — считает только services.process_flows.name_key).

Уникальность (contour, концы, name_key) — NULLS NOT DISTINCT (пустые стороны равны), DEFERRABLE
INITIALLY IMMEDIATE: загрузка листа Excel откладывает проверку до конца транзакции (связи
меняются названиями в одном файле), остальные операции проверяются сразу.

change_log — entity 'process' (уже разрешена 0020), поля 'flow' и 'trigger_input', без
названий. name, note и внешние стороны — свободные тексты: в логи и change_log не пишутся.

Downgrade удаляет таблицу process_flow и записи change_log о связях.

Revision ID: 0029
Revises: 0028
Create Date: 2026-12-06
"""

import sqlalchemy as sa

from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None

CHECKS = {
    "source_side": "source_number IS NULL OR source_text IS NULL",
    "target_side": "target_number IS NULL OR target_text IS NULL",
    "process_end": "source_number IS NOT NULL OR target_number IS NOT NULL",
    "loop": "source_number IS DISTINCT FROM target_number",
    "trigger_target": "NOT is_trigger OR target_number IS NOT NULL",
    "name_length": "char_length(name) BETWEEN 1 AND 500",
}


def upgrade() -> None:
    op.create_table(
        "process_flow",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("source_number", sa.String(50), nullable=True),
        sa.Column("source_text", sa.String(300), nullable=True),
        sa.Column("target_number", sa.String(50), nullable=True),
        sa.Column("target_text", sa.String(300), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("is_trigger", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_process_flow")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f("fk_process_flow_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_process_flow_created_by_users"),
            ondelete="SET NULL",
        ),
        *(
            sa.CheckConstraint(expr, name=op.f(f"ck_process_flow_{name}"))
            for name, expr in CHECKS.items()
        ),
        sa.UniqueConstraint(
            "contour",
            "source_number",
            "source_text",
            "target_number",
            "target_text",
            "name_key",
            name="uq_process_flow_ends_name",
            postgresql_nulls_not_distinct=True,
            deferrable=True,
            initially="IMMEDIATE",
        ),
    )
    op.create_index(
        "uq_process_flow_trigger",
        "process_flow",
        ["contour", "target_number"],
        unique=True,
        postgresql_where=sa.text("is_trigger"),
    )
    op.create_index("ix_process_flow_contour_source", "process_flow", ["contour", "source_number"])
    op.create_index("ix_process_flow_contour_target", "process_flow", ["contour", "target_number"])


def downgrade() -> None:
    op.execute(
        "DELETE FROM change_log WHERE entity = 'process' AND field IN ('flow','trigger_input')"
    )
    op.drop_index("ix_process_flow_contour_target", table_name="process_flow")
    op.drop_index("ix_process_flow_contour_source", table_name="process_flow")
    op.drop_index("uq_process_flow_trigger", table_name="process_flow")
    op.drop_table("process_flow")
