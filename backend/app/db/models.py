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
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

NUM = Numeric(18, 6)


def _ts() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now())


def _ts_upd() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


def _contour(*, primary_key: bool = False) -> Mapped[str]:
    """Контур данных (ADR-08). Без default: каждая запись явно принадлежит контуру."""
    return mapped_column(String(20), ForeignKey("contours.code"), primary_key=primary_key)


class Contour(Base):
    """Справочник контуров: developer — «Застройщик», mc — «Управляющая компания»."""

    __tablename__ = "contours"

    code: Mapped[str] = mapped_column(String(20), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    sort: Mapped[int] = mapped_column(Integer)
    # короткое название для переключателя контура и название организации для шапки (S47)
    short_name: Mapped[str] = mapped_column(String(20))
    org_name: Mapped[str | None] = mapped_column(String(120))


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid, primary_key=True, default=uuid.uuid4, server_default=text("gen_random_uuid()")
    )
    login: Mapped[str] = mapped_column(String(100), unique=True)
    full_name: Mapped[str | None] = mapped_column(String(200))
    password_hash: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    # администратор сервиса (ADR-22): все контуры, полные права, управление пользователями
    is_admin: Mapped[bool] = mapped_column(Boolean, server_default=text("false"), default=False)
    # счётчик сессий (claim sv в JWT): растёт при сбросе и смене пароля и при отключении —
    # токены с прежним значением недействительны
    session_version: Mapped[int] = mapped_column(Integer, server_default=text("0"), default=0)
    failed_attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


# логин уникален без учёта регистра (ADR-22); вход и CLI ищут по lower(login)
Index("uq_users_login_lower", func.lower(User.login), unique=True)


class UserContourRole(Base):
    """Роль пользователя в контуре; нет строки — нет доступа к контуру. Администратор
    сервиса (users.is_admin) строк не имеет: ему доступны все контуры (ADR-22)."""

    __tablename__ = "user_contour_roles"
    __table_args__ = (CheckConstraint("role IN ('calc_user','viewer')", name="role"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    contour: Mapped[str] = _contour(primary_key=True)
    role: Mapped[str] = mapped_column(String(20))


class Setting(Base):
    __tablename__ = "settings"

    contour: Mapped[str] = _contour(primary_key=True)
    code: Mapped[str] = mapped_column(String(10), primary_key=True)
    name: Mapped[str | None] = mapped_column(Text)
    value: Mapped[Decimal | None] = mapped_column(NUM)
    unit: Mapped[str | None] = mapped_column(String(50))
    comment: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class Branding(Base):
    """Логотип контура (спринт 31, ADR-21): default — стандартный, hidden — скрыт, custom —
    своё изображение (PNG, перекодировано сервером). Нет строки — default."""

    __tablename__ = "branding"
    __table_args__ = (
        CheckConstraint("mode IN ('default','hidden','custom')", name="mode"),
        CheckConstraint("mode <> 'custom' OR image IS NOT NULL", name="custom_image"),
    )

    contour: Mapped[str] = _contour(primary_key=True)
    mode: Mapped[str] = mapped_column(String(10))
    image: Mapped[bytes | None] = mapped_column(LargeBinary)
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    updated_at: Mapped[datetime] = _ts_upd()
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )


class ServiceSettings(Base):
    """Настройки сервиса (S47): не больше одной строки (id = 1). Нет строки — значения по
    умолчанию (services/service_settings.py)."""

    __tablename__ = "service_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="single_row"),
        CheckConstraint("char_length(btrim(service_name)) BETWEEN 1 AND 80", name="service_name"),
    )

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    service_name: Mapped[str] = mapped_column(String(80))
    tagline: Mapped[str] = mapped_column(String(120), server_default="")
    updated_at: Mapped[datetime] = _ts_upd()
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )


class ServiceImage(Base):
    """Изображение страницы входа (S47): слот — логотип или одно из трёх фото. Нет строки —
    слот пуст."""

    __tablename__ = "service_images"
    __table_args__ = (
        CheckConstraint(
            "slot IN ('login_logo','login_photo_1','login_photo_2','login_photo_3')", name="slot"
        ),
        CheckConstraint("media_type IN ('image/png','image/jpeg')", name="media_type"),
    )

    slot: Mapped[str] = mapped_column(String(20), primary_key=True)
    image: Mapped[bytes] = mapped_column(LargeBinary)
    media_type: Mapped[str] = mapped_column(String(20))
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = _ts_upd()
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )


class BusinessUnit(Base):
    __tablename__ = "business_units"
    __table_args__ = (UniqueConstraint("contour", "name", name="uq_business_units_contour_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(String(200))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class Subdivision(Base):
    __tablename__ = "subdivisions"
    __table_args__ = (
        UniqueConstraint("business_unit_id", "name"),
        Index("ix_subdivisions_contour", "contour"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    business_unit_id: Mapped[int] = mapped_column(ForeignKey("business_units.id"))
    name: Mapped[str] = mapped_column(String(200))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class Driver(Base):
    __tablename__ = "drivers"

    contour: Mapped[str] = _contour(primary_key=True)
    code: Mapped[str] = mapped_column(String(10), primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    unit: Mapped[str | None] = mapped_column(String(50))
    logic: Mapped[str | None] = mapped_column(Text)
    base_value: Mapped[Decimal | None] = mapped_column(NUM)
    base_value_source: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class Position(Base):
    __tablename__ = "positions"
    __table_args__ = (
        CheckConstraint("calc_type IN ('fixed','driver')", name="calc_type"),
        UniqueConstraint("contour", "key", name="uq_positions_contour_key"),
        # драйвер должности — только из своего контура
        ForeignKeyConstraint(
            ["contour", "driver_code"],
            ["drivers.contour", "drivers.code"],
            name="fk_positions_contour_driver_code_drivers",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    key: Mapped[str] = mapped_column(String(500))
    subdivision_id: Mapped[int] = mapped_column(ForeignKey("subdivisions.id"), index=True)
    department: Mapped[str] = mapped_column(String(200))
    block: Mapped[str | None] = mapped_column(String(300))
    name: Mapped[str] = mapped_column(String(300))
    calc_type: Mapped[str] = mapped_column(String(10))
    driver_code: Mapped[str | None] = mapped_column(String(10))
    norm_input: Mapped[Decimal | None] = mapped_column(NUM)
    norm_source: Mapped[str | None] = mapped_column(Text)
    base_min: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    load_phase: Mapped[str | None] = mapped_column(Text)
    rationale: Mapped[str | None] = mapped_column(Text)
    fm_row_n: Mapped[int | None] = mapped_column(Integer)
    requirements_note: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class LegalImport(Base):
    """Загрузка файла связки «юрлицо — подразделение — должность — ставка» (спринт 29)."""

    __tablename__ = "legal_imports"
    __table_args__ = (Index("ix_legal_imports_contour_id", "contour", "id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    file_name: Mapped[str] = mapped_column(String(300))
    rows_count: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()


class LegalPosition(Base):
    """Юридическая должность: юрлицо + подразделение + название; ставка из файла связки.
    management_key — ключ должности оргструктуры (OrgRow.key / Position.key) без FK (ADR-15);
    functions / requirements — текст для должностной инструкции. ФИО не хранится."""

    __tablename__ = "legal_positions"
    __table_args__ = (
        CheckConstraint("source IN ('file','manual')", name="source"),
        UniqueConstraint(
            "contour",
            "legal_entity",
            "subdivision",
            "name",
            name="uq_legal_positions_contour_entity_subdivision_name",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    legal_entity: Mapped[str] = mapped_column(String(300))
    subdivision: Mapped[str] = mapped_column(String(300), server_default=text("''"))
    name: Mapped[str] = mapped_column(String(300))
    rate: Mapped[Decimal | None] = mapped_column(Numeric(7, 2))
    source: Mapped[str] = mapped_column(String(10))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    management_key: Mapped[str | None] = mapped_column(String(500))
    functions: Mapped[str | None] = mapped_column(Text)
    requirements: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class JdTemplate(Base):
    """Версия формы должностной инструкции (.docx); текущая — с максимальной version.
    sections — тексты разделов «general», «rights», «responsibility»."""

    __tablename__ = "jd_templates"
    __table_args__ = (
        UniqueConstraint("contour", "version", name="uq_jd_templates_contour_version"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    version: Mapped[int] = mapped_column(Integer)
    file_name: Mapped[str] = mapped_column(String(300))
    docx: Mapped[bytes] = mapped_column(LargeBinary)
    sections: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()


class Job(Base):
    """Фоновое задание очереди (спринт 29). kind 'jd' — пакет должностных инструкций;
    result_name — имя файла результата, срок хранения — expires_at."""

    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint("kind IN ('jd')", name="kind"),
        CheckConstraint("status IN ('queued','running','done','failed','canceled')", name="status"),
        Index("ix_jobs_status_created_at", "status", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid, primary_key=True, default=uuid.uuid4, server_default=text("gen_random_uuid()")
    )
    contour: Mapped[str] = _contour()
    kind: Mapped[str] = mapped_column(String(20))
    params: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    status: Mapped[str] = mapped_column(String(20), server_default=text("'queued'"))
    total: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    done: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    summary: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    error: Mapped[str | None] = mapped_column(Text)
    result_name: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserNotification(Base):
    """Уведомление пользователя о завершении задания; задание удалено — job_id обнуляется."""

    __tablename__ = "user_notifications"
    __table_args__ = (
        CheckConstraint("kind IN ('job_done','job_failed')", name="kind"),
        Index(
            "ix_user_notifications_user_id_contour_created_at", "user_id", "contour", "created_at"
        ),
        Index("ix_user_notifications_job_id", "job_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(String(300))
    body: Mapped[str] = mapped_column(Text)
    job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _ts()
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ChangeLog(Base):
    __tablename__ = "change_log"
    __table_args__ = (
        CheckConstraint(
            "entity IN ('position','driver','setting','process_maturity','it_system','process_it',"
            "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
            "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
            "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
            "'risk_notification','process','legal_position','jd_template','branding','user',"
            "'control_point','condition','condition_value','scenario','process_artifact',"
            "'external_party','service','project_stage','project_gate')",
            name="entity",
        ),
        Index("ix_change_log_entity_key", "entity", "entity_key", "ts"),
        Index("ix_change_log_contour_ts", "contour", "ts"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    entity: Mapped[str] = mapped_column(String(20))
    entity_key: Mapped[str] = mapped_column(String(500))
    field: Mapped[str] = mapped_column(String(100))
    old_value: Mapped[str | None] = mapped_column(Text)
    new_value: Mapped[str | None] = mapped_column(Text)
    comment: Mapped[str | None] = mapped_column(Text)


class OrgImport(Base):
    __tablename__ = "org_imports"
    __table_args__ = (Index("ix_org_imports_contour_id", "contour", "id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    file_name: Mapped[str] = mapped_column(String(300))
    structure_date: Mapped[date | None] = mapped_column(Date)
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    rows_count: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    report: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class OrgRow(Base):
    """Строка оргструктуры. fio, manager_fio, email, phone — ПДн; fio отдаётся только
    в органиграмме по флагу with_names (ADR-07), email и phone — только вместе с ФИО по флагу
    with_contacts (ADR-16), manager_fio в ответах API не отдаётся. Шаблон оргструктуры
    (ADR-20) выгружает fio, manager_fio («Непосредственный руководитель»), email и phone —
    только admin, no-store. В логи, change_log и ошибки не пишутся. matrix_key — ключ должности
    матричного руководителя (связь должностей, не ПДн); текст ячейки «Матричное подчинение»
    не хранится. Контур — через загрузку."""

    __tablename__ = "org_rows"
    __table_args__ = (Index("ix_org_rows_import_key", "import_id", "key"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    import_id: Mapped[int] = mapped_column(ForeignKey("org_imports.id", ondelete="CASCADE"))
    row_no: Mapped[int] = mapped_column(Integer)
    department: Mapped[str] = mapped_column(String(200))
    level: Mapped[int | None] = mapped_column(Integer)
    fio: Mapped[str | None] = mapped_column(String(300))
    position_raw: Mapped[str] = mapped_column(String(500))
    position_norm: Mapped[str] = mapped_column(String(300))
    block: Mapped[str | None] = mapped_column(String(300))
    manager_fio: Mapped[str | None] = mapped_column(String(300))
    legal_entity: Mapped[str | None] = mapped_column(String(300))
    note: Mapped[str | None] = mapped_column(Text)
    key: Mapped[str] = mapped_column(String(500))
    email: Mapped[str | None] = mapped_column(String(320))
    phone: Mapped[str | None] = mapped_column(String(50))
    matrix_key: Mapped[str | None] = mapped_column(String(500))


class FmImport(Base):
    __tablename__ = "fm_imports"
    __table_args__ = (Index("ix_fm_imports_contour_id", "contour", "id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    file_name: Mapped[str] = mapped_column(String(300))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    rows_count: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    matched: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    unmatched: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class FmRow(Base):
    """Функциональная матрица (справочно). Колонка с именами сотрудников не читается.
    Контур — через загрузку."""

    __tablename__ = "fm_rows"
    __table_args__ = (Index("ix_fm_rows_import_n", "import_id", "n"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    import_id: Mapped[int] = mapped_column(ForeignKey("fm_imports.id", ondelete="CASCADE"))
    n: Mapped[int] = mapped_column(Integer)
    block_bu: Mapped[str | None] = mapped_column(Text)
    department: Mapped[str | None] = mapped_column(Text)
    level: Mapped[str | None] = mapped_column(Text)
    head_position: Mapped[str | None] = mapped_column(Text)
    positions: Mapped[str | None] = mapped_column(Text)
    functions: Mapped[str | None] = mapped_column(Text)
    processes: Mapped[str | None] = mapped_column(Text)
    driver_text: Mapped[str | None] = mapped_column(Text)
    requirements: Mapped[str | None] = mapped_column(Text)


class FmRowProcess(Base):
    """Связь строки ФМ с бизнес-процессом по номеру «№ БП» (без FK на processes:
    перечень заменяется целиком, связь по номеру переживает перезагрузку)."""

    __tablename__ = "fm_row_processes"
    __table_args__ = (
        UniqueConstraint("fm_row_id", "process_number"),
        CheckConstraint("role IN ('owner','participant')", name="role"),
        Index("ix_fm_row_processes_number", "process_number"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    fm_row_id: Mapped[int] = mapped_column(ForeignKey("fm_rows.id", ondelete="CASCADE"))
    process_number: Mapped[str] = mapped_column(String(50))
    role: Mapped[str] = mapped_column(String(20))
    raw: Mapped[str | None] = mapped_column(Text)


class ProcessImport(Base):
    __tablename__ = "process_imports"
    __table_args__ = (Index("ix_process_imports_contour_id", "contour", "id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    file_name: Mapped[str] = mapped_column(String(300))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    rows_count: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    report: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class Process(Base):
    """Перечень бизнес-процессов (лист «Бизнес-процессы»): загрузка файла применяет разницу,
    процессы создаются, правятся и удаляются в интерфейсе (ADR-23).
    owner/manager/methodologist и свободные тексты (trigger и др.) могут содержать ФИО: видны
    всем ролям (ADR-07, ADR-12), в логи не пишутся."""

    __tablename__ = "processes"
    __table_args__ = (
        Index("ix_processes_contour_sort", "contour", "sort"),
        CheckConstraint("duration_value >= 0", name="duration_value"),
        CheckConstraint("duration_unit IN ('days','workdays','hours')", name="duration_unit"),
    )

    contour: Mapped[str] = _contour(primary_key=True)
    number: Mapped[str] = mapped_column(String(50), primary_key=True)
    parent_number: Mapped[str | None] = mapped_column(String(50))
    depth: Mapped[int] = mapped_column(Integer)
    sort: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(Text)
    kind: Mapped[str | None] = mapped_column(String(200))
    business_unit: Mapped[str | None] = mapped_column(String(200))
    responsible_unit: Mapped[str | None] = mapped_column(Text)
    owner: Mapped[str | None] = mapped_column(Text)
    manager: Mapped[str | None] = mapped_column(Text)
    methodologist: Mapped[str | None] = mapped_column(Text)
    it_level: Mapped[str | None] = mapped_column(Text)
    direction: Mapped[str | None] = mapped_column(Text)
    map_code: Mapped[str | None] = mapped_column(String(100))
    note: Mapped[str | None] = mapped_column(Text)
    needs_clarification: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    # роль — ссылка на должность (спринт 27, ADR-15): ключ OrgRow.key / Position.key без FK;
    # текст роли при ключе — название должности, ФИО подставляется при чтении
    owner_key: Mapped[str | None] = mapped_column(String(500))
    manager_key: Mapped[str | None] = mapped_column(String(500))
    methodologist_key: Mapped[str | None] = mapped_column(String(500))
    # спринт 33 (ADR-23): нормативный срок исполнения (пусто — не задан) и его единица,
    # триггер — условие или инициирующее событие
    duration_value: Mapped[Decimal | None] = mapped_column(Numeric(8, 2))
    duration_unit: Mapped[str] = mapped_column(String(10), server_default=text("'days'"))
    trigger: Mapped[str | None] = mapped_column(Text)


class ProcessEdit(Base):
    """Версия ручной правки поля процесса (спринт 26, ADR-14): история правок полей карточки.
    С спринта 33 (ADR-23) правки не накладываются на загрузку файла — файл заменяет карту.
    Без FK на processes: связь по (contour, process_number), история остаётся после удаления
    процесса. duration — значение и единица срока одной версией («5 days»), stages — номера
    этапов на момент правки («2; 4–5», ADR-45), roles — строки «код роли: подпись должности»
    (ADR-46).
    old_value/new_value могут содержать ФИО (ADR-12): в логи и change_log не пишутся."""

    __tablename__ = "process_edit"
    __table_args__ = (
        CheckConstraint(
            "field IN ('name','owner','manager','methodologist','map_code','business_unit',"
            "'responsible_unit','it_level','direction','note','duration','trigger','stages',"
            "'roles')",
            name="field",
        ),
        CheckConstraint("version >= 1", name="version"),
        UniqueConstraint(
            "contour",
            "process_number",
            "field",
            "version",
            name="uq_process_edit_contour_number_field_version",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    field: Mapped[str] = mapped_column(String(20))
    version: Mapped[int] = mapped_column(Integer)
    old_value: Mapped[str | None] = mapped_column(Text)
    new_value: Mapped[str | None] = mapped_column(Text)
    author_login: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = _ts()
    # спринт 27 (ADR-15): ключи должностей роли; via_person — «Фамилия И.О.» сотрудника,
    # через которого выбрана должность (ФИО: в логи и change_log не пишется)
    old_key: Mapped[str | None] = mapped_column(String(500))
    new_key: Mapped[str | None] = mapped_column(String(500))
    via_person: Mapped[str | None] = mapped_column(Text)


class ProcessLink(Base):
    """Ссылка на нормативный документ или схему процесса (спринт 27). Без FK на processes:
    связь по (contour, process_number), ссылки переживают перезагрузку перечня."""

    __tablename__ = "process_link"
    __table_args__ = (
        CheckConstraint("kind IN ('normative','scheme')", name="kind"),
        Index("ix_process_link_contour_number", "contour", "process_number"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    kind: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(String(300))
    url: Mapped[str] = mapped_column(String(2000))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()


class ProcessDiagram(Base):
    """Схема процесса — файл BPMN или PDF (спринт 53), один на (contour, number). Без FK на
    processes: схема переживает удаление ветки. Подписи схемы могут содержать ФИО — no-store,
    в логи и change_log не пишутся."""

    __tablename__ = "process_diagrams"
    __table_args__ = (CheckConstraint("kind IN ('bpmn','pdf')", name="kind"),)

    contour: Mapped[str] = _contour(primary_key=True)
    number: Mapped[str] = mapped_column(String(50), primary_key=True)
    kind: Mapped[str] = mapped_column(String(10))
    filename: Mapped[str] = mapped_column(String(255))
    content: Mapped[bytes] = mapped_column(LargeBinary)
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    uploaded_at: Mapped[datetime] = _ts()


_DESCRIPTION_MAX = "description IS NULL OR char_length(description) <= 2000"


def _entry_fk(table: str, column: str, target: str) -> ForeignKeyConstraint:
    """Составной FK на запись справочника своего контура (спринт 45, ADR-35): (contour,
    column) -> target (contour, id); используемая запись не удаляется (RESTRICT). Пустая
    ссылка не проверяется (MATCH SIMPLE)."""
    return ForeignKeyConstraint(
        ["contour", column],
        [f"{target}.contour", f"{target}.id"],
        name=f"fk_{table}_{column}_{target}",
        ondelete="RESTRICT",
    )


class ProcessArtifact(Base):
    """Запись справочника «Документы и информация» (спринт 45, ADR-35): название, вид
    (document / information / decision / material / other, NULL — «вид не указан»), описание;
    sort — порядок создания. Выход процесса и передача с названием ссылаются на запись,
    их название — копия названия записи. name_key — нормализованное название
    (services.process_flows.name_key). name и description — свободные тексты: в логи
    и change_log не пишутся."""

    __tablename__ = "process_artifact"
    __table_args__ = (
        CheckConstraint(
            "kind IS NULL OR kind IN ('document','information','decision','material','other')",
            name="kind",
        ),
        CheckConstraint("char_length(name) BETWEEN 1 AND 500", name="name_length"),
        CheckConstraint(_DESCRIPTION_MAX, name="description_length"),
        UniqueConstraint("contour", "name_key", name="uq_process_artifact_name"),
        # цель составных FK выходов и передач
        UniqueConstraint("contour", "id", name="uq_process_artifact_contour_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    kind: Mapped[str | None] = mapped_column(String(20))
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ExternalParty(Base):
    """Запись справочника «Внешние стороны» (спринт 45, ADR-35): название и описание; sort —
    порядок создания. Внешний конец передачи ссылается на запись, его текст — копия названия
    записи. name_key — нормализованное название (services.process_flows.name_key). name
    и description — свободные тексты: в логи и change_log не пишутся."""

    __tablename__ = "external_party"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 1 AND 300", name="name_length"),
        CheckConstraint(_DESCRIPTION_MAX, name="description_length"),
        UniqueConstraint("contour", "name_key", name="uq_external_party_name"),
        # цель составных FK концов передач
        UniqueConstraint("contour", "id", name="uq_external_party_contour_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProcessOutput(Base):
    """Выход процесса (спринт 43, ADR-33): что процесс производит, отдельно от получателей.
    Номер процесса без FK (как все данные по номеру, ADR-23). Передачи выхода — process_flow
    с output_id (удаляются вместе с выходом); выход без передач — «не используется». name_key
    — нормализованное название (services.process_flows.name_key). name — свободный текст:
    в логи и change_log не пишется. С ADR-35 выход ссылается на запись «Документы
    и информация» (artifact_id, у процесса — не больше одного выхода с записью); name
    и name_key — копия её названия."""

    __tablename__ = "process_output"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 1 AND 500", name="name_length"),
        UniqueConstraint(
            "contour", "process_number", "artifact_id", name="uq_process_output_artifact"
        ),
        # цель составного FK передачи: выход своего процесса и контура
        UniqueConstraint("contour", "process_number", "id", name="uq_process_output_process_id"),
        Index("ix_process_output_contour_process", "contour", "process_number"),
        _entry_fk("process_output", "artifact_id", "process_artifact"),
        Index("ix_process_output_contour_artifact", "contour", "artifact_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    artifact_id: Mapped[int] = mapped_column(BigInteger)  # запись справочника (ADR-35)
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProcessFlow(Base):
    """Связь процессов — вход и выход (спринт 35, ADR-25): одна запись на передачу, источник →
    получатель и название выхода. Сторона — номер процесса, внешняя сторона текстом или пусто;
    хотя бы один конец — процесс. Без FK на processes: удаление процесса связь не трогает,
    конец без процесса — «разрыв». is_trigger — вход запускает получателя (не больше одного
    на процесс). name_key — нормализованное название (services.process_flows.name_key).
    С ADR-33 у передачи всегда есть получатель; output_id — выход источника-процесса,
    name и name_key — копия его названия. name, note и внешние стороны — свободные тексты:
    в логи и change_log не пишутся. С ADR-35 передача с названием ссылается на запись
    «Документы и информация» (artifact_id; у передачи выхода — запись выхода), внешний конец —
    на запись «Внешние стороны» (source_party_id / target_party_id); name и тексты концов —
    копии названий записей."""

    __tablename__ = "process_flow"
    __table_args__ = (
        CheckConstraint("source_number IS NULL OR source_text IS NULL", name="source_side"),
        CheckConstraint("target_number IS NULL OR target_text IS NULL", name="target_side"),
        CheckConstraint(
            "source_number IS NOT NULL OR target_number IS NOT NULL", name="process_end"
        ),
        CheckConstraint("source_number IS DISTINCT FROM target_number", name="loop"),
        CheckConstraint("NOT is_trigger OR target_number IS NOT NULL", name="trigger_target"),
        CheckConstraint("char_length(name) BETWEEN 0 AND 500", name="name_length"),
        # спринт 43 (ADR-33): у передачи есть получатель; выход — только у источника-процесса
        CheckConstraint("target_number IS NOT NULL OR target_text IS NOT NULL", name="recipient"),
        CheckConstraint("output_id IS NULL OR source_number IS NOT NULL", name="output_source"),
        # откладываемая: загрузка листа Excel меняет связи местами в одной транзакции
        UniqueConstraint(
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
        Index(
            "uq_process_flow_trigger",
            "contour",
            "target_number",
            unique=True,
            postgresql_where=text("is_trigger"),
        ),
        Index("ix_process_flow_contour_source", "contour", "source_number"),
        Index("ix_process_flow_contour_target", "contour", "target_number"),
        # цель составного FK условий связи (спринт 39, миграция 0031)
        UniqueConstraint("contour", "id", name="uq_process_flow_contour_id"),
        # выход принадлежит процессу-источнику и контуру; output_id пуст — не проверяется
        # (MATCH SIMPLE)
        ForeignKeyConstraint(
            ["contour", "source_number", "output_id"],
            ["process_output.contour", "process_output.process_number", "process_output.id"],
            name="fk_process_flow_output_id_process_output",
            ondelete="CASCADE",
        ),
        Index("ix_process_flow_contour_output", "contour", "output_id"),
        # спринт 45 (ADR-35): запись у передачи с названием и у каждого внешнего конца
        CheckConstraint("(artifact_id IS NULL) = (name_key = '')", name="artifact_name"),
        CheckConstraint("(source_text IS NULL) = (source_party_id IS NULL)", name="source_party"),
        CheckConstraint("(target_text IS NULL) = (target_party_id IS NULL)", name="target_party"),
        _entry_fk("process_flow", "artifact_id", "process_artifact"),
        _entry_fk("process_flow", "source_party_id", "external_party"),
        _entry_fk("process_flow", "target_party_id", "external_party"),
        Index("ix_process_flow_contour_artifact", "contour", "artifact_id"),
        Index("ix_process_flow_contour_source_party", "contour", "source_party_id"),
        Index("ix_process_flow_contour_target_party", "contour", "target_party_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    output_id: Mapped[int | None] = mapped_column(BigInteger)  # выход источника (ADR-33)
    artifact_id: Mapped[int | None] = mapped_column(BigInteger)  # запись названия (ADR-35)
    source_number: Mapped[str | None] = mapped_column(String(50))
    source_text: Mapped[str | None] = mapped_column(String(300))
    source_party_id: Mapped[int | None] = mapped_column(BigInteger)  # ADR-35
    target_number: Mapped[str | None] = mapped_column(String(50))
    target_text: Mapped[str | None] = mapped_column(String(300))
    target_party_id: Mapped[int | None] = mapped_column(BigInteger)  # ADR-35
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    note: Mapped[str | None] = mapped_column(Text)
    is_trigger: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ControlPoint(Base):
    """Контрольная точка процессной модели (спринт 38, ADR-28): справочник контура — название,
    вид (milestone / control / decision), описание; sort — порядок создания. name_key —
    нормализованное название (services.control_points.name_key). name и description —
    свободные тексты: в логи и change_log не пишутся."""

    __tablename__ = "control_point"
    __table_args__ = (
        CheckConstraint("kind IN ('milestone','control','decision')", name="kind"),
        CheckConstraint("char_length(name) BETWEEN 1 AND 200", name="name_length"),
        CheckConstraint(
            "description IS NULL OR char_length(description) <= 2000", name="description_length"
        ),
        UniqueConstraint("contour", "name_key", name="uq_control_point_name"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(20))
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProcessControlPoint(Base):
    """Привязка контрольной точки к процессу (спринт 38, ADR-28). Номер процесса без FK:
    удаление процесса привязку не трогает («разрыв»). responsible_key — ключ должности
    (OrgRow.key), пусто — отвечает владелец процесса; sort — порядок точек процесса. note —
    свободный текст: в логи и change_log не пишется."""

    __tablename__ = "process_control_point"
    __table_args__ = (
        CheckConstraint("note IS NULL OR char_length(note) <= 2000", name="note_length"),
        UniqueConstraint(
            "contour", "process_number", "control_point_id", name="uq_process_control_point"
        ),
        Index("ix_process_control_point_point", "control_point_id"),
        Index("ix_process_control_point_responsible", "contour", "responsible_key"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    control_point_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("control_point.id", ondelete="CASCADE")
    )
    responsible_key: Mapped[str | None] = mapped_column(String(500))
    note: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


_NO_SEPARATORS = "strpos(name, ':') = 0 AND strpos(name, ';') = 0 AND strpos(name, '|') = 0"


def _own_fk(
    table: str, column: str, target: str, extra: tuple[str, ...] = ()
) -> ForeignKeyConstraint:
    """Составной FK условий и сценариев со своим контуром (спринт 39, ADR-29): (contour, column,
    *extra) -> target (contour, id, *extra); строка одного контура не ссылается на другой."""
    return ForeignKeyConstraint(
        ["contour", column, *extra],
        [f"{target}.contour", f"{target}.id", *(f"{target}.{c}" for c in extra)],
        name=f"fk_{table}_{column}_{target}",
        ondelete="CASCADE",
    )


class ProcessCondition(Base):
    """Условие процессной модели (спринт 39, ADR-29): справочник контура — название (без «:»,
    «;» и «|» — разделителей ячейки Excel), описание; sort — порядок создания. name_key —
    нормализованное название (services.process_conditions.name_key). name и description —
    свободные тексты: в логи и change_log не пишутся."""

    __tablename__ = "process_condition"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 1 AND 100", name="name_length"),
        CheckConstraint(_NO_SEPARATORS, name="name_separators"),
        CheckConstraint(
            "description IS NULL OR char_length(description) <= 2000", name="description_length"
        ),
        UniqueConstraint("contour", "name_key", name="uq_process_condition_name"),
        UniqueConstraint("contour", "id", name="uq_process_condition_contour_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProcessConditionValue(Base):
    """Значение условия (спринт 39, ADR-29): название уникально в условии по name_key;
    удаляется вместе с условием. name — свободный текст: в логи и change_log не пишется."""

    __tablename__ = "process_condition_value"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 1 AND 100", name="name_length"),
        CheckConstraint(_NO_SEPARATORS, name="name_separators"),
        UniqueConstraint("condition_id", "name_key", name="uq_process_condition_value_name"),
        UniqueConstraint("contour", "id", name="uq_process_condition_value_contour_id"),
        # цель составного FK значения сценария: значение принадлежит своему условию
        UniqueConstraint(
            "contour", "id", "condition_id", name="uq_process_condition_value_condition"
        ),
        _own_fk("process_condition_value", "condition_id", "process_condition"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    condition_id: Mapped[int] = mapped_column(BigInteger)
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProcessApplicability(Base):
    """Условие процесса строкой «процесс — значение» (спринт 39, ADR-29). Номер процесса без
    FK: удаление процесса строки не трогает («разрыв»); номер с ними автоматически
    не предлагается, введённый вручную принимается."""

    __tablename__ = "process_applicability"
    __table_args__ = (
        UniqueConstraint("contour", "process_number", "value_id", name="uq_process_applicability"),
        Index("ix_process_applicability_value", "value_id"),
        _own_fk("process_applicability", "value_id", "process_condition_value"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    value_id: Mapped[int] = mapped_column(BigInteger)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()


class ProcessFlowCondition(Base):
    """Условие связи строкой «связь — значение» (спринт 39, ADR-29); удаляется вместе со
    связью."""

    __tablename__ = "process_flow_condition"
    __table_args__ = (
        UniqueConstraint("flow_id", "value_id", name="uq_process_flow_condition"),
        Index("ix_process_flow_condition_value", "value_id"),
        _own_fk("process_flow_condition", "flow_id", "process_flow"),
        _own_fk("process_flow_condition", "value_id", "process_condition_value"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    flow_id: Mapped[int] = mapped_column(BigInteger)
    value_id: Mapped[int] = mapped_column(BigInteger)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()


class ProcessScenario(Base):
    """Сохранённый сценарий процессной модели (спринт 39, ADR-29): общие данные контура.
    name и description — свободные тексты: в логи и change_log не пишутся."""

    __tablename__ = "process_scenario"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 1 AND 200", name="name_length"),
        CheckConstraint(
            "description IS NULL OR char_length(description) <= 2000", name="description_length"
        ),
        UniqueConstraint("contour", "name_key", name="uq_process_scenario_name"),
        UniqueConstraint("contour", "id", name="uq_process_scenario_contour_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProcessScenarioValue(Base):
    """Значение сценария: одно на условие; значение принадлежит своему условию и контуру
    (составной FK)."""

    __tablename__ = "process_scenario_value"
    __table_args__ = (
        _own_fk("process_scenario_value", "scenario_id", "process_scenario"),
        _own_fk("process_scenario_value", "condition_id", "process_condition"),
        _own_fk("process_scenario_value", "value_id", "process_condition_value", ("condition_id",)),
        UniqueConstraint("scenario_id", "condition_id", name="uq_process_scenario_value"),
        Index("ix_process_scenario_value_value", "value_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    scenario_id: Mapped[int] = mapped_column(BigInteger)
    condition_id: Mapped[int] = mapped_column(BigInteger)
    value_id: Mapped[int] = mapped_column(BigInteger)


class ProjectStage(Base):
    """Этап проекта (спринт 56, ADR-45): справочник контура — название, описание; sort —
    порядковый номер 1…N без пропусков (ведёт services.process_stages). name_key —
    нормализованное название. name и description — свободные тексты: в логи и change_log
    не пишутся."""

    __tablename__ = "project_stage"
    __table_args__ = (
        CheckConstraint("char_length(name) BETWEEN 1 AND 200", name="name_length"),
        CheckConstraint(_DESCRIPTION_MAX, name="description_length"),
        CheckConstraint("sort >= 1", name="sort"),
        UniqueConstraint("contour", "name_key", name="uq_project_stage_name"),
        # цель составных FK гейтов и этапов процессов
        UniqueConstraint("contour", "id", name="uq_project_stage_contour_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(Text)
    name_key: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class ProjectGate(Base):
    """Гейт (спринт 56, ADR-45) — граница, которой завершается этап: код, название, «кто
    принимает решение» (текст: комитет или должность). Один гейт на этап; удаляется вместе
    с этапом. Уникальность этапа проверяется в конце транзакции (deferred): загрузка файла
    может поменять этапы двух гейтов местами. code, name и decided_by — свободные тексты:
    в логи и change_log не пишутся."""

    __tablename__ = "project_gate"
    __table_args__ = (
        CheckConstraint("char_length(code) BETWEEN 1 AND 20", name="code_length"),
        CheckConstraint("char_length(name) BETWEEN 1 AND 200", name="name_length"),
        CheckConstraint(
            "decided_by IS NULL OR char_length(decided_by) <= 300", name="decided_by_length"
        ),
        UniqueConstraint("contour", "code_key", name="uq_project_gate_code"),
        UniqueConstraint(
            "contour",
            "stage_id",
            name="uq_project_gate_stage",
            deferrable=True,
            initially="DEFERRED",
        ),
        UniqueConstraint("contour", "id", name="uq_project_gate_contour_id"),
        _own_fk("project_gate", "stage_id", "project_stage"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    stage_id: Mapped[int] = mapped_column(BigInteger)
    code: Mapped[str] = mapped_column(Text)
    code_key: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    decided_by: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class GateArtifact(Base):
    """Артефакт гейта (спринт 56, ADR-45): запись «Документы и информация» (в гейте — один
    раз), процесс-источник (номер без FK: удаление процесса строку не трогает — «разрыв»;
    пусто — источник не указан), sort — порядок в гейте. Условия — gate_artifact_condition,
    без них артефакт обязателен всегда."""

    __tablename__ = "gate_artifact"
    __table_args__ = (
        UniqueConstraint("gate_id", "artifact_id", name="uq_gate_artifact"),
        UniqueConstraint("contour", "id", name="uq_gate_artifact_contour_id"),
        Index("ix_gate_artifact_contour_artifact", "contour", "artifact_id"),
        Index("ix_gate_artifact_contour_source", "contour", "source_number"),
        _own_fk("gate_artifact", "gate_id", "project_gate"),
        _entry_fk("gate_artifact", "artifact_id", "process_artifact"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    gate_id: Mapped[int] = mapped_column(BigInteger)
    artifact_id: Mapped[int] = mapped_column(BigInteger)
    source_number: Mapped[str | None] = mapped_column(String(50))
    sort: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class GateArtifactCondition(Base):
    """Условие артефакта гейта строкой «артефакт — значение» (спринт 56, ADR-45); удаляется
    вместе с артефактом гейта и со значением условия."""

    __tablename__ = "gate_artifact_condition"
    __table_args__ = (
        UniqueConstraint("gate_artifact_id", "value_id", name="uq_gate_artifact_condition"),
        Index("ix_gate_artifact_condition_value", "value_id"),
        _own_fk("gate_artifact_condition", "gate_artifact_id", "gate_artifact"),
        _own_fk("gate_artifact_condition", "value_id", "process_condition_value"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    gate_artifact_id: Mapped[int] = mapped_column(BigInteger)
    value_id: Mapped[int] = mapped_column(BigInteger)


class ProcessStage(Base):
    """Интервал этапов процесса «с этапа — по этап» включительно (спринт 56, ADR-45).
    Несколько строк — повторы, порядок — по номеру начального этапа. Номер процесса без FK:
    удаление процесса строки не трогает («разрыв»). Порядок концов и пересечения проверяет
    сервис: номера этапов меняются."""

    __tablename__ = "process_stage"
    __table_args__ = (
        UniqueConstraint("contour", "process_number", "from_stage_id", name="uq_process_stage"),
        Index("ix_process_stage_from", "contour", "from_stage_id"),
        Index("ix_process_stage_to", "contour", "to_stage_id"),
        _entry_fk("process_stage", "from_stage_id", "project_stage"),
        _entry_fk("process_stage", "to_stage_id", "project_stage"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    from_stage_id: Mapped[int] = mapped_column(BigInteger)
    to_stage_id: Mapped[int] = mapped_column(BigInteger)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()


class ProcessRole(Base):
    """Роль должности в процессе (спринт 57, ADR-46): executor — исполняет, participant —
    участвует, informed — информируется. Владелец — Process.owner_key, здесь его нет. Номер
    процесса и ключ должности (OrgRow.key) — без FK: строка остаётся, когда процесс удалён или
    должность пропала из оргструктуры. ФИО не хранится — подставляется при чтении (ADR-15)."""

    __tablename__ = "process_role"
    __table_args__ = (
        CheckConstraint("role IN ('executor','participant','informed')", name="role"),
        UniqueConstraint(
            "contour", "process_number", "role", "position_key", name="uq_process_role"
        ),
        Index("ix_process_role_position", "contour", "position_key"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    role: Mapped[str] = mapped_column(String(20))
    position_key: Mapped[str] = mapped_column(String(500))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = _ts()


class ProcessAssessment(Base):
    """Оценка зрелости процесса 0–5 (CMMI); текущая — последняя по assessed_at, история
    сохраняется. Без FK на processes: оценки по номеру переживают повторный импорт перечня."""

    __tablename__ = "process_assessments"
    __table_args__ = (CheckConstraint("level BETWEEN 0 AND 5", name="level"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    level: Mapped[int] = mapped_column(SmallInteger)
    comment: Mapped[str | None] = mapped_column(Text)
    assessed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    assessed_at: Mapped[datetime] = _ts()


Index(
    "ix_process_assessments_contour_number_at",
    ProcessAssessment.contour,
    ProcessAssessment.process_number,
    ProcessAssessment.assessed_at.desc(),
)


class ItSystem(Base):
    """Справочник ИТ-систем контура; имя уникально в контуре без учёта регистра.
    owner может содержать ФИО: в логи не пишется."""

    __tablename__ = "it_systems"
    __table_args__ = (UniqueConstraint("id", "contour", name="uq_it_systems_id_contour"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    name: Mapped[str] = mapped_column(String(300))
    vendor: Mapped[str | None] = mapped_column(String(300))
    kind: Mapped[str | None] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    owner: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


Index("uq_it_systems_contour_lower_name", ItSystem.contour, func.lower(ItSystem.name), unique=True)


class ItSystemFunction(Base):
    """«Касание функционала»: процессы (по номеру), функционал которых покрывает система."""

    __tablename__ = "it_system_functions"
    __table_args__ = (
        UniqueConstraint(
            "it_system_id", "process_number", name="uq_it_system_functions_system_number"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    it_system_id: Mapped[int] = mapped_column(ForeignKey("it_systems.id", ondelete="CASCADE"))
    process_number: Mapped[str] = mapped_column(String(50))
    note: Mapped[str | None] = mapped_column(Text)


class ProcessItAssessment(Base):
    """Оценка автоматизации процесса 1–5 (методология заказчика); текущая — последняя
    по assessed_at, история сохраняется. Без FK на processes (как ProcessAssessment)."""

    __tablename__ = "process_it_assessments"
    __table_args__ = (CheckConstraint("automation BETWEEN 1 AND 5", name="automation"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    contour: Mapped[str] = _contour()
    process_number: Mapped[str] = mapped_column(String(50))
    automation: Mapped[int] = mapped_column(SmallInteger)
    comment: Mapped[str | None] = mapped_column(Text)
    assessed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    assessed_at: Mapped[datetime] = _ts()


Index(
    "ix_process_it_assessments_contour_number_at",
    ProcessItAssessment.contour,
    ProcessItAssessment.process_number,
    ProcessItAssessment.assessed_at.desc(),
)


class ProcessItSystem(Base):
    """Текущий набор ИТ-систем процесса; система — того же контура (составной FK)."""

    __tablename__ = "process_it_systems"
    __table_args__ = (
        ForeignKeyConstraint(
            ["it_system_id", "contour"],
            ["it_systems.id", "it_systems.contour"],
            name="fk_process_it_systems_system_contour_it_systems",
            ondelete="CASCADE",
        ),
        Index("ix_process_it_systems_it_system_id", "it_system_id"),
    )

    contour: Mapped[str] = _contour(primary_key=True)
    process_number: Mapped[str] = mapped_column(String(50), primary_key=True)
    it_system_id: Mapped[int] = mapped_column(Integer, primary_key=True)


RES_NUM = Numeric(24, 10)


class Request(Base):
    """Запрос на расчёт численности. Параметры объекта — jsonb (валидация по seed/params.json)."""

    __tablename__ = "requests"
    __table_args__ = (
        Index("ix_requests_request_date", "request_date"),
        Index("ix_requests_created_at", "created_at"),
        Index("ix_requests_contour_request_date", "contour", "request_date"),
        UniqueConstraint("contour", "number", name="uq_requests_contour_number"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    number: Mapped[str] = mapped_column(String(20))
    request_date: Mapped[date] = mapped_column(Date)
    initiator: Mapped[str] = mapped_column(String(300))
    basis: Mapped[str | None] = mapped_column(Text)
    object_name: Mapped[str] = mapped_column(String(300))
    object_type: Mapped[str | None] = mapped_column(String(100))
    params: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    milestones: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    special_conditions: Mapped[str | None] = mapped_column(Text)
    copied_from_id: Mapped[int | None] = mapped_column(ForeignKey("requests.id"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = _ts_upd()


class CalcVersion(Base):
    """Неизменяемая версия расчёта: снимок справочников и фактов (ADR-04). Без UPDATE/DELETE."""

    __tablename__ = "calc_versions"
    __table_args__ = (
        UniqueConstraint("request_id", "version_no"),
        Index("ix_calc_versions_contour", "contour"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contour: Mapped[str] = _contour()
    request_id: Mapped[int] = mapped_column(ForeignKey("requests.id"))
    version_no: Mapped[int] = mapped_column(Integer)
    calculated_at: Mapped[datetime] = _ts()
    calculated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    org_import_id: Mapped[int | None] = mapped_column(ForeignKey("org_imports.id"))
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB)
    driver_values: Mapped[dict[str, Any]] = mapped_column(JSONB)
    totals: Mapped[dict[str, Any]] = mapped_column(JSONB)


class CalcResultRow(Base):
    """Денормализованный результат по должности; принадлежит неизменяемой версии (и её контуру)."""

    __tablename__ = "calc_results"
    __table_args__ = (
        Index("ix_calc_results_version_bu_sub", "version_id", "business_unit", "subdivision"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    version_id: Mapped[int] = mapped_column(ForeignKey("calc_versions.id"))
    position_key: Mapped[str] = mapped_column(String(500))
    business_unit: Mapped[str] = mapped_column(String(200))
    subdivision: Mapped[str] = mapped_column(String(200))
    department: Mapped[str] = mapped_column(String(200))
    block: Mapped[str] = mapped_column(String(300))
    position: Mapped[str] = mapped_column(String(300))
    fact: Mapped[int] = mapped_column(Integer)
    norm_applied: Mapped[Decimal | None] = mapped_column(RES_NUM)
    norm_status: Mapped[str] = mapped_column(String(20))
    driver_code: Mapped[str | None] = mapped_column(String(10))
    driver_s0: Mapped[Decimal | None] = mapped_column(RES_NUM)
    driver_s1: Mapped[Decimal | None] = mapped_column(RES_NUM)
    fte_s0: Mapped[Decimal] = mapped_column(RES_NUM)
    fte_s1: Mapped[Decimal] = mapped_column(RES_NUM)
    units_s0: Mapped[int] = mapped_column(Integer)
    units_s1: Mapped[int] = mapped_column(Integer)
    delta_units: Mapped[int] = mapped_column(Integer)
    delta_fte: Mapped[Decimal] = mapped_column(RES_NUM)


class UiPreference(Base):
    """Настройка интерфейса пользователя (спринт 25): ключ `table:<таблица>` — столбцы таблицы.

    Не доменные данные: контура нет (столбцы одинаковы в контурах), в change_log не пишется.
    """

    __tablename__ = "ui_preferences"
    __table_args__ = (UniqueConstraint("user_id", "key", name="uq_ui_preferences_user_id_key"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    key: Mapped[str] = mapped_column(String(120))
    value: Mapped[dict[str, Any]] = mapped_column(JSONB)
    updated_at: Mapped[datetime] = _ts_upd()
