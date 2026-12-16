"""«Сегодня» сервиса — по часовому поясу из настроек (TIMEZONE, по умолчанию Europe/Moscow),
а не по поясу контейнера (UTC): после 21:00 UTC в Москве уже следующий день. Домен получает
дату аргументом."""

from datetime import date, datetime
from zoneinfo import ZoneInfo

from app.core.config import get_settings


def today_local() -> date:
    return datetime.now(ZoneInfo(get_settings().TIMEZONE)).date()


def now_local() -> datetime:
    """Текущее время по часовому поясу сервиса (TIMEZONE)."""
    return datetime.now(ZoneInfo(get_settings().TIMEZONE))


def local_date(value: datetime | None) -> date | None:
    """Дата отметки времени по часовому поясу сервиса (TIMEZONE)."""
    return value.astimezone(ZoneInfo(get_settings().TIMEZONE)).date() if value else None
