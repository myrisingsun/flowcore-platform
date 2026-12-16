"""Настройки сервиса и организаций (спринт 47): название и подпись, слоты страницы входа,
названия контуров. В change_log — только имя поля, значений нет (свободные тексты)."""

import asyncio
import uuid
from dataclasses import dataclass

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, Contour, ServiceImage, ServiceSettings
from app.services import branding, images

log = get_logger(__name__)

DEFAULT_SERVICE_NAME = "Расчёт численности"
DEFAULT_TAGLINE = "HR-функция · внутренний инструмент"
SLOTS: tuple[str, ...] = ("login_logo", "login_photo_1", "login_photo_2", "login_photo_3")
SETTINGS_ID = 1
MAX_LOGO_BYTES = branding.MAX_LOGO_BYTES
MAX_PHOTO_BYTES = 10 * 1024 * 1024  # загружаемый файл; хранится не больше MAX_PHOTO_STORED
MAX_PHOTO_STORED = 3 * 1024 * 1024


@dataclass(frozen=True)
class Texts:
    service_name: str
    tagline: str


async def get_texts(session: AsyncSession) -> Texts:
    row = await session.get(ServiceSettings, SETTINGS_ID)
    if row is None:
        return Texts(DEFAULT_SERVICE_NAME, DEFAULT_TAGLINE)
    return Texts(row.service_name, row.tagline)


def _log(session: AsyncSession, contour: str, user_id: uuid.UUID, key: str, field: str) -> None:
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user_id,
            entity="service",
            entity_key=key,
            field=field,
            old_value=None,
            new_value=None,
        )
    )


async def save_texts(
    session: AsyncSession, user_id: uuid.UUID, service_name: str, tagline: str
) -> Texts:
    """Сохраняет тексты (строка id=1 вставляется или обновляется); в журнал — изменившиеся поля."""
    old = await get_texts(session)
    row = await session.get(ServiceSettings, SETTINGS_ID, with_for_update=True)
    if row is None:
        row = ServiceSettings(id=SETTINGS_ID)
        session.add(row)
    row.service_name = service_name
    row.tagline = tagline
    row.updated_by = user_id
    for field, before, after in (
        ("service_name", old.service_name, service_name),
        ("tagline", old.tagline, tagline),
    ):
        if before != after:
            _log(session, "developer", user_id, "settings", field)
    await session.commit()
    log.info("service_settings_saved", extra={"user_id": str(user_id)})
    return Texts(service_name, tagline)


async def image_versions(session: AsyncSession) -> dict[str, int]:
    """Версия каждого слота (updated_at в мс, как у логотипа контура); 0 — слот пуст."""
    rows = await session.execute(select(ServiceImage.slot, ServiceImage.updated_at))
    found = {slot: int(updated.timestamp() * 1000) for slot, updated in rows.all()}
    return {slot: found.get(slot, 0) for slot in SLOTS}


async def save_contour(
    session: AsyncSession,
    user_id: uuid.UUID,
    code: str,
    name: str,
    short_name: str,
    org_name: str | None,
) -> Contour:
    """Название, короткое название и организация контура; неизвестный код — 404."""
    await branding.lock_contour(session, code)
    contour = await session.get(Contour, code, populate_existing=True)
    if contour is None:
        raise AppError(404, "Контур не найден")
    for field, value in (("name", name), ("short_name", short_name), ("org_name", org_name)):
        if getattr(contour, field) != value:
            setattr(contour, field, value)
            _log(session, code, user_id, code, field)
    await session.commit()
    log.info("contour_settings_saved", extra={"contour": code, "user_id": str(user_id)})
    return contour


async def org_label(session: AsyncSession, contour: str) -> str:
    """Название организации контура; не задано — название сервиса."""
    org = await session.scalar(select(Contour.org_name).where(Contour.code == contour))
    return org or (await get_texts(session)).service_name


def require_slot(slot: str) -> None:
    if slot not in SLOTS:
        raise AppError(404, "Слот изображения не найден")


async def get_image_meta(session: AsyncSession, slot: str) -> ServiceImage | None:
    """Строка слота без байтов изображения (для ETag и ответа 304)."""
    return await session.scalar(
        select(ServiceImage).options(defer(ServiceImage.image)).where(ServiceImage.slot == slot)
    )


async def get_image_bytes(session: AsyncSession, slot: str) -> bytes | None:
    return await session.scalar(select(ServiceImage.image).where(ServiceImage.slot == slot))


async def save_image(session: AsyncSession, user_id: uuid.UUID, slot: str, data: bytes) -> None:
    """Логотип — PNG до 1 МБ, фото — до 10 МБ, хранится JPEG до 3 МБ и 1280×2400; слот целиком."""
    require_slot(slot)
    if slot == "login_logo":
        encoded = await asyncio.to_thread(images.reencode_png, data, MAX_LOGO_BYTES)
        media_type = "image/png"
    else:
        encoded = await asyncio.to_thread(
            images.reencode_jpeg, data, MAX_PHOTO_BYTES, max_out_bytes=MAX_PHOTO_STORED
        )
        media_type = "image/jpeg"
    blob, width, height = encoded
    values = {
        "image": blob,
        "media_type": media_type,
        "width": width,
        "height": height,
        "updated_by": user_id,
    }
    await session.execute(
        insert(ServiceImage)
        .values(slot=slot, **values)
        .on_conflict_do_update(index_elements=["slot"], set_={**values, "updated_at": func.now()})
    )
    _log(session, "developer", user_id, f"image:{slot}", "image")
    await session.commit()
    log.info("service_image_saved", extra={"slot": slot, "user_id": str(user_id)})


async def delete_image(session: AsyncSession, user_id: uuid.UUID, slot: str) -> None:
    require_slot(slot)
    deleted = await session.execute(delete(ServiceImage).where(ServiceImage.slot == slot))
    if deleted.rowcount:  # type: ignore[attr-defined]
        _log(session, "developer", user_id, f"image:{slot}", "image")
    await session.commit()
    log.info("service_image_deleted", extra={"slot": slot, "user_id": str(user_id)})


async def require_contour(session: AsyncSession, code: str) -> None:
    if await session.get(Contour, code) is None:
        raise AppError(404, "Контур не найден")
