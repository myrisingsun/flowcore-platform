"""Справочники процессов «Документы и информация» и «Внешние стороны» (спринт 45, ADR-35).

process_artifact — запись «Документы и информация» контура: название (1…500 символов), name_key
(считает только services.process_flows.name_key), вид (document / information / decision /
material / other, NULL — «вид не указан»), описание (≤ 2000), порядок. external_party — запись
«Внешние стороны»: название (1…300), name_key, описание, порядок. У обеих UNIQUE (contour,
name_key) и UNIQUE (contour, id) — цель составных FK.

process_output.artifact_id — NOT NULL, составной FK (contour, artifact_id) ON DELETE RESTRICT;
UNIQUE (contour, process_number, artifact_id) заменяет uq_process_output_name. process_flow:
artifact_id у каждой передачи с названием (CHECK artifact_name), source_party_id /
target_party_id у каждого внешнего конца (CHECK source_party / target_party), составные FK
RESTRICT. Названия выходов, передач и тексты концов остаются копиями названий записей.

Перенос: записи «Документы и информация» — из названий выходов и передач по (contour,
name_key), написание — сначала выходы, потом передачи, внутри — по id, вид NULL; ссылки
и копии названий. Внешние стороны — из source_text и target_text по name_key в порядке id
передачи (источник раньше получателя). Передачи, которые совпадут после приведения текстов
концов (концы с записями сторон и name_key), склеиваются до приведения: остаётся меньший id
с его условиями и примечанием, «запускает получателя» — если было у любой (лишние удаляются
раньше, чем ставится отметка: уникальный индекс uq_process_flow_trigger). Затем тексты концов
приводятся к названиям записей.

Downgrade: удаляются записи change_log о записях справочников, снимаются ограничения, столбцы
и таблицы, возвращается uq_process_output_name. Тексты копий остаются как есть, склеенные
передачи не восстанавливаются. Названия и описания — свободные тексты: в логи и change_log
не пишутся.

Revision ID: 0034
Revises: 0033
Create Date: 2026-12-10
"""

import sqlalchemy as sa

from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template','branding','user',"
    "'control_point','condition','condition_value','scenario'"
)
NEW_ENTITIES = "'process_artifact','external_party'"
A = "process_artifact"
P = "external_party"
OUT = "process_output"
F = "process_flow"
DESCRIPTION = "description IS NULL OR char_length(description) <= 2000"
KINDS = "kind IS NULL OR kind IN ('document','information','decision','material','other')"
FLOW_CHECKS = {
    "artifact_name": "(artifact_id IS NULL) = (name_key = '')",
    "source_party": "(source_text IS NULL) = (source_party_id IS NULL)",
    "target_party": "(target_text IS NULL) = (target_party_id IS NULL)",
}
# (таблица, столбец, справочник, индекс)
REFS = (
    (OUT, "artifact_id", A, "ix_process_output_contour_artifact"),
    (F, "artifact_id", A, "ix_process_flow_contour_artifact"),
    (F, "source_party_id", P, "ix_process_flow_contour_source_party"),
    (F, "target_party_id", P, "ix_process_flow_contour_target_party"),
)
# группа совпадающих после приведения текстов передач: концы с записями сторон и name_key
SAME = "contour, source_number, source_party_id, target_number, target_party_id, name_key"


def _dictionary(table: str, name_max: int, *, kind: bool = False) -> None:
    extra: list[sa.Column[object] | sa.CheckConstraint] = []
    if kind:
        extra = [
            sa.Column("kind", sa.String(20), nullable=True),
            sa.CheckConstraint(KINDS, name=op.f(f"ck_{table}_kind")),
        ]
    op.create_table(
        table,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        *extra,
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f(f"fk_{table}_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f(f"fk_{table}_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            f"char_length(name) BETWEEN 1 AND {name_max}", name=op.f(f"ck_{table}_name_length")
        ),
        sa.CheckConstraint(DESCRIPTION, name=op.f(f"ck_{table}_description_length")),
        sa.UniqueConstraint("contour", "name_key", name=f"uq_{table}_name"),
        sa.UniqueConstraint("contour", "id", name=f"uq_{table}_contour_id"),
    )


def _artifacts() -> None:
    """Записи из названий выходов и передач, ссылки и копии названий."""
    op.execute(
        f"""
        INSERT INTO {A} (contour, name, name_key, sort, created_by, created_at)
        SELECT contour, name, name_key,
               row_number() OVER (PARTITION BY contour ORDER BY rank, id),
               created_by, created_at
          FROM (
                SELECT DISTINCT ON (contour, name_key)
                       contour, name, name_key, rank, id, created_by, created_at
                  FROM (
                        SELECT contour, name, name_key, 0 AS rank, id, created_by, created_at
                          FROM {OUT}
                        UNION ALL
                        SELECT contour, name, name_key, 1, id, created_by, created_at
                          FROM {F} WHERE name_key <> ''
                       ) src
                 ORDER BY contour, name_key, rank, id
               ) first
         ORDER BY contour, rank, id
        """
    )
    op.execute(
        f"""
        UPDATE {OUT} o SET artifact_id = a.id, name = a.name
          FROM {A} a WHERE a.contour = o.contour AND a.name_key = o.name_key
        """
    )
    op.execute(
        f"""
        UPDATE {F} f SET artifact_id = a.id, name = a.name
          FROM {A} a WHERE f.name_key <> '' AND a.contour = f.contour AND a.name_key = f.name_key
        """
    )


def _parties(bind: sa.Connection) -> None:
    """Записи из текстов внешних концов (name_key считает сервис — в Python) и ссылки концов;
    тексты пока не меняются."""
    from app.services.process_flows import name_key  # noqa: PLC0415 — единственный расчёт ключа

    ends = bind.execute(
        sa.text(
            f"""
            SELECT contour, source_text AS t, id, 0 AS side, created_by, created_at
              FROM {F} WHERE source_text IS NOT NULL
            UNION ALL
            SELECT contour, target_text, id, 1, created_by, created_at
              FROM {F} WHERE target_text IS NOT NULL
             ORDER BY contour, id, side
            """
        )
    ).all()
    first: dict[tuple[str, str], dict[str, object]] = {}
    texts: dict[tuple[str, str], str] = {}  # (контур, текст) -> name_key
    for contour, value, _, _, created_by, created_at in ends:
        key = name_key(value)
        texts[(contour, value)] = key
        if (contour, key) not in first:
            first[(contour, key)] = {
                "contour": contour,
                "name": value,
                "name_key": key,
                "created_by": created_by,
                "created_at": created_at,
            }
    if not first:
        return
    sorts: dict[str, int] = {}  # контур -> порядок последней записи
    for (contour, _), row in first.items():
        sorts[contour] = sorts.get(contour, 0) + 1
        row["sort"] = sorts[contour]
    bind.execute(
        sa.text(
            f"INSERT INTO {P} (contour, name, name_key, sort, created_by, created_at) "
            "VALUES (:contour, :name, :name_key, :sort, :created_by, :created_at)"
        ),
        list(first.values()),
    )
    op.execute("CREATE TEMP TABLE party_text (contour varchar(20), txt text, name_key text)")
    bind.execute(
        sa.text("INSERT INTO party_text VALUES (:c, :t, :k)"),
        [{"c": c, "t": t, "k": k} for (c, t), k in texts.items()],
    )
    for side in ("source", "target"):
        op.execute(
            f"""
            UPDATE {F} f SET {side}_party_id = p.id
              FROM party_text m JOIN {P} p ON p.contour = m.contour AND p.name_key = m.name_key
             WHERE f.contour = m.contour AND f.{side}_text = m.txt
            """
        )
    op.execute("DROP TABLE party_text")


def _collapse(bind: sa.Connection) -> None:
    """Склейка передач, совпадающих после приведения текстов: остаётся меньший id; отметка
    «запускает получателя» удаляемой передачи переходит к нему после удаления."""
    groups = f"""
        SELECT id, is_trigger, min(id) OVER w AS keep_id, bool_or(is_trigger) OVER w AS trigger
          FROM {F} WINDOW w AS (PARTITION BY {SAME})
    """
    moved = (
        bind.execute(
            sa.text(
                f"SELECT id FROM ({groups}) g WHERE id = keep_id AND trigger AND NOT is_trigger"
            )
        )
        .scalars()
        .all()
    )
    op.execute(f"DELETE FROM {F} f USING ({groups}) g WHERE f.id = g.id AND g.id <> g.keep_id")
    if moved:
        bind.execute(
            sa.text(f"UPDATE {F} SET is_trigger = true WHERE id IN :ids").bindparams(
                sa.bindparam("ids", expanding=True)
            ),
            {"ids": list(moved)},
        )


def upgrade() -> None:
    _dictionary(A, 500, kind=True)
    _dictionary(P, 300)
    for table, column, _, _ in REFS:
        op.add_column(table, sa.Column(column, sa.BigInteger(), nullable=True))

    bind = op.get_bind()
    _artifacts()
    _parties(bind)
    _collapse(bind)
    for side in ("source", "target"):
        op.execute(
            f"""
            UPDATE {F} f SET {side}_text = p.name
              FROM {P} p
             WHERE p.contour = f.contour AND p.id = f.{side}_party_id AND f.{side}_text <> p.name
            """
        )

    op.alter_column(OUT, "artifact_id", nullable=False)
    op.drop_constraint("uq_process_output_name", OUT, type_="unique")
    op.create_unique_constraint(
        "uq_process_output_artifact", OUT, ["contour", "process_number", "artifact_id"]
    )
    for table, column, target, index in REFS:
        op.create_foreign_key(
            op.f(f"fk_{table}_{column}_{target}"),
            table,
            target,
            ["contour", column],
            ["contour", "id"],
            ondelete="RESTRICT",
        )
        op.create_index(index, table, ["contour", column])
    for name, expr in FLOW_CHECKS.items():
        op.create_check_constraint(op.f(f"ck_{F}_{name}"), F, expr)

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    for name in FLOW_CHECKS:
        op.drop_constraint(op.f(f"ck_{F}_{name}"), F, type_="check")
    for table, column, target, index in REFS:
        op.drop_index(index, table_name=table)
        op.drop_constraint(op.f(f"fk_{table}_{column}_{target}"), table, type_="foreignkey")
    op.drop_constraint("uq_process_output_artifact", OUT, type_="unique")
    op.create_unique_constraint(
        "uq_process_output_name", OUT, ["contour", "process_number", "name_key"]
    )
    for table, column, _, _ in REFS:
        op.drop_column(table, column)
    op.drop_table(P)
    op.drop_table(A)
