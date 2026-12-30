"""Демо УК: оргструктура, перечень процессов и книга рисков v3 — через обычные загрузки
(для УК они же досопоставляют должности и процессы рисков)."""

import random
from dataclasses import replace

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import MC
from app.db.models import User
from app.demo import SEED
from app.demo.common import check
from app.demo.names import Person, people
from app.demo.org import org_xlsx
from app.demo.processes import role_rows
from app.demo.risk_book import THEME_MC, BookOptions, build_book, risk_set
from app.demo.stages import PROCESS_STAGES, fill_stages
from app.demo.xlsx import book_bytes
from app.domain.reference import normalize_position, position_label
from app.services import (
    org_import,
    process_import,
    process_role_sets,
    process_stages,
    risk_import,
)

ORG_FILE = "Оргструктура-УК-01122026.xlsx"
PROCESSES_FILE = "Бизнес-процессы-УК-01122026.xlsx"
BOOK_FILE = "Матрица рисков — демо.xlsx"
BOOK_ORIGIN = "Демонстрационные данные"
ENTITY = "ООО «Демо Сервис»"
FIRST_PERSON = 201  # сквозной номер почты и телефона: после сотрудников Застройщика

DIRECTION = "Дирекция"
OPERATION = "Служба эксплуатации"
DISPATCH = "Диспетчерская служба"
FINANCE = "Финансовая служба"
LEGAL = "Юридическая служба"
SAFETY = "Служба охраны труда"

# (департамент, блок, должность, сотрудников); первая строка департамента — его руководитель.
# Названия, на которые ссылается книга рисков, встречаются ровно один раз.
STAFF: list[tuple[str, str | None, str, int]] = [
    (DIRECTION, None, "Генеральный директор", 1),
    (DIRECTION, None, "Директор по развитию", 1),
    (DIRECTION, None, "Руководитель клиентского сервиса", 1),
    (DIRECTION, "Качество", "Служба качества", 1),
    (DIRECTION, "Качество", "Отдел качества", 1),
    (DIRECTION, None, "Внутренний аудит", 1),
    (OPERATION, None, "Главный инженер", 1),
    (OPERATION, None, "Заместитель главного инженера", 1),
    (OPERATION, "Инженерные системы", "Инженер-теплотехник", 2),
    (OPERATION, "Инженерные системы", "Инженер-электрик", 2),
    (OPERATION, "Участки", "Электромонтёр", 3),
    (OPERATION, "Участки", "Сантехник", 3),
    (OPERATION, "Участки", "Техник-смотритель", 2),
    (OPERATION, "Участки", "Мастер участка", 2),
    (DISPATCH, None, "Начальник диспетчерской службы", 1),
    (DISPATCH, None, "Диспетчер", 3),
    (FINANCE, None, "Финансовый директор", 1),
    (FINANCE, None, "Главный бухгалтер", 1),
    (FINANCE, "Бухгалтерия", "Бухгалтер", 3),
    (FINANCE, "Экономика", "Экономист", 2),
    (FINANCE, "Расчёты", "Специалист по расчётам с собственниками", 2),
    (LEGAL, None, "Начальник юридической службы", 1),
    (LEGAL, None, "Юрист", 2),
    (LEGAL, None, "Специалист по претензионной работе", 1),
    (SAFETY, None, "Начальник службы охраны труда", 1),
    (SAFETY, "Охрана труда", "Инженер по охране труда", 1),
    (SAFETY, "Пожарная безопасность", "Специалист по пожарной безопасности", 1),
]
VACANT = ("Участки", "Электромонтёр")  # одна вакансия сверх занятых мест

PROCESS_KINDS = ("Основные бизнес-процессы", "Обеспечивающие бизнес-процессы")
# (номер, название, тип, подразделение, должность владельца)
PROCESSES: list[tuple[str, str, int, str, str]] = [
    ("1", "Эксплуатация и обслуживание домов", 0, OPERATION, "Главный инженер"),
    ("1.1", "Плановое обслуживание", 0, OPERATION, "Главный инженер"),
    ("1.1.1", "Плановые осмотры инженерных систем", 0, OPERATION, "Главный инженер"),
    ("1.1.2", "Подготовка домов к отопительному сезону", 0, OPERATION, "Главный инженер"),
    ("1.2", "Аварийное обслуживание", 0, DISPATCH, "Начальник диспетчерской службы"),
    ("1.2.1", "Приём и обработка аварийных заявок", 0, DISPATCH, "Начальник диспетчерской службы"),
    ("2", "Финансы и расчёты с собственниками", 1, FINANCE, "Финансовый директор"),
    ("2.1", "Начисление платы", 1, FINANCE, "Главный бухгалтер"),
    ("2.1.1", "Формирование платёжных документов", 1, FINANCE, "Главный бухгалтер"),
    ("2.2", "Работа с задолженностью", 1, FINANCE, "Финансовый директор"),
    ("2.2.1", "Контроль сроков оплаты", 1, FINANCE, "Финансовый директор"),
    ("2.2.4", "Претензионная работа с должниками", 1, LEGAL, "Начальник юридической службы"),
    ("3", "Охрана труда и безопасность", 1, SAFETY, "Начальник службы охраны труда"),
    ("3.1", "Охрана труда", 1, SAFETY, "Начальник службы охраны труда"),
    ("3.1.1", "Обучение и допуск персонала", 1, SAFETY, "Инженер по охране труда"),
    ("3.1.2", "Обходы по пожарной безопасности", 1, SAFETY, "Специалист по пожарной безопасности"),
    ("4", "Работа с обращениями собственников", 0, DIRECTION, "Руководитель клиентского сервиса"),
    ("4.1", "Рассмотрение обращений", 0, DIRECTION, "Руководитель клиентского сервиса"),
]
# процесс -> (исполняют, участвуют, информируются): должности STAFF
ROLES: dict[str, tuple[list[str], list[str], list[str]]] = {
    "1.1": (["Мастер участка"], ["Техник-смотритель"], ["Генеральный директор"]),
    "1.1.1": (
        ["Инженер-теплотехник", "Инженер-электрик"],
        ["Техник-смотритель"],
        ["Заместитель главного инженера"],
    ),
    "1.1.2": (["Инженер-теплотехник"], ["Мастер участка"], ["Генеральный директор"]),
    "1.2": (["Диспетчер"], ["Мастер участка"], ["Главный инженер"]),
    "1.2.1": (["Диспетчер"], ["Сантехник", "Электромонтёр"], ["Главный инженер"]),
    "2.1": (["Бухгалтер"], ["Экономист"], ["Финансовый директор"]),
    "2.1.1": (
        ["Специалист по расчётам с собственниками"],
        ["Бухгалтер"],
        ["Руководитель клиентского сервиса"],
    ),
    "2.2": (["Специалист по расчётам с собственниками"], ["Юрист"], ["Генеральный директор"]),
    "2.2.1": (["Экономист"], ["Бухгалтер"], ["Начальник юридической службы"]),
    "2.2.4": (["Специалист по претензионной работе", "Юрист"], ["Экономист"],
              ["Финансовый директор"]),
    "3.1": (["Инженер по охране труда"], ["Мастер участка"], ["Генеральный директор"]),
    "3.1.1": (["Инженер по охране труда"], ["Мастер участка"], ["Главный инженер"]),
    "3.1.2": (["Специалист по пожарной безопасности"], ["Техник-смотритель"],
              ["Начальник службы охраны труда"]),
    "4.1": (["Служба качества"], ["Диспетчер", "Юрист"], ["Генеральный директор"]),
}  # fmt: skip
BUSINESS_UNIT = "Управляющая компания"
# --- только для примеров загрузки (app.demo.examples): fill_mc этих файлов не загружает ---
# (название, производитель, тип, описание, владелец, номера процессов)
SYSTEMS: list[tuple[str, str, str, str, str, str]] = [
    ("Диспетчерская система", "Отечественный вендор", "Диспетчеризация",
     "Приём аварийных заявок и контроль выездов", DISPATCH, "1.2; 1.2.1"),
    ("Журнал осмотров", "Внутренняя разработка", "Эксплуатация",
     "Планы и результаты осмотров, подготовка домов к зиме", OPERATION, "1.1.1; 1.1.2"),
    ("Система начислений", "Отечественный вендор", "Расчёты",
     "Начисление платы, платёжные документы, контроль оплат", FINANCE, "2.1; 2.1.1; 2.2.1"),
    ("Реестр претензий", "Внутренняя разработка", "Юридическая",
     "Претензии и сроки ответов по задолженности", LEGAL, "2.2.4"),
    ("Журнал инструктажей", "Отечественный вендор", "Охрана труда",
     "Обучение, инструктажи и допуски персонала", SAFETY, "3.1.1; 3.1.2"),
    ("Учёт обращений", "Внутренняя разработка", "Клиентский сервис",
     "Регистрация обращений собственников и сроки ответов", DIRECTION, "4.1"),
]  # fmt: skip
# (название, вид, описание)
ARTIFACTS: list[tuple[str, str, str]] = [
    ("План осмотров", "Документ", "Дома, инженерные системы и даты осмотров на год"),
    ("Акт осмотра", "Документ", "Состояние систем дома и найденные неисправности"),
    ("Паспорт готовности дома", "Документ", "Подтверждает готовность к отопительному сезону"),
    ("Аварийная заявка", "Информация", "Адрес, неисправность, время обращения"),
    ("Показания приборов учёта", "Информация", "Исходные данные для начисления платы"),
    ("Платёжный документ", "Документ", "Начисления собственнику за месяц"),
    ("Претензия о погашении долга", "Документ", "Направляется до обращения в суд"),
    ("Решение по обращению", "Решение", "Что сделано или почему отказано"),
    ("Материалы для ремонта", "Материальный ресурс", "Запас для аварийных и плановых работ"),
]
# (название, описание)
PARTIES: list[tuple[str, str]] = [
    ("Собственники помещений", "Подают обращения, оплачивают услуги"),
    ("Ресурсоснабжающие организации", "Поставляют тепло, воду и электроэнергию"),
    ("Подрядчики", "Выполняют специализированные работы в домах"),
    ("Жилищная инспекция", "Проверяет содержание домов, выдаёт предписания"),
    ("Аварийные службы города", "Подключаются при авариях на городских сетях"),
]
# (точка, вид, описание)
POINTS: list[tuple[str, str, str]] = [
    ("Дом готов к отопительному сезону", "Веха", "Паспорт готовности подписан"),
    ("Авария локализована", "Контроль", "Время от заявки до отключения участка — в норме"),
    ("Начисления проверены", "Контроль", "Сверка начислений до выпуска платёжных документов"),
    ("Передача долга в суд", "Решение", "Решение принимается, если претензия не исполнена"),
    ("Обращение закрыто", "Контроль", "Собственник получил ответ в установленный срок"),
]
# (условие, описание, значения)
CONDITIONS: list[tuple[str, str, list[str]]] = [
    ("Сезон", "Определяет состав осмотров и работ", ["Отопительный", "Летний"]),
    ("Тип дома", "Определяет перечень инженерных систем", ["С лифтом", "Без лифта"]),
    ("Срочность заявки", "Определяет срок выезда", ["Аварийная", "Обычная"]),
]
POSITION_DEPARTMENT = {position: dept for dept, _, position, _ in STAFF}
POSITION_BLOCK = {position: block for _, block, position, _ in STAFF}


def mc_org_xlsx(rng: random.Random) -> bytes:
    """Книга оргструктуры УК: руководитель службы — первая должность департамента, сотрудники
    службы подчиняются ему, руководители служб и дирекция — генеральному директору (у него
    поле пусто)."""
    slots: list[tuple[str, str | None, str, bool]] = []
    for dept, block, position, count in STAFF:
        slots += [(dept, block, position, True)] * count
        if (block, position) == VACANT:
            slots.append((dept, block, position, False))
    staff = iter(people(rng, sum(s[3] for s in slots), start=FIRST_PERSON))
    persons = [next(staff) if s[3] else None for s in slots]
    head: dict[str, Person | None] = {}
    for (dept, *_), person in zip(slots, persons, strict=True):
        head.setdefault(dept, person)
    chief = head[DIRECTION]
    rows = []
    for (dept, block, position, _), person in zip(slots, persons, strict=True):
        boss = chief if dept == DIRECTION or person is head[dept] else head[dept]
        rows.append(
            [
                1 if person is chief else 2,
                dept,
                person.fio if person else None,
                position,
                block,
                None if person is chief else boss.fio if boss else None,
                None,
                ENTITY,
                None,
                person.email if person else None,
                person.phone if person else None,
            ]
        )
    return org_xlsx(rows)


def _label(position: str) -> str:
    """Подпись должности STAFF."""
    return position_label(
        POSITION_DEPARTMENT[position], POSITION_BLOCK[position], normalize_position(position)
    )


def mc_processes_xlsx(stages: dict[str, str] | None = None) -> bytes:
    """Книга процессов УК: листы «Бизнес-процессы» и «Роли»; владелец — подпись должности
    оргструктуры; stages — столбец «Этапы» (номер процесса -> ячейка), None — столбца нет."""
    titles = process_import.TITLES
    rows: list[list[object]] = [list(titles.values())]
    if stages is not None:
        rows[0].append(process_stages.COLUMN)
    for number, name, kind, dept, owner in PROCESSES:
        values = {
            "number": number + ".",
            "name": name,
            "kind": PROCESS_KINDS[kind],
            "business_unit": BUSINESS_UNIT,
            "responsible_unit": dept,
            "owner": _label(owner),
        }
        cells: list[object] = [values.get(f) for f in titles]
        rows.append(cells if stages is None else [*cells, stages.get(number)])
    roles = {
        n: ([_label(p) for p in a], [_label(p) for p in b], [_label(p) for p in c])
        for n, (a, b, c) in ROLES.items()
    }
    return book_bytes({process_import.SHEET: rows, process_role_sets.SHEET: role_rows(roles)})


def mc_risk_book() -> bytes:
    """Книга рисков v3 УК (51 риск). Исполнители правил реагирования — должности STAFF."""
    names = {"Клиентский сервис": "Руководитель клиентского сервиса"}
    rules = tuple(tuple(names.get(cell, cell) for cell in rule) for rule in THEME_MC.rules)
    theme = replace(THEME_MC, rules=rules)
    return build_book(BookOptions(items=risk_set(51), theme=theme, origin=BOOK_ORIGIN, demo=True))


async def fill_mc(session: AsyncSession, user: User) -> None:
    """Заполняет контур УК: оргструктура, этапы и гейты, процессы, артефакты гейтов, затем книга
    рисков (51 риск)."""
    imp = await org_import.import_org(
        session,
        MC,
        ORG_FILE,
        mc_org_xlsx(random.Random(SEED + 1)),  # noqa: S311 — демо, не криптография
        user.id,
    )
    # новые должности при первой загрузке контура ожидаемы; ошибки — только в почте и матрице
    check(
        "mc_org",
        invalid_emails=imp.report["invalid_emails"],
        matrix=len(imp.report["matrix_not_found"]) + len(imp.report["matrix_ambiguous"]),
    )
    await fill_stages(session, MC, user, artifacts=False)
    out = await process_import.import_processes(
        session, MC, PROCESSES_FILE, mc_processes_xlsx(PROCESS_STAGES[MC]), user.id
    )
    report = out["report"]
    check(
        "mc_processes",
        errors=len(report["errors"]),
        roles_text_only=len(report["roles_text_only"]),
        stages=len(report["stages"]["warnings"]),
        roles=len(report["roles"]["errors"]),
    )
    await fill_stages(session, MC, user)
    risks = await risk_import.import_v3(session, MC, BOOK_FILE, mc_risk_book(), user.id)
    unmatched = risks.report["unmatched"]
    check(
        "mc_risks",
        errors=len(risks.report["errors"]),
        owners=len(unmatched["owners"]),
        controls=len(unmatched["controls"]),
        processes=len(unmatched["processes"]),
        responders=len(unmatched["responders"]),
    )
