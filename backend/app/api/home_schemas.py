"""Схемы главной страницы (спринт 23): GET /api/v1/home/summary. Только Out-схемы, без
входных валидаторов. ФИО нет ни в одном поле (ADR-07: ФИО — только в органиграмме); автор
изменения журнала — логин, как в GET /audit.

Каждый блок: available — есть данные для показа (false — пустое состояние на экране),
error — блок не собран (текст без ПДн; остальные блоки ответа при этом собраны)."""

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.api.risk.schemas import RiskMyCountsOut, RiskZoneCountsOut
from app.api.schemas import ItZoneCounts, Num, RiskUnmatchedCounts


class HomeBlock(BaseModel):
    # значения по умолчанию — для блока с ошибкой; в OpenAPI все поля ответа обязательны
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    available: bool = False
    error: str | None = None


# ---------- численность (только контур с методикой расчёта) ----------


class HomeRequestItem(BaseModel):
    """Запрос реестра без инициатора (свободный текст, может содержать ФИО)."""

    id: int
    number: str
    request_date: date
    object_name: str
    latest_version_id: int | None
    version_no: int | None
    delta_units: int | None
    delta_fte: Num | None


class HomeRequestsOut(HomeBlock):
    """Как GET /requests/stats (за текущий год) и последние 5 запросов реестра."""

    year: int | None = None
    requests_in_year: int = 0
    total_delta_units: int = 0
    total_delta_fte: Num = Decimal(0)
    positions_undefined_norm: int = 0
    latest: list[HomeRequestItem] = []


# ---------- оргструктура ----------


class HomeBusinessUnit(BaseModel):
    id: int
    name: str
    fact_total: int


class HomeStructureOut(HomeBlock):
    """Последняя загрузка оргструктуры (дата структуры, дата загрузки) и численность по
    факту этой загрузки по БЮ (как GET /structure/tree). available — есть загрузка."""

    import_id: int | None = None
    structure_date: date | None = None
    imported_at: datetime | None = None
    fact_total: int = 0
    business_units: list[HomeBusinessUnit] = []


# ---------- процессы и ИТ ----------


class HomeMaturity(BaseModel):
    """overall паутинки по процессам 1-го уровня (GET /maturity/processes)."""

    avg: Num | None
    assessed: int
    total: int


class HomeItMaturity(HomeMaturity):
    """overall паутинки ИТ-зрелости (GET /maturity/it) с зонами."""

    zones: ItZoneCounts


class HomeProcessesOut(HomeBlock):
    total: int = 0
    needs_clarification: int = 0
    maturity: HomeMaturity | None = None
    it_maturity: HomeItMaturity | None = None


class HomeItSystemsOut(HomeBlock):
    active: int = 0


# ---------- журнал ----------


class HomeAuditItem(BaseModel):
    at: datetime
    entity: str
    entity_key: str
    field: str
    author_login: str | None


class HomeAuditOut(HomeBlock):
    """Последние 5 изменений журнала контура (как GET /audit?limit=5)."""

    total: int = 0
    items: list[HomeAuditItem] = []


# ---------- модуль рисков (контуры модуля, любая роль) ----------


class HomeHeatCell(BaseModel):
    code: str  # «B4»
    level: int
    probability_code: str
    zone_code: str | None
    count: int


class HomeRiskRegisterOut(HomeBlock):
    """Текущая оценка: показатели дашборда (GET /risk/analytics/dashboard) и счётчики
    тепловой карты 5×5 (GET /risk/analytics/heatmap) — без кодов рисков."""

    total: int = 0
    by_zone: RiskZoneCountsOut | None = None
    no_plan: int = 0
    overdue_actions: int = 0
    risks_with_flags: int = 0
    open_flags: int = 0
    open_questions: int = 0
    heatmap: list[HomeHeatCell] = []
    heatmap_outside: int = 0


class HomeExecutionOut(HomeBlock):
    """Показатели реестра исполнения без фильтров (GET /risk/actions, metrics)."""

    total: int = 0
    on_time_share: float | None = None
    overdue: int = 0
    without_responsible: int = 0


class HomeMyTasksOut(HomeBlock):
    """Счётчики «Мои задачи» (GET /risk/my-tasks, counts)."""

    scope: Literal["all", "positions"] | None = None
    counts: RiskMyCountsOut | None = None


class HomeNotificationsOut(HomeBlock):
    unread: int = 0


class HomeMeeting(BaseModel):
    id: int
    meeting_date: date
    protocol_ref: str | None
    records: int


class HomeCommitteeOut(HomeBlock):
    """upcoming — ближайшее заседание с датой не раньше сегодня, last — последнее прошедшее
    (заседания без даты не учитываются)."""

    upcoming: HomeMeeting | None = None
    last: HomeMeeting | None = None


class HomeLinkingOut(HomeBlock):
    """Несопоставленное досопоставления (сводка GET /risk/linking/report, без кандидатов)."""

    unmatched: RiskUnmatchedCounts | None = None


class HomeRisksOut(HomeBlock):
    """loaded — книга рисков загружена в контур; иначе блоки ниже — null (пустое состояние
    «Книга рисков не загружена»)."""

    loaded: bool = False
    registry: HomeRiskRegisterOut | None = None
    execution: HomeExecutionOut | None = None
    my_tasks: HomeMyTasksOut | None = None
    notifications: HomeNotificationsOut | None = None
    committee: HomeCommitteeOut | None = None
    linking: HomeLinkingOut | None = None


class HomeSummaryOut(BaseModel):
    """Главная контура. requests — только в контуре с методикой расчёта (developer), иначе
    null; risks — в контурах модуля рисков (любая роль, ADR-22), иначе null."""

    contour: str
    role: str
    generated_at: datetime
    requests: HomeRequestsOut | None
    structure: HomeStructureOut
    processes: HomeProcessesOut
    it_systems: HomeItSystemsOut
    audit: HomeAuditOut
    risks: HomeRisksOut | None


# ---------- состояние заполнения ----------


class ReadinessStepOut(BaseModel):
    """Шаг заполнения контура: счётчик записей, дата последней загрузки или изменения;
    missing — коды незаданных параметров портфеля, только у settings."""

    id: Literal["org", "processes", "fm", "it_systems", "legal", "risks", "settings", "request"]
    required: bool
    done: bool
    count: int
    updated_at: datetime | None
    missing: list[str]


class ReadinessOut(BaseModel):
    contour: str
    steps: list[ReadinessStepOut]
