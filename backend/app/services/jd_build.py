"""Сборка должностных инструкций (спринт 29): выбор юридических должностей, контекст формы, DOCX.

Сборка в два этапа. prepare_documents читает всё из БД (legal_positions.contexts_data:
оргструктура читается один раз, содержание управленческой — один раз на связанную должность),
строит контексты формы и заранее назначает пути в архиве с неповторяющимися именами на весь
пакет. render_document подставляет данные в форму по одной должности: чистая работа процессора,
без БД и сессии, вызывается из asyncio.to_thread (поэтому очередь может отдавать прогресс по
документам). build_documents — оба этапа подряд. Ошибка формы на данных любой должности — 422
с названием должности и причиной без значений данных. ФИО в ДИ нет: из оргструктуры берутся
только название, департамент и блок управленческой должности."""

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any

from jinja2 import TemplateSyntaxError, UndefinedError
from jinja2.exceptions import SecurityError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import JdTemplate, LegalPosition
from app.domain.legal import format_rate, safe_component, safe_filename, split_lines
from app.services import legal_positions
from app.services.jd_form import assert_normalized
from app.services.jd_render import render_docx
from app.services.jd_templates import SECTION_KEYS

log = get_logger(__name__)

EMPTY_SELECTION = "Нет юридических должностей для формирования"
NO_SUBDIVISION = "Без подразделения"
NO_ENTITY = "Без юрлица"
MAX_ID = 2**63 - 1  # BigInteger
# роли должности в процессе (reference.POSITION_ROLES) -> текст ДИ
ROLE_LABELS: dict[str, str] = {
    "process_owner": "владелец процесса",
    "process_manager": "менеджер процесса",
    "process_methodologist": "методолог процесса",
    "owner": "владеет по матрице",
    "participant": "участвует по матрице",
}
_RENDER_FAILED = "не удалось подставить данные"
_FORBIDDEN_OUTPUT = "недопустимые элементы документа"

Rendered = tuple[str, bytes, bool]  # путь в архиве, DOCX, без связи с управленческой


def _empty() -> AppError:
    return AppError(422, EMPTY_SELECTION)


def _text(scope: Mapping[str, Any], name: str, title: str, *, required: bool = True) -> str:
    value = scope.get(name)
    if not isinstance(value, str) or (required and not value):
        raise AppError(422, f"Укажите {title}")
    return value


async def select_positions(
    session: AsyncSession, contour: str, scope: Mapping[str, Any]
) -> list[LegalPosition]:
    """Активные юридические должности контура по области формирования:
    single (id), subdivision (legal_entity + subdivision; пустое — без подразделения),
    legal_entity, all. Порядок: юрлицо, подразделение, название. Пусто — 422; единственная
    должность чужого контура или несуществующая — 404, как везде."""
    kind = scope.get("kind")
    stmt = select(LegalPosition).where(LegalPosition.contour == contour)
    if kind == "single":
        lp_id = scope.get("id")
        if not isinstance(lp_id, int) or isinstance(lp_id, bool) or not 0 < lp_id <= MAX_ID:
            raise AppError(422, "Укажите юридическую должность")
        lp = (await session.execute(stmt.where(LegalPosition.id == lp_id))).scalar_one_or_none()
        if lp is None:
            raise AppError(404, "Юридическая должность не найдена")
        if not lp.is_active:
            raise _empty()
        return [lp]
    if kind == "subdivision":
        entity = _text(scope, "legal_entity", "юридическое лицо")
        sub = _text(scope, "subdivision", "подразделение", required=False)
        stmt = stmt.where(LegalPosition.legal_entity == entity, LegalPosition.subdivision == sub)
    elif kind == "legal_entity":
        stmt = stmt.where(
            LegalPosition.legal_entity == _text(scope, "legal_entity", "юридическое лицо")
        )
    elif kind != "all":
        raise AppError(422, "Неизвестная область формирования")
    rows = (await session.execute(stmt.where(LegalPosition.is_active.is_(True)))).scalars()
    positions = sorted(rows, key=lambda p: (p.legal_entity, p.subdivision, p.name, p.id))
    if not positions:
        raise _empty()
    return positions


def _scalar(value: Any) -> Any:
    """Значение метки: None (процесс матрицы без записи в перечне, пустое поле) — пустая
    строка, иначе jinja напечатает «None»."""
    return "" if value is None else value


def context_for(
    lp: LegalPosition, data: Mapping[str, Any], sections: Mapping[str, str], today: date
) -> tuple[dict[str, Any], bool]:
    """Контекст формы (jd_render.MARKS) и признак «без связи» (нет управленческой должности).
    data — {management, suggested} из legal_positions.contexts_data. Функции и требования:
    собственная правка юридической должности, если в ней есть текст, иначе то, что даёт
    управленческая. Списки — по строкам, пустые строки отброшены; отсутствующие значения —
    пустые строки."""
    management: Mapping[str, Any] | None = data["management"]
    suggested: Mapping[str, Any] = data["suggested"]
    ctx: dict[str, Any] = {
        "legal_entity": _scalar(lp.legal_entity),
        "subdivision": _scalar(lp.subdivision),
        "position": _scalar(lp.name),
        "rate": format_rate(lp.rate),
        "management_position": _scalar(management["name"]) if management else "",
        "department": _scalar(management["department"]) if management else "",
        "block": _scalar(management["block"]) if management else "",
        "functions": split_lines(lp.functions) or split_lines(suggested["functions"]),
        "requirements": split_lines(lp.requirements) or split_lines(suggested["requirements"]),
        "processes": [
            {
                "number": _scalar(p["number"]),
                "name": _scalar(p["name"]),
                "roles": ", ".join(ROLE_LABELS.get(r, r) for r in p["roles"] or ()),
            }
            for p in suggested["processes"]
        ],
        "date": today.strftime("%d.%m.%Y"),
    }
    ctx.update({key: split_lines(sections.get(key)) for key in SECTION_KEYS})
    return ctx, management is None


def _reason(exc: Exception) -> str:
    """Причина ошибки формы словами: текст исключения содержит значения данных — не берётся."""
    if isinstance(exc, UndefinedError):
        return "обращение к несуществующему полю"
    if isinstance(exc, SecurityError):
        return "недопустимая конструкция"
    if isinstance(exc, TemplateSyntaxError):
        return "синтаксическая ошибка"
    return _RENDER_FAILED


@dataclass(frozen=True)
class PreparedItem:
    path: str  # путь в архиве: `<юрлицо>/<подразделение>/<файл>`
    name: str  # название юридической должности (для сообщения об ошибке формы)
    context: dict[str, Any]
    without_link: bool


@dataclass(frozen=True)
class PreparedBatch:
    """Всё нужное для подстановки без БД: DOCX формы и документы по порядку должностей."""

    template: bytes
    items: list[PreparedItem]


async def prepare_documents(
    session: AsyncSession,
    contour: str,
    positions: Sequence[LegalPosition],
    template: JdTemplate,
    today: date | None = None,
) -> PreparedBatch:
    """Все чтения из БД и всё, что считается заранее: данные пакета (contexts_data), контексты
    формы, пути в архиве. Имена файлов не повторяются на весь пакет (без учёта регистра), пустое
    подразделение — каталог «Без подразделения». Дата — today или сегодня по часовому поясу
    сервиса (core.clock). У template файл должен быть загружен: jd_templates.current(...,
    with_docx=True)."""
    day = today or today_local()
    data = await legal_positions.contexts_data(session, contour, positions)
    taken: set[str] = set()
    items: list[PreparedItem] = []
    for lp in positions:
        ctx, without_link = context_for(lp, data[lp.id], template.sections, day)
        file_name = safe_filename([lp.legal_entity, lp.subdivision, lp.name], "docx", taken)
        path = "/".join(
            (
                safe_component(lp.legal_entity, NO_ENTITY),
                safe_component(lp.subdivision, NO_SUBDIVISION),
                file_name,
            )
        )
        items.append(PreparedItem(path, lp.name, ctx, without_link))
    return PreparedBatch(template.docx, items)


def render_document(batch: PreparedBatch, index: int) -> Rendered:
    """DOCX одной должности пакета: (путь в архиве, DOCX, без связи). Без БД и сессии — только
    процессор, вызывается из asyncio.to_thread. Любая ошибка подстановки — ошибка формы
    администратора: AppError 422 с названием должности и причиной без значений данных.
    Подставленный документ проверяется постусловием формы (jd_form.assert_normalized): поле,
    атрибут автора или внешняя ссылка, собранные меткой или значением данных, до LibreOffice и
    пользователя не доходят — ошибка формы без значений данных."""
    item = batch.items[index]
    try:
        data = render_docx(batch.template, item.context)
    except Exception as exc:  # форма администратора: любая ошибка подстановки — ошибка формы
        log.warning("jd_build_form_failed", extra={"error_type": type(exc).__name__})
        raise AppError(
            422, f"Ошибка формы при формировании ДИ «{item.name}»: {_reason(exc)}"
        ) from None
    try:
        assert_normalized(data)
    except AppError:  # причина может зависеть от данных — в текст ошибки не идёт
        log.warning("jd_build_forbidden_output", extra={"error_type": "AppError"})
        raise AppError(
            422, f"Ошибка формы при формировании ДИ «{item.name}»: {_FORBIDDEN_OUTPUT}"
        ) from None
    return item.path, data, item.without_link


def _render_all(batch: PreparedBatch) -> list[Rendered]:
    return [render_document(batch, i) for i in range(len(batch.items))]


async def build_documents(
    session: AsyncSession,
    contour: str,
    positions: Sequence[LegalPosition],
    template: JdTemplate,
    today: date | None = None,
) -> list[Rendered]:
    """DOCX по каждой должности: (путь `<юрлицо>/<подразделение>/<файл>` в архиве, DOCX,
    без связи). prepare_documents, затем подстановка всех документов в отдельном потоке."""
    batch = await prepare_documents(session, contour, positions, template, today)
    return await asyncio.to_thread(_render_all, batch)
