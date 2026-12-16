"""Условия и сценарии процессной модели (спринт 39, ADR-29).

process_condition — справочник условий контура: название (1…100 символов, без «:», «;» и «|» —
разделителей ячейки Excel), описание, порядок создания. Уникальность — (contour, name_key):
name_key — нормализованное название (trim, пробелы, casefold — считает только
services.process_conditions.name_key).

process_condition_value — значение условия: название (те же правила), уникально в условии
по name_key; удаляется вместе с условием (ON DELETE CASCADE). Уникальность (contour, id,
condition_id) — цель составного FK значения сценария: значение сценария принадлежит своему
условию.

process_applicability — условие процесса строками «процесс — значение»: номер процесса без FK
на processes (удаление процесса строки не трогает — «разрыв», как связи ADR-25 и контрольные
точки ADR-28), значение (FK с ON DELETE CASCADE: удаление используемого значения сервис
не пропускает, условие удаляется после подтверждения).

process_flow_condition — условия связи строками «связь — значение»; удаляются вместе со связью
и со значением (ON DELETE CASCADE).

process_scenario — сохранённый сценарий контура: название (1…200), описание, порядок создания;
process_scenario_value — одно значение на условие (уникальность (scenario_id, condition_id)).

change_log принимает entity 'condition', 'condition_value' и 'scenario' (действие и id);
условия процесса и связи — entity 'process', поле 'conditions' (счётчики). Названия
и описания — свободные тексты: в логи и change_log не пишутся.

Downgrade удаляет таблицы и записи change_log об условиях, значениях, сценариях и условиях
процессов и связей, восстанавливает прежний список entity.

Целостность контура на уровне БД: UNIQUE (contour, id) у условий, значений, сценариев и связей
(process_flow — таблица 0029: ограничение добавляется здесь и снимается в downgrade); ссылки
между таблицами условий — составные FK с contour (значение -> условие, условие процесса
и связи -> значение, условие связи -> связь, значение сценария -> сценарий, условие и значение
своего условия): строка одного контура не может ссылаться на строку другого.

Revision ID: 0031
Revises: 0030
Create Date: 2026-12-07
"""

import sqlalchemy as sa

from alembic import op

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template','branding','user',"
    "'control_point'"
)
NEW_ENTITIES = "'condition','condition_value','scenario'"
SEPARATORS = "strpos(name, ':') = 0 AND strpos(name, ';') = 0 AND strpos(name, '|') = 0"

CONDITION_CHECKS = {
    "name_length": "char_length(name) BETWEEN 1 AND 100",
    "name_separators": SEPARATORS,
    "description_length": "description IS NULL OR char_length(description) <= 2000",
}
VALUE_CHECKS = {
    "name_length": "char_length(name) BETWEEN 1 AND 100",
    "name_separators": SEPARATORS,
}
SCENARIO_CHECKS = {
    "name_length": "char_length(name) BETWEEN 1 AND 200",
    "description_length": "description IS NULL OR char_length(description) <= 2000",
}


def _created_by(table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["created_by"], ["users.id"], name=op.f(f"fk_{table}_created_by_users"), ondelete="SET NULL"
    )


def _contour_fk(table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["contour"], ["contours.code"], name=op.f(f"fk_{table}_contour_contours")
    )


def _checks(table: str, checks: dict[str, str]) -> list[sa.CheckConstraint]:
    return [sa.CheckConstraint(expr, name=op.f(f"ck_{table}_{n}")) for n, expr in checks.items()]


def _ts(updated: bool = True) -> list[sa.Column[object]]:
    cols = [
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]
    if updated:
        cols.append(
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            )
        )
    return cols


def _own_fk(
    table: str, column: str, target: str, extra: tuple[str, ...] = ()
) -> sa.ForeignKeyConstraint:
    """Составной FK со своим контуром: (contour, column, *extra) -> target (contour, id, *extra);
    имя — по столбцу ссылки (как у одностолбцового FK)."""
    return sa.ForeignKeyConstraint(
        ["contour", column, *extra],
        [f"{target}.contour", f"{target}.id", *(f"{target}.{c}" for c in extra)],
        name=op.f(f"fk_{table}_{column}_{target}"),
        ondelete="CASCADE",
    )


def _contour_id(table: str) -> sa.UniqueConstraint:
    """Цель составных FK с контуром."""
    return sa.UniqueConstraint("contour", "id", name=f"uq_{table}_contour_id")


def _sort() -> sa.Column[object]:
    return sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False)


def upgrade() -> None:
    t = "process_condition"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        _sort(),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{t}")),
        _contour_fk(t),
        _created_by(t),
        *_checks(t, CONDITION_CHECKS),
        sa.UniqueConstraint("contour", "name_key", name="uq_process_condition_name"),
        _contour_id(t),
    )
    t = "process_condition_value"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("condition_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        _sort(),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{t}")),
        _contour_fk(t),
        _own_fk(t, "condition_id", "process_condition"),
        _created_by(t),
        *_checks(t, VALUE_CHECKS),
        sa.UniqueConstraint("condition_id", "name_key", name="uq_process_condition_value_name"),
        _contour_id(t),
        sa.UniqueConstraint(
            "contour", "id", "condition_id", name="uq_process_condition_value_condition"
        ),
    )
    t = "process_applicability"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("process_number", sa.String(50), nullable=False),
        sa.Column("value_id", sa.BigInteger(), nullable=False),
        *_ts(updated=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{t}")),
        _contour_fk(t),
        _own_fk(t, "value_id", "process_condition_value"),
        _created_by(t),
        sa.UniqueConstraint(
            "contour", "process_number", "value_id", name="uq_process_applicability"
        ),
    )
    op.create_index("ix_process_applicability_value", t, ["value_id"])
    op.create_unique_constraint("uq_process_flow_contour_id", "process_flow", ["contour", "id"])
    t = "process_flow_condition"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("flow_id", sa.BigInteger(), nullable=False),
        sa.Column("value_id", sa.BigInteger(), nullable=False),
        *_ts(updated=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{t}")),
        _contour_fk(t),
        _own_fk(t, "flow_id", "process_flow"),
        _own_fk(t, "value_id", "process_condition_value"),
        _created_by(t),
        sa.UniqueConstraint("flow_id", "value_id", name="uq_process_flow_condition"),
    )
    op.create_index("ix_process_flow_condition_value", t, ["value_id"])
    t = "process_scenario"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_key", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        _sort(),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{t}")),
        _contour_fk(t),
        _created_by(t),
        *_checks(t, SCENARIO_CHECKS),
        sa.UniqueConstraint("contour", "name_key", name="uq_process_scenario_name"),
        _contour_id(t),
    )
    t = "process_scenario_value"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("scenario_id", sa.BigInteger(), nullable=False),
        sa.Column("condition_id", sa.BigInteger(), nullable=False),
        sa.Column("value_id", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{t}")),
        _contour_fk(t),
        _own_fk(t, "scenario_id", "process_scenario"),
        _own_fk(t, "condition_id", "process_condition"),
        # значение принадлежит своему условию и контуру
        _own_fk(t, "value_id", "process_condition_value", ("condition_id",)),
        sa.UniqueConstraint("scenario_id", "condition_id", name="uq_process_scenario_value"),
    )
    op.create_index("ix_process_scenario_value_value", t, ["value_id"])

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")  # noqa: S608
    op.execute("DELETE FROM change_log WHERE entity = 'process' AND field = 'conditions'")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_index("ix_process_scenario_value_value", table_name="process_scenario_value")
    op.drop_table("process_scenario_value")
    op.drop_table("process_scenario")
    op.drop_index("ix_process_flow_condition_value", table_name="process_flow_condition")
    op.drop_table("process_flow_condition")
    op.drop_constraint("uq_process_flow_contour_id", "process_flow", type_="unique")
    op.drop_index("ix_process_applicability_value", table_name="process_applicability")
    op.drop_table("process_applicability")
    op.drop_table("process_condition_value")
    op.drop_table("process_condition")
