"""ИТ-зрелость процессов (спринт 12): оценка автоматизации 1–5 по методологии заказчика
с историей, текущий набор
ИТ-систем процесса, оси паутинки.

Всё — в текущем контуре. Как и в зрелости процессов, участвуют только номера текущего
перечня. Набор систем процесса — только текущий (история наборов — в change_log,
поле «systems»). Агрегация — app.services.maturity.subtree_axes и app.domain.maturity.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, ItSystem, ProcessItAssessment, ProcessItSystem, User
from app.domain.maturity import (
    IT_LEVELS,
    IT_METHODOLOGY,
    count_items,
    in_subtree,
    it_zone,
    zone_counts,
)
from app.services.maturity import subtree_axes
from app.services.process_import import contour_lock, get_process, list_processes

log = get_logger(__name__)

ENTITY = "process_it"
SYSTEMS_TOP = 5


@dataclass(frozen=True)
class ItCurrent:
    automation: int
    comment: str | None


@dataclass(frozen=True)
class ItState:
    """Текущее состояние ИТ по номерам процессов контура."""

    assessments: dict[str, ItCurrent]
    systems: dict[str, list[dict[str, Any]]]  # номер -> [{id, name}] по имени

    @property
    def levels(self) -> dict[str, int]:
        return {n: a.automation for n, a in self.assessments.items()}

    def fields(self, number: str) -> dict[str, Any]:
        """Поля ИТ для Process: it_automation, it_comment и it_systems."""
        a = self.assessments.get(number)
        return {
            "it_automation": None if a is None else a.automation,
            "it_comment": None if a is None else a.comment,
            "it_systems": self.systems.get(number, []),
        }


def levels_out() -> dict[str, Any]:
    """Методология: вводная, уровни 1–5 с критериями и зонами, зоны с уровнями и текстом."""
    m = IT_METHODOLOGY
    return {
        "intro": m.intro,
        "levels": [
            {
                "level": k,
                "name": lv.name,
                "zone": lv.zone,
                "zone_name": m.zones[lv.zone].name,
                "description": lv.description,
                "systems": lv.systems,
                "business_fit": lv.business_fit,
                "process_fit": lv.process_fit,
                "integration": lv.integration,
            }
            for k, lv in m.levels.items()
        ],
        "zones": [
            {
                "zone": code,
                "name": z.name,
                "levels": [k for k, lv in m.levels.items() if lv.zone == code],
                "text": z.text,
            }
            for code, z in m.zones.items()
        ],
    }


def _by_name(s: dict[str, Any]) -> tuple[str, int]:
    return s["name"], s["id"]


async def _systems_of(
    session: AsyncSession, contour: str, number: str | None = None
) -> dict[str, list[dict[str, Any]]]:
    stmt = (
        select(ProcessItSystem.process_number, ItSystem.id, ItSystem.name)
        .join(ItSystem, ItSystem.id == ProcessItSystem.it_system_id)
        .where(ProcessItSystem.contour == contour)
    )
    if number is not None:
        stmt = stmt.where(ProcessItSystem.process_number == number)
    out: dict[str, list[dict[str, Any]]] = {}
    for n, sid, name in (await session.execute(stmt)).all():
        out.setdefault(n, []).append({"id": sid, "name": name})
    for systems in out.values():
        systems.sort(key=_by_name)
    return out


async def state(session: AsyncSession, contour: str) -> ItState:
    rows = await session.execute(
        select(
            ProcessItAssessment.process_number,
            ProcessItAssessment.automation,
            ProcessItAssessment.comment,
        )
        .where(ProcessItAssessment.contour == contour)
        .ext(distinct_on(ProcessItAssessment.process_number))
        .order_by(
            ProcessItAssessment.process_number,
            ProcessItAssessment.assessed_at.desc(),
            ProcessItAssessment.id.desc(),
        )
    )
    return ItState(
        assessments={n: ItCurrent(a, c) for n, a, c in rows.all()},
        systems=await _systems_of(session, contour),
    )


def _out(
    a: ProcessItAssessment, login: str | None, systems: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    out = {
        "number": a.process_number,
        "automation": a.automation,
        "automation_name": IT_LEVELS[a.automation],
        "zone": it_zone(a.automation),
        "comment": a.comment,
        "assessed_by": login,
        "assessed_at": a.assessed_at,
    }
    if systems is not None:
        out["systems"] = systems
    return out


def _names(systems: Iterable[dict[str, Any]]) -> str | None:
    return "; ".join(s["name"] for s in sorted(systems, key=_by_name)) or None


async def assess(
    session: AsyncSession,
    contour: str,
    number: str,
    automation: int,
    comment: str | None,
    system_ids: list[int],
    user: User,
) -> dict[str, Any]:
    """Новая оценка автоматизации (становится текущей) и замена набора систем процесса.
    Системы — только активные системы текущего контура, иначе 422."""
    # блокировка перечня контура: оценка не пишется в процесс, удаляемый в этот момент
    await contour_lock(session, contour)
    process = await get_process(session, contour, number)  # 404, если номера нет в перечне
    ids = list(dict.fromkeys(system_ids))
    found = {
        s.id: s
        for s in (
            await session.execute(
                select(ItSystem).where(
                    ItSystem.id.in_(ids), ItSystem.contour == contour, ItSystem.is_active
                )
            )
        ).scalars()
    }
    missing = [i for i in ids if i not in found]
    if missing:
        raise AppError(
            422,
            "ИТ-системы не найдены в контуре или неактивны: " + ", ".join(map(str, missing)),
        )
    prev = await session.execute(
        select(ProcessItAssessment.automation)
        .where(
            ProcessItAssessment.contour == contour,
            ProcessItAssessment.process_number == process.number,
        )
        .order_by(ProcessItAssessment.assessed_at.desc(), ProcessItAssessment.id.desc())
        .limit(1)
    )
    old = prev.scalar_one_or_none()
    old_systems = (await _systems_of(session, contour, process.number)).get(process.number, [])
    new_systems = sorted(({"id": s.id, "name": s.name} for s in found.values()), key=_by_name)
    comment = (comment or "").strip() or None
    a = ProcessItAssessment(
        contour=contour,
        process_number=process.number,
        automation=automation,
        comment=comment,
        assessed_by=user.id,
    )
    session.add(a)

    def entry(fld: str, old_value: str | None, new_value: str | None) -> ChangeLog:
        return ChangeLog(
            contour=contour,
            user_id=user.id,
            entity=ENTITY,
            entity_key=process.number,
            field=fld,
            old_value=old_value,
            new_value=new_value,
            comment=comment,
        )

    session.add(entry("automation", None if old is None else str(old), str(automation)))
    if {s["id"] for s in old_systems} != set(found):
        await session.execute(
            delete(ProcessItSystem).where(
                ProcessItSystem.contour == contour,
                ProcessItSystem.process_number == process.number,
            )
        )
        session.add_all(
            ProcessItSystem(contour=contour, process_number=process.number, it_system_id=i)
            for i in found
        )
        session.add(entry("systems", _names(old_systems), _names(new_systems)))
    await session.commit()
    await session.refresh(a)
    log.info(
        "process_it_assessed",
        extra={
            "contour": contour,
            "number": process.number,
            "automation": automation,
            "systems": len(found),
        },
    )
    return _out(a, user.login, new_systems)


async def history(session: AsyncSession, contour: str, number: str) -> list[dict[str, Any]]:
    process = await get_process(session, contour, number)
    rows = await session.execute(
        select(ProcessItAssessment, User.login)
        .join(User, User.id == ProcessItAssessment.assessed_by, isouter=True)
        .where(
            ProcessItAssessment.contour == contour,
            ProcessItAssessment.process_number == process.number,
        )
        .order_by(ProcessItAssessment.assessed_at.desc(), ProcessItAssessment.id.desc())
    )
    return [_out(a, login) for a, login in rows.all()]


def _systems_top(st: ItState, members: list[str]) -> dict[str, Any]:
    names: dict[int, str] = {}
    ids: dict[str, list[int]] = {}
    for n, systems in st.systems.items():
        ids[n] = [s["id"] for s in systems]
        names.update((s["id"], s["name"]) for s in systems)
    counts = count_items(members, ids)
    top = sorted(counts.items(), key=lambda kv: (-kv[1], names[kv[0]], kv[0]))[:SYSTEMS_TOP]
    return {"systems_top": [{"id": i, "name": names[i], "count": c} for i, c in top]}


async def axes(
    session: AsyncSession, contour: str, parent: str | None, st: ItState | None = None
) -> dict[str, Any]:
    """Оси паутинки ИТ-зрелости: как зрелость процессов по текущим оценкам автоматизации;
    systems_top — до 5 систем, выбранных в наибольшем числе процессов поддерева оси;
    overall.zones — распределение процессов области по зонам текущей оценки."""
    st = st or await state(session, contour)
    levels = st.levels
    return await subtree_axes(
        session,
        contour,
        parent,
        levels,
        lambda members: _systems_top(st, members),
        lambda scope: {"zones": zone_counts(scope, levels)},
    )


async def process_rows(
    session: AsyncSession, contour: str, data: dict[str, Any], st: ItState
) -> list[dict[str, Any]]:
    """Процессы области паутинки (поддеревья осей и сам parent) в порядке перечня."""
    roots = [a["number"] for a in data["axes"]]
    parent = data["parent"]["number"] if data["parent"] else None
    out = []
    for p in await list_processes(session, contour):
        if p.number != parent and not any(in_subtree(p.number, r) for r in roots):
            continue
        a = st.assessments.get(p.number)
        out.append(
            {
                "number": p.number,
                "name": p.name,
                "automation": None if a is None else a.automation,
                "comment": None if a is None else a.comment,
                "systems": st.systems.get(p.number, []),
            }
        )
    return out
