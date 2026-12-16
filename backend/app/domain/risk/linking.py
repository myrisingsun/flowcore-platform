"""Увязка рисков с оргструктурой и процессами (спринт 19): сопоставление текста владельца,
контроля и «кто реагирует» с должностями, кандидаты для досопоставления, действующее
назначение, подсчёт ссылок колонки V. Чистые функции без I/O.

ФИО здесь не обрабатываются: на вход приходят тексты колонок книги без скобок и названия
должностей; назначения — только даты."""

import hashlib
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from difflib import SequenceMatcher

from app.domain.risk.text import _PROC_MC_RE, _VND_RE, split_semicolon, strip_notes

# сопоставлено с «внешней ролью» (не должность из оргструктуры, например, сотрудник управляющей
# организации вне штата)
EXTERNAL = "__external__"
CANDIDATES_MAX = 5
CANDIDATE_MIN_SCORE = 0.5
_PUNCT_RE = re.compile(r"[«»\"'“”„.,:;!?]+")
_WS_RE = re.compile(r"\s+")
_WORD_RE = re.compile(r"[a-zа-я0-9]+")
_STEM = 5  # сравнение слов по началу: «главного инженера» ~ «главный инженер»
# служебные слова не участвуют в аббревиатуре и сравнении по словам
_STOP = frozenset({"по", "и", "в", "на", "с", "для", "за", "от", "к", "о", "об"})
_ABBR_RE = re.compile(r"^[А-ЯЁA-Z]{2,6}$")
# ключ досопоставления текста с ФИО хранится хэшем (текст с ФИО не пишется в БД)
HASH_PREFIX = "sha256:"
GROUP_ID_LEN = 16


def match_key(text: str | None) -> str:
    """Ключ сопоставления: без скобок и пометок, без регистра, «ё» = «е», без кавычек
    и знаков препинания, пробелы схлопнуты."""
    low = strip_notes(text).lower().replace("ё", "е")
    return _WS_RE.sub(" ", _PUNCT_RE.sub(" ", low)).strip()


def text_hash(key: str) -> str:
    """SHA-256 ключа сопоставления (hex)."""
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def group_id(key: str) -> str:
    """Идентификатор группы отчёта досопоставления: укороченный хэш ключа текста (сам
    текст в выдаче может быть маскирован)."""
    return text_hash(key)[:GROUP_ID_LEN]


def alias_norm(key: str, has_person_name: bool) -> str:
    """Ключ записи журнала досопоставления: текст без ФИО — сам ключ, с ФИО — хэш."""
    return HASH_PREFIX + text_hash(key) if has_person_name else key


def alias_group_id(text_norm: str) -> str:
    """Идентификатор группы по ключу записи журнала (ключ или хэш)."""
    if text_norm.startswith(HASH_PREFIX):
        return text_norm[len(HASH_PREFIX) :][:GROUP_ID_LEN]
    return group_id(text_norm)


def lookup_alias[V](aliases: Mapping[str, V], key: str) -> V | None:
    """Значение журнала досопоставления по ключу текста (или по его хэшу)."""
    if key in aliases:
        return aliases[key]
    return aliases.get(HASH_PREFIX + text_hash(key))


def is_active(started_on: date | None, ended_on: date | None, on: date) -> bool:
    """Назначение действует на дату: начато не позже и не окончено раньше."""
    return (started_on is None or started_on <= on) and (ended_on is None or ended_on >= on)


@dataclass(frozen=True)
class PositionName:
    key: str
    name: str


@dataclass
class Resolver:
    """Сопоставление текста с должностью: сначала журнал досопоставления (aliases:
    ключ текста -> ключ должности или EXTERNAL), затем точное название должности, если
    оно однозначно. Несколько должностей с тем же названием — неоднозначно."""

    positions: Sequence[PositionName]
    aliases: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._by_name: dict[str, list[str]] = {}
        for p in self.positions:
            keys = self._by_name.setdefault(match_key(p.name), [])
            if p.key not in keys:
                keys.append(p.key)
        # одни и те же тексты владельцев и контроля повторяются у сотен рисков
        self._resolved: dict[str | None, str | None] = {}

    def resolve(self, text: str | None) -> str | None:
        """Ключ должности, EXTERNAL или None (не сопоставлено / неоднозначно)."""
        if text not in self._resolved:
            self._resolved[text] = self._resolve(text)
        return self._resolved[text]

    def _resolve(self, text: str | None) -> str | None:
        key = match_key(text)
        if not key:
            return None
        alias = lookup_alias(self.aliases, key)
        if alias is not None:
            return alias
        keys = self._by_name.get(key, [])
        return keys[0] if len(keys) == 1 else None

    def same_name(self, text: str | None) -> list[str]:
        """Должности с тем же названием (больше одной — неоднозначно)."""
        return list(self._by_name.get(match_key(text), []))


def _stems(key: str) -> set[str]:
    return {w[:_STEM] for w in _WORD_RE.findall(key) if w not in _STOP}


def _initials(name: str) -> str:
    return "".join(w[0] for w in _WORD_RE.findall(match_key(name)) if w not in _STOP).upper()


def similarity(text: str, name: str) -> float:
    """Похожесть текста на название должности 0…1: совпадение строк, слов (по началу)
    или аббревиатуры («ГД» — «Генеральный директор»)."""
    a, b = match_key(text), match_key(name)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    ratio = SequenceMatcher(None, a, b).ratio()
    sa, sb = _stems(a), _stems(b)
    words = len(sa & sb) / len(sa | sb) if sa and sb else 0.0
    if sa and sa <= sb:  # все слова текста есть в названии («инженер» — «главный инженер»)
        words = max(words, 0.6 + 0.3 * len(sa) / len(sb))
    abbr = 0.0
    raw = strip_notes(text).replace(".", "").strip()
    if _ABBR_RE.match(raw) and raw.upper().replace("Ё", "Е") == _initials(name).replace("Ё", "Е"):
        abbr = 0.95
    return round(max(ratio, words, abbr), 3)


def candidates(
    text: str, positions: Iterable[PositionName], limit: int = CANDIDATES_MAX
) -> list[tuple[PositionName, float]]:
    """Предложения должностей для текста: по убыванию похожести (не ниже порога)."""
    scored = [(p, similarity(text, p.name)) for p in positions]
    scored = [(p, s) for p, s in scored if s >= CANDIDATE_MIN_SCORE]
    scored.sort(key=lambda x: (-x[1], x[0].name, x[0].key))
    return scored[:limit]


def unmatched_parts(
    text: str | None, resolver: Resolver, linked: Iterable[str | None]
) -> list[str]:
    """Части текста (через «;»), не сопоставленные с должностью. Если у записи больше
    выбранных вручную должностей, чем объясняет текст, несопоставленные части считаются
    закрытыми ручным выбором."""
    parts = split_semicolon(text)
    resolved = [resolver.resolve(p) for p in parts]
    open_parts = [strip_notes(p) for p, r in zip(parts, resolved, strict=True) if r is None]
    if not open_parts:
        return []
    explained = {r for r in resolved if r is not None}
    extra = {k for k in linked if k} - explained
    return [] if len(extra) >= len(open_parts) else [p for p in open_parts if p]


def resolved_keys(text: str | None, resolver: Resolver) -> list[str]:
    """Ключи должностей частей текста по порядку, без повторов и внешних ролей."""
    out: list[str] = []
    for part in split_semicolon(text):
        key = resolver.resolve(part)
        if key is not None and key != EXTERNAL and key not in out:
            out.append(key)
    return out


@dataclass(frozen=True)
class LinkMentions:
    """Упоминания кодов в колонке V: регламенты (ВНД) и процессы «УК N.N.N»."""

    vnd: int
    processes: int


def link_mentions(text: str | None) -> LinkMentions:
    """Число упоминаний (с повторами) ссылок на ВНД и процессы в тексте колонки V."""
    raw = text or ""
    return LinkMentions(
        vnd=len(_VND_RE.findall(raw)),
        processes=len(_PROC_MC_RE.findall(_VND_RE.sub(" ", raw))),
    )


def descends(number: str, ancestor: str) -> bool:
    """Номер процесса — сам ancestor или его подпроцесс («2.2.4» в «2.2» и «2»)."""
    return number == ancestor or number.startswith(ancestor + ".")
