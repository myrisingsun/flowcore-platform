"""Мероприятия и контроль исполнения (FR-A-01…11): статусы и переходы, просрочка, правила
зон («Нет плана»), обязательность подтверждения контролем, частые переносы, дайджест.
Чистые функции без I/O и системных часов: «сегодня» передаётся аргументом."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date

from app.domain.risk.scoring import ZONE_ORDER

UNASSIGNED = "unassigned"
PLANNED = "planned"
IN_PROGRESS = "in_progress"
DONE = "done"
CONFIRMED = "confirmed"
CANCELLED = "cancelled"
ACTION_STATUSES: tuple[str, ...] = (UNASSIGNED, PLANNED, IN_PROGRESS, DONE, CONFIRMED, CANCELLED)
STATUS_LABELS: dict[str, str] = {
    UNASSIGNED: "Не назначено",
    PLANNED: "Запланировано",
    IN_PROGRESS: "В работе",
    DONE: "Выполнено",
    CONFIRMED: "Подтверждено",
    CANCELLED: "Отменено",
}
# статусы, при которых срок больше не «горит»
CLOSED_STATUSES = frozenset({DONE, CONFIRMED, CANCELLED})
# допустимые переходы (FR-A-01, статусная модель §6)
TRANSITIONS: dict[str, frozenset[str]] = {
    UNASSIGNED: frozenset({PLANNED, CANCELLED}),
    PLANNED: frozenset({UNASSIGNED, IN_PROGRESS, CANCELLED}),
    IN_PROGRESS: frozenset({PLANNED, DONE, CANCELLED}),
    DONE: frozenset({CONFIRMED, IN_PROGRESS}),
    CONFIRMED: frozenset({IN_PROGRESS}),
    CANCELLED: frozenset({UNASSIGNED, PLANNED}),
}
# возврат на доработку — только с комментарием
RETURNS = frozenset({(DONE, IN_PROGRESS), (CONFIRMED, IN_PROGRESS)})
FREQUENT_TRANSFERS = 3  # третий перенос срока — признак «частые переносы» (FR-A-05)
STRICT_ZONES = frozenset({"orange", "red"})  # FR-A-04, FR-A-06
BUDGET_ZONE = "orange"
ESCALATION_ZONE = "red"

# типы мероприятий (FR-A-01): смысл по началу названия значения справочника — как статусы
# риска (справочник можно переименовать, не теряя смысла)
TYPE_PREVENTIVE = "preventive"
TYPE_INSURANCE = "transfer_insurance"
TYPE_CONTRACT = "transfer_contract"
TYPE_VND = "vnd"
TYPE_COMMITTEE = "committee"
TYPE_RESPONSE = "response"
BASE_ACTION_TYPES: tuple[tuple[str, str], ...] = (
    (TYPE_PREVENTIVE, "Превентивная"),
    (TYPE_INSURANCE, "Переложение — страхование"),
    (TYPE_CONTRACT, "Переложение — договор"),
    (TYPE_VND, "Разработка ВНД / реестра"),
    (TYPE_COMMITTEE, "Решение комитета"),
    (TYPE_RESPONSE, "Реагирование"),
)
_TYPE_PREFIX: tuple[tuple[str, str], ...] = (
    ("превент", TYPE_PREVENTIVE),
    ("мера предупр", TYPE_PREVENTIVE),
    ("переложение — страх", TYPE_INSURANCE),
    ("переложение - страх", TYPE_INSURANCE),
    ("страх", TYPE_INSURANCE),
    ("переложение — дог", TYPE_CONTRACT),
    ("переложение - дог", TYPE_CONTRACT),
    ("договор", TYPE_CONTRACT),
    ("разработ", TYPE_VND),
    ("решение комитет", TYPE_COMMITTEE),
    ("реагир", TYPE_RESPONSE),
)

# причины флага «Нет плана» (FR-A-04)
GAP_PLAN = "no_plan"
GAP_BUDGET = "no_budget"
GAP_ESCALATION = "no_escalation"
GAP_LABELS: dict[str, str] = {
    GAP_PLAN: "нет мероприятия с ответственным и сроком",
    GAP_BUDGET: "нет бюджета мероприятия (оранжевая зона)",
    GAP_ESCALATION: "нет эскалации на генерального директора (красная зона)",
}


def action_type_kind(name: str | None) -> str | None:
    """Смысл типа мероприятия по названию значения справочника; иное — None."""
    low = (name or "").strip().lower()
    for prefix, kind in _TYPE_PREFIX:
        if low.startswith(prefix):
            return kind
    return None


def is_overdue(due_plan: date | None, status: str, today: date) -> bool:
    """Просрочка — вычисляемый признак: срок прошёл, мероприятие не выполнено,
    не подтверждено и не отменено."""
    return due_plan is not None and due_plan < today and status not in CLOSED_STATUSES


def overdue_days(due_plan: date | None, status: str, today: date) -> int:
    return (today - due_plan).days if due_plan and is_overdue(due_plan, status, today) else 0


def frequent_transfers(transfers: int) -> bool:
    return transfers >= FREQUENT_TRANSFERS


@dataclass(frozen=True)
class TransitionFacts:
    """Состояние мероприятия для проверки перехода."""

    assigned: bool  # есть ответственный (должность) и плановый срок
    has_result: bool  # приложено доказательство (файл, ссылка) или комментарий результата
    reason: str | None = None  # причина отмены
    comment: str | None = None  # комментарий возврата


def transition_error(current: str, target: str, facts: TransitionFacts) -> str | None:
    """Почему переход current -> target недопустим (None — допустим). Подтверждение
    контролем проверяется отдельно (confirmation_error)."""
    if target not in STATUS_LABELS:
        return f"Неизвестный статус мероприятия: {target}"
    if current == target:
        return None
    if target not in TRANSITIONS.get(current, frozenset()):
        return (
            f"Переход «{STATUS_LABELS.get(current, current)}» → «{STATUS_LABELS[target]}» "
            "недопустим"
        )
    if target == UNASSIGNED and facts.assigned:
        return (
            f"Переход «{STATUS_LABELS.get(current, current)}» → «{STATUS_LABELS[target]}» "
            "недопустим: ответственный и срок назначены — снимите ответственного или срок"
        )
    if target == PLANNED and not facts.assigned:
        return "Для статуса «Запланировано» назначьте ответственного (должность) и срок"
    if target == DONE and not facts.has_result:
        return "Для статуса «Выполнено» приложите результат: файл, ссылку или комментарий"
    if target == CANCELLED and not (facts.reason or "").strip():
        return "Для статуса «Отменено» укажите причину"
    if (current, target) in RETURNS and not (facts.comment or "").strip():
        return "Возврат в «В работе» — с комментарием"
    return None


def allowed_transitions(current: str, facts: TransitionFacts) -> list[str]:
    """Статусы, в которые можно перейти при текущем состоянии (причина и комментарий
    считаются заданными: их вводят при переходе)."""
    filled = TransitionFacts(facts.assigned, facts.has_result, reason="-", comment="-")
    return [
        s
        for s in ACTION_STATUSES
        if s != current
        and s in TRANSITIONS.get(current, frozenset())
        and transition_error(current, s, filled) is None
    ]


@dataclass(frozen=True)
class ZoneRules:
    """Требования зоны к плану мероприятий (FR-M-05, FR-A-04, FR-A-06)."""

    requires_plan: bool
    requires_deadline: bool
    requires_budget: bool
    requires_escalation: bool
    requires_confirmation: bool


def zone_rules(
    zone_code: str | None,
    *,
    requires_plan: bool = False,
    requires_deadline: bool = False,
    requires_control_confirmation: bool = False,
) -> ZoneRules:
    """Оранжевая и красная зона — план со сроком и ответственным и подтверждение контролем
    всегда; оранжевая — бюджет, красная — эскалация на ГД. Зелёная и жёлтая — по настройкам
    зоны методологии."""
    strict = zone_code in STRICT_ZONES
    return ZoneRules(
        requires_plan=strict or requires_plan,
        requires_deadline=strict or requires_deadline,
        requires_budget=zone_code == BUDGET_ZONE,
        requires_escalation=zone_code == ESCALATION_ZONE,
        requires_confirmation=strict or requires_control_confirmation,
    )


@dataclass(frozen=True)
class PlanFacts:
    """Мероприятие риска для проверки правил зоны."""

    status: str
    has_responsible: bool
    has_due: bool
    has_budget: bool
    escalation: bool


def plan_gaps(rules: ZoneRules, actions: Iterable[PlanFacts]) -> list[str]:
    """Нарушения правил зоны (пусто — план в порядке). Учитываются неотменённые
    мероприятия с ответственным и (если зона требует) сроком."""
    if not rules.requires_plan:
        return []
    ok = [
        a
        for a in actions
        if a.status != CANCELLED
        and a.has_responsible
        and (a.has_due or not rules.requires_deadline)
    ]
    if not ok:
        return [GAP_PLAN]
    gaps = []
    if rules.requires_budget and not any(a.has_budget for a in ok):
        gaps.append(GAP_BUDGET)
    if rules.requires_escalation and not any(a.escalation for a in ok):
        gaps.append(GAP_ESCALATION)
    return gaps


def max_zone(zone_codes: Iterable[str | None]) -> str | None:
    """Наиболее строгая зона из списка (по порядку зелёная → красная)."""
    ranked = [z for z in zone_codes if z in ZONE_ORDER]
    return max(ranked, key=ZONE_ORDER.index) if ranked else None


def confirmation_error(
    requires: bool, position_key: str | None, control_keys: Sequence[str]
) -> str | None:
    """Подтверждение (FR-A-06): при обязательном подтверждении нужна должность контроля
    риска; указанная должность должна быть среди должностей контроля рисков мероприятия."""
    if position_key:
        if position_key not in control_keys:
            return "Подтверждает внутренний контроль риска: выберите должность контроля риска"
        return None
    if not requires:
        return None
    if not control_keys:
        return (
            "Подтверждение контролем обязательно для зоны риска, а у риска не указан "
            "внутренний контроль (должность) — укажите контроль в карточке риска"
        )
    return "Подтверждение контролем обязательно для зоны риска — укажите должность контроля"


def all_confirmed(statuses: Iterable[str]) -> bool:
    """Все мероприятия риска подтверждены (отменённые не учитываются; без мер — нет)."""
    active = [s for s in statuses if s != CANCELLED]
    return bool(active) and all(s == CONFIRMED for s in active)


def on_time(due_plan: date | None, due_fact: date | None) -> bool | None:
    """Выполнено ли в срок (None — нет срока или факта)."""
    if due_plan is None or due_fact is None:
        return None
    return due_fact <= due_plan


@dataclass(frozen=True)
class MetricFacts:
    status: str
    has_responsible: bool
    due_plan: date | None
    due_fact: date | None
    transfers: int


@dataclass(frozen=True)
class MetricCounts:
    """Счётчики показателей реестра исполнения (агрегатный SQL-запрос или registry_metrics)."""

    total: int
    finished: int  # выполнено или подтверждено, есть срок и факт
    on_time: int  # из них в срок
    overdue: int
    without_responsible: int  # неотменённые без ответственного
    transfers: int  # переносов всего


def metrics_of(c: MetricCounts) -> dict[str, float | int | None]:
    """Показатели реестра исполнения (FR-A-10) по счётчикам: доля выполненных в срок среди
    выполненных со сроком и фактом, просрочено, без ответственного, среднее число переносов."""
    return {
        "total": c.total,
        "on_time_share": round(c.on_time / c.finished, 4) if c.finished else None,
        "overdue": c.overdue,
        "without_responsible": c.without_responsible,
        "avg_transfers": round(c.transfers / c.total, 2) if c.total else None,
    }


def registry_metrics(items: Sequence[MetricFacts], today: date) -> dict[str, float | int | None]:
    """Показатели реестра исполнения (FR-A-10) по записям — см. metrics_of."""
    finished = [
        r
        for i in items
        if i.status in (DONE, CONFIRMED) and (r := on_time(i.due_plan, i.due_fact)) is not None
    ]
    return metrics_of(
        MetricCounts(
            total=len(items),
            finished=len(finished),
            on_time=sum(finished),
            overdue=sum(is_overdue(i.due_plan, i.status, today) for i in items),
            without_responsible=sum(not i.has_responsible for i in items if i.status != CANCELLED),
            transfers=sum(i.transfers for i in items),
        )
    )


def reminder_due(due_plan: date | None, status: str, today: date, days: int) -> bool:
    """Напоминание за N дней (FR-A-09): срок через 0…N дней, мероприятие не закрыто."""
    if due_plan is None or status in CLOSED_STATUSES:
        return False
    return 0 <= (due_plan - today).days <= days


@dataclass(frozen=True)
class DigestItem:
    code: str
    name: str
    status: str
    due_plan: date | None
    responsible: str | None  # название должности
    # подтверждение контролем требуется (наиболее строгая зона рисков меры, FR-A-06)
    requires_confirmation: bool = False


@dataclass(frozen=True)
class Digest:
    overdue: list[DigestItem]
    due_soon: list[DigestItem]
    awaiting_confirmation: list[DigestItem]

    @property
    def empty(self) -> bool:
        return not (self.overdue or self.due_soon or self.awaiting_confirmation)


DIGEST_SOON_DAYS = 7


def build_digest(items: Iterable[DigestItem], today: date) -> Digest:
    """Дайджест (FR-A-09): просрочено, срок в ближайшие 7 дней, ждёт подтверждения
    (выполненные, которым подтверждение контролем требуется)."""
    overdue, soon, waiting = [], [], []
    for i in items:
        if is_overdue(i.due_plan, i.status, today):
            overdue.append(i)
        elif reminder_due(i.due_plan, i.status, today, DIGEST_SOON_DAYS):
            soon.append(i)
        if i.status == DONE and i.requires_confirmation:
            waiting.append(i)

    def key(i: DigestItem) -> tuple[date, str]:
        return (i.due_plan or date.max, i.code)

    return Digest(sorted(overdue, key=key), sorted(soon, key=key), sorted(waiting, key=key))


def _line(i: DigestItem, tail: str) -> str:
    who = f"; ответственный — {i.responsible}" if i.responsible else "; ответственный не назначен"
    return f"{i.code} «{i.name}»{tail}{who}"


def fmt_date(d: date | None) -> str:
    return d.strftime("%d.%m.%Y") if d else "—"


def digest_text(d: Digest, today: date) -> str:
    """Текст дайджеста для ленты: коды, названия мероприятий и должности, без ФИО."""
    parts = [f"Дайджест мероприятий на {fmt_date(today)}"]
    sections = (
        ("Просрочено", d.overdue, True),
        (f"Срок в ближайшие {DIGEST_SOON_DAYS} дней", d.due_soon, False),
        ("Ждёт подтверждения контролем", d.awaiting_confirmation, False),
    )
    for title, items, late in sections:
        parts.append(f"{title}: {len(items)}")
        for i in items:
            tail = f" — срок {fmt_date(i.due_plan)}"
            if late and i.due_plan:
                tail += f", просрочено на {(today - i.due_plan).days} дн."
            parts.append("  " + _line(i, tail))
    return "\n".join(parts)


def reminder_text(i: DigestItem, today: date) -> str:
    left = (i.due_plan - today).days if i.due_plan else 0
    when = "сегодня" if left == 0 else f"через {left} дн."
    return _line(i, f" — срок {fmt_date(i.due_plan)} ({when})")


def monthly_result_draft(done: Sequence[DigestItem], overdue: Sequence[DigestItem],
                         other: Mapping[str, int], today: date) -> str:  # fmt: skip
    """Черновик «Результат за месяц» записи K-NNN (FR-A-11): выполненные и просроченные
    мероприятия, по остальным — число по статусам."""
    lines = []
    if done:
        lines.append("Выполнено: " + "; ".join(f"{i.code} «{i.name}»" for i in done) + ".")
    if overdue:
        lines.append(
            "Просрочено: "
            + "; ".join(f"{i.code} «{i.name}» (срок {fmt_date(i.due_plan)})" for i in overdue)
            + "."
        )
    rest = [f"{STATUS_LABELS[s].lower()} — {n}" for s, n in other.items() if n]
    if rest:
        lines.append("Остальные мероприятия: " + ", ".join(rest) + ".")
    if not lines:
        lines.append("Связанных мероприятий нет.")
    return f"На {fmt_date(today)}. " + " ".join(lines)
