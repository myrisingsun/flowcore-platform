"""Модуль рисков, спринт 19 — увязка с процессами, оргструктурой и юрлицами УК.

- risk.position_assignments: сотрудник — ссылка на строку загруженной оргструктуры
  (org_row_id, org_import_id), учётная запись или табельный код (ФИО не хранится);
  источник org | manual (NOT NULL), комментарий, updated_at; даты окончания не раньше начала;
- risk.match_aliases: журнал досопоставления «текст книги -> должность / внешняя роль /
  юрлицо» (применяется ко всем записям с этим текстом и при повторных загрузках);
- risk.grade_rule_positions: «кто реагирует» правила реагирования -> должности контура
  (по номеру правила, origin auto | manual);
- risk.objects: объекты юрлиц (адрес, тип фонда, площадь МОП);
- risk.risk_processes, risk.risk_vnd: origin file | manual — повторная загрузка книги
  сверяет только связи из файла, ручные сохраняются;
- change_log принимает entity 'risk_linking', 'risk_assignment', 'risk_reference'.

Downgrade удаляет добавленное (назначения из оргструктуры, досопоставление, связи правил
с должностями, объекты и записи журнала новых сущностей теряются).

Revision ID: 0016
Revises: 0015
Create Date: 2026-10-17
"""

import sqlalchemy as sa

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

S = "risk"
ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export'"
)
NEW_ENTITIES = "'risk_linking','risk_assignment','risk_reference'"
PA = "position_assignments"


def _ts(name: str = "created_at") -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def _contour(table: str, *, primary_key: bool = False) -> sa.Column:
    return sa.Column(
        "contour",
        sa.String(20),
        sa.ForeignKey("contours.code", name=f"fk_{table}_contour_contours"),
        nullable=False,
        primary_key=primary_key,
    )


def upgrade() -> None:
    # назначения: источник обязателен (прежние записи без источника — ручные)
    op.execute(f"UPDATE {S}.{PA} SET source = 'manual' WHERE source IS NULL OR source <> 'org'")
    op.alter_column(PA, "source", nullable=False, server_default=sa.text("'manual'"), schema=S)
    op.add_column(
        PA,
        sa.Column(
            "org_import_id",
            sa.Integer(),
            sa.ForeignKey(
                "org_imports.id",
                ondelete="SET NULL",
                name="fk_position_assignments_org_import_id_org_imports",
            ),
        ),
        schema=S,
    )
    op.add_column(
        PA,
        sa.Column(
            "org_row_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "org_rows.id",
                ondelete="SET NULL",
                name="fk_position_assignments_org_row_id_org_rows",
            ),
        ),
        schema=S,
    )
    op.add_column(PA, sa.Column("employee_code", sa.String(50)), schema=S)
    op.add_column(PA, sa.Column("comment", sa.Text()), schema=S)
    op.add_column(PA, _ts("updated_at"), schema=S)
    op.execute(
        f"UPDATE {S}.{PA} SET ended_on = started_on "
        "WHERE ended_on IS NOT NULL AND started_on IS NOT NULL AND ended_on < started_on"
    )
    op.create_check_constraint(
        op.f("ck_position_assignments_source"), PA, "source IN ('org', 'manual')", schema=S
    )
    op.create_check_constraint(
        op.f("ck_position_assignments_dates"),
        PA,
        "ended_on IS NULL OR started_on IS NULL OR ended_on >= started_on",
        schema=S,
    )

    op.create_table(
        "match_aliases",
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour("match_aliases"),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("text_norm", sa.String(500), nullable=False),
        sa.Column("label", sa.String(500), nullable=False),
        sa.Column("position_key", sa.String(500)),
        sa.Column("external", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "legal_entity_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.legal_entities.id",
                ondelete="CASCADE",
                name="fk_match_aliases_legal_entity_id_legal_entities",
            ),
        ),
        sa.Column(
            "created_by",
            sa.Uuid(),
            sa.ForeignKey("users.id", name="fk_match_aliases_created_by_users"),
        ),
        _ts(),
        sa.PrimaryKeyConstraint("id", name="pk_match_aliases"),
        sa.UniqueConstraint("contour", "kind", "text_norm", name="uq_match_aliases_contour_kind"),
        sa.CheckConstraint(
            "kind IN ('position', 'legal_entity')", name=op.f("ck_match_aliases_kind")
        ),
        schema=S,
    )
    op.create_index("ix_risk_match_aliases_contour", "match_aliases", ["contour"], schema=S)

    op.create_table(
        "grade_rule_positions",
        _contour("grade_rule_positions", primary_key=True),
        sa.Column("rule_no", sa.Integer(), primary_key=True),
        sa.Column("position_key", sa.String(500), primary_key=True),
        sa.Column("origin", sa.String(10), server_default=sa.text("'auto'"), nullable=False),
        sa.PrimaryKeyConstraint(
            "contour", "rule_no", "position_key", name="pk_grade_rule_positions"
        ),
        sa.CheckConstraint(
            "origin IN ('file', 'manual', 'auto')", name=op.f("ck_grade_rule_positions_origin")
        ),
        schema=S,
    )

    op.create_table(
        "objects",
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour("objects"),
        sa.Column(
            "legal_entity_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.legal_entities.id",
                ondelete="SET NULL",
                name="fk_objects_legal_entity_id_legal_entities",
            ),
        ),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("address", sa.Text()),
        sa.Column("fund_type", sa.String(20)),
        sa.Column("mop_area", sa.Numeric(14, 2)),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        _ts(),
        _ts("updated_at"),
        sa.PrimaryKeyConstraint("id", name="pk_objects"),
        sa.UniqueConstraint("contour", "name", name="uq_objects_contour_name"),
        sa.CheckConstraint("fund_type IN ('apartments', 'mkd')", name=op.f("ck_objects_fund_type")),
        sa.CheckConstraint("mop_area IS NULL OR mop_area >= 0", name=op.f("ck_objects_mop_area")),
        schema=S,
    )
    op.create_index("ix_risk_objects_contour", "objects", ["contour"], schema=S)

    for table in ("risk_processes", "risk_vnd"):
        op.add_column(
            table,
            sa.Column("origin", sa.String(10), server_default=sa.text("'file'"), nullable=False),
            schema=S,
        )
        op.create_check_constraint(
            op.f(f"ck_{table}_origin"), table, "origin IN ('file', 'manual')", schema=S
        )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")  # noqa: S608
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    for table in ("risk_processes", "risk_vnd"):
        op.drop_constraint(op.f(f"ck_{table}_origin"), table, type_="check", schema=S)
        op.drop_column(table, "origin", schema=S)
    op.drop_index("ix_risk_objects_contour", "objects", schema=S)
    op.drop_table("objects", schema=S)
    op.drop_table("grade_rule_positions", schema=S)
    op.drop_index("ix_risk_match_aliases_contour", "match_aliases", schema=S)
    op.drop_table("match_aliases", schema=S)
    op.drop_constraint(op.f("ck_position_assignments_dates"), PA, type_="check", schema=S)
    op.drop_constraint(op.f("ck_position_assignments_source"), PA, type_="check", schema=S)
    for col in ("updated_at", "comment", "employee_code", "org_row_id", "org_import_id"):
        op.drop_column(PA, col, schema=S)
    op.alter_column(PA, "source", nullable=True, server_default=None, schema=S)
