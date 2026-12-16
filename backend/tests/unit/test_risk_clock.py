"""«Сегодня» модуля рисков — только через app.core.clock (пояс сервиса TIMEZONE), не по
поясу контейнера (UTC): после 21:00 UTC в Москве уже следующий день (спринт 22)."""

import re
from datetime import UTC, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from app.core.clock import today_local
from app.core.config import get_settings
from app.services import risk_actions, risk_analytics, risk_export, risk_linking

APP = Path(__file__).resolve().parents[2] / "app"
RISK_SOURCES = sorted(
    [*APP.glob("services/risk_*.py"), *APP.glob("api/risk/*.py"), *APP.glob("domain/risk/*.py")]
)
# date.today() / datetime.today() / datetime.now() без пояса или с фиксированным MSK
FORBIDDEN = re.compile(r"\b(?:date|datetime)\.today\(\)|datetime\.now\((?:\)|MSK\))")


def test_risk_sources_found() -> None:
    assert len(RISK_SOURCES) > 20


@pytest.mark.parametrize("path", RISK_SOURCES, ids=lambda p: f"{p.parent.name}/{p.name}")
def test_no_container_today_in_risk_module(path: Path) -> None:
    hits = [
        f"{path.name}:{n}: {line.strip()}"
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1)
        if FORBIDDEN.search(line)
    ]
    assert not hits, "используйте app.core.clock.today_local()/now_local(): " + "; ".join(hits)


@pytest.fixture
def far_east(monkeypatch: pytest.MonkeyPatch):  # type: ignore[no-untyped-def]
    """Пояс UTC+14: «сегодня» сервиса почти всегда не равно дате UTC."""
    monkeypatch.setenv("TIMEZONE", "Pacific/Kiritimati")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def test_risk_today_helpers_follow_service_timezone(far_east: None) -> None:
    expected = datetime.now(ZoneInfo("Pacific/Kiritimati")).date()
    assert today_local() == expected
    assert risk_linking.today() == expected
    assert risk_actions.today() == expected
    assert risk_analytics.today() == expected


def test_export_time_in_service_timezone(far_east: None) -> None:
    stamp = datetime(2026, 10, 17, 12, 30, tzinfo=UTC)
    assert risk_export.to_local(stamp) == datetime(2026, 10, 18, 2, 30)  # UTC+14, без tzinfo
    naive = datetime(2026, 10, 17, 12, 30)
    assert risk_export.to_local(naive) is naive
