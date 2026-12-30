"""Демо Застройщика: оргструктура, процессная модель, сценарии и книга рисков v3 — через
существующие загрузки и сервисы, поэтому их проверки действуют и здесь."""

import random

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.db.models import User
from app.demo import SEED
from app.demo.common import check, neutral_positions
from app.demo.extras import fill_developer_extras
from app.demo.mc import BOOK_FILE, BOOK_ORIGIN
from app.demo.org import ORG_FILE, developer_org_xlsx, position_labels
from app.demo.processes import developer_processes_xlsx
from app.demo.requests import fill_requests
from app.demo.risk_book import BookOptions, build_book
from app.demo.risk_book_developer import THEME_DEVELOPER, developer_risk_set
from app.demo.stages import PROCESS_STAGES, fill_stages
from app.services import org_import, process_conditions, process_import, risk_import

PROCESSES_FILE = "Бизнес-процессы-01122026.xlsx"
# сценарий -> значения (условие, значение)
SCENARIOS = (
    (
        "Премиум с проектным финансированием",
        "Премиальный объект, строительство на кредитные средства",
        (("Класс объекта", "Премиум"), ("Финансирование", "Проектное")),
    ),
    (
        "Комфорт, собственные средства",
        "Объект комфорт-класса без кредитов",
        (("Класс объекта", "Комфорт"), ("Финансирование", "Собственное")),
    ),
)


async def _scenarios(session: AsyncSession, user: User) -> None:
    dictionary = await process_conditions.dictionary(session, DEVELOPER)
    value_of = {
        (c.name, v.name): (c.id, v.id)
        for c in dictionary.conditions
        for v in dictionary.by_condition[c.id]
    }
    for name, description, values in SCENARIOS:
        await process_conditions.create_scenario(
            session,
            DEVELOPER,
            {
                "name": name,
                "description": description,
                "values": [
                    {"condition_id": value_of[v][0], "value_id": value_of[v][1]} for v in values
                ],
            },
            user,
        )


def developer_risk_book() -> bytes:
    """Книга рисков v3 Застройщика."""
    return build_book(
        BookOptions(
            items=developer_risk_set(), theme=THEME_DEVELOPER, origin=BOOK_ORIGIN, demo=True
        )
    )


async def fill_developer(session: AsyncSession, user: User) -> None:
    """Заполняет контур Застройщика. Нейтральный seed (`load_neutral_seed`) уже загружен."""
    positions = neutral_positions()
    imp = await org_import.import_org(
        session,
        DEVELOPER,
        ORG_FILE,
        developer_org_xlsx(random.Random(SEED), positions),  # noqa: S311 — демо, не криптография
        user.id,
    )
    check("org", new=len(imp.report["new"]), missing=len(imp.report["missing"]))
    await fill_stages(session, DEVELOPER, user, artifacts=False)
    out = await process_import.import_processes(
        session,
        DEVELOPER,
        PROCESSES_FILE,
        developer_processes_xlsx(position_labels(positions), PROCESS_STAGES[DEVELOPER]),
        user.id,
    )
    report = out["report"]
    check(
        "processes",
        errors=len(report["errors"]),
        roles_text_only=len(report["roles_text_only"]),
        flows=len(report["flows"]["errors"]),
        points=len(report["control_points"]["errors"]),
        conditions=len(report["conditions"]["errors"]),
        orphans=len(report["orphans"]),
        stages=len(report["stages"]["warnings"]),
        roles=len(report["roles"]["errors"]),
    )
    await fill_stages(session, DEVELOPER, user)
    await _scenarios(session, user)
    await fill_developer_extras(session, user, positions)
    await fill_requests(session, user)
    risks = await risk_import.import_v3(
        session, DEVELOPER, BOOK_FILE, developer_risk_book(), user.id
    )
    unmatched = risks.report["unmatched"]
    check(
        "developer_risks",
        errors=len(risks.report["errors"]),
        owners=len(unmatched["owners"]),
        controls=len(unmatched["controls"]),
        processes=len(unmatched["processes"]),
        responders=len(unmatched["responders"]),
    )
