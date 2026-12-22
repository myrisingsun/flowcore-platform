"""Демо Застройщика: зрелость, ИТ-системы, юридические должности и функциональная матрица."""

from collections.abc import Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.db.models import ItSystem, LegalPosition, User
from app.demo.common import check
from app.demo.org import ENTITIES, org_positions
from app.demo.processes import PROCESSES
from app.demo.xlsx import book_bytes
from app.domain.legal import LINK_TITLES
from app.domain.reference import make_key
from app.services import fm_import, it_maturity, it_systems, legal_import, legal_positions, maturity

IT_FILE = "ИТ-системы-01122026.xlsx"
LEGAL_FILE = "Связка-01122026.xlsx"
FM_FILE = "Функциональная-матрица-01122026.xlsx"
LEGAL_COUNT = 36
LEGAL_WITH_CONTENT = 5
MATURITY_COMMENT = "Демонстрационная оценка"
# (название, производитель, тип, описание, владелец, номера процессов)
System = tuple[str, str, str, str, str, str]
SYSTEMS: list[System] = [
    ("ERP-система", "Отечественный вендор", "Учётная", "Учёт и закупки", "Финансы",
     "1.1.2; 5.1; 5.2"),
    ("CRM продаж", "Внутренняя разработка", "Продажи", "Воронка и сделки", "Продажи",
     "3.1; 3.2; 3.2.1"),
    ("Электронный документооборот", "Отечественный вендор", "Документооборот",
     "Согласование и хранение документов", "Делопроизводство", "1.2; 2.1; 6.1"),
    ("BIM-платформа", "Отечественный вендор", "Проектирование", "Информационная модель объекта",
     "Проектирование", "2.1; 2.2; 2.3"),
    ("Портал сотрудников", "Внутренняя разработка", "Кадровая", "Заявки и справки сотрудников",
     "HR", "7.1; 7.2"),
    ("Система бюджетирования", "Отечественный вендор", "Финансовая",
     "Планирование и контроль бюджета", "Экономика", "1.1.2; 5.3"),
]  # fmt: skip


def _numbers() -> list[str]:
    return [row[0].rstrip(".") for row in PROCESSES]


async def _maturity(session: AsyncSession, user: User, numbers: list[str]) -> None:
    for i, number in enumerate(numbers[:30]):
        await maturity.assess(session, DEVELOPER, number, 1 + i % 5, MATURITY_COMMENT, user)


def it_rows(systems: list[System], known: set[str]) -> list[list[Any]]:
    """Лист ИТ-систем с шапкой; номера процессов — только из known."""
    rows: list[list[Any]] = [list(it_systems.TEMPLATE_HEADERS)]
    for name, vendor, kind, description, owner, processes in systems:
        wanted = "; ".join(n for n in processes.split("; ") if n in known)
        rows.append([name, vendor, kind, description, owner, wanted])
    return rows


async def _systems(session: AsyncSession, user: User, known: set[str]) -> list[int]:
    rows = it_rows(SYSTEMS, known)
    report = await it_systems.import_systems(
        session, DEVELOPER, IT_FILE, book_bytes({it_systems.SHEET: rows}), user
    )
    check("it_systems", errors=len(report["errors"]))
    ids = list(
        (
            await session.execute(
                select(ItSystem.id).where(ItSystem.contour == DEVELOPER).order_by(ItSystem.id)
            )
        )
        .scalars()
        .all()
    )
    return ids


async def _it_maturity(
    session: AsyncSession, user: User, numbers: list[str], system_ids: list[int]
) -> None:
    for i, number in enumerate(numbers[:20]):
        picked = [system_ids[i % len(system_ids)]]
        await it_maturity.assess(
            session, DEVELOPER, number, 1 + i % 5, MATURITY_COMMENT, picked, user
        )


def legal_rows(positions: list[dict[str, Any]], entities: tuple[str, ...]) -> list[list[Any]]:
    """Лист связки с шапкой: первые LEGAL_COUNT должностей оргструктуры, юрлица — по кругу;
    ставок — rate должности, без него одна."""
    unique = list(
        {
            make_key(p["department"], p["block"], p["position"]): p
            for p in org_positions(positions)
        }.values()
    )[:LEGAL_COUNT]
    rows: list[list[Any]] = [list(LINK_TITLES.values())]
    for i, p in enumerate(unique):
        entity = entities[i % len(entities)]
        rows.append(
            [
                make_key(p["department"], p["block"], p["position"]),
                p["department"],
                p["block"] or None,
                p["position"],
                entity,
                p["department"],
                p["position"],
                p.get("rate", 1),
            ]
        )
    return rows


async def _legal(session: AsyncSession, user: User, positions: list[dict[str, Any]]) -> None:
    rows = legal_rows(positions, ENTITIES)
    report = await legal_import.import_links(
        session, DEVELOPER, LEGAL_FILE, book_bytes({"Связка": rows}), user
    )
    check(
        "legal",
        not_found=len(report["not_found"]),
        conflicts=len(report["conflicts"]),
    )
    ids = list(
        (
            await session.execute(
                select(LegalPosition.id)
                .where(LegalPosition.contour == DEVELOPER)
                .order_by(LegalPosition.id)
                .limit(LEGAL_WITH_CONTENT)
            )
        )
        .scalars()
        .all()
    )
    for lp_id in ids:
        await legal_positions.update(
            session,
            DEVELOPER,
            lp_id,
            {
                "functions": "Выполняет функции по закреплённым процессам подразделения",
                "requirements": "Высшее образование, опыт работы в отрасли от трёх лет",
            },
            user,
        )


# (порядок строки, должность) -> «Функционал», «Требования к должности», «Бизнес-процессы»
FmTexts = Callable[[int, dict[str, Any]], tuple[str, str, str]]


def round_robin_texts(numbers: list[str]) -> FmTexts:
    """Тексты строк матрицы демо-набора: процессы — по кругу, без пропусков."""
    leaves = [n for n in numbers if n.count(".") >= 1]

    def texts(i: int, _: dict[str, Any]) -> tuple[str, str, str]:
        own, part = leaves[i % len(leaves)], leaves[(i * 7 + 3) % len(leaves)]
        return (
            "Выполняет функции по закреплённым процессам",
            "Профильное образование",
            f"Владеет {own}; Участвует {part}",
        )

    return texts


def fm_rows(positions: list[dict[str, Any]], texts: FmTexts) -> list[list[Any]]:
    """Лист функциональной матрицы с шапкой: строка на номер матрицы."""
    first: dict[int, dict[str, Any]] = {}
    for p in positions:
        if p.get("fm_row") is not None:
            first.setdefault(p["fm_row"], p)
    rows: list[list[Any]] = [
        ["№ п/п", "Дирекция", "Отдел", "Группа", "Должность", "Функционал",
         "Требования к должности", "Бизнес-процессы", "Драйвер численности"]
    ]  # fmt: skip
    for i, (n, p) in enumerate(sorted(first.items())):
        rows.append(
            [
                n,
                p["business_unit"],
                p["department"],
                p["block"] or "-",
                p["position"],
                *texts(i, p),
                p["driver"],
            ]
        )
    return rows


async def _matrix(
    session: AsyncSession, user: User, positions: list[dict[str, Any]], numbers: list[str]
) -> None:
    rows = fm_rows(positions, round_robin_texts(numbers))
    report = await fm_import.import_fm(
        session, DEVELOPER, FM_FILE, book_bytes({fm_import.SHEET: rows}), user.id
    )
    check("fm", unmatched_processes=len(report["unmatched_processes"]))


async def fill_developer_extras(
    session: AsyncSession, user: User, positions: list[dict[str, Any]]
) -> None:
    """Зрелость процессов, ИТ-системы и их оценка, юрдолжности, функциональная матрица.
    positions — должности нейтрального seed."""
    numbers = _numbers()
    await _maturity(session, user, numbers)
    system_ids = await _systems(session, user, set(numbers))
    await _it_maturity(session, user, numbers, system_ids)
    await _legal(session, user, positions)
    await _matrix(session, user, positions, numbers)
