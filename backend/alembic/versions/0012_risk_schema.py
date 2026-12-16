"""Модуль «Управление рисками» (ADR-09, спринт 15): схема `risk` — методология, справочники,
реестр, увязка, импорт. Во всех таблицах `contour` FK contours.code + индекс (ADR-08).
Снимки неизменяемы (триггер forbid_mutation из 0003). change_log принимает entity
'risk', 'risk_assessment', 'risk_action', 'risk_methodology', 'risk_import'.

Downgrade: DROP SCHEMA risk CASCADE, прежний CHECK change_log (записи модуля удаляются).

Revision ID: 0012
Revises: 0011
Create Date: 2026-10-01
"""

from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

S = "risk"
NAMING = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}
NUM = sa.Numeric(18, 6)
RUB = sa.Numeric(18, 2)
OLD_ENTITIES = "'position','driver','setting','process_maturity','it_system','process_it'"
RISK_ENTITIES = "'risk','risk_assessment','risk_action','risk_methodology','risk_import'"

metadata = sa.MetaData(naming_convention=NAMING)
# таблицы public, на которые ссылаются FK (не создаются — только для разрешения ссылок)
sa.Table("contours", metadata, sa.Column("code", sa.String(20), primary_key=True))
sa.Table("users", metadata, sa.Column("id", sa.Uuid(), primary_key=True))


def _id(big: bool = False) -> sa.Column[Any]:
    return sa.Column(
        "id", sa.BigInteger() if big else sa.Integer(), sa.Identity(), primary_key=True
    )


def _contour(*, pk: bool = False, index: bool = True) -> sa.Column[Any]:
    return sa.Column(
        "contour",
        sa.String(20),
        sa.ForeignKey("contours.code"),
        primary_key=pk,
        nullable=False,
        index=index,
    )


def _ts(name: str = "created_at") -> sa.Column[Any]:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def _version_fk() -> sa.Column[Any]:
    return sa.Column(
        "version_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.methodology_versions.id", ondelete="CASCADE"),
        nullable=False,
    )


def _risk_fk(*, pk: bool = False, nullable: bool = False) -> sa.Column[Any]:
    return sa.Column(
        "risk_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.risks.id", ondelete="CASCADE"),
        primary_key=pk,
        nullable=nullable,
    )


def _in(column: str, values: tuple[str, ...], name: str) -> sa.CheckConstraint:
    return sa.CheckConstraint(f"{column} IN ({', '.join(repr(v) for v in values)})", name=name)


def _jsonb(name: str, default: str = "'{}'::jsonb") -> sa.Column[Any]:
    return sa.Column(name, JSONB(), server_default=sa.text(default), nullable=False)


def _dictionary(name: str) -> sa.Table:
    return sa.Table(
        name,
        metadata,
        _id(),
        _contour(),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.UniqueConstraint("contour", "name", name=f"uq_{name}_contour_name"),
        schema=S,
    )


def _link(name: str, left: str, left_ref: str) -> sa.Table:
    """Связь n:m «риск — объект»: PK (risk_id, <left>)."""
    return sa.Table(
        name,
        metadata,
        _risk_fk(pk=True),
        sa.Column(
            left, sa.Integer(), sa.ForeignKey(left_ref, ondelete="CASCADE"), primary_key=True
        ),
        _contour(),
        schema=S,
    )


# ---------- импорт ----------
sa.Table(
    "risk_imports",
    metadata,
    _id(),
    _contour(index=False),
    sa.Column("file_name", sa.String(300), nullable=False),
    sa.Column("uploaded_by", sa.Uuid(), sa.ForeignKey("users.id")),
    _jsonb("report"),
    _ts(),
    sa.Index("ix_risk_imports_contour_id", "contour", "id"),
    schema=S,
)

# ---------- методология ----------
sa.Table(
    "methodology_versions",
    metadata,
    _id(),
    _contour(),
    sa.Column("number", sa.String(20), nullable=False),
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("published_at", sa.Date()),
    sa.Column("author_id", sa.Uuid(), sa.ForeignKey("users.id")),
    sa.Column("comment", sa.Text()),
    sa.Column("protocol_ref", sa.Text()),
    _jsonb("passport"),
    sa.Column("rating_base", NUM, server_default=sa.text("10"), nullable=False),
    sa.Column("rating_divisor", NUM, server_default=sa.text("3"), nullable=False),
    _ts(),
    _ts("updated_at"),
    sa.UniqueConstraint("contour", "number", name="uq_methodology_versions_contour_number"),
    _in("status", ("draft", "published", "archived"), "status"),
    schema=S,
)
sa.Table(
    "consequence_types",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("code", sa.String(20), nullable=False),
    sa.Column("name", sa.String(200), nullable=False),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    sa.UniqueConstraint("version_id", "code", name="uq_consequence_types_version_id"),
    schema=S,
)
sa.Table(
    "consequence_levels",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("level", sa.SmallInteger(), nullable=False),
    sa.Column("name", sa.Text(), nullable=False),
    sa.UniqueConstraint("version_id", "level", name="uq_consequence_levels_version_id"),
    sa.CheckConstraint("level BETWEEN 1 AND 5", name="level"),
    schema=S,
)
sa.Table(
    "consequence_criteria",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("level", sa.SmallInteger(), nullable=False),
    sa.Column("type_code", sa.String(20), nullable=False),
    sa.Column("text", sa.Text(), nullable=False),
    sa.UniqueConstraint(
        "version_id", "level", "type_code", name="uq_consequence_criteria_version_id"
    ),
    schema=S,
)
sa.Table(
    "fin_thresholds",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("level", sa.SmallInteger(), nullable=False),
    sa.Column("min_rub", RUB),
    sa.Column("max_rub", RUB),
    sa.Column("text", sa.Text()),
    sa.UniqueConstraint("version_id", "level", name="uq_fin_thresholds_version_id"),
    schema=S,
)
sa.Table(
    "probability_scale",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("code", sa.String(5), nullable=False),
    sa.Column("rank", sa.SmallInteger(), nullable=False),
    sa.Column("definition", sa.Text()),
    sa.Column("application_rule", sa.Text()),
    sa.UniqueConstraint("version_id", "code", name="uq_probability_scale_version_id"),
    schema=S,
)
sa.Table(
    "zones",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("code", sa.String(20), nullable=False),
    sa.Column("name", sa.Text(), nullable=False),
    sa.Column("strategy", sa.Text()),
    sa.Column("owner_actions", sa.Text()),
    sa.Column("report_period", sa.Text()),
    sa.Column("color", sa.String(20)),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    sa.UniqueConstraint("version_id", "code", name="uq_zones_version_id"),
    schema=S,
)
sa.Table(
    "zone_map",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("code", sa.String(5), nullable=False),
    sa.Column("probability_code", sa.String(5), nullable=False),
    sa.Column("level", sa.SmallInteger(), nullable=False),
    sa.Column("zone_id", sa.Integer(), sa.ForeignKey(f"{S}.zones.id"), nullable=False),
    sa.UniqueConstraint("version_id", "code", name="uq_zone_map_version_id"),
    schema=S,
)
sa.Table(
    "grades",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("code", sa.String(5), nullable=False),
    sa.Column("norm_term", sa.Text()),
    sa.Column("description", sa.Text()),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    sa.UniqueConstraint("version_id", "code", name="uq_grades_version_id"),
    schema=S,
)
sa.Table(
    "grade_rules",
    metadata,
    _id(),
    _contour(),
    _version_fk(),
    sa.Column("sort", sa.Integer(), nullable=False),
    sa.Column("source", sa.Text()),
    sa.Column("trigger", sa.Text()),
    sa.Column("grade_code", sa.String(5)),
    sa.Column("norm_term", sa.Text()),
    sa.Column("responders_text", sa.Text()),
    sa.Column("action", sa.Text()),
    sa.Column("recorded_in", sa.Text()),
    sa.UniqueConstraint("version_id", "sort", name="uq_grade_rules_version_id"),
    schema=S,
)

# ---------- справочники контура ----------
for _name in (
    "sources",
    "categories",
    "risk_statuses",
    "action_types",
    "origins",
    "checklist_areas",
    "checklist_categories",
    "violation_groups",
):
    _dictionary(_name)

# ---------- увязка (справочники) ----------
sa.Table(
    "legal_entities",
    metadata,
    _id(),
    _contour(),
    sa.Column("name", sa.String(300), nullable=False),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    sa.Column("coefficient", NUM),
    sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    sa.UniqueConstraint("contour", "name", name="uq_legal_entities_contour_name"),
    schema=S,
)
sa.Table(
    "vnd",
    metadata,
    _id(),
    _contour(),
    sa.Column("source_key", sa.String(100), nullable=False),
    sa.Column("code", sa.String(50)),
    sa.Column("name", sa.Text(), nullable=False),
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("process_number", sa.String(50)),
    sa.Column("plan_no", sa.Integer()),
    sa.Column("purpose", sa.Text()),
    sa.Column("responsible_text", sa.Text()),
    sa.Column("priority", sa.String(50)),
    _ts(),
    _ts("updated_at"),
    sa.UniqueConstraint("contour", "source_key", name="uq_vnd_contour_source_key"),
    _in("status", ("referenced", "to_develop", "draft", "approved", "archived"), "status"),
    schema=S,
)
sa.Table(
    "position_assignments",
    metadata,
    _id(),
    _contour(index=False),
    sa.Column("position_key", sa.String(500), nullable=False),
    sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id")),
    sa.Column("started_on", sa.Date()),
    sa.Column("ended_on", sa.Date()),
    sa.Column("source", sa.String(50)),
    _ts(),
    sa.Index("ix_position_assignments_contour_key", "contour", "position_key"),
    schema=S,
)

# ---------- реестр ----------
sa.Table(
    "risks",
    metadata,
    _id(),
    _contour(),
    sa.Column("code", sa.String(10), nullable=False),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    sa.Column("source_id", sa.Integer(), sa.ForeignKey(f"{S}.sources.id")),
    sa.Column("category_id", sa.Integer(), sa.ForeignKey(f"{S}.categories.id")),
    sa.Column("name", sa.Text(), nullable=False),
    sa.Column("scenario", sa.Text()),
    sa.Column("legal_basis", sa.Text()),
    sa.Column("measures_text", sa.Text()),
    sa.Column("owner_text", sa.Text()),
    sa.Column("control_text", sa.Text()),
    sa.Column("oversight_text", sa.Text()),
    sa.Column("kri_text", sa.Text()),
    sa.Column("links_text", sa.Text()),
    sa.Column("links_comment", sa.Text()),
    sa.Column("origin_id", sa.Integer(), sa.ForeignKey(f"{S}.origins.id")),
    sa.Column("status_id", sa.Integer(), sa.ForeignKey(f"{S}.risk_statuses.id")),
    sa.Column("owner_position_key", sa.String(500)),
    _jsonb("control_position_keys", "'[]'::jsonb"),
    _ts(),
    _ts("updated_at"),
    sa.UniqueConstraint("contour", "code", name="uq_risks_contour_code"),
    schema=S,
)
sa.Table(
    "risk_assessments",
    metadata,
    _id(big=True),
    _contour(),
    _risk_fk(),
    sa.Column(
        "version_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.methodology_versions.id"),
        nullable=False,
    ),
    _ts("assessed_at"),
    sa.Column("assessed_by", sa.Uuid(), sa.ForeignKey("users.id")),
    sa.Column("level", sa.SmallInteger(), nullable=False),
    sa.Column("probability_code", sa.String(5), nullable=False),
    sa.Column("priority_code", sa.String(5), nullable=False),
    sa.Column("score", sa.Integer(), nullable=False),
    sa.Column("zone_id", sa.Integer(), sa.ForeignKey(f"{S}.zones.id")),
    sa.Column("zone_code", sa.String(20)),
    sa.Column("justification", sa.Text()),
    sa.Column("channel", sa.String(10), nullable=False),
    _in("channel", ("ui", "file", "recalc"), "channel"),
    sa.Index(
        "ix_risk_assessments_risk_at",
        "risk_id",
        sa.text("assessed_at DESC"),
        sa.text("id DESC"),
    ),
    schema=S,
)
_link("risk_consequence_types", "consequence_type_id", f"{S}.consequence_types.id")
sa.Table(
    "committee_meetings",
    metadata,
    _id(),
    _contour(),
    sa.Column("meeting_date", sa.Date()),
    sa.Column("protocol_ref", sa.Text()),
    sa.Column("participants", sa.Text()),
    sa.Column("origin", sa.String(20), server_default=sa.text("'manual'"), nullable=False),
    _ts(),
    schema=S,
)
sa.Table(
    "committee_records",
    metadata,
    _id(),
    _contour(),
    sa.Column(
        "meeting_id", sa.Integer(), sa.ForeignKey(f"{S}.committee_meetings.id"), nullable=False
    ),
    sa.Column("code", sa.String(10), nullable=False),
    sa.Column("risk_id", sa.Integer(), sa.ForeignKey(f"{S}.risks.id")),
    sa.Column("registered_on", sa.Date()),
    sa.Column("registered_text", sa.Text()),
    sa.Column("event", sa.Text()),
    sa.Column("legal_entity_text", sa.Text()),
    sa.Column("legal_entity_id", sa.Integer(), sa.ForeignKey(f"{S}.legal_entities.id")),
    sa.Column("owner_text", sa.Text()),
    sa.Column("priority_code", sa.String(5)),
    sa.Column("zone_code", sa.String(20)),
    sa.Column("status", sa.Text()),
    sa.Column("plan_text", sa.Text()),
    sa.Column("due_text", sa.Text()),
    sa.Column("monthly_result", sa.Text()),
    sa.Column("escalation", sa.Text()),
    sa.UniqueConstraint("contour", "code", name="uq_committee_records_contour_code"),
    schema=S,
)
sa.Table(
    "actions",
    metadata,
    _id(),
    _contour(),
    sa.Column("code", sa.String(10), nullable=False),
    sa.Column("action_type_id", sa.Integer(), sa.ForeignKey(f"{S}.action_types.id")),
    sa.Column("name", sa.Text(), nullable=False),
    sa.Column("purpose", sa.Text()),
    sa.Column("status", sa.String(20), server_default=sa.text("'unassigned'"), nullable=False),
    sa.Column("origin", sa.String(20), nullable=False),
    sa.Column("origin_ref", sa.String(50), server_default=sa.text("''"), nullable=False),
    sa.Column("norm_hash", sa.String(64), server_default=sa.text("''"), nullable=False),
    sa.Column("committee_record_id", sa.Integer(), sa.ForeignKey(f"{S}.committee_records.id")),
    sa.Column("vnd_id", sa.Integer(), sa.ForeignKey(f"{S}.vnd.id")),
    sa.Column("responsible_text", sa.Text()),
    sa.Column("priority", sa.String(50)),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    _ts(),
    _ts("updated_at"),
    sa.UniqueConstraint("contour", "code", name="uq_actions_contour_code"),
    sa.UniqueConstraint(
        "contour", "origin", "origin_ref", "norm_hash", name="uq_actions_contour_origin"
    ),
    _in("origin", ("registry_q", "committee", "dev_plan", "manual"), "origin"),
    _in("status", ("unassigned", "planned", "in_progress", "done", "cancelled"), "status"),
    schema=S,
)
sa.Table(
    "action_risks",
    metadata,
    sa.Column(
        "action_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.actions.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    _risk_fk(pk=True),
    _contour(),
    schema=S,
)
sa.Table(
    "kri",
    metadata,
    _id(),
    _contour(),
    _risk_fk(),
    sa.Column("name", sa.Text(), nullable=False),
    sa.Column("formula", sa.Text()),
    sa.Column("source", sa.Text()),
    sa.Column("period", sa.Text()),
    sa.Column("thresholds", JSONB()),
    sa.Column("norm_hash", sa.String(64), nullable=False),
    sa.Column("sort", sa.Integer(), server_default=sa.text("0"), nullable=False),
    sa.UniqueConstraint("risk_id", "norm_hash", name="uq_kri_risk_id"),
    schema=S,
)
sa.Table(
    "checklist_items",
    metadata,
    _id(),
    _contour(),
    sa.Column("number", sa.Integer(), nullable=False),
    sa.Column("grade_code", sa.String(5)),
    sa.Column("norm_term", sa.Text()),
    sa.Column("area_id", sa.Integer(), sa.ForeignKey(f"{S}.checklist_areas.id")),
    sa.Column("violation_group", sa.Text()),
    sa.Column("violation", sa.Text(), nullable=False),
    sa.Column("category_id", sa.Integer(), sa.ForeignKey(f"{S}.checklist_categories.id")),
    sa.Column("legal_basis", sa.Text()),
    sa.Column("update_note", sa.Text()),
    sa.UniqueConstraint("contour", "number", name="uq_checklist_items_contour_number"),
    schema=S,
)
sa.Table(
    "checklist_item_risks",
    metadata,
    sa.Column(
        "item_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.checklist_items.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    _risk_fk(pk=True),
    _contour(),
    schema=S,
)
sa.Table(
    "calibration_questions",
    metadata,
    _id(),
    _contour(),
    sa.Column("number", sa.Integer(), nullable=False),
    sa.Column("question", sa.Text(), nullable=False),
    sa.Column("purpose", sa.Text()),
    sa.Column("addressee", sa.Text()),
    sa.Column("status", sa.String(20), server_default=sa.text("'open'"), nullable=False),
    sa.Column("answer", sa.Text()),
    sa.UniqueConstraint("contour", "number", name="uq_calibration_questions_contour_number"),
    _in("status", ("open", "answered", "closed"), "status"),
    schema=S,
)
sa.Table(
    "question_risks",
    metadata,
    sa.Column(
        "question_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.calibration_questions.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    _risk_fk(pk=True),
    _contour(),
    schema=S,
)
sa.Table(
    "data_quality_flags",
    metadata,
    _id(big=True),
    _contour(index=False),
    sa.Column("entity", sa.String(30), nullable=False),
    sa.Column("entity_key", sa.String(100), nullable=False),
    sa.Column("field", sa.String(50), nullable=False),
    sa.Column("kind", sa.String(20), nullable=False),
    sa.Column("text", sa.Text()),
    sa.Column(
        "import_id", sa.Integer(), sa.ForeignKey(f"{S}.risk_imports.id", ondelete="SET NULL")
    ),
    _ts(),
    sa.Index("ix_data_quality_flags_entity", "contour", "entity", "entity_key"),
    _in("kind", ("clarify", "gap", "mismatch"), "kind"),
    schema=S,
)
sa.Table(
    "snapshots",
    metadata,
    _id(),
    _contour(),
    sa.Column("snapshot_date", sa.Date(), nullable=False),
    sa.Column("kind", sa.String(20), nullable=False),
    sa.Column(
        "version_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.methodology_versions.id"),
        nullable=False,
    ),
    sa.Column("payload", JSONB(), nullable=False),
    sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id")),
    _ts(),
    schema=S,
)
_link("risk_legal_entities", "legal_entity_id", f"{S}.legal_entities.id")
sa.Table(
    "risk_processes",
    metadata,
    _risk_fk(pk=True),
    sa.Column("process_number", sa.String(50), primary_key=True),
    _contour(index=False),
    sa.Index("ix_risk_processes_contour_number", "contour", "process_number"),
    schema=S,
)
_link("risk_vnd", "vnd_id", f"{S}.vnd.id")


def upgrade() -> None:
    op.execute(f"CREATE SCHEMA {S}")
    metadata.create_all(op.get_bind(), tables=[t for t in metadata.sorted_tables if t.schema == S])
    # снимки неизменяемы (как calc_versions, ADR-04)
    op.execute(
        f"CREATE TRIGGER snapshots_immutable BEFORE UPDATE OR DELETE ON {S}.snapshots "
        "FOR EACH ROW EXECUTE FUNCTION forbid_mutation()"
    )
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"),
        "change_log",
        f"entity IN ({OLD_ENTITIES},{RISK_ENTITIES})",
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({RISK_ENTITIES})")  # noqa: S608
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({OLD_ENTITIES})"
    )
    op.execute(f"DROP SCHEMA {S} CASCADE")
