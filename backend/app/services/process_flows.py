"""Связи процессов — входы и выходы (спринт 35, ADR-25).

Одна запись process_flow на передачу: источник → получатель и название выхода. Сторона — номер
процесса, внешняя сторона текстом или пусто; хотя бы один конец — процесс; тип (уровень 1),
предок и потомок концом не бывают. Концы — номера без FK: удаление процесса связь не трогает,
конец без процесса — «разрыв» (source_missing / target_missing), проверяется только при
создании связи и смене конца. Триггер процесса — признак is_trigger у его входа (не больше
одного): отметка переносится с другого входа той же операцией. Уникальность — концы и
нормализованное название (name_key). Создание, правка и удаление — под блокировкой перечня
контура (process_import.contour_lock).

Лист Excel «Входы и выходы» (выгрузка карты и загрузка перечня) заменяет связи контура: строка
с известным «Кодом связи» обновляет связь, иначе сопоставляется по концам и названию, иначе
добавляется; связи без строки удаляются. Ошибка в любой строке — связи не применяются.
Номера процессов на листе — текстом: ячейка-число с дробной частью не принимается (Excel
превращает 2.10 в 2.1), выгрузка ставит столбцам номеров текстовый формат.

Лист заменяет и выходы контура (ADR-33): строка «процесс + название, без получателя» — выход
без передач (выгрузка пишет такие строки после передач, «Код связи» пуст); выходы — все пары
(источник-процесс, name_key) строк листа. Выход с той же парой сохраняет id, название — из
первой строки листа с ней, у передач — то же название; выходы вне листа удаляются (входят
в отпечаток подтверждения).

Выходы процесса (спринт 43, ADR-33) — справочник process_output (services.process_outputs).
У каждой передачи есть получатель. Передача от процесса с названием ссылается на выход
источника (output_id) и несёт копию его названия: создание и правка связи находят выход
по (source_number, name_key) или создают его; выход, оставшийся без передач, сохраняется
(«не используется»). Связь «процесс → процесс» — передачи с названием (выходами) или одна
безымянная: передача с названием занимает место безымянной, безымянная рядом с передачами
с названием не создаётся.

Справочники (спринт 45, ADR-35): передача с названием ссылается на запись «Документы
и информация» (artifact_id; у передачи выхода — запись выхода), внешний конец — на запись
«Внешние стороны» (source_party_id / target_party_id). Текст из формы или листа находит
запись по name_key или создаёт её (services.process_dictionaries) до проверок уникальности;
в связь и выход пишется написание записи. Совпадение строк листа и связей — по ключам текстов.

Условия связи (спринт 39, ADR-29) — condition_value_ids в создании и правке, столбец «Условия»
листа (services.process_conditions); удаляются вместе со связью. Столбца нет — условия
сохранившихся связей не меняются, новые связи — без условий.

Названия, примечания и внешние стороны — свободные тексты: в логи, change_log, тексты ошибок
и отчёт загрузки не попадают (только id связей и номера процессов).
"""

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    ChangeLog,
    ExternalParty,
    Process,
    ProcessArtifact,
    ProcessFlow,
    ProcessOutput,
    User,
)
from app.domain.reference import clean
from app.services import process_conditions, process_dictionaries
from app.services.process_import import (
    clean_name,
    clean_text,
    contour_lock,
    depth_of,
    is_valid_number,
    normalize_number,
    number_key,
)
from app.services.xlsx import find_sheet_rows, first_row_number

log = get_logger(__name__)

ENTITY = "process"
FIELD = "flow"
TRIGGER_FIELD = "trigger_input"
OUTPUT_FIELD = "output"  # журнал выходов процесса (ADR-33)
SHEET = "Входы и выходы"
MAX_FLOWS = 200  # связей на процесс, оба направления
MAX_CONTOUR_FLOWS = 5000  # связей в контуре
MAX_OUTPUTS = 100  # выходов на процесс (ADR-33)
MAX_CONTOUR_OUTPUTS = 5000  # выходов в контуре (ADR-33)
NAME_MAX = 500
TEXT_MAX = 300
NOTE_MAX = 2000
# название и внешняя сторона входят в уникальный индекс: строка индекса btree — до 2704 байт
KEY_MAX_BYTES = 2400
UNIQUE = "uq_process_flow_ends_name"

# ключи значений связи: стороны, название, примечание, триггер
_SIDES = ("source_number", "source_text", "target_number", "target_text")
_VALUES = (*_SIDES, "name", "note", "is_trigger")

# код ошибки (он же — в отчёте загрузки листа) -> текст ошибки API; no_recipient, pair_mixed,
# too_many_outputs и too_many_outputs_total — только коды строк листа (ADR-33)
MESSAGES: dict[str, str] = {
    "number_and_text": "Укажите процесс или внешнюю сторону, не оба сразу",
    "no_process_end": "Источник или получатель должен быть процессом",
    "self_loop": "Источник и получатель совпадают",
    "type_end": "Тип процессов не может быть источником или получателем",
    "ancestor_end": "Связь процесса с его подпроцессом не создаётся",
    "trigger_without_target": "Триггером может быть только вход процесса",
    "name_too_long": "Название связи слишком длинное",
    "recipient_required": "Укажите получателя: процесс или внешнюю сторону",
    "no_recipient": "Нет ни получателя, ни названия выхода",
    "link_has_outputs": "У связи уже есть выходы — измените набор связи",
    "pair_mixed": "У связи уже есть выходы — уберите строку без названия",
    "too_many_outputs": f"У процесса больше {MAX_OUTPUTS} выходов",
    "too_many_outputs_total": f"В контуре больше {MAX_CONTOUR_OUTPUTS} выходов",
    "bad_number": "Некорректный № БП: цифры через точку, например 1.2.3",
}


def name_key(name: str) -> str:
    """Нормализованное название связи для уникальности и сопоставления строк листа: trim,
    пробельные символы подряд — один пробел, casefold. Единственное место расчёта name_key."""
    return " ".join(name.split()).casefold()


def key_too_long(key: str, *texts: str | None) -> bool:
    """Название (name_key) и внешняя сторона не помещаются в строку уникального индекса."""
    return len(key.encode()) + sum(len(t.encode()) for t in texts if t) > KEY_MAX_BYTES


def side_error(v: Mapping[str, Any]) -> str | None:
    """Код ошибки состава сторон: номер и текст вместе, нет конца-процесса, петля, триггер без
    получателя-процесса."""
    if (v["source_number"] and v["source_text"]) or (v["target_number"] and v["target_text"]):
        return "number_and_text"
    if not v["source_number"] and not v["target_number"]:
        return "no_process_end"
    if v["source_number"] == v["target_number"]:
        return "self_loop"
    if v["is_trigger"] and not v["target_number"]:
        return "trigger_without_target"
    return None


def end_error(number: str, other: str | None) -> str | None:
    """Код ошибки конца-процесса по номерам: тип (уровень 1), предок или потомок другого конца."""
    if depth_of(number) == 1:
        return "type_end"
    if other and (other.startswith(f"{number}.") or number.startswith(f"{other}.")):
        return "ancestor_end"
    return None


def _ends(flow: ProcessFlow) -> str:
    """«источник → получатель» для журнала: номера процессов, внешняя сторона — без текста."""

    def side(number: str | None, external: str | None) -> str:
        return number or ("внешняя сторона" if external else "—")

    return (
        f"{side(flow.source_number, flow.source_text)} → "
        f"{side(flow.target_number, flow.target_text)}"
    )


def journal(contour: str, user: User, number: str, fld: str, comment: str) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=ENTITY,
        entity_key=number,
        field=fld,
        old_value=None,
        new_value=None,
        comment=comment,
    )


# --- чтение ---------------------------------------------------------------------------------


async def _known(session: AsyncSession, contour: str, numbers: Iterable[str | None]) -> set[str]:
    """Номера из набора, которые есть в перечне контура."""
    wanted = {n for n in numbers if n}
    if not wanted:
        return set()
    found = await session.execute(
        select(Process.number).where(Process.contour == contour, Process.number.in_(wanted))
    )
    return set(found.scalars())


def _out(flow: ProcessFlow, known: set[str], values: list[int]) -> dict[str, Any]:
    return {
        "id": flow.id,
        "output_id": flow.output_id,
        "artifact_id": flow.artifact_id,  # ADR-35: записи справочников
        "source_party_id": flow.source_party_id,
        "target_party_id": flow.target_party_id,
        **{k: getattr(flow, k) for k in _VALUES},
        "sort": flow.sort,
        "source_missing": flow.source_number is not None and flow.source_number not in known,
        "target_missing": flow.target_number is not None and flow.target_number not in known,
        "condition_value_ids": values,
    }


async def _contour_flows(session: AsyncSession, contour: str) -> list[ProcessFlow]:
    rows = await session.execute(
        select(ProcessFlow)
        .where(ProcessFlow.contour == contour)
        .order_by(ProcessFlow.sort, ProcessFlow.id)
    )
    return list(rows.scalars())


async def _contour_outputs(session: AsyncSession, contour: str) -> list[ProcessOutput]:
    rows = await session.execute(
        select(ProcessOutput).where(ProcessOutput.contour == contour).order_by(ProcessOutput.id)
    )
    return list(rows.scalars())


async def list_flows(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Связи контура по порядку (sort, id) с признаками разрыва и условиями."""
    flows = await _contour_flows(session, contour)
    known = await _known(
        session, contour, (n for f in flows for n in (f.source_number, f.target_number))
    )
    values = await process_conditions.flow_values(session, contour)
    return [_out(f, known, values.get(f.id, [])) for f in flows]


async def _one(session: AsyncSession, contour: str, flow: ProcessFlow) -> dict[str, Any]:
    return (await flows_out(session, contour, [flow]))[0]


async def flows_out(
    session: AsyncSession, contour: str, flows: list[ProcessFlow]
) -> list[dict[str, Any]]:
    """Ответ FlowOut для связей контура (тот же порядок): признаки разрыва и условия."""
    known = await _known(
        session, contour, (n for f in flows for n in (f.source_number, f.target_number))
    )
    values = await process_conditions.flow_values(session, contour, [f.id for f in flows])
    return [_out(f, known, values.get(f.id, [])) for f in flows]


async def flow_numbers(
    session: AsyncSession, contour: str, flow_ids: Iterable[int]
) -> dict[int, str]:
    """id связи -> номер для журнала связей (источник, иначе получатель), по порядку id."""
    wanted = list(flow_ids)
    if not wanted:
        return {}
    rows = await session.execute(
        select(ProcessFlow.id, ProcessFlow.source_number, ProcessFlow.target_number)
        .where(ProcessFlow.contour == contour, ProcessFlow.id.in_(wanted))
        .order_by(ProcessFlow.id)
    )
    return {i: source or target or "" for i, source, target in rows.all()}


async def trigger_inputs(
    session: AsyncSession, contour: str, number: str | None = None
) -> dict[str, dict[str, Any]]:
    """Номер процесса -> его вход-триггер (ProcessOut.trigger_input), одним запросом на контур
    (number — только этот процесс). source_name и source_map_code — название и код по карте
    процесса-источника (нет в перечне или внешний — None)."""
    stmt = (
        select(
            ProcessFlow.target_number,
            ProcessFlow.id,
            ProcessFlow.name,
            ProcessFlow.source_number,
            ProcessFlow.source_text,
            Process.name,
            Process.map_code,
        )
        .outerjoin(
            Process,
            and_(
                Process.contour == ProcessFlow.contour,
                Process.number == ProcessFlow.source_number,
            ),
        )
        .where(ProcessFlow.contour == contour, ProcessFlow.is_trigger)
    )
    if number is not None:
        stmt = stmt.where(ProcessFlow.target_number == number)
    return {
        str(target): {  # у триггера получатель — всегда процесс (CHECK trigger_target)
            "flow_id": flow_id,
            "name": name,
            "source_number": source_number,
            "source_name": source_name,
            "source_map_code": source_map_code,
            "source_text": source_text,
        }
        for (
            target,
            flow_id,
            name,
            source_number,
            source_text,
            source_name,
            source_map_code,
        ) in (await session.execute(stmt)).all()
    }


def touching(numbers: Iterable[str]) -> Any:
    """Условие «связь касается любого из номеров» (источником или получателем)."""
    wanted = list(numbers)
    return or_(ProcessFlow.source_number.in_(wanted), ProcessFlow.target_number.in_(wanted))


async def count_touching(session: AsyncSession, contour: str, numbers: Iterable[str]) -> int:
    """Число связей контура, касающихся номеров (сводка влияния удаления ветки)."""
    stmt = select(func.count()).where(ProcessFlow.contour == contour, touching(numbers))
    return int((await session.execute(stmt)).scalar_one())


# --- создание, правка, удаление -------------------------------------------------------------


def checked_number(value: object) -> str | None:
    number = normalize_number(value)
    if not number:
        return None
    if not is_valid_number(number):  # значение в текст ошибки не попадает
        raise AppError(422, MESSAGES["bad_number"])
    return number


def _normalize(data: Mapping[str, Any]) -> dict[str, Any]:
    """Переданные поля запроса в значения связи: номера — как № БП, тексты — как после
    выгрузки в Excel и загрузки обратно (название и внешняя сторона — в одну строку)."""
    out: dict[str, Any] = {}
    for key in ("source_number", "target_number"):
        if key in data:
            out[key] = checked_number(data[key])
    for key in ("source_text", "target_text"):
        if key in data:
            out[key] = clean_name(data[key]) or None
    if "name" in data:
        out["name"] = clean_name(data["name"])
    if "note" in data:
        out["note"] = clean_text(data["note"]) or None
    if "is_trigger" in data:
        out["is_trigger"] = bool(data["is_trigger"])
    return out


async def check_process_end(
    session: AsyncSession, contour: str, number: str, other: str | None
) -> None:
    """Конец-процесс: есть в перечне, не тип, не предок и не потомок другого конца."""
    if await session.get(Process, (contour, number)) is None:
        raise AppError(422, f"Процесс {number} не найден в перечне")
    code = end_error(number, other)
    if code:
        raise AppError(422, MESSAGES[code])


async def _check_end(
    session: AsyncSession,
    contour: str,
    number: str,
    other: str | None,
    flow_id: int | None,
) -> None:
    """Новый или изменённый конец: процесс есть в перечне, не тип, не предок и не потомок
    другого конца; у процесса меньше MAX_FLOWS связей (без самой связи flow_id)."""
    await check_process_end(session, contour, number, other)
    stmt = select(func.count()).where(ProcessFlow.contour == contour, touching([number]))
    if flow_id is not None:
        stmt = stmt.where(ProcessFlow.id != flow_id)
    if (await session.execute(stmt)).scalar_one() >= MAX_FLOWS:
        raise AppError(422, f"У процесса {number} уже {MAX_FLOWS} связей")


async def _check_unique(
    session: AsyncSession, contour: str, v: Mapping[str, Any], key: str, flow_id: int | None
) -> None:
    """Те же концы и нормализованное название у другой связи контура — 409."""
    if key_too_long(key, v["source_text"], v["target_text"]):
        raise AppError(422, MESSAGES["name_too_long"])
    stmt = select(ProcessFlow.id).where(
        ProcessFlow.contour == contour,
        ProcessFlow.name_key == key,
        *(getattr(ProcessFlow, side).is_not_distinct_from(v[side]) for side in _SIDES),
    )
    if flow_id is not None:
        stmt = stmt.where(ProcessFlow.id != flow_id)
    if (await session.execute(stmt.limit(1))).first() is not None:
        raise AppError(409, "Такая связь уже есть")


async def _clear_trigger(
    session: AsyncSession, contour: str, target: str, keep_id: int | None
) -> None:
    """Снять отметку триггера с других входов получателя — до установки новой: частичный
    уникальный индекс проверяется сразу, порядок UPDATE важен."""
    stmt = (
        update(ProcessFlow)
        .where(
            ProcessFlow.contour == contour,
            ProcessFlow.target_number == target,
            ProcessFlow.is_trigger,
        )
        .values(is_trigger=False)
    )
    if keep_id is not None:
        stmt = stmt.where(ProcessFlow.id != keep_id)
    await session.execute(stmt)


async def _get(session: AsyncSession, contour: str, flow_id: int) -> ProcessFlow:
    flow = await session.get(ProcessFlow, flow_id)
    if flow is None or flow.contour != contour:
        raise AppError(404, "Связь не найдена")
    return flow


async def find_output(
    session: AsyncSession, contour: str, number: str, key: str
) -> ProcessOutput | None:
    """Выход процесса по нормализованному названию."""
    stmt = select(ProcessOutput).where(
        ProcessOutput.contour == contour,
        ProcessOutput.process_number == number,
        ProcessOutput.name_key == key,
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def add_output(
    session: AsyncSession, contour: str, number: str, artifact: ProcessArtifact, user: User
) -> ProcessOutput:
    """Новый выход процесса в конце его набора (без commit, под блокировкой перечня
    контура): у процесса меньше MAX_OUTPUTS выходов, в контуре — меньше MAX_CONTOUR_OUTPUTS.
    Выход ссылается на запись artifact, название — её копия (ADR-35). Журнал — id выхода,
    без названия."""
    count, last = (
        await session.execute(
            select(func.count(), func.max(ProcessOutput.sort)).where(
                ProcessOutput.contour == contour, ProcessOutput.process_number == number
            )
        )
    ).one()
    if count >= MAX_OUTPUTS:
        raise AppError(422, f"У процесса {number} уже {MAX_OUTPUTS} выходов")
    total = select(func.count()).where(ProcessOutput.contour == contour)
    if (await session.execute(total)).scalar_one() >= MAX_CONTOUR_OUTPUTS:
        raise AppError(422, f"В контуре уже {MAX_CONTOUR_OUTPUTS} выходов")
    output = ProcessOutput(
        contour=contour,
        process_number=number,
        artifact_id=artifact.id,
        name=artifact.name,
        name_key=artifact.name_key,
        sort=(last or 0) + 1,
        created_by=user.id,
    )
    session.add(output)
    await session.flush()
    session.add(journal(contour, user, number, OUTPUT_FIELD, f"выход {output.id} создан"))
    return output


@dataclass
class Refs:
    """Записи справочников связи (ADR-35): название и внешние концы."""

    artifact: ProcessArtifact | None = None
    source_party: ExternalParty | None = None
    target_party: ExternalParty | None = None

    def apply(self, flow: ProcessFlow) -> None:
        """Ссылки связи на записи (копии текстов уже в значениях связи)."""
        flow.artifact_id = self.artifact.id if self.artifact else None
        flow.source_party_id = self.source_party.id if self.source_party else None
        flow.target_party_id = self.target_party.id if self.target_party else None


async def resolve(session: AsyncSession, contour: str, v: dict[str, Any], user: User) -> Refs:
    """Тексты связи -> записи справочников (без commit, под блокировкой перечня контура):
    по name_key или новые; в v — написание записей. Пустое название и пустой конец — без
    записи."""
    refs = Refs()
    if name_key(v["name"]):
        refs.artifact = await process_dictionaries.artifact_for(session, contour, v["name"], user)
        v["name"] = refs.artifact.name
    if v["source_text"]:
        refs.source_party = await process_dictionaries.party_for(
            session, contour, v["source_text"], user
        )
        v["source_text"] = refs.source_party.name
    if v["target_text"]:
        refs.target_party = await process_dictionaries.party_for(
            session, contour, v["target_text"], user
        )
        v["target_text"] = refs.target_party.name
    return refs


async def _flow_output(
    session: AsyncSession, contour: str, v: Mapping[str, Any], refs: Refs, user: User
) -> int | None:
    """Выход передачи: источник — процесс и название не пустое — выход источника с записью
    названия (нет — создаётся), иначе None."""
    if not v["source_number"] or refs.artifact is None:
        return None
    output = await find_output(session, contour, v["source_number"], refs.artifact.name_key)
    if output is None:
        output = await add_output(session, contour, v["source_number"], refs.artifact, user)
    return output.id


def _recipient(v: Mapping[str, Any]) -> None:
    if not v["target_number"] and not v["target_text"]:
        raise AppError(422, MESSAGES["recipient_required"])


async def _pair_unnamed(
    session: AsyncSession, contour: str, v: Mapping[str, Any], key: str, flow_id: int | None
) -> ProcessFlow | None:
    """Связь «процесс → процесс» — передачи с выходами или одна безымянная (ADR-33).
    Безымянная передача в паре, где есть передачи с названием, — 422; передача с названием
    в паре с безымянной — возвращается безымянная: её поглощает передача с названием.
    flow_id — сама редактируемая передача (не учитывается)."""
    if not v["source_number"] or not v["target_number"]:
        return None
    stmt = select(ProcessFlow).where(
        ProcessFlow.contour == contour,
        ProcessFlow.source_number == v["source_number"],
        ProcessFlow.target_number == v["target_number"],
    )
    if flow_id is not None:
        stmt = stmt.where(ProcessFlow.id != flow_id)
    others = list((await session.execute(stmt.order_by(ProcessFlow.id))).scalars())
    if not key:
        if any(f.name_key for f in others):
            raise AppError(422, MESSAGES["link_has_outputs"])
        return None
    return next((f for f in others if not f.name_key), None)


def _comment(action: str, flow: ProcessFlow) -> str:
    mark = ", запускает получателя" if flow.is_trigger else ""
    return f"{action} связь №{flow.id}: {_ends(flow)}{mark}"


async def create_flow(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новая связь (admin и пользователь). data — поля FlowCreate. Оба конца проверяются;
    is_trigger — отметка переносится с другого входа получателя. В контуре не больше
    MAX_CONTOUR_FLOWS связей. condition_value_ids — значения условий контура (повтор — 422,
    чужое — 404). Пара «процесс → процесс» (ADR-33): безымянная передача рядом с передачами
    с названием — 422; передача с названием занимает запись безымянной передачи пары
    (id, условия, триггер и примечание сохраняются, если новые не заданы)."""
    v = {**dict.fromkeys(_SIDES), "name": "", "note": None, "is_trigger": False, **_normalize(data)}
    conditions = list(data.get("condition_value_ids") or [])
    code = side_error(v)
    if code:
        raise AppError(422, MESSAGES[code])
    _recipient(v)
    await contour_lock(session, contour)
    key = name_key(v["name"])
    reuse = await _pair_unnamed(session, contour, v, key, None)
    total, last = (
        await session.execute(
            select(func.count(), func.max(ProcessFlow.sort)).where(ProcessFlow.contour == contour)
        )
    ).one()
    if reuse is None and total >= MAX_CONTOUR_FLOWS:
        raise AppError(422, f"В контуре уже {MAX_CONTOUR_FLOWS} связей")
    for number, other in (
        (v["source_number"], v["target_number"]),
        (v["target_number"], v["source_number"]),
    ):
        if number:
            await _check_end(session, contour, number, other, reuse.id if reuse else None)
    refs = await resolve(session, contour, v, user)  # до проверки уникальности (ADR-35)
    await _check_unique(session, contour, v, key, None)
    await process_conditions.check_values(session, contour, conditions)
    output_id = await _flow_output(session, contour, v, refs, user)
    if v["is_trigger"]:
        await _clear_trigger(session, contour, v["target_number"], reuse.id if reuse else None)
    if reuse is not None:  # безымянная передача пары становится передачей с названием
        reuse.name = v["name"]
        reuse.name_key = key
        reuse.output_id = output_id
        refs.apply(reuse)
        reuse.note = v["note"] if v["note"] is not None else reuse.note
        reuse.is_trigger = reuse.is_trigger or v["is_trigger"]
        await _save(session, contour, user, reuse, "изменена", conditions or None)
        log.info("process_flow_updated", extra={"contour": contour, "id": reuse.id})
        return await _one(session, contour, reuse)
    flow = ProcessFlow(
        contour=contour,
        name_key=key,
        output_id=output_id,
        sort=(last or 0) + 1,
        created_by=user.id,
        **v,
    )
    refs.apply(flow)
    session.add(flow)
    await _save(session, contour, user, flow, "добавлена", conditions)
    log.info("process_flow_created", extra={"contour": contour, "id": flow.id})
    return await _one(session, contour, flow)


async def _save(
    session: AsyncSession,
    contour: str,
    user: User,
    flow: ProcessFlow,
    action: str | None,
    conditions: list[int] | None = None,
) -> None:
    """Запись связи и журнала: action — действие со связью (None — менялись только условия),
    conditions — новый набор значений условий (None — без изменений)."""
    try:
        await session.flush()
        number = flow.source_number or flow.target_number or ""
        if action:
            session.add(journal(contour, user, number, FIELD, _comment(action, flow)))
        if conditions is not None:
            changed = await process_conditions.apply_flow_sets(
                session, contour, {flow.id: set(conditions)}, user.id
            )
            if flow.id in changed:
                comment = process_conditions.flow_comment(flow.id, *changed[flow.id])
                session.add(journal(contour, user, number, process_conditions.FIELD, comment))
        await session.commit()
    except IntegrityError:  # страховка: проверки выше идут под блокировкой перечня контура
        await session.rollback()
        raise AppError(409, "Такая связь уже есть") from None
    await session.refresh(flow)


async def update_flow(
    session: AsyncSession, contour: str, flow_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Правка связи. data — переданные поля FlowPatch. Проверяются только изменённые концы:
    связь с «разрывом» остаётся редактируемой. Получатель сменён или убран без is_trigger
    в запросе — отметка триггера переносится на новый процесс-получатель, а без него
    снимается. condition_value_ids: null или нет ключа — без изменений, [] — без условий.
    Пара «процесс → процесс» (ADR-33): передача без названия рядом с передачами с названием
    — 422; передача с названием, перешедшая в пару с безымянной, её поглощает: безымянная
    удаляется с условиями, её отметка триггера переходит к этой передаче."""
    changes = _normalize(data)
    conditions = data.get("condition_value_ids")
    await contour_lock(session, contour)
    flow = await _get(session, contour, flow_id)
    if conditions is not None:
        await process_conditions.check_values(session, contour, conditions)
        current = (await process_conditions.flow_values(session, contour, [flow.id])).get(flow.id)
        if set(conditions) == set(current or []):
            conditions = None
    v = {**{k: getattr(flow, k) for k in _VALUES}, **changes}
    if "is_trigger" not in changes:
        v["is_trigger"] = flow.is_trigger and v["target_number"] is not None
    refs = await resolve(session, contour, v, user)  # до сравнения и уникальности (ADR-35)
    if all(v[k] == getattr(flow, k) for k in _VALUES):  # без изменений — без записи в журнал
        if conditions is not None:
            await _save(session, contour, user, flow, None, list(conditions))
            log.info("process_flow_updated", extra={"contour": contour, "id": flow.id})
        return await _one(session, contour, flow)
    code = side_error(v)
    if code:
        raise AppError(422, MESSAGES[code])
    _recipient(v)
    for side, other in (("source_number", "target_number"), ("target_number", "source_number")):
        if v[side] and v[side] != getattr(flow, side):
            await _check_end(session, contour, v[side], v[other], flow.id)
    key = name_key(v["name"])
    if key != flow.name_key or any(v[s] != getattr(flow, s) for s in _SIDES):
        await _check_unique(session, contour, v, key, flow.id)
    moved = any(v[s] != getattr(flow, s) for s in ("source_number", "target_number"))
    if moved or (not key and flow.name_key):  # передача входит в пару заново или теряет имя
        absorbed = await _pair_unnamed(session, contour, v, key, flow.id)
        if absorbed is not None:
            if absorbed.is_trigger and not v["is_trigger"]:
                v["is_trigger"] = True
            await session.delete(absorbed)
            await session.flush()
            session.add(
                journal(contour, user, v["source_number"], FIELD, _comment("удалена", absorbed))
            )
    # источник или название сменились — выход пересчитывается; прежний остаётся у процесса
    output_id = await _flow_output(session, contour, v, refs, user)
    if v["is_trigger"]:  # до изменения связи: autoflush не опередит снятие прежней отметки
        await _clear_trigger(session, contour, v["target_number"], flow.id)
    for k in _VALUES:
        setattr(flow, k, v[k])
    flow.name_key = key
    flow.output_id = output_id
    refs.apply(flow)
    await _save(
        session, contour, user, flow, "изменена", None if conditions is None else list(conditions)
    )
    log.info("process_flow_updated", extra={"contour": contour, "id": flow.id})
    return await _one(session, contour, flow)


async def delete_flow(session: AsyncSession, contour: str, flow_id: int, user: User) -> None:
    await contour_lock(session, contour)
    flow = await _get(session, contour, flow_id)
    number = flow.source_number or flow.target_number or ""
    await session.delete(flow)
    session.add(journal(contour, user, number, FIELD, _comment("удалена", flow)))
    await session.commit()
    log.info("process_flow_deleted", extra={"contour": contour, "id": flow_id})


async def set_trigger(
    session: AsyncSession, contour: str, number: str, flow_id: int | None, user: User
) -> bool:
    """Триггер процесса из PATCH /processes/{number} (trigger_flow_id): flow_id — вход этого
    процесса становится триггером (с других входов отметка снимается), None — триггера-входа
    нет. Вызывать под блокировкой перечня контура; без commit. True — отметка изменилась
    (запись в change_log: номер связи, без названия)."""
    current = (
        await session.execute(
            select(ProcessFlow).where(
                ProcessFlow.contour == contour,
                ProcessFlow.target_number == number,
                ProcessFlow.is_trigger,
            )
        )
    ).scalar_one_or_none()
    if flow_id is None:
        if current is None:
            return False
        current.is_trigger = False
        session.add(journal(contour, user, number, TRIGGER_FIELD, "снят"))
        return True
    flow = await session.get(ProcessFlow, flow_id)
    if flow is None or flow.contour != contour or flow.target_number != number:
        raise AppError(422, "Вход не найден у процесса")
    if flow.is_trigger:
        return False
    if current is not None:
        current.is_trigger = False
        await session.flush()  # прежняя отметка снимается до установки новой
    flow.is_trigger = True
    session.add(journal(contour, user, number, TRIGGER_FIELD, f"связь №{flow.id}"))
    return True


# --- лист Excel «Входы и выходы» ------------------------------------------------------------

# поле -> заголовок столбца (порядок выгрузки); «… — название» — справочные, при загрузке
# не читаются
TITLES: dict[str, str] = {
    "id": "Код связи",
    "source_number": "Источник (№ БП)",
    "source_name": "Источник — название",
    "source_text": "Источник — внешний",
    "name": "Вход / выход",
    "target_number": "Получатель (№ БП)",
    "target_name": "Получатель — название",
    "target_text": "Получатель — внешний",
    "is_trigger": "Запускает получателя",
    "note": "Примечание",
    "conditions": process_conditions.COLUMN,  # спринт 39: необязательный столбец
}
# лист связей узнаётся по шапке со всеми столбцами значений; «Код связи» не обязателен
_REQUIRED = (*_SIDES, "name", "is_trigger", "note")
YES = "да"
_NO = ("", "нет")


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower())


_HEADS = {_head(title): fld for fld, title in TITLES.items()}


def _columns(row: tuple[Any, ...]) -> dict[str, int]:
    found: dict[str, int] = {}
    for i, cell in enumerate(row):
        fld = _HEADS.get(_head(cell))
        if fld is not None:
            found.setdefault(fld, i)
    return found


def _natural(values: Mapping[str, Any], key: str) -> tuple[Any, ...]:
    """Концы и название для сопоставления строки листа со связью и поиска повторов: внешние
    стороны — по name_key (ADR-35: «Банк» и «банк» — одна запись «Внешние стороны»)."""
    return (
        values["source_number"],
        name_key(values["source_text"] or "") or None,
        values["target_number"],
        name_key(values["target_text"] or "") or None,
        key,
    )


@dataclass
class SheetRow:
    row: int  # строка листа Excel
    id: int | None
    values: dict[str, Any]  # значения связи (_VALUES)
    key: str  # name_key
    # столбец «Условия»: name_key условия -> name_key значений; None — столбца нет
    conditions: dict[str, set[str]] | None = None

    @property
    def natural(self) -> tuple[Any, ...]:
        return _natural(self.values, self.key)


@dataclass
class SheetOutput:
    """Выход процесса на листе (ADR-33): первая строка листа с парой (номер, name_key) —
    передача с названием или строка выхода без получателя; name — написание в этой строке,
    после сопоставления со справочником (ADR-35) — написание записи."""

    row: int
    number: str
    name: str
    key: str


@dataclass
class ParsedFlows:
    rows: list[SheetRow] = field(default_factory=list)
    # выходы листа без повторов, по первой строке; названия передач в rows — как у выхода
    outputs: list[SheetOutput] = field(default_factory=list)
    # строки выходов без получателя (без ошибок): (строка листа, номер процесса)
    output_rows: list[tuple[int, str]] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)  # {row, code}
    warnings: list[dict[str, Any]] = field(default_factory=list)  # {row, code, number}


def _flow_id(raw: object) -> int | None:
    """«Код связи»: целое число (ячейка-число или текст из цифр), пусто — None; иначе
    ValueError."""
    if isinstance(raw, float) and raw.is_integer():
        raw = int(raw)
    value = clean(raw)
    if not value:
        return None
    if isinstance(raw, bool) or not (value.isascii() and value.isdigit()):
        raise ValueError
    return int(value)


def _parse_row(raw: Mapping[str, Any]) -> tuple[dict[str, Any], str] | str:
    """(значения связи, name_key) строки листа или код ошибки. Строка без получателя —
    строка выхода (ADR-33): источник — процесс, название не пустое; без названия —
    no_recipient, с отметкой «Запускает получателя» — trigger_without_target."""
    v: dict[str, Any] = {}
    for side in ("source_number", "target_number"):
        if isinstance(raw.get(side), float):  # 2.10, введённое числом, Excel хранит как 2.1
            return "number_not_text"
        number = normalize_number(raw.get(side))
        if number and not is_valid_number(number):
            return "bad_number"
        v[side] = number or None
    for side in ("source_text", "target_text"):
        v[side] = clean_name(raw.get(side)) or None
    mark = _head(raw.get("is_trigger"))
    if mark != YES and mark not in _NO:
        return "bad_trigger_value"
    v["is_trigger"] = mark == YES
    code = side_error(v)
    if code:
        return code
    for side, other in (("source_number", "target_number"), ("target_number", "source_number")):
        code = end_error(v[side], v[other]) if v[side] else None
        if code:
            return code
    v["name"] = clean_name(raw.get("name"))
    v["note"] = clean_text(raw.get("note")) or None
    key = name_key(v["name"])
    if not key and not v["target_number"] and not v["target_text"]:  # ни передачи, ни выхода
        return "no_recipient"
    if any(len(v[side] or "") > TEXT_MAX for side in ("source_text", "target_text")):
        return "text_too_long"
    if len(v["name"]) > NAME_MAX or key_too_long(key, v["source_text"], v["target_text"]):
        return "name_too_long"
    if len(v["note"] or "") > NOTE_MAX:
        return "note_too_long"
    return v, key


def parse_flows_xlsx(data: bytes) -> ParsedFlows | None:
    """Строки листа «Входы и выходы» (лист ищется по шапке, сначала — с этим названием);
    листа нет — None. Лист с этим названием без распознанной шапки — ошибка bad_header (не
    «листа нет»). Строка с ошибкой в rows не попадает; строк передач (и строк с ошибкой) больше
    MAX_CONTOUR_FLOWS — ошибка too_many_total, дальше лист не читается. Коды ошибок — без
    значений ячеек.

    Выходы (ADR-33): строка выхода (процесс + название, без получателя) в rows не входит,
    «Код связи», примечание и «Условия» в ней не читаются; повтор строки выхода — duplicate,
    выход, уже названный строкой передачи, — не ошибка. Новый выход сверх MAX_OUTPUTS
    у процесса — too_many_outputs, сверх MAX_CONTOUR_OUTPUTS в листе (лист заменяет выходы
    контура) — too_many_outputs_total. Безымянная строка «процесс → процесс» в паре, где есть
    строка с названием (даже с другой ошибкой: повтор, второй триггер), — pair_mixed; такая
    строка не участвует в проверках повтора, триггера и пределов остальных строк."""
    found = find_sheet_rows(data, SHEET, lambda r: all(f in _columns(r) for f in _REQUIRED))
    if found is None:
        first = first_row_number(data, SHEET)
        if first is None:
            return None
        return ParsedFlows(errors=[{"row": first, "code": "bad_header"}])
    (_, header), *body = found
    cols = _columns(header)
    lines = []
    for row_no, row in body:
        raw = {f: row[i] if i < len(row) else None for f, i in cols.items()}
        lines.append((row_no, raw, _parse_row(raw)))
    # пары «процесс → процесс» со строкой с названием — по всем разобранным строкам листа
    named = {
        (r[0]["source_number"], r[0]["target_number"])
        for _, _, r in lines
        if not isinstance(r, str) and r[1] and r[0]["source_number"] and r[0]["target_number"]
    }
    parsed = ParsedFlows()
    seen: set[tuple[Any, ...]] = set()
    triggers: set[str] = set()
    count: dict[str, int] = {}
    outputs: dict[tuple[str, str], SheetOutput] = {}  # (номер, name_key) -> выход листа
    output_rows: set[tuple[str, str]] = set()  # строки выходов без получателя
    per_process: dict[str, int] = {}  # номер -> выходов листа
    index = 0
    for row_no, raw, result in lines:
        if not isinstance(result, str) and not _has_recipient(result[0]):
            values, key = result  # строка выхода: источник — процесс, название не пустое
            own = (values["source_number"], key)
            code = "duplicate" if own in output_rows else _output_over(own, outputs, per_process)
            if code:
                parsed.errors.append({"row": row_no, "code": code})
            else:
                output_rows.add(own)
                _add_output(own, row_no, values["name"], outputs, per_process)
                parsed.output_rows.append((row_no, values["source_number"]))
            continue
        index += 1
        if index > MAX_CONTOUR_FLOWS:
            parsed.errors.append({"row": row_no, "code": "too_many_total"})
            break
        if isinstance(result, str):
            parsed.errors.append({"row": row_no, "code": result})
            continue
        values, key = result
        if not key and (values["source_number"], values["target_number"]) in named:
            parsed.errors.append({"row": row_no, "code": "pair_mixed"})
            continue
        conditions = None
        if "conditions" in cols:
            try:
                conditions = process_conditions.parse_cell(raw.get("conditions"))
            except ValueError:
                parsed.errors.append({"row": row_no, "code": "bad_conditions"})
                continue
        try:
            flow_id = _flow_id(raw.get("id"))
        except ValueError:
            flow_id = None
            parsed.warnings.append({"row": row_no, "code": "unknown_id", "number": None})
        item = SheetRow(row=row_no, id=flow_id, values=values, key=key, conditions=conditions)
        target = values["target_number"]
        ends = [n for n in (values["source_number"], target) if n]
        output = (values["source_number"], key) if values["source_number"] and key else None
        if item.natural in seen:
            code = "duplicate"
        elif values["is_trigger"] and target in triggers:
            code = "two_triggers"
        elif any(count.get(n, 0) >= MAX_FLOWS for n in ends):
            code = "too_many"
        elif output is not None:
            code = _output_over(output, outputs, per_process)
        else:
            code = None
        if code:
            parsed.errors.append({"row": row_no, "code": code})
            continue
        seen.add(item.natural)
        if values["is_trigger"]:
            triggers.add(target)
        for n in ends:
            count[n] = count.get(n, 0) + 1
        if output is not None:  # передача от процесса — с названием выхода (первая строка)
            values["name"] = _add_output(output, row_no, values["name"], outputs, per_process)
        parsed.rows.append(item)
    parsed.outputs = list(outputs.values())
    return parsed


def _has_recipient(v: Mapping[str, Any]) -> bool:
    return bool(v["target_number"] or v["target_text"])


def _output_over(
    output: tuple[str, str],
    outputs: Mapping[tuple[str, str], SheetOutput],
    per_process: Mapping[str, int],
) -> str | None:
    """Код ошибки нового выхода листа: сверх MAX_OUTPUTS у процесса — too_many_outputs,
    сверх MAX_CONTOUR_OUTPUTS в листе — too_many_outputs_total; выход уже есть — None."""
    if output in outputs:
        return None
    if per_process.get(output[0], 0) >= MAX_OUTPUTS:
        return "too_many_outputs"
    if len(outputs) >= MAX_CONTOUR_OUTPUTS:
        return "too_many_outputs_total"
    return None


def _add_output(
    output: tuple[str, str],
    row: int,
    name: str,
    outputs: dict[tuple[str, str], SheetOutput],
    per_process: dict[str, int],
) -> str:
    """Выход листа по первой строке с ним; ответ — его название."""
    if output not in outputs:
        outputs[output] = SheetOutput(row=row, number=output[0], name=name, key=output[1])
        per_process[output[0]] = per_process.get(output[0], 0) + 1
    return outputs[output].name


def _empty_report(sheet: bool) -> dict[str, Any]:
    return {
        "sheet": sheet,
        "applied": False,
        "added": 0,
        "updated": 0,
        "unchanged": 0,
        "removed": 0,
        "breaks": 0,
        "conditions_changed": 0,
        "outputs_added": 0,
        "outputs_renamed": 0,
        "outputs_removed": 0,
        "outputs_unused": 0,
        "artifacts_added": 0,
        "parties_added": 0,
        "removed_items": [],
        "removed_outputs": [],
        "errors": [],
        "warnings": [],
    }


Pair = process_conditions.Pair


@dataclass
class FlowPlan:
    """Разница листа «Входы и выходы» со связями контура: отчёт и операции. matched —
    (строка, sort, связь или None, пары условий из столбца «Условия» — None, если столбца
    нет); outputs — (выход листа, выход контура или None — новый); removed_outputs — выходы
    контура вне листа."""

    report: dict[str, Any]
    matched: list[tuple[SheetRow, int, ProcessFlow | None, set[Pair] | None]] = field(
        default_factory=list
    )
    removed: list[ProcessFlow] = field(default_factory=list)
    outputs: list[tuple[SheetOutput, ProcessOutput | None]] = field(default_factory=list)
    removed_outputs: list[ProcessOutput] = field(default_factory=list)
    # справочники контура с новыми записями листа (ADR-35); None — лист не применяется
    artifacts: process_dictionaries.SheetEntries[ProcessArtifact] | None = None
    parties: process_dictionaries.SheetEntries[ExternalParty] | None = None

    @property
    def removed_ids(self) -> list[int]:
        return [f.id for f in self.removed]

    @property
    def removed_output_ids(self) -> list[int]:
        return [o.id for o in self.removed_outputs]


async def plan_import(
    session: AsyncSession,
    contour: str,
    parsed: ParsedFlows | None,
    numbers: set[str],
    conditions: process_conditions.ConditionPlan | None = None,
) -> FlowPlan:
    """Сопоставление строк листа со связями контура. numbers — номера перечня после загрузки:
    номер вне перечня — связь сохраняется «разрывом» с предупреждением. conditions —
    справочник условий после листа «Условия»: неизвестное условие или значение в столбце
    «Условия» — ошибка строки bad_conditions. Ошибка в любой строке — план пуст
    (applied = false): связи и выходы не меняются и не удаляются. Выходы листа (ADR-33)
    сопоставляются с выходами контура по (номер, name_key); outputs_renamed — сохранившие id
    выходы, у которых меняется текст названия (с ADR-35 название — написание записи
    справочника, поэтому всегда 0; поле оставлено для совместимости API); выходы контура вне
    листа удаляются (removed_outputs — id и номер, без названий); outputs_unused — выходы листа
    без строк передач. Строка выхода с номером вне перечня — предупреждение flow_break (в breaks
    не входит). Справочники (ADR-35): тексты строк заменяются написанием записей по name_key
    до сопоставления; новых записей — artifacts_added / parties_added; справочник переполнится
    — 422. Вызывать под блокировкой перечня контура."""
    if parsed is None:
        return FlowPlan(_empty_report(False))
    report = _empty_report(True)
    errors = list(parsed.errors)
    artifacts = await process_dictionaries.sheet_entries(session, ProcessArtifact, contour)
    parties = await process_dictionaries.sheet_entries(session, ExternalParty, contour)
    _sheet_names(parsed, artifacts, parties)
    for item in parsed.rows:  # написание записи может не поместиться в ключ
        if key_too_long(item.key, item.values["source_text"], item.values["target_text"]):
            errors.append({"row": item.row, "code": "name_too_long"})
    resolved: dict[int, set[Pair]] = {}  # строка листа -> пары условий
    for item in parsed.rows:
        if item.conditions is None:
            continue
        pairs = conditions.resolve(item.conditions) if conditions is not None else None
        if pairs is None:
            errors.append({"row": item.row, "code": "bad_conditions"})
        else:
            resolved[item.row] = pairs
    existing = {f.id: f for f in await _contour_flows(session, contour)}
    by_natural = {
        _natural({s: getattr(f, s) for s in _SIDES}, f.name_key): f.id for f in existing.values()
    }
    warnings = list(parsed.warnings)
    claimed: dict[int, int] = {}  # строка листа -> id связи
    taken: set[int] = set()
    # сначала «Код связи»: связь можно переименовать. Код повторяется в файле — связь
    # достаётся строке с её нынешними концами и названием, иначе — первой строке
    coded: dict[int, list[SheetRow]] = {}
    for item in parsed.rows:
        if item.id is not None:
            coded.setdefault(item.id, []).append(item)
    for flow_id, items in coded.items():
        owner = None
        if flow_id in existing:
            same = [i for i in items if by_natural.get(i.natural) == flow_id]
            owner = (same or items)[0]
            claimed[owner.row] = flow_id
            taken.add(flow_id)
        warnings.extend(  # нет такой связи в контуре или код повторяется в файле
            {"row": i.row, "code": "unknown_id", "number": None} for i in items if i is not owner
        )
    for item in parsed.rows:  # затем — по концам и названию
        found = by_natural.get(item.natural)
        if item.row not in claimed and found is not None and found not in taken:
            claimed[item.row] = found
            taken.add(found)
    breaks = 0
    for item in parsed.rows:
        missing = [
            n
            for n in (item.values["source_number"], item.values["target_number"])
            if n and n not in numbers
        ]
        breaks += bool(missing)
        warnings.extend({"row": item.row, "code": "flow_break", "number": n} for n in missing)
    # строка выхода с процессом вне перечня — то же предупреждение; breaks — только передачи
    warnings.extend(
        {"row": row, "code": "flow_break", "number": n}
        for row, n in parsed.output_rows
        if n not in numbers
    )
    report["warnings"] = sorted(warnings, key=lambda w: w["row"])
    report["errors"] = sorted(errors, key=lambda e: e["row"])
    plan = FlowPlan(report)
    if errors:
        return plan
    if artifacts.full or parties.full:
        raise AppError(422, process_dictionaries.FULL)
    plan.artifacts, plan.parties = artifacts, parties
    have = {(o.process_number, o.name_key): o for o in await _contour_outputs(session, contour)}
    plan.outputs = [(o, have.get((o.number, o.key))) for o in parsed.outputs]
    wanted = {(o.number, o.key) for o in parsed.outputs}
    plan.removed_outputs = sorted(
        (o for k, o in have.items() if k not in wanted),
        key=lambda o: (number_key(o.process_number), o.sort, o.id),
    )
    used: set[tuple[str, str]] = set()
    current = await process_conditions.flow_pairs(session, contour) if resolved else {}
    for sort, item in enumerate(parsed.rows, start=1):
        flow = existing.get(claimed[item.row]) if item.row in claimed else None
        pairs = resolved.get(item.row)
        plan.matched.append((item, sort, flow, pairs))
        output_id: int | None = None
        if item.values["source_number"] and item.key:
            output = (item.values["source_number"], item.key)
            used.add(output)
            output_id = have[output].id if output in have else -1  # -1 — новый выход
        cond_changed = pairs is not None and pairs != current.get(flow.id if flow else 0, set())
        report["conditions_changed"] += cond_changed
        if flow is None:
            report["added"] += 1
        elif (
            cond_changed
            or flow.output_id != output_id
            or any(getattr(flow, k) != item.values[k] for k in _VALUES)
        ):
            report["updated"] += 1
        else:
            report["unchanged"] += 1
    plan.removed = [f for f in existing.values() if f.id not in taken]
    report["applied"] = True
    report["removed"] = len(plan.removed)
    report["breaks"] = breaks
    report["removed_items"] = [
        {"id": f.id, "source_number": f.source_number, "target_number": f.target_number}
        for f in plan.removed
    ]
    report["outputs_added"] = sum(output is None for _, output in plan.outputs)
    report["outputs_renamed"] = sum(
        output is not None and output.name != sheet.name for sheet, output in plan.outputs
    )
    report["outputs_removed"] = len(plan.removed_outputs)
    report["outputs_unused"] = len(wanted - used)
    report["removed_outputs"] = [
        {"id": o.id, "process_number": o.process_number} for o in plan.removed_outputs
    ]
    report["artifacts_added"] = len(artifacts.added)
    report["parties_added"] = len(parties.added)
    return plan


def _sheet_names(
    parsed: ParsedFlows,
    artifacts: process_dictionaries.SheetEntries[ProcessArtifact],
    parties: process_dictionaries.SheetEntries[ExternalParty],
) -> None:
    """Тексты листа -> написание записей справочников (ADR-35): есть запись с тем же
    name_key — её название, нет — написание первой строки листа с ним (новая запись)."""
    lines: list[tuple[int, SheetOutput | SheetRow]] = [
        *((o.row, o) for o in parsed.outputs),
        *((i.row, i) for i in parsed.rows),
    ]
    for _, line in sorted(lines, key=lambda x: x[0]):
        if isinstance(line, SheetOutput):
            line.name = artifacts.name(line.name)
            continue
        v = line.values
        if line.key:
            v["name"] = artifacts.name(v["name"])
        for side in ("source_text", "target_text"):
            if v[side]:
                v[side] = parties.name(v[side])


async def apply_import(
    session: AsyncSession,
    contour: str,
    plan: FlowPlan,
    user_id: Any,
    value_ids: Mapping[Pair, int] | None = None,
) -> None:
    """Запись плана в транзакции загрузки (без commit). Уникальность концов и названия
    откладывается до конца: связи файла могут меняться названиями; отметки триггера сначала
    снимаются со связей, где они меняются (частичный индекс не откладывается). value_ids —
    пара условия -> id значения (справочник после листа «Условия»): столбец «Условия» задаёт
    условия связей, без него условия сохранившихся связей не меняются.

    Выходы (ADR-33), по порядку: лишние передачи удаляются, выходы листа создаются или
    переименовываются (новые — в конце набора процесса), передачи от процесса с названием
    получают output_id своего выхода (в том числе при смене источника или названия по «Коду
    связи»), затем удаляются выходы вне листа — передач у них уже нет. Сначала создаются новые
    записи справочников (ADR-35); выходы, передачи и внешние концы ссылаются на записи."""
    if not plan.report["applied"]:
        return
    artifacts, parties = plan.artifacts, plan.parties
    # plan_import ставит applied только вместе со справочниками листа
    assert artifacts is not None and parties is not None, "план без справочников"  # noqa: S101
    await process_dictionaries.add_missing(session, contour, artifacts, user_id)
    await process_dictionaries.add_missing(session, contour, parties, user_id)
    await session.execute(text(f"SET CONSTRAINTS {UNIQUE} DEFERRED"))
    for gone in plan.removed:
        await session.delete(gone)
    await session.flush()
    output_ids = await _apply_outputs(session, contour, plan, artifacts, user_id)
    for item, _, flow, _ in plan.matched:
        if flow is not None and flow.is_trigger:
            v = item.values
            if not v["is_trigger"] or v["target_number"] != flow.target_number:
                flow.is_trigger = False
    await session.flush()
    pending: list[tuple[ProcessFlow, set[Pair]]] = []
    for item, sort, flow, pairs in plan.matched:
        v = item.values
        source = v["source_number"]
        refs = {
            "name_key": item.key,
            "output_id": output_ids[(source, item.key)] if source and item.key else None,
            "artifact_id": artifacts.id_of(v["name"]),
            "source_party_id": parties.id_of(v["source_text"]),
            "target_party_id": parties.id_of(v["target_text"]),
            "sort": sort,
        }
        if flow is None:
            flow = ProcessFlow(contour=contour, created_by=user_id, **refs, **v)
            session.add(flow)
        else:
            for k, value in {**v, **refs}.items():
                if getattr(flow, k) != value:
                    setattr(flow, k, value)
        if pairs is not None:
            pending.append((flow, pairs))
    await session.flush()
    await session.execute(text(f"SET CONSTRAINTS {UNIQUE} IMMEDIATE"))
    for output in plan.removed_outputs:
        await session.delete(output)
    await session.flush()
    if pending:
        ids = value_ids or {}
        sets = {flow.id: {ids[p] for p in pairs} for flow, pairs in pending}
        await process_conditions.apply_flow_sets(session, contour, sets, user_id)


async def _apply_outputs(
    session: AsyncSession,
    contour: str,
    plan: FlowPlan,
    artifacts: process_dictionaries.SheetEntries[ProcessArtifact],
    user_id: Any,
) -> dict[tuple[str, str], int]:
    """Выходы листа: прежние сохраняют id и порядок, название — из листа (написание записи);
    новые — в конце набора процесса. Выход ссылается на запись своего названия. Ответ —
    (номер, name_key) -> id выхода."""
    last: dict[str, int] = {}
    for _, output in plan.outputs:
        if output is not None:
            last[output.process_number] = max(last.get(output.process_number, 0), output.sort)
    written: list[tuple[SheetOutput, ProcessOutput]] = []
    for sheet, output in plan.outputs:
        if output is None:
            last[sheet.number] = last.get(sheet.number, 0) + 1
            output = ProcessOutput(
                contour=contour,
                process_number=sheet.number,
                artifact_id=artifacts.ids[sheet.key],
                name=sheet.name,
                name_key=sheet.key,
                sort=last[sheet.number],
                created_by=user_id,
            )
            session.add(output)
        else:
            if output.name != sheet.name:
                output.name = sheet.name
            if output.artifact_id != artifacts.ids[sheet.key]:
                output.artifact_id = artifacts.ids[sheet.key]
        written.append((sheet, output))
    await session.flush()
    return {(sheet.number, sheet.key): output.id for sheet, output in written}


async def sheet_lines(
    session: AsyncSession, contour: str, names: Mapping[str, str]
) -> list[list[Any]]:
    """Строки листа «Входы и выходы» выгрузки (порядок TITLES). names — номер -> название
    процесса перечня контура (справочные столбцы; «разрыв» — пусто); «Условия» — текст
    столбца по справочнику. После передач — выходы без передач (ADR-33): номер процесса,
    его название и название выхода, порядок — номер процесса, sort выхода."""
    cells = await process_conditions.flow_cells(session, contour)
    lines = []
    for f in await _contour_flows(session, contour):
        values = {
            "id": f.id,
            **{k: getattr(f, k) for k in _VALUES},
            "source_name": names.get(f.source_number or ""),
            "target_name": names.get(f.target_number or ""),
            "is_trigger": YES if f.is_trigger else None,
            "conditions": cells.get(f.id),
        }
        lines.append([values[k] for k in TITLES])
    used = select(ProcessFlow.id).where(
        ProcessFlow.contour == contour, ProcessFlow.output_id == ProcessOutput.id
    )
    unused = await session.execute(
        select(ProcessOutput).where(ProcessOutput.contour == contour, ~used.exists())
    )
    for o in sorted(unused.scalars(), key=lambda o: (number_key(o.process_number), o.sort, o.id)):
        values = {
            **dict.fromkeys(TITLES),
            "source_number": o.process_number,
            "source_name": names.get(o.process_number),
            "name": o.name,
        }
        lines.append([values[k] for k in TITLES])
    return lines
