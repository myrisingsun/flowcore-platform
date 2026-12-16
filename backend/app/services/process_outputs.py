"""Выходы процесса и их распределение между последователями (спринт 43, ADR-33).

Выход (process_output) — что процесс производит, отдельно от получателей; название уникально
у процесса по name_key (process_flows.name_key). Передача выхода — process_flow с output_id
и копией названия выхода; выход без передач — «не используется». Удаление выхода удаляет его
передачи с условиями (FK ON DELETE CASCADE).

Связь A → B (оба — процессы) — все передачи A → B; набор связи — их выходы. Пустой набор —
одна передача без названия («Без названия»): связь живёт, пока её не удалили явно
(delete_link). set_link сводит передачи пары к набору: лишние удаляются с условиями
(отметка триггера пропадает вместе с передачей, текстовый триггер процесса не меняется),
оставшиеся сохраняют id, условия, триггер и примечание, новые — в конце порядка. Передача
без названия при непустом наборе становится передачей первого нового выхода (сохраняет id,
триггер, условия и примечание); новых выходов нет — удаляется.

Справочники (спринт 45, ADR-35): выход ссылается на запись «Документы и информация»,
внешний получатель — на запись «Внешние стороны» (services.process_dictionaries); введённый
текст находит запись по name_key или создаёт её, в выход и передачи пишется её написание.
Смена названия выхода перенаправляет выход и его передачи на другую запись, сама запись
не меняется.

Изменения — под блокировкой перечня контура (process_import.contour_lock). Названия
выходов и внешние стороны — свободные тексты: в логи, change_log и тексты ошибок не попадают
(только id, номера процессов и счётчики).
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import Process, ProcessFlow, ProcessOutput, User
from app.services.process_dictionaries import artifact_for, party_for
from app.services.process_flows import (
    FIELD,
    MAX_CONTOUR_FLOWS,
    MAX_FLOWS,
    MESSAGES,
    NAME_MAX,
    OUTPUT_FIELD,
    add_output,
    check_process_end,
    checked_number,
    find_output,
    flows_out,
    journal,
    key_too_long,
    name_key,
    touching,
)
from app.services.process_import import clean_name, contour_lock, depth_of, number_key

log = get_logger(__name__)

NOT_FOUND = "Выход не найден"
DUPLICATE = "Такой выход уже есть"
FOREIGN = "Выход не принадлежит процессу-источнику"
EMPTY = "Укажите название выхода"
TOO_LONG = "Название выхода слишком длинное"
LINK_NOT_FOUND = "Связь не найдена"
TARGET_TWICE = "Последователь указан дважды"
LINK_EXISTS = "Такая связь уже есть"


# --- чтение ---------------------------------------------------------------------------------


def output_out(output: ProcessOutput) -> dict[str, Any]:
    return {
        "id": output.id,
        "process_number": output.process_number,
        "artifact_id": output.artifact_id,  # ADR-35: запись «Документы и информация»
        "name": output.name,
        "sort": output.sort,
    }


async def list_outputs(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Выходы контура: порядок номеров процессов, затем sort, id."""
    rows = (
        await session.execute(select(ProcessOutput).where(ProcessOutput.contour == contour))
    ).scalars()
    ordered = sorted(rows, key=lambda o: (number_key(o.process_number), o.sort, o.id))
    return [output_out(o) for o in ordered]


async def _get(session: AsyncSession, contour: str, output_id: int) -> ProcessOutput:
    output = await session.get(ProcessOutput, output_id)
    if output is None or output.contour != contour:
        raise AppError(404, NOT_FOUND)
    return output


def _clean(raw: object) -> tuple[str, str]:
    """(название, name_key) выхода: в одну строку, как после выгрузки в Excel; пусто — 422;
    длиннее NAME_MAX символов или name_key не помещается в строку уникального индекса — 422."""
    name = clean_name(raw)
    key = name_key(name)
    if not key:
        raise AppError(422, EMPTY)
    if len(name) > NAME_MAX or key_too_long(key):
        raise AppError(422, TOO_LONG)
    return name, key


async def _check_source(session: AsyncSession, contour: str, number: str) -> None:
    """Процесс выходов: есть в перечне, не тип."""
    if await session.get(Process, (contour, number)) is None:
        raise AppError(422, f"Процесс {number} не найден в перечне")
    if depth_of(number) == 1:
        raise AppError(422, MESSAGES["type_end"])


async def _check_pair(session: AsyncSession, contour: str, source: str, target: str) -> None:
    """Концы связи процессов: не петля, процессы контура, не тип, не предок и потомок."""
    if source == target:
        raise AppError(422, MESSAGES["self_loop"])
    await check_process_end(session, contour, source, target)
    await check_process_end(session, contour, target, source)


async def _source_outputs(
    session: AsyncSession, contour: str, source: str, output_ids: Iterable[int]
) -> list[ProcessOutput]:
    """Выходы набора по порядку (sort, id): нет в контуре — 404, чужого процесса — 422."""
    wanted = set(output_ids)
    if not wanted:
        return []
    found = list(
        (
            await session.execute(
                select(ProcessOutput).where(
                    ProcessOutput.contour == contour, ProcessOutput.id.in_(wanted)
                )
            )
        ).scalars()
    )
    if len(found) != len(wanted):
        raise AppError(404, NOT_FOUND)
    if any(o.process_number != source for o in found):
        raise AppError(422, FOREIGN)
    return sorted(found, key=lambda o: (o.sort, o.id))


async def _pair_flows(
    session: AsyncSession, contour: str, source: str, target: str
) -> list[ProcessFlow]:
    rows = await session.execute(
        select(ProcessFlow)
        .where(
            ProcessFlow.contour == contour,
            ProcessFlow.source_number == source,
            ProcessFlow.target_number == target,
        )
        .order_by(ProcessFlow.sort, ProcessFlow.id)
    )
    return list(rows.scalars())


# --- набор связи ----------------------------------------------------------------------------


@dataclass
class _Pair:
    """Сведение передач пары source → target к набору выходов."""

    source: str
    target: str
    wanted: int  # выходов в наборе
    remove: list[ProcessFlow] = field(default_factory=list)
    add: list[ProcessOutput] = field(default_factory=list)
    reuse: ProcessFlow | None = None  # передача без названия -> первый новый выход
    unnamed: bool = False  # создать передачу без названия

    @property
    def net(self) -> int:
        """Прирост передач пары: передача без названия, ставшая передачей выхода, — не новая."""
        return len(self.add) - (self.reuse is not None) + self.unnamed - len(self.remove)

    @property
    def changed(self) -> bool:
        return bool(self.remove or self.add or self.reuse or self.unnamed)


def _plan(
    source: str,
    target: str,
    flows: Sequence[ProcessFlow],
    wanted_ids: Sequence[int],
    outputs: Mapping[int, ProcessOutput],
) -> _Pair:
    """План пары: flows — текущие передачи, wanted_ids — набор по порядку, outputs — выходы
    набора, которых у пары ещё нет."""
    pair = _Pair(source, target, len(set(wanted_ids)))
    have = {f.output_id for f in flows if f.output_id is not None}
    keep = set(wanted_ids)
    pair.remove = [f for f in flows if f.output_id is not None and f.output_id not in keep]
    seen: set[int] = set()
    for i in wanted_ids:
        if i not in have and i not in seen:
            pair.add.append(outputs[i])
            seen.add(i)
    plain = [f for f in flows if f.output_id is None]
    unnamed = next((f for f in plain if not f.name_key), None)
    # передача с названием без выхода (до справочника выходов) в набор не входит
    pair.remove += [f for f in plain if f is not unnamed]
    if keep:
        if unnamed is not None and pair.add:
            pair.reuse = unnamed
        elif unnamed is not None:
            pair.remove.append(unnamed)
    elif unnamed is None:
        pair.unnamed = True
    return pair


async def _check_capacity(
    session: AsyncSession, contour: str, extra: Mapping[str, int], total_extra: int
) -> None:
    """Пределы: у процесса не больше MAX_FLOWS связей, в контуре — MAX_CONTOUR_FLOWS."""
    for number, n in extra.items():
        if n <= 0:
            continue
        stmt = select(func.count()).where(ProcessFlow.contour == contour, touching([number]))
        if (await session.execute(stmt)).scalar_one() + n > MAX_FLOWS:
            raise AppError(422, f"У процесса {number} уже {MAX_FLOWS} связей")
    if total_extra > 0:
        stmt = select(func.count()).where(ProcessFlow.contour == contour)
        if (await session.execute(stmt)).scalar_one() + total_extra > MAX_CONTOUR_FLOWS:
            raise AppError(422, f"В контуре уже {MAX_CONTOUR_FLOWS} связей")


def _extra(pairs: Iterable[_Pair], external: Mapping[str, int] | None = None) -> dict[str, int]:
    """Номер процесса -> прирост его связей."""
    out: dict[str, int] = dict(external or {})
    for p in pairs:
        for number in (p.source, p.target):
            out[number] = out.get(number, 0) + p.net
    return out


async def _next_sort(session: AsyncSession, contour: str) -> int:
    stmt = select(func.max(ProcessFlow.sort)).where(ProcessFlow.contour == contour)
    return int((await session.execute(stmt)).scalar_one() or 0) + 1


async def _apply(session: AsyncSession, contour: str, pairs: list[_Pair], user: User) -> None:
    """Запись планов пар (без commit): удаления, затем новые передачи в конце порядка;
    журнал — номера и счётчик передач."""
    for p in pairs:
        for gone in p.remove:
            await session.delete(gone)
    await session.flush()
    sort = await _next_sort(session, contour)
    for p in pairs:
        if p.reuse is not None:
            first, *rest = p.add
            p.reuse.output_id = first.id
            p.reuse.artifact_id = first.artifact_id
            p.reuse.name = first.name
            p.reuse.name_key = first.name_key
        else:
            rest = p.add
        for output in rest:
            session.add(
                ProcessFlow(
                    contour=contour,
                    source_number=p.source,
                    target_number=p.target,
                    output_id=output.id,
                    artifact_id=output.artifact_id,
                    name=output.name,
                    name_key=output.name_key,
                    sort=sort,
                    created_by=user.id,
                )
            )
            sort += 1
        if p.unnamed:
            session.add(
                ProcessFlow(
                    contour=contour,
                    source_number=p.source,
                    target_number=p.target,
                    name="",
                    name_key="",
                    sort=sort,
                    created_by=user.id,
                )
            )
            sort += 1
        if p.changed:
            comment = f"связь {p.source} → {p.target}: передач {p.wanted}"
            session.add(journal(contour, user, p.source, FIELD, comment))
    await session.flush()


async def _commit(session: AsyncSession) -> None:
    try:
        await session.commit()
    except IntegrityError:  # страховка: проверки идут под блокировкой перечня контура
        await session.rollback()
        raise AppError(409, LINK_EXISTS) from None


async def _link_pair(
    session: AsyncSession, contour: str, source: str, target: str, output_ids: Sequence[int]
) -> _Pair:
    await _check_pair(session, contour, source, target)
    outputs = await _source_outputs(session, contour, source, output_ids)
    ordered = [o.id for o in outputs]
    flows = await _pair_flows(session, contour, source, target)
    return _plan(source, target, flows, ordered, {o.id: o for o in outputs})


async def set_link(
    session: AsyncSession,
    contour: str,
    source: str,
    target: str,
    output_ids: Sequence[int],
    user: User,
) -> list[dict[str, Any]]:
    """Набор связи source → target (PUT /links): передачи пары сводятся к выходам набора
    одной транзакцией. Пустой набор — передача без названия. Ответ — передачи пары."""
    await contour_lock(session, contour)
    pair = await _link_pair(session, contour, source, target, output_ids)
    await _check_capacity(session, contour, _extra([pair]), pair.net)
    await _apply(session, contour, [pair], user)
    await _commit(session)
    log.info("process_link_set", extra={"contour": contour, "source": source, "target": target})
    return await flows_out(session, contour, await _pair_flows(session, contour, source, target))


async def delete_link(
    session: AsyncSession, contour: str, source: str, target: str, user: User
) -> None:
    """Удаление связи source → target: все передачи пары с условиями; выходы остаются
    у источника. Передач нет — 404."""
    await contour_lock(session, contour)
    flows = await _pair_flows(session, contour, source, target)
    if not flows:
        raise AppError(404, LINK_NOT_FOUND)
    await session.execute(delete(ProcessFlow).where(ProcessFlow.id.in_([f.id for f in flows])))
    comment = f"связь {source} → {target} удалена: передач {len(flows)}"
    session.add(journal(contour, user, source, FIELD, comment))
    await session.commit()
    log.info("process_link_deleted", extra={"contour": contour, "source": source, "target": target})


async def set_distribution(
    session: AsyncSession,
    contour: str,
    number: str,
    links: Sequence[Mapping[str, Any]],
    user: User,
) -> list[dict[str, Any]]:
    """Распределение выходов процесса по последователям: links — [{target, output_ids}];
    меняются только перечисленные связи, одной транзакцией. Ответ — исходящие связи процесса
    с процессами (sort, id)."""
    targets: list[str] = []
    for link in links:
        target = checked_number(link["target"])
        if target is None:
            raise AppError(422, MESSAGES["bad_number"])
        targets.append(target)
    if len(set(targets)) != len(targets):
        raise AppError(422, TARGET_TWICE)
    await contour_lock(session, contour)
    await _check_source(session, contour, number)
    pairs = [
        await _link_pair(session, contour, number, target, link["output_ids"])
        for target, link in zip(targets, links, strict=True)
    ]
    await _check_capacity(session, contour, _extra(pairs), sum(p.net for p in pairs))
    await _apply(session, contour, pairs, user)
    await _commit(session)
    log.info(
        "process_distribution_set",
        extra={"contour": contour, "number": number, "links": len(pairs)},
    )
    rows = await session.execute(
        select(ProcessFlow)
        .where(
            ProcessFlow.contour == contour,
            ProcessFlow.source_number == number,
            ProcessFlow.target_number.is_not(None),
        )
        .order_by(ProcessFlow.sort, ProcessFlow.id)
    )
    return await flows_out(session, contour, list(rows.scalars()))


# --- выходы ---------------------------------------------------------------------------------


def _externals(raw: Iterable[object]) -> list[str]:
    """Внешние получатели: в одну строку, без пустых и повторов (без учёта регистра)."""
    out: list[str] = []
    seen: set[str] = set()
    for value in raw:
        text = clean_name(value)
        key = name_key(text)
        if key and key not in seen:
            seen.add(key)
            out.append(text)
    return out


async def create_output(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новый выход процесса (POST /outputs). targets — процессы-получатели: связь создаётся,
    передача без названия у пары становится передачей выхода; external — внешние
    получатели. 422: процесса нет в перечне или тип; пустое название; у процесса уже
    MAX_OUTPUTS выходов; получатель не проходит проверку конца; пределы связей. 409 — такой
    выход у процесса уже есть. Название и внешние получатели — записи справочников (ADR-35):
    найденные по name_key или новые; в выход и передачи — их написание."""
    number = checked_number(data["process_number"])
    if number is None:
        raise AppError(422, MESSAGES["bad_number"])
    name, key = _clean(data["name"])
    targets: list[str] = []
    for raw in data.get("targets") or []:
        target = checked_number(raw)
        if target is None:
            raise AppError(422, MESSAGES["bad_number"])
        if target not in targets:
            targets.append(target)
    external = _externals(data.get("external") or [])
    await contour_lock(session, contour)
    await _check_source(session, contour, number)
    artifact = await artifact_for(session, contour, name, user)  # до проверки повтора
    if await find_output(session, contour, number, key) is not None:
        raise AppError(409, DUPLICATE)
    parties = [await party_for(session, contour, text, user) for text in external]
    if any(key_too_long(key, party.name) for party in parties):
        raise AppError(422, TOO_LONG)
    for target in targets:
        await _check_pair(session, contour, number, target)
    flows = {t: await _pair_flows(session, contour, number, t) for t in targets}
    output = await add_output(session, contour, number, artifact, user)
    pairs = []
    for target in targets:
        current = [f.output_id for f in flows[target] if f.output_id is not None]
        pairs.append(
            _plan(number, target, flows[target], [*current, output.id], {output.id: output})
        )
    extra = _extra(pairs, {number: len(external)})
    await _check_capacity(session, contour, extra, sum(p.net for p in pairs) + len(external))
    await _apply(session, contour, pairs, user)
    sort = await _next_sort(session, contour)
    for i, party in enumerate(parties):
        session.add(
            ProcessFlow(
                contour=contour,
                source_number=number,
                target_text=party.name,
                target_party_id=party.id,
                output_id=output.id,
                artifact_id=output.artifact_id,
                name=output.name,
                name_key=output.name_key,
                sort=sort + i,
                created_by=user.id,
            )
        )
    if external:
        comment = f"выход {output.id}: внешних получателей {len(external)}"
        session.add(journal(contour, user, number, OUTPUT_FIELD, comment))
    await _commit(session)
    log.info("process_output_created", extra={"contour": contour, "id": output.id})
    await session.refresh(output)
    return output_out(output)


async def rename_output(
    session: AsyncSession, contour: str, output_id: int, raw_name: object, user: User
) -> dict[str, Any]:
    """Смена названия выхода (ADR-35): выход и его передачи ссылаются на запись нового
    названия (найденную по name_key или новую), название — её написание; прежняя запись
    не меняется. 404 — выхода нет в контуре; 409 — у процесса уже есть выход с этой записью;
    422 — пусто."""
    name, key = _clean(raw_name)
    await contour_lock(session, contour)
    output = await _get(session, contour, output_id)
    artifact = await artifact_for(session, contour, name, user)  # до проверки повтора
    name = artifact.name
    if artifact.id == output.artifact_id and name == output.name:
        return output_out(output)
    if key != output.name_key:
        if await find_output(session, contour, output.process_number, key) is not None:
            raise AppError(409, DUPLICATE)
        externals = await session.execute(
            select(ProcessFlow.target_text).where(
                ProcessFlow.contour == contour,
                ProcessFlow.output_id == output.id,
                ProcessFlow.target_text.is_not(None),
            )
        )
        if any(key_too_long(key, text) for text in externals.scalars()):
            raise AppError(422, TOO_LONG)
    output.artifact_id = artifact.id
    output.name = name
    output.name_key = key
    try:  # передачи выхода — с тем же названием; страховка от совпадения с другой передачей
        await session.execute(
            update(ProcessFlow)
            .where(ProcessFlow.contour == contour, ProcessFlow.output_id == output.id)
            .values(name=name, name_key=key, artifact_id=artifact.id)
        )
    except IntegrityError:
        await session.rollback()
        raise AppError(409, LINK_EXISTS) from None
    comment = f"выход {output.id} переименован"
    session.add(journal(contour, user, output.process_number, OUTPUT_FIELD, comment))
    await _commit(session)
    log.info("process_output_renamed", extra={"contour": contour, "id": output.id})
    await session.refresh(output)
    return output_out(output)


async def delete_output(session: AsyncSession, contour: str, output_id: int, user: User) -> None:
    """Удаление выхода вместе с его передачами и их условиями. Связь процессов, у которой
    не осталось передач, сохраняется передачей без названия (связь удаляется только явно).
    404 — выхода нет в контуре."""
    await contour_lock(session, contour)
    output = await _get(session, contour, output_id)
    flows = list(
        (
            await session.execute(
                select(ProcessFlow).where(
                    ProcessFlow.contour == contour, ProcessFlow.output_id == output.id
                )
            )
        ).scalars()
    )
    targets = sorted({f.target_number for f in flows if f.target_number}, key=number_key)
    number = output.process_number
    await session.execute(delete(ProcessOutput).where(ProcessOutput.id == output.id))
    for gone in (output, *flows):  # строки удалены в БД (передачи — каскадом)
        session.expunge(gone)
    sort = await _next_sort(session, contour)
    for target in targets:
        if not await _pair_flows(session, contour, number, target):
            session.add(
                ProcessFlow(
                    contour=contour,
                    source_number=number,
                    target_number=target,
                    name="",
                    name_key="",
                    sort=sort,
                    created_by=user.id,
                )
            )
            sort += 1
    comment = f"выход {output_id} удалён, передач {len(flows)}"
    session.add(journal(contour, user, number, OUTPUT_FIELD, comment))
    await session.commit()
    log.info("process_output_deleted", extra={"contour": contour, "id": output_id})
