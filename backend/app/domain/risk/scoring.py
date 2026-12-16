"""Код приоритета, балл и зона риска — как формулы реестра v3 (FR-M-03, FR-M-06):
N = M&L, O = L × MATCH(M; A..E), P = INDEX(карта; MATCH(N)). Зона берётся только из карты."""

from collections.abc import Mapping

# ранг вероятности по умолчанию (шкала v3); рабочие ранги — из probability_scale версии
DEFAULT_RANKS: Mapping[str, int] = {"A": 1, "B": 2, "C": 3, "D": 4, "E": 5}
# коды зон сервиса в порядке возрастания; названия — из справочника версии
ZONE_ORDER: tuple[str, ...] = ("green", "yellow", "orange", "red")
_ZONE_PREFIX: tuple[tuple[str, str], ...] = (
    ("зел", "green"),
    ("жёл", "yellow"),
    ("жел", "yellow"),
    ("оран", "orange"),
    ("крас", "red"),
)


def priority_code(level: int, probability: str) -> str:
    """«B4»: вероятность и уровень последствий (N = M&L)."""
    return f"{probability.strip().upper()}{level}"


def score(level: int, probability: str, ranks: Mapping[str, int] = DEFAULT_RANKS) -> int:
    """Балл = уровень × ранг вероятности (A=1 … E=5). Неизвестная вероятность — KeyError."""
    return level * ranks[probability.strip().upper()]


def zone_by_map(code: str, zone_map: Mapping[str, str]) -> str | None:
    """Зона по справочнику «код → зона»; нет кода в карте — None («проверить код» в v3)."""
    return zone_map.get(code.strip().upper())


def zone_code_by_name(name: str) -> str | None:
    """Код зоны сервиса по названию из книги («Жёлтая — мониторинг…» -> yellow)."""
    low = name.strip().lower()
    for prefix, code in _ZONE_PREFIX:
        if low.startswith(prefix):
            return code
    return None
