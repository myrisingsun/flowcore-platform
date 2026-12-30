"""Этапы проекта, гейты с артефактами и этапы процессов (спринт 56, ADR-45).

project_stage — этап контура: название (1…200 символов, уникально по name_key), описание
(≤ 2000), sort — порядковый номер. project_gate — гейт, который завершает этап: код (1…20,
уникален по code_key), название, «кто принимает решение» (текст); один гейт на этап —
отложенная уникальность (contour, stage_id); удаляется вместе с этапом. gate_artifact —
артефакт гейта: запись «Документы и информация» (RESTRICT, в гейте один раз), номер
процесса-источника без FK. gate_artifact_condition — условия артефакта строками «артефакт —
значение». process_stage — интервал «с этапа — по этап» процесса: номер процесса без FK, этапы —
RESTRICT (сервис сокращает интервалы до удаления этапа).

Ссылки — составные FK с contour: строка одного контура не ссылается на другой. process_edit
принимает поле 'stages', change_log — entity 'project_stage' и 'project_gate'; этапы процесса —
entity 'process', поле 'stages'. Названия и тексты — свободные: в логи и change_log не пишутся.

Downgrade удаляет таблицы, версии правок поля 'stages' и записи change_log об этапах, гейтах
и этапах процессов, восстанавливает прежние списки entity и field.

Revision ID: 0038
Revises: 0037
Create Date: 2026-12-27
"""

import sqlalchemy as sa

from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template','branding','user',"
    "'control_point','condition','condition_value','scenario','process_artifact',"
    "'external_party','service'"
)
NEW_ENTITIES = "'project_stage','project_gate'"
EDIT_FIELDS = (
    "'name','owner','manager','methodologist','map_code','business_unit',"
    "'responsible_unit','it_level','direction','note','duration','trigger'"
)
STAGE, GATE = "project_stage", "project_gate"
ARTIFACT, CONDITION = "gate_artifact", "gate_artifact_condition"
INTERVAL = "process_stage"


def _base(table: str, *, author: bool = True, updated: bool = True) -> list[sa.schema.SchemaItem]:
    """id, contour и служебные столбцы с их ограничениями."""
    items: list[sa.schema.SchemaItem] = [
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f(f"fk_{table}_contour_contours")
        ),
    ]
    if author:
        items += [
            sa.Column("created_by", sa.Uuid(), nullable=True),
            sa.ForeignKeyConstraint(
                ["created_by"],
                ["users.id"],
                name=op.f(f"fk_{table}_created_by_users"),
                ondelete="SET NULL",
            ),
        ]
        for name in ("created_at", "updated_at")[: 2 if updated else 1]:
            items.append(
                sa.Column(
                    name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
                )
            )
    return items


def _fk(table: str, column: str, target: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["contour", column],
        [f"{target}.contour", f"{target}.id"],
        name=op.f(f"fk_{table}_{column}_{target}"),
        ondelete=ondelete,
    )


def _check(table: str, name: str, expr: str) -> sa.CheckConstraint:
    return sa.CheckConstraint(expr, name=op.f(f"ck_{table}_{name}"))


def _set_check(table: str, name: str, column: str, values: str) -> None:
    op.drop_constraint(op.f(f"ck_{table}_{name}"), table, type_="check")
    op.create_check_constraint(op.f(f"ck_{table}_{name}"), table, f"{column} IN ({values})")


def upgrade() -> None:
    op.create_table(
        STAGE,
        *_base(STAGE),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("sort", sa.Integer(), nullable=False),
        _check(STAGE, "name_length", "char_length(name) BETWEEN 1 AND 200"),
        _check(
            STAGE,
            "description_length",
            "description IS NULL OR char_length(description) <= 2000",
        ),
        _check(STAGE, "sort", "sort >= 1"),
        sa.UniqueConstraint("contour", "name_key", name="uq_project_stage_name"),
        sa.UniqueConstraint("contour", "id", name="uq_project_stage_contour_id"),
    )
    op.create_table(
        GATE,
        *_base(GATE),
        sa.Column("stage_id", sa.BigInteger(), nullable=False),
        sa.Column("code", sa.Text(), nullable=False),
        sa.Column("code_key", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("decided_by", sa.Text(), nullable=True),
        _check(GATE, "code_length", "char_length(code) BETWEEN 1 AND 20"),
        _check(GATE, "name_length", "char_length(name) BETWEEN 1 AND 200"),
        _check(GATE, "decided_by_length", "decided_by IS NULL OR char_length(decided_by) <= 300"),
        sa.UniqueConstraint("contour", "code_key", name="uq_project_gate_code"),
        sa.UniqueConstraint(
            "contour",
            "stage_id",
            name="uq_project_gate_stage",
            deferrable=True,
            initially="DEFERRED",
        ),
        sa.UniqueConstraint("contour", "id", name="uq_project_gate_contour_id"),
        _fk(GATE, "stage_id", STAGE, "CASCADE"),
    )
    op.create_table(
        ARTIFACT,
        *_base(ARTIFACT),
        sa.Column("gate_id", sa.BigInteger(), nullable=False),
        sa.Column("artifact_id", sa.BigInteger(), nullable=False),
        sa.Column("source_number", sa.String(50), nullable=True),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.UniqueConstraint("gate_id", "artifact_id", name="uq_gate_artifact"),
        sa.UniqueConstraint("contour", "id", name="uq_gate_artifact_contour_id"),
        _fk(ARTIFACT, "gate_id", GATE, "CASCADE"),
        _fk(ARTIFACT, "artifact_id", "process_artifact", "RESTRICT"),
    )
    op.create_index("ix_gate_artifact_contour_artifact", ARTIFACT, ["contour", "artifact_id"])
    op.create_index("ix_gate_artifact_contour_source", ARTIFACT, ["contour", "source_number"])
    op.create_table(
        CONDITION,
        *_base(CONDITION, author=False),
        sa.Column("gate_artifact_id", sa.BigInteger(), nullable=False),
        sa.Column("value_id", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("gate_artifact_id", "value_id", name="uq_gate_artifact_condition"),
        _fk(CONDITION, "gate_artifact_id", ARTIFACT, "CASCADE"),
        _fk(CONDITION, "value_id", "process_condition_value", "CASCADE"),
    )
    op.create_index("ix_gate_artifact_condition_value", CONDITION, ["value_id"])
    op.create_table(
        INTERVAL,
        *_base(INTERVAL, updated=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("from_stage_id", sa.BigInteger(), nullable=False),
        sa.Column("to_stage_id", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("contour", "process_number", "from_stage_id", name="uq_process_stage"),
        _fk(INTERVAL, "from_stage_id", STAGE, "RESTRICT"),
        _fk(INTERVAL, "to_stage_id", STAGE, "RESTRICT"),
    )
    op.create_index("ix_process_stage_from", INTERVAL, ["contour", "from_stage_id"])
    op.create_index("ix_process_stage_to", INTERVAL, ["contour", "to_stage_id"])
    _set_check("change_log", "entity", "entity", f"{ENTITIES},{NEW_ENTITIES}")
    _set_check("process_edit", "field", "field", f"{EDIT_FIELDS},'stages'")


def downgrade() -> None:
    op.execute(
        f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES}) "  # noqa: S608 — константы
        "OR (entity = 'process' AND field = 'stages')"
    )
    op.execute("DELETE FROM process_edit WHERE field = 'stages'")
    _set_check("process_edit", "field", "field", EDIT_FIELDS)
    _set_check("change_log", "entity", "entity", ENTITIES)
    for table in (INTERVAL, CONDITION, ARTIFACT, GATE, STAGE):
        op.drop_table(table)
