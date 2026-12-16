"""Данные сервиса (S49, ADR-38): счётчики и очистка всех данных — администратор сервиса.

Очистка — только при флаге сервера ALLOW_DATA_RESET: проверка — зависимостью, поэтому 403
флага приходит раньше 422 тела (порядок отказов спецификации). Вне контура; ответы
/admin/* — no-store (NO_STORE_PREFIXES)."""

from dataclasses import asdict

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_service_admin
from app.api.schemas import DataResetIn, DataStateOut
from app.db.models import User
from app.db.session import get_session
from app.services import data_reset

router = APIRouter(prefix="/admin/data", tags=["admin-data"])

_RESET_RESPONSES: dict[int | str, dict[str, object]] = {
    403: {"description": "Не администратор сервиса или очистка выключена на сервере"},
    409: {"description": "Очистка уже идёт, есть активные задания или таблицы заняты"},
}


def _out(state: data_reset.DataState) -> DataStateOut:
    return DataStateOut.model_validate(asdict(state))


async def require_reset_allowed(user: User = Depends(require_service_admin)) -> User:
    """Администратор сервиса и флаг сервера: зависимости FastAPI выполняются до разбора тела."""
    data_reset.ensure_allowed()
    return user


@router.get("", response_model=DataStateOut)
async def get_state(
    _: User = Depends(require_service_admin), session: AsyncSession = Depends(get_session)
) -> DataStateOut:
    """Флаг сервера, активные задания и счётчики контуров."""
    return _out(await data_reset.data_state(session))


@router.post("/reset", response_model=DataStateOut, responses=_RESET_RESPONSES)
async def reset(
    body: DataResetIn,
    user: User = Depends(require_reset_allowed),
    session: AsyncSession = Depends(get_session),
) -> DataStateOut:
    """Стирает данные обоих контуров и загружает конфигурацию расчёта из seed; mode=demo —
    затем демо-набор. Пользователи, настройки сервиса, логотипы и фото сохраняются."""
    return _out(await data_reset.reset_data(session, user, body.mode))
