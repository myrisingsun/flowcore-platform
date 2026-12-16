"""Чистые правила мероприятий (спринт 20, FR-A-01…11): переходы статусов, просрочка,
правила зон («Нет плана»), подтверждение контролем, частые переносы, показатели реестра,
дайджест, напоминания, черновик «Результат за месяц». Дата — аргументом, без часов."""

from datetime import date, timedelta

import pytest

from app.domain.risk.actions import (
    ACTION_STATUSES,
    CANCELLED,
    CONFIRMED,
    DONE,
    GAP_BUDGET,
    GAP_ESCALATION,
    GAP_PLAN,
    IN_PROGRESS,
    PLANNED,
    STATUS_LABELS,
    UNASSIGNED,
    DigestItem,
    MetricFacts,
    PlanFacts,
    TransitionFacts,
    action_type_kind,
    all_confirmed,
    allowed_transitions,
    build_digest,
    confirmation_error,
    digest_text,
    frequent_transfers,
    is_overdue,
    max_zone,
    monthly_result_draft,
    overdue_days,
    plan_gaps,
    registry_metrics,
    reminder_due,
    reminder_text,
    transition_error,
    zone_rules,
)
from app.domain.risk.text import contains_person_name

TODAY = date(2026, 10, 19)
READY = TransitionFacts(assigned=True, has_result=True, reason="причина", comment="комментарий")
BARE = TransitionFacts(assigned=False, has_result=False)


@pytest.mark.parametrize(
    ("current", "target", "ok"),
    [
        (UNASSIGNED, PLANNED, True),
        (UNASSIGNED, IN_PROGRESS, False),
        (UNASSIGNED, DONE, False),
        (UNASSIGNED, CONFIRMED, False),
        (UNASSIGNED, CANCELLED, True),
        (PLANNED, IN_PROGRESS, True),
        (PLANNED, UNASSIGNED, False),  # назначены ответственный и срок
        (PLANNED, DONE, False),
        (IN_PROGRESS, DONE, True),
        (IN_PROGRESS, PLANNED, True),
        (IN_PROGRESS, CONFIRMED, False),
        (DONE, CONFIRMED, True),
        (DONE, IN_PROGRESS, True),
        (DONE, CANCELLED, False),
        (CONFIRMED, IN_PROGRESS, True),
        (CONFIRMED, DONE, False),
        (CONFIRMED, CANCELLED, False),
        (CANCELLED, UNASSIGNED, False),  # назначены — только «Запланировано»
        (CANCELLED, PLANNED, True),
        (CANCELLED, DONE, False),
    ],
)
def test_transition_table(current: str, target: str, ok: bool) -> None:
    assert (transition_error(current, target, READY) is None) is ok


def test_transition_requirements() -> None:
    assert "ответственного" in (transition_error(UNASSIGNED, PLANNED, BARE) or "")
    assert "результат" in (transition_error(IN_PROGRESS, DONE, TransitionFacts(True, False)) or "")
    assert "причину" in (transition_error(PLANNED, CANCELLED, TransitionFacts(True, True)) or "")
    assert "комментарием" in (
        transition_error(DONE, IN_PROGRESS, TransitionFacts(True, True)) or ""
    )
    assert "комментарием" in (
        transition_error(CONFIRMED, IN_PROGRESS, TransitionFacts(True, True, comment=" ")) or ""
    )
    assert transition_error(PLANNED, "unknown", READY) is not None
    assert transition_error(PLANNED, PLANNED, BARE) is None  # тот же статус — не переход
    # «Не назначено» — только снятием ответственного или срока
    for current in (PLANNED, CANCELLED):
        error = transition_error(current, UNASSIGNED, READY) or ""
        assert "снимите ответственного или срок" in error and STATUS_LABELS[current] in error
    assert transition_error(CANCELLED, UNASSIGNED, BARE) is None
    assert UNASSIGNED not in allowed_transitions(CANCELLED, READY)
    assert UNASSIGNED in allowed_transitions(CANCELLED, BARE)


def test_allowed_transitions() -> None:
    assert allowed_transitions(UNASSIGNED, BARE) == [CANCELLED]
    assert allowed_transitions(UNASSIGNED, READY) == [PLANNED, CANCELLED]
    assert allowed_transitions(IN_PROGRESS, TransitionFacts(True, False)) == [PLANNED, CANCELLED]
    assert allowed_transitions(DONE, READY) == [IN_PROGRESS, CONFIRMED]
    for status in ACTION_STATUSES:
        assert status not in allowed_transitions(status, READY)


def test_overdue_is_computed() -> None:
    past, future = TODAY - timedelta(days=3), TODAY + timedelta(days=3)
    assert is_overdue(past, PLANNED, TODAY) and overdue_days(past, IN_PROGRESS, TODAY) == 3
    assert not is_overdue(TODAY, PLANNED, TODAY)  # срок сегодня — ещё не просрочено
    assert not is_overdue(future, PLANNED, TODAY)
    assert not is_overdue(None, PLANNED, TODAY)
    for closed in (DONE, CONFIRMED, CANCELLED):
        assert not is_overdue(past, closed, TODAY) and overdue_days(past, closed, TODAY) == 0


def test_frequent_transfers() -> None:
    assert [frequent_transfers(n) for n in range(5)] == [False, False, False, True, True]


def facts(**kw: object) -> PlanFacts:
    base = {
        "status": PLANNED,
        "has_responsible": True,
        "has_due": True,
        "has_budget": False,
        "escalation": False,
    }
    return PlanFacts(**{**base, **kw})  # type: ignore[arg-type]


def test_plan_gaps_by_zone() -> None:
    orange, red, yellow = zone_rules("orange"), zone_rules("red"), zone_rules("yellow")
    assert plan_gaps(orange, []) == [GAP_PLAN]
    assert plan_gaps(orange, [facts(has_due=False)]) == [GAP_PLAN]
    assert plan_gaps(orange, [facts(has_responsible=False)]) == [GAP_PLAN]
    assert plan_gaps(orange, [facts(status=CANCELLED, has_budget=True)]) == [GAP_PLAN]
    assert plan_gaps(orange, [facts()]) == [GAP_BUDGET]
    assert plan_gaps(orange, [facts(has_budget=True)]) == []
    assert plan_gaps(red, [facts()]) == [GAP_ESCALATION]
    assert plan_gaps(red, [facts(escalation=True)]) == []
    assert plan_gaps(yellow, []) == []  # по умолчанию план не обязателен
    by_setting = zone_rules("yellow", requires_plan=True)
    assert plan_gaps(by_setting, []) == [GAP_PLAN]
    assert plan_gaps(by_setting, [facts(has_due=False)]) == []  # срок — по настройке
    strict = zone_rules("green", requires_plan=True, requires_deadline=True)
    assert plan_gaps(strict, [facts(has_due=False)]) == [GAP_PLAN]


def test_confirmation_rules() -> None:
    assert zone_rules("orange").requires_confirmation and zone_rules("red").requires_confirmation
    assert not zone_rules("yellow").requires_confirmation
    assert zone_rules("green", requires_control_confirmation=True).requires_confirmation
    assert confirmation_error(True, None, ["ctl"]) is not None
    assert "не указан внутренний контроль" in (confirmation_error(True, None, []) or "")
    assert confirmation_error(True, "other", ["ctl"]) is not None
    assert confirmation_error(True, "ctl", ["ctl"]) is None
    assert confirmation_error(False, None, []) is None
    assert confirmation_error(False, "other", ["ctl"]) is not None


def test_max_zone_and_all_confirmed() -> None:
    assert max_zone(["yellow", None, "orange", "green"]) == "orange"
    assert max_zone([None]) is None
    assert all_confirmed([CONFIRMED, CANCELLED, CONFIRMED])
    assert not all_confirmed([CONFIRMED, DONE])
    assert not all_confirmed([CANCELLED])
    assert not all_confirmed([])


def test_action_type_kind() -> None:
    assert action_type_kind("Мера предупреждения (контроль)") == "preventive"
    assert action_type_kind("Превентивная мера комитета") == "preventive"
    assert action_type_kind("Переложение — страхование") == "transfer_insurance"
    assert action_type_kind("Переложение — договор") == "transfer_contract"
    assert action_type_kind("Разработка ВНД / реестра") == "vnd"
    assert action_type_kind("Решение комитета") == "committee"
    assert action_type_kind("Реагирование") == "response"
    assert action_type_kind("Прочее") is None


def test_registry_metrics() -> None:
    d = TODAY - timedelta(days=10)
    items = [
        MetricFacts(DONE, True, d, d - timedelta(days=1), 0),  # в срок
        MetricFacts(CONFIRMED, True, d, d + timedelta(days=2), 2),  # с опозданием
        MetricFacts(PLANNED, True, d, None, 1),  # просрочено
        MetricFacts(UNASSIGNED, False, None, None, 0),
        MetricFacts(CANCELLED, False, d, None, 0),  # отменённое не считается без ответственного
    ]
    m = registry_metrics(items, TODAY)
    assert m == {
        "total": 5,
        "on_time_share": 0.5,
        "overdue": 1,
        "without_responsible": 1,
        "avg_transfers": 0.6,
    }
    assert registry_metrics([], TODAY)["on_time_share"] is None


def item(code: str, status: str, due: date | None, confirm: bool = True) -> DigestItem:
    return DigestItem(code, f"Мера {code}", status, due, "Главный инженер", confirm)


def test_digest_and_reminders() -> None:
    items = [
        item("M-0001", PLANNED, TODAY - timedelta(days=2)),
        item("M-0002", IN_PROGRESS, TODAY + timedelta(days=7)),
        item("M-0003", PLANNED, TODAY + timedelta(days=8)),
        item("M-0004", DONE, TODAY - timedelta(days=1)),
        item("M-0005", CANCELLED, TODAY - timedelta(days=1)),
        item("M-0006", DONE, TODAY + timedelta(days=30), confirm=False),  # не требуется
    ]
    d = build_digest(items, TODAY)
    assert [i.code for i in d.overdue] == ["M-0001"]
    assert [i.code for i in d.due_soon] == ["M-0002"]
    assert [i.code for i in d.awaiting_confirmation] == ["M-0004"]
    text = digest_text(d, TODAY)
    assert "Просрочено: 1" in text and "просрочено на 2 дн." in text
    assert "19.10.2026" in text and not contains_person_name(text)
    assert reminder_due(TODAY + timedelta(days=7), PLANNED, TODAY, 7)
    assert reminder_due(TODAY, PLANNED, TODAY, 7)
    assert not reminder_due(TODAY + timedelta(days=8), PLANNED, TODAY, 7)
    assert not reminder_due(TODAY - timedelta(days=1), PLANNED, TODAY, 7)
    assert not reminder_due(TODAY + timedelta(days=1), DONE, TODAY, 7)
    assert reminder_due(TODAY + timedelta(days=3), PLANNED, TODAY, 3)
    assert "через 3 дн." in reminder_text(item("M-0009", PLANNED, TODAY + timedelta(3)), TODAY)
    assert "сегодня" in reminder_text(item("M-0009", PLANNED, TODAY), TODAY)
    assert build_digest([], TODAY).empty


def test_monthly_result_draft() -> None:
    done = [item("M-0002", DONE, TODAY)]
    late = [item("M-0005", PLANNED, TODAY - timedelta(days=5))]
    text = monthly_result_draft(done, late, {PLANNED: 2, UNASSIGNED: 0}, TODAY)
    assert text.startswith("На 19.10.2026.")
    assert "Выполнено: M-0002 «Мера M-0002»." in text
    assert "Просрочено: M-0005 «Мера M-0005» (срок 14.10.2026)." in text
    assert "запланировано — 2" in text and "не назначено" not in text
    assert "Связанных мероприятий нет" in monthly_result_draft([], [], {}, TODAY)
