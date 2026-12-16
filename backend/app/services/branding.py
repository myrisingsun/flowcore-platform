"""Логотип контура (спринт 31, ADR-21): режим default / hidden / custom и своё изображение.

Загрузка: только PNG и JPEG, не больше 1 МБ и 4000×4000 px; файл декодируется Pillow и
перекодируется в PNG без метаданных (EXIF, ICC, текстовые блоки) — полиглоты и SVG не проходят.
В change_log — поле logo и режим, байтов изображения нет.
"""

import asyncio
import uuid
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models import Branding, ChangeLog, Contour
from app.services import images

log = get_logger(__name__)

Mode = Literal["default", "hidden", "custom"]
DEFAULT: Mode = "default"
CUSTOM: Mode = "custom"
MAX_LOGO_BYTES = 1024 * 1024


async def get(session: AsyncSession, contour: str) -> Branding | None:
    """Настройка контура; None — стандартный логотип."""
    return await session.scalar(select(Branding).where(Branding.contour == contour))


def version(branding: Branding | None) -> int:
    """Версия для кэша клиента (?v=, ETag): updated_at в миллисекундах epoch, 0 — нет строки."""
    return 0 if branding is None else int(branding.updated_at.timestamp() * 1000)


def mode_of(branding: Branding | None) -> str:
    return DEFAULT if branding is None else branding.mode


async def lock_contour(session: AsyncSession, contour: str) -> None:
    """Блокировка строки контура: параллельные первые сохранения не упираются в PK branding.
    FOR NO KEY UPDATE не конфликтует с FOR KEY SHARE, т. е. не мешает вставкам строк со
    ссылкой на contours в других транзакциях."""
    await session.execute(
        select(Contour.code).where(Contour.code == contour).with_for_update(key_share=True)
    )


async def _locked_current(session: AsyncSession, contour: str) -> Branding | None:
    await lock_contour(session, contour)
    return await session.scalar(select(Branding).where(Branding.contour == contour))


async def _save(
    session: AsyncSession,
    contour: str,
    user_id: uuid.UUID,
    current: Branding | None,
    mode: Mode,
    image: tuple[bytes, int, int] | None,
) -> Branding:
    old = mode_of(current)
    if current is None:
        current = Branding(contour=contour)
        session.add(current)
    current.mode = mode
    current.image, current.width, current.height = image or (None, None, None)
    current.updated_by = user_id
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user_id,
            entity="branding",
            entity_key=contour,
            field="logo",
            old_value=old,
            new_value=mode,
        )
    )
    await session.commit()
    await session.refresh(current)
    log.info("branding_saved", extra={"contour": contour, "mode": mode})
    return current


async def set_mode(
    session: AsyncSession, contour: str, user_id: uuid.UUID, mode: Literal["default", "hidden"]
) -> Branding | None:
    """Стандартный или скрытый логотип; своё изображение удаляется."""
    current = await _locked_current(session, contour)
    if mode_of(current) == mode:
        # тот же режим (нет строки = default) — без изменений: у default / hidden изображения
        # нет, очищать нечего; блокировка снимается при закрытии сессии (rollback не нужен:
        # он сбросил бы загруженные атрибуты)
        return current
    return await _save(session, contour, user_id, current, mode, None)


async def upload(session: AsyncSession, contour: str, user_id: uuid.UUID, data: bytes) -> Branding:
    """Своё изображение: проверка, перекодирование в PNG, режим custom."""
    image = await asyncio.to_thread(images.reencode_png, data, MAX_LOGO_BYTES)
    current = await _locked_current(session, contour)
    return await _save(session, contour, user_id, current, CUSTOM, image)
