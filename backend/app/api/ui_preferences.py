"""Настройки интерфейса текущего пользователя (спринт 25): столбцы таблиц.

Не доменные данные контура (ADR-08): заголовок X-Contour не нужен, доступ — любой
аутентифицированной роли, только к своим настройкам. Cache-Control: no-store (main.py).
"""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.models import UiPreference, User
from app.db.session import get_session
from app.services import ui_preferences as service

router = APIRouter(prefix="/me/ui-preferences", tags=["ui-preferences"])

KEY_PATTERN = r"^table:[a-z0-9][a-z0-9._-]{0,100}$"
PREFIX_PATTERN = r"^table:[a-z0-9._-]{0,100}$"
COLUMN_PATTERN = r"^[A-Za-z0-9_.-]{1,64}$"
MAX_COLUMNS = 100

ColumnKey = Annotated[str, Field(pattern=COLUMN_PATTERN)]
Width = Annotated[int, Field(strict=True, ge=40, le=2000)]
PrefKey = Annotated[
    str,
    Path(
        pattern=KEY_PATTERN,
        description="Ключ настройки: table:<идентификатор таблицы>",
        examples=["table:risk.registry"],
    ),
]


class TablePreferenceIn(BaseModel):
    """Столбцы таблицы: скрытые (ключи столбцов) и ширины в px."""

    model_config = ConfigDict(extra="forbid")

    hidden: list[ColumnKey] = Field(default_factory=list, max_length=MAX_COLUMNS)
    widths: dict[ColumnKey, Width] = Field(default_factory=dict, max_length=MAX_COLUMNS)

    @field_validator("hidden", mode="before")
    @classmethod
    def _dedupe_hidden(cls, v: Any) -> Any:
        """Дубликаты убираются (порядок сохраняется) до проверки лимита."""
        if isinstance(v, list) and all(isinstance(x, str) for x in v):
            return list(dict.fromkeys(v))
        return v


class TablePreferenceOut(BaseModel):
    hidden: list[str]
    widths: dict[str, int]


class UiPreferenceOut(BaseModel):
    key: str
    value: TablePreferenceOut
    updated_at: datetime


def _out(pref: UiPreference) -> dict[str, Any]:
    return {"key": pref.key, "value": pref.value, "updated_at": pref.updated_at}


@router.get("", response_model=list[UiPreferenceOut])
async def list_preferences(
    prefix: Annotated[
        str,
        Query(pattern=PREFIX_PATTERN, description="Префикс ключа, например table:"),
    ] = "table:",
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Свои настройки с ключом на префикс (предзагрузка всех таблиц одним запросом)."""
    return [_out(p) for p in await service.list_by_prefix(session, user.id, prefix)]


@router.get(
    "/{key}",
    response_model=UiPreferenceOut,
    responses={404: {"description": "Настройка не сохранялась"}},
)
async def get_preference(
    key: PrefKey,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Своя настройка; 404 — не сохранялась (вид по умолчанию)."""
    return _out(await service.get(session, user.id, key))


@router.put(
    "/{key}",
    response_model=UiPreferenceOut,
    responses={409: {"description": "Превышен лимит настроек на пользователя"}},
)
async def put_preference(
    key: PrefKey,
    body: TablePreferenceIn,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Сохранить (upsert). Не более 200 настроек на пользователя — иначе 409."""
    return _out(await service.put(session, user.id, key, body.model_dump()))


@router.delete("/{key}", status_code=204)
async def delete_preference(
    key: PrefKey,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Сброс к виду по умолчанию; нет настройки — тоже 204."""
    await service.delete(session, user.id, key)
