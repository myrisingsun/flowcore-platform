import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    StrictInt,
    field_validator,
    model_validator,
)

from app.domain.maturity import IT_MAX_LEVEL, IT_MIN_LEVEL

# Числа с фиксированной точностью отдаём JSON-числом, а не строкой.
Num = Annotated[Decimal, PlainSerializer(float, return_type=float, when_used="json")]
CalcType = Literal["fixed", "driver"]
NormStatusT = Literal["fixed", "input", "from_fact", "undefined"]


class ReportNew(BaseModel):
    key: str
    name: str
    department: str
    fact: int


class ReportMissing(BaseModel):
    key: str
    name: str
    fact_prev: int


class ReportChanged(BaseModel):
    key: str
    name: str
    old: int
    new: int


class RiskUnmatchedCounts(BaseModel):
    """Несопоставленное после досопоставления: рисков (владелец, контроль), правил
    реагирования, процессов-разрывов, записей комитета без юрлица."""

    owners: int
    controls: int
    responders: int
    processes: int
    legal_entities: int


class RiskRelinkOut(BaseModel):
    """Досопоставление модуля рисков (S19): сколько записей сопоставлено однозначно."""

    owners: int  # рисков получили должность владельца
    controls: int  # рисков получили должности контроля
    rules: int  # правил реагирования с изменёнными автосвязями
    legal_entities: int  # записей комитета получили юрлицо
    process_gaps: list[str]  # номера процессов вне перечня («разрыв»)
    unmatched: RiskUnmatchedCounts


class OrgAssignmentsSync(BaseModel):
    """Назначения на должности по загрузке оргструктуры (без сотрудников)."""

    opened: int
    closed: int
    kept: int
    vacancies: int  # строк без сотрудника / «вакансия»


class OrgRiskLinking(BaseModel):
    assignments: OrgAssignmentsSync
    relink: RiskRelinkOut


class OrgReport(BaseModel):
    new: list[ReportNew] = []
    missing: list[ReportMissing] = []
    changed: list[ReportChanged] = []
    unchanged: int = 0
    # строк, где «Почта» не похожа на почту (сохранены без почты); значения не отдаются
    invalid_emails: int = 0
    # матричное подчинение (спринт 30): число связей и номера строк Excel по видам проблем;
    # текст ячеек не отдаётся — в ячейку могут вписать ФИО
    matrix_links: int = 0
    matrix_not_found: list[int] = []
    matrix_self: list[int] = []
    matrix_conflicts: list[int] = []
    matrix_ambiguous: list[int] = []
    # только контур модуля рисков (mc)
    risk_linking: OrgRiskLinking | None = None


class OrgImportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    file_name: str
    structure_date: date | None
    rows_count: int
    report: OrgReport


class FmImportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    file_name: str
    rows_count: int
    matched: int
    unmatched: int
    links_total: int = 0
    links_owner: int = 0
    links_participant: int = 0
    unmatched_processes: list[str] = []


class ProcessRef(BaseModel):
    number: str
    name: str


class ProcessChanged(ProcessRef):
    fields: list[str]


class ProcessRowError(BaseModel):
    row: int
    number: str | None  # только корректный № БП, иначе null
    error: str


class ProcessCellWarning(BaseModel):
    """Ошибка в ячейке (спринт 33): значение поля процесса не изменено. Без значения ячейки.
    Исключение — повтор кода по схеме в файле (map_code, спринт 34, ADR-24): значение принято,
    в тексте — номер процесса с тем же кодом."""

    row: int  # строка листа Excel
    number: str
    field: str  # код поля: kind, business_unit, map_code, duration_value, duration_unit
    error: str


class ProcessFieldCodes(BaseModel):
    number: str
    fields: list[str]


class FlowRowError(BaseModel):
    """Ошибка строки листа «Входы и выходы»: код без значений ячеек. Коды:
    name_too_long, text_too_long, note_too_long, bad_number, number_not_text (номер процесса
    введён числом с дробной частью, а не текстом), no_process_end, number_and_text, self_loop,
    type_end, ancestor_end, duplicate, two_triggers, trigger_without_target, too_many,
    too_many_total (строк передач больше 5000), bad_trigger_value, bad_header (у листа
    с названием «Входы и выходы» не распознана шапка), bad_conditions (спринт 39: в столбце
    «Условия» ошибка записи, неизвестное условие или значение, больше 200 значений). Спринт 43
    (ADR-33): no_recipient («Нет ни получателя, ни названия выхода»), pair_mixed («У связи уже
    есть выходы — уберите строку без названия»: безымянная строка «процесс → процесс» в паре
    со строками с названием), too_many_outputs (больше 100 выходов у процесса),
    too_many_outputs_total (больше 5000 выходов в листе — в контуре); duplicate — и повтор
    строки выхода; trigger_without_target — и отметка в строке выхода."""

    row: int  # строка листа Excel
    code: str


class FlowRowWarning(BaseModel):
    """Предупреждение строки листа: flow_break — номера (number) нет в перечне, связь
    сохранена «разрывом» (у строки выхода — выход сохранён у этого номера, ADR-33);
    unknown_id — «Код связи» не найден в контуре или повторяется."""

    row: int
    code: str
    number: str | None = None


class FlowRemoved(BaseModel):
    id: int
    source_number: str | None
    target_number: str | None


class OutputRemoved(BaseModel):
    """Выход процесса, удаляемый загрузкой листа (ADR-33): без названия."""

    id: int
    process_number: str


class ProcessFlowsReport(BaseModel):
    """Лист «Входы и выходы» в загрузке перечня (спринт 35, ADR-25): лист заменяет связи
    контура. sheet = false — листа нет, связи не тронуты; applied = false при листе — ошибка
    в строке или шапке (errors): связи не применены, ничего не удалено. Лист заменяет и выходы
    процессов (спринт 43, ADR-33): строка «процесс + название, без получателя» — выход без
    передач. Тексты сопоставляются со справочниками по name_key, не нашлось — записи
    создаются (спринт 45, ADR-35; счётчики artifacts_added / parties_added). Без названий
    связей и выходов, примечаний и внешних сторон."""

    sheet: bool = False
    applied: bool = False
    added: int = 0
    updated: int = 0
    unchanged: int = 0
    removed: int = 0
    breaks: int = 0  # связей с концом вне перечня («разрыв»)
    # связей, у которых столбец «Условия» меняет условия (спринт 39; входят и в updated)
    conditions_changed: int = 0
    outputs_added: int = 0  # новых выходов (ADR-33)
    # сохранивших id выходов, у которых меняется текст названия; с ADR-35 название выхода —
    # написание записи справочника, лист его не меняет: всегда 0 (поле — для совместимости)
    outputs_renamed: int = 0
    outputs_removed: int = 0  # выходов вне листа — удаляются
    outputs_unused: int = 0  # выходов без передач после применения («не используется»)
    # новых записей справочников «Документы и информация» и «Внешние стороны» (ADR-35)
    artifacts_added: int = 0
    parties_added: int = 0
    removed_items: list[FlowRemoved] = []
    removed_outputs: list[OutputRemoved] = []
    errors: list[FlowRowError] = []
    warnings: list[FlowRowWarning] = []


class ControlPointRowError(BaseModel):
    """Ошибка строки листа «Контрольные точки»: код без значений ячеек. Коды: bad_header
    (у листа с этим названием не распознана шапка), number_not_text (номер процесса введён
    числом с дробной частью), bad_number, type_end (номер типа — уровень 1), no_point (нет
    названия точки), name_too_long, no_kind (новой точки нет в справочнике и «Вид» не указан ни
    в одной её строке), bad_kind, point_conflict (у точки в разных строках разные «Вид» или
    «Описание точки»), description_too_long, unknown_position (подпись должности не даёт одну
    должность оргструктуры), duplicate (точка у процесса дважды), note_too_long, too_many
    (больше 50 точек у процесса)."""

    row: int  # строка листа Excel
    code: str


class ControlPointRowWarning(BaseModel):
    """Предупреждение строки листа: point_break — номера (number) нет в перечне, привязка
    сохранена «разрывом»."""

    row: int
    code: str
    number: str | None = None


class ControlPointRemoved(BaseModel):
    process_number: str
    control_point_id: int


class ProcessControlPointsReport(BaseModel):
    """Лист «Контрольные точки» в загрузке перечня (спринт 38, ADR-28): лист заменяет
    привязки точек контура, справочник пополняется (points_created) и обновляется
    (points_updated). sheet = false — листа нет, привязки не тронуты; applied = false при
    листе — ошибка в строке или шапке (errors): привязки и справочник не изменены. Без
    названий, описаний, примечаний и подписей должностей."""

    sheet: bool = False
    applied: bool = False
    added: int = 0
    updated: int = 0
    unchanged: int = 0
    removed: int = 0
    breaks: int = 0  # привязок к номеру вне перечня («разрыв»)
    points_created: int = 0  # новые точки справочника
    # точки справочника, у которых лист меняет «Вид» или «Описание точки»
    points_updated: int = 0
    removed_items: list[ControlPointRemoved] = []
    errors: list[ControlPointRowError] = []
    warnings: list[ControlPointRowWarning] = []


class ConditionRowError(BaseModel):
    """Ошибка строки листа «Условия» (спринт 39, ADR-29): строка пропущена, остальные
    применены. Коды: bad_header (у листа с этим названием не распознана шапка — лист
    не применён), no_condition, no_value, bad_name (в названии «:», «;» или «|»),
    name_too_long (больше 100 символов), description_too_long, too_many_values (у условия
    было бы больше 50 значений). Без значений ячеек."""

    row: int  # строка листа Excel
    code: str


class ConditionRowWarning(BaseModel):
    """Предупреждение столбца «Условия» листа «Бизнес-процессы»: bad_conditions — ошибка
    записи, неизвестное условие или значение (условия процесса number не изменены);
    type_conditions — у типа процессов (уровень 1) условия не ставятся, ячейка пропущена."""

    row: int
    code: str
    number: str | None = None


class ProcessConditionsReport(BaseModel):
    """Условия в загрузке перечня (спринт 39, ADR-29): лист «Условия» только пополняет
    справочник (sheet = false — листа нет), столбец «Условия» листа «Бизнес-процессы» задаёт
    условия процессов (processes_changed; столбца нет — условия сохранены, код conditions
    в kept_columns). Без названий условий, значений и описаний."""

    sheet: bool = False
    conditions_added: int = 0
    values_added: int = 0
    descriptions_filled: int = 0  # пустые описания условий, заполненные листом
    errors: list[ConditionRowError] = []
    processes_changed: int = 0
    warnings: list[ConditionRowWarning] = []


class ProcessStagesChanged(BaseModel):
    """Процесс с новыми этапами: было и стало номерами этапов («2; 4–5»), null — этапов нет."""

    number: str
    old: str | None
    new: str | None


class ProcessStagesReport(BaseModel):
    """Столбец «Этапы» листа «Бизнес-процессы» (спринт 56, ADR-45): processes_changed —
    процессов с новыми этапами (столбца нет — этапы сохранены, код stages в kept_columns),
    changed — какие это процессы, в предпросмотре тоже: номера в файле читаются по текущему
    порядку этапов, и файл, выгруженный до перестановки, назначит другие этапы.
    warnings — этапы процесса number не изменены: bad_stages — ошибка записи, конец раньше
    начала или пересечение; unknown_stage — этапа с таким номером нет; type_stages — у типа
    процессов (уровень 1) этапов не бывает."""

    processes_changed: int = 0
    changed: list[ProcessStagesChanged] = []
    warnings: list[ConditionRowWarning] = []


class ProcessRoleRowError(BaseModel):
    """Ошибка строки листа «Роли»: код без значений ячеек. Коды: bad_header (у листа с этим
    названием не распознана шапка), number_not_text (номер процесса — число или дата),
    bad_number, type_role (номер типа — уровень 1), no_process (процесса нет в карте),
    no_position, unknown_position (такой должности нет в оргструктуре), ambiguous_position
    (подпись подходит к нескольким должностям), no_role, role_not_text (роль — число или дата),
    bad_role, owner_role (владелец задаётся на листе «Бизнес-процессы»), duplicate (та же
    должность в той же роли процесса), too_many (больше 1000 ролей у процесса)."""

    row: int  # строка листа Excel
    code: str


class ProcessRolesChanged(BaseModel):
    """Процесс с новым набором ролей: сколько ролей добавлено и снято."""

    number: str
    added: int
    removed: int


class ProcessRolesReport(BaseModel):
    """Лист «Роли» (спринт 57, ADR-46): заменяет роли процессов карты, процесс без строк
    остаётся без ролей. sheet = false — листа нет, роли не тронуты; applied = false при листе —
    ошибка в строке или шапке (errors), роли не изменены. changed — изменённые процессы,
    в предпросмотре тоже. Без подписей должностей и ФИО."""

    sheet: bool = False
    applied: bool = False
    added: int = 0
    removed: int = 0
    processes_changed: int = 0
    changed: list[ProcessRolesChanged] = []
    errors: list[ProcessRoleRowError] = []


class ProcessReport(BaseModel):
    new: list[ProcessRef] = []
    removed: list[ProcessRef] = []
    changed: list[ProcessChanged] = []
    unchanged: int = 0
    errors: list[ProcessRowError] = []
    # загрузки до спринта 33: ручные правки (ADR-14), сохранённые вопреки файлу; с ADR-23
    # правки на файл не накладываются — поле не заполняется
    edits_kept: list[ProcessChanged] = []
    # спринт 33 (ADR-23): коды полей, чьих столбцов нет в файле — значения сохранены;
    # conditions — столбец «Условия» (спринт 39), stages — столбец «Этапы» (спринт 56)
    kept_columns: list[str] = []
    # роли, оставшиеся текстом без должности: номер и коды полей (owner / manager /
    # methodologist), без значений
    roles_text_only: list[ProcessFieldCodes] = []
    warnings: list[ProcessCellWarning] = []
    # номера, чьего родителя нет в перечне: в дереве — корни
    orphans: list[ProcessRef] = []
    # только контур модуля рисков (mc)
    risk_linking: RiskRelinkOut | None = None
    # лист «Входы и выходы» (спринт 35); у загрузок до спринта 35 — sheet = false
    flows: ProcessFlowsReport = ProcessFlowsReport()
    # лист «Контрольные точки» (спринт 38); у загрузок до спринта 38 — sheet = false
    control_points: ProcessControlPointsReport = ProcessControlPointsReport()
    # лист и столбец «Условия» (спринт 39); у загрузок до спринта 39 — sheet = false
    conditions: ProcessConditionsReport = ProcessConditionsReport()
    # столбец «Этапы» (спринт 56); у загрузок до спринта 56 — нули
    stages: ProcessStagesReport = ProcessStagesReport()
    # лист «Роли» (спринт 57); у загрузок до спринта 57 — sheet = false
    roles: ProcessRolesReport = ProcessRolesReport()


class ProcessImportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    file_name: str
    rows_count: int
    report: ProcessReport
    created_at: datetime


class ProcessImportResult(BaseModel):
    """Ответ POST /imports/processes: при dry_run — предпросмотр без записи (id = null,
    перечень и история загрузок не меняются). removed_fingerprint — отпечаток удаляемых
    номеров (report.removed), связей (report.flows.removed_items), привязок контрольных точек
    (report.control_points.removed_items) и снимаемых ролей (report.roles.removed); удалений
    нет — null:
    загрузка с удалениями применяется только с ?confirm_removed= этим значением."""

    id: int | None
    file_name: str
    rows_count: int
    report: ProcessReport
    created_at: datetime
    dry_run: bool = False
    removed_fingerprint: str | None = None


class LegalLinkReport(BaseModel):
    """Отчёт загрузки файла связки (спринт 29); списки — номера строк листа."""

    added: int
    updated: int
    deactivated: int
    links_changed: int
    duplicates: int
    management_only: int
    not_found: list[int]
    conflicts: list[int]
    key_mismatch: list[int]


class LegalImportOut(BaseModel):
    report: LegalLinkReport


LegalText = Annotated[str, Field(min_length=1, max_length=300)]
LegalRate = Annotated[Decimal, Field(ge=0, le=Decimal("99999.99"), decimal_places=2)]
LegalContent = Annotated[str, Field(max_length=20000)]


class LegalPositionIn(BaseModel):
    """Ручная юридическая должность (source='manual'): подразделение и ставки необязательны."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    legal_entity: LegalText
    subdivision: Annotated[str, Field(max_length=300)] = ""
    name: LegalText
    rate: LegalRate | None = None


class LegalPositionPatch(BaseModel):
    """Правка юридической должности (admin и пользователь): переданные поля заменяются, null снимает
    связь / правку содержания / ставки. Юрлицо и подразделение не меняются; название — только
    у ручных должностей (строка из файла связки — 409)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: LegalText | None = None
    rate: LegalRate | None = None
    management_key: Annotated[str, Field(min_length=1, max_length=500)] | None = None
    functions: LegalContent | None = None
    requirements: LegalContent | None = None

    @model_validator(mode="after")
    def _name_not_null(self) -> "LegalPositionPatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название должности не может быть пустым")
        return self


class LegalManagementOut(BaseModel):
    """Управленческая должность связи: слитая должность последней загрузки оргструктуры
    (key — первый ключ, keys — все ключи-братья) либо, если её там уже нет, — по ключу связи."""

    key: str
    keys: list[str]
    name: str
    department: str | None
    block: str | None
    in_orgchart: bool


class LegalPositionOut(BaseModel):
    """has_functions / has_requirements — задана собственная правка содержания ДИ."""

    id: int
    legal_entity: str
    subdivision: str
    name: str
    rate: Num | None
    source: Literal["file", "manual"]
    is_active: bool
    management_key: str | None
    management: LegalManagementOut | None
    has_functions: bool
    has_requirements: bool


class LegalSuggestedProcess(BaseModel):
    number: str
    name: str | None  # null — номера нет в перечне процессов
    roles: list[str]


class LegalSuggested(BaseModel):
    """Содержание ДИ от связанной управленческой должности (функциональная матрица)."""

    functions: str
    requirements: str
    processes: list[LegalSuggestedProcess]


class LegalPositionDetail(LegalPositionOut):
    functions: str | None  # правка; приоритетнее suggested
    requirements: str | None
    suggested: LegalSuggested


class LegalUnlinkedOut(BaseModel):
    key: str
    keys: list[str]
    name: str
    department: str
    block: str


class JdSections(BaseModel):
    """Тексты разделов формы ДИ: по строке на пункт; пустой раздел допустим."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    general: LegalContent
    rights: LegalContent
    responsibility: LegalContent


class JdMarkOut(BaseModel):
    """Метка формы ДИ и что она подставляет (описание — для администратора)."""

    name: str
    description: str


class JdTemplateOut(BaseModel):
    version: int
    file_name: str
    sections: JdSections
    created_at: datetime
    marks: list[JdMarkOut]


class JdVersionOut(BaseModel):
    version: int
    file_name: str
    created_at: datetime
    created_by: str | None


class JobScope(BaseModel):
    """Область формирования ДИ: single (id), subdivision (legal_entity + subdivision; пустое —
    без подразделения), legal_entity, all. Значения сравниваются точно."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["single", "subdivision", "legal_entity", "all"]
    id: int | None = None
    legal_entity: Annotated[str, Field(max_length=300)] | None = None
    subdivision: Annotated[str, Field(max_length=300)] | None = None


class JobIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["jd"]
    scope: JobScope
    format: Literal["docx", "pdf"]


class JobOut(BaseModel):
    """Задание очереди. queue_position — место среди заданий в очереди (с 1; в работе и
    завершённые — null); done / total — сформировано ДИ из числа; result_name — имя файла
    результата (null — нет или удалён после expires_at)."""

    id: uuid.UUID
    kind: Literal["jd"]
    status: Literal["queued", "running", "done", "failed", "canceled"]
    total: int
    done: int
    queue_position: int | None
    scope_label: str
    format: Literal["docx", "pdf"]
    summary: dict[str, Any]
    error: str | None
    result_name: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    expires_at: datetime | None
    created_by_login: str | None


class UserNotificationOut(BaseModel):
    id: int
    kind: Literal["job_done", "job_failed"]
    title: str
    body: str
    job_id: uuid.UUID | None
    read: bool
    read_at: datetime | None
    created_at: datetime
    # срок хранения результата задания (expires_at задания; нет результата — null)
    expires_at: datetime | None


class UserNotificationFeedOut(BaseModel):
    unread: int
    items: list[UserNotificationOut]


class UserNotificationsMarkedOut(BaseModel):
    marked: int


class ItSystemRef(BaseModel):
    id: int
    name: str


ProcessRoleCode = Literal["owner", "manager", "methodologist"]


class ProcessRoleMeta(BaseModel):
    """Роль процесса со ссылкой на должность (ADR-15). via_person — ФИО (ADR-14/15)."""

    role: ProcessRoleCode
    key: str  # ключ должности (OrgRow.key / Position.key)
    # все ключи слитой должности (пустой блок + «Руководство департамента») в последней
    # загрузке оргструктуры; должности нет в оргструктуре — [key]
    keys: list[str]
    position: str | None  # название должности (по текущей оргструктуре, иначе сохранённое)
    in_orgchart: bool  # должность есть в последней загрузке оргструктуры контура
    vacant: bool  # в должности нет сотрудников
    # «Фамилия И.О.» — должность выбрана через сотрудника в последней правке роли, и дата;
    # только GET /processes/{number} и ответ PATCH — в перечне и дереве null
    via_person: str | None = None
    via_at: datetime | None = None


# единица нормативного срока: календарные дни, рабочие дни, часы (спринт 33)
DurationUnit = Literal["days", "workdays", "hours"]


class ProcessTriggerInput(BaseModel):
    """Вход, запускающий процесс (спринт 35, ADR-25): связь с отметкой is_trigger."""

    flow_id: int
    name: str
    source_number: str | None
    source_name: str | None  # название процесса-источника; внешний, пусто или «разрыв» — null
    source_map_code: str | None  # код по карте процесса-источника; нет источника или кода — null
    source_text: str | None


StageId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]


class ProcessStageIn(BaseModel):
    """Интервал этапов процесса «с этапа — по этап» включительно (ADR-45)."""

    model_config = ConfigDict(extra="forbid")

    from_stage_id: StageId
    to_stage_id: StageId


class ProcessStageOut(BaseModel):
    """Интервал этапов процесса; «index из total» — номер повтора по порядку начала."""

    from_stage_id: int
    to_stage_id: int
    index: int
    total: int


# управляющие символы запрещены (\x00 роняет запрос к базе), кроме \t, \n, \r: перенос строки
# в ячейке Excel входит в ключ должности как есть
PositionKey = Annotated[
    str,
    Field(min_length=1, max_length=500, pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$"),
]
# роль набора (ADR-46); владелец — owner_key, менеджер и методолог — свои поля карточки
ProcessSetRole = Literal["executor", "participant", "informed"]


class ProcessRoleIn(BaseModel):
    """Роль должности в процессе (ADR-46). position_key — ключ должности последней загрузки
    оргструктуры контура (или уже сохранённый в этой роли). role = owner отклоняется с 422:
    владелец — поле owner_key. ФИО не принимается."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["executor", "participant", "informed", "owner"]
    position_key: PositionKey


class ProcessRoleOut(BaseModel):
    """Роль должности в процессе; text — ФИО (ADR-15)."""

    role: ProcessSetRole
    position_key: str
    keys: list[str]  # ключи слитой должности; должности нет в оргструктуре — [position_key]
    position: str  # название должности
    label: str  # «Должность — Блок — Департамент»
    # «Должность — Фамилия И.О.[, …]» или «Должность — вакансия» по текущей оргструктуре;
    # должности там нет — только название
    text: str
    in_orgchart: bool  # должность есть в последней загрузке оргструктуры контура
    vacant: bool  # в должности нет сотрудников


class ProcessOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    number: str
    parent_number: str | None
    depth: int  # число сегментов номера: корни («1», «2») — 1
    sort: int
    name: str
    kind: str | None
    business_unit: str | None
    responsible_unit: str | None
    owner: str | None
    manager: str | None
    methodologist: str | None
    it_level: str | None
    direction: str | None
    map_code: str | None
    note: str | None
    # нормативный срок исполнения (null — не задан) и единица; триггер — условие или
    # инициирующее событие (свободный текст, поле ADR-12)
    duration_value: Num | None = None
    duration_unit: DurationUnit = "days"
    trigger: str | None = None
    # вход-триггер процесса (ADR-25); текст trigger — независимое уточнение
    trigger_input: ProcessTriggerInput | None = None
    needs_clarification: bool  # пометка «[уточнить» у владельца или менеджера
    # коды полей с пометками [уточнить] / [разрыв…] / [расхождение…] — owner, manager,
    # methodologist, responsible_unit, business_unit, it_level, direction, note, trigger, name
    clarify_fields: list[str] = []
    maturity_level: int | None = None  # текущая оценка зрелости 0–5, null — не оценено
    # текущая оценка автоматизации 1–5, null — не оценено (it_level занят полем перечня
    # «Уровень обеспечения ИТ»)
    it_automation: int | None = None
    it_comment: str | None = None  # комментарий к текущей ИТ-оценке
    it_systems: list[ItSystemRef] = []
    # роли — ссылки на должности (ADR-15): при ключе owner/manager/methodologist = «Должность —
    # Фамилия И.О.[, …]» по текущей оргструктуре («Должность — вакансия»)
    owner_key: str | None = None
    manager_key: str | None = None
    methodologist_key: str | None = None
    roles_meta: list[ProcessRoleMeta] = []  # только роли с ключом, порядок owner/manager/meth.
    # этапы проекта, на которых идёт процесс (ADR-45): интервалы по порядку начала
    stages: list[ProcessStageOut] = []
    # исполняет, участвует, информируется (ADR-46): по старшинству роли, затем по подписи
    roles: list[ProcessRoleOut] = []


# ключи должностей в query (?key=…&key=…): не больше QUERY_KEYS_MAX ключей по 500 символов —
# иначе 422 (аудит безопасности спринта 30)
QueryKey = Annotated[str, Field(max_length=500)]
QUERY_KEYS_MAX = 100
OrgRowId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]


class ProcessViaPerson(BaseModel):
    """Роль -> id строки оргструктуры (OrgPersonOut.id): должность выбрана через сотрудника.
    ФИО с клиента не принимается — сервер берёт его из строки последней загрузки."""

    model_config = ConfigDict(extra="forbid")

    owner: OrgRowId | None = None
    manager: OrgRowId | None = None
    methodologist: OrgRowId | None = None


ProcessName = Annotated[str, Field(min_length=1, max_length=500)]
FlowId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]
# свободные тексты карточки (поля ADR-12); пустая строка — очистить
ProcessText = Annotated[str, Field(max_length=10000)]
# номер или родитель; пусто — не задан (следующий свободный номер / верхний уровень)
ProcessNumber = Annotated[str, Field(max_length=50)]
DurationValue = Annotated[Decimal, Field(ge=0, le=Decimal("999999.99"), decimal_places=2)]


class ProcessFieldsIn(BaseModel):
    """Поля карточки процесса для создания и правки (спринт 33, ADR-23). Роли — только ключи
    должностей последней загрузки оргструктуры контура (null — очистить роль), свободного
    текста нет; via_person — id строки оргструктуры (ФИО берётся на сервере)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    map_code: Annotated[str, Field(max_length=100)] | None = None
    business_unit: Annotated[str, Field(max_length=200)] | None = None
    responsible_unit: ProcessText | None = None
    it_level: ProcessText | None = None
    direction: ProcessText | None = None
    note: ProcessText | None = None
    duration_value: DurationValue | None = None  # null — срок не задан
    duration_unit: DurationUnit = "days"
    trigger: ProcessText | None = None
    owner_key: PositionKey | None = None
    manager_key: PositionKey | None = None
    methodologist_key: PositionKey | None = None
    via_person: ProcessViaPerson | None = None


class ProcessCreate(ProcessFieldsIn):
    """Новый процесс (admin и пользователь): number — введённый номер (номер родителя и ещё
    одна цифра; без parent_number родитель берётся по номеру), иначе — следующий свободный.
    kind — только у процесса верхнего уровня (по умолчанию его название), подпроцесс берёт
    тип родителя. map_code не передан — код по карте подставляет сервер (ADR-24), передан
    (в том числе null или пустая строка) — значение пользователя."""

    parent_number: ProcessNumber | None = None
    number: ProcessNumber | None = None
    name: ProcessName
    kind: Annotated[str, Field(min_length=1, max_length=200)] | None = None


class ProcessPatch(ProcessFieldsIn):
    """Ручная правка процесса (admin и пользователь, ADR-14, ADR-15, ADR-22, ADR-23):
    переданные поля заменяются (все поля карточки, кроме номера, родителя и типа); название
    не пустое, единица срока не null. trigger_flow_id (ADR-25): id входа процесса — он
    становится триггером, null — триггера-входа нет, ключа нет — без изменений; не поле
    истории правок. stages (ADR-45): интервалы этапов — заменяют текущие, [] — этапов нет,
    ключа нет — без изменений; порядок в списке не важен. roles (ADR-46): набор «роль —
    должность» — так же заменяет текущий."""

    name: ProcessName | None = None
    trigger_flow_id: FlowId | None = None
    stages: Annotated[list[ProcessStageIn], Field(max_length=50)] | None = None
    roles: Annotated[list[ProcessRoleIn], Field(max_length=1000)] | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "ProcessPatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название процесса не может быть пустым")
        if "stages" in self.model_fields_set and self.stages is None:
            raise ValueError("Этапы процесса не могут быть null: пустой список — этапов нет")
        if "roles" in self.model_fields_set and self.roles is None:
            raise ValueError("Роли процесса не могут быть null: пустой список — ролей нет")
        return self


class ProcessNextNumberOut(BaseModel):
    parent_number: str | None
    number: str
    # подсказка кода по карте (ADR-24); null — код не подставляется (новый тип, контур без
    # буквенных кодов, префикс подпроцесса не определяется)
    map_code: str | None


class ProcessImpactOut(BaseModel):
    """Что затронет удаление ветки: процесс N и все процессы с номером «N.…» (по префиксу,
    включая процессы без родителя в перечне). Записи остаются по номерам."""

    number: str
    fingerprint: str  # отпечаток номеров ветки — значение ?expected= у DELETE
    processes: int  # процессов в ветке, включая сам процесс
    subprocesses: int
    maturity_assessments: int
    it_assessments: int
    it_systems: int  # ИТ-системы, связанные с номерами ветки
    documents: int  # ссылки на нормативные документы и схемы
    edits: int  # версии ручных правок
    fm_rows: int  # строки функциональной матрицы (последняя загрузка)
    risks: int  # риски модуля рисков контура
    flows: int  # связи (входы и выходы), где номер ветки — источник или получатель
    control_points: int  # привязки контрольных точек к номерам ветки
    conditions: int  # процессов ветки с условиями применимости (спринт 39)
    stages: int = 0  # процессов ветки с этапами (спринт 56, ADR-45)
    gate_artifacts: int = 0  # артефакты гейтов, источник которых — номер ветки
    roles: int = 0  # роли должностей в процессах ветки (спринт 57, ADR-46), без владельцев
    diagrams: int  # схемы процессов (BPMN или PDF) по номерам ветки (спринт 53, ADR-41)


ProcessEditField = Literal[
    "name",
    "owner",
    "manager",
    "methodologist",
    "map_code",
    "business_unit",
    "responsible_unit",
    "it_level",
    "direction",
    "note",
    "duration",
    "trigger",
    "stages",
    "roles",
]


class ProcessEditOut(BaseModel):
    # duration — «значение единица» одной версией: «5 days», «2.5 hours»; stages — номера
    # этапов на момент правки: «2; 4–5»; roles — строка на роль: «код роли: подпись должности»
    field: ProcessEditField
    version: int
    old_value: str | None
    new_value: str | None
    old_key: str | None = None  # ключи должностей роли (ADR-15)
    new_key: str | None = None
    via_person: str | None = None  # «Фамилия И.О.» — выбрано через сотрудника
    author: str | None
    created_at: datetime


LinkKind = Literal["normative", "scheme"]


class ProcessLinkIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: LinkKind
    title: Annotated[str, Field(min_length=1, max_length=300)]
    url: Annotated[str, Field(min_length=1, max_length=2000, description="http(s)-ссылка")]


class ProcessLinkOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: LinkKind
    title: str
    url: str
    created_at: datetime


class ProcessDiagramOut(BaseModel):
    """Схема процесса (спринт 53): метаданные файла BPMN или PDF; подписи внутри файла могут
    содержать ФИО — ответы no-store. uploaded_by — логин загрузившего."""

    kind: Literal["bpmn", "pdf"]
    filename: str
    size: int
    uploaded_at: datetime
    uploaded_by: str | None


class FlowOut(BaseModel):
    """Связь процессов (спринт 35, ADR-25): источник → получатель и название выхода. Сторона —
    номер процесса, внешняя сторона текстом или пусто. name, note и внешние стороны —
    свободные тексты (no-store)."""

    id: int
    # выход источника (спринт 43, ADR-33); у передачи без названия и от внешней стороны — null
    output_id: int | None
    # запись «Документы и информация» названия (спринт 45, ADR-35); без названия — null
    artifact_id: int | None
    source_number: str | None
    source_text: str | None
    source_party_id: int | None  # запись «Внешние стороны» источника (ADR-35)
    target_number: str | None
    target_text: str | None
    target_party_id: int | None  # запись «Внешние стороны» получателя (ADR-35)
    name: str
    note: str | None
    is_trigger: bool  # вход запускает процесс-получатель
    sort: int
    # номер указан, но такого процесса нет в перечне контура («разрыв»)
    source_missing: bool
    target_missing: bool
    # значения условий связи (спринт 39, ADR-29) в порядке справочника; пусто — действует всегда
    condition_value_ids: list[int]


FlowNumber = Annotated[str, Field(max_length=50)]
ConditionValueId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]
ConditionValueIds = Annotated[list[ConditionValueId], Field(max_length=200)]
FlowText = Annotated[str, Field(max_length=300)]
FlowNote = Annotated[str, Field(max_length=2000)]
FlowName = Annotated[str, Field(max_length=500)]


class FlowCreate(BaseModel):
    """Новая связь: на стороне — номер процесса или внешняя сторона (или пусто), хотя бы один
    конец — процесс. Пустая строка — как null."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_number: FlowNumber | None = None
    source_text: FlowText | None = None
    target_number: FlowNumber | None = None
    target_text: FlowText | None = None
    name: FlowName = ""  # пусто — связь без названия
    note: FlowNote | None = None
    is_trigger: bool = False
    condition_value_ids: ConditionValueIds = []  # значения условий контура, без повторов


class FlowPatch(BaseModel):
    """Правка связи: переданные поля заменяются (null у стороны и примечания — очистить),
    ключа нет — без изменений. condition_value_ids: null — без изменений, [] — без
    условий."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_number: FlowNumber | None = None
    source_text: FlowText | None = None
    target_number: FlowNumber | None = None
    target_text: FlowText | None = None
    name: FlowName | None = None  # "" — убрать название
    note: FlowNote | None = None
    is_trigger: bool | None = None
    condition_value_ids: ConditionValueIds | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "FlowPatch":
        for fld in ("name", "is_trigger"):
            if fld in self.model_fields_set and getattr(self, fld) is None:
                raise ValueError("Название и признак триггера не могут быть null")
        return self


OutputName = Annotated[str, Field(min_length=1, max_length=500)]
OutputId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]
OutputIds = Annotated[list[OutputId], Field(max_length=100)]


class OutputOut(BaseModel):
    """Выход процесса (спринт 43, ADR-33). name — свободный текст (no-store). Передачи
    выхода — связи с output_id; выхода нет ни в одной — «не используется»."""

    id: int
    process_number: str
    artifact_id: int  # запись «Документы и информация» (спринт 45, ADR-35)
    name: str
    sort: int  # порядок выходов процесса


class OutputCreate(BaseModel):
    """Новый выход процесса: название уникально у процесса без учёта регистра и пробелов.
    targets — процессы-получатели (связь создаётся), external — внешние получатели."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    process_number: FlowNumber
    name: OutputName
    targets: Annotated[list[FlowNumber], Field(max_length=200)] = []
    external: Annotated[list[Annotated[FlowText, Field(min_length=1)]], Field(max_length=200)] = []


class OutputPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: OutputName


class LinkIn(BaseModel):
    """Набор связи «процесс → процесс»: выходы источника; пусто — связь без названия."""

    model_config = ConfigDict(extra="forbid")

    output_ids: OutputIds


class DistributionLink(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    target: FlowNumber
    output_ids: OutputIds


class DistributionIn(BaseModel):
    """Распределение выходов процесса: меняются только связи с перечисленными target."""

    model_config = ConfigDict(extra="forbid")

    links: Annotated[list[DistributionLink], Field(max_length=200)]


# Справочники процессов (спринт 45, ADR-35): «Документы и информация» и «Внешние стороны»
# Документ / Информация / Решение / Материальный ресурс / Другое; null — вид не указан
ArtifactKind = Literal["document", "information", "decision", "material", "other"]
ArtifactName = Annotated[str, Field(min_length=1, max_length=500)]
PartyName = Annotated[str, Field(min_length=1, max_length=300)]
EntryText = Annotated[str, Field(max_length=2000)]
EntryId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]


class ArtifactOut(BaseModel):
    """Запись «Документы и информация» контура. name и description — свободные тексты
    (no-store). Выходы и передачи с записью — artifact_id у OutputOut и FlowOut."""

    id: int
    name: str
    kind: ArtifactKind | None
    description: str | None
    sort: int  # порядок создания


class PartyOut(BaseModel):
    """Запись «Внешние стороны» контура. name и description — свободные тексты (no-store).
    Концы передач с записью — source_party_id / target_party_id у FlowOut."""

    id: int
    name: str
    description: str | None
    sort: int  # порядок создания


class ArtifactIn(BaseModel):
    """Новая запись: название уникально в контуре без учёта регистра и пробелов."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ArtifactName
    kind: ArtifactKind | None = None
    description: EntryText | None = None


class ArtifactPatch(BaseModel):
    """Правка записи: переданные поля заменяются (null у вида и описания — очистить), ключа
    нет — без изменений. Новое название меняет копии во всех выходах и передачах."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ArtifactName | None = None
    kind: ArtifactKind | None = None
    description: EntryText | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "ArtifactPatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название записи не может быть null")
        return self


class PartyIn(BaseModel):
    """Новая внешняя сторона: название уникально в контуре без учёта регистра и пробелов."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: PartyName
    description: EntryText | None = None


class PartyPatch(BaseModel):
    """Правка внешней стороны: переданные поля заменяются (null у описания — очистить).
    Новое название меняет тексты концов всех передач."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: PartyName | None = None
    description: EntryText | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "PartyPatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название записи не может быть null")
        return self


class MergeIn(BaseModel):
    """Объединение «запись пути в into_id»: ссылки переходят к into_id, запись пути удаляется."""

    model_config = ConfigDict(extra="forbid")

    into_id: EntryId


class MergeOut(BaseModel):
    """Сводка объединения (и предпросмотра): processes — процессов затронуто (у выхода — его
    процесс, у передачи — источник-процесс, иначе получатель); outputs_merged — выходов,
    склеенных с выходом итоговой записи у того же процесса; flows_merged — передач, склеенных
    с передачей итоговой записи с теми же концами; gate_artifacts — артефактов гейтов с этой
    записью (у внешних сторон — 0); gate_artifacts_merged — из них склеенных с артефактом
    итоговой записи в том же гейте; gate_sources_dropped — склеек, при которых снимается
    процесс-источник: у обоих артефактов он указан и разный, остаётся источник итоговой записи."""

    processes: int
    outputs_merged: int
    flows_merged: int
    gate_artifacts: int = 0
    gate_artifacts_merged: int = 0
    gate_sources_dropped: int = 0


class DictionaryRowError(BaseModel):
    """Ошибка строки файла справочника: номер строки листа и код (empty_name, name_too_long,
    bad_kind, description_too_long, separators, conflict, limit; у этапов и гейтов — ещё коды
    services.stage_import), без значений ячеек. sheet — название листа, только у этапов
    и гейтов (в файле три листа)."""

    row: int
    code: str
    sheet: str | None = None


class DictionarySheetCounts(BaseModel):
    sheet: str
    created: int
    updated: int
    unchanged: int


class DictionaryImportOut(BaseModel):
    """Сводка загрузки справочника из Excel (и предпросмотра): записей новых, изменённых и без
    изменений, ошибки строк. Есть ошибки — ничего не записывается (применение — 422)."""

    kind: Literal["artifacts", "parties", "points", "conditions", "stages"]
    created: int
    updated: int
    unchanged: int
    errors: list[DictionaryRowError]
    # только stages: те же счётчики по листам файла (в created / updated / unchanged — сумма)
    sheets: list[DictionarySheetCounts] | None = None


StageName = Annotated[str, Field(min_length=1, max_length=200)]
GateCode = Annotated[str, Field(min_length=1, max_length=20)]
GateText = Annotated[str, Field(max_length=300)]


class StageOut(BaseModel):
    """Этап проекта контура (спринт 56, ADR-45). name и description — свободные тексты
    (no-store)."""

    id: int
    number: int  # порядковый номер: 1…N без пропусков
    name: str
    description: str | None


class StageIn(BaseModel):
    """Новый этап — последним; название уникально в контуре без учёта регистра и пробелов."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: StageName
    description: EntryText | None = None


class StagePatch(BaseModel):
    """Правка этапа: переданные поля заменяются (null у описания — очистить)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: StageName | None = None
    description: EntryText | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "StagePatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название этапа не может быть null")
        return self


class StageOrderIn(BaseModel):
    """Новый порядок: id всех этапов контура, каждый один раз."""

    model_config = ConfigDict(extra="forbid")

    ids: Annotated[list[StageId], Field(max_length=50)]


class StageImpactOut(BaseModel):
    """Сводка перед удалением этапа: процессов, в чьи интервалы он входит, гейтов (0 или 1)
    и артефактов гейта."""

    processes: int
    gates: int
    artifacts: int


class GateArtifactOut(BaseModel):
    """Артефакт гейта: name — название записи «Документы и информация» artifact_id;
    source_number — процесс-источник (null — не указан), source_missing — его нет в перечне;
    condition_value_ids — условия, пусто — обязателен всегда."""

    id: int
    artifact_id: int
    name: str
    source_number: str | None
    source_missing: bool
    condition_value_ids: list[int]


class GateOut(BaseModel):
    """Гейт, которым завершается этап stage_id. code, name и decided_by («кто принимает
    решение») — свободные тексты (no-store)."""

    id: int
    stage_id: int
    code: str
    name: str
    decided_by: str | None
    artifacts: list[GateArtifactOut]


class GateIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    stage_id: StageId
    code: GateCode
    name: StageName
    decided_by: GateText | None = None


class GatePatch(BaseModel):
    """Правка гейта: переданные поля заменяются (null у decided_by — очистить)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    stage_id: StageId | None = None
    code: GateCode | None = None
    name: StageName | None = None
    decided_by: GateText | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "GatePatch":
        for fld in ("stage_id", "code", "name"):
            if fld in self.model_fields_set and getattr(self, fld) is None:
                raise ValueError("Этап, код и название гейта не могут быть null")
        return self


class GateArtifactIn(BaseModel):
    """name — название записи «Документы и информация»: найдётся без учёта регистра
    и пробелов или будет создана."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ArtifactName
    source_number: ProcessNumber | None = None
    condition_value_ids: Annotated[list[StageId], Field(max_length=200)] = []


class GateArtifactsIn(BaseModel):
    """Артефакты гейта по порядку: заменяют текущие."""

    model_config = ConfigDict(extra="forbid")

    items: Annotated[list[GateArtifactIn], Field(max_length=100)]


class ProcessStagesOut(BaseModel):
    """Этапы процесса (как ProcessOut.stages); process_missing — процесса нет в перечне."""

    process_number: str
    intervals: list[ProcessStageOut]
    process_missing: bool


ControlPointKind = Literal["milestone", "control", "decision"]  # Веха / Контроль / Решение
ControlPointName = Annotated[str, Field(min_length=1, max_length=200)]
ControlPointText = Annotated[str, Field(max_length=2000)]
ControlPointId = Annotated[StrictInt, Field(ge=1, le=2**63 - 1)]


class ControlPointOut(BaseModel):
    """Контрольная точка справочника контура (спринт 38, ADR-28). name и description —
    свободные тексты (no-store). uses — число привязок к процессам."""

    id: int
    name: str
    kind: ControlPointKind
    description: str | None
    sort: int  # порядок создания
    uses: int


class ControlPointIn(BaseModel):
    """Новая точка: название уникально в контуре без учёта регистра и пробелов."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ControlPointName
    kind: ControlPointKind
    description: ControlPointText | None = None


class ControlPointPatch(BaseModel):
    """Правка точки: переданные поля заменяются (null у описания — очистить), ключа нет — без
    изменений."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ControlPointName | None = None
    kind: ControlPointKind | None = None
    description: ControlPointText | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "ControlPointPatch":
        for fld in ("name", "kind"):
            if fld in self.model_fields_set and getattr(self, fld) is None:
                raise ValueError("Название и вид точки не могут быть null")
        return self


class ProcessPointOut(BaseModel):
    """Привязка точки к процессу. responsible — подпись должности «Должность — Блок —
    Департамент», responsible_text — «Должность — Фамилия И.О.» или «Должность — вакансия»
    (как владелец в перечне; ФИО — ADR-27, no-store) по текущей оргструктуре (оба null —
    ключа нет или его нет в оргструктуре); responsible_key = null — отвечает владелец
    процесса. process_missing — процесса нет в перечне («разрыв»). note — свободный текст
    (no-store)."""

    id: int
    process_number: str
    control_point_id: int
    responsible_key: str | None
    responsible: str | None
    responsible_text: str | None
    note: str | None
    sort: int  # порядок точек процесса
    process_missing: bool


class ProcessPointIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    control_point_id: ControlPointId
    responsible_key: PositionKey | None = None  # null — владелец процесса
    note: ControlPointText | None = None


class ProcessPointsIn(BaseModel):
    """Точки процесса по порядку: заменяют текущие."""

    model_config = ConfigDict(extra="forbid")

    items: Annotated[list[ProcessPointIn], Field(max_length=50)]


ConditionName = Annotated[str, Field(min_length=1, max_length=100)]
ConditionText = Annotated[str, Field(max_length=2000)]


class ConditionUses(BaseModel):
    processes: int
    flows: int
    scenarios: int
    gate_artifacts: int = 0  # артефактов гейтов (спринт 56, ADR-45)


class ConditionValueOut(BaseModel):
    """Значение условия (спринт 39, ADR-29). name — свободный текст (no-store). uses — где
    выбрано: процессов, связей, сценариев, артефактов гейтов."""

    id: int
    condition_id: int
    name: str
    sort: int  # порядок создания в условии
    uses: ConditionUses


class ConditionOut(BaseModel):
    """Условие справочника контура со значениями (sort, id). name и description — свободные
    тексты (no-store)."""

    id: int
    name: str
    description: str | None
    sort: int  # порядок создания
    values: list[ConditionValueOut]


class ConditionIn(BaseModel):
    """Новое условие: название уникально в контуре без учёта регистра и пробелов; значения
    по порядку, без повторов. В названиях нельзя «:», «;» и «|»."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ConditionName
    description: ConditionText | None = None
    values: Annotated[list[ConditionName], Field(min_length=1, max_length=50)]


class ConditionPatch(BaseModel):
    """Правка условия: переданные поля заменяются (null у описания — очистить)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ConditionName | None = None
    description: ConditionText | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "ConditionPatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название условия не может быть null")
        return self


class ConditionValueIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ConditionName


class ConditionImpactOut(BaseModel):
    """Сводка перед удалением условия: процессов, связей, сценариев и артефактов гейтов с его
    значениями."""

    processes: int
    flows: int
    scenarios: int
    gate_artifacts: int = 0


class ProcessConditionsOut(BaseModel):
    """Условия процесса: значения в порядке справочника; process_missing — процесса нет
    в перечне («разрыв»)."""

    process_number: str
    value_ids: list[int]
    process_missing: bool


class ProcessConditionsIn(BaseModel):
    """Значения условий процесса (заменяют текущие); пусто — действует всегда."""

    model_config = ConfigDict(extra="forbid")

    value_ids: ConditionValueIds


class ScenarioValue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    condition_id: ConditionValueId
    value_id: ConditionValueId


ScenarioName = Annotated[str, Field(min_length=1, max_length=200)]


class ScenarioOut(BaseModel):
    """Сохранённый сценарий контура: одно значение на условие (условие без значения —
    «Любое»), значения — в порядке условий. name и description — свободные тексты
    (no-store)."""

    id: int
    name: str
    description: str | None
    sort: int  # порядок создания
    values: list[ScenarioValue]


class ScenarioIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ScenarioName
    description: ConditionText | None = None
    values: Annotated[list[ScenarioValue], Field(max_length=200)] = []


class ScenarioPatch(BaseModel):
    """Правка сценария: переданные поля заменяются; values — заменяют значения (null —
    без изменений)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: ScenarioName | None = None
    description: ConditionText | None = None
    values: Annotated[list[ScenarioValue], Field(max_length=200)] | None = None

    @model_validator(mode="after")
    def _not_null(self) -> "ScenarioPatch":
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Название сценария не может быть null")
        return self


class ProcessRolesOut(BaseModel):
    """Роли процесса (ADR-46); process_missing — процесса нет в перечне."""

    process_number: str
    roles: list[ProcessRoleOut]
    process_missing: bool


class ProcessOwnerMissingOut(BaseModel):
    """Процесс, чей владелец не найден в текущей оргструктуре: position_key и label —
    пропавшая должность, null — владелец записан текстом без должности."""

    process_number: str
    position_key: str | None
    label: str | None


class RolesFillItem(BaseModel):
    process_number: str
    process_name: str
    position_key: str
    label: str  # «Должность — Блок — Департамент»


class RolesFillOut(BaseModel):
    """Заполнение «участвует» из функциональной матрицы (ADR-46): при dry_run — что будет
    добавлено, иначе — что добавлено."""

    roles: int  # добавляемых ролей (строк items)
    processes: int  # процессов, у которых они добавляются
    # строк матрицы с участием в процессах, к которым не привязана ни одна должность
    rows_unlinked: int
    positions_missing: int  # должностей матрицы, которых нет в текущей оргструктуре
    processes_missing: int  # номеров процессов матрицы, которых нет в перечне
    type_links: int  # связей «строка матрицы — тип процессов»: типам роли не ставятся
    items: list[RolesFillItem]  # порядок номеров процессов, затем подписи должностей


class ProcessModelOut(BaseModel):
    flows: list[FlowOut]
    outputs: list[OutputOut]  # выходы процессов: порядок номеров, затем sort, id
    artifacts: list[ArtifactOut]  # справочник «Документы и информация»: sort, id (ADR-35)
    parties: list[PartyOut]  # справочник «Внешние стороны»: sort, id (ADR-35)
    control_points: list[ControlPointOut]  # справочник: sort, id
    process_points: list[ProcessPointOut]  # привязки: порядок номеров, затем sort, id
    conditions: list[ConditionOut]  # справочник условий: sort, id; значения — sort, id
    process_conditions: list[ProcessConditionsOut]  # порядок номеров
    scenarios: list[ScenarioOut]  # sort, id
    stages: list[StageOut]  # этапы проекта по порядку (ADR-45)
    gates: list[GateOut]  # по порядку этапов, артефакты — по порядку в гейте
    process_stages: list[ProcessStagesOut]  # порядок номеров
    process_roles: list[ProcessRolesOut]  # порядок номеров; только процессы с ролями (ADR-46)
    owners_missing: list[ProcessOwnerMissingOut]  # порядок номеров


class OrgPersonOut(BaseModel):
    """Сотрудник текущей оргструктуры контура (поиск для ролей процесса, ADR-14). fio — ПДн."""

    id: int  # строка оргструктуры — для ProcessPatch.via_person
    key: str  # ключ должности — для ProcessPatch.*_key
    fio: str
    position: str
    department: str
    block: str | None


class ProcessNode(ProcessOut):
    children: list["ProcessNode"] = []


class MaturityLevelOut(BaseModel):
    level: int
    name: str


class MaturityIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: Annotated[StrictInt, Field(ge=0, le=5)]
    comment: str | None = Field(default=None, max_length=2000)


class MaturityOut(BaseModel):
    number: str
    level: int
    level_name: str
    comment: str | None
    assessed_by: str | None  # логин
    assessed_at: datetime


class MaturityAxis(BaseModel):
    number: str
    name: str
    map_code: str | None
    own_level: int | None
    avg: Num | None
    assessed: int
    total: int


class MaturityOverall(BaseModel):
    avg: Num | None
    assessed: int
    total: int


class MaturityProcessesOut(BaseModel):
    parent: ProcessRef | None
    axes: list[MaturityAxis]
    overall: MaturityOverall


class ItSystemCount(ItSystemRef):
    count: int  # число процессов поддерева, где выбрана система


class ItMaturityAxis(MaturityAxis):
    systems_top: list[ItSystemCount]


ItZoneCode = Literal["low", "ok", "high"]


class ItZoneCounts(BaseModel):
    """Число процессов области по зонам текущей оценки; unassessed — без оценки."""

    low: int
    ok: int
    high: int
    unassessed: int


class ItMaturityOverall(MaturityOverall):
    zones: ItZoneCounts


class ItMaturityOut(BaseModel):
    parent: ProcessRef | None
    axes: list[ItMaturityAxis]
    overall: ItMaturityOverall


class ItLevelOut(BaseModel):
    level: int
    name: str
    zone: ItZoneCode
    zone_name: str
    description: str  # «Описание»
    systems: str  # «Наличие систем»
    business_fit: str  # «Соответствие потребностям бизнеса»
    process_fit: str  # «Соответствие бизнес-процессам»
    integration: str  # «Интеграция между приложениями»


class ItZoneOut(BaseModel):
    zone: ItZoneCode
    name: str
    levels: list[int]
    text: str


class ItMethodologyOut(BaseModel):
    intro: str
    levels: list[ItLevelOut]
    zones: list[ItZoneOut]


class ProcessItIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    automation: Annotated[StrictInt, Field(ge=IT_MIN_LEVEL, le=IT_MAX_LEVEL)]
    comment: str | None = Field(default=None, max_length=2000)
    it_system_ids: list[StrictInt] = Field(default=[], max_length=200)


class ProcessItHistoryOut(BaseModel):
    number: str
    automation: int
    automation_name: str
    zone: ItZoneCode
    comment: str | None
    assessed_by: str | None  # логин
    assessed_at: datetime


class ProcessItOut(ProcessItHistoryOut):
    systems: list[ItSystemRef]


ShortText = Annotated[str, Field(max_length=300)]


class ItSystemIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: Annotated[str, Field(min_length=1, max_length=300)]
    vendor: ShortText | None = None
    kind: Annotated[str, Field(max_length=200)] | None = None
    description: Annotated[str, Field(max_length=5000)] | None = None
    owner: Annotated[str, Field(max_length=500)] | None = None


class ItSystemPatch(BaseModel):
    """Переданные поля заменяются; пустая строка необязательного поля — null."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: Annotated[str, Field(min_length=1, max_length=300)] | None = None
    vendor: ShortText | None = None
    kind: Annotated[str, Field(max_length=200)] | None = None
    description: Annotated[str, Field(max_length=5000)] | None = None
    owner: Annotated[str, Field(max_length=500)] | None = None
    is_active: bool | None = None


class ItSystemFunctionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    process_number: Annotated[str, Field(min_length=1, max_length=50)]
    note: str | None = Field(default=None, max_length=2000)


class ItSystemFunctionOut(BaseModel):
    process_number: str
    process_name: str | None  # null — номера нет в текущем перечне
    note: str | None


ItProcessSource = Literal["functions", "assessment"]


class ItSystemProcessOut(BaseModel):
    """Процесс, где используется система: касание функционала и/или выбор в ИТ-оценке."""

    number: str
    name: str | None  # null — номера нет в текущем перечне
    sources: list[ItProcessSource]
    it_level: str | None  # «Уровень обеспечения ИТ» из перечня
    it_automation: int | None = None  # текущая оценка ИТ процесса в контуре (1–5), спринт 51
    note: str | None  # примечание касания функционала


class ItSystemOut(BaseModel):
    id: int
    name: str
    vendor: str | None
    kind: str | None
    description: str | None
    owner: str | None
    is_active: bool
    created_at: datetime
    updated_at: datetime
    processes_count: int  # число процессов в касании функционала
    functions: list[ItSystemFunctionOut]
    used_in: list[str]  # номера процессов, где система выбрана в ИТ-оценке
    # объединение обоих источников по номеру процесса и число уникальных процессов
    processes: list[ItSystemProcessOut] = []
    processes_total: int = 0


class ItSystemDeleteOut(BaseModel):
    id: int
    deleted: bool  # false — у системы есть связи, она деактивирована
    is_active: bool


class ItSystemImportRef(BaseModel):
    id: int
    name: str


class ItSystemImportChanged(ItSystemImportRef):
    fields: list[str]


class ItSystemImportError(BaseModel):
    row: int
    name: str | None
    error: str


class ItSystemImportOut(BaseModel):
    new: list[ItSystemImportRef] = []
    updated: list[ItSystemImportChanged] = []
    unchanged: int = 0
    errors: list[ItSystemImportError] = []


class BusinessUnitRef(BaseModel):
    id: int
    name: str


class PositionItem(BaseModel):
    key: str
    name: str
    department: str
    block: str | None
    calc_type: CalcType
    driver_code: str | None
    fact: int
    norm_status: NormStatusT
    is_active: bool


class PositionListItem(PositionItem):
    subdivision_id: int


class SubdivisionNode(BaseModel):
    id: int
    name: str
    fact_total: int
    positions: list[PositionItem]


class BusinessUnitNode(BaseModel):
    business_unit: BusinessUnitRef
    fact_total: int
    subdivisions: list[SubdivisionNode]


class FmInfo(BaseModel):
    n: int
    functions: str | None
    processes: str | None
    driver_text: str | None
    requirements: str | None


ProcessRole = Literal["owner", "participant"]
# роли должности в процессе: матрица (owner / participant) и карточка процесса (ADR-15)
# и набор ролей (ADR-46: process_executor, process_participant, process_informed)
PositionProcessRole = Literal[
    "owner",
    "participant",
    "process_owner",
    "process_executor",
    "process_participant",
    "process_informed",
    "process_manager",
    "process_methodologist",
]


class PositionProcess(BaseModel):
    number: str
    name: str | None
    map_code: str | None
    # совместимость: роль по матрице, если есть, иначе первая из roles
    role: PositionProcessRole
    roles: list[PositionProcessRole]


class PositionControlPoint(BaseModel):
    """Контрольная точка должности (ADR-28): via = responsible — должность указана
    ответственной, owner — ответственный не указан, должность владеет процессом."""

    process_number: str
    process_name: str | None  # null — процесса нет в перечне («разрыв»)
    map_code: str | None
    control_point_id: int
    name: str
    kind: ControlPointKind
    via: Literal["responsible", "owner"]


class ProcessPosition(BaseModel):
    key: str
    name: str
    department: str
    block: str | None
    role: ProcessRole


class PositionDetail(BaseModel):
    key: str
    name: str
    department: str
    block: str | None
    subdivision_id: int
    subdivision_name: str | None
    business_unit: str | None
    calc_type: CalcType
    driver_code: str | None
    driver_name: str | None
    norm_input: Num | None
    norm_source: str | None
    base_min: int
    load_phase: str | None
    rationale: str | None
    is_active: bool
    fact: int
    norm_status: NormStatusT
    fm: FmInfo | None
    requirements_note: str | None
    processes: list[PositionProcess]
    control_points: list[PositionControlPoint]


class PositionPatch(BaseModel):
    """Отсутствующее поле не меняется; null у driver_code/norm_input/… очищает значение."""

    model_config = ConfigDict(extra="forbid")

    calc_type: CalcType | None = None
    driver_code: str | None = Field(default=None, max_length=10)
    norm_input: Decimal | None = Field(default=None, allow_inf_nan=False)
    norm_source: str | None = None
    base_min: StrictInt | None = None
    load_phase: str | None = None
    rationale: str | None = None
    requirements_note: str | None = None
    is_active: bool | None = None


class PositionBulkPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keys: list[str] = Field(min_length=1, max_length=1000)
    fields: PositionPatch


class BulkResult(BaseModel):
    updated: int
    log_entries: int


class DriverOut(BaseModel):
    code: str
    name: str
    unit: str | None
    logic: str | None
    base_value: Num | None
    base_value_source: str | None
    positions_count: int


class DriverPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_value: Decimal | None = Field(default=None, allow_inf_nan=False)
    base_value_source: str | None = None


class SettingOut(BaseModel):
    code: str
    name: str | None
    value: Num | None
    unit: str | None
    comment: str | None


class SettingPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: Decimal | None = Field(default=None, allow_inf_nan=False)
    comment: str | None = None


class AuditItem(BaseModel):
    ts: datetime
    user_login: str | None
    entity: str
    entity_key: str
    field: str
    old_value: str | None
    new_value: str | None
    comment: str | None


class AuditPage(BaseModel):
    items: list[AuditItem]
    total: int


class WarningOut(BaseModel):
    code: str
    fields: list[str]
    message: str


class RequestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_date: date
    initiator: str = Field(min_length=1, max_length=300)
    basis: str | None = None
    object_name: str = Field(min_length=1, max_length=300)
    object_type: str | None = Field(default=None, max_length=100)
    params: dict[str, Any] = {}
    milestones: dict[str, Any] = {}
    special_conditions: str | None = None


class UnrecognizedOut(BaseModel):
    field: str = Field(description="Код параметра, имя поля или milestones.N")
    raw: str = Field(description="Текст из файла (для инициатора всегда пусто: там может быть ФИО)")


class RequestDraftOut(BaseModel):
    """Черновик из загруженной формы Прил. 2: поля — как тело POST /requests (RequestIn).

    Запрос не создаётся. Перед сохранением лишние поля (phases, current_stage, recognized,
    unrecognized, warnings) отбрасываются, пустые обязательные — заполняются пользователем."""

    request_date: date | None
    initiator: str | None = Field(description="Только должность инициатора; ФИО не извлекается")
    basis: str | None
    object_name: str | None
    object_type: str | None
    params: dict[str, Any]
    phases: dict[str, int] | None = Field(
        description="F1…F5; в форме Прил. 2 их нет — всегда null, фазы задаются в форме"
    )
    milestones: dict[str, Any] = Field(description='{"1": {name, start, end, phase}}')
    special_conditions: str | None
    current_stage: str | None = Field(description="Отмеченная «Текущая стадия на дату запроса»")
    recognized: list[str]
    unrecognized: list[UnrecognizedOut]
    warnings: list[WarningOut]


class RequestOut(BaseModel):
    id: int
    number: str
    request_date: date
    initiator: str
    basis: str | None
    object_name: str
    object_type: str | None
    params: dict[str, Any]
    milestones: dict[str, Any]
    special_conditions: str | None
    copied_from_id: int | None
    created_by: str | None
    created_at: datetime
    updated_at: datetime
    warnings: list[WarningOut]


class RequestListItem(BaseModel):
    id: int
    number: str
    request_date: date
    object_name: str
    initiator: str
    versions_count: int
    latest_version_id: int | None
    version_no: int | None
    fact_total: int | None
    units_s0: int | None
    units_s1: int | None
    delta_units: int | None
    fte_s0: Num | None
    fte_s1: Num | None
    delta_fte: Num | None


class RequestPage(BaseModel):
    items: list[RequestListItem]
    total: int


class RequestStats(BaseModel):
    year: int
    requests_in_year: int
    total_delta_units: int
    total_delta_fte: Num
    positions_undefined_norm: int


class TotalsOut(BaseModel):
    fact: int
    units_s0: int
    units_s1: int
    delta_units: int
    fte_s0: Num
    fte_s1: Num
    delta_fte: Num


class BusinessUnitTotals(TotalsOut):
    name: str


class VersionOut(BaseModel):
    id: int
    request_id: int
    version_no: int
    calculated_at: datetime
    calculated_by: str | None
    org_import_id: int | None
    totals: TotalsOut
    by_business_unit: list[BusinessUnitTotals]


class PositionResultOut(BaseModel):
    position_key: str
    business_unit: str
    subdivision: str
    department: str
    block: str
    position: str
    fact: int
    norm_applied: Num | None
    norm_status: NormStatusT
    driver_code: str | None
    driver_s0: Num | None
    driver_s1: Num | None
    fte_s0: Num
    fte_s1: Num
    units_s0: int
    units_s1: int
    delta_units: int
    delta_fte: Num


class GroupResultOut(TotalsOut):
    """Свод по БЮ (subdivision = null) или по подразделению."""

    business_unit: str
    subdivision: str | None


class CompareVersionRef(BaseModel):
    version_id: int
    request_number: str
    version_no: int
    object_name: str


class CompareSide(TotalsOut):
    pass


class CompareDiff(BaseModel):
    units_s1: int
    delta_units: int
    fte_s1: Num
    delta_fte: Num


class CompareRow(BaseModel):
    key: str
    business_unit: str
    subdivision: str | None
    position: str | None
    presence: Literal["both", "left_only", "right_only"]
    left: CompareSide | None
    right: CompareSide | None
    diff: CompareDiff


class CompareTotals(BaseModel):
    left: CompareSide
    right: CompareSide
    diff: CompareDiff


class CompareOut(BaseModel):
    left: CompareVersionRef
    right: CompareVersionRef
    rows: list[CompareRow]
    totals: CompareTotals


class OrgChartImport(BaseModel):
    id: int
    file_name: str
    structure_date: date | None


class OrgChartOverlay(BaseModel):
    version_id: int
    request_number: str
    version_no: int


class OrgChartHead(BaseModel):
    key: str  # ключ должности руководителя
    keys: list[str]  # все ключи слитой должности руководителя (включая key)
    position: str
    level: int | None
    vacant: bool  # строка руководителя — вакансия (is_vacant); не ПДн, отдаётся всегда
    # ПДн: поле присутствует в ответе только при with_names=true (ADR-07)
    fio: str | None = None
    # ПДн: поля присутствуют только при with_names=true и with_contacts=true (ADR-16)
    email: str | None = None
    phone: str | None = None


class OrgChartEmployee(BaseModel):
    fio: str | None
    # ПДн: поля присутствуют только при with_contacts=true (вместе с ФИО, ADR-16)
    email: str | None = None
    phone: str | None = None


class OrgChartPosition(BaseModel):
    key: str
    keys: list[str]  # ключи всех строк, слитых в эту строку (первый — key)
    position: str
    fact: int
    vacancies: int  # строк без сотрудника / «вакансия» (is_vacant); не ПДн, отдаётся всегда
    # наименьший «Уровень» строк должности; null — «Уровень» не заполнен ни в одной строке
    # файла или новая должность расчёта (нет в оргструктуре); не ПДн
    level: int | None
    units_s0: int | None
    units_s1: int | None
    delta_units: int | None
    # ПДн: поле присутствует в ответе только при with_names=true (ADR-07), порядок — по строкам
    employees: list[OrgChartEmployee] | None = None


class OrgChartBlock(BaseModel):
    # стабильный ключ блока в департаменте: исходное имя блока; '' — пустой блок, слитый
    # с буквальным «Руководство департамента» (name у них один)
    id: str
    name: str
    headcount: int
    vacancies: int
    head: OrgChartHead | None  # null у блока, состоящего только из новых должностей расчёта
    units_s0: int | None
    units_s1: int | None
    delta_units: int | None
    positions: list[OrgChartPosition]


class OrgChartDepartment(BaseModel):
    name: str
    total_fact: int
    vacancies: int
    units_s0: int | None
    units_s1: int | None
    delta_units: int | None
    blocks: list[OrgChartBlock]


class OrgChartRoot(BaseModel):
    name: str
    total_fact: int
    vacancies: int
    units_s0: int | None
    units_s1: int | None
    delta_units: int | None
    departments: list[OrgChartDepartment]


class OrgTreeEmployee(BaseModel):
    fio: str


class OrgTreePosition(BaseModel):
    key: str
    keys: list[str]  # как OrgChartPosition.keys
    name: str
    # ПДн (ADR-07): сотрудники в порядке строк, без вакансий; пусто — вакансия
    employees: list[OrgTreeEmployee]


class OrgTreeBlock(BaseModel):
    id: str  # как OrgChartBlock.id
    name: str
    positions: list[OrgTreePosition]


class OrgTreeDepartment(BaseModel):
    name: str
    blocks: list[OrgTreeBlock]


class OrgPositionsTreeOut(BaseModel):
    """Дерево должностей последней загрузки оргструктуры контура (выбор роли процесса)."""

    model_config = ConfigDict(populate_by_name=True)

    import_: OrgChartImport | None = Field(alias="import")
    departments: list[OrgTreeDepartment]


class StructurePosition(OrgTreePosition):
    vacant: bool  # в должности нет сотрудников (как ProcessRoleOut.vacant)


class StructureDirection(BaseModel):
    """Направление — столбец «Блок / направление»."""

    id: str  # уникален в блоке; '' — направления нет, должности прямо в блоке
    name: str  # у id = '' — «Руководство департамента», как в органиграмме
    positions: list[StructurePosition]


class StructureBlock(BaseModel):
    """Верхний уровень структуры — столбец «Департамент»."""

    id: str
    name: str
    directions: list[StructureDirection]


class ProcessStructureOut(BaseModel):
    """Управленческая структура последней загрузки контура для сетки процессной модели
    (ADR-48). import = null — оргструктура не загружена, blocks пуст."""

    model_config = ConfigDict(populate_by_name=True)

    import_: OrgChartImport | None = Field(alias="import")
    blocks: list[StructureBlock]


class OwnedProcess(BaseModel):
    model_config = ConfigDict(extra="forbid")

    number: str
    name: str


class ProcessOwnerRow(BaseModel):
    """Сотрудник (или вакансия) на должности-владельце и её процессы."""

    model_config = ConfigDict(extra="forbid")

    department: str
    block: str
    position: str
    owner_key: str
    keys: list[str]
    fio: str | None
    processes: list[OwnedProcess]


class ProcessOwnerUnmatched(BaseModel):
    """Владелец не сопоставлен с оргструктурой: текст или должности нет в загрузке."""

    model_config = ConfigDict(extra="forbid")

    owner: str
    owner_key: str | None
    processes: list[OwnedProcess]


class ProcessOwnersOut(BaseModel):
    """Владельцы процессов по последней загрузке оргструктуры контура."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    import_: OrgChartImport | None = Field(alias="import")
    rows: list[ProcessOwnerRow]
    unmatched: list[ProcessOwnerUnmatched]


class OrgPositionRef(BaseModel):
    """Должность в связи подчинения (ADR-19): ключи слитой должности и подпись, без ФИО."""

    key: str
    keys: list[str]  # как OrgChartPosition.keys
    position: str
    department: str
    block: str  # отображаемое имя: пустой блок — «Руководство департамента»


class OrgMatrixLink(BaseModel):
    source: OrgPositionRef  # подчинённая должность
    target: OrgPositionRef  # матричный (функциональный) руководитель


class OrgChartOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    import_: OrgChartImport = Field(alias="import")
    with_names: bool
    # контакты (email, phone) в ответе: true только при with_names=true и with_contacts=true
    with_contacts: bool
    overlay: OrgChartOverlay | None
    root: OrgChartRoot
    # матричные связи загрузки (ADR-19), без ФИО; при фильтре department — связи, у которых
    # хоть один конец в департаменте
    matrix: list[OrgMatrixLink]


class OrgSubordinationOut(BaseModel):
    """Подчинение должности (ADR-19), без ФИО. admin — административный руководитель
    (null — «Акционер / руководство»); admin_rule: level — по «Уровню», structure — по
    структуре (уровни равны или неизвестны), root — руководителя в оргструктуре нет."""

    admin: OrgPositionRef | None
    admin_rule: Literal["level", "structure", "root"]
    matrix: list[OrgPositionRef]  # матричные руководители должности
    matrix_subordinates: list[OrgPositionRef]  # кто матрично подчинён должности


# ---------- документы ----------


class DocumentCatalogItem(BaseModel):
    key: Literal["order", "request", "result", "budget"]
    title: str
    filename: str
    kind: Literal["docx", "xlsx"]


class OrderPreviewRow(BaseModel):
    business_unit: str
    subdivision: str | None
    units: int
    share: Num = Field(description="Доля на объект, 1 = 100 %")
    fte: Num


class OrderPreviewTotals(BaseModel):
    units: int
    fte: Num


class OrderPreviewOut(BaseModel):
    """Содержимое Приложения 1 приказа для предпросмотра в интерфейсе."""

    number: str
    date: date
    object_name: str
    initiator: str
    rows: list[OrderPreviewRow]
    totals: OrderPreviewTotals


# ---------- модуль рисков: импорт книги v3 (ADR-09, спринт 15) ----------


class RiskSheetDetails(BaseModel):
    """Ключи записей (R-NN, K-NNN, № и т.п.) по видам изменения."""

    new: list[str] = []
    changed: list[str] = []
    missing: list[str] = []


class RiskSheetReport(BaseModel):
    """Счётчики одного объекта листа книги (на листе может быть несколько объектов)."""

    sheet: int
    title: str
    object: str
    loaded: int
    new: int
    changed: int
    unchanged: int
    missing: int
    details: RiskSheetDetails


class RiskUnmatchedItem(BaseModel):
    """Несопоставленный текст (без скобок с ФИО и пометками); risk — R-NN, если есть;
    rule — номер правила реагирования (для responders)."""

    risk: str | None
    text: str
    rule: int | None = None


class RiskUnmatched(BaseModel):
    owners: list[RiskUnmatchedItem] = []
    controls: list[RiskUnmatchedItem] = []
    processes: list[RiskUnmatchedItem] = []
    legal_entities: list[RiskUnmatchedItem] = []
    responders: list[RiskUnmatchedItem] = []  # «кто реагирует» правил (S19)


class RiskFlags(BaseModel):
    total: int
    by_type: dict[str, int]


class RiskMismatch(BaseModel):
    """Расхождение кэша формул N/O/P файла с пересчётом."""

    risk: str
    field: str
    file: str
    computed: str


class RiskZoneCounts(BaseModel):
    green: int
    yellow: int
    orange: int
    red: int


class RiskGroupSummary(BaseModel):
    """Строка сводки по категории или источнику (как лист 4 книги)."""

    name: str
    risks: int
    avg_score: float
    max_score: int
    orange: int
    red: int


class RiskImportSummary(BaseModel):
    risks: int
    actions: int
    kri: int
    checklist: int
    rules: int
    committee: int
    dev_plan: int
    questions: int
    zones: RiskZoneCounts
    by_category: list[RiskGroupSummary]
    by_source: list[RiskGroupSummary]
    # рисков с флагом «Нет плана» после загрузки (S20, FR-A-04); в отчётах до S20 — 0
    no_plan: int = 0


class RiskImportReport(BaseModel):
    sheets: list[RiskSheetReport]
    unmatched: RiskUnmatched
    flags: RiskFlags
    mismatches: list[RiskMismatch]
    summary: RiskImportSummary
    errors: list[str]
    # предупреждения импорта (например, «методология ведётся в сервисе, листы пропущены»)
    warnings: list[str] = []
    file_values_available: bool


class RiskImportOut(BaseModel):
    id: int
    file_name: str
    created_at: datetime
    uploaded_by: str | None  # логин
    report: RiskImportReport


# ---------- методология рисков (спринт 16, FR-M-01…12) ----------
# Входные схемы (*In) — с ограничениями; выходные (*Out) — без валидаторов: тексты версии 1.0
# приходят из книги как есть (бывают пустыми) и чтение не должно на них падать.

RiskVersionStatus = Literal["draft", "published", "archived"]
RiskNormUnit = Literal["minutes", "hours", "work_days", "months"]
RiskDictionaryKind = Literal[
    "sources",
    "categories",
    "risk_statuses",
    "action_types",
    "origins",
    "checklist_areas",
    "checklist_categories",
    "violation_groups",
]
RISK_LIST_MAX = 100  # элементов в теле PUT раздела
NO_FIO = "Должность или орган, без ФИО"
Rub = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=2)]
RiskName = Annotated[str, Field(min_length=1, max_length=300)]
RiskText = Annotated[str, Field(max_length=5000)]
RiskSort = Annotated[int, Field(ge=0, le=10000)]
RiskLevel = Annotated[int, Field(ge=1, le=5)]
RiskCoefficient = Annotated[Decimal, Field(max_digits=18, decimal_places=6)]
RiskObjectName = Annotated[str, Field(min_length=1, max_length=300)]


class RiskMethodologyVersionBrief(BaseModel):
    """Версия методологии: черновик -> опубликована -> архив; активна одна опубликованная."""

    id: int
    number: str
    status: RiskVersionStatus
    published_at: date | None
    created_at: datetime
    updated_at: datetime
    comment: str | None
    protocol_ref: str | None
    based_on_id: int | None  # из какой версии сделан черновик
    author: str | None  # логин автора


class RiskConsequenceTypeIn(BaseModel):
    """Тип последствий (ОПЕР, ФИН, …): код неизменен, правятся название, порядок, активность."""

    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=200)
    sort: RiskSort
    is_active: bool


class RiskConsequenceTypeOut(BaseModel):
    code: str
    name: str
    sort: int
    is_active: bool


class RiskConsequenceLevelIn(BaseModel):
    level: RiskLevel
    name: RiskName


class RiskConsequenceLevelOut(BaseModel):
    level: int
    name: str


class RiskCriterionIn(BaseModel):
    """Критерий ячейки «уровень × тип последствий»."""

    level: RiskLevel
    type_code: str = Field(min_length=1, max_length=20)
    text: str = Field(min_length=1, max_length=5000)


class RiskCriterionOut(BaseModel):
    level: int
    type_code: str
    text: str


class RiskFinThresholdIn(BaseModel):
    """Порог ФИН уровня, ₽ (Decimal): от min_rub до max_rub; пусто — без границы."""

    level: RiskLevel
    min_rub: Rub | None = None
    max_rub: Rub | None = None
    text: RiskText | None = None

    @model_validator(mode="after")
    def _range(self) -> "RiskFinThresholdIn":
        if self.min_rub is not None and self.max_rub is not None and self.min_rub > self.max_rub:
            raise ValueError("Нижний порог больше верхнего")
        return self


class RiskFinThresholdOut(BaseModel):
    level: int
    min_rub: Num | None
    max_rub: Num | None
    text: str | None


class RiskProbabilityIn(BaseModel):
    """Строка шкалы вероятности A–E: ранг 1–5 (ранги шкалы — перестановка 1–5)."""

    code: str = Field(min_length=1, max_length=5)
    rank: RiskLevel
    definition: RiskText | None = None
    application_rule: RiskText | None = None


class RiskProbabilityOut(BaseModel):
    code: str
    rank: int
    definition: str | None
    application_rule: str | None


class RiskZoneIn(BaseModel):
    """Зона: стратегия, действия владельца, периодичность, цвет, эскалация, требования
    к мероприятиям (FR-M-05). code — green/yellow/orange/red, неизменен."""

    code: str = Field(min_length=1, max_length=20)
    name: RiskName
    strategy: RiskText | None = None
    owner_actions: RiskText | None = Field(default=None, description=NO_FIO)
    report_period: RiskText | None = None
    color: str | None = Field(default=None, max_length=20)
    sort: RiskSort = 0
    escalation_to: str | None = Field(default=None, max_length=300, description=NO_FIO)
    escalation_term: str | None = Field(default=None, max_length=300)
    requires_plan: bool = False
    requires_deadline: bool = False
    requires_control_confirmation: bool = False


class RiskZoneOut(BaseModel):
    code: str
    name: str
    strategy: str | None
    owner_actions: str | None
    report_period: str | None
    color: str | None
    sort: int
    escalation_to: str | None
    escalation_term: str | None
    requires_plan: bool
    requires_deadline: bool
    requires_control_confirmation: bool


class RiskZoneMapCellIn(BaseModel):
    zone_code: str = Field(min_length=1, max_length=20)


class RiskZoneMapCellOut(BaseModel):
    """Ячейка карты 5×5: код «B4» (вероятность + уровень) -> код зоны."""

    code: str
    probability_code: str
    level: int
    zone_code: str | None


class RiskMapWarningOut(BaseModel):
    """Предупреждение карты зон (не запрет): неполнота, неизвестная зона, немонотонность."""

    kind: Literal["incomplete", "unknown_zone", "non_monotonic"]
    cell: str
    message: str


class RiskGradeIn(BaseModel):
    """Грейд A/B/C: нормо-срок числом и единицей (оба или ни одного) и текстом."""

    code: str = Field(min_length=1, max_length=5)
    norm_term: RiskText | None = None
    norm_value: int | None = Field(default=None, gt=0, le=100000)
    norm_unit: RiskNormUnit | None = None
    description: RiskText | None = None
    sort: RiskSort = 0

    @model_validator(mode="after")
    def _norm(self) -> "RiskGradeIn":
        if (self.norm_value is None) != (self.norm_unit is None):
            raise ValueError("Нормо-срок задаётся числом и единицей вместе")
        return self


class RiskGradeOut(BaseModel):
    code: str
    norm_term: str | None
    norm_value: int | None
    norm_unit: str | None
    description: str | None
    sort: int


class RiskGradeRuleIn(BaseModel):
    """Правило реагирования (лист 5); «кто реагирует» — текстом (сопоставление — спринт 19)."""

    source: RiskText | None = None
    trigger: RiskText | None = None
    grade_code: str | None = Field(default=None, max_length=5)
    norm_term: RiskText | None = None
    responders_text: RiskText | None = Field(default=None, description=NO_FIO)
    action: RiskText | None = None
    recorded_in: RiskText | None = None


class RiskGradeRuleOut(BaseModel):
    sort: int
    source: str | None
    trigger: str | None
    grade_code: str | None
    norm_term: str | None
    responders_text: str | None
    action: str | None
    recorded_in: str | None


class RiskRatingIn(BaseModel):
    """Параметры рейтинга объектов (FR-M-12): балл = база − (нарушения × коэфф. / делитель)."""

    rating_base: Decimal = Field(max_digits=18, decimal_places=6)
    rating_divisor: Decimal = Field(gt=0, max_digits=18, decimal_places=6)
    object_coefficients: dict[RiskObjectName, RiskCoefficient] = Field(
        default_factory=dict, max_length=200, description="Юрлицо объекта -> коэффициент"
    )


class RiskRatingOut(BaseModel):
    rating_base: Num
    rating_divisor: Num
    object_coefficients: dict[str, Num]


class RiskMethodologyVersionOut(RiskMethodologyVersionBrief):
    """Полная версия методологии и предупреждения её карты зон."""

    passport: dict[str, str]
    consequence_types: list[RiskConsequenceTypeOut]
    consequence_levels: list[RiskConsequenceLevelOut]
    criteria: list[RiskCriterionOut]
    fin_thresholds: list[RiskFinThresholdOut]
    probability: list[RiskProbabilityOut]
    zones: list[RiskZoneOut]
    zone_map: list[RiskZoneMapCellOut]
    grades: list[RiskGradeOut]
    rules: list[RiskGradeRuleOut]
    rating: RiskRatingOut
    warnings: list[RiskMapWarningOut]


class RiskImpactRowOut(BaseModel):
    """«Было / стало» для риска, у которого меняется код, балл или зона."""

    risk_id: int
    risk: str  # R-NN
    name: str
    old_code: str
    old_score: int
    old_zone: str | None
    new_code: str
    new_score: int
    new_zone: str | None
    zone_changed: bool


class RiskMethodologyImpactOut(BaseModel):
    """Анализ влияния черновика на текущие оценки рисков контура (FR-M-09)."""

    version_id: int
    active_version_id: int | None
    total: int  # пересчитано оценок
    changed: int  # рисков с изменением кода, балла или зоны
    zone_changed: int  # из них сменили зону
    rows: list[RiskImpactRowOut]


class RiskPublishIn(BaseModel):
    """Публикация черновика: комментарий обязателен; номер по умолчанию — минорный +1."""

    comment: str = Field(min_length=1, max_length=2000, description="Без ФИО")
    protocol_ref: str | None = Field(default=None, max_length=2000, description="Без ФИО")
    number: str | None = Field(default=None, pattern=r"^\d+\.\d+$", max_length=20)

    @model_validator(mode="after")
    def _comment(self) -> "RiskPublishIn":
        if not self.comment.strip():
            raise ValueError("Комментарий к публикации обязателен")
        return self


class RiskDiffItemOut(BaseModel):
    """Различие версий. section — passport | rating | object_coefficients | consequence_types |
    consequence_levels | criteria | fin_thresholds | probability | zones | zone_map | grades |
    rules; для added/removed field пустое, значение — сводка записи."""

    section: str
    key: str
    field: str
    change: Literal["changed", "added", "removed"]
    a: str | None
    b: str | None


class RiskMethodologyDiffOut(BaseModel):
    a: RiskMethodologyVersionBrief
    b: RiskMethodologyVersionBrief
    items: list[RiskDiffItemOut]


class RiskDictionaryItemOut(BaseModel):
    id: int
    name: str
    sort: int
    is_active: bool


class RiskDictionaryItemIn(BaseModel):
    name: RiskName
    sort: RiskSort | None = None


class RiskDictionaryItemPatch(BaseModel):
    """Частичная правка; is_active=false — архивирование, true — восстановление."""

    name: RiskName | None = None
    sort: RiskSort | None = None
    is_active: bool | None = None


# ---- данные сервиса: очистка и демо-набор (S49, ADR-38) ----

RESET_CONFIRM = "ОЧИСТИТЬ"


class DataContourOut(BaseModel):
    """Счётчики контура: сотрудники последней загрузки оргструктуры (без вакансий), процессы,
    заявки, риски."""

    model_config = ConfigDict(extra="forbid")

    code: str
    employees: int
    processes: int
    requests: int
    risks: int


class DataStateOut(BaseModel):
    """allowed — флаг сервера ALLOW_DATA_RESET; jobs_active — задания queued и running всех
    контуров; контуры — developer, затем mc."""

    model_config = ConfigDict(extra="forbid")

    allowed: bool
    jobs_active: int
    contours: list[DataContourOut]


class DataResetIn(BaseModel):
    """Очистка всех данных: empty — пустой сервис с конфигурацией расчёта из seed, demo — плюс
    демо-набор. Слово подтверждения сверяется после обрезки пробелов по краям."""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["empty", "demo"]
    confirm: str

    @field_validator("confirm")
    @classmethod
    def _check_confirm(cls, value: str) -> str:
        if value.strip() != RESET_CONFIRM:
            raise ValueError(f"Введите {RESET_CONFIRM}")
        return value
