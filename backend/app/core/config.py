from functools import lru_cache
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Конфигурация из переменных окружения. Значений по умолчанию для секретов нет."""

    model_config = SettingsConfigDict(extra="ignore", case_sensitive=True)

    DATABASE_URL: str
    SECRET_KEY: str = Field(min_length=32)
    ADMIN_LOGIN: str | None = None
    ADMIN_PASSWORD: str | None = None
    ENV: Literal["local", "staging", "prod"] = "local"
    COOKIE_SECURE: bool = True
    LOG_LEVEL: str = "INFO"
    SEED_DIR: str | None = None  # каталог seed; по умолчанию /app/seed или docs/seed
    # доказательства исполнения мероприятий рисков (отдельный том): <каталог>/<контур>/<uuid>
    RISK_EVIDENCE_DIR: str = "/data/risk-evidence"
    # результаты заданий очереди (том jobs_data, хранение 7 дней): <каталог>/<контур>/<id>.<ext>
    JOBS_DIR: str = "/data/jobs"
    # часовой пояс «сегодня» сервиса (просрочка, сроки, дайджест): IANA-имя
    TIMEZONE: str = "Europe/Moscow"
    # очистка всех данных из админки (S49, ADR-38): только демо-стенд; на prod не задаётся
    ALLOW_DATA_RESET: bool = False

    @field_validator("TIMEZONE")
    @classmethod
    def _check_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)  # неизвестный пояс — ошибка при старте
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError(f"Неизвестный часовой пояс: {value}") from None
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
