"""Настройки сервиса и организаций (спринт 47): тексты и названия контуров.

Администратор сервиса (require_service_admin), вне контура; ответы /admin/* — no-store
(NO_STORE_PREFIXES). Анонимно — только /public/settings (название, подпись, версии слотов):
ни ПДн, ни служебных полей там нет. В change_log — имя поля, значений нет.
"""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Header, Response, UploadFile
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_service_admin
from app.core.errors import AppError
from app.db.models import Branding, Contour, User
from app.db.session import get_session
from app.services import branding
from app.services import service_settings as service

public_router = APIRouter(prefix="/public/settings", tags=["settings"])
admin_router = APIRouter(prefix="/admin/settings", tags=["settings"])
image_router = APIRouter(prefix="/public/images", tags=["settings"])

Stripped = Annotated[str, StringConstraints(strip_whitespace=True)]
ServiceName = Annotated[Stripped, StringConstraints(min_length=1, max_length=80)]
Tagline = Annotated[Stripped, StringConstraints(max_length=120)]
ContourName = Annotated[Stripped, StringConstraints(min_length=1, max_length=60)]
ShortName = Annotated[Stripped, StringConstraints(min_length=1, max_length=20)]
OrgName = Annotated[Stripped, StringConstraints(max_length=120)]


class PublicSettingsOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    service_name: str
    tagline: str
    images: dict[str, int]


class LogoOut(BaseModel):
    mode: Literal["default", "hidden", "custom"]
    version: int


class ContourSettingsOut(BaseModel):
    code: str
    name: str
    short_name: str
    org_name: str | None
    logo: LogoOut


class AdminSettingsOut(BaseModel):
    service_name: str
    tagline: str
    images: dict[str, int]
    contours: list[ContourSettingsOut]


class ServiceTextsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    service_name: ServiceName
    tagline: Tagline


class LogoModeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["default", "hidden"]


class ContourSettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: ContourName
    short_name: ShortName
    org_name: OrgName | None = None


async def admin_settings_out(session: AsyncSession) -> AdminSettingsOut:
    texts = await service.get_texts(session)
    contours = (await session.scalars(select(Contour).order_by(Contour.sort, Contour.code))).all()
    logos = {b.contour: b for b in (await session.scalars(select(Branding))).all()}
    return AdminSettingsOut(
        service_name=texts.service_name,
        tagline=texts.tagline,
        images=await service.image_versions(session),
        contours=[
            ContourSettingsOut(
                code=c.code,
                name=c.name,
                short_name=c.short_name,
                org_name=c.org_name,
                logo=LogoOut(
                    mode=branding.mode_of(logos.get(c.code)),  # type: ignore[arg-type]
                    version=branding.version(logos.get(c.code)),
                ),
            )
            for c in contours
        ],
    )


@public_router.get("", response_model=PublicSettingsOut)
async def get_public(
    response: Response, session: AsyncSession = Depends(get_session)
) -> PublicSettingsOut:
    """Название, подпись страницы входа и версии слотов изображений (0 — слот пуст)."""
    response.headers["Cache-Control"] = "no-cache"
    texts = await service.get_texts(session)
    return PublicSettingsOut(
        service_name=texts.service_name,
        tagline=texts.tagline,
        images=await service.image_versions(session),
    )


@admin_router.get("", response_model=AdminSettingsOut)
async def get_admin(
    _: User = Depends(require_service_admin), session: AsyncSession = Depends(get_session)
) -> AdminSettingsOut:
    return await admin_settings_out(session)


@admin_router.put("", response_model=AdminSettingsOut)
async def put_texts(
    body: ServiceTextsIn,
    user: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> AdminSettingsOut:
    """Название сервиса и подпись страницы входа (строки обрезаются по краям)."""
    await service.save_texts(session, user.id, body.service_name, body.tagline)
    return await admin_settings_out(session)


@admin_router.put("/contours/{code}", response_model=AdminSettingsOut)
async def put_contour(
    code: str,
    body: ContourSettingsIn,
    user: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> AdminSettingsOut:
    """Название, короткое название и организация контура; пустая организация — NULL."""
    await service.save_contour(
        session, user.id, code, body.name, body.short_name, body.org_name or None
    )
    return await admin_settings_out(session)


_IMAGE_RESPONSES: dict[int | str, dict[str, object]] = {
    200: {"content": {"image/png": {}, "image/jpeg": {}}, "description": "PNG или JPEG"},
    304: {"description": "Не изменилось (If-None-Match)"},
    404: {"description": "Слот не найден или пуст"},
}
_BAD_IMAGE: dict[int | str, dict[str, object]] = {
    422: {"description": "Не PNG/JPEG, больше лимита или 4000×4000 px, битый файл"}
}


@admin_router.post("/images/{slot}", response_model=AdminSettingsOut, responses=_BAD_IMAGE)
async def post_image(
    slot: str,
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> AdminSettingsOut:
    """Логотип (PNG до 1 МБ) или фото (до 10 МБ и 8192 px, хранится JPEG до 1280×2400)."""
    service.require_slot(slot)  # слот проверяется до чтения файла
    limit = service.MAX_LOGO_BYTES if slot == "login_logo" else service.MAX_PHOTO_BYTES
    data = await file.read(limit + 1)
    await service.save_image(session, user.id, slot, data)
    return await admin_settings_out(session)


@admin_router.delete("/images/{slot}", response_model=AdminSettingsOut)
async def delete_image(
    slot: str,
    user: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> AdminSettingsOut:
    await service.delete_image(session, user.id, slot)
    return await admin_settings_out(session)


@admin_router.post("/contours/{code}/logo", response_model=AdminSettingsOut, responses=_BAD_IMAGE)
async def post_contour_logo(
    code: str,
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> AdminSettingsOut:
    """Своё изображение логотипа контура: PNG или JPEG до 1 МБ, хранится как PNG."""
    await service.require_contour(session, code)
    data = await file.read(branding.MAX_LOGO_BYTES + 1)
    await branding.upload(session, code, user.id, data)
    return await admin_settings_out(session)


@admin_router.put("/contours/{code}/logo-mode", response_model=AdminSettingsOut)
async def put_contour_logo_mode(
    code: str,
    body: LogoModeIn,
    user: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> AdminSettingsOut:
    """Стандартный или скрытый логотип контура; своё изображение удаляется."""
    await service.require_contour(session, code)
    await branding.set_mode(session, code, user.id, body.mode)
    return await admin_settings_out(session)


@image_router.get("/{slot}", response_class=Response, responses=_IMAGE_RESPONSES)
async def get_public_image(
    slot: str,
    if_none_match: Annotated[str | None, Header()] = None,
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Изображение страницы входа, без авторизации."""
    service.require_slot(slot)
    row = await service.get_image_meta(session, slot)  # байты — только если ETag не совпал
    if row is None:
        raise AppError(404, "Изображение не задано")
    etag = f'"{int(row.updated_at.timestamp() * 1000)}"'
    headers = {"ETag": etag, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"}
    if if_none_match == etag:
        return Response(status_code=304, headers=headers)
    image = await service.get_image_bytes(session, slot)
    if image is None:
        raise AppError(404, "Изображение не задано")
    return Response(image, media_type=row.media_type, headers=headers)
