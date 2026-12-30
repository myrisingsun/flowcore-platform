"""Ручные правки процесса (спринт 26, ADR-14): версии полей карточки в process_edit.

Спринт 27 (ADR-15): роли — только ссылки на должности текущей оргструктуры контура
(*_key), свободный текст запрещён. Текст роли в processes / process_edit — название должности
без ФИО; ФИО подставляется при чтении (services.process_roles). via_person — «Фамилия И.О.»
сотрудника, через которого выбрана должность: сервер берёт его из строки оргструктуры, ФИО
с клиента не принимается.

Спринт 33 (ADR-23): правятся все поля карточки, кроме номера, родителя и типа; срок —
одна версия «значение единица» (поле duration, например «5 days»). Правки больше не
накладываются на загрузку файла: файл заменяет карту, история версий остаётся.

Спринт 34 (ADR-24): код по схеме («А», «А.1.2») уникален в контуре — дубль при правке и
создании процесса — 409 (check_map_code).

ПДн: значения правок могут содержать ФИО (ADR-12) — в логи и change_log пишутся только код
поля и номер версии.

Спринт 56 (ADR-45): этапы процесса (stages) — та же история версий; значение версии — номера
этапов на момент правки («2; 4–5»), интервалы хранит services.process_stages. Спринт 57
(ADR-46): так же — набор ролей (roles, services.process_role_sets); значение версии — строки
«код роли: подпись должности», без ФИО.
"""

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, Process, ProcessEdit, User
from app.domain.process_roles import is_vacant, short_fio
from app.services import process_flows, process_import, process_role_sets, process_stages
from app.services.process_codes import is_index
from app.services.process_roles import ROLES, key_field, merged_positions

log = get_logger(__name__)

ENTITY = "process"
# свободные тексты карточки (поля ADR-12: могут содержать ФИО)
TEXT_FIELDS = (
    "map_code",
    "business_unit",
    "responsible_unit",
    "it_level",
    "direction",
    "note",
    "trigger",
)
# порядок версий и записей журнала одной правки
EDITABLE = (
    "name",
    "owner",
    "manager",
    "methodologist",
    "map_code",
    "business_unit",
    "responsible_unit",
    "it_level",
    "direction",
    "note",
    "duration",
    "trigger",
)


def _clean(value: str | None) -> str | None:
    """Текст поля — как после выгрузки в Excel и загрузки обратно (process_import.clean_text:
    переводы строк «\\n», без символов, недопустимых в XML, неразрывный пробел — обычный)."""
    return process_import.clean_text(value) or None


def duration_text(value: Decimal | None, unit: str) -> str | None:
    """Значение версии срока: «5 days», «2.5 hours»; срок не задан — None."""
    if value is None:
        return None
    return f"{format(value.normalize(), 'f')} {unit}"


def parse_duration_text(text: str | None) -> tuple[Decimal | None, str]:
    if text is None:
        return None, process_import.DEFAULT_UNIT
    value, unit = text.split(" ", 1)
    return Decimal(value), unit


# последняя версия правки поля: (текст, ключ должности — у названия ключа нет, текст роли
# без ссылки, на котором сделана правка — old_value последней версии с old_key = null)
Edit = tuple[str | None, str | None, str | None]
# новое значение поля в правке: (текст, ключ, via_person)
Change = tuple[str | None, str | None, str | None]


async def current_edits(session: AsyncSession, contour: str) -> dict[str, dict[str, Edit]]:
    """Номер -> {поле: (текст, ключ, исходный текст) последней версии правки} по контуру."""
    bases = await session.execute(
        select(ProcessEdit.process_number, ProcessEdit.field, ProcessEdit.old_value)
        .where(ProcessEdit.contour == contour, ProcessEdit.old_key.is_(None))
        .ext(distinct_on(ProcessEdit.process_number, ProcessEdit.field))
        .order_by(ProcessEdit.process_number, ProcessEdit.field, ProcessEdit.version.desc())
    )
    base = {(number, fld): old for number, fld, old in bases.all()}
    rows = await session.execute(
        select(
            ProcessEdit.process_number,
            ProcessEdit.field,
            ProcessEdit.new_value,
            ProcessEdit.new_key,
        )
        .where(ProcessEdit.contour == contour)
        .ext(distinct_on(ProcessEdit.process_number, ProcessEdit.field))
        .order_by(ProcessEdit.process_number, ProcessEdit.field, ProcessEdit.version.desc())
    )
    out: dict[str, dict[str, Edit]] = {}
    for number, fld, value, key in rows.all():
        out.setdefault(number, {})[fld] = (value, key, base.get((number, fld)))
    return out


async def resolve_changes(
    session: AsyncSession, contour: str, changes: Mapping[str, Any], process: Process | None
) -> dict[str, Change]:
    """Поле -> (текст, ключ, via_person). Ключ — должность последней загрузки оргструктуры
    контура, сотрудник via_person — строка той же загрузки и той же должности (любого из
    ключей слитой должности), иначе 422. Срок — из duration_value / duration_unit (недостающее
    — от процесса). Значения в текст ошибки не попадают."""
    out: dict[str, Change] = {}
    if "name" in changes:
        out["name"] = (_clean(process_import.clean_name(changes["name"])), None, None)
    for fld in TEXT_FIELDS:
        if fld in changes:
            out[fld] = (_clean(changes[fld]), None, None)
    if "duration_value" in changes or "duration_unit" in changes:
        value = changes.get("duration_value", process.duration_value if process else None)
        unit = changes.get("duration_unit", process.duration_unit if process else None)
        out["duration"] = (duration_text(value, unit or process_import.DEFAULT_UNIT), None, None)
    keys = {r: changes[key_field(r)] for r in ROLES if key_field(r) in changes}
    positions = await merged_positions(session, contour, {k for k in keys.values() if k})
    if any(k and k not in positions for k in keys.values()):
        raise AppError(422, "Должность не найдена в текущей оргструктуре контура")
    via_ids = {r: i for r, i in (changes.get("via_person") or {}).items() if i is not None}
    if any(not keys.get(r) for r in via_ids):
        raise AppError(422, "Сотрудник указан для роли без выбранной должности")
    for role, key in keys.items():
        via = None
        if role in via_ids:
            people = {i: fio for i, _, fio in positions[key].rows}
            fio = people.get(via_ids[role])
            if is_vacant(fio):
                raise AppError(422, "Сотрудник не найден в выбранной должности оргструктуры")
            via = short_fio(str(fio))
        out[role] = (positions[key].name, key, via) if key else (None, None, None)
    return out


async def check_map_code(
    session: AsyncSession, contour: str, code: str | None, number: str | None
) -> None:
    """Код по схеме (ADR-24: «А», «А1», «А.1.2») уникален в контуре: тот же код у другого
    процесса контура (не number) — 409. Нестандартные коды («вид бизнеса», «Д.2–Д.6») и коды
    другого контура не проверяются. Вызывать под блокировкой перечня контура."""
    if not is_index(code):
        return
    other = (
        await session.execute(
            select(Process.number)
            .where(
                Process.contour == contour,
                Process.map_code == code,
                Process.number != (number or ""),
            )
            .order_by(Process.sort)
            .limit(1)
        )
    ).scalar_one_or_none()
    if other is not None:  # код по схеме — буквы и цифры, ФИО в тексте ошибки не бывает
        raise AppError(409, f"Код {code} уже у процесса {other}")


async def edit_process(
    session: AsyncSession, contour: str, number: str, changes: Mapping[str, Any], user: User
) -> Process:
    """Новая версия — для полей, значение которых меняется, и для роли, выбранной через
    сотрудника (примечание «выбрано через» — даже при той же должности); processes обновляется.
    changes: поля карточки (кроме номера, родителя и типа), *_key (null — очистить роль),
    via_person {роль: id строки оргструктуры}, trigger_flow_id (вход-триггер, ADR-25), stages
    (интервалы этапов — заменяют текущие, ADR-45), roles (набор «роль — должность» —
    заменяет текущий, ADR-46). Новый
    код по схеме, занятый другим процессом контура, — 409 (ADR-24). Под блокировкой перечня
    контура: параллельные правки, создание, удаление и загрузка файла идут по очереди."""
    await process_import.contour_lock(session, contour)
    process = await process_import.get_process(session, contour, number)  # 404 вне контура
    resolved = await resolve_changes(session, contour, changes, process)
    if "map_code" in resolved and resolved["map_code"][0] != process.map_code:
        await check_map_code(session, contour, resolved["map_code"][0], process.number)
    try:
        # триггер-вход (ADR-25) — не поле истории правок: только отметка связи и change_log
        trigger = "trigger_flow_id" in changes and await process_flows.set_trigger(
            session, contour, process.number, changes["trigger_flow_id"], user
        )
        changed = await write_versions(session, contour, process, resolved, user)
        stages = "stages" in changes and await process_stages.set_process_stages(
            session, contour, process.number, changes["stages"], user
        )
        if stages:
            old, new = stages
            version = await _add_version(
                session,
                contour,
                process.number,
                process_stages.FIELD,
                (old, None),
                (new, None),
                None,
                user,
                True,
            )
            changed.append((process_stages.FIELD, version))
        roles = "roles" in changes and await process_role_sets.set_process_roles(
            session, contour, process.number, changes["roles"], user
        )
        if roles:
            old, new, counts = roles
            version = await _add_version(
                session,
                contour,
                process.number,
                process_role_sets.FIELD,
                (old, None),
                (new, None),
                None,
                user,
                True,
                counts,
            )
            changed.append((process_role_sets.FIELD, version))
        if not changed and not trigger:
            return process
        process.needs_clarification = process_import.needs_clarification(process)
        await session.commit()
    except IntegrityError:  # страховка: autoflush внутри цикла тоже может упасть на уникальности
        await session.rollback()
        raise AppError(
            409, "Процесс одновременно изменён другим пользователем, повторите"
        ) from None
    await session.refresh(process)
    log.info(
        "process_edited",
        extra={
            "contour": contour,
            "number": process.number,
            "fields": [f for f, _ in changed] + (["trigger_input"] if trigger else []),
        },
    )
    return process


def _current(process: Process, fld: str) -> tuple[str | None, str | None]:
    """(текст, ключ) поля процесса для сравнения с правкой."""
    if fld == "duration":
        return duration_text(process.duration_value, process.duration_unit), None
    return getattr(process, fld), getattr(process, key_field(fld)) if fld in ROLES else None


def _set(process: Process, fld: str, value: str | None, key: str | None) -> None:
    if fld == "duration":
        process.duration_value, process.duration_unit = parse_duration_text(value)
        return
    setattr(process, fld, value)
    if fld in ROLES:
        setattr(process, key_field(fld), key)


async def _add_version(
    session: AsyncSession,
    contour: str,
    number: str,
    fld: str,
    old: tuple[str | None, str | None],
    new: tuple[str | None, str | None],
    via: str | None,
    user: User,
    journal: bool,
    detail: str | None = None,
) -> int:
    """Следующая версия поля: old и new — (текст, ключ); journal — запись change_log,
    detail — дополнение к номеру версии в ней (только коды и счётчики)."""
    last = (
        await session.execute(
            select(func.max(ProcessEdit.version)).where(
                ProcessEdit.contour == contour,
                ProcessEdit.process_number == number,
                ProcessEdit.field == fld,
            )
        )
    ).scalar_one()
    version = (last or 0) + 1
    session.add(
        ProcessEdit(
            contour=contour,
            process_number=number,
            field=fld,
            version=version,
            old_value=old[0],
            new_value=new[0],
            old_key=old[1],
            new_key=new[1],
            via_person=via,
            author_login=user.login,
        )
    )
    if journal:  # в журнале — только факт правки: поле и версия, без значений (ФИО)
        session.add(
            ChangeLog(
                contour=contour,
                user_id=user.id,
                entity=ENTITY,
                entity_key=number,
                field=fld,
                old_value=None,
                new_value=None,
                comment=f"версия {version}" + (f": {detail}" if detail else ""),
            )
        )
    return version


async def write_versions(
    session: AsyncSession,
    contour: str,
    process: Process,
    changes: Mapping[str, Change],
    user: User,
    journal: bool = True,
) -> list[tuple[str, int]]:
    """Версии изменённых полей (версия — следующая по номеру процесса: у номера удалённого
    процесса история продолжается) и значения процесса. journal — запись change_log на поле
    (поле и версия, без значений); у создания процесса — одна запись «created»."""
    changed: list[tuple[str, int]] = []
    for fld in EDITABLE:
        if fld not in changes:
            continue
        value, key, via = changes[fld]
        old, old_key = _current(process, fld)
        if (value, key) == (old, old_key) and via is None:
            continue
        version = await _add_version(
            session, contour, process.number, fld, (old, old_key), (value, key), via, user, journal
        )
        _set(process, fld, value, key)
        changed.append((fld, version))
    return changed


async def history(session: AsyncSession, contour: str, number: str) -> list[dict[str, Any]]:
    """Версии правок процесса, новые сверху."""
    process = await process_import.get_process(session, contour, number)
    rows = await session.execute(
        select(ProcessEdit)
        .where(ProcessEdit.contour == contour, ProcessEdit.process_number == process.number)
        .order_by(ProcessEdit.created_at.desc(), ProcessEdit.id.desc())
    )
    return [
        {
            "field": e.field,
            "version": e.version,
            "old_value": e.old_value,
            "new_value": e.new_value,
            "old_key": e.old_key,
            "new_key": e.new_key,
            "via_person": e.via_person,
            "author": e.author_login,
            "created_at": e.created_at,
        }
        for e in rows.scalars()
    ]
