from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit
from app.api.schemas import (
    ItSystemDeleteOut,
    ItSystemFunctionIn,
    ItSystemIn,
    ItSystemOut,
    ItSystemPatch,
)
from app.core.errors import AppError
from app.db.models import User
from app.db.session import get_session
from app.services import it_systems

router = APIRouter(prefix="/it-systems", tags=["it-systems"])
admin = require_edit()


def _optional_empty_to_null(data: dict[str, Any]) -> dict[str, Any]:
    return {k: (None if v == "" and k != "name" else v) for k, v in data.items()}


@router.get("", response_model=list[ItSystemOut])
async def list_systems(
    q: str | None = None,
    active: bool | None = None,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Справочник ИТ-систем контура по наименованию; q — поиск по наименованию, вендору, типу."""
    return await it_systems.list_systems(session, contour, q, active)


@router.post("", response_model=ItSystemOut, status_code=201)
async def create_system(
    body: ItSystemIn,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая система; наименование уникально в контуре без учёта регистра (иначе 409)."""
    return await it_systems.create_system(
        session, contour, _optional_empty_to_null(body.model_dump()), user
    )


@router.get("/{system_id}", response_model=ItSystemOut)
async def get_system(
    system_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    s = await it_systems.get_system(session, contour, system_id)
    return await it_systems.system_out(session, contour, s)


@router.patch("/{system_id}", response_model=ItSystemOut)
async def update_system(
    system_id: int,
    body: ItSystemPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    data = _optional_empty_to_null(body.model_dump(exclude_unset=True))
    for required in ("name", "is_active"):
        if required in data and data[required] is None:
            raise AppError(422, f"Поле {required} не может быть пустым")
    return await it_systems.update_system(session, contour, system_id, data, user)


@router.delete("/{system_id}", response_model=ItSystemDeleteOut)
async def delete_system(
    system_id: int,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Удаление; если система связана с процессами (касание функционала или выбор в ИТ-оценке) —
    деактивация (is_active=false, deleted=false)."""
    return await it_systems.delete_system(session, contour, system_id, user)


@router.put("/{system_id}/functions", response_model=ItSystemOut)
async def set_functions(
    system_id: int,
    body: list[ItSystemFunctionIn],
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Касание функционала: процессы (№ БП из текущего перечня), которые покрывает система.
    Набор заменяется целиком; номер вне перечня или повтор — 422."""
    items = [i.model_dump() for i in body]
    return await it_systems.set_functions(session, contour, system_id, items, user)
