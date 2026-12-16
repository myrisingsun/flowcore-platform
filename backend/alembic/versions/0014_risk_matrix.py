"""Модуль рисков, спринт 17 — матрица (FR-R-01…13).

- risk.risks: мягкое удаление (когда, кто, причина), целевая оценка (уровень, вероятность,
  срок), причина статуса, ссылка на решение комитета для «Принят» (запись K-NNN или
  заседание);
- risk.risk_assessments: типы последствий на момент оценки (коды, JSONB);
- risk.committee_meetings: снимок заседания;
- risk.snapshots: вид снимка committee | manual;
- risk.calibration_questions: дата ответа;
- risk.grade_rule_risks: связи правил реагирования с рисками (n:m) по номеру правила —
  правила версионируются вместе с методологией, номер сохраняется между версиями;
- risk.committee_records: мягкое удаление (deleted_at) — коды K-NNN не переиспользуются;
- ПДн (данные): тексты владельца, контроля, надзора риска, владельца записи комитета и
  адресата вопроса очищаются от скобок по правилу strip_notes (там бывают ФИО), пометки
  качества этих полей — от «(…)»;
- change_log принимает entity 'risk_snapshot', 'risk_committee', 'risk_checklist',
  'risk_grade_rule', 'risk_question'.

Downgrade удаляет добавленное (значения и записи журнала новых сущностей теряются);
очищенные тексты не восстанавливаются.

Revision ID: 0014
Revises: 0013
Create Date: 2026-10-17
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

S = "risk"
ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import'"
)
NEW_ENTITIES = "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question'"
# strip_notes (app/domain/risk/text.py): без «(…)» и «[…]», пробелы схлопнуты, по краям
# без « ,;.\t»; пустое -> NULL
STRIP_NOTES_SQL = (
    r"NULLIF(btrim(regexp_replace(regexp_replace({col}, '\s*(\([^()]*\)|\[[^][]*\])', '',"
    r" 'g'), '\s+', ' ', 'g'), E' ,;.\t'), '')"
)
# strip_parens: без «(…)», пометки «[…]» остаются
STRIP_PARENS_SQL = (
    r"btrim(regexp_replace(regexp_replace({col}, '\s*\([^()]*\)', '', 'g'), '\s+', ' ', 'g'))"
)
PERSONAL_COLUMNS = (
    ("risks", "owner_text"),
    ("risks", "control_text"),
    ("risks", "oversight_text"),
    ("committee_records", "owner_text"),
    ("calibration_questions", "addressee"),
)
PERSONAL_FLAGS = (
    ("risk", "owner"),
    ("risk", "control"),
    ("risk", "oversight"),
    ("committee_record", "owner"),
    ("question", "addressee"),
)
RISK_COLUMNS = (
    "deleted_at",
    "deleted_by",
    "deleted_reason",
    "target_level",
    "target_probability_code",
    "target_due",
    "status_reason",
    "accepted_record_id",
    "accepted_meeting_id",
)


def upgrade() -> None:
    op.add_column("risks", sa.Column("deleted_at", sa.DateTime(timezone=True)), schema=S)
    op.add_column(
        "risks",
        sa.Column(
            "deleted_by",
            sa.Uuid(),
            sa.ForeignKey("users.id", name="fk_risks_deleted_by_users"),
        ),
        schema=S,
    )
    op.add_column("risks", sa.Column("deleted_reason", sa.Text()), schema=S)
    op.add_column("risks", sa.Column("target_level", sa.SmallInteger()), schema=S)
    op.add_column("risks", sa.Column("target_probability_code", sa.String(5)), schema=S)
    op.add_column("risks", sa.Column("target_due", sa.Date()), schema=S)
    op.add_column("risks", sa.Column("status_reason", sa.Text()), schema=S)
    op.add_column(
        "risks",
        sa.Column(
            "accepted_record_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.committee_records.id",
                ondelete="SET NULL",
                name="fk_risks_accepted_record_id_committee_records",
            ),
        ),
        schema=S,
    )
    op.add_column(
        "risks",
        sa.Column(
            "accepted_meeting_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.committee_meetings.id",
                ondelete="SET NULL",
                name="fk_risks_accepted_meeting_id_committee_meetings",
            ),
        ),
        schema=S,
    )
    op.create_check_constraint(
        op.f("ck_risks_target_level"), "risks", "target_level BETWEEN 1 AND 5", schema=S
    )

    op.add_column(
        "risk_assessments",
        sa.Column(
            "consequence_codes", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False
        ),
        schema=S,
    )
    op.add_column(
        "committee_meetings",
        sa.Column(
            "snapshot_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.snapshots.id",
                ondelete="SET NULL",
                name="fk_committee_meetings_snapshot_id_snapshots",
            ),
        ),
        schema=S,
    )
    op.create_check_constraint(
        op.f("ck_snapshots_kind"), "snapshots", "kind IN ('committee', 'manual')", schema=S
    )
    op.add_column("calibration_questions", sa.Column("answered_on", sa.Date()), schema=S)
    op.add_column(
        "committee_records", sa.Column("deleted_at", sa.DateTime(timezone=True)), schema=S
    )
    clean_personal_data()

    op.create_table(
        "grade_rule_risks",
        sa.Column("rule_no", sa.Integer(), primary_key=True),
        sa.Column(
            "risk_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.risks.id", ondelete="CASCADE", name="fk_grade_rule_risks_risk_id_risks"
            ),
            primary_key=True,
        ),
        sa.Column(
            "contour",
            sa.String(20),
            sa.ForeignKey("contours.code", name="fk_grade_rule_risks_contour_contours"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("rule_no", "risk_id", name="pk_grade_rule_risks"),
        schema=S,
    )
    op.create_index(
        "ix_grade_rule_risks_contour_rule", "grade_rule_risks", ["contour", "rule_no"], schema=S
    )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def clean_personal_data() -> None:
    """ПДн: тексты в скобках из книги v3 не хранятся (правило strip_notes)."""
    for table, col in PERSONAL_COLUMNS:
        op.execute(
            f"UPDATE {S}.{table} SET {col} = {STRIP_NOTES_SQL.format(col=col)} "  # noqa: S608
            f"WHERE {col} IS NOT NULL"
        )
    for entity, fld in PERSONAL_FLAGS:
        op.execute(
            f"UPDATE {S}.data_quality_flags SET text = {STRIP_PARENS_SQL.format(col='text')} "  # noqa: S608
            f"WHERE entity = '{entity}' AND field = '{fld}' AND strpos(text, '(') > 0"
        )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")  # noqa: S608
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_index("ix_grade_rule_risks_contour_rule", "grade_rule_risks", schema=S)
    op.drop_table("grade_rule_risks", schema=S)
    op.drop_column("committee_records", "deleted_at", schema=S)
    op.drop_column("calibration_questions", "answered_on", schema=S)
    op.drop_constraint(op.f("ck_snapshots_kind"), "snapshots", schema=S)
    op.drop_column("committee_meetings", "snapshot_id", schema=S)
    op.drop_column("risk_assessments", "consequence_codes", schema=S)
    op.drop_constraint(op.f("ck_risks_target_level"), "risks", schema=S)
    for name in reversed(RISK_COLUMNS):
        op.drop_column("risks", name, schema=S)
