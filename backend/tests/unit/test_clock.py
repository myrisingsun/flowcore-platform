"""«Сегодня» сервиса — по часовому поясу из настроек (TIMEZONE, по умолчанию Europe/Moscow)."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError

from app.core.clock import today_local
from app.core.config import Settings, get_settings


@pytest.fixture
def tz(monkeypatch: pytest.MonkeyPatch):  # type: ignore[no-untyped-def]
    def use(name: str | None) -> None:
        if name is None:
            monkeypatch.delenv("TIMEZONE", raising=False)
        else:
            monkeypatch.setenv("TIMEZONE", name)
        get_settings.cache_clear()

    yield use
    get_settings.cache_clear()


def test_today_by_service_timezone(tz) -> None:  # type: ignore[no-untyped-def]
    tz(None)
    assert get_settings().TIMEZONE == "Europe/Moscow"
    assert today_local() == datetime.now(ZoneInfo("Europe/Moscow")).date()
    # пояса по разные стороны линии смены дат: «сегодня» разное
    tz("Pacific/Kiritimati")
    east = today_local()
    tz("Etc/GMT+12")
    west = today_local()
    assert (east - west).days in (1, 2)


def test_unknown_timezone_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TIMEZONE", "Mars/Olympus")
    with pytest.raises(ValidationError):
        Settings()  # type: ignore[call-arg]
