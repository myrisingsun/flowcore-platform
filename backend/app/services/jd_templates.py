"""Типовая форма должностной инструкции (спринт 29): версии формы контура.

Форма — DOCX с метками (jd_render) и три текста разделов («Общие положения», «Права»,
«Ответственность»), по строке на пункт. Каждая правка — новая версия, прежние не меняются;
текущая — с наибольшей версией. Нет ни одной — версия 1 создаётся из jd_default.docx (через ту
же нормализацию, что и загрузка) и текстов по умолчанию. Версии создаются под блокировкой
контура. В change_log — только поле («file» / «sections») и номера версий: текстов разделов и
имени файла там нет."""

import asyncio
import os
import unicodedata
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.core.errors import AppError
from app.db.models import ChangeLog, JdTemplate, User
from app.services import jd_form
from app.services.documents import TEMPLATES_DIR
from app.services.jd_render import MARK_DESCRIPTIONS, check_template
from app.services.legal_import import contour_lock
from app.services.risk_evidence import BAD_TYPE, check_file

ENTITY = "jd_template"
ENTITY_KEY = "form"
SECTION_KEYS = ("general", "rights", "responsibility")
MAX_DOCX_BYTES = 5 * 1024 * 1024
DEFAULT_PATH = TEMPLATES_DIR / "jd_default.docx"
DEFAULT_FILE_NAME = "Типовая форма ДИ.docx"
DEFAULT_SECTIONS: dict[str, str] = {
    "general": "\n".join(
        (
            "Работник принимается на должность и освобождается от неё в порядке, установленном "
            "трудовым законодательством Российской Федерации и локальными актами организации.",
            "Работник подчиняется непосредственному руководителю и выполняет его поручения "
            "в пределах своих должностных обязанностей.",
            "В своей деятельности работник руководствуется законодательством Российской "
            "Федерации, внутренними документами организации и настоящей инструкцией.",
            "На период отсутствия работника его обязанности исполняет лицо, назначенное "
            "в установленном порядке.",
        )
    ),
    "rights": "\n".join(
        (
            "Запрашивать у других подразделений информацию и документы, необходимые для "
            "исполнения должностных обязанностей.",
            "Вносить руководителю предложения по совершенствованию работы в своей области.",
            "Требовать от работодателя создания условий, необходимых для исполнения "
            "должностных обязанностей.",
            "Повышать квалификацию в порядке, установленном в организации.",
        )
    ),
    "responsibility": "\n".join(
        (
            "За неисполнение или ненадлежащее исполнение своих должностных обязанностей — "
            "в пределах, определённых трудовым законодательством Российской Федерации.",
            "За причинение материального ущерба организации — в пределах, определённых "
            "трудовым и гражданским законодательством Российской Федерации.",
            "За разглашение сведений, составляющих коммерческую тайну, и персональных данных, "
            "ставших известными в связи с исполнением обязанностей.",
            "За нарушение правил внутреннего трудового распорядка и требований охраны труда.",
        )
    ),
}


async def _latest(
    session: AsyncSession, contour: str, *, with_docx: bool = True
) -> JdTemplate | None:
    """Последняя версия; файл (до 5 МБ) читается только по требованию (with_docx)."""
    stmt = (
        select(JdTemplate)
        .where(JdTemplate.contour == contour)
        .order_by(JdTemplate.version.desc())
        .limit(1)
    )
    if not with_docx:
        stmt = stmt.options(defer(JdTemplate.docx))
    return (await session.execute(stmt)).scalar_one_or_none()


async def _locked_latest(
    session: AsyncSession, contour: str, *, with_docx: bool = True
) -> JdTemplate:
    """Текущая версия под блокировкой контура; её нет — версия 1 по умолчанию (flush, без
    commit: блокировка снимается вместе с транзакцией)."""
    await contour_lock(session, contour)
    row = await _latest(session, contour, with_docx=with_docx)
    if row is None:
        row = JdTemplate(
            contour=contour,
            version=1,
            file_name=DEFAULT_FILE_NAME,
            docx=await asyncio.to_thread(_default_form),
            sections=dict(DEFAULT_SECTIONS),
            created_by=None,
        )
        session.add(row)
        await session.flush()
    return row


async def current(session: AsyncSession, contour: str, *, with_docx: bool = True) -> JdTemplate:
    """Текущая версия формы контура; первая выдача создаёт версию 1 из формы по умолчанию.
    Без with_docx файл не читается: обращаться к row.docx нельзя (ответ только с метаданными)."""
    row = await _latest(session, contour, with_docx=with_docx)
    if row is None:
        row = await _locked_latest(session, contour, with_docx=with_docx)  # мог успеть другой
        await session.commit()
    return row


async def _add_version(
    session: AsyncSession,
    contour: str,
    user: User,
    field: str,
    *,
    file_name: str | None = None,
    docx: bytes | None = None,
    sections: dict[str, str] | None = None,
) -> JdTemplate:
    """Новая версия: переданное заменяется, остальное — как в текущей (файл прежней версии
    читается, только если он переносится в новую)."""
    prev = await _locked_latest(session, contour, with_docx=docx is None)
    row = JdTemplate(
        contour=contour,
        version=prev.version + 1,
        file_name=prev.file_name if file_name is None else file_name,
        docx=prev.docx if docx is None else docx,
        sections=dict(prev.sections) if sections is None else sections,
        created_by=user.id,
    )
    session.add(row)
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user.id,
            entity=ENTITY,
            entity_key=ENTITY_KEY,
            field=field,
            old_value=str(prev.version),
            new_value=str(row.version),
        )
    )
    await session.commit()
    return row


async def set_sections(
    session: AsyncSession, contour: str, sections: dict[str, str], user: User
) -> JdTemplate:
    """Правка текстов разделов: новая версия с прежним DOCX."""
    return await _add_version(session, contour, user, "sections", sections=sections)


def _clean_name(file_name: str) -> str:
    """Имя без каталогов и управляющих символов; расширение .docx сохраняется."""
    name = os.path.basename(file_name.replace("\\", "/"))
    name = "".join(c for c in name if unicodedata.category(c) not in ("Cc", "Cf")).strip()
    return name[: -len(".docx")][:250].rstrip() + ".docx"


def _prepared(data: bytes, now: datetime | None = None) -> bytes:
    """Нормализация и пробная подстановка (в потоке): jd_form.normalize (поля без кода, кроме
    номера страницы; новые свойства с датами now — по умолчанию сейчас; без людей, примечаний,
    customXml и частей вне связей), затем постусловие на нормализованных байтах — именно они
    хранятся — и пробная подстановка образца с тем же постусловием на результате."""
    normalized = jd_form.normalize(data, now or datetime.now(UTC))
    jd_form.assert_normalized(normalized)
    check_template(normalized)
    return normalized


def _default_form() -> bytes:
    return _prepared(DEFAULT_PATH.read_bytes())


async def upload(
    session: AsyncSession, contour: str, file_name: str, data: bytes, user: User
) -> JdTemplate:
    """Загрузка формы: .docx до 5 МБ (распакованный — до 20 МБ, XML-часть — до 2 МБ) без
    макросов и ActiveX; части и связи — только из allowlist; хранится нормализованная форма
    (jd_form.normalize: поля Word, кроме номеров страниц, — их текст; без автора, людей,
    примечаний и прочих личных свойств), проверенная постусловием (jd_form.assert_normalized);
    метки только из MARKS, конструкции без выхода из песочницы; новая версия с текущими
    разделами."""
    if len(data) > MAX_DOCX_BYTES:
        raise AppError(413, "Размер файла превышает 5 МБ", title="Файл слишком большой")
    if not file_name.lower().endswith(".docx"):
        raise AppError(422, "Форма принимается только в формате .docx")
    jd_form.check_archive(data)  # оглавление архива — до любого разбора XML
    try:
        check_file(file_name, data)
    except AppError as exc:
        if exc.detail == BAD_TYPE:  # сообщение общей проверки перечисляет другие форматы
            raise AppError(422, "Файл не является документом .docx") from None
        raise
    cleaned = await asyncio.to_thread(_prepared, data)
    return await _add_version(
        session, contour, user, "file", file_name=_clean_name(file_name), docx=cleaned
    )


async def versions(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Версии контура от новой к старой; сами файлы и тексты разделов не читаются."""
    stmt = (
        select(
            JdTemplate.version,
            JdTemplate.file_name,
            JdTemplate.created_at,
            User.login.label("created_by"),
        )
        .outerjoin(User, User.id == JdTemplate.created_by)
        .where(JdTemplate.contour == contour)
        .order_by(JdTemplate.version.desc())
    )
    rows = (await session.execute(stmt)).mappings().all()
    if not rows:
        await current(session, contour, with_docx=False)
        rows = (await session.execute(stmt)).mappings().all()
    return [dict(r) for r in rows]


def out(row: JdTemplate) -> dict[str, Any]:
    return {
        "version": row.version,
        "file_name": row.file_name,
        "sections": row.sections,
        "created_at": row.created_at,
        "marks": [{"name": name, "description": d} for name, d in MARK_DESCRIPTIONS.items()],
    }
