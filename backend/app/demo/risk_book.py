"""Синтетическая книга «Матрица управления рисками v3»: те же 11 листов, шапки, позиции
строк и формулы N/O/P реестра, что у книги заказчика; тексты вымышленные, без ФИО.
Используется тестами (tests/fixtures/risk_v3_book.py — реэкспорт) и демо-наборами УК (S49)
и Застройщика (тема — risk_book_developer, ADR-39).

Лист 4 «Сводка» рассчитывается здесь же по правилам формул книги (COUNTIF,
ROUND(AVERAGEIF; 1), MAX, LEFT(P; 3) = «Ора»/«Кра») — независимо от кода сервиса.
cached=True пишет в N/O/P значения вместо формул (как кэш формул Excel при чтении
data_only); bad_cache подменяет отдельные значения кэша для проверки сверки."""

import io
import re
from collections import Counter
from dataclasses import dataclass, field, replace
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter

from app.domain.risk.scoring import zone_code_by_name
from app.services.export import _BOLD, _BORDER, _FONT, _style_head

SHEET_TITLES = (
    "0. Читать первым",
    "1. Карта определения",
    "2. Приоритет и стратегия",
    "3. Реестр рисков",
    "4. Сводка",
    "5. Грейды — источники",
    "6. Объектовый чек-лист",
    "7. KRI по объектам",
    "8. Реестр комитета",
    "9. План разработки",
    "10. Вопросы",
)
STRATEGY = SHEET_TITLES[2]
PROBS = ("A", "B", "C", "D", "E")
TYPE_CODES = ("ОПЕР", "ФИН", "БЕЗ", "ЮР", "РЕП")
TYPE_NAMES = (
    "Операционные (эксплуатация)",
    "Финансовые",
    "Безопасность людей",
    "Юридические / надзорные",
    "Репутационные",
)
LEVELS = (
    "1. Незначительные — локальный сбой",
    "2. Средние — осложнения в работе",
    "3. Существенные — угроза услугам",
    "4. Высокая угроза — часть объектов",
    "5. Остановка — объект не обслуживается",
)
FIN_CRITERIA = (
    "до 100 тыс. ₽",
    "100 тыс. – 1 млн ₽",
    "1 – 10 млн ₽",
    "10 – 40 млн ₽",
    "> 40 млн ₽",
)
# критерии уровней 1–5 демо-книги и шаблона: операционный, безопасность, надзорный,
# репутационный (финансовый — FIN_CRITERIA); без demo — нумерованные заглушки
CRITERIA = (
    (
        "Сбой в одном помещении или подъезде, дежурная смена устраняет его в тот же день",
        "Опасная ситуация без пострадавших, устранена на месте",
        "Устное замечание, исправлено без письменного ответа",
        "Единичная жалоба, вопрос снят одним ответом",
    ),
    (
        "Перерыв услуги в одном доме до суток, нужен выезд подрядчика",
        "Лёгкая травма одного человека, достаточно первой помощи",
        "Письменная претензия или замечание, исправлено в срок без штрафа",
        "Несколько похожих жалоб жителей одного дома за месяц",
    ),
    (
        "Услуги нет в одном доме дольше суток, или перерывы повторяются в течение месяца",
        "Травма одного человека с временной потерей трудоспособности",
        "Предписание надзорного органа, штраф или судебный спор с одним собственником",
        "Недовольство большинства жителей дома, обсуждение в городских сообществах",
    ),
    (
        "Услуги нет в нескольких домах, нужны аварийный режим и резервные подрядчики",
        "Тяжёлая травма одного человека или временная потеря трудоспособности у нескольких",
        "Повторные предписания, крупный штраф или коллективный иск собственников",
        "Публикации в городских СМИ, жители нескольких домов хотят сменить управляющую компанию",
    ),
    (
        "Дом не обслуживается: отключены жизненно важные системы или прекращено управление",
        "Гибель человека или тяжёлые травмы нескольких людей",
        "Приостановка деятельности или лишение лицензии на управление домами",
        "Огласка в региональных СМИ, собственники массово расторгают договоры управления",
    ),
)
# шкала вероятности A (реже всего) … E (чаще всего): определение, как применять
PROBABILITY = (
    (
        "Очень редко: реже одного раза в 5 лет",
        "За последние 5 лет случаев не было, условий для события сейчас нет",
    ),
    (
        "Редко: один раз в 2–5 лет",
        "За последние 5 лет был случай, но в последние 2 года — ни одного",
    ),
    (
        "Возможно: примерно один раз в год",
        "За последние 2 года был один или два случая",
    ),
    (
        "Часто: несколько раз в год",
        "За последние 12 месяцев было от 2 до 11 случаев",
    ),
    (
        "Постоянно: раз в месяц и чаще",
        "За последние 12 месяцев было 12 случаев и больше, или событие происходит сейчас",
    ),
)
GREEN = "Зелёная — принятие риска"
YELLOW = "Жёлтая — мониторинг и контроль (УК)"
ORANGE = "Оранжевая — контроль + минимизация + переложение"
RED = "Красная — акционерный контроль"
ZONES = (
    (GREEN, "Принятие", "Фиксирует риск в реестре", "Раз в полгода"),
    (YELLOW, "Мониторинг", "Ведёт KRI", "Ежемесячно"),
    (ORANGE, "Минимизация / переложение", "План мероприятий", "Ежемесячно, план с бюджетом"),
    (RED, "Исключение", "Эскалация учредителю", "Немедленно + еженедельно"),
)
# справочник «код → зона» (как в методологии книги v3): уровни 1–5 × вероятность A–E
_MAP_ROWS = (
    (GREEN, GREEN, YELLOW, YELLOW, ORANGE),
    (GREEN, YELLOW, YELLOW, ORANGE, ORANGE),
    (YELLOW, YELLOW, ORANGE, ORANGE, RED),
    (YELLOW, ORANGE, ORANGE, RED, RED),
    (ORANGE, ORANGE, RED, RED, RED),
)
ZONE_MAP: dict[str, str] = {
    f"{p}{lvl}": _MAP_ROWS[lvl - 1][i] for lvl in range(1, 6) for i, p in enumerate(PROBS)
}
ZONE_CODES = {GREEN: "green", YELLOW: "yellow", ORANGE: "orange", RED: "red"}
ZONE_NAMES = (GREEN, YELLOW, ORANGE, RED)
_ZONE_INDEX = {code: ZONE_NAMES.index(name) for code, name in ZONE_MAP.items()}  # код -> 0…3

REGISTRY_HEADER = (
    "ID",
    "Источник риска",
    "Категория",
    "Риск",
    "Сценарий / описание",
    "Нормативная база / правовое основание",
    *TYPE_CODES,
    "Уровень последствий (1–5)",
    "Вероятность (A–E)",
    "Приоритет",
    "Балл",
    "Зона / стратегия",
    "Меры предупреждения (контроль)",
    "Владелец риска",
    "Внутренний контроль",
    "Внешний надзор / контроль",
    "Индикаторы раннего предупреждения (KRI)",
    "Грейд чек-листа / связи",
    "Происхождение записи",
    "Статус",
)
ORIGIN = "Синтетическая книга для тестов"
STATUS = "Открыт"

# названия должностей и процесса, которые тест заводит в контуре mc для сопоставления
POSITION_CHIEF_ENGINEER = "Главный инженер"
POSITION_LABOR_SAFETY = "Инженер по охране труда"
PROCESS_KNOWN = "1.1.1"
PROCESS_MISSING = "2.2.4"
LEGAL_ENTITIES = ("УК АЛЬФА ООО", "УК БЕТА ООО", "УК ГАММА ООО")
VIOLATION_GROUPS = ("Освещение", "Пожарная безопасность", "Оборудование", "Приборы учёта")


@dataclass
class SynthRisk:
    code: str
    source: str
    category: str
    name: str
    level: int
    prob: str
    consequences: tuple[str, ...]
    measures: str
    owner: str
    control: str
    kri: str
    scenario: str = "Вымышленный сценарий для теста"
    legal_basis: str = "Вымышленный стандарт СТ-01"
    oversight: str = "Вымышленный надзор"
    links: str | None = None
    # названия зон темы книги (зелёная … красная): у Застройщика своя жёлтая зона
    zones: tuple[str, str, str, str] = field(default=ZONE_NAMES, repr=False, compare=False)

    @property
    def priority(self) -> str:  # N = M&L
        return f"{self.prob}{self.level}"

    @property
    def score(self) -> int:  # O = L × MATCH(M; B3:F3; 0)
        return self.level * (PROBS.index(self.prob) + 1)

    @property
    def zone(self) -> str:  # P = INDEX(B19:B43; MATCH(N; A19:A43; 0))
        i = _ZONE_INDEX.get(self.priority)
        return "проверить код" if i is None else self.zones[i]


RISKS: tuple[SynthRisk, ...] = (
    SynthRisk(
        "R-01", "Подрядчики", "Операционные / техногенные", "Отказ насосной станции", 4, "B",
        ("ОПЕР", "ФИН"), "Регламент обходов; Резервный насос; Договор с подрядчиком",
        f"{POSITION_CHIEF_ENGINEER} (врио)", f"{POSITION_LABOR_SAFETY}; Служба качества",
        "Число отказов в месяц; Время восстановления",
        links=f"Чек-лист A: насосы; Р-2.3-01; УК {PROCESS_MISSING}",
    ),
    SynthRisk(
        "R-02", "Собственники", "Финансовые", "Рост дебиторской задолженности", 2, "C",
        ("ФИН",), "Претензионная работа; Сверка начислений",
        "Финансовый директор", POSITION_CHIEF_ENGINEER, "Доля просрочки",
        scenario="Рост долгов [уточнить: объём за квартал]",
        links=f"УК {PROCESS_KNOWN}",
    ),
    SynthRisk(
        "R-03", "Надзорные органы", "Операционные / техногенные", "Предписание по лифтам", 5,
        "A", ("ЮР",), "Ежемесячное ТО лифтов", "Директор по развитию [уточнить]",
        "Отдел качества [разрыв: функции нет]", "Число предписаний",
    ),
    SynthRisk(
        "R-04", "Подрядчики", "Операционные / техногенные", "Перебои уборки", 1, "A",
        ("ОПЕР",), "Контроль графика уборки", POSITION_CHIEF_ENGINEER, POSITION_LABOR_SAFETY,
        "Жалобы на уборку", legal_basis="СТ-02 [расхождение с прежней версией]",
    ),
    SynthRisk(
        "R-05", "Финансы и налоги", "Операционные / техногенные", "Авария теплового узла", 3,
        "E", ("ОПЕР", "БЕЗ", "РЕП"), "Резервная схема; Учения персонала; Запас материалов",
        POSITION_CHIEF_ENGINEER, POSITION_LABOR_SAFETY, "Число аварий; Температура подачи",
        links="Р-2.1-01",
    ),
    SynthRisk(
        "R-06", "Собственники", "Репутационные", "Негатив в чатах дома", 3, "B", ("РЕП",),
        "Регламент ответов в чатах", "Руководитель клиентского сервиса", "Служба качества",
        "Доля негативных отзывов",
    ),
    SynthRisk(
        "R-07", "Собственники", "Репутационные", "Срыв сроков ответа на обращения", 2, "B",
        ("РЕП", "ЮР"), "Контроль сроков обращений; Еженедельный отчёт",
        "Руководитель клиентского сервиса", POSITION_CHIEF_ENGINEER, "Просроченные обращения",
    ),
    SynthRisk(
        "R-08", "Надзорные органы", "Безопасность", "Нарушение пожарных норм", 4, "A",
        ("БЕЗ", "ЮР"), "Обход по пожарной безопасности; Обучение персонала",
        POSITION_LABOR_SAFETY, POSITION_CHIEF_ENGINEER, "Нарушения при обходе",
    ),
    SynthRisk(
        "R-09", "Финансы и налоги", "Финансовые", "Доначисление налогов", 3, "C", ("ФИН", "ЮР"),
        "Налоговый аудит; Сверка с бюджетом", "Финансовый директор", "Внутренний аудит",
        "Сумма доначислений",
    ),
    SynthRisk(
        "R-10", "Подрядчики", "Безопасность", "Травма подрядчика", 1, "B", ("БЕЗ",),
        "Допуск подрядчиков", POSITION_LABOR_SAFETY, POSITION_CHIEF_ENGINEER, "Число травм",
    ),
    SynthRisk(
        "R-11", "Собственники", "Финансовые", "Отказ от оплаты услуг", 2, "D", ("ФИН",),
        "Разъяснительная работа; Претензии", "Финансовый директор", "Внутренний аудит",
        "Доля отказов",
    ),
    SynthRisk(
        "R-12", "Надзорные органы", "Безопасность", "Неисправность ограждений", 3, "A",
        ("БЕЗ",), "Обход кровли", POSITION_CHIEF_ENGINEER, POSITION_LABOR_SAFETY,
        "Замечания по ограждениям",
    ),
)  # fmt: skip

RULES = (
    ("Собственники", "Аварийная заявка", "A", "Немедленно", "Диспетчер", "Выезд", "Журнал"),
    ("Собственники", "Претензия", "B", "≤ 10 р.д.", "Клиентский сервис", "Ответ", "Журнал"),
    (
        "Надзор",
        "Предписание [уточнить]",
        "B",
        "По предписанию",
        "Главный инженер",
        "План",
        "Реестр",
    ),
    ("Подрядчики", "Срыв графика", "C", "≤ 30 дней", "Главный инженер", "Претензия", "Реестр"),
)
CHECKLIST = (
    (
        1,
        "A",
        "≤ 3 р.д.",
        "ВРУ",
        "Оборудование",
        "Нет индикации",
        "Предписание",
        "СТ-01",
        "R-01, R-05",
    ),
    (2, "A", "≤ 3 р.д.", "ВРУ", "Оборудование", "Нет пломбы", "Предписание", "СТ-01", "R-01"),
    (3, "B", "≤ 10 р.д.", "Кровля", "Конструкции", "Нет ограждения", "Замечание", "СТ-02", "R-12"),
    (4, "B", "≤ 10 р.д.", "Подъезд", "Освещение", "Нет света", "Замечание", "СТ-03", None),
    (5, "C", "≤ 30 дней", "Двор", "Чистота", "Мусор у площадки", "Замечание", "СТ-04", "R-04"),
    (6, "C", "≤ 30 дней", "Подъезд", "Информация", "Нет стенда", "Замечание", "СТ-05", "R-06"),
)
# (K-код, риск, событие, юрлицо, приоритет, статус, план, срок)
COMMITTEE = (
    (
        "K-001",
        "R-01",
        "Отказ насоса в доме 1",
        LEGAL_ENTITIES[0],
        "B4",
        "В работе",
        "Резервный насос",
        "[уточнить]",
    ),
    (
        "K-002",
        "R-03",
        "Предписание по лифту",
        "Объект Альфа [юрлицо уточнить]",
        "A5",
        "Открыт",
        "Ремонт лифта",
        "09.2026",
    ),
    ("K-003", "R-05", "Авария на узле", "[уточнить]", "E3", "Открыт", None, None),
)
COMMITTEE_EMPTY = ("K-004", "K-005", "K-006")
PLAN = (
    (
        1,
        "Р-2.3-01 Регламент аварийных выездов",
        "Локализация аварий",
        "R-01, R-05",
        "Главный инженер",
        "Критический",
    ),
    (2, "Реестр подрядчиков", "Допуск", "R-10", "Главный инженер", "Высокий"),
    (3, "Р-2.1-01 Регламент тепловых узлов", "Надёжность", "R-05", "Главный инженер", "Высокий"),
    (
        4,
        "Дашборд показателей",
        "Ежемесячный отчёт",
        "Все (лист 7 — основа)",
        "Финансовый директор",
        "Средний",
    ),
)
QUESTIONS = (
    (1, "Подтвердить уровень R-01", "Калибровка уровня 4", "Главный инженер"),
    (2, "Есть ли случаи по R-02 и R-11?", "Калибровка вероятности", "Финансовый директор"),
    (3, "Список объектов", "Срезы по объектам", "Автор книги [уточнить]"),
)

# итоговые счётчики синтетики (то, что должен показать отчёт)
EXPECTED_COUNTS = {
    "risks": len(RISKS),
    "actions": sum(len(r.measures.split(";")) for r in RISKS),
    "kri": sum(len(r.kri.split(";")) for r in RISKS),
    "checklist": len(CHECKLIST),
    "rules": len(RULES),
    "committee": len(COMMITTEE),
    "dev_plan": len(PLAN),
    "questions": len(QUESTIONS),
}


@dataclass(frozen=True)
class BookTheme:
    """Тексты книги, зависящие от контура; структура листов, шапки, формулы N/O/P и сводка
    листа 4 — общие. Тема УК — THEME_MC (в конце модуля), Застройщика — risk_book_developer."""

    risks: tuple[SynthRisk, ...]  # реестр по умолчанию (build_book без items)
    demo_names: dict[str, tuple[str, ...]]  # демо: варианты названий повторов (_demo_names)
    type_names: tuple[str, ...]
    levels: tuple[str, ...]
    fin_criteria: tuple[str, ...]
    criteria: tuple[tuple[str, str, str, str], ...]  # demo: уровень 1–5 -> как CRITERIA
    probability: tuple[tuple[str, str], ...]  # demo: A … E -> определение, как применять
    zones: tuple[tuple[str, str, str, str], ...]  # зелёная … красная: зона, стратегия, …
    legal_entities: tuple[str, ...]
    violation_groups: tuple[str, ...]
    rules: tuple[tuple[str, ...], ...]
    checklist: tuple[tuple[Any, ...], ...]
    committee: tuple[tuple[str | None, ...], ...]
    committee_empty: tuple[str, ...]
    committee_owner: str  # лист 8, «Владелец риска»
    committee_registered: str  # лист 8, «Дата регистрации»
    plan: tuple[tuple[Any, ...], ...]
    questions: tuple[tuple[Any, ...], ...]
    about: tuple[tuple[str, str], ...]  # лист 0: раздел -> содержание
    object_manager: str  # лист 7, «Управляющий»
    demo_exact: dict[str, str]  # демо: точные замены значений ячеек

    @property
    def zone_names(self) -> tuple[str, str, str, str]:
        green, yellow, orange, red = (z[0] for z in self.zones)
        return green, yellow, orange, red

    @property
    def zone_map(self) -> dict[str, str]:
        return {code: self.zone_names[i] for code, i in _ZONE_INDEX.items()}


@dataclass
class BookOptions:
    cached: bool = False
    bad_cache: dict[tuple[str, str], Any] = field(default_factory=dict)  # (R-NN, N|O|P)
    levels: dict[str, int] = field(default_factory=dict)  # R-NN -> новый уровень
    items: list[SynthRisk] | None = None  # реестр вместо RISKS (risk_set)
    origin: str = ORIGIN  # «Происхождение записи» каждой строки реестра
    demo: bool = False  # демо-набор: без тестовых маркеров и редакционных пометок (demo_clean)
    theme: BookTheme = field(default_factory=lambda: THEME_MC)  # тексты книги контура
    blank: bool = False  # шаблон: методика (листы 0–2, 5) заполнена, остальные — только шапки


def risks(levels: dict[str, int] | None = None, theme: BookTheme | None = None) -> list[SynthRisk]:
    base = (theme or THEME_MC).risks
    return [replace(r, level=(levels or {}).get(r.code, r.level)) for r in base]


# распределение оценок книги заказчика (агрегаты v3): 51 риск — 2 зелёных, 16 оранжевых,
# 33 жёлтых; R-01 — B4 (как запись комитета K-001)
SET_PLAN: tuple[tuple[str, int, int], ...] = (
    ("B", 4, 2),  # оранжевая
    ("A", 1, 2),  # зелёная
    ("A", 5, 7),  # оранжевая
    ("C", 3, 7),  # оранжевая
    ("A", 4, 14),  # жёлтая
    ("B", 3, 9),  # жёлтая
    ("C", 2, 10),  # жёлтая
)
OWNER_GD = "Генеральный директор"
GD_RISKS = 19  # концентрация владельцев v3: ГД — 19 из 51


def risk_set(n: int = 51) -> list[SynthRisk]:
    """n рисков R-01…: тексты — по кругу из RISKS, оценки — по SET_PLAN (по кругу при n > 51),
    первые GD_RISKS — владелец «Генеральный директор»."""
    plan = [(p, lvl) for p, lvl, cnt in SET_PLAN for _ in range(cnt)]
    out = []
    for i in range(n):
        prob, level = plan[i % len(plan)]
        base = RISKS[i % len(RISKS)]
        out.append(
            replace(
                base,
                code=f"R-{i + 1:02d}",
                level=level,
                prob=prob,
                owner=OWNER_GD if i < GD_RISKS else base.owner,
            )
        )
    return out


def _round1(value: Decimal) -> Decimal:
    """ROUND(x; 1) Excel — половина от нуля."""
    return value.quantize(Decimal("0.1"), ROUND_HALF_UP)


def summary_rows(items: list[SynthRisk], key: str) -> list[tuple[str, int, Decimal, int, int, int]]:
    """Строки сводки (лист 4) по полю key: COUNTIF, ROUND(AVERAGEIF;1), MAX, оранжевые, красные."""
    names: list[str] = []
    for r in items:
        if getattr(r, key) not in names:
            names.append(getattr(r, key))
    out = []
    for name in names:
        group = [r for r in items if getattr(r, key) == name]
        scores = [r.score for r in group]
        out.append(
            (
                name,
                len(group),
                _round1(Decimal(sum(scores)) / len(scores)),
                max(scores),
                sum(r.zone[:3] == "Ора" for r in group),
                sum(r.zone[:3] == "Кра" for r in group),
            )
        )
    return out


def zone_counts(items: list[SynthRisk], theme: BookTheme | None = None) -> dict[str, int]:
    return {name: sum(r.zone == name for r in items) for name in (theme or THEME_MC).zone_names}


def _registry(ws: Any, items: list[SynthRisk], opts: BookOptions) -> None:
    ws.append(["Реестр рисков (синтетика)"])
    ws.append(list(REGISTRY_HEADER))
    for i, r in enumerate(items):
        row = 3 + i
        if opts.cached:
            n: Any = opts.bad_cache.get((r.code, "N"), r.priority)
            o: Any = opts.bad_cache.get((r.code, "O"), r.score)
            p: Any = opts.bad_cache.get((r.code, "P"), r.zone)
        else:
            n = f"=M{row}&L{row}"
            o = f"=L{row}*MATCH(M{row},'{STRATEGY}'!$B$3:$F$3,0)"
            p = (
                f"=IFERROR(INDEX('{STRATEGY}'!$B$19:$B$43,MATCH(N{row},"
                f"'{STRATEGY}'!$A$19:$A$43,0)),\"проверить код\")"
            )
        ws.append(
            [
                r.code,
                r.source,
                r.category,
                r.name,
                r.scenario,
                r.legal_basis,
                *("ДА" if c in r.consequences else None for c in TYPE_CODES),
                r.level,
                r.prob,
                n,
                o,
                p,
                r.measures,
                r.owner,
                r.control,
                r.oversight,
                r.kri,
                r.links,
                opts.origin,
                STATUS,
            ]
        )


def _summary(ws: Any, items: list[SynthRisk], theme: BookTheme) -> None:
    ws.append(["Сводка реестра рисков"])
    ws.append([])
    head = ["Число рисков", "Средний балл", "Макс. балл", "Оранжевая зона", "Красная зона"]
    ws.append(["Категория", *head])
    cats = summary_rows(items, "category")
    for name, cnt, avg, mx, orange, red in cats:
        ws.append([name, cnt, float(avg), mx, orange, red])
    ws.append(
        [
            "ИТОГО",
            sum(c[1] for c in cats),
            None,
            None,
            sum(c[4] for c in cats),
            sum(c[5] for c in cats),
        ]
    )
    ws.append([])
    ws.append(["По источникам риска"])
    ws.append(["Источник риска", *head])
    for name, cnt, avg, mx, orange, red in summary_rows(items, "source"):
        ws.append([name, cnt, float(avg), mx, orange, red])
    ws.append([])
    ws.append(["По зонам"])
    ws.append(["Зона", "Число рисков"])
    for name, cnt in zone_counts(items, theme).items():
        ws.append([name, cnt])


# лист 0 шаблона: попадает в паспорт методики контура, поэтому без слов о демо-данных
_BLANK_ABOUT = (
    ("Назначение", "Реестр рисков контура: оценка, меры предупреждения и показатели"),
    ("Правило", "Приоритет, балл и зона рассчитываются по уровню последствий и вероятности"),
)


_BLANK_OBJECTS = 50  # пустых строк под объекты листа 7 шаблона, до таблицы групп нарушений


def _blank_theme(theme: BookTheme) -> BookTheme:
    """Тема без строк, которые загрузка записала бы в данные контура: реестр, чек-лист,
    юрлица и группы нарушений листа 7, комитет, план и вопросы."""
    return replace(
        theme,
        risks=(),
        about=_BLANK_ABOUT,
        legal_entities=(),
        violation_groups=(),
        checklist=(),
        committee=(),
        committee_empty=(),
        plan=(),
        questions=(),
    )


# ширина столбцов листов 0–10 (демо-книга и шаблон)
_WIDTHS: tuple[tuple[int, ...], ...] = (
    (22, 90),
    (34, 44, 44, 40, 40, 44),
    (44, 40, 32, 30, 10, 10),
    (9, 22, 24, 34, 44, 32, 8, 8, 8, 8, 8, 20, 20, 13, 8, 28, 44, 28, 28, 28, 36, 26, 26, 12),
    (34, 12, 12, 12, 14, 12),
    (22, 32, 9, 20, 32, 26, 20),
    (6, 9, 14, 24, 26, 38, 18, 32, 26, 20),
    (30, 24, 16, 16, 13, 13, 13, 13),
    (12, 14, 16, 38, 28, 30, 13, 32, 14, 38, 14, 28, 14),
    (6, 44, 30, 24, 34, 16),
    (6, 44, 36, 32),
)
# первая ячейка строк-шапок
_HEADS = frozenset(
    ("Раздел", "Уровень последствий", "Код", "Последствия ↓ / Вероятность →", "Зона", "ID",
     "Категория", "Источник риска", "Источник", "№", "Объект (юрлицо)", "Группа нарушений",
     "ID записи")
)  # fmt: skip


def _style(wb: Workbook) -> None:
    """Оформление демо-книги и шаблона, значения не меняются: шапки — как в выгрузках,
    ширина столбцов, перенос текста (стиль столбца — и для пустых строк, которые заполнят
    вручную), закреплённая шапка реестра. Строка из одной ячейки — заголовок или пояснение:
    без рамки и переноса."""
    wrap = Alignment(vertical="top", wrap_text=True)
    for ws, widths in zip(wb.worksheets, _WIDTHS, strict=True):
        for i, width in enumerate(widths, 1):
            column = ws.column_dimensions[get_column_letter(i)]
            column.width, column.font, column.alignment = width, _FONT, wrap
        span = 0  # столбцов в текущей таблице — по её шапке
        for row in ws.iter_rows():
            filled = [c for c in row if c.value is not None]
            if len(filled) < 2:
                for cell in filled:
                    cell.font = _BOLD if cell.row == 1 else _FONT
                    cell.alignment = Alignment(vertical="top")
            elif row[0].value in _HEADS:
                span = filled[-1].column
                for cell in row[:span]:
                    _style_head(cell)
            else:
                for cell in row[:span]:
                    cell.font, cell.border, cell.alignment = _FONT, _BORDER, wrap
    wb.worksheets[3].freeze_panes = "A3"


def build_book(opts: BookOptions | None = None) -> bytes:
    opts = opts or BookOptions()
    theme = _blank_theme(opts.theme) if opts.blank else opts.theme
    items = opts.items if opts.items is not None else risks(opts.levels, theme)
    items = [replace(r, zones=theme.zone_names) for r in items]  # P и сводка — по зонам темы
    if opts.demo:
        items = _demo_names(items, theme)
    wb = Workbook()
    sheets = [wb.active] + [wb.create_sheet() for _ in SHEET_TITLES[1:]]
    for ws, title in zip(sheets, SHEET_TITLES, strict=True):
        ws.title = title
    s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10 = sheets

    s0.append(["Система управления рисками (синтетика)"])
    s0.append(["Раздел", "Содержание"])
    for section, text in theme.about:
        s0.append([section, text])

    s1.append(["Карта определения риска (синтетика)"])
    s1.append(["Уровень последствий — по наибольшему типу"])
    s1.append(["Оценивается по наибольшему последствию"])
    s1.append(["Уровень последствий", *theme.type_names])
    for lvl, name in enumerate(theme.levels, start=1):
        oper, safety, legal, reputation = (
            theme.criteria[lvl - 1]
            if opts.demo
            else (
                f"Операционный критерий {lvl}",
                f"Критерий безопасности {lvl}",
                f"Надзорный критерий {lvl}",
                f"Репутационный критерий {lvl}",
            )
        )
        s1.append([name, oper, theme.fin_criteria[lvl - 1], safety, legal, reputation])
    s1.append([])
    s1.append(["Шкала вероятности (A → E)"])
    s1.append(["Код", "Определение", "Как применять"])
    for p, texts in zip(PROBS, theme.probability, strict=True):
        s1.append([p, *(texts if opts.demo else (f"Определение {p}", f"Правило {p}"))])

    s2.append(["Матрица приоритета (синтетика)"])
    s2.append([])
    s2.append(["Последствия ↓ / Вероятность →", *PROBS])
    for lvl in range(1, 6):
        name = theme.levels[lvl - 1]
        s2.append([name if opts.demo else name[:14], *(f"{p}{lvl}" for p in PROBS)])
    s2.append([])
    s2.append(["Стратегии по зонам"])
    s2.append(["Зона", "Стратегия", "Что делает владелец риска", "Периодичность отчёта"])
    for z in theme.zones:
        s2.append(list(z))
    s2.append([])
    s2.append(["Справочник код → зона"])
    s2.append(["Код", "Зона"])  # строка 18; карта — строки 19–43 (как в формулах P)
    zone_map = theme.zone_map
    for lvl in range(1, 6):
        for p in PROBS:
            s2.append([f"{p}{lvl}", zone_map[f"{p}{lvl}"]])

    _registry(s3, items, opts)
    _summary(s4, items, theme)

    s5.append(["Критерии и нормо-сроки реагирования"])
    s5.append(["Источник", "Триггер (что произошло)", "Грейд", "Нормо-срок реакции",
               "Кто реагирует", "Действие по регламенту", "Куда фиксируется"])  # fmt: skip
    for rule in theme.rules:
        s5.append(list(rule))

    s6.append(["Объектовый чек-лист (синтетика)"])
    s6.append(["Грейд A — устранение ≤ 3 р.д."])
    s6.append(["№", "Грейд", "Нормо-срок", "Область", "Группа нарушений", "Нарушение",
               "Категория", "Нормативная база (кратко)", "Примечание об актуализации",
               "Связанный риск (реестр)"])  # fmt: skip
    for n, g, term, area, grp, viol, cat, basis, refs in theme.checklist:
        s6.append([n, g, term, area, grp, viol, cat, basis, None, refs])

    s7.append(["KRI по объектам — нарушения чек-листа"])
    s7.append(["Балл группы = 10 − (число нарушений × коэффициент / 3)"])
    s7.append([])
    s7.append(["Объект (юрлицо)", "Управляющий", "Площадь МОП, м² [уточнить]", "Коэффициент",
               "Итог — М1", "Итог — М2", "Итог — М3", "Средний"])  # fmt: skip
    for name in theme.legal_entities:
        s7.append([name, theme.object_manager, None, 1, 10, 10, 10, 10])
    if opts.blank:  # место для объектов: таблица читается до первой пустой строки
        for _ in range(_BLANK_OBJECTS):
            s7.append([])
    s7.append([])
    s7.append([*theme.legal_entities[:1]])
    s7.append(["Группа нарушений", "Нарушений — М1", "Нарушений — М2", "Нарушений — М3",
               None, "Балл — М1", "Балл — М2", "Балл — М3"])  # fmt: skip
    for g in theme.violation_groups:
        s7.append([g, 0, 0, 0, None, 10, 10, 10])
    if theme.violation_groups:
        s7.append(["Итог объекта", None, None, None, None, 10, 10, 10])

    s8.append(["Реестр рисков и протокол комитета"])
    s8.append(["ID записи", "Риск (ID реестра)", "Дата регистрации", "Риск / событие",
               "Объект (юрлицо)", "Владелец риска", "Приоритет", "Зона / стратегия", "Статус",
               "Превентивные меры / план", "Срок", "Результат за месяц",
               "Эскалация (да/нет)"])  # fmt: skip
    committee = enumerate(theme.committee, start=3)
    for row, (code, risk, event, le, prio, status, plan, due) in committee:
        s8.append([code, risk, theme.committee_registered, event, le, theme.committee_owner, prio,
                   f"=IFERROR(INDEX('{STRATEGY}'!$B$19:$B$43,MATCH(G{row},"
                   f"'{STRATEGY}'!$A$19:$A$43,0)),\"\")", status, plan, due, None,
                   None])  # fmt: skip
    for code in theme.committee_empty:
        s8.append([code, None, None, None, None, None, None, '=""', None, None])

    s9.append(["План разработки недостающих документов"])
    s9.append(["№", "Документ / инструмент", "Назначение", "Закрывает риски",
               "Ответственный за разработку", "Приоритет"])  # fmt: skip
    for doc in theme.plan:
        s9.append(list(doc))

    s10.append(["Открытые вопросы к заказчику"])
    s10.append(["№", "Вопрос", "Зачем нужен ответ", "Кому адресован"])
    for q in theme.questions:
        s10.append(list(q))

    if opts.demo:
        for ws in wb.worksheets:
            for row in ws.iter_rows():
                for cell in row:
                    if isinstance(cell.value, str):
                        cell.value = demo_clean(cell.value, theme)
        _style(wb)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# демо: точные замены значений ячеек; затем — вычёркивание пометок и «(синтетика)»
_DEMO_EXACT = {
    "Тестовая книга той же структуры": "Матрица рисков управляющей компании",
    "Три вымышленных юрлица [уточнить]": "Три юридических лица управляющей компании",
    "Данные вымышлены": "Данные демонстрационные",
    LEGAL_ENTITIES[0]: "ООО «Демо Сервис»",
    LEGAL_ENTITIES[1]: "ООО «Демо Сервис Плюс»",
    LEGAL_ENTITIES[2]: "ООО «Демо Сервис Юг»",
    "Объект Альфа [юрлицо уточнить]": "ООО «Демо Сервис»",
    "Вымышленный сценарий для теста": "Нарушение штатной работы дома и обращения собственников",
    "Вымышленный стандарт СТ-01": "Правила содержания общего имущества",
    "Вымышленный надзор": "Жилищная инспекция",
}
_DEMO_NOTES = re.compile(r"\s*(\[[^\]]*\]|\([^)]*(врио|синтетика)[^)]*\))")

# демо: названия рисков УК вместо повторов RISKS по кругу (risk_set); k-е повторение названия —
# k-й вариант, в теме исходного риска (категория, источник, меры и KRI не меняются)
DEMO_RISK_NAMES: dict[str, tuple[str, ...]] = {
    "Отказ насосной станции": (
        "Отказ насосной станции",
        "Выход из строя повысительных насосов холодной воды",
        "Отказ дренажного насоса в подвале",
        "Остановка циркуляционного насоса горячей воды",
        "Срыв договора обслуживания насосного оборудования",
    ),
    "Рост дебиторской задолженности": (
        "Рост дебиторской задолженности",
        "Ошибки в начислении платы за содержание",
        "Сбой выгрузки платёжных документов",
        "Задолженность собственников нежилых помещений",
        "Просрочка оплаты по договорам аренды общего имущества",
    ),
    "Предписание по лифтам": (
        "Предписание по лифтам",
        "Остановка лифта по итогам освидетельствования",
        "Просрочка периодического освидетельствования лифтов",
        "Предписание по диспетчеризации лифтов",
        "Штраф за нарушение правил эксплуатации лифтов",
    ),
    "Перебои уборки": (
        "Перебои уборки",
        "Несвоевременная уборка снега и наледи",
        "Срыв графика вывоза мусора",
        "Низкое качество уборки мест общего пользования",
        "Нехватка дворников у подрядчика",
    ),
    "Авария теплового узла": (
        "Авария теплового узла",
        "Порыв трубопровода отопления",
        "Размораживание системы отопления",
        "Недогрев теплоносителя в отопительный сезон",
        "Затопление подвала при аварии на сетях",
    ),
    "Негатив в чатах дома": (
        "Негатив в чатах дома",
        "Негативные отзывы на внешних площадках",
        "Публикации в СМИ о работе управляющей компании",
        "Конфликт с советом дома",
        "Некорректные ответы сотрудников в чатах",
    ),
    "Срыв сроков ответа на обращения": (
        "Срыв сроков ответа на обращения",
        "Сбой системы учёта обращений",
        "Просрочка выполнения заявок собственников",
        "Жалобы собственников в жилищную инспекцию",
        "Потеря обращений при смене диспетчеров",
    ),
    "Нарушение пожарных норм": (
        "Нарушение пожарных норм",
        "Захламление путей эвакуации",
        "Неисправность пожарной сигнализации",
        "Предписание пожарного надзора",
        "Неготовность персонала к эвакуации жильцов",
    ),
    "Доначисление налогов": (
        "Доначисление налогов",
        "Ошибки в расчёте НДС по услугам",
        "Штрафы за несвоевременную отчётность",
        "Блокировка расчётного счёта",
        "Сбой электронной сдачи отчётности",
    ),
    "Травма подрядчика": (
        "Травма подрядчика",
        "Допуск подрядчика без обучения охране труда",
        "Падение при работах на высоте",
        "Работы подрядчика без наряда-допуска",
        "Поражение током при ремонте электросетей",
    ),
    "Отказ от оплаты услуг": (
        "Отказ от оплаты услуг",
        "Оспаривание тарифа на содержание",
        "Отказ от оплаты охраны и видеонаблюдения",
        "Отказ от оплаты по решению общего собрания",
        "Иски собственников о перерасчёте платы",
    ),
    "Неисправность ограждений": (
        "Неисправность ограждений",
        "Падение снега и наледи с кровли",
        "Протечка кровли",
        "Открытый доступ на кровлю и чердак",
        "Обрушение козырька подъезда",
    ),
}


THEME_MC = BookTheme(
    risks=RISKS,
    demo_names=DEMO_RISK_NAMES,
    type_names=TYPE_NAMES,
    levels=LEVELS,
    fin_criteria=FIN_CRITERIA,
    criteria=CRITERIA,
    probability=PROBABILITY,
    zones=ZONES,
    legal_entities=LEGAL_ENTITIES,
    violation_groups=VIOLATION_GROUPS,
    rules=RULES,
    checklist=CHECKLIST,
    committee=COMMITTEE,
    committee_empty=COMMITTEE_EMPTY,
    committee_owner=POSITION_CHIEF_ENGINEER,
    committee_registered="[уточнить]",
    plan=PLAN,
    questions=QUESTIONS,
    about=(
        ("Назначение", "Тестовая книга той же структуры"),
        ("Периметр", "Три вымышленных юрлица [уточнить]"),
        ("Правило", "Данные вымышлены"),
    ),
    object_manager="Управляющий объекта",
    demo_exact=_DEMO_EXACT,
)


def _demo_names(items: list[SynthRisk], theme: BookTheme) -> list[SynthRisk]:
    """Демо: разные названия рисков (до 5 повторов каждого названия RISKS — до 60 рисков);
    названия без вариантов в теме — как есть."""
    seen: Counter[str] = Counter()
    out = []
    for r in items:
        names = theme.demo_names.get(r.name, (r.name,))
        out.append(replace(r, name=names[seen[r.name]]))
        seen[r.name] += 1
    return out


def demo_clean(value: Any, theme: BookTheme = THEME_MC) -> Any:
    """Значение ячейки демо-книги: без тестовых маркеров и пометок «[уточнить]» и т. п."""
    if not isinstance(value, str) or value.startswith("="):
        return value
    text = theme.demo_exact.get(value, value)
    return _DEMO_NOTES.sub("", text).strip() or None


def read_summary(data: bytes) -> dict[str, Any]:
    """Лист 4 «Сводка» книги: строки по категориям, источникам и зонам (по шапкам)."""
    from openpyxl import load_workbook

    ws = load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[4]
    sections = {"Категория": "category", "Источник риска": "source", "Зона": "zone"}
    out: dict[str, Any] = {"category": {}, "source": {}, "zone": {}}
    section: str | None = None
    for row in ws.iter_rows(values_only=True):
        head = row[0] if row else None
        if head in sections:
            section = sections[head]
        elif head is None or head == "ИТОГО" or str(head).startswith("По "):
            section = None
        elif section == "zone":
            out["zone"][zone_code_by_name(str(head))] = row[1]
        elif section:
            out[section][head] = (row[1], float(row[2]), row[3], row[4], row[5])
    return out
