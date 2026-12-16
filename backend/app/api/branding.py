"""Логотип контура (спринт 31, ADR-21).

Настройка и изображение — любой роли своего контура, изменение — администратор сервиса
(/admin/settings/contours/{code}/logo, спринт 47). Изображение
запрашивается тегом <img> без заголовка X-Contour, поэтому контур — в пути, роль проверяется
вручную.
"""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ContourAccess, contour_access, get_current_user
from app.core.errors import AppError
from app.db.models import Branding, User
from app.db.session import get_session
from app.services import branding as service
from app.services.auth import user_contours

router = APIRouter(prefix="/branding", tags=["branding"])

PNG = "image/png"
_IMAGE_RESPONSES: dict[int | str, dict[str, object]] = {
    200: {"content": {PNG: {}}, "description": "Изображение PNG"},
    304: {"description": "Не изменилось (If-None-Match)"},
    404: {"description": "Своё изображение не задано"},
}


class BrandingOut(BaseModel):
    mode: Literal["default", "hidden", "custom"]
    version: int


def _out(branding: Branding | None) -> BrandingOut:
    return BrandingOut.model_validate(
        {"mode": service.mode_of(branding), "version": service.version(branding)}
    )


def _image(branding: Branding | None, if_none_match: str | None, cache_control: str) -> Response:
    if branding is None or branding.mode != service.CUSTOM or branding.image is None:
        raise AppError(404, "Своё изображение логотипа не задано")
    etag = f'"{service.version(branding)}"'
    headers = {"ETag": etag, "Cache-Control": cache_control, "X-Content-Type-Options": "nosniff"}
    if if_none_match == etag:
        return Response(status_code=304, headers=headers)
    return Response(branding.image, media_type=PNG, headers=headers)


@router.get("", response_model=BrandingOut)
async def get_branding(
    access: ContourAccess = Depends(contour_access),
    session: AsyncSession = Depends(get_session),
) -> BrandingOut:
    """Режим логотипа текущего контура и версия для ?v= (0 — стандартный, не менялся)."""
    return _out(await service.get(session, access.contour))


@router.get("/{contour}/logo.png", response_class=Response, responses=_IMAGE_RESPONSES)
async def get_logo(
    contour: str,
    if_none_match: Annotated[str | None, Header()] = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Своё изображение контура — пользователю с ролью в этом контуре."""
    if not any(r["code"] == contour for r in await user_contours(session, user)):
        raise AppError(403, "Нет доступа к контуру")
    # нужна авторизация: общие кэши (прокси) изображение не хранят
    return _image(await service.get(session, contour), if_none_match, "private, no-cache")
