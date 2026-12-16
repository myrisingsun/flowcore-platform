"""Схема процесса — файл BPMN или PDF на карточке бизнес-процесса (спринт 53).

Один файл на (контур, № БП). Таблица process_diagrams без FK на processes: схема переживает
удаление ветки и появляется снова при создании процесса с тем же номером; каждая операция
сначала проверяет, что процесс есть в контуре. Тип определяется по содержимому, а не по
расширению; BPMN разбирается через defusedxml (без XXE и «billion laughs», не больше
MAX_ELEMENTS элементов). Подписи схемы могут содержать ФИО: ответы no-store, в логи и
change_log — только контур, id пользователя, номер процесса, тип и размер; имени файла и
подписей там нет."""

import asyncio
import hashlib
import io
from pathlib import PurePath
from typing import Any, Literal
from xml.etree.ElementTree import ParseError

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import iterparse
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, ProcessDiagram, User
from app.services import process_import

log = get_logger(__name__)

ENTITY = "process"
FIELD_UPLOAD = "diagram_upload"
FIELD_DELETE = "diagram_delete"
MAX_ELEMENTS = 200_000
NOT_LOADED = "Схема не загружена"

Kind = Literal["bpmn", "pdf"]

_MODEL = "{http://www.omg.org/spec/BPMN/20100524/MODEL}"
_DI = "{http://www.omg.org/spec/BPMN/20100524/DI}"
_BAD_TYPE = "Допускаются файлы BPMN (.bpmn) и PDF; содержимое должно соответствовать расширению"
_BROKEN = "Файл повреждён или слишком велик"
_NO_MARKUP = "В файле нет разметки схемы — выгрузите BPMN вместе с диаграммой или приложите PDF"


def detect_kind(filename: str, data: bytes) -> Kind:
    """Тип файла по расширению и содержимому; иначе AppError(422). Имя файла в текст ошибки
    не попадает."""
    ext = PurePath(filename).suffix.lower()
    if ext == ".pdf":
        if data.startswith(b"%PDF-"):
            return "pdf"
        raise AppError(422, _BAD_TYPE)
    if ext != ".bpmn" or data.startswith(b"%PDF-"):
        raise AppError(422, _BAD_TYPE)
    _check_bpmn(data)
    return "bpmn"


def _check_bpmn(data: bytes) -> None:
    count = 0
    open_diagrams = 0  # вложенность в BPMNDiagram: фигура считается только внутри диаграммы
    has_shape = False
    try:
        for event, el in iterparse(io.BytesIO(data), events=("start", "end"), forbid_dtd=True):
            if event == "end":
                if el.tag == f"{_DI}BPMNDiagram":
                    open_diagrams -= 1
                continue
            count += 1
            if count > MAX_ELEMENTS:
                raise AppError(422, _BROKEN)
            if count == 1 and el.tag != f"{_MODEL}definitions":
                raise AppError(422, _BAD_TYPE)
            if el.tag == f"{_DI}BPMNDiagram":
                open_diagrams += 1
            elif el.tag == f"{_DI}BPMNShape" and open_diagrams > 0:
                has_shape = True
    except (ParseError, DefusedXmlException, ValueError):
        raise AppError(422, _BROKEN) from None
    if not has_shape:
        raise AppError(422, _NO_MARKUP)


async def _row(session: AsyncSession, contour: str, number: str) -> ProcessDiagram | None:
    return await session.get(ProcessDiagram, (contour, number))


async def _meta(session: AsyncSession, d: ProcessDiagram) -> dict[str, Any]:
    login = None
    if d.uploaded_by is not None:
        login = (await session.execute(select(User.login).where(User.id == d.uploaded_by))).scalar()
    return {
        "kind": d.kind,
        "filename": d.filename,
        "size": d.size,
        "uploaded_at": d.uploaded_at,
        "uploaded_by": login,
    }


async def get_file(session: AsyncSession, contour: str, number: str) -> ProcessDiagram:
    p = await process_import.get_process(session, contour, number)
    d = await _row(session, contour, p.number)
    if d is None:
        raise AppError(404, NOT_LOADED)
    return d


async def get_meta(session: AsyncSession, contour: str, number: str) -> dict[str, Any]:
    return await _meta(session, await get_file(session, contour, number))


def _journal(
    contour: str, user: User, number: str, field: str, *, old: str | None, new: str | None
) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=ENTITY,
        entity_key=number,
        field=field,
        old_value=old,
        new_value=new,
        comment=None,
    )


async def upload(
    session: AsyncSession, contour: str, number: str, filename: str, data: bytes, user: User
) -> dict[str, Any]:
    p = await process_import.get_process(session, contour, number)
    kind = await asyncio.to_thread(detect_kind, filename, data)
    values = {
        "contour": contour,
        "number": p.number,
        "kind": kind,
        "filename": filename[:255],
        "content": data,
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "uploaded_by": user.id,
    }
    stmt = insert(ProcessDiagram).values(**values)
    stmt = stmt.on_conflict_do_update(
        index_elements=["contour", "number"],
        set_={k: v for k, v in values.items() if k not in ("contour", "number")}
        | {"uploaded_at": func.now()},
    )
    await session.execute(stmt)
    session.add(_journal(contour, user, p.number, FIELD_UPLOAD, old=None, new=kind))
    await session.commit()
    log.info(
        "process_diagram_upload",
        extra={
            "contour": contour,
            "user_id": str(user.id),
            "number": p.number,
            "kind": kind,
            "size": len(data),
        },
    )
    return await get_meta(session, contour, p.number)


async def delete(session: AsyncSession, contour: str, number: str, user: User) -> None:
    d = await get_file(session, contour, number)
    kind = d.kind
    await session.delete(d)
    session.add(_journal(contour, user, d.number, FIELD_DELETE, old=kind, new=None))
    await session.commit()
    log.info(
        "process_diagram_delete",
        extra={"contour": contour, "user_id": str(user.id), "number": d.number, "kind": kind},
    )
