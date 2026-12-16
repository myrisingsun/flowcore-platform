"""Ссылки на нормативные документы и схемы процесса (спринт 27): только ссылки http(s), до 50
на процесс. Без FK на processes — связь по (contour, process_number), ссылки переживают
перезагрузку перечня. В change_log и логи — только факт и id ссылки, без URL и названия."""

from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, ProcessLink, User
from app.services import process_import

log = get_logger(__name__)

ENTITY = "process"
FIELD = "link"
MAX_LINKS = 50


def check_url(url: str) -> str:
    """http(s)-ссылка с хостом, без учётных данных; хранится нормализованной (geturl).
    Значение в текст ошибки не попадает."""
    url = url.strip()
    if any(ord(c) <= 32 or ord(c) == 127 for c in url):
        raise AppError(422, "Ссылка содержит пробелы или управляющие символы")
    try:
        parts = urlsplit(url)
        host = parts.hostname
        user, password = parts.username, parts.password
        parts.port  # noqa: B018  (неверный порт — ValueError)
    except ValueError:
        raise AppError(422, "Некорректная ссылка") from None
    if parts.scheme not in ("http", "https") or not host:
        raise AppError(422, "Ссылка должна начинаться с http:// или https://")
    if user is not None or password is not None:
        raise AppError(422, "Ссылка не должна содержать имя пользователя или пароль")
    return parts.geturl()


async def list_links(session: AsyncSession, contour: str, number: str) -> list[ProcessLink]:
    p = await process_import.get_process(session, contour, number)  # 404 вне перечня контура
    rows = await session.execute(
        select(ProcessLink)
        .where(ProcessLink.contour == contour, ProcessLink.process_number == p.number)
        .order_by(ProcessLink.kind, ProcessLink.id)
    )
    return list(rows.scalars())


def _journal(contour: str, user: User, number: str, comment: str) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=ENTITY,
        entity_key=number,
        field=FIELD,
        old_value=None,
        new_value=None,
        comment=comment,
    )


async def add_link(
    session: AsyncSession, contour: str, number: str, data: dict[str, Any], user: User
) -> ProcessLink:
    url = check_url(data["url"])
    title = data["title"].strip()
    if not title:
        raise AppError(422, "Укажите название ссылки")
    # блокировка перечня контура: лимит ссылок не обходится параллельными запросами
    await process_import.contour_lock(session, contour)
    p = await process_import.get_process(session, contour, number)
    count = (
        await session.execute(
            select(func.count()).where(
                ProcessLink.contour == contour, ProcessLink.process_number == p.number
            )
        )
    ).scalar_one()
    if count >= MAX_LINKS:
        raise AppError(422, f"У процесса не больше {MAX_LINKS} ссылок")
    link = ProcessLink(
        contour=contour,
        process_number=p.number,
        kind=data["kind"],
        title=title,
        url=url,
        created_by=user.id,
    )
    session.add(link)
    await session.flush()
    session.add(_journal(contour, user, p.number, f"добавлена ссылка №{link.id}"))
    await session.commit()
    await session.refresh(link)
    log.info("process_link_added", extra={"contour": contour, "number": p.number, "id": link.id})
    return link


async def delete_link(
    session: AsyncSession, contour: str, number: str, link_id: int, user: User
) -> None:
    link = await session.get(ProcessLink, link_id)
    if (
        link is None
        or link.contour != contour
        or link.process_number != process_import.normalize_number(number)
    ):
        raise AppError(404, "Ссылка не найдена")
    await session.delete(link)
    session.add(_journal(contour, user, link.process_number, f"удалена ссылка №{link_id}"))
    await session.commit()
    log.info(
        "process_link_deleted",
        extra={"contour": contour, "number": link.process_number, "id": link_id},
    )
