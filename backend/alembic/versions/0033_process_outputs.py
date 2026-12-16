"""Выходы процесса и их распределение между последователями (спринт 43, ADR-33).

process_output — набор выходов процесса: номер процесса без FK на processes (как все данные
по номеру, ADR-23), название (1…500 символов), name_key — нормализованное название (считает
только services.process_flows.name_key), порядок. Уникальность — (contour, process_number,
name_key); UNIQUE (contour, process_number, id) — цель составного FK передачи.

process_flow.output_id — выход, который передаётся: составной FK (contour, source_number,
output_id) -> process_output (contour, process_number, id) ON DELETE CASCADE, MATCH SIMPLE
(output_id пуст — не проверяется): выход принадлежит процессу-источнику передачи и её контуру,
удаление выхода удаляет его передачи вместе с условиями. Выход бывает только у
источника-процесса (CHECK output_source). У каждой передачи есть получатель (CHECK
recipient): «выход без получателя» — выход без передач.
Название передачи у источника-процесса — копия названия выхода (сервис держит её в той же
транзакции), прежний уникальный ключ uq_process_flow_ends_name не меняется.

Перенос данных: для каждого непустого (contour, source_number, name_key) передач
с источником-процессом создаётся выход — название, sort, created_by и created_at у передачи
с наименьшим id; передачам проставляется output_id, название приводится к названию выхода.
Передачи без получателя удаляются (их выход уже есть; безымянная передача без получателя
сведений не несёт) вместе с условиями (каскад); триггеров у них нет (CHECK trigger_target).
Связь «процесс → процесс» — либо передачи с выходами, либо одна безымянная: у пары, где есть
и та и другие, безымянная удаляется с условиями; если она запускала получателя, а передачи
с выходами — нет, отметка триггера переходит к передаче с выходом с наименьшим id.

Downgrade: для каждого выхода без передач вставляется передача от процесса без получателя
с названием и sort выхода; затем снимаются проверки, FK, столбец и таблица. Записи change_log
о выходах (entity 'process', field 'output') удаляются. Названия выходов — свободные тексты:
в логи и change_log не пишутся.

Revision ID: 0033
Revises: 0032
Create Date: 2026-12-08
"""

import sqlalchemy as sa

from alembic import op

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None

T = "process_output"
FK = "fk_process_flow_output_id_process_output"
# безымянная передача пары «процесс → процесс», у которой есть передачи с выходами
MIXED_UNNAMED = """
    u.name_key = '' AND u.source_number IS NOT NULL AND u.target_number IS NOT NULL
    AND EXISTS (
        SELECT 1 FROM process_flow n
         WHERE n.contour = u.contour AND n.source_number = u.source_number
           AND n.target_number = u.target_number AND n.name_key <> ''
    )
"""
CHECKS = {
    "recipient": "target_number IS NOT NULL OR target_text IS NOT NULL",
    "output_source": "output_id IS NULL OR source_number IS NOT NULL",
}


def upgrade() -> None:
    op.create_table(
        T,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{T}")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f(f"fk_{T}_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f(f"fk_{T}_created_by_users"), ondelete="SET NULL"
        ),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 500", name=op.f(f"ck_{T}_name_length")),
        sa.UniqueConstraint("contour", "process_number", "name_key", name="uq_process_output_name"),
        # цель составного FK передачи: выход своего процесса и контура
        sa.UniqueConstraint("contour", "process_number", "id", name="uq_process_output_process_id"),
    )
    op.create_index("ix_process_output_contour_process", T, ["contour", "process_number"])
    op.add_column("process_flow", sa.Column("output_id", sa.BigInteger(), nullable=True))
    op.create_foreign_key(
        op.f(FK),
        "process_flow",
        T,
        ["contour", "source_number", "output_id"],
        ["contour", "process_number", "id"],
        ondelete="CASCADE",
    )
    op.create_index("ix_process_flow_contour_output", "process_flow", ["contour", "output_id"])

    # выход на каждое (contour, source_number, name_key): значения — у передачи с наименьшим id
    op.execute(
        """
        INSERT INTO process_output
               (contour, process_number, name, name_key, sort, created_by, created_at)
        SELECT contour, source_number, name, name_key, sort, created_by, created_at
          FROM (
                SELECT DISTINCT ON (contour, source_number, name_key)
                       id, contour, source_number, name, name_key, sort, created_by, created_at
                  FROM process_flow
                 WHERE source_number IS NOT NULL AND name_key <> ''
                 ORDER BY contour, source_number, name_key, id
               ) first
         ORDER BY id
        """
    )
    op.execute(
        """
        UPDATE process_flow f
           SET output_id = o.id, name = o.name
          FROM process_output o
         WHERE f.source_number IS NOT NULL AND f.name_key <> ''
           AND o.contour = f.contour AND o.process_number = f.source_number
           AND o.name_key = f.name_key
        """
    )
    op.execute("DELETE FROM process_flow WHERE target_number IS NULL AND target_text IS NULL")
    # пара «процесс → процесс»: безымянная передача рядом с передачами выходов удаляется;
    # её отметка триггера — у передачи выхода с наименьшим id, если у пары триггера ещё нет
    bind = op.get_bind()
    moved = (
        bind.execute(
            sa.text(
                f"""
                SELECT min(n.id) FROM process_flow u
                  JOIN process_flow n
                    ON n.contour = u.contour AND n.source_number = u.source_number
                   AND n.target_number = u.target_number AND n.name_key <> ''
                 WHERE u.is_trigger AND {MIXED_UNNAMED}
                   AND NOT EXISTS (
                       SELECT 1 FROM process_flow t
                        WHERE t.contour = u.contour AND t.source_number = u.source_number
                          AND t.target_number = u.target_number AND t.name_key <> ''
                          AND t.is_trigger
                   )
                 GROUP BY u.id
                """  # noqa: S608
            )
        )
        .scalars()
        .all()
    )
    op.execute(f"DELETE FROM process_flow u WHERE {MIXED_UNNAMED}")  # noqa: S608
    if moved:
        bind.execute(
            sa.text("UPDATE process_flow SET is_trigger = true WHERE id IN :ids").bindparams(
                sa.bindparam("ids", expanding=True)
            ),
            {"ids": list(moved)},
        )
    for name, expr in CHECKS.items():
        op.create_check_constraint(op.f(f"ck_process_flow_{name}"), "process_flow", expr)


def downgrade() -> None:
    op.execute("DELETE FROM change_log WHERE entity = 'process' AND field = 'output'")
    for name in CHECKS:
        op.drop_constraint(op.f(f"ck_process_flow_{name}"), "process_flow", type_="check")
    op.execute(
        """
        INSERT INTO process_flow (contour, source_number, name, name_key, sort, created_by,
                                  created_at)
        SELECT o.contour, o.process_number, o.name, o.name_key, o.sort, o.created_by, o.created_at
          FROM process_output o
         WHERE NOT EXISTS (
               SELECT 1 FROM process_flow f WHERE f.contour = o.contour AND f.output_id = o.id
               )
         ORDER BY o.id
        """
    )
    op.drop_index("ix_process_flow_contour_output", table_name="process_flow")
    op.drop_constraint(op.f(FK), "process_flow", type_="foreignkey")
    op.drop_column("process_flow", "output_id")
    op.drop_index("ix_process_output_contour_process", table_name=T)
    op.drop_table(T)
