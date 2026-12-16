"""Зрелость процессов: шкалы (CMMI 0–5, ИТ 1–5) и агрегаты для паутинки (чистые функции).

Определения (спринт 11):
- Текущая оценка процесса — последняя по времени; неоценённый процесс — без текущей оценки.
- Поддерево S(X) процесса X — сам X и все процессы перечня, номер которых начинается с «X.»
  (по номеру, а не по цепочке parent: пропуск промежуточного уровня не теряет потомков).
- Значение оси A: avg = сумма текущих уровней оценённых процессов S(A) / их число, округление
  до 0,01 по ROUND_HALF_UP; все процессы поддерева равноправны (сама ось — тоже, если оценена).
  Неоценённые в среднее не входят; нет ни одной оценки — avg = null.
  assessed / total — число оценённых / всего процессов в S(A).
- Итог (overall) — то же по области паутинки: объединение S(A) по всем осям плюс сам parent
  (при проваливании), каждый процесс — один раз.
- ИТ-зрелость (спринт 12) считается теми же функциями по текущим оценкам автоматизации;
  шкала 1–5 и зоны 1–2 low / 3–4 ok / 5 high — по методологии заказчика (IT_METHODOLOGY).
"""

from collections import Counter
from collections.abc import Hashable, Iterable, Mapping
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

LEVELS: dict[int, str] = {
    0: "Не выполняется",
    1: "Начальный",
    2: "Повторяемый",
    3: "Определённый",
    4: "Управляемый",
    5: "Оптимизируемый",
}
MIN_LEVEL = 0
MAX_LEVEL = 5


@dataclass(frozen=True)
class ItLevel:
    """Уровень автоматизации по методологии заказчика (тексты слайда — дословно)."""

    name: str
    zone: str  # low | ok | high
    description: str  # «Описание»
    systems: str  # «Наличие систем»
    business_fit: str  # «Соответствие потребностям бизнеса»
    process_fit: str  # «Соответствие бизнес-процессам»
    integration: str  # «Интеграция между приложениями»


@dataclass(frozen=True)
class ItZone:
    name: str
    text: str


@dataclass(frozen=True)
class ItMethodology:
    intro: str
    levels: dict[int, ItLevel]
    zones: dict[str, ItZone]


# ИТ-зрелость: «Методология оценки зрелости» заказчика, уровни автоматизации процесса 1–5
IT_METHODOLOGY = ItMethodology(
    intro=(
        "Оценка уровня автоматизации и целевого состояния формировалась экспертно на основе "
        "характеристик автоматизации, покрытия потребностей бизнеса, соответствия "
        "информационных систем и процессов друг другу и уровню интеграции информационных систем."
    ),
    levels={
        1: ItLevel(
            name="Начальный",
            zone="low",
            description=(
                "Автоматизация исключительно с использованием стандартных наборов программ "
                "(Office, почтовый клиент, файловое хранилище)."
            ),
            systems="Работа ведется вручную",
            business_fit="Необходимо внедрение новых инструментов",
            process_fit="Нет",
            integration="Нет",
        ),
        2: ItLevel(
            name="Ограниченный",
            zone="low",
            description=(
                "Низкий уровень автоматизации с ограниченной функциональностью, характеризуется "
                "значительными потерями трудозатрат персонала."
            ),
            systems=(
                "Работа ведется вручную или в нескольких независимых инструментах с низким "
                "уровнем контроля"
            ),
            business_fit="Требуются значительные усовершенствования",
            process_fit="Низкое",
            integration="Низкая",
        ),
        3: ItLevel(
            name="Средний",
            zone="ok",
            description=(
                "Базовый уровень автоматизации, средний по индустрии, дающий возможности "
                "дальнейшего развития и расширения функций"
            ),
            systems=(
                "Кластерная автоматизация либо единый инструмент автоматизации, нет покрытия "
                "всех процессов"
            ),
            business_fit="Необходимы некоторые улучшения",
            process_fit="Среднее",
            integration="Средняя",
        ),
        4: ItLevel(
            name="Расширенный",
            zone="ok",
            description=(
                "Расширенный уровень автоматизации ИТ-решениями. "
                "Уровень современной, конкурентоспособной организации"
            ),
            systems=(
                "Автоматизирован сквозной процесс в соответствии с внутренней нормативной "
                "документацией"
            ),
            business_fit="Отвечает большинству требований",
            process_fit="Высокое",
            integration="Высокая",
        ),
        5: ItLevel(
            name="Высокий",
            zone="high",
            description=(
                "Передовые цифровые решения лидеров отрасли. "
                "Требует дополнительных расходов, рекомендуется применять выборочно по "
                "областям дающим значительные конкурентные преимущества"
            ),
            systems="Полная интеграция людей, процессов и технологий",
            business_fit="Открывает новые бизнес возможности",
            process_fit="Очень высокое",
            integration="Очень высокая",
        ),
    },
    zones={
        "low": ItZone(
            name="Недостаточно",
            text=(
                "На начальных уровнях эффективность труда сотрудников бизнеса и ИТ невысока, "
                "снижена отдача от инвестиций в автоматизацию и развитие процессов"
            ),
        ),
        "ok": ItZone(
            name="Эффективно",
            text=(
                "Рекомендуемые целевые уровни для большинства процессов. На них возможна "
                "максимальная отдача от автоматизации и процессов, для производства и "
                "коммерции — 4"
            ),
        ),
        "high": ItZone(
            name="Избыточно",
            text="Требует системного преобразования и значительных инвестиций и редко оправдан",
        ),
    },
)
IT_LEVELS: dict[int, str] = {k: v.name for k, v in IT_METHODOLOGY.levels.items()}
IT_MIN_LEVEL = 1
IT_MAX_LEVEL = 5
UNASSESSED = "unassessed"
# «1-й уровень» перечня — 1.1, 1.2 … 3.8 (номер из двух частей); 1, 2, 3 — типы процессов
TOP_AXIS_DEPTH = 2
_CENT = Decimal("0.01")


@dataclass(frozen=True)
class Coverage:
    avg: Decimal | None
    assessed: int
    total: int


def in_subtree(number: str, root: str) -> bool:
    return number == root or number.startswith(root + ".")


def subtree(numbers: Iterable[str], root: str) -> list[str]:
    return [n for n in numbers if in_subtree(n, root)]


def coverage(numbers: Iterable[str], levels: Mapping[str, int]) -> Coverage:
    """Среднее текущих уровней оценённых процессов из numbers и покрытие (повторы — один раз)."""
    unique = set(numbers)
    values = [levels[n] for n in unique if n in levels]
    avg = (
        (Decimal(sum(values)) / Decimal(len(values))).quantize(_CENT, rounding=ROUND_HALF_UP)
        if values
        else None
    )
    return Coverage(avg=avg, assessed=len(values), total=len(unique))


def count_items[K: Hashable](
    numbers: Iterable[str], items: Mapping[str, Iterable[K]]
) -> dict[K, int]:
    """Элемент -> число процессов из numbers, у которых он есть (повторы номеров и элементов
    у одного процесса — один раз)."""
    counter: Counter[K] = Counter()
    for n in set(numbers):
        counter.update(set(items.get(n, ())))
    return dict(counter)


def it_zone(level: int) -> str:
    """Зона уровня автоматизации: low | ok | high."""
    return IT_METHODOLOGY.levels[level].zone


def zone_counts(numbers: Iterable[str], levels: Mapping[str, int]) -> dict[str, int]:
    """Распределение процессов из numbers (повторы — один раз) по зонам текущей оценки
    автоматизации: low, ok, high и unassessed — без оценки."""
    out = dict.fromkeys([*IT_METHODOLOGY.zones, UNASSESSED], 0)
    for n in set(numbers):
        out[it_zone(levels[n]) if n in levels else UNASSESSED] += 1
    return out
