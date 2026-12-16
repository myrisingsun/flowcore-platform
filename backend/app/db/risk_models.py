"""Модуль «Управление рисками» (ADR-09): схема БД `risk`. Все таблицы несут `contour`
(ADR-08; данные — по контуру, ADR-39). Тексты из книги v3 (владелец, контроль) могут содержать
ФИО в скобках: в логи, журнал и отчёты импорта они не пишутся — только текст без скобок."""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

SCHEMA = "risk"
NUM = Numeric(18, 6)
RUB = Numeric(18, 2)

VERSION_STATUSES = ("draft", "published", "archived")
ASSESSMENT_CHANNELS = ("ui", "file", "recalc")
ACTION_ORIGINS = ("registry_q", "committee", "dev_plan", "manual")
ACTION_STATUSES = ("unassigned", "planned", "in_progress", "done", "confirmed", "cancelled")
ACTION_EFFECTS = ("probability", "consequence", "both")
EVIDENCE_KINDS = ("file", "link")
TASK_KINDS = ("reassess",)
TASK_STATUSES = ("open", "done", "cancelled")
NOTIFICATION_KINDS = ("digest", "reminder")
VND_STATUSES = ("referenced", "to_develop", "draft", "approved", "archived")
FLAG_KINDS = ("clarify", "gap", "mismatch")
QUESTION_STATUSES = ("open", "answered", "closed")
SNAPSHOT_KINDS = ("committee", "manual")
NORM_UNITS = ("minutes", "hours", "work_days", "months")
ASSIGNMENT_SOURCES = ("org", "manual")
ALIAS_KINDS = ("position", "legal_entity")
FUND_TYPES = ("apartments", "mkd")
LINK_ORIGINS = ("file", "manual", "auto")
# «кто реагирует»: excluded — снята вручную (автосопоставление не возвращает)
RULE_LINK_ORIGINS = (*LINK_ORIGINS, "excluded")
POSITION_ORIGINS = ("auto", "manual")


def _ts() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now())


def _ts_upd() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


def _contour(*, primary_key: bool = False) -> Mapped[str]:
    return mapped_column(
        String(20), ForeignKey("contours.code"), primary_key=primary_key, index=True
    )


def _version_fk() -> Mapped[int]:
    return mapped_column(ForeignKey(f"{SCHEMA}.methodology_versions.id", ondelete="CASCADE"))


def _risk_fk(*, primary_key: bool = False) -> Mapped[int]:
    return mapped_column(
        ForeignKey(f"{SCHEMA}.risks.id", ondelete="CASCADE"), primary_key=primary_key
    )


def _in(column: str, values: tuple[str, ...], name: str) -> CheckConstraint:
    return CheckConstraint(f"{column} IN ({', '.join(repr(v) for v in values)})", name=name)


# ---------- импорт ----------


class RiskImport(Base):
    __tablename__ = "risk_imports"
    __table_args__ = (Index("ix_risk_imports_contour_id", "contour", "id"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    file_name: Mapped[str] = mapped_column(String(300))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    report: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = _ts()


# ---------- методология ----------


class MethodologyVersion(Base):
    """Версия методологии; оценка риска всегда ссылается на версию (FR-M-01).
    passport — описательные поля листа 0 (раздел -> содержание)."""

    __tablename__ = "methodology_versions"
    __table_args__ = (
        UniqueConstraint("contour", "number", name="uq_methodology_versions_contour_number"),
        _in("status", VERSION_STATUSES, "status"),
        # одна опубликованная и один черновик на контур (0013)
        Index(
            "uq_methodology_versions_one_published",
            "contour",
            unique=True,
            postgresql_where=text("status = 'published'"),
        ),
        Index(
            "uq_methodology_versions_one_draft",
            "contour",
            unique=True,
            postgresql_where=text("status = 'draft'"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    number: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20))
    published_at: Mapped[date | None] = mapped_column(Date)
    author_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    comment: Mapped[str | None] = mapped_column(Text)
    protocol_ref: Mapped[str | None] = mapped_column(Text)
    passport: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    rating_base: Mapped[Decimal] = mapped_column(NUM, server_default=text("10"))
    rating_divisor: Mapped[Decimal] = mapped_column(NUM, server_default=text("3"))
    # коэффициенты объектов рейтинга (FR-M-12): юрлицо -> коэффициент строкой Decimal
    object_coefficients: Mapped[dict[str, str]] = mapped_column(
        JSONB, server_default=text("'{}'::jsonb")
    )
    based_on_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.methodology_versions.id",
            ondelete="SET NULL",
            name="fk_methodology_versions_based_on_id_methodology_versions",
        )
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ConsequenceType(Base):
    __tablename__ = "consequence_types"
    __table_args__ = (
        UniqueConstraint("version_id", "code", name="uq_consequence_types_version_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    code: Mapped[str] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(String(200))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))


class ConsequenceLevel(Base):
    __tablename__ = "consequence_levels"
    __table_args__ = (
        UniqueConstraint("version_id", "level", name="uq_consequence_levels_version_id"),
        CheckConstraint("level BETWEEN 1 AND 5", name="level"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    level: Mapped[int] = mapped_column(SmallInteger)
    name: Mapped[str] = mapped_column(Text)


class ConsequenceCriterion(Base):
    """Критерий «уровень × тип последствий» (FR-M-02)."""

    __tablename__ = "consequence_criteria"
    __table_args__ = (
        UniqueConstraint(
            "version_id", "level", "type_code", name="uq_consequence_criteria_version_id"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    level: Mapped[int] = mapped_column(SmallInteger)
    type_code: Mapped[str] = mapped_column(String(20))
    text: Mapped[str] = mapped_column(Text)


class FinThreshold(Base):
    __tablename__ = "fin_thresholds"
    __table_args__ = (
        UniqueConstraint("version_id", "level", name="uq_fin_thresholds_version_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    level: Mapped[int] = mapped_column(SmallInteger)
    min_rub: Mapped[Decimal | None] = mapped_column(RUB)
    max_rub: Mapped[Decimal | None] = mapped_column(RUB)
    text: Mapped[str | None] = mapped_column(Text)


class ProbabilityScale(Base):
    __tablename__ = "probability_scale"
    __table_args__ = (
        UniqueConstraint("version_id", "code", name="uq_probability_scale_version_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    code: Mapped[str] = mapped_column(String(5))
    rank: Mapped[int] = mapped_column(SmallInteger)
    definition: Mapped[str | None] = mapped_column(Text)
    application_rule: Mapped[str | None] = mapped_column(Text)


class Zone(Base):
    """Зона: code — green/yellow/orange/red (по названию из книги), name — как в книге."""

    __tablename__ = "zones"
    __table_args__ = (
        UniqueConstraint("version_id", "code", name="uq_zones_version_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    code: Mapped[str] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(Text)
    strategy: Mapped[str | None] = mapped_column(Text)
    owner_actions: Mapped[str | None] = mapped_column(Text)
    report_period: Mapped[str | None] = mapped_column(Text)
    color: Mapped[str | None] = mapped_column(String(20))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    escalation_to: Mapped[str | None] = mapped_column(Text)
    escalation_term: Mapped[str | None] = mapped_column(Text)
    requires_plan: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    requires_deadline: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    requires_control_confirmation: Mapped[bool] = mapped_column(
        Boolean, server_default=text("false")
    )


class ZoneMapCell(Base):
    """Ячейка карты 5×5: код «B4» -> зона."""

    __tablename__ = "zone_map"
    __table_args__ = (
        UniqueConstraint("version_id", "code", name="uq_zone_map_version_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    code: Mapped[str] = mapped_column(String(5))
    probability_code: Mapped[str] = mapped_column(String(5))
    level: Mapped[int] = mapped_column(SmallInteger)
    zone_id: Mapped[int] = mapped_column(ForeignKey(f"{SCHEMA}.zones.id"))


class Grade(Base):
    __tablename__ = "grades"
    __table_args__ = (
        UniqueConstraint("version_id", "code", name="uq_grades_version_id"),
        _in("norm_unit", NORM_UNITS, "norm_unit"),
        CheckConstraint("norm_value > 0", name="norm_value"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    code: Mapped[str] = mapped_column(String(5))
    norm_term: Mapped[str | None] = mapped_column(Text)
    # нормо-срок числом и единицей (FR-M-07); текст norm_term — как в книге
    norm_value: Mapped[int | None] = mapped_column(Integer)
    norm_unit: Mapped[str | None] = mapped_column(String(20))
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))


class GradeRule(Base):
    """Правило реагирования листа 5; ключ — порядковый номер строки в листе."""

    __tablename__ = "grade_rules"
    __table_args__ = (
        UniqueConstraint("version_id", "sort", name="uq_grade_rules_version_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version_id: Mapped[int] = _version_fk()
    sort: Mapped[int] = mapped_column(Integer)
    source: Mapped[str | None] = mapped_column(Text)
    trigger: Mapped[str | None] = mapped_column(Text)
    grade_code: Mapped[str | None] = mapped_column(String(5))
    norm_term: Mapped[str | None] = mapped_column(Text)
    responders_text: Mapped[str | None] = mapped_column(Text)
    action: Mapped[str | None] = mapped_column(Text)
    recorded_in: Mapped[str | None] = mapped_column(Text)


# ---------- справочники контура (FR-M-08) ----------


class _Dictionary(Base):
    __abstract__ = True

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(String(300))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))


def _dict_args(table: str) -> tuple[Any, ...]:
    return (
        UniqueConstraint("contour", "name", name=f"uq_{table}_contour_name"),
        {"schema": SCHEMA},
    )


class Source(_Dictionary):
    __tablename__ = "sources"
    __table_args__ = _dict_args("sources")


class Category(_Dictionary):
    __tablename__ = "categories"
    __table_args__ = _dict_args("categories")


class RiskStatus(_Dictionary):
    __tablename__ = "risk_statuses"
    __table_args__ = _dict_args("risk_statuses")


class ActionType(_Dictionary):
    __tablename__ = "action_types"
    __table_args__ = _dict_args("action_types")


class Origin(_Dictionary):
    __tablename__ = "origins"
    __table_args__ = _dict_args("origins")


class ChecklistArea(_Dictionary):
    __tablename__ = "checklist_areas"
    __table_args__ = _dict_args("checklist_areas")


class ChecklistCategory(_Dictionary):
    __tablename__ = "checklist_categories"
    __table_args__ = _dict_args("checklist_categories")


class ViolationGroup(_Dictionary):
    __tablename__ = "violation_groups"
    __table_args__ = _dict_args("violation_groups")


# ---------- увязка ----------


class LegalEntity(Base):
    __tablename__ = "legal_entities"
    __table_args__ = (
        UniqueConstraint("contour", "name", name="uq_legal_entities_contour_name"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(String(300))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    coefficient: Mapped[Decimal | None] = mapped_column(NUM)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))


class Vnd(Base):
    """Внутренний нормативный документ. source_key — код («Р-2.3-01») или «plan:N»
    для пункта плана разработки без кода."""

    __tablename__ = "vnd"
    __table_args__ = (
        UniqueConstraint("contour", "source_key", name="uq_vnd_contour_source_key"),
        _in("status", VND_STATUSES, "status"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    source_key: Mapped[str] = mapped_column(String(100))
    code: Mapped[str | None] = mapped_column(String(50))
    name: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20))
    process_number: Mapped[str | None] = mapped_column(String(50))
    plan_no: Mapped[int | None] = mapped_column(Integer)
    purpose: Mapped[str | None] = mapped_column(Text)
    responsible_text: Mapped[str | None] = mapped_column(Text)
    priority: Mapped[str | None] = mapped_column(String(50))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class PositionAssignment(Base):
    """Назначение сотрудника на управленческую должность (S19). ФИО не хранится: сотрудник —
    ссылка на строку загруженной оргструктуры (org_row_id), учётная запись или табельный
    код. source: org — из загрузки оргструктуры (org_import_id), manual — вручную.
    Действующее — начато не позже сегодняшнего дня и не окончено."""

    __tablename__ = "position_assignments"
    __table_args__ = (
        Index("ix_position_assignments_contour_key", "contour", "position_key"),
        _in("source", ASSIGNMENT_SOURCES, "source"),
        CheckConstraint(
            "ended_on IS NULL OR started_on IS NULL OR ended_on >= started_on", name="dates"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    position_key: Mapped[str] = mapped_column(String(500))
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    started_on: Mapped[date | None] = mapped_column(Date)
    ended_on: Mapped[date | None] = mapped_column(Date)
    source: Mapped[str] = mapped_column(String(50), server_default=text("'manual'"))
    org_import_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "org_imports.id",
            ondelete="SET NULL",
            name="fk_position_assignments_org_import_id_org_imports",
        )
    )
    org_row_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "org_rows.id", ondelete="SET NULL", name="fk_position_assignments_org_row_id_org_rows"
        )
    )
    employee_code: Mapped[str | None] = mapped_column(String(50))
    comment: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class MatchAlias(Base):
    """Журнал досопоставления (S19): нормализованный текст из книги (владелец, контроль,
    «кто реагирует», юрлицо записи комитета) -> должность контура, «внешняя роль»
    (external) или юрлицо. Применяется ко всем записям с этим текстом и при повторных
    загрузках."""

    __tablename__ = "match_aliases"
    __table_args__ = (
        UniqueConstraint("contour", "kind", "text_norm", name="uq_match_aliases_contour_kind"),
        _in("kind", ALIAS_KINDS, "kind"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    kind: Mapped[str] = mapped_column(String(20))
    text_norm: Mapped[str] = mapped_column(String(500))
    label: Mapped[str] = mapped_column(String(500))
    position_key: Mapped[str | None] = mapped_column(String(500))
    external: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    legal_entity_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.legal_entities.id",
            ondelete="CASCADE",
            name="fk_match_aliases_legal_entity_id_legal_entities",
        )
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", name="fk_match_aliases_created_by_users")
    )
    created_at: Mapped[datetime] = _ts()


class RiskObject(Base):
    """Объект юрлица (S19, решение 10): адрес, тип фонда, площадь МОП."""

    __tablename__ = "objects"
    __table_args__ = (
        UniqueConstraint("contour", "name", name="uq_objects_contour_name"),
        _in("fund_type", FUND_TYPES, "fund_type"),
        CheckConstraint("mop_area IS NULL OR mop_area >= 0", name="mop_area"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    legal_entity_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.legal_entities.id",
            ondelete="SET NULL",
            name="fk_objects_legal_entity_id_legal_entities",
        )
    )
    name: Mapped[str] = mapped_column(String(300))
    address: Mapped[str | None] = mapped_column(Text)
    fund_type: Mapped[str | None] = mapped_column(String(20))
    mop_area: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


# ---------- реестр ----------


class Risk(Base):
    """Риск R-NN. owner/control_position_keys — ключи positions контура (без FK: перечень
    должностей живёт своей жизнью), тексты колонок R–T — как в книге."""

    __tablename__ = "risks"
    __table_args__ = (
        UniqueConstraint("contour", "code", name="uq_risks_contour_code"),
        CheckConstraint("target_level BETWEEN 1 AND 5", name="target_level"),
        _in("owner_position_origin", POSITION_ORIGINS, "owner_position_origin"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    code: Mapped[str] = mapped_column(String(10))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    source_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.sources.id"))
    category_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.categories.id"))
    name: Mapped[str] = mapped_column(Text)
    scenario: Mapped[str | None] = mapped_column(Text)
    legal_basis: Mapped[str | None] = mapped_column(Text)
    measures_text: Mapped[str | None] = mapped_column(Text)
    owner_text: Mapped[str | None] = mapped_column(Text)
    control_text: Mapped[str | None] = mapped_column(Text)
    oversight_text: Mapped[str | None] = mapped_column(Text)
    kri_text: Mapped[str | None] = mapped_column(Text)
    links_text: Mapped[str | None] = mapped_column(Text)
    links_comment: Mapped[str | None] = mapped_column(Text)
    origin_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.origins.id"))
    status_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.risk_statuses.id"))
    owner_position_key: Mapped[str | None] = mapped_column(String(500))
    control_position_keys: Mapped[list[str]] = mapped_column(
        JSONB, server_default=text("'[]'::jsonb")
    )
    # происхождение выбора (S19): auto — по тексту, manual — в карточке (не перезаписывается
    # досопоставлением и загрузками); контроль — выбранные и снятые вручную ключи
    owner_position_origin: Mapped[str | None] = mapped_column(String(10))
    control_positions_manual: Mapped[list[str]] = mapped_column(
        JSONB, server_default=text("'[]'::jsonb")
    )
    control_positions_excluded: Mapped[list[str]] = mapped_column(
        JSONB, server_default=text("'[]'::jsonb")
    )
    # мягкое удаление (FR-R-13): удалённый риск скрыт из реестра, виден по фильтру
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", name="fk_risks_deleted_by_users")
    )
    deleted_reason: Mapped[str | None] = mapped_column(Text)
    # целевая оценка (FR-R-05)
    target_level: Mapped[int | None] = mapped_column(SmallInteger)
    target_probability_code: Mapped[str | None] = mapped_column(String(5))
    target_due: Mapped[date | None] = mapped_column(Date)
    # статус (FR-R-06): причина закрытия; «Принят» вне зелёной зоны — решение комитета
    status_reason: Mapped[str | None] = mapped_column(Text)
    accepted_record_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.committee_records.id",
            ondelete="SET NULL",
            name="fk_risks_accepted_record_id_committee_records",
            use_alter=True,
        )
    )
    accepted_meeting_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.committee_meetings.id",
            ondelete="SET NULL",
            name="fk_risks_accepted_meeting_id_committee_meetings",
            use_alter=True,
        )
    )
    # нарушения правил зоны к плану мероприятий (FR-A-04): непусто — флаг «Нет плана»
    plan_gaps: Mapped[list[str]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class RiskAssessment(Base):
    """Оценка: текущая — последняя по assessed_at; история не правится. zone_code — код зоны
    на момент оценки (по карте версии)."""

    __tablename__ = "risk_assessments"
    __table_args__ = (
        _in("channel", ASSESSMENT_CHANNELS, "channel"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    risk_id: Mapped[int] = _risk_fk()
    version_id: Mapped[int] = mapped_column(ForeignKey(f"{SCHEMA}.methodology_versions.id"))
    assessed_at: Mapped[datetime] = _ts()
    assessed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    level: Mapped[int] = mapped_column(SmallInteger)
    probability_code: Mapped[str] = mapped_column(String(5))
    priority_code: Mapped[str] = mapped_column(String(5))
    score: Mapped[int] = mapped_column(Integer)
    zone_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.zones.id"))
    zone_code: Mapped[str | None] = mapped_column(String(20))
    justification: Mapped[str | None] = mapped_column(Text)
    channel: Mapped[str] = mapped_column(String(10))
    # типы последствий на момент оценки (коды версии)
    consequence_codes: Mapped[list[str]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))


Index(
    "ix_risk_assessments_risk_at",
    RiskAssessment.risk_id,
    RiskAssessment.assessed_at.desc(),
    RiskAssessment.id.desc(),
)


class RiskConsequenceType(Base):
    __tablename__ = "risk_consequence_types"
    __table_args__ = ({"schema": SCHEMA},)

    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    consequence_type_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.consequence_types.id", ondelete="CASCADE"), primary_key=True
    )
    contour: Mapped[str] = _contour()


class CommitteeMeeting(Base):
    """Заседание комитета — контейнер записей; origin 'import' — заседание из книги v3."""

    __tablename__ = "committee_meetings"
    __table_args__ = ({"schema": SCHEMA},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    meeting_date: Mapped[date | None] = mapped_column(Date)
    protocol_ref: Mapped[str | None] = mapped_column(Text)
    participants: Mapped[str | None] = mapped_column(Text)
    origin: Mapped[str] = mapped_column(String(20), server_default=text("'manual'"))
    snapshot_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.snapshots.id",
            ondelete="SET NULL",
            name="fk_committee_meetings_snapshot_id_snapshots",
        )
    )
    created_at: Mapped[datetime] = _ts()


class CommitteeRecord(Base):
    __tablename__ = "committee_records"
    __table_args__ = (
        UniqueConstraint("contour", "code", name="uq_committee_records_contour_code"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    meeting_id: Mapped[int] = mapped_column(ForeignKey(f"{SCHEMA}.committee_meetings.id"))
    code: Mapped[str] = mapped_column(String(10))
    risk_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.risks.id"))
    registered_on: Mapped[date | None] = mapped_column(Date)
    registered_text: Mapped[str | None] = mapped_column(Text)
    event: Mapped[str | None] = mapped_column(Text)
    legal_entity_text: Mapped[str | None] = mapped_column(Text)
    legal_entity_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.legal_entities.id"))
    owner_text: Mapped[str | None] = mapped_column(Text)
    priority_code: Mapped[str | None] = mapped_column(String(5))
    zone_code: Mapped[str | None] = mapped_column(String(20))
    status: Mapped[str | None] = mapped_column(Text)
    plan_text: Mapped[str | None] = mapped_column(Text)
    due_text: Mapped[str | None] = mapped_column(Text)
    monthly_result: Mapped[str | None] = mapped_column(Text)
    escalation: Mapped[str | None] = mapped_column(Text)
    # мягкое удаление: код K-NNN не переиспользуется
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Action(Base):
    """Мероприятие M-NNNN. Ключ идемпотентности импорта — (origin, origin_ref, norm_hash):
    для мер колонки Q — риск и хеш нормализованного текста, для комитета и плана — ID записи."""

    __tablename__ = "actions"
    __table_args__ = (
        UniqueConstraint("contour", "code", name="uq_actions_contour_code"),
        UniqueConstraint(
            "contour", "origin", "origin_ref", "norm_hash", name="uq_actions_contour_origin"
        ),
        _in("origin", ACTION_ORIGINS, "origin"),
        _in("status", ACTION_STATUSES, "status"),
        # спринт 20 (миграция 0018)
        _in("effect", ACTION_EFFECTS, "effect"),
        CheckConstraint("budget >= 0", name="budget"),
        CheckConstraint("merged_into_id <> id", name="not_self_merged"),
        Index("ix_risk_actions_contour_status", "contour", "status"),
        Index("ix_risk_actions_contour_responsible", "contour", "responsible_position_key"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    code: Mapped[str] = mapped_column(String(10))
    action_type_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.action_types.id"))
    name: Mapped[str] = mapped_column(Text)
    purpose: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), server_default=text("'unassigned'"))
    origin: Mapped[str] = mapped_column(String(20))
    origin_ref: Mapped[str] = mapped_column(String(50), server_default=text("''"))
    norm_hash: Mapped[str] = mapped_column(String(64), server_default=text("''"))
    committee_record_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.committee_records.id")
    )
    vnd_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.vnd.id"))
    responsible_text: Mapped[str | None] = mapped_column(Text)
    priority: Mapped[str | None] = mapped_column(String(50))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    # спринт 20 (FR-A-01): эффект, ответственный и соисполнители — ключи должностей контура
    effect: Mapped[str | None] = mapped_column(String(20))
    responsible_position_key: Mapped[str | None] = mapped_column(String(500))
    co_executor_keys: Mapped[list[str]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    due_plan: Mapped[date | None] = mapped_column(Date)
    due_fact: Mapped[date | None] = mapped_column(Date)
    budget: Mapped[Decimal | None] = mapped_column(RUB)
    escalation: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    result_comment: Mapped[str | None] = mapped_column(Text)
    cancel_reason: Mapped[str | None] = mapped_column(Text)
    # подтверждение контролем (FR-A-06): должность контроля риска, когда, кто
    confirmed_position_key: Mapped[str | None] = mapped_column(String(500))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", name="fk_actions_confirmed_by_users")
    )
    confirm_comment: Mapped[str | None] = mapped_column(Text)
    # слияние дублей (FR-A-03): слитая мера не удаляется, связи — у меры-приёмника
    merged_into_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.actions.id", ondelete="SET NULL", name="fk_actions_merged_into_id_actions"
        )
    )
    merged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", name="fk_actions_created_by_users")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ActionRisk(Base):
    """Связь мероприятия с риском. origin: file — из книги (повторная загрузка сверяет
    только их), manual — добавлена в сервисе."""

    __tablename__ = "action_risks"
    __table_args__ = (
        _in("origin", LINK_ORIGINS[:2], "origin"),
        Index("ix_risk_action_risks_risk_id", "risk_id"),
        {"schema": SCHEMA},
    )

    action_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.actions.id", ondelete="CASCADE"), primary_key=True
    )
    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    contour: Mapped[str] = _contour()
    origin: Mapped[str] = mapped_column(String(10), server_default=text("'file'"))


class ActionLegalEntity(Base):
    __tablename__ = "action_legal_entities"
    __table_args__ = ({"schema": SCHEMA},)

    action_id: Mapped[int] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.actions.id",
            ondelete="CASCADE",
            name="fk_action_legal_entities_action_id_actions",
        ),
        primary_key=True,
    )
    legal_entity_id: Mapped[int] = mapped_column(
        ForeignKey(
            f"{SCHEMA}.legal_entities.id",
            ondelete="CASCADE",
            name="fk_action_legal_entities_legal_entity_id_legal_entities",
        ),
        primary_key=True,
    )
    contour: Mapped[str] = _contour()


class ActionDueChange(Base):
    """Перенос срока мероприятия с причиной (FR-A-05)."""

    __tablename__ = "action_due_changes"
    __table_args__ = ({"schema": SCHEMA},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    action_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.actions.id", ondelete="CASCADE"), index=True
    )
    old_due: Mapped[date | None] = mapped_column(Date)
    new_due: Mapped[date] = mapped_column(Date)
    reason: Mapped[str] = mapped_column(Text)
    changed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    changed_at: Mapped[datetime] = _ts()


class ActionEvidence(Base):
    """Доказательство исполнения: файл (на диске — RISK_EVIDENCE_DIR/<контур>/<storage_key>,
    имя файла — только здесь) или ссылка."""

    __tablename__ = "action_evidence"
    __table_args__ = (
        UniqueConstraint("storage_key", name="uq_action_evidence_storage_key"),
        _in("kind", EVIDENCE_KINDS, "kind"),
        CheckConstraint(
            "(kind = 'file' AND storage_key IS NOT NULL AND file_name IS NOT NULL) "
            "OR (kind = 'link' AND url IS NOT NULL)",
            name="payload",
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    action_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.actions.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(10))
    file_name: Mapped[str | None] = mapped_column(String(255))
    content_type: Mapped[str | None] = mapped_column(String(100))
    size_bytes: Mapped[int | None] = mapped_column(Integer)
    storage_key: Mapped[str | None] = mapped_column(String(64))
    sha256: Mapped[str | None] = mapped_column(String(64))
    url: Mapped[str | None] = mapped_column(Text)
    title: Mapped[str | None] = mapped_column(String(300))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    uploaded_at: Mapped[datetime] = _ts()


class RiskTask(Base):
    """Задача владельцу риска (FR-A-07): «Переоценить риск» после подтверждения всех мер.
    Открытая задача одного вида на риск — одна."""

    __tablename__ = "risk_tasks"
    __table_args__ = (
        _in("kind", TASK_KINDS, "kind"),
        _in("status", TASK_STATUSES, "status"),
        Index("ix_risk_risk_tasks_contour_status", "contour", "status"),
        Index(
            "uq_risk_tasks_open",
            "risk_id",
            "kind",
            unique=True,
            postgresql_where=text("status = 'open'"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    kind: Mapped[str] = mapped_column(String(20))
    risk_id: Mapped[int] = _risk_fk()
    position_key: Mapped[str | None] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(20), server_default=text("'open'"))
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _ts()
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class Notification(Base):
    """Уведомление ленты (FR-A-09): дайджест или напоминание. dedup_key — идемпотентность
    формирования (неделя дайджеста; мероприятие и срок напоминания); position_key —
    адресат-должность (пусто — весь контур); deliveries — отметки каналов доставки."""

    __tablename__ = "notifications"
    __table_args__ = (
        UniqueConstraint("contour", "dedup_key", name="uq_notifications_contour_dedup_key"),
        _in("kind", NOTIFICATION_KINDS, "kind"),
        Index("ix_risk_notifications_contour_created", "contour", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    kind: Mapped[str] = mapped_column(String(20))
    dedup_key: Mapped[str] = mapped_column(String(200))
    position_key: Mapped[str | None] = mapped_column(String(500))
    title: Mapped[str] = mapped_column(String(300))
    body: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    deliveries: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    read_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class NotificationSettings(Base):
    """Настройки уведомлений контура: напоминание за N дней, день недели дайджеста
    (1 — понедельник … 7 — воскресенье)."""

    __tablename__ = "notification_settings"
    __table_args__ = (
        CheckConstraint("reminder_days BETWEEN 1 AND 60", name="reminder_days"),
        CheckConstraint("digest_weekday BETWEEN 1 AND 7", name="digest_weekday"),
        {"schema": SCHEMA},
    )

    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"), primary_key=True)
    reminder_days: Mapped[int] = mapped_column(SmallInteger, server_default=text("7"))
    digest_weekday: Mapped[int] = mapped_column(SmallInteger, server_default=text("1"))
    updated_at: Mapped[datetime] = _ts_upd()
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class Kri(Base):
    __tablename__ = "kri"
    __table_args__ = (
        UniqueConstraint("risk_id", "norm_hash", name="uq_kri_risk_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    risk_id: Mapped[int] = _risk_fk()
    name: Mapped[str] = mapped_column(Text)
    formula: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str | None] = mapped_column(Text)
    period: Mapped[str | None] = mapped_column(Text)
    thresholds: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    norm_hash: Mapped[str] = mapped_column(String(64))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))


class ChecklistItem(Base):
    __tablename__ = "checklist_items"
    __table_args__ = (
        UniqueConstraint("contour", "number", name="uq_checklist_items_contour_number"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    number: Mapped[int] = mapped_column(Integer)
    grade_code: Mapped[str | None] = mapped_column(String(5))
    norm_term: Mapped[str | None] = mapped_column(Text)
    area_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.checklist_areas.id"))
    violation_group: Mapped[str | None] = mapped_column(Text)
    violation: Mapped[str] = mapped_column(Text)
    category_id: Mapped[int | None] = mapped_column(ForeignKey(f"{SCHEMA}.checklist_categories.id"))
    legal_basis: Mapped[str | None] = mapped_column(Text)
    update_note: Mapped[str | None] = mapped_column(Text)


class ChecklistItemRisk(Base):
    __tablename__ = "checklist_item_risks"
    __table_args__ = ({"schema": SCHEMA},)

    item_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.checklist_items.id", ondelete="CASCADE"), primary_key=True
    )
    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    contour: Mapped[str] = _contour()


class GradeRuleRisk(Base):
    """Связь правила реагирования с риском (FR-R-11) по номеру правила (sort): правила
    версионируются с методологией, номер сохраняется между версиями."""

    __tablename__ = "grade_rule_risks"
    __table_args__ = (
        Index("ix_grade_rule_risks_contour_rule", "contour", "rule_no"),
        {"schema": SCHEMA},
    )

    rule_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))


class GradeRulePosition(Base):
    """«Кто реагирует» правила реагирования (FR-M-07) -> должности контура, по номеру
    правила (как GradeRuleRisk). origin: auto — сопоставлено по тексту responders_text,
    manual — выбрано вручную; excluded — снято вручную (не связь, а исключение для
    автосопоставления); автосопоставление ручные связи и исключения не трогает."""

    __tablename__ = "grade_rule_positions"
    __table_args__ = (
        _in("origin", RULE_LINK_ORIGINS, "origin"),
        {"schema": SCHEMA},
    )

    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"), primary_key=True)
    rule_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    position_key: Mapped[str] = mapped_column(String(500), primary_key=True)
    origin: Mapped[str] = mapped_column(String(10), server_default=text("'auto'"))


class CalibrationQuestion(Base):
    __tablename__ = "calibration_questions"
    __table_args__ = (
        UniqueConstraint("contour", "number", name="uq_calibration_questions_contour_number"),
        _in("status", QUESTION_STATUSES, "status"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    number: Mapped[int] = mapped_column(Integer)
    question: Mapped[str] = mapped_column(Text)
    purpose: Mapped[str | None] = mapped_column(Text)
    addressee: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), server_default=text("'open'"))
    answer: Mapped[str | None] = mapped_column(Text)
    answered_on: Mapped[date | None] = mapped_column(Date)


class QuestionRisk(Base):
    __tablename__ = "question_risks"
    __table_args__ = ({"schema": SCHEMA},)

    question_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.calibration_questions.id", ondelete="CASCADE"), primary_key=True
    )
    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    contour: Mapped[str] = _contour()


class DataQualityFlag(Base):
    """Пометка качества: объект (entity, entity_key), поле, тип и фрагмент текста с пометкой.
    Флаги импорта (import_id задан) пересоздаются при каждой загрузке."""

    __tablename__ = "data_quality_flags"
    __table_args__ = (
        Index("ix_data_quality_flags_entity", "contour", "entity", "entity_key"),
        _in("kind", FLAG_KINDS, "kind"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    entity: Mapped[str] = mapped_column(String(30))
    entity_key: Mapped[str] = mapped_column(String(100))
    field: Mapped[str] = mapped_column(String(50))
    kind: Mapped[str] = mapped_column(String(20))
    text: Mapped[str | None] = mapped_column(Text)
    import_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.risk_imports.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()


class Snapshot(Base):
    """Снимок на дату комитета: замороженные риски, оценки, назначения. Неизменяем (триггер)."""

    __tablename__ = "snapshots"
    __table_args__ = (_in("kind", SNAPSHOT_KINDS, "kind"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    snapshot_date: Mapped[date] = mapped_column(Date)
    kind: Mapped[str] = mapped_column(String(20))
    version_id: Mapped[int] = mapped_column(ForeignKey(f"{SCHEMA}.methodology_versions.id"))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()


class RiskLegalEntity(Base):
    __tablename__ = "risk_legal_entities"
    __table_args__ = ({"schema": SCHEMA},)

    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    legal_entity_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.legal_entities.id", ondelete="CASCADE"), primary_key=True
    )
    contour: Mapped[str] = _contour()


class RiskProcess(Base):
    """Связь риска с процессом по номеру «№ БП» (без FK на processes, как у ФМ): номера
    нет в перечне контура — связь в статусе «разрыв» до загрузки перечня с ним."""

    __tablename__ = "risk_processes"
    __table_args__ = (
        Index("ix_risk_processes_contour_number", "contour", "process_number"),
        _in("origin", LINK_ORIGINS[:2], "origin"),
        {"schema": SCHEMA},
    )

    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    process_number: Mapped[str] = mapped_column(String(50), primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    # file — из колонки V книги (повторная загрузка сверяет только их), manual — вручную
    origin: Mapped[str] = mapped_column(String(10), server_default=text("'file'"))


class RiskVnd(Base):
    __tablename__ = "risk_vnd"
    __table_args__ = (_in("origin", LINK_ORIGINS[:2], "origin"), {"schema": SCHEMA})

    risk_id: Mapped[int] = _risk_fk(primary_key=True)
    vnd_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.vnd.id", ondelete="CASCADE"), primary_key=True
    )
    contour: Mapped[str] = _contour()
    origin: Mapped[str] = mapped_column(String(10), server_default=text("'file'"))


# ---------- выгрузка «v3+» и обратная загрузка (спринт 18) ----------


class RiskExport(Base):
    """Выгрузка книги «v3+»: id пишется в книгу маркером (свойства документа). baseline —
    значения листов 3 и 11 на момент выгрузки: по ним обратная загрузка отличает правку
    в файле от правки в сервисе после выгрузки."""

    __tablename__ = "exports"
    __table_args__ = (Index("ix_exports_contour_id", "contour", "id"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    file_name: Mapped[str] = mapped_column(String(300))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()
    version_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.methodology_versions.id", ondelete="SET NULL")
    )
    snapshot_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.snapshots.id", ondelete="SET NULL")
    )
    filters: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    risks: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    baseline: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))


class RiskReimport(Base):
    """Обратная загрузка выгрузки: дифф (элементы с id) и применённые элементы."""

    __tablename__ = "export_reimports"
    __table_args__ = (
        Index("ix_export_reimports_contour_id", "contour", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = mapped_column(String(20), ForeignKey("contours.code"))
    export_id: Mapped[int] = mapped_column(ForeignKey(f"{SCHEMA}.exports.id", ondelete="CASCADE"))
    file_name: Mapped[str] = mapped_column(String(300))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()
    diff: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    applied_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    applied: Mapped[list[int]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
