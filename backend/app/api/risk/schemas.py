"""Схемы матрицы рисков (спринт 17, FR-R-01…13). Входные схемы — с типами и лимитами длины;
Out-схемы — без входных валидаторов (как в S16). Тексты владельца, контроля, участников
заседаний — должности и органы, без ФИО."""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.api.schemas import (
    NO_FIO,
    Num,
    RiskLevel,
    RiskRelinkOut,
    RiskText,
    RiskUnmatchedCounts,
)

RiskCode = Annotated[str, Field(pattern=r"^[Rr]-\d{1,4}$", max_length=10)]
RecordCode = Annotated[str, Field(pattern=r"^[Kk]-\d{1,4}$", max_length=10)]
ProbabilityCode = Annotated[str, Field(pattern=r"^[A-Ea-e]$")]
TypeCode = Annotated[str, Field(min_length=1, max_length=20)]
PositionKey = Annotated[str, Field(min_length=1, max_length=500)]
Reason = Annotated[str, Field(min_length=1, max_length=2000)]
ZoneCode = Literal["green", "yellow", "orange", "red"]
FlagKind = Literal["clarify", "gap", "mismatch"]
QuestionStatus = Literal["open", "answered", "closed"]
SnapshotKind = Literal["committee", "manual"]
RISK_CODES_MAX = 1000
BULK_MAX = 200  # рисков в одной массовой операции
# элементы списочных query-фильтров: коды — до 20 символов, прочее — до 200
QCode = Annotated[str, Field(max_length=20)]
QText = Annotated[str, Field(max_length=200)]
QKey = Annotated[str, Field(max_length=500)]  # ключ должности (как в БД, String(500))
SORT_FIELDS = (
    "code|name|score|priority|zone|level|probability|category|source|status|origin|owner"
    "|updated_at|target_due"
)


# ---------- реестр и карточка ----------


class RiskDictRefOut(BaseModel):
    """Значение справочника (источник, категория, статус, происхождение)."""

    id: int
    name: str


class RiskEvalOut(BaseModel):
    """Оценка риска: код приоритета («B4»), балл, зона (код и название/цвет из версии)."""

    level: int
    probability_code: str
    priority_code: str
    score: int
    zone_code: str | None
    zone_name: str | None
    zone_color: str | None


class RiskCurrentOut(RiskEvalOut):
    """Текущая оценка — последняя запись истории."""

    assessment_id: int
    assessed_at: datetime
    version_id: int
    version_number: str | None


class RiskTargetOut(BaseModel):
    """Целевая оценка (FR-R-05) по активной методологии и срок; уровень/вероятность могут
    быть ещё не заданы (код и зона тогда пусты)."""

    level: int | None
    probability_code: str | None
    priority_code: str | None
    score: int | None
    zone_code: str | None
    due: date | None


class RiskPositionRefOut(BaseModel):
    """Должность контура (S19): название и место в оргструктуре (департамент/блок — для
    перехода в органиграмму по key; подразделение и бизнес-юнит свода), признак «назначен»
    по действующим назначениям. Сотрудник (ФИО) не выводится. in_structure=false — ключа
    нет в должностях контура (name пусто)."""

    key: str
    name: str | None
    department: str | None
    block: str | None
    subdivision_id: int | None
    subdivision: str | None
    business_unit_id: int | None
    business_unit: str | None
    in_structure: bool
    assigned: bool
    assignments: int  # действующих назначений
    assigned_since: date | None


class RiskRowOut(BaseModel):
    """Строка реестра: все поля v3 + текущая оценка, целевая, применимость к юрлицам
    (пусто — ко всем), флаги качества, признак удаления. Увязка (S19): должность владельца
    и признак «владелец не назначен» (owner_vacant — должность есть, действующего
    назначения нет), должности контроля, номера процессов. Происхождение выбора:
    owner_position_origin (auto — по тексту, manual — в карточке), должности контроля,
    выбранные и снятые вручную (досопоставление и загрузки их не меняют). Тексты
    владельца, контроля, надзора — без скобок, ФИО маскированы."""

    id: int
    code: str
    sort: int
    name: str
    scenario: str | None
    legal_basis: str | None
    source: RiskDictRefOut | None
    category: RiskDictRefOut | None
    origin: RiskDictRefOut | None
    status: RiskDictRefOut | None
    status_kind: Literal["open", "in_progress", "accepted", "closed"] | None
    status_reason: str | None
    consequence_codes: list[str]
    measures_text: str | None
    owner_text: str | None
    owner_position_key: str | None
    control_text: str | None
    control_position_keys: list[str]
    owner_position: RiskPositionRefOut | None
    owner_vacant: bool
    control_positions: list[RiskPositionRefOut]
    owner_position_origin: Literal["auto", "manual"] | None
    control_positions_manual: list[str]
    control_positions_excluded: list[str]
    process_numbers: list[str]
    oversight_text: str | None
    kri_text: str | None
    links_text: str | None
    links_comment: str | None
    current: RiskCurrentOut | None
    target: RiskTargetOut
    legal_entity_ids: list[int]
    flag_kinds: list[str]
    flag_count: int
    # правила зоны к плану мероприятий (S20, FR-A-04): no_plan — флаг «Нет плана»;
    # plan_gaps — причины: no_plan (нет меры с ответственным и сроком), no_budget
    # (оранжевая — без бюджета), no_escalation (красная — без эскалации на ГД)
    no_plan: bool
    plan_gaps: list[Literal["no_plan", "no_budget", "no_escalation"]]
    deleted: bool
    deleted_at: datetime | None
    deleted_reason: str | None
    updated_at: datetime


class RiskListOut(BaseModel):
    total: int  # после фильтров, до пагинации
    items: list[RiskRowOut]


class RiskAssessmentOut(BaseModel):
    """Запись истории оценок (не меняется): версия методологии, автор, канал."""

    id: int
    assessed_at: datetime
    assessed_by: str | None  # логин
    version_id: int
    version_number: str | None
    level: int
    probability_code: str
    priority_code: str
    score: int
    zone_code: str | None
    zone_name: str | None
    zone_color: str | None
    consequence_codes: list[str]
    justification: str | None
    channel: Literal["ui", "file", "recalc"]


class RiskActionBriefOut(BaseModel):
    """Мероприятие риска в карточке (слитые не показываются); полная карточка —
    GET /risk/actions/{code}."""

    id: int
    code: str
    name: str
    status: str
    origin: str
    action_type: str | None
    responsible_text: str | None
    responsible_position_key: str | None
    due_plan: date | None
    overdue: bool


class RiskKriOut(BaseModel):
    id: int
    name: str
    formula: str | None
    source: str | None
    period: str | None
    sort: int


class RiskChecklistBriefOut(BaseModel):
    id: int
    number: int
    grade_code: str | None
    area: str | None
    violation: str


class RiskGradeRuleBriefOut(BaseModel):
    rule_no: int
    grade_code: str | None
    source: str | None
    trigger: str | None


class RiskProcessRefOut(BaseModel):
    """Процесс риска: status gap («разрыв») — номера нет в перечне процессов контура
    (name пусто); origin file — из колонки V книги, manual — добавлен вручную."""

    number: str
    name: str | None
    status: Literal["linked", "gap"]
    origin: Literal["file", "manual"]


class RiskVndRefOut(BaseModel):
    id: int
    code: str | None
    name: str
    status: str


class RiskLegalEntityOut(BaseModel):
    """Юрлицо контура (лист 7 книги v3): коэффициент рейтинга объекта, активность."""

    id: int
    name: str
    sort: int
    coefficient: Num | None
    is_active: bool


class RiskQuestionBriefOut(BaseModel):
    id: int
    number: int
    question: str
    status: QuestionStatus


class RiskRecordBriefOut(BaseModel):
    id: int
    code: str
    meeting_id: int
    event: str | None
    status: str | None
    priority_code: str | None


class RiskMeetingRefOut(BaseModel):
    id: int
    meeting_date: date | None
    protocol_ref: str | None


class RiskFlagOut(BaseModel):
    """Пометка качества: объект (entity: risk | checklist_item | committee_record | question |
    methodology | grade_rule; entity_key — R-NN, №, K-NNN…), поле, тип, фрагмент текста."""

    id: int
    entity: str
    entity_key: str
    field: str
    kind: FlagKind
    text: str | None
    from_import: bool
    created_at: datetime
    risk_code: str | None  # для пометок риска — его код


class RiskCardOut(RiskRowOut):
    """Карточка риска (FR-R-02): описание, оценка и история, владелец и контроль,
    мероприятия, KRI, чек-лист и правила грейдов, процессы и юрлица, флаги и вопросы.
    Журнал — отдельный запрос /journal."""

    history: list[RiskAssessmentOut]  # новые сверху
    decision_record: RiskRecordBriefOut | None  # решение комитета для «Принят»
    decision_meeting: RiskMeetingRefOut | None
    deleted_by: str | None
    actions: list[RiskActionBriefOut]
    kri: list[RiskKriOut]
    checklist_items: list[RiskChecklistBriefOut]
    grade_rules: list[RiskGradeRuleBriefOut]
    processes: list[RiskProcessRefOut]
    vnd: list[RiskVndRefOut]
    legal_entities: list[RiskLegalEntityOut]  # явная применимость; пусто — все юрлица
    flags: list[RiskFlagOut]
    questions: list[RiskQuestionBriefOut]
    committee_records: list[RiskRecordBriefOut]


class RiskJournalEntryOut(BaseModel):
    """Запись журнала: кто, когда, объект (entity, entity_key), поле, было / стало."""

    id: int
    ts: datetime
    user: str | None  # логин
    entity: str
    entity_key: str
    field: str
    old_value: str | None
    new_value: str | None
    comment: str | None


# ---------- оценка ----------


class RiskAssessmentIn(BaseModel):
    """Оценка (FR-R-04): типы последствий (коды активной версии), уровень 1–5, вероятность
    A–E, обоснование обязательно. Код, балл и зона считаются сервером."""

    consequence_types: list[TypeCode] = Field(min_length=1, max_length=20)
    level: RiskLevel
    probability_code: ProbabilityCode
    justification: str = Field(min_length=1, max_length=5000)

    @model_validator(mode="after")
    def _justification(self) -> "RiskAssessmentIn":
        if not self.justification.strip():
            raise ValueError("Обоснование оценки обязательно")
        return self


class RiskHintTypeOut(BaseModel):
    code: str
    name: str


class RiskHintCriterionOut(BaseModel):
    type_code: str
    text: str


class RiskHintLevelOut(BaseModel):
    level: int
    name: str
    criteria: list[RiskHintCriterionOut]  # по выбранным типам (без выбора — все)


class RiskHintProbabilityOut(BaseModel):
    code: str
    rank: int
    definition: str | None
    application_rule: str | None


class RiskHintFinOut(BaseModel):
    level: int
    min_rub: Num | None
    max_rub: Num | None
    text: str | None


class RiskAssessmentHintsOut(BaseModel):
    """Подсказки оценки по активной методологии и расчёт «на лету» (preview — когда заданы
    уровень и вероятность)."""

    version_id: int
    version_number: str
    types: list[RiskHintTypeOut]  # активные типы последствий
    levels: list[RiskHintLevelOut]
    fin_thresholds: list[RiskHintFinOut]
    probability: list[RiskHintProbabilityOut]
    preview: RiskEvalOut | None


# ---------- создание, правка, удаление ----------


class _RiskFields(BaseModel):
    scenario: RiskText | None = None
    legal_basis: RiskText | None = None
    measures_text: RiskText | None = None
    owner_position_key: PositionKey | None = None
    control_text: RiskText | None = Field(default=None, description=NO_FIO)
    control_position_keys: list[PositionKey] | None = Field(default=None, max_length=50)
    oversight_text: RiskText | None = Field(default=None, description=NO_FIO)
    kri_text: RiskText | None = None
    links_text: RiskText | None = None
    links_comment: RiskText | None = None
    origin_id: int | None = None


class RiskCreateIn(_RiskFields):
    """Новый риск (FR-R-03): код R-NN выдаётся автоматически; обязательны источник,
    категория, название, владелец (должность) и первая оценка. Статус — «Открыт»."""

    source_id: int
    category_id: int
    name: str = Field(min_length=1, max_length=2000)
    owner_text: str = Field(min_length=1, max_length=2000, description=NO_FIO)
    assessment: RiskAssessmentIn

    @model_validator(mode="after")
    def _required(self) -> "RiskCreateIn":
        if not self.name.strip() or not self.owner_text.strip():
            raise ValueError("Название и владелец риска обязательны")
        return self


class RiskStatusChange(BaseModel):
    """Смена статуса (FR-R-06): «Принят» вне зелёной зоны — ссылка на решение комитета
    (запись K-NNN этого риска или заседание); «Закрыт» — причина (status_reason)."""

    status_id: int | None = None
    status_reason: Reason | None = None
    decision_record_code: RecordCode | None = None
    decision_meeting_id: int | None = None


class RiskPatchIn(_RiskFields, RiskStatusChange):
    """Частичная правка: переданные поля (null — очистить необязательное). Целевая оценка —
    target_level, target_probability_code, target_due."""

    source_id: int | None = None
    category_id: int | None = None
    name: str | None = Field(default=None, min_length=1, max_length=2000)
    owner_text: str | None = Field(default=None, min_length=1, max_length=2000, description=NO_FIO)
    target_level: RiskLevel | None = None
    target_probability_code: ProbabilityCode | None = None
    target_due: date | None = None


class RiskDeleteIn(BaseModel):
    reason: Reason


class RiskBulkIn(RiskStatusChange):
    """Массовая операция над рисками (FR-R-12) в одной транзакции: смена владельца, статуса,
    применимости к юрлицам (список заменяет текущий; пустой — все юрлица). Журнал — по
    записи на каждый риск и изменённое поле."""

    codes: list[RiskCode] = Field(min_length=1, max_length=BULK_MAX)
    owner_text: str | None = Field(default=None, min_length=1, max_length=2000, description=NO_FIO)
    owner_position_key: PositionKey | None = Field(
        default=None, description="Явный null — снять ссылку на должность"
    )
    legal_entity_ids: list[int] | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def _something(self) -> "RiskBulkIn":
        given = self.model_fields_set
        if not (
            self.owner_text is not None
            or "owner_position_key" in given
            or self.status_id is not None
            or self.legal_entity_ids is not None
        ):
            raise ValueError("Не задано ни одного изменения")
        return self


class RiskBulkOut(BaseModel):
    risks: int  # рисков в операции
    changed: int  # из них изменено
    journal_entries: int


# ---------- вопросы калибровки ----------


class RiskQuestionOut(BaseModel):
    id: int
    number: int
    question: str
    purpose: str | None
    addressee: str | None
    status: QuestionStatus
    answer: str | None
    answered_on: date | None
    risk_codes: list[str]
    flag_kinds: list[str]


class RiskQuestionPatch(BaseModel):
    """Правка вопроса (FR-R-08): статус, адресат (должность/орган), ответ, дата ответа,
    связанные риски (список заменяет текущий). Переоценка — POST /risks/{code}/assessments."""

    status: QuestionStatus | None = None
    addressee: str | None = Field(default=None, max_length=2000, description=NO_FIO)
    answer: RiskText | None = None
    answered_on: date | None = None
    risk_codes: list[RiskCode] | None = Field(default=None, max_length=RISK_CODES_MAX)


# ---------- чек-лист и правила грейдов ----------


class RiskChecklistItemOut(BaseModel):
    id: int
    number: int
    grade_code: str | None
    norm_term: str | None
    area_id: int | None
    area: str | None
    violation_group: str | None
    violation: str
    category_id: int | None
    category: str | None
    legal_basis: str | None
    update_note: str | None
    risk_codes: list[str]


class RiskChecklistItemPatch(BaseModel):
    grade_code: str | None = Field(default=None, max_length=5)
    norm_term: RiskText | None = None
    area_id: int | None = None
    violation_group: RiskText | None = None
    violation: str | None = Field(default=None, min_length=1, max_length=5000)
    category_id: int | None = None
    legal_basis: RiskText | None = None
    update_note: RiskText | None = None


class RiskLinksIn(BaseModel):
    """Связанные риски: список R-NN заменяет текущий (привязка и отвязка одним запросом)."""

    risk_codes: list[RiskCode] = Field(max_length=RISK_CODES_MAX)


class RiskRulePositionOut(RiskPositionRefOut):
    origin: Literal["auto", "manual"]  # auto — по тексту «кто реагирует»


class RiskGradeRuleRowOut(BaseModel):
    """Правило реагирования активной версии методологии и связанные риски; правка текста
    правила — через черновик методологии (PUT /methodology/drafts/{id}/rules)."""

    rule_no: int
    version_id: int
    version_number: str
    source: str | None
    trigger: str | None
    grade_code: str | None
    norm_term: str | None
    responders_text: str | None
    action: str | None
    recorded_in: str | None
    risk_codes: list[str]
    # «кто реагирует» -> должности контура (S19); несопоставленные части текста
    responder_positions: list[RiskRulePositionOut]
    responders_unmatched: list[str]


# ---------- снимки ----------


class RiskSnapshotIn(BaseModel):
    """Ручной снимок: дата не позже сегодняшней (по умолчанию — сегодня). Снимок вида
    committee создаётся только при создании заседания."""

    snapshot_date: date | None = None
    kind: Literal["manual"] = "manual"


class RiskSnapshotZonesOut(BaseModel):
    green: int
    yellow: int
    orange: int
    red: int
    none: int  # без зоны / без оценки


class RiskSnapshotBriefOut(BaseModel):
    id: int
    snapshot_date: date
    kind: SnapshotKind
    version_id: int
    version_number: str | None
    created_at: datetime
    created_by: str | None
    meeting_id: int | None
    risks: int
    zones: RiskSnapshotZonesOut


class RiskSnapshotRiskOut(BaseModel):
    """Риск в снимке: поля, текущая оценка и целевая на момент снимка."""

    code: str
    name: str
    source: str | None
    category: str | None
    status: str | None
    origin: str | None
    owner_text: str | None
    owner_position_key: str | None
    # S19 (в снимках до S19 пусто): владелец не назначен, должности контроля, процессы
    owner_vacant: bool | None = None
    control_text: str | None
    control_position_keys: list[str] = []
    process_numbers: list[str] = []
    consequence_codes: list[str]
    legal_entities: list[str]
    level: int | None
    probability_code: str | None
    priority_code: str | None
    score: int | None
    zone_code: str | None
    assessed_at: datetime | None
    assessment_version: str | None
    target_level: int | None
    target_probability_code: str | None
    target_due: date | None


class RiskSnapshotOut(RiskSnapshotBriefOut):
    items: list[RiskSnapshotRiskOut]


# ---------- комитет ----------


class RiskMeetingIn(BaseModel):
    """Заседание комитета (FR-R-10): дата, номер протокола, участники — должности и органы
    текстом, без ФИО. При создании делается снимок матрицы на дату заседания."""

    meeting_date: date
    protocol_ref: str | None = Field(default=None, max_length=500)
    participants: str | None = Field(default=None, max_length=2000, description=NO_FIO)


class RiskMeetingPatch(BaseModel):
    meeting_date: date | None = None
    protocol_ref: str | None = Field(default=None, max_length=500)
    participants: str | None = Field(default=None, max_length=2000, description=NO_FIO)


class RiskMeetingOut(BaseModel):
    id: int
    meeting_date: date | None
    protocol_ref: str | None
    participants: str | None
    origin: str  # import — из книги v3, manual — создано в сервисе
    snapshot_id: int | None
    snapshot_date: date | None
    records: int
    created_at: datetime


class RiskRecordOut(BaseModel):
    """Запись комитета K-NNN: priority_code/zone_code — зафиксированы при записи (из книги
    или по текущей оценке на момент создания); current_* — текущая оценка риска;
    snapshot_* — оценка риска в снимке заседания (если снимок есть)."""

    id: int
    code: str
    meeting_id: int
    meeting_date: date | None
    protocol_ref: str | None
    risk_code: str | None
    risk_name: str | None
    registered_on: date | None
    registered_text: str | None
    event: str | None
    legal_entity_id: int | None
    legal_entity_text: str | None
    legal_entity_name: str | None
    owner_text: str | None
    priority_code: str | None
    zone_code: str | None
    status: str | None
    plan_text: str | None
    due_text: str | None
    monthly_result: str | None
    escalation: str | None
    current_priority_code: str | None
    current_zone_code: str | None
    snapshot_priority_code: str | None
    snapshot_zone_code: str | None


class RiskMeetingDetailOut(RiskMeetingOut):
    items: list[RiskRecordOut]


class _RecordFields(BaseModel):
    registered_on: date | None = None
    event: RiskText | None = None
    legal_entity_id: int | None = None
    owner_text: str | None = Field(default=None, max_length=2000, description=NO_FIO)
    status: str | None = Field(default=None, max_length=100)
    plan_text: RiskText | None = None
    due_text: str | None = Field(default=None, max_length=300)
    monthly_result: RiskText | None = None
    escalation: str | None = Field(default=None, max_length=300)


class RiskRecordIn(_RecordFields):
    """Новая запись комитета: код K-NNN выдаётся автоматически; приоритет и зона
    фиксируются по текущей оценке риска."""

    meeting_id: int
    risk_code: RiskCode


class RiskRecordPatch(_RecordFields):
    meeting_id: int | None = None
    risk_code: RiskCode | None = None


# ---------- выгрузка «v3+» и обратная загрузка (спринт 18) ----------

ActionStatus = Literal["unassigned", "planned", "in_progress", "done", "cancelled"]
ActionOrigin = Literal["registry_q", "committee", "dev_plan", "manual"]
ReimportKind = Literal["risk_new", "field", "assessment", "action_field", "action_new"]
REIMPORT_APPLY_MAX = 5000


class RiskReimportAssessmentOut(BaseModel):
    """Оценка из файла с кодом, баллом и зоной по активной методологии."""

    level: int
    probability_code: str
    consequence_codes: list[str]
    priority_code: str
    score: int
    zone_code: str | None


class RiskReimportItemOut(BaseModel):
    """Элемент диффа обратной загрузки. Значения — текстом, как в книге (списки через «; »):
    file_value — в файле, service_value — в сервисе сейчас, exported_value — на момент
    выгрузки. conflict — поле изменено и в файле, и в сервисе после выгрузки;
    applicable=false — элемент не применяется из файла (причина в note: ФИО во владельце или
    ответственном, нет типов последствий, код мероприятия не по шаблону и т. п.); у применимого
    элемента note — пояснение (например, «будет создано значение справочника …»). risk_codes —
    риски мероприятия (для action_*)."""

    id: int
    kind: ReimportKind
    label: str
    risk_code: str | None
    risk_codes: list[str]
    action_code: str | None
    field: str | None
    file_value: str | None
    service_value: str | None
    exported_value: str | None
    assessment: RiskReimportAssessmentOut | None
    conflict: bool
    service_changed_at: datetime | None
    applicable: bool
    note: str | None


class RiskReimportSummaryOut(BaseModel):
    risks_new: int
    fields: int
    assessments: int
    actions_new: int
    actions_changed: int
    conflicts: int
    not_applicable: int


class RiskReimportOut(BaseModel):
    """Загруженный обратно файл выгрузки: дифф без применения."""

    id: int
    export_id: int
    file_name: str
    created_at: datetime
    uploaded_by: str | None
    exported_at: datetime | None
    summary: RiskReimportSummaryOut
    items: list[RiskReimportItemOut]
    warnings: list[str]
    applied_at: datetime | None
    applied_by: str | None
    applied: list[int]


class RiskReimportApplyIn(BaseModel):
    """id элементов диффа, которые применяются (в одной транзакции)."""

    items: list[int] = Field(min_length=1, max_length=REIMPORT_APPLY_MAX)


class RiskReimportApplyOut(BaseModel):
    reimport_id: int
    applied: int
    risks_created: list[str]
    fields: int
    assessments: int
    actions_created: list[str]
    actions_changed: int
    journal_entries: int


# ---------- увязка с процессами, оргструктурой и юрлицами (спринт 19) ----------

AssignmentSource = Literal["org", "manual"]
VndStatus = Literal["referenced", "to_develop", "draft", "approved", "archived"]
FundType = Literal["apartments", "mkd"]
LINK_LIST_MAX = 200
# № БП — как is_valid_number (process_import): сегменты из ASCII-цифр без ведущих нулей
# (одиночный «0» допустим); пробелы по краям и точка в конце снимаются normalize_number
ProcessNumber = Annotated[
    str,
    Field(
        min_length=1,
        max_length=50,
        pattern=r"^\s*(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))*\.?\s*$",
    ),
]
# табельный код — только ASCII (буквы, цифры, «-./»): ФИО в коде не принимается
EmployeeCode = Annotated[str, Field(min_length=1, max_length=50, pattern=r"^[A-Za-z0-9\-./]+$")]
DB_ID_MAX = 2**31 - 1
DbId = Annotated[int, Field(ge=1, le=DB_ID_MAX)]
GroupId = Annotated[str, Field(pattern=r"^[0-9a-f]{16}$")]


class RiskAssignmentOut(BaseModel):
    """Назначение на должность: источник (org — загрузка оргструктуры, manual — вручную),
    даты, действует ли сегодня. Сотрудник — ссылка на строку оргструктуры (org_row_id,
    для перехода в органиграмму), логин или табельный код; ФИО не выводится."""

    id: int
    position_key: str
    position_name: str | None
    department: str | None
    source: AssignmentSource
    started_on: date | None
    ended_on: date | None
    active: bool
    org_import_id: int | None
    org_row_id: int | None
    employee_code: str | None
    user_login: str | None
    comment: str | None
    created_at: datetime
    updated_at: datetime


class _AssignmentFields(BaseModel):
    started_on: date | None = None
    ended_on: date | None = None
    comment: str | None = Field(default=None, max_length=2000, description=NO_FIO)
    org_row_id: DbId | None = None
    user_id: uuid.UUID | None = None
    employee_code: EmployeeCode | None = None


class RiskAssignmentIn(_AssignmentFields):
    """Ручное назначение: должность контура и (необязательно) сотрудник — строка
    загруженной оргструктуры, учётная запись или табельный код. ФИО не принимается."""

    position_key: PositionKey


class RiskAssignmentPatch(_AssignmentFields):
    """Даты и комментарий; у ручного назначения — и сотрудник. Смена сотрудника на
    должности: закрыть назначение (ended_on) и создать новое."""


class RiskCandidateOut(BaseModel):
    """Предложенная должность: похожесть 0…1 (название, слова, аббревиатура)."""

    key: str
    name: str
    department: str | None
    block: str | None
    score: float


class RiskUnmatchedGroupOut(BaseModel):
    """Несопоставленный текст (без скобок, ФИО маскированы) и где он встречается:
    risks — коды рисков (владелец/контроль), rules — номера правил («кто реагирует»).
    ambiguous — несколько должностей с таким названием. id — идентификатор группы (хэш
    исходного текста) для POST /linking/match; has_person_name — в исходном тексте ФИО
    (исправьте текст в книге/карточке)."""

    text: str
    id: str
    has_person_name: bool
    risks: list[str]
    rules: list[int]
    ambiguous: bool
    candidates: list[RiskCandidateOut]


class RiskProcessGapOut(BaseModel):
    number: str
    risks: list[str]


class RiskEntityCandidateOut(BaseModel):
    id: int
    name: str
    score: float


class RiskUnmatchedEntityOut(BaseModel):
    """Текст «Объект (юрлицо)» записей комитета без юрлица; id и has_person_name —
    как у RiskUnmatchedGroupOut."""

    text: str
    id: str
    has_person_name: bool
    records: list[str]
    risks: list[str]
    candidates: list[RiskEntityCandidateOut]


class RiskReferencesOut(BaseModel):
    """Ссылки колонки V книги: упоминания (с повторами) и связи по кодам; process_gaps —
    номера процессов вне перечня («разрыв»)."""

    mentions: int
    vnd_mentions: int
    process_mentions: int
    codes: int
    vnd_links: int
    vnd_codes: int
    process_links: int
    process_codes: int
    process_gaps: list[str]


class RiskLinkingSummaryOut(BaseModel):
    risks: int  # неудалённых
    owners_linked: int  # с должностью владельца
    owners_vacant: int  # из них должность без действующего назначения
    rules: int  # правил реагирования активной версии
    rules_linked: int  # с должностями «кто реагирует»
    unmatched: RiskUnmatchedCounts
    references: RiskReferencesOut


class RiskLinkingReportOut(BaseModel):
    """Отчёт досопоставления: что не сопоставлено и кандидаты. external — тексты,
    отмеченные как «внешняя роль» (не должность из оргструктуры)."""

    summary: RiskLinkingSummaryOut
    owners: list[RiskUnmatchedGroupOut]
    controls: list[RiskUnmatchedGroupOut]
    responders: list[RiskUnmatchedGroupOut]
    external: list[RiskUnmatchedGroupOut]
    processes: list[RiskProcessGapOut]
    legal_entities: list[RiskUnmatchedEntityOut]


class _MatchSource(BaseModel):
    """Что сопоставляется: группа отчёта (group_id — к исходному тексту, даже если в
    отчёте он маскирован) или введённый текст (без ФИО) — ровно одно из двух."""

    text: str | None = Field(default=None, min_length=1, max_length=500, description=NO_FIO)
    group_id: GroupId | None = None

    @model_validator(mode="after")
    def _source(self) -> "_MatchSource":
        if (self.text is None) == (self.group_id is None):
            raise ValueError("Укажите группу отчёта (group_id) или текст (text)")
        return self


class RiskMatchPositionIn(_MatchSource):
    """Массовое сопоставление: группа отчёта или текст -> должность последней оргструктуры
    контура или, при external=true, «внешняя роль» (не должность из оргструктуры).
    Применяется ко всем рискам и правилам реагирования с этим текстом и к будущим
    загрузкам; ручной выбор в карточке не меняется."""

    position_key: PositionKey | None = None
    external: bool = False

    @model_validator(mode="after")
    def _target(self) -> "RiskMatchPositionIn":
        if (self.position_key is None) != self.external:
            raise ValueError("Укажите должность (position_key) или external=true")
        return self


class RiskMatchEntityIn(_MatchSource):
    legal_entity_id: DbId


class RiskAliasOut(BaseModel):
    """Запись журнала досопоставления: текст -> должность / внешняя роль / юрлицо."""

    id: int
    kind: Literal["position", "legal_entity"]
    group_id: str  # как id группы отчёта досопоставления
    text: str  # ФИО маскированы
    position_key: str | None
    position_name: str | None
    external: bool
    legal_entity_id: int | None
    legal_entity_name: str | None
    created_at: datetime


class RiskRelinkResultOut(RiskRelinkOut):
    """Результат досопоставления: сопоставлено однозначно; moved — связи, переведённые
    с прежней должности при повторном сопоставлении того же текста."""

    moved: int = 0
    alias: RiskAliasOut | None = None
    journal_entries: int = 0


class RiskProcessesIn(BaseModel):
    """Процессы риска (список заменяет текущий): номера «№ БП»; номер вне перечня —
    связь «разрыв»."""

    numbers: list[ProcessNumber] = Field(max_length=LINK_LIST_MAX)


class RiskVndLinksIn(BaseModel):
    vnd_ids: list[DbId] = Field(max_length=LINK_LIST_MAX)


class RiskLegalEntityLinksIn(BaseModel):
    """Применимость к юрлицам — только исключения; пустой список — все юрлица."""

    legal_entity_ids: list[DbId] = Field(max_length=LINK_LIST_MAX)


class RiskRulePositionsIn(BaseModel):
    position_keys: list[PositionKey] = Field(max_length=50)


class RiskBriefOut(BaseModel):
    """Риск в панели процесса и срезах: оценка, владелец-должность (без сотрудника)."""

    code: str
    name: str
    priority_code: str | None
    score: int | None
    zone_code: str | None
    zone_name: str | None
    zone_color: str | None
    owner_text: str | None
    owner_position: RiskPositionRefOut | None
    owner_vacant: bool
    process_numbers: list[str]


class RiskZoneCountsOut(BaseModel):
    green: int
    yellow: int
    orange: int
    red: int
    none: int  # без оценки / без зоны


class RiskProfileOut(BaseModel):
    """Профиль риска: число рисков по зонам, средний и максимальный балл, владельцы
    без назначения."""

    total: int
    zones: RiskZoneCountsOut
    avg_score: float | None
    max_score: int | None
    vacant_owners: int


class RiskProcessPanelOut(BaseModel):
    """Панель процесса: риски (descendants — с подпроцессами), профиль, топ-5 по баллу.
    status gap — номера нет в перечне процессов контура."""

    number: str
    name: str | None
    in_list: bool
    status: Literal["linked", "gap"]
    descendants: bool
    profile: RiskProfileOut
    top: list[RiskBriefOut]
    risks: list[RiskBriefOut]


class RiskProcessProfileOut(RiskProfileOut):
    """Профиль процесса в дереве: риски процесса и подпроцессов (агрегация вверх),
    direct_risks — связанных непосредственно с этим номером."""

    number: str
    name: str | None
    parent_number: str | None
    depth: int
    in_list: bool
    status: Literal["linked", "gap"]
    direct_risks: int


class RiskSliceNodeOut(RiskProfileOut):
    name: str
    risk_codes: list[str]


class RiskSlicePositionOut(RiskSliceNodeOut):
    key: str
    vacant: bool


class RiskSliceGroupOut(RiskSliceNodeOut):
    positions: list[RiskSlicePositionOut]


class RiskSliceTopOut(RiskSliceNodeOut):
    children: list[RiskSliceGroupOut]


class RiskPositionRiskOut(BaseModel):
    """Риск должности (спринт 27): роли должности в риске — владелец, контроль, ответственный
    за мероприятие; текущая оценка и число открытых мероприятий риска. Без ФИО."""

    risk_id: int
    code: str
    name: str
    zone: str | None  # код зоны текущей оценки
    zone_name: str | None
    score: int | None
    roles: list[Literal["owner", "control", "action"]]
    actions_open: int


class RiskSlicesOut(BaseModel):
    """Срез по подразделениям: tree=org — департамент → блок → должность, summary —
    бизнес-юнит → подразделение → должность; риск в узле считается один раз."""

    role: Literal["owner", "control"]
    tree: Literal["org", "summary"]
    total: RiskSliceNodeOut
    without_position: RiskSliceNodeOut
    nodes: list[RiskSliceTopOut]


class RiskVndOut(BaseModel):
    """ВНД: код, статус, процесс (process_status gap — номера нет в перечне),
    связанные риски. responsible_text — без скобок, ФИО маскированы."""

    id: int
    source_key: str
    code: str | None
    name: str
    status: VndStatus
    process_number: str | None
    process_name: str | None
    process_status: Literal["linked", "gap"] | None
    plan_no: int | None
    purpose: str | None
    responsible_text: str | None
    priority: str | None
    risk_codes: list[str]
    created_at: datetime
    updated_at: datetime


class _VndFields(BaseModel):
    code: str | None = Field(default=None, max_length=50)
    process_number: ProcessNumber | None = None
    purpose: RiskText | None = None
    responsible_text: str | None = Field(default=None, max_length=500, description=NO_FIO)
    priority: str | None = Field(default=None, max_length=50)


class RiskVndIn(_VndFields):
    name: str = Field(min_length=1, max_length=2000)
    status: VndStatus = "draft"


class RiskVndPatch(_VndFields):
    name: str | None = Field(default=None, min_length=1, max_length=2000)
    status: VndStatus | None = None


class RiskLegalEntityFullOut(RiskLegalEntityOut):
    objects: int  # объектов юрлица


class RiskLegalEntityIn(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    sort: int | None = Field(default=None, ge=0, le=10000)
    coefficient: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=6)
    is_active: bool = True


class RiskLegalEntityPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=300)
    sort: int | None = Field(default=None, ge=0, le=10000)
    coefficient: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=6)
    is_active: bool | None = None


class RiskObjectOut(BaseModel):
    """Объект юрлица: адрес, тип фонда (apartments — апартаменты, mkd — МКД), площадь
    МОП, м²."""

    id: int
    name: str
    legal_entity_id: int | None
    legal_entity_name: str | None
    address: str | None
    fund_type: FundType | None
    mop_area: Num | None
    sort: int
    is_active: bool
    created_at: datetime
    updated_at: datetime


class _ObjectFields(BaseModel):
    legal_entity_id: DbId | None = None
    address: str | None = Field(default=None, max_length=1000)
    fund_type: FundType | None = None
    mop_area: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)


class RiskObjectIn(_ObjectFields):
    name: str = Field(min_length=1, max_length=300)
    sort: int = Field(default=0, ge=0, le=10000)
    is_active: bool = True


class RiskObjectPatch(_ObjectFields):
    name: str | None = Field(default=None, min_length=1, max_length=300)
    sort: int | None = Field(default=None, ge=0, le=10000)
    is_active: bool | None = None


# ---------- мероприятия и контроль исполнения (спринт 20) ----------

ActionStatus = Literal["unassigned", "planned", "in_progress", "done", "confirmed", "cancelled"]
ActionOrigin = Literal["registry_q", "committee", "dev_plan", "manual"]
ActionEffect = Literal["probability", "consequence", "both"]
ActionTypeKind = Literal[
    "preventive", "transfer_insurance", "transfer_contract", "vnd", "committee", "response"
]
PlanGap = Literal["no_plan", "no_budget", "no_escalation"]
ActionCodeIn = Annotated[str, Field(pattern=r"^[MmМм]-\d{1,6}$", max_length=10)]
ActionName = Annotated[str, Field(min_length=1, max_length=2000)]
ActionText = Annotated[str, Field(max_length=5000)]
Comment = Annotated[str, Field(max_length=2000)]
# бюджет — конечное число до 15 значащих цифр (точность числа Excel), 2 знака после запятой
ActionBudget = Annotated[Decimal, Field(ge=0, max_digits=15, decimal_places=2, allow_inf_nan=False)]
ACTIONS_BULK_MAX = 200
MERGE_MAX = 50
FREE_TEXT = "Свободный текст без ФИО (ФИО — 422)"


class RiskActionTypeOut(BaseModel):
    """Тип мероприятия — значение справочника action_types; kind — смысл по названию."""

    id: int
    name: str
    kind: ActionTypeKind | None


class RiskActionRiskOut(BaseModel):
    code: str
    name: str
    zone_code: str | None
    owner_position_key: str | None


class RiskActionEntityOut(BaseModel):
    id: int
    name: str


class RiskEvidenceOut(BaseModel):
    """Доказательство: файл (скачивание — GET …/evidence/{id}) или ссылка. Имя файла —
    как загружено, ФИО маскированы."""

    id: int
    kind: Literal["file", "link"]
    file_name: str | None
    content_type: str | None
    size_bytes: int | None
    url: str | None
    title: str | None
    uploaded_at: datetime
    uploaded_by: str | None  # логин


class RiskConfirmationOut(BaseModel):
    """Подтверждение контролем: должность контроля риска, когда, комментарий."""

    position_key: str | None
    position: RiskPositionRefOut | None
    confirmed_at: datetime
    comment: str | None


class RiskActionOut(BaseModel):
    """Мероприятие M-NNNN (FR-A-01): тип, эффект, риски (зона — текущая), ответственный и
    соисполнители — должности (без сотрудников), юрлица (пусто — по применимости рисков),
    сроки, бюджет (₽), эскалация на ГД, результат и доказательства, подтверждение.
    overdue — вычисляемая просрочка (срок прошёл, статус не «Выполнено», «Подтверждено»,
    «Отменено»); transfers — число переносов срока, frequent_transfers — с третьего.
    requires_confirmation — подтверждение контролем обязательно (оранжевая/красная зона
    или настройка зоны). merged_into — код меры-приёмника у слитой меры."""

    id: int
    code: str
    name: str
    purpose: str | None
    action_type: RiskActionTypeOut | None
    effect: ActionEffect | None
    status: ActionStatus
    status_label: str
    origin: ActionOrigin
    risks: list[RiskActionRiskOut]
    zone_code: str | None
    responsible_position_key: str | None
    responsible_position: RiskPositionRefOut | None
    responsible_text: str | None  # текст из книги: без скобок, ФИО маскированы
    co_executors: list[RiskPositionRefOut]
    legal_entities: list[RiskActionEntityOut]
    due_plan: date | None
    due_fact: date | None
    overdue: bool
    overdue_days: int
    transfers: int
    frequent_transfers: bool
    budget: Num | None
    escalation: bool
    result_comment: str | None
    evidence: list[RiskEvidenceOut]
    requires_confirmation: bool
    confirmation: RiskConfirmationOut | None
    cancel_reason: str | None
    priority: str | None
    committee_record_code: str | None
    vnd_id: int | None
    merged_into: str | None
    merged_at: datetime | None
    created_at: datetime
    updated_at: datetime


class RiskDueChangeOut(BaseModel):
    number: int  # порядковый номер переноса
    old_due: date | None
    new_due: date
    reason: str
    changed_at: datetime
    changed_by: str | None  # логин


class RiskActionCardOut(RiskActionOut):
    """Карточка: история переносов, должности контроля рисков (для подтверждения),
    допустимые переходы статуса, слитые в эту меру."""

    due_changes: list[RiskDueChangeOut]
    control_position_keys: list[str]
    control_positions: list[RiskPositionRefOut]
    allowed_transitions: list[ActionStatus]
    merged_from: list[str]


class RiskActionMetricsOut(BaseModel):
    """Показатели реестра исполнения по отфильтрованному набору (FR-A-10):
    доля выполненных в срок (среди выполненных со сроком и фактом, 0…1), просрочено,
    без ответственного (кроме отменённых), среднее число переносов."""

    total: int
    on_time_share: float | None
    overdue: int
    without_responsible: int
    avg_transfers: float | None


class RiskActionListOut(BaseModel):
    total: int  # после фильтров, до пагинации
    metrics: RiskActionMetricsOut
    items: list[RiskActionOut]


class _ActionFields(BaseModel):
    purpose: ActionText | None = Field(default=None, description=FREE_TEXT)
    action_type_id: DbId | None = None
    effect: ActionEffect | None = None
    responsible_position_key: PositionKey | None = None
    co_executor_keys: list[PositionKey] | None = Field(default=None, max_length=50)
    legal_entity_ids: list[DbId] | None = Field(default=None, max_length=50)
    budget: ActionBudget | None = None
    escalation: bool | None = None
    priority: str | None = Field(default=None, max_length=50)


class RiskActionIn(_ActionFields):
    """Новое мероприятие (происхождение «ручной ввод»): риски обязательны; ответственный
    и срок — статус «Запланировано», иначе «Не назначено»."""

    name: ActionName = Field(description=FREE_TEXT)
    risk_codes: list[RiskCode] = Field(min_length=1, max_length=100)
    due_plan: date | None = None


class RiskActionPatch(_ActionFields):
    """Правка полей. Назначенный срок меняется только переносом (…/reschedule);
    фактический срок — у выполненных. risk_codes заменяет связи с рисками."""

    name: ActionName | None = Field(default=None, description=FREE_TEXT)
    risk_codes: list[RiskCode] | None = Field(default=None, min_length=1, max_length=100)
    due_plan: date | None = None
    due_fact: date | None = None
    result_comment: ActionText | None = Field(default=None, description=FREE_TEXT)


class RiskActionStatusIn(BaseModel):
    """Перевод статуса. Отменено — reason обязателен; возврат в «В работе» из
    «Выполнено»/«Подтверждено» — comment обязателен; «Подтверждено» —
    control_position_key (должность контроля риска; для оранжевой/красной зоны и по
    настройке зоны — обязательно, иначе 422); «Выполнено» — due_fact (по умолчанию
    сегодня), нужен результат (доказательство или комментарий результата)."""

    status: ActionStatus
    reason: Reason | None = Field(default=None, description=FREE_TEXT)
    comment: Comment | None = Field(default=None, description=FREE_TEXT)
    control_position_key: PositionKey | None = None
    due_fact: date | None = None


class RiskRescheduleIn(BaseModel):
    """Перенос срока (FR-A-05): только с причиной."""

    due_plan: date
    reason: Reason = Field(description=FREE_TEXT)


class RiskActionBulkIn(BaseModel):
    """Массовое назначение (≤ 200, одна транзакция): ответственный и/или срок. Смена уже
    назначенного срока — перенос: нужна reason."""

    codes: list[ActionCodeIn] = Field(min_length=1, max_length=ACTIONS_BULK_MAX)
    responsible_position_key: PositionKey | None = None
    due_plan: date | None = None
    reason: Reason | None = Field(default=None, description=FREE_TEXT)


class RiskActionBulkOut(BaseModel):
    actions: int
    changed: int
    planned: int  # в статусе «Запланировано» после операции
    journal_entries: int


class RiskActionMergeIn(BaseModel):
    """Слияние дублей: источники помечаются слитыми, их связи с рисками и юрлица
    переходят к приёмнику."""

    target_code: ActionCodeIn
    source_codes: list[ActionCodeIn] = Field(min_length=1, max_length=MERGE_MAX)


class RiskUnassignedGroupOut(BaseModel):
    """Группа «Неназначенных» по должности владельца риска (owner_position_key пусто —
    у риска не указана должность владельца)."""

    owner_position_key: str | None
    owner_position: RiskPositionRefOut | None
    label: str
    risks: list[str]
    count: int
    actions: list[RiskActionOut]


class RiskEvidenceLinkIn(BaseModel):
    url: str = Field(min_length=8, max_length=2000, description="http(s)-ссылка")
    title: str | None = Field(default=None, max_length=300, description=FREE_TEXT)


class RiskTaskOut(BaseModel):
    """Задача владельцу риска (FR-A-07): «Переоценить риск» после подтверждения всех
    мероприятий; закрывается переоценкой риска или вручную."""

    id: int
    kind: Literal["reassess"]
    title: str
    risk_code: str | None
    risk_name: str | None
    position_key: str | None
    position: RiskPositionRefOut | None
    status: Literal["open", "done", "cancelled"]
    note: str | None
    created_at: datetime
    closed_at: datetime | None


class RiskTaskPatch(BaseModel):
    status: Literal["done", "cancelled"]
    note: Comment | None = Field(default=None, description=FREE_TEXT)


class RiskMyRiskOut(BaseModel):
    code: str
    name: str
    zone_code: str | None
    owner_position_key: str | None
    no_plan: bool
    plan_gaps: list[PlanGap]
    actions: int
    actions_overdue: int


class RiskMyPendingOut(BaseModel):
    reassess: list[RiskTaskOut]
    unassigned: list[RiskActionOut]  # «Не назначено» у моих рисков
    confirmations: list[RiskActionOut]  # «Выполнено», где я — контроль риска


class RiskMyCountsOut(BaseModel):
    actions: int
    overdue: int
    risks: int
    reassess: int
    unassigned: int
    confirmations: int


class RiskMyTasksOut(BaseModel):
    """«Мои задачи» (FR-A-08) по должностям пользователя (назначения с учётной записью).
    scope=all — назначений нет (до ролевой модели — администратор видит всё)."""

    scope: Literal["all", "positions"]
    position_keys: list[str]
    positions: list[RiskPositionRefOut]
    actions: list[RiskActionOut]  # мои незакрытые (ответственный или соисполнитель)
    risks: list[RiskMyRiskOut]  # где моя должность — владелец
    pending: RiskMyPendingOut
    counts: RiskMyCountsOut


class RiskNotificationOut(BaseModel):
    """Уведомление ленты: дайджест или напоминание; position_key — адресат-должность
    (пусто — весь контур); deliveries — отметки каналов доставки ({"in_app": {...}})."""

    id: int
    kind: Literal["digest", "reminder"]
    title: str
    body: str
    position_key: str | None
    payload: dict[str, Any]
    deliveries: dict[str, Any]
    read: bool
    read_at: datetime | None
    created_at: datetime
    updated_at: datetime


class RiskNotificationFeedOut(BaseModel):
    unread: int
    items: list[RiskNotificationOut]


class RiskNotificationRunIn(BaseModel):
    """digest=true — сформировать (обновить) дайджест недели; false — только напоминания."""

    digest: bool = True


class RiskDigestSummaryOut(BaseModel):
    key: str  # «digest:2026-W42»
    created: bool  # false — обновлён дайджест недели
    overdue: int
    due_soon: int
    awaiting_confirmation: int


class RiskNotificationRunOut(BaseModel):
    on: date
    digest: RiskDigestSummaryOut | None
    reminders_created: int
    reminders: list[str]  # коды мероприятий


class RiskNotificationSettingsOut(BaseModel):
    """Настройки контура: напоминание за N дней до срока, день недели дайджеста
    (1 — понедельник … 7 — воскресенье), включённые каналы (сейчас — только in_app)."""

    reminder_days: int
    digest_weekday: int
    channels: list[str]
    updated_at: datetime | None


class RiskNotificationSettingsIn(BaseModel):
    reminder_days: int | None = Field(default=None, ge=1, le=60)
    digest_weekday: int | None = Field(default=None, ge=1, le=7)


class RiskMarkedOut(BaseModel):
    marked: int


class RiskDraftActionOut(BaseModel):
    code: str
    name: str
    status: ActionStatus
    due_plan: date | None
    due_fact: date | None


class RiskMonthlyDraftOut(BaseModel):
    """Черновик «Результат за месяц» (FR-A-11) из статусов мероприятий записи и её риска;
    не сохраняется — владелец правит текст и сохраняет PATCH /committee/records/{code}
    (monthly_result). current — сохранённый текст."""

    code: str
    draft: str
    current: str | None
    done: list[RiskDraftActionOut]
    overdue: list[RiskDraftActionOut]
    other: dict[str, int]  # статус -> число остальных мероприятий
    on: date


# ---------- срезы и аналитика (спринт 21, FR-S-01…07, FR-E-09) ----------

SliceMode = Literal["current", "target", "snapshot"]
SliceDim = Literal[
    "category", "source", "zone", "priority", "consequence", "owner", "subdivision",
    "legal_entity", "process", "status", "action_origin", "flag", "actions", "version",
    "snapshot",
]  # fmt: skip
SliceCell = Annotated[
    str, Field(max_length=100, description="«измерение:значение» (ключ — id, код или хэш)")
]


class RiskSliceZoneOut(BaseModel):
    code: str
    name: str
    color: str | None


class RiskSliceSnapshotOut(BaseModel):
    id: int
    snapshot_date: date
    kind: SnapshotKind
    version_number: str | None


class _SliceHead(BaseModel):
    """Режим среза, снимки (режим «снимок»), версия методологии и её зоны (названия и цвета
    зон для легенды). current_fields — в режиме «снимок» показатели, измерения и фильтры
    ответа, взятые на сегодня, а не из снимка (overdue_actions, no_plan, open_flags,
    risks_with_flags, open_questions, execution; измерения subdivision, action_origin, flag,
    actions; фильтры flag, has_flags, no_plan, owner_subdivision_id); иначе пусто."""

    mode: SliceMode
    snapshots: list[RiskSliceSnapshotOut]
    version_number: str
    zones: list[RiskSliceZoneOut]
    current_fields: list[str]


class RiskDrillOut(BaseModel):
    """Переход к списку: cell — ограничения для GET /risk/analytics/risks (вместе с режимом,
    снимками и фильтрами среза); registry — параметры GET /risk/risks, которые заменяют
    одноимённые параметры среза (None — фильтром реестра не выражается)."""

    cell: list[str]
    registry: dict[str, list[str]] | None


class RiskHeatCellOut(RiskDrillOut):
    code: str
    level: int
    probability_code: str
    zone_code: str | None  # зона ячейки по карте версии
    zone_name: str | None
    zone_color: str | None
    count: int
    risk_codes: list[str]


class RiskHeatProbabilityOut(BaseModel):
    code: str
    rank: int
    definition: str | None


class RiskHeatLevelOut(BaseModel):
    level: int
    name: str | None


class RiskHeatmapOut(_SliceHead):
    """Тепловая карта 5×5 (FR-S-01): ячейки по уровням сверху вниз (1…5, как лист 2 книги
    v3) и вероятности (A…E); outside — риски без оценки или с кодом вне сетки."""

    total: int
    outside: int
    probabilities: list[RiskHeatProbabilityOut]
    levels: list[RiskHeatLevelOut]
    cells: list[RiskHeatCellOut]


class RiskMeasuresOut(BaseModel):
    """Значения ячейки сводной: число рисков, средний (ROUND(…;1)) и максимальный балл,
    число в оранжевой и красной зоне, просроченных мероприятий (мера — один раз)."""

    count: int
    avg_score: float | None
    max_score: int | None
    orange: int
    red: int
    overdue_actions: int


class RiskPivotAxisOut(BaseModel):
    key: str  # «none» — пустое значение, «__total__» — единственная колонка «Всего»
    label: str


class RiskPivotCellOut(RiskMeasuresOut, RiskDrillOut):
    row: str
    col: str


class RiskPivotTotalOut(RiskMeasuresOut, RiskDrillOut):
    key: str


class RiskPivotGrandOut(RiskMeasuresOut, RiskDrillOut):
    pass


class RiskPivotOut(_SliceHead):
    """Сводная «строки × колонки» (FR-S-02): ячейки только непустые; итоги строк, колонок и
    общий — риск один раз (измерение с несколькими значениями — типы последствий, юрлица,
    процессы, флаги, происхождение мер — даёт риск в нескольких ячейках)."""

    rows_dim: SliceDim
    cols_dim: SliceDim | None
    rows: list[RiskPivotAxisOut]
    cols: list[RiskPivotAxisOut]
    cells: list[RiskPivotCellOut]
    row_totals: list[RiskPivotTotalOut]
    col_totals: list[RiskPivotTotalOut]
    total: RiskPivotGrandOut


class RiskSliceItemOut(BaseModel):
    """Риск среза: оценка по режиму (текущая / целевая / снимка), владелец — должность или
    текст без ФИО. applies — применимость к юрлицам: all (без отметок) или explicit."""

    id: str
    code: str
    name: str
    snapshot_id: int | None
    snapshot_date: date | None
    category: str | None
    source: str | None
    status: str | None
    owner: str | None
    owner_position_key: str | None
    priority_code: str | None
    score: int | None
    zone_code: str | None
    zone_name: str | None
    zone_color: str | None
    overdue_actions: int
    applies: Literal["all", "explicit"]


class RiskSliceListOut(_SliceHead):
    total: int
    items: list[RiskSliceItemOut]


class RiskOwnerShareOut(RiskDrillOut):
    """Концентрация владельцев: должность (key «p:<хэш ключа должности>», position_key —
    ключ должности) или текст владельца без ФИО (key «t:<хэш>»), число рисков и доля (0…1)."""

    key: str
    label: str
    position_key: str | None
    count: int
    share: float


class RiskExecutionMonthOut(BaseModel):
    """Исполнение мероприятий за месяц: выполнено (факт в месяце), подтверждено контролем,
    просрочено (срок в месяце, не выполнено в срок)."""

    month: str
    done: int
    confirmed: int
    overdue: int


class RiskDashboardOut(_SliceHead):
    """Дашборд (FR-S-03): всего и по зонам, без плана, просроченные мероприятия, флаги и
    вопросы калибровки, топ-10 по баллу, концентрация владельцев, исполнение за 12 мес."""

    total: int
    by_zone: RiskZoneCountsOut
    no_plan: int
    no_plan_drill: RiskDrillOut
    overdue_actions: int
    risks_with_flags: int
    open_flags: int
    open_questions: int
    top: list[RiskSliceItemOut]
    owners: list[RiskOwnerShareOut]
    execution: list[RiskExecutionMonthOut]


class RiskCompareSnapshotOut(BaseModel):
    id: int
    snapshot_date: date
    kind: SnapshotKind
    version_number: str | None
    risks: int


class RiskCompareEvalOut(BaseModel):
    priority_code: str | None
    score: int | None
    zone_code: str | None


class RiskCompareRowOut(BaseModel):
    code: str
    name: str | None
    a: RiskCompareEvalOut | None
    b: RiskCompareEvalOut | None
    score_delta: int | None
    change: str  # новый | исключён | зона выше | зона ниже | оценка изменена


class RiskTransitionOut(BaseModel):
    from_zone: ZoneCode
    to_zone: ZoneCode
    count: int
    risk_codes: list[str]


class RiskSnapshotCompareOut(BaseModel):
    """Сравнение снимков (FR-S-04): матрица переходов зон 4×4 (16 элементов, риски с зоной в
    обоих снимках), новые, исключённые, изменившие оценку; снимок с самим собой — пусто."""

    a: RiskCompareSnapshotOut
    b: RiskCompareSnapshotOut
    zones: list[ZoneCode]
    transitions: list[RiskTransitionOut]
    new: list[RiskCompareRowOut]
    closed: list[RiskCompareRowOut]
    changes: list[RiskCompareRowOut]
    unchanged: int


class RiskProfileEntityOut(BaseModel):
    id: int
    name: str
    is_active: bool


class RiskProfileObjectOut(BaseModel):
    id: int
    name: str
    address: str | None
    fund_type: FundType | None
    mop_area: Num | None
    legal_entity_id: int | None
    is_active: bool


class RiskProfileActionsOut(BaseModel):
    """Исполнение мероприятий по юрлицу (юрлица меры — отмеченные, без отметок — по
    применимости её рисков): всего, по статусам, просрочено, показатели реестра."""

    total: int
    by_status: dict[str, int]
    overdue: int
    metrics: RiskActionMetricsOut | None


class _ProfileBody(BaseModel):
    total: int
    excluded: int  # рисков контура, не применимых к юрлицу
    zones: RiskZoneCountsOut
    avg_score: float | None
    max_score: int | None
    orange: int
    red: int
    risks: list[RiskSliceItemOut]
    actions: RiskProfileActionsOut
    registry: dict[str, list[str]] | None  # реестр с фильтром по юрлицу


class RiskLegalEntityProfileOut(_ProfileBody):
    """Профиль юрлица (FR-S-05): применимые риски — без отметок применимости (для всех) и
    отмеченные этим юрлицом; их зоны и исполнение мероприятий."""

    legal_entity: RiskProfileEntityOut
    objects: list[RiskProfileObjectOut]


class RiskObjectProfileOut(_ProfileBody):
    """Профиль объекта — профиль его юрлица (без юрлица — риски и меры «для всех»)."""

    object: RiskProfileObjectOut
    legal_entity: RiskProfileEntityOut | None


class RiskProcessRiskJson(BaseModel):
    code: str
    name: str
    category: str | None
    source: str | None
    status: str | None
    priority_code: str | None
    score: int | None
    zone_code: str | None
    zone_name: str | None
    owner_position_key: str | None
    owner_position_name: str | None
    owner_vacant: bool


class RiskProcessProfileJson(BaseModel):
    total: int  # риски процесса и подпроцессов, каждый один раз
    zones: RiskZoneCountsOut
    avg_score: float | None
    max_score: int | None


class RiskProcessJson(BaseModel):
    number: str
    name: str | None
    parent_number: str | None
    depth: int
    status: Literal["linked", "gap"]  # gap — номер есть в связях рисков, нет в перечне
    profile: RiskProcessProfileJson
    risks: list[RiskProcessRiskJson]  # связанные непосредственно с этим номером


class RiskProcessesJsonOut(BaseModel):
    """«Риски по процессам» для витрины бизнес-архитектуры (FR-E-09), схема
    risk-processes/1: процессы перечня по порядку и номера-разрывы; текущая оценка рисков;
    владелец — должность без сотрудника."""

    schema_version: Literal["risk-processes/1"]
    contour: str
    generated_on: date
    methodology_version: str
    zones: list[RiskSliceZoneOut]
    processes: list[RiskProcessJson]
