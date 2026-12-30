"""Условия и сценарии процессной модели (спринт 39, ADR-29).

Справочник process_condition контура: условие (название уникально по name_key, описание) и его
значения process_condition_value (название уникально в условии). В названиях условий и значений
нельзя использовать «:», «;» и «|» — это разделители столбца «Условия» в Excel.

Условие элемента — набор допустимых значений одного условия; хранится строками «элемент —
значение», условие следует из значения: process_applicability (номер процесса без FK —
удаление процесса строки не трогает, «разрыв», process_missing; типам условия не ставятся)
и process_flow_condition (удаляются вместе со связью); у артефактов гейтов —
gate_artifact_condition (спринт 56, ADR-45, services.process_stages). Сценарий
process_scenario — одно значение на условие (process_scenario_value), условие без значения —
«Любое». Активность элементов на экране считает клиент, сервер проверяет ссылки (значения
и условия контура); для выгрузки матрицы RACI применимость процессов считает domain/raci.py
(ADR-48).

Используемое значение не удаляется (409 с числами процессов, связей, сценариев и артефактов
гейтов); последнее
значение условия не удаляется; условие с использованием удаляется только с подтверждением —
вместе со значениями, строками процессов и связей и значениями сценариев. Изменения — под
блокировкой перечня контура (process_import.contour_lock).

Excel: лист «Условия» (строка на значение) только пополняет справочник и заполняет пустые
описания; столбец «Условия» листов «Бизнес-процессы» и «Входы и выходы» —
«Условие: значение | значение; Условие2: значение». Сценарии в Excel не выгружаются.

Названия условий, значений и сценариев и описания — свободные тексты (могут содержать ФИО):
в логи, change_log, тексты ошибок и отчёт загрузки не попадают — только id, номера процессов,
коды ошибок и счётчики.
"""

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import cached_property
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    ChangeLog,
    GateArtifact,
    GateArtifactCondition,
    Process,
    ProcessApplicability,
    ProcessCondition,
    ProcessConditionValue,
    ProcessFlowCondition,
    ProcessScenario,
    ProcessScenarioValue,
    User,
)
from app.domain.reference import clean
from app.services.process_import import (
    clean_name,
    clean_text,
    contour_lock,
    depth_of,
    number_key,
)
from app.services.xlsx import find_sheet_rows, first_row_number

log = get_logger(__name__)

CONDITION_ENTITY = "condition"
VALUE_ENTITY = "condition_value"
SCENARIO_ENTITY = "scenario"
PROCESS_ENTITY = "process"
FIELD = "conditions"  # поле записи change_log процесса (и связи — в журнале связей)
SHEET = "Условия"
COLUMN = "Условия"  # столбец листов «Бизнес-процессы» и «Входы и выходы»
NAME_MAX = 100
SCENARIO_NAME_MAX = 200
DESCRIPTION_MAX = 2000
MAX_CONDITIONS = 100  # условий в контуре
MAX_VALUES = 50  # значений у условия
MAX_ELEMENT_VALUES = 200  # значений у процесса или связи
MAX_SCENARIOS = 100  # сценариев в контуре
SEPARATORS = (":", ";", "|")

BAD_NAME = "В названии нельзя использовать «:», «;» и «|»"
DUP_CONDITION = "Такое условие уже есть"
DUP_VALUE = "Такое значение уже есть"
DUP_SCENARIO = "Такой сценарий уже есть"
NO_CONDITION = "Условие не найдено"
NO_VALUE = "Значение условия не найдено"
NO_SCENARIO = "Сценарий не найден"
TOO_MANY_CONDITIONS = "Не больше 100 условий"
TOO_MANY_VALUES = "У условия не больше 50 значений"
LAST_VALUE = "У условия должно остаться хотя бы одно значение"
VALUE_TWICE = "Значение указано дважды"
CONDITION_TWICE = "Условие указано дважды"
FOREIGN_VALUE = "Значение не относится к условию"
TOO_MANY_SCENARIOS = "Не больше 100 сценариев"
TYPE_CONDITIONS = "Тип процессов не может иметь условий"
TOO_MANY_ELEMENT_VALUES = "Не больше 200 значений условий"


def name_key(name: str) -> str:
    """Нормализованное название условия, значения или сценария для уникальности
    и сопоставления строк Excel: trim, пробельные символы подряд — один пробел, casefold.
    Единственное место расчёта name_key условий, значений и сценариев."""
    return " ".join(name.split()).casefold()


def has_separator(name: str) -> bool:
    return any(s in name for s in SEPARATORS)


def counts_comment(added: int, removed: int) -> str:
    """Комментарий change_log об условиях элемента: счётчики, без названий."""
    return f"условия: +{added} −{removed}"


def uses_text(what: str, uses: Mapping[str, int]) -> str:
    text = (
        f"{what} используется: процессов {uses['processes']}, связей {uses['flows']}, "
        f"сценариев {uses['scenarios']}"
    )
    gates = uses["gate_artifacts"]
    return f"{text}, артефактов гейтов {gates}" if gates else text


def _journal(
    contour: str, user_id: Any, entity: str, key: str, fld: str, comment: str | None
) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user_id,
        entity=entity,
        entity_key=key,
        field=fld,
        old_value=None,
        new_value=None,
        comment=comment,
    )


# --- столбец «Условия»: разбор и запись ------------------------------------------------------


def parse_cell(raw: object) -> dict[str, set[str]]:
    """Ячейка «Условие: значение | значение; Условие2: значение» -> name_key условия ->
    name_key значений. Пусто — {}; пустые части между «;» пропускаются. Часть без «:» или
    с несколькими «:», пустое условие или значение — ValueError (значение ячейки в текст
    ошибки не попадает). Условие дважды — значения объединяются."""
    text = clean_text(raw)
    out: dict[str, set[str]] = {}
    for part in text.split(";"):
        if not part.strip():
            continue
        if part.count(":") != 1:
            raise ValueError
        condition, values = part.split(":")
        key = name_key(condition)
        if not key:
            raise ValueError
        keys = {name_key(v) for v in values.split("|")}
        if "" in keys:
            raise ValueError
        out.setdefault(key, set()).update(keys)
    return out


def format_cell(groups: Sequence[tuple[str, Sequence[str]]]) -> str | None:
    """(название условия, названия значений) по порядку -> текст ячейки; пусто — None."""
    text = "; ".join(f"{name}: {' | '.join(values)}" for name, values in groups if values)
    return text or None


# --- чтение ---------------------------------------------------------------------------------


@dataclass
class Dictionary:
    """Справочник контура: условия и значения по порядку (sort, id). Не меняется после чтения:
    производные словари считаются один раз."""

    conditions: list[ProcessCondition]
    values: list[ProcessConditionValue]

    @cached_property
    def by_value(self) -> dict[int, ProcessConditionValue]:
        return {v.id: v for v in self.values}

    @cached_property
    def by_condition(self) -> dict[int, list[ProcessConditionValue]]:
        """id условия -> его значения по порядку."""
        out: dict[int, list[ProcessConditionValue]] = {c.id: [] for c in self.conditions}
        for v in self.values:
            out.setdefault(v.condition_id, []).append(v)
        return out

    @cached_property
    def _names(self) -> dict[int, str]:
        return {c.id: c.name for c in self.conditions}

    @cached_property
    def _order(self) -> dict[int, tuple[int, int, int, int]]:
        conditions = {c.id: (c.sort, c.id) for c in self.conditions}
        return {v.id: (*conditions[v.condition_id], v.sort, v.id) for v in self.values}

    def order(self) -> dict[int, tuple[int, int, int, int]]:
        """id значения -> ключ порядка: условие (sort, id), затем значение (sort, id)."""
        return self._order

    def keys(self) -> dict[int, tuple[str, str]]:
        """id значения -> (name_key условия, name_key значения)."""
        conditions = {c.id: c.name_key for c in self.conditions}
        return {v.id: (conditions[v.condition_id], v.name_key) for v in self.values}

    def cell(self, value_ids: Iterable[int]) -> str | None:
        """Текст столбца «Условия» для набора значений элемента: значения по порядку
        справочника, сгруппированные по условиям; линейно от числа значений элемента."""
        order = self._order
        picked = sorted((i for i in set(value_ids) if i in order), key=order.__getitem__)
        groups: list[tuple[str, list[str]]] = []
        last: int | None = None
        for i in picked:
            value = self.by_value[i]
            if value.condition_id != last:
                groups.append((self._names[value.condition_id], []))
                last = value.condition_id
            groups[-1][1].append(value.name)
        return format_cell(groups)


async def dictionary(session: AsyncSession, contour: str) -> Dictionary:
    conditions = await session.execute(
        select(ProcessCondition)
        .where(ProcessCondition.contour == contour)
        .order_by(ProcessCondition.sort, ProcessCondition.id)
    )
    values = await session.execute(
        select(ProcessConditionValue)
        .where(ProcessConditionValue.contour == contour)
        .order_by(ProcessConditionValue.sort, ProcessConditionValue.id)
    )
    return Dictionary(list(conditions.scalars()), list(values.scalars()))


def _zero() -> dict[str, int]:
    return {"processes": 0, "flows": 0, "scenarios": 0, "gate_artifacts": 0}


async def _value_uses(
    session: AsyncSession, contour: str, value_ids: Iterable[int] | None = None
) -> dict[int, dict[str, int]]:
    """id значения -> число процессов, связей, сценариев и артефактов гейтов контура, где оно
    выбрано."""
    wanted = None if value_ids is None else list(value_ids)
    out: dict[int, dict[str, int]] = {}
    for key, model in (
        ("processes", ProcessApplicability),
        ("flows", ProcessFlowCondition),
        ("scenarios", ProcessScenarioValue),
        ("gate_artifacts", GateArtifactCondition),
    ):
        stmt = (
            select(model.value_id, func.count())
            .where(model.contour == contour)
            .group_by(model.value_id)
        )
        if wanted is not None:
            stmt = stmt.where(model.value_id.in_(wanted))
        for value_id, n in (await session.execute(stmt)).all():
            out.setdefault(value_id, _zero())[key] = int(n)
    return out


def _value_out(value: ProcessConditionValue, uses: Mapping[str, int] | None) -> dict[str, Any]:
    return {
        "id": value.id,
        "condition_id": value.condition_id,
        "name": value.name,
        "sort": value.sort,
        "uses": dict(uses) if uses else _zero(),
    }


def _condition_out(
    condition: ProcessCondition,
    values: Iterable[ProcessConditionValue],
    uses: Mapping[int, Mapping[str, int]],
) -> dict[str, Any]:
    """values — значения этого условия по порядку."""
    return {
        "id": condition.id,
        "name": condition.name,
        "description": condition.description,
        "sort": condition.sort,
        "values": [_value_out(v, uses.get(v.id)) for v in values],
    }


async def list_conditions(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Справочник контура: условия (sort, id) со значениями (sort, id) и их использованием."""
    d = await dictionary(session, contour)
    uses = await _value_uses(session, contour)
    return [_condition_out(c, d.by_condition[c.id], uses) for c in d.conditions]


async def _process_rows(
    session: AsyncSession, contour: str, number: str | None = None
) -> list[ProcessApplicability]:
    stmt = select(ProcessApplicability).where(ProcessApplicability.contour == contour)
    if number is not None:
        stmt = stmt.where(ProcessApplicability.process_number == number)
    return list((await session.execute(stmt)).scalars())


async def _known(session: AsyncSession, contour: str, numbers: Iterable[str]) -> set[str]:
    wanted = set(numbers)
    if not wanted:
        return set()
    found = await session.execute(
        select(Process.number).where(Process.contour == contour, Process.number.in_(wanted))
    )
    return set(found.scalars())


def _grouped(
    rows: Iterable[tuple[Any, int]], order: Mapping[int, tuple[int, ...]]
) -> dict[Any, list[int]]:
    """(элемент, id значения) -> элемент -> id значений в порядке справочника."""
    out: dict[Any, list[int]] = {}
    for key, value_id in rows:
        out.setdefault(key, []).append(value_id)
    for ids in out.values():
        ids.sort(key=lambda i: order.get(i, (0, 0, 0, i)))
    return out


async def list_process_conditions(
    session: AsyncSession, contour: str, number: str | None = None
) -> list[dict[str, Any]]:
    """Условия процессов контура (number — только этого процесса): порядок номеров, значения
    — в порядке справочника; process_missing — процесса нет в перечне («разрыв»)."""
    rows = await _process_rows(session, contour, number)
    order = (await dictionary(session, contour)).order()
    grouped = _grouped(((r.process_number, r.value_id) for r in rows), order)
    known = await _known(session, contour, grouped)
    return [
        {"process_number": n, "value_ids": grouped[n], "process_missing": n not in known}
        for n in sorted(grouped, key=number_key)
    ]


async def flow_values(
    session: AsyncSession, contour: str, flow_ids: Iterable[int] | None = None
) -> dict[int, list[int]]:
    """id связи -> id значений её условий в порядке справочника (flow_ids — только эти)."""
    stmt = select(ProcessFlowCondition.flow_id, ProcessFlowCondition.value_id).where(
        ProcessFlowCondition.contour == contour
    )
    if flow_ids is not None:
        stmt = stmt.where(ProcessFlowCondition.flow_id.in_(list(flow_ids)))
    rows = [(f, v) for f, v in (await session.execute(stmt)).all()]
    if not rows:
        return {}
    return _grouped(rows, (await dictionary(session, contour)).order())


async def count_processes(session: AsyncSession, contour: str, numbers: Iterable[str]) -> int:
    """Число номеров из набора, у которых есть условия (сводка влияния удаления ветки)."""
    stmt = select(func.count(func.distinct(ProcessApplicability.process_number))).where(
        ProcessApplicability.contour == contour,
        ProcessApplicability.process_number.in_(list(numbers)),
    )
    return int((await session.execute(stmt)).scalar_one())


async def _scenario_values(
    session: AsyncSession, contour: str, scenario_ids: Iterable[int] | None = None
) -> dict[int, list[dict[str, int]]]:
    stmt = (
        select(
            ProcessScenarioValue.scenario_id,
            ProcessScenarioValue.condition_id,
            ProcessScenarioValue.value_id,
        )
        .join(ProcessCondition, ProcessCondition.id == ProcessScenarioValue.condition_id)
        .where(ProcessScenarioValue.contour == contour, ProcessCondition.contour == contour)
        .order_by(ProcessCondition.sort, ProcessCondition.id)
    )
    if scenario_ids is not None:
        stmt = stmt.where(ProcessScenarioValue.scenario_id.in_(list(scenario_ids)))
    out: dict[int, list[dict[str, int]]] = {}
    for scenario_id, condition_id, value_id in (await session.execute(stmt)).all():
        out.setdefault(scenario_id, []).append({"condition_id": condition_id, "value_id": value_id})
    return out


def _scenario_out(scenario: ProcessScenario, values: list[dict[str, int]]) -> dict[str, Any]:
    return {
        "id": scenario.id,
        "name": scenario.name,
        "description": scenario.description,
        "sort": scenario.sort,
        "values": values,
    }


async def list_scenarios(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Сценарии контура (sort, id); значения — в порядке условий справочника."""
    rows = await session.execute(
        select(ProcessScenario)
        .where(ProcessScenario.contour == contour)
        .order_by(ProcessScenario.sort, ProcessScenario.id)
    )
    values = await _scenario_values(session, contour)
    return [_scenario_out(s, values.get(s.id, [])) for s in rows.scalars()]


# --- справочник: создание, правка, удаление -------------------------------------------------


def _name(raw: object, empty: str, too_long: str, limit: int = NAME_MAX) -> str:
    """Название условия или значения: в одну строку, без разделителей Excel. Значение в текст
    ошибки не попадает."""
    name = clean_name(raw)
    if not name:
        raise AppError(422, empty)
    if len(name) > limit:
        raise AppError(422, too_long)
    if has_separator(name):
        raise AppError(422, BAD_NAME)
    return name


def _condition_name(raw: object) -> str:
    return _name(raw, "Укажите название условия", "Название условия слишком длинное")


def _value_name(raw: object) -> str:
    return _name(raw, "Укажите название значения", "Название значения слишком длинное")


def _description(raw: object) -> str | None:
    description = clean_text(raw) or None
    if len(description or "") > DESCRIPTION_MAX:
        raise AppError(422, "Описание слишком длинное")
    return description


async def _get_condition(
    session: AsyncSession, contour: str, condition_id: int
) -> ProcessCondition:
    condition = await session.get(ProcessCondition, condition_id)
    if condition is None or condition.contour != contour:
        raise AppError(404, NO_CONDITION)
    return condition


async def _get_value(session: AsyncSession, contour: str, value_id: int) -> ProcessConditionValue:
    value = await session.get(ProcessConditionValue, value_id)
    if value is None or value.contour != contour:
        raise AppError(404, NO_VALUE)
    return value


async def _condition_taken(
    session: AsyncSession, contour: str, key: str, condition_id: int | None
) -> None:
    stmt = select(ProcessCondition.id).where(
        ProcessCondition.contour == contour, ProcessCondition.name_key == key
    )
    if condition_id is not None:
        stmt = stmt.where(ProcessCondition.id != condition_id)
    if (await session.execute(stmt.limit(1))).first() is not None:
        raise AppError(409, DUP_CONDITION)


async def _value_taken(
    session: AsyncSession, contour: str, condition_id: int, key: str, value_id: int | None
) -> None:
    stmt = select(ProcessConditionValue.id).where(
        ProcessConditionValue.contour == contour,
        ProcessConditionValue.condition_id == condition_id,
        ProcessConditionValue.name_key == key,
    )
    if value_id is not None:
        stmt = stmt.where(ProcessConditionValue.id != value_id)
    if (await session.execute(stmt.limit(1))).first() is not None:
        raise AppError(409, DUP_VALUE)


UNIQUE_NAMES = {
    "uq_process_condition_name": DUP_CONDITION,
    "uq_process_condition_value_name": DUP_VALUE,
    "uq_process_scenario_name": DUP_SCENARIO,
}


def _constraint(exc: IntegrityError) -> str | None:
    """Имя нарушенного ограничения (asyncpg: причина исключения драйвера)."""
    cause = getattr(exc.orig, "__cause__", None)
    name = getattr(cause, "constraint_name", None)
    return name if isinstance(name, str) else None


async def _commit(session: AsyncSession) -> None:
    """commit; нарушение уникальности названия — 409 «… уже есть» (страховка: проверки идут под
    блокировкой перечня контура), другое нарушение целостности — как есть."""
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        duplicate = UNIQUE_NAMES.get(_constraint(exc) or "")
        if duplicate is None:
            raise
        raise AppError(409, duplicate) from None


async def _condition_values(
    session: AsyncSession, contour: str, condition_id: int
) -> list[ProcessConditionValue]:
    rows = await session.execute(
        select(ProcessConditionValue)
        .where(
            ProcessConditionValue.contour == contour,
            ProcessConditionValue.condition_id == condition_id,
        )
        .order_by(ProcessConditionValue.sort, ProcessConditionValue.id)
    )
    return list(rows.scalars())


async def _condition_response(
    session: AsyncSession, contour: str, condition: ProcessCondition
) -> dict[str, Any]:
    values = await _condition_values(session, contour, condition.id)
    uses = await _value_uses(session, contour, (v.id for v in values))
    return _condition_out(condition, values, uses)


async def create_condition(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новое условие со значениями в заданном порядке (admin и пользователь); порядок — после
    последнего условия контура. То же название — 409; значение дважды или в контуре уже 100
    условий — 422."""
    name = _condition_name(data["name"])
    description = _description(data.get("description"))
    names = [_value_name(v) for v in data["values"]]
    keys = [name_key(v) for v in names]
    if len(set(keys)) != len(keys):
        raise AppError(422, VALUE_TWICE)
    if len(names) > MAX_VALUES:
        raise AppError(422, TOO_MANY_VALUES)
    await contour_lock(session, contour)
    total, last = (
        await session.execute(
            select(func.count(), func.max(ProcessCondition.sort)).where(
                ProcessCondition.contour == contour
            )
        )
    ).one()
    if total >= MAX_CONDITIONS:
        raise AppError(422, TOO_MANY_CONDITIONS)
    key = name_key(name)
    await _condition_taken(session, contour, key, None)
    condition = ProcessCondition(
        contour=contour,
        name=name,
        name_key=key,
        description=description,
        sort=(last or 0) + 1,
        created_by=user.id,
    )
    session.add(condition)
    await session.flush()
    session.add_all(
        ProcessConditionValue(
            contour=contour,
            condition_id=condition.id,
            name=v,
            name_key=k,
            sort=sort,
            created_by=user.id,
        )
        for sort, (v, k) in enumerate(zip(names, keys, strict=True), start=1)
    )
    session.add(
        _journal(
            contour,
            user.id,
            CONDITION_ENTITY,
            str(condition.id),
            "created",
            f"значений: {len(names)}",
        )
    )
    await _commit(session)
    log.info(
        "condition_created", extra={"contour": contour, "id": condition.id, "values": len(names)}
    )
    return await _condition_response(session, contour, condition)


async def update_condition(
    session: AsyncSession, contour: str, condition_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Правка условия: переданные name и description; без изменений — без записи в журнал.
    В change_log — коды изменённых полей, без значений."""
    changes: dict[str, Any] = {}
    if "name" in data:
        changes["name"] = _condition_name(data["name"])
    if "description" in data:
        changes["description"] = _description(data["description"])
    await contour_lock(session, contour)
    condition = await _get_condition(session, contour, condition_id)
    changed = [
        k for k in ("name", "description") if k in changes and changes[k] != getattr(condition, k)
    ]
    if changed:
        if "name" in changed:
            key = name_key(changes["name"])
            if key != condition.name_key:
                await _condition_taken(session, contour, key, condition.id)
            condition.name_key = key
        for k in changed:
            setattr(condition, k, changes[k])
        session.add(
            _journal(
                contour,
                user.id,
                CONDITION_ENTITY,
                str(condition.id),
                "updated",
                "поля: " + ", ".join(changed),
            )
        )
        await _commit(session)
        await session.refresh(condition)
        log.info(
            "condition_updated", extra={"contour": contour, "id": condition.id, "fields": changed}
        )
    return await _condition_response(session, contour, condition)


async def add_value(
    session: AsyncSession, contour: str, condition_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новое значение условия — после последнего значения условия. Условия нет в контуре —
    404; у условия уже 50 значений — 422; то же название в условии — 409."""
    name = _value_name(data["name"])
    await contour_lock(session, contour)
    condition = await _get_condition(session, contour, condition_id)
    values = await _condition_values(session, contour, condition.id)
    if len(values) >= MAX_VALUES:
        raise AppError(422, TOO_MANY_VALUES)
    key = name_key(name)
    await _value_taken(session, contour, condition.id, key, None)
    value = ProcessConditionValue(
        contour=contour,
        condition_id=condition.id,
        name=name,
        name_key=key,
        sort=max((v.sort for v in values), default=0) + 1,
        created_by=user.id,
    )
    session.add(value)
    await session.flush()
    session.add(_journal(contour, user.id, VALUE_ENTITY, str(value.id), "created", None))
    await _commit(session)
    await session.refresh(value)
    log.info(
        "condition_value_created",
        extra={"contour": contour, "id": value.id, "condition_id": condition.id},
    )
    return _value_out(value, None)


async def update_value(
    session: AsyncSession, contour: str, value_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Переименование значения; то же название в условии — 409; без изменений — без записи."""
    name = _value_name(data["name"])
    await contour_lock(session, contour)
    value = await _get_value(session, contour, value_id)
    if name != value.name:
        key = name_key(name)
        if key != value.name_key:
            await _value_taken(session, contour, value.condition_id, key, value.id)
        value.name, value.name_key = name, key
        session.add(
            _journal(contour, user.id, VALUE_ENTITY, str(value.id), "updated", "поля: name")
        )
        await _commit(session)
        await session.refresh(value)
        log.info("condition_value_updated", extra={"contour": contour, "id": value.id})
    uses = await _value_uses(session, contour, [value.id])
    return _value_out(value, uses.get(value.id))


async def delete_value(session: AsyncSession, contour: str, value_id: int, user: User) -> None:
    """Удаление значения. Используется у процессов, связей или в сценариях — 409 (detail
    с числами, поля processes / flows / scenarios); последнее значение условия — 409."""
    await contour_lock(session, contour)
    value = await _get_value(session, contour, value_id)
    uses = (await _value_uses(session, contour, [value.id])).get(value.id, _zero())
    if any(uses.values()):
        raise AppError(409, uses_text("Значение", uses), extra=dict(uses))
    if len(await _condition_values(session, contour, value.condition_id)) <= 1:
        raise AppError(409, LAST_VALUE)
    await session.delete(value)
    session.add(_journal(contour, user.id, VALUE_ENTITY, str(value_id), "deleted", None))
    await session.commit()
    log.info("condition_value_deleted", extra={"contour": contour, "id": value_id})


def _values_of(contour: str, condition_id: int) -> Any:
    """Подзапрос id значений условия контура."""
    return select(ProcessConditionValue.id).where(
        ProcessConditionValue.contour == contour,
        ProcessConditionValue.condition_id == condition_id,
    )


async def _impact(session: AsyncSession, contour: str, condition_id: int) -> dict[str, int]:
    values = _values_of(contour, condition_id)

    async def distinct(column: Any, model: Any, *where: Any) -> int:
        stmt = select(func.count(func.distinct(column))).where(model.contour == contour, *where)
        return int((await session.execute(stmt)).scalar_one())

    return {
        "processes": await distinct(
            ProcessApplicability.process_number,
            ProcessApplicability,
            ProcessApplicability.value_id.in_(values),
        ),
        "flows": await distinct(
            ProcessFlowCondition.flow_id,
            ProcessFlowCondition,
            ProcessFlowCondition.value_id.in_(values),
        ),
        "scenarios": await distinct(
            ProcessScenarioValue.scenario_id,
            ProcessScenarioValue,
            ProcessScenarioValue.condition_id == condition_id,
        ),
        "gate_artifacts": await distinct(
            GateArtifactCondition.gate_artifact_id,
            GateArtifactCondition,
            GateArtifactCondition.value_id.in_(values),
        ),
    }


async def condition_impact(
    session: AsyncSession, contour: str, condition_id: int
) -> dict[str, int]:
    """Сводка перед удалением условия: процессов, связей, сценариев и артефактов гейтов с его
    значениями."""
    await _get_condition(session, contour, condition_id)
    return await _impact(session, contour, condition_id)


async def delete_condition(
    session: AsyncSession, contour: str, condition_id: int, confirm: bool, user: User
) -> None:
    """Удаление условия. Используется и нет confirm — 409 (detail с числами, поля processes /
    flows / scenarios). С подтверждением в одной транзакции удаляются значения, строки
    процессов и связей и значения сценариев; у затронутых процессов и связей — записи
    change_log со счётчиками, у сценариев — «updated» (поле values). Сценарий без значений
    остаётся («Любое»)."""
    from app.services import process_flows  # noqa: PLC0415 — цикл импорта

    await contour_lock(session, contour)
    condition = await _get_condition(session, contour, condition_id)
    impact = await _impact(session, contour, condition.id)
    if any(impact.values()) and not confirm:
        raise AppError(409, uses_text("Условие", impact), extra=impact)
    values = _values_of(contour, condition.id)
    n_values = len(await _condition_values(session, contour, condition.id))
    gone_processes = await session.execute(
        delete(ProcessApplicability)
        .where(ProcessApplicability.contour == contour, ProcessApplicability.value_id.in_(values))
        .returning(ProcessApplicability.process_number)
    )
    per_process: dict[str, int] = {}
    for number in gone_processes.scalars():
        per_process[number] = per_process.get(number, 0) + 1
    gone_flows = await session.execute(
        delete(ProcessFlowCondition)
        .where(ProcessFlowCondition.contour == contour, ProcessFlowCondition.value_id.in_(values))
        .returning(ProcessFlowCondition.flow_id)
    )
    per_flow: dict[int, int] = {}
    for flow_id in gone_flows.scalars():
        per_flow[flow_id] = per_flow.get(flow_id, 0) + 1
    gone_scenarios = await session.execute(
        delete(ProcessScenarioValue)
        .where(
            ProcessScenarioValue.contour == contour,
            ProcessScenarioValue.condition_id == condition.id,
        )
        .returning(ProcessScenarioValue.scenario_id)
    )
    scenarios = sorted(set(gone_scenarios.scalars()))
    gone_gates = await session.execute(  # строки условий удалятся каскадом со значениями
        select(GateArtifact.gate_id, func.count(func.distinct(GateArtifact.id)))
        .join(GateArtifactCondition, GateArtifactCondition.gate_artifact_id == GateArtifact.id)
        .where(GateArtifact.contour == contour, GateArtifactCondition.value_id.in_(values))
        .group_by(GateArtifact.gate_id)
        .order_by(GateArtifact.gate_id)
    )
    per_gate = [(gate_id, int(n)) for gate_id, n in gone_gates.all()]
    await session.delete(condition)
    comment = f"значений: {n_values}"
    if any(impact.values()):
        comment += (
            f", процессов {impact['processes']}, связей {impact['flows']}, "
            f"сценариев {impact['scenarios']}"
        )
        if impact["gate_artifacts"]:
            comment += f", артефактов гейтов {impact['gate_artifacts']}"
    session.add(_journal(contour, user.id, CONDITION_ENTITY, str(condition_id), "deleted", comment))
    for number in sorted(per_process, key=number_key):
        session.add(
            _journal(
                contour,
                user.id,
                PROCESS_ENTITY,
                number,
                FIELD,
                counts_comment(0, per_process[number]),
            )
        )
    for flow_id, number in (await process_flows.flow_numbers(session, contour, per_flow)).items():
        session.add(
            _journal(
                contour,
                user.id,
                PROCESS_ENTITY,
                number,
                FIELD,
                flow_comment(flow_id, 0, per_flow[flow_id]),
            )
        )
    for scenario_id in scenarios:
        session.add(
            _journal(contour, user.id, SCENARIO_ENTITY, str(scenario_id), "updated", "поля: values")
        )
    for gate_id, n in per_gate:
        comment = f"условия сняты с артефактов: {n}"
        session.add(_journal(contour, user.id, "project_gate", str(gate_id), "artifacts", comment))
    await session.commit()
    log.info(
        "condition_deleted",
        extra={"contour": contour, "id": condition_id, "values": n_values, **impact},
    )


def flow_comment(flow_id: int, added: int, removed: int) -> str:
    """Комментарий change_log об условиях связи: номер связи и счётчики."""
    return f"связь №{flow_id}, {counts_comment(added, removed)}"


# --- условия элементов ----------------------------------------------------------------------


async def check_values(session: AsyncSession, contour: str, value_ids: Sequence[int]) -> None:
    """Значения элемента: без повторов (422), все — значения условий контура (404), не больше
    MAX_ELEMENT_VALUES (422)."""
    if len(set(value_ids)) != len(value_ids):
        raise AppError(422, VALUE_TWICE)
    if len(value_ids) > MAX_ELEMENT_VALUES:
        raise AppError(422, TOO_MANY_ELEMENT_VALUES)
    if not value_ids:
        return
    found = await session.execute(
        select(ProcessConditionValue.id).where(
            ProcessConditionValue.contour == contour, ProcessConditionValue.id.in_(value_ids)
        )
    )
    if set(value_ids) - set(found.scalars()):
        raise AppError(404, NO_VALUE)


async def replace_process_conditions(
    session: AsyncSession, contour: str, number: str, value_ids: Sequence[int], user: User
) -> dict[str, Any]:
    """Замена условий процесса (admin и пользователь). Процесса нет в перечне или это тип
    (уровень 1) — 422; значение дважды — 422; значения нет в контуре — 404. Пустой список —
    условий нет (действует всегда). В change_log — одна запись со счётчиками; без изменений —
    без записи."""
    await contour_lock(session, contour)
    if await session.get(Process, (contour, number)) is None:
        raise AppError(422, f"Процесс {number} не найден в перечне")
    if depth_of(number) == 1:
        raise AppError(422, TYPE_CONDITIONS)
    await check_values(session, contour, value_ids)
    added, removed = await apply_process_sets(session, contour, {number: set(value_ids)}, user.id)
    if added or removed:
        session.add(
            _journal(
                contour, user.id, PROCESS_ENTITY, number, FIELD, counts_comment(added, removed)
            )
        )
    await session.commit()
    log.info(
        "process_conditions_replaced",
        extra={"contour": contour, "number": number, "added": added, "removed": removed},
    )
    (out,) = await list_process_conditions(session, contour, number) or [
        {"process_number": number, "value_ids": [], "process_missing": False}
    ]
    return out


async def apply_process_sets(
    session: AsyncSession, contour: str, sets: Mapping[str, set[int]], user_id: Any
) -> tuple[int, int]:
    """Наборы значений процессов (номер -> id значений) заменяют текущие строки этих номеров;
    без commit. (добавлено, удалено) строк."""
    if not sets:
        return 0, 0
    rows = await session.execute(
        select(ProcessApplicability).where(
            ProcessApplicability.contour == contour,
            ProcessApplicability.process_number.in_(list(sets)),
        )
    )
    current: dict[str, dict[int, ProcessApplicability]] = {}
    for row in rows.scalars():
        current.setdefault(row.process_number, {})[row.value_id] = row
    added = removed = 0
    for number, wanted in sets.items():
        have = current.get(number, {})
        for value_id, row in have.items():
            if value_id not in wanted:
                await session.delete(row)
                removed += 1
        for value_id in sorted(wanted - have.keys()):
            session.add(
                ProcessApplicability(
                    contour=contour, process_number=number, value_id=value_id, created_by=user_id
                )
            )
            added += 1
    await session.flush()
    return added, removed


async def apply_flow_sets(
    session: AsyncSession, contour: str, sets: Mapping[int, set[int]], user_id: Any
) -> dict[int, tuple[int, int]]:
    """Наборы значений связей (id связи -> id значений) заменяют текущие строки этих связей;
    без commit. id связи -> (добавлено, удалено) — только изменённые связи."""
    if not sets:
        return {}
    rows = await session.execute(
        select(ProcessFlowCondition).where(
            ProcessFlowCondition.contour == contour,
            ProcessFlowCondition.flow_id.in_(list(sets)),
        )
    )
    current: dict[int, dict[int, ProcessFlowCondition]] = {}
    for row in rows.scalars():
        current.setdefault(row.flow_id, {})[row.value_id] = row
    out: dict[int, tuple[int, int]] = {}
    for flow_id, wanted in sets.items():
        have = current.get(flow_id, {})
        gone = [row for value_id, row in have.items() if value_id not in wanted]
        new = sorted(wanted - have.keys())
        for row in gone:
            await session.delete(row)
        session.add_all(
            ProcessFlowCondition(
                contour=contour, flow_id=flow_id, value_id=value_id, created_by=user_id
            )
            for value_id in new
        )
        if gone or new:
            out[flow_id] = (len(new), len(gone))
    await session.flush()
    return out


# --- сценарии -------------------------------------------------------------------------------


def _scenario_fields(data: Mapping[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "name" in data:
        out["name"] = clean_name(data["name"])
        if not out["name"]:
            raise AppError(422, "Укажите название сценария")
        if len(out["name"]) > SCENARIO_NAME_MAX:
            raise AppError(422, "Название сценария слишком длинное")
    if "description" in data:
        out["description"] = _description(data["description"])
    if "values" in data and data["values"] is not None:
        pairs = [(int(v["condition_id"]), int(v["value_id"])) for v in data["values"]]
        if len({c for c, _ in pairs}) != len(pairs):
            raise AppError(422, CONDITION_TWICE)
        out["values"] = pairs
    return out


async def _check_scenario_values(
    session: AsyncSession, contour: str, pairs: Sequence[tuple[int, int]]
) -> None:
    """Значение — значение контура (404), относится к указанному условию (422)."""
    if not pairs:
        return
    found = await session.execute(
        select(ProcessConditionValue.id, ProcessConditionValue.condition_id).where(
            ProcessConditionValue.contour == contour,
            ProcessConditionValue.id.in_([v for _, v in pairs]),
        )
    )
    owner = {value_id: condition_id for value_id, condition_id in found.all()}
    for condition_id, value_id in pairs:
        if value_id not in owner:
            raise AppError(404, NO_VALUE)
        if owner[value_id] != condition_id:
            raise AppError(422, FOREIGN_VALUE)


async def _get_scenario(session: AsyncSession, contour: str, scenario_id: int) -> ProcessScenario:
    scenario = await session.get(ProcessScenario, scenario_id)
    if scenario is None or scenario.contour != contour:
        raise AppError(404, NO_SCENARIO)
    return scenario


async def _scenario_taken(
    session: AsyncSession, contour: str, key: str, scenario_id: int | None
) -> None:
    stmt = select(ProcessScenario.id).where(
        ProcessScenario.contour == contour, ProcessScenario.name_key == key
    )
    if scenario_id is not None:
        stmt = stmt.where(ProcessScenario.id != scenario_id)
    if (await session.execute(stmt.limit(1))).first() is not None:
        raise AppError(409, DUP_SCENARIO)


async def _scenario_response(
    session: AsyncSession, contour: str, scenario: ProcessScenario
) -> dict[str, Any]:
    values = await _scenario_values(session, contour, [scenario.id])
    return _scenario_out(scenario, values.get(scenario.id, []))


async def create_scenario(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новый сценарий (admin и пользователь): одно значение на условие. Условие дважды или
    значение не того условия — 422; значения нет в контуре — 404; то же название — 409;
    в контуре уже 100 сценариев — 422."""
    v = {"description": None, "values": [], **_scenario_fields(data)}
    await contour_lock(session, contour)
    total, last = (
        await session.execute(
            select(func.count(), func.max(ProcessScenario.sort)).where(
                ProcessScenario.contour == contour
            )
        )
    ).one()
    if total >= MAX_SCENARIOS:
        raise AppError(422, TOO_MANY_SCENARIOS)
    await _check_scenario_values(session, contour, v["values"])
    key = name_key(v["name"])
    await _scenario_taken(session, contour, key, None)
    scenario = ProcessScenario(
        contour=contour,
        name=v["name"],
        name_key=key,
        description=v["description"],
        sort=(last or 0) + 1,
        created_by=user.id,
    )
    session.add(scenario)
    await session.flush()
    session.add_all(
        ProcessScenarioValue(
            contour=contour, scenario_id=scenario.id, condition_id=c, value_id=value_id
        )
        for c, value_id in v["values"]
    )
    session.add(_journal(contour, user.id, SCENARIO_ENTITY, str(scenario.id), "created", None))
    await _commit(session)
    await session.refresh(scenario)
    log.info("scenario_created", extra={"contour": contour, "id": scenario.id})
    return await _scenario_response(session, contour, scenario)


async def update_scenario(
    session: AsyncSession, contour: str, scenario_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Правка сценария: переданные name, description, values (заменяют значения); без
    изменений — без записи в журнал."""
    changes = _scenario_fields(data)
    await contour_lock(session, contour)
    scenario = await _get_scenario(session, contour, scenario_id)
    changed: list[str] = [
        k for k in ("name", "description") if k in changes and changes[k] != getattr(scenario, k)
    ]
    if "name" in changed:
        key = name_key(changes["name"])
        if key != scenario.name_key:
            await _scenario_taken(session, contour, key, scenario.id)
        scenario.name_key = key
    if "values" in changes:
        await _check_scenario_values(session, contour, changes["values"])
        rows = await session.execute(
            select(ProcessScenarioValue).where(
                ProcessScenarioValue.contour == contour,
                ProcessScenarioValue.scenario_id == scenario.id,
            )
        )
        current = list(rows.scalars())
        if {(r.condition_id, r.value_id) for r in current} != set(changes["values"]):
            for row in current:
                await session.delete(row)
            await session.flush()
            session.add_all(
                ProcessScenarioValue(
                    contour=contour, scenario_id=scenario.id, condition_id=c, value_id=value_id
                )
                for c, value_id in changes["values"]
            )
            changed.append("values")
    if changed:
        for k in ("name", "description"):
            if k in changed:
                setattr(scenario, k, changes[k])
        session.add(
            _journal(
                contour,
                user.id,
                SCENARIO_ENTITY,
                str(scenario.id),
                "updated",
                "поля: " + ", ".join(changed),
            )
        )
        await _commit(session)
        await session.refresh(scenario)
        log.info(
            "scenario_updated", extra={"contour": contour, "id": scenario.id, "fields": changed}
        )
    return await _scenario_response(session, contour, scenario)


async def delete_scenario(
    session: AsyncSession, contour: str, scenario_id: int, user: User
) -> None:
    await contour_lock(session, contour)
    scenario = await _get_scenario(session, contour, scenario_id)
    await session.delete(scenario)
    session.add(_journal(contour, user.id, SCENARIO_ENTITY, str(scenario_id), "deleted", None))
    await session.commit()
    log.info("scenario_deleted", extra={"contour": contour, "id": scenario_id})


# --- лист Excel «Условия» -------------------------------------------------------------------

TITLES: dict[str, str] = {
    "condition": "Условие",
    "value": "Значение",
    "description": "Описание условия",
}


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower()).replace("ё", "е")


_HEADS = {_head(title): fld for fld, title in TITLES.items()}


def _columns(row: tuple[Any, ...]) -> dict[str, int]:
    found: dict[str, int] = {}
    for i, cell in enumerate(row):
        fld = _HEADS.get(_head(cell))
        if fld is not None:
            found.setdefault(fld, i)
    return found


@dataclass
class SheetRow:
    row: int  # строка листа Excel
    condition: str
    value: str
    description: str | None


@dataclass
class ParsedConditions:
    rows: list[SheetRow] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)  # {row, code}


def parse_row(row: int, raw: Mapping[str, Any]) -> SheetRow | str:
    """Строка листа «Условия» или код ошибки (без значений ячеек)."""
    condition = clean_name(raw.get("condition"))
    if not condition:
        return "no_condition"
    value = clean_name(raw.get("value"))
    if not value:
        return "no_value"
    if has_separator(condition) or has_separator(value):
        return "bad_name"
    if len(condition) > NAME_MAX or len(value) > NAME_MAX:
        return "name_too_long"
    description = clean_text(raw.get("description")) or None
    if len(description or "") > DESCRIPTION_MAX:
        return "description_too_long"
    return SheetRow(row=row, condition=condition, value=value, description=description)


def parse_conditions_xlsx(data: bytes) -> ParsedConditions | None:
    """Строки листа «Условия» (лист ищется по шапке со всеми столбцами, сначала — с этим
    названием); листа нет — None. Лист с этим названием без распознанной шапки — ошибка
    bad_header (лист не применяется). Строка с ошибкой пропускается. Коды — без значений
    ячеек."""
    found = find_sheet_rows(data, SHEET, lambda r: all(f in _columns(r) for f in TITLES))
    if found is None:
        first = first_row_number(data, SHEET)
        if first is None:
            return None
        return ParsedConditions(errors=[{"row": first, "code": "bad_header"}])
    (_, header), *body = found
    cols = _columns(header)
    parsed = ParsedConditions()
    for row_no, row in body:
        raw = {f: row[i] if i < len(row) else None for f, i in cols.items()}
        item = parse_row(row_no, raw)
        if isinstance(item, str):
            parsed.errors.append({"row": row_no, "code": item})
        else:
            parsed.rows.append(item)
    return parsed


def empty_report(sheet: bool) -> dict[str, Any]:
    return {
        "sheet": sheet,
        "conditions_added": 0,
        "values_added": 0,
        "descriptions_filled": 0,
        "errors": [],
        "processes_changed": 0,
        "warnings": [],
    }


Pair = tuple[str, str]  # (name_key условия, name_key значения)


@dataclass
class ConditionPlan:
    """Справочник после листа «Условия» и условия процессов по столбцу «Условия»."""

    report: dict[str, Any]
    current: Dictionary
    # новые условия: name_key -> (название, описание); новые значения: (пара, название)
    new_conditions: dict[str, tuple[str, str | None]] = field(default_factory=dict)
    new_values: list[tuple[Pair, str]] = field(default_factory=list)
    filled: list[tuple[ProcessCondition, str]] = field(default_factory=list)
    # номер процесса -> пары значений (заменяют набор процесса)
    processes: dict[str, set[Pair]] = field(default_factory=dict)

    @property
    def known(self) -> set[Pair]:
        """Пары справочника после листа «Условия» того же файла."""
        return {*self.current.keys().values(), *(pair for pair, _ in self.new_values)}

    def resolve(self, groups: Mapping[str, set[str]]) -> set[Pair] | None:
        """Разобранная ячейка -> пары справочника; неизвестное условие или значение, больше
        MAX_ELEMENT_VALUES значений — None (код bad_conditions)."""
        pairs = {(c, v) for c, values in groups.items() for v in values}
        if len(pairs) > MAX_ELEMENT_VALUES or not pairs <= self.known:
            return None
        return pairs


async def plan_import(
    session: AsyncSession, contour: str, parsed: ParsedConditions | None
) -> ConditionPlan:
    """Сопоставление листа «Условия» со справочником по name_key: недостающие условия
    и значения добавляются, пустое описание условия заполняется первым описанием листа;
    ничего не переименовывается и не удаляется. Значение сверх MAX_VALUES у условия —
    ошибка too_many_values, новое условие сверх MAX_CONDITIONS в контуре — too_many_conditions
    (строка пропущена). Вызывать под блокировкой перечня контура."""
    current = await dictionary(session, contour)
    if parsed is None:
        return ConditionPlan(empty_report(False), current)
    report = empty_report(True)
    plan = ConditionPlan(report, current)
    errors = list(parsed.errors)
    conditions = {c.name_key: c for c in current.conditions}
    names = {c.id: c.name_key for c in current.conditions}
    counts: dict[str, int] = {}
    for v in current.values:
        counts[names[v.condition_id]] = counts.get(names[v.condition_id], 0) + 1
    known = set(current.keys().values())
    descriptions: dict[str, str] = {}
    for item in parsed.rows:
        ck, vk = name_key(item.condition), name_key(item.value)
        if (ck, vk) not in known:
            new_condition = ck not in conditions and ck not in plan.new_conditions
            if new_condition and len(conditions) + len(plan.new_conditions) >= MAX_CONDITIONS:
                errors.append({"row": item.row, "code": "too_many_conditions"})
                continue
            if counts.get(ck, 0) >= MAX_VALUES:
                errors.append({"row": item.row, "code": "too_many_values"})
                continue
            if new_condition:
                plan.new_conditions[ck] = (item.condition, None)
            plan.new_values.append(((ck, vk), item.value))
            known.add((ck, vk))
            counts[ck] = counts.get(ck, 0) + 1
        if item.description:
            descriptions.setdefault(ck, item.description)
    for ck, description in descriptions.items():
        if ck in plan.new_conditions:
            plan.new_conditions[ck] = (plan.new_conditions[ck][0], description)
        elif conditions[ck].description is None:
            plan.filled.append((conditions[ck], description))
    report["errors"] = sorted(errors, key=lambda e: e["row"])
    report["conditions_added"] = len(plan.new_conditions)
    report["values_added"] = len(plan.new_values)
    report["descriptions_filled"] = len(plan.filled)
    return plan


async def plan_processes(
    session: AsyncSession,
    contour: str,
    plan: ConditionPlan,
    cells: Sequence[tuple[int, str, str | None]],
) -> None:
    """Столбец «Условия» листа «Бизнес-процессы»: cells — (строка, номер, текст ячейки)
    процессов файла, когда столбец есть. Ячейка заменяет набор процесса; ошибка разбора или
    неизвестное значение — предупреждение bad_conditions (набор не меняется); тип (уровень 1)
    с непустой ячейкой — type_conditions (игнорируется)."""
    keys = plan.current.keys()
    current: dict[str, set[Pair]] = {}
    for row in await _process_rows(session, contour):
        if row.value_id in keys:
            current.setdefault(row.process_number, set()).add(keys[row.value_id])
    warnings = plan.report["warnings"]
    for row_no, number, text in cells:
        try:
            groups = parse_cell(text)
        except ValueError:
            groups = None
        pairs = plan.resolve(groups) if groups is not None else None
        if pairs is None:
            warnings.append({"row": row_no, "code": "bad_conditions", "number": number})
            continue
        if depth_of(number) == 1:
            if pairs:
                warnings.append({"row": row_no, "code": "type_conditions", "number": number})
            continue
        if pairs != current.get(number, set()):
            plan.processes[number] = pairs
    plan.report["processes_changed"] = len(plan.processes)


async def apply_import(
    session: AsyncSession, contour: str, plan: ConditionPlan, user_id: Any
) -> dict[Pair, int]:
    """Запись справочника из листа в транзакции загрузки (без commit): новые условия (после
    последнего), новые значения (после последнего значения условия), пустые описания.
    Возвращает пару -> id значения для столбцов «Условия» (с новыми значениями)."""
    conditions = {c.name_key: c for c in plan.current.conditions}
    last = max((c.sort for c in plan.current.conditions), default=0)
    for sort, (key, (name, description)) in enumerate(plan.new_conditions.items(), start=last + 1):
        condition = ProcessCondition(
            contour=contour,
            name=name,
            name_key=key,
            description=description,
            sort=sort,
            created_by=user_id,
        )
        session.add(condition)
        conditions[key] = condition
    for condition, description in plan.filled:
        condition.description = description
    await session.flush()
    sorts: dict[int, int] = {}
    for v in plan.current.values:
        sorts[v.condition_id] = max(sorts.get(v.condition_id, 0), v.sort)
    ids = {pair: value_id for value_id, pair in plan.current.keys().items()}
    created: list[tuple[Pair, ProcessConditionValue]] = []
    for (ck, vk), name in plan.new_values:
        condition = conditions[ck]
        sorts[condition.id] = sorts.get(condition.id, 0) + 1
        value = ProcessConditionValue(
            contour=contour,
            condition_id=condition.id,
            name=name,
            name_key=vk,
            sort=sorts[condition.id],
            created_by=user_id,
        )
        session.add(value)
        created.append(((ck, vk), value))
    await session.flush()
    ids.update({pair: value.id for pair, value in created})
    return ids


async def apply_processes(
    session: AsyncSession, contour: str, plan: ConditionPlan, ids: Mapping[Pair, int], user_id: Any
) -> None:
    """Наборы процессов из столбца «Условия» (без commit и без записей change_log)."""
    sets = {number: {ids[p] for p in pairs} for number, pairs in plan.processes.items()}
    await apply_process_sets(session, contour, sets, user_id)


async def flow_pairs(session: AsyncSession, contour: str) -> dict[int, set[Pair]]:
    """id связи -> пары её условий (сверка столбца «Условия» листа «Входы и выходы»)."""
    keys = (await dictionary(session, contour)).keys()
    rows = await session.execute(
        select(ProcessFlowCondition.flow_id, ProcessFlowCondition.value_id).where(
            ProcessFlowCondition.contour == contour
        )
    )
    out: dict[int, set[Pair]] = {}
    for flow_id, value_id in rows.all():
        if value_id in keys:
            out.setdefault(flow_id, set()).add(keys[value_id])
    return out


async def sheet_lines(session: AsyncSession, contour: str) -> list[list[Any]]:
    """Строки листа «Условия» выгрузки (порядок TITLES): строка на значение, условия
    и значения по порядку; описание — в каждой строке условия."""
    d = await dictionary(session, contour)
    return [[c.name, v.name, c.description] for c in d.conditions for v in d.by_condition[c.id]]


async def process_cells(session: AsyncSession, contour: str) -> dict[str, str]:
    """Номер процесса -> текст столбца «Условия» (выгрузка листа «Бизнес-процессы»)."""
    d = await dictionary(session, contour)
    grouped: dict[str, list[int]] = {}
    for row in await _process_rows(session, contour):
        grouped.setdefault(row.process_number, []).append(row.value_id)
    return {n: text for n, ids in grouped.items() if (text := d.cell(ids))}


async def flow_cells(session: AsyncSession, contour: str) -> dict[int, str]:
    """id связи -> текст столбца «Условия» (выгрузка листа «Входы и выходы»)."""
    d = await dictionary(session, contour)
    return {
        flow_id: text
        for flow_id, ids in (await flow_values(session, contour)).items()
        if (text := d.cell(ids))
    }
