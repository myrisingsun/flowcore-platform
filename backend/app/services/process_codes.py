"""Индекс процесса — «Код по карте БП» (спринт 34, ADR-24): чистые функции без I/O.

Код по схеме — буква, буква с цифрой и сегменты «.N»: «А», «А1», «А.1.2». Процесс в типе
(родитель уровня 1) получает первую свободную букву алфавита без Ё, Й, Ъ, Ы, Ь, затем букву
с цифрой (А1, Б1 … Я1, А2 …), если в контуре есть коды по схеме; подпроцесс — «префикс.N»,
где префикс — код родителя по схеме, иначе общий префикс кодов детей, N — после наибольшего
занятого «префикс.N» в любом месте кода по контуру. Нестандартные исторические коды
(«Ш / Щ», «Д.2–Д.6», «вид бизнеса», «—») не ломаются: их буквы и «префикс.N» считаются
занятыми, сами коды на уникальность не проверяются. Подсказка длиннее MAP_CODE_MAX_LENGTH
(столбец processes.map_code — String(100)) не подставляется.
"""

import re
from collections.abc import Iterable
from itertools import chain, count

LETTERS = "АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЭЮЯ"
MAP_CODE_MAX_LENGTH = 100  # processes.map_code String(100), ProcessFieldsIn.map_code

_INDEX_RE = re.compile(r"[А-Я](?:[1-9][0-9]*)?(?:\.[1-9][0-9]*)*")
# отдельная заглавная буква (с цифрами без точки) — не внутри слова или числа
_HEAD_RE = re.compile(r"(?<!\w)([А-ЯЁ][0-9]*)(?!\w)")


def is_index(code: str | None) -> bool:
    """Код по схеме: «А», «А1», «А.1», «А.1.2»; не «Д.9*», «Ш / Щ», «вид бизнеса», «А.01»."""
    return code is not None and _INDEX_RE.fullmatch(code.strip()) is not None


def used_heads(codes: Iterable[str | None]) -> set[str]:
    """Занятые буквы: каждая отдельная заглавная буква кода с цифрами после неё («Ш / Щ» —
    Ш и Щ, «Д.2–Д.6» — Д, «А1.2» — А1)."""
    return {m for code in codes if code for m in _HEAD_RE.findall(code)}


def next_head(codes: Iterable[str | None]) -> str:
    """Первая свободная буква LETTERS, затем первая свободная из А1, Б1 … Я1, А2, Б2 …"""
    used = used_heads(codes)
    for suffix in chain([""], map(str, count(1))):
        for letter in LETTERS:
            if letter + suffix not in used:
                return letter + suffix
    raise AssertionError("unreachable")  # pragma: no cover — count() бесконечен


def child_prefix(parent_code: str | None, children_codes: Iterable[str | None]) -> str | None:
    """Префикс кода подпроцесса: код родителя по схеме; иначе общий префикс (всё до последнего
    «.N») кодов детей по схеме с сегментом «.N»; разные префиксы или таких детей нет — None."""
    if parent_code is not None and is_index(parent_code):
        return parent_code.strip()
    prefixes = {
        code.strip().rsplit(".", 1)[0]
        for code in children_codes
        if code is not None and is_index(code) and "." in code
    }
    return prefixes.pop() if len(prefixes) == 1 else None


def next_child(prefix: str, contour_codes: Iterable[str | None]) -> str:
    """«префикс.N»: N — после наибольшего занятого «префикс.N» в любом месте кодов контура,
    префикс — не продолжение слова или кода («Д.9*» — 9, «Д.1.1» — 1, «Д.2–Д.6» — 6,
    «Ч / Ц.4» — Ц.4; «БА.1» префикс «А» не занимает)."""
    pattern = re.compile(rf"(?<![\w.]){re.escape(prefix)}\.([0-9]+)(?![0-9])")
    taken = (int(m.group(1)) for code in contour_codes if code for m in pattern.finditer(code))
    return f"{prefix}.{max(taken, default=0) + 1}"


def suggest_code(
    parent_depth: int | None,
    parent_code: str | None,
    children_codes: Iterable[str | None],
    contour_codes: Iterable[str | None],
) -> str | None:
    """Код нового процесса: без родителя (новый тип) — None; родитель — тип (уровень 1) —
    свободная буква, если в контуре есть коды по схеме (иначе None, как в УК); глубже —
    следующий «префикс.N», если префикс определяется, иначе None (код — вручную). Код длиннее
    MAP_CODE_MAX_LENGTH — None (не помещается в столбец)."""
    if parent_depth is None:
        return None
    codes = list(contour_codes)
    if parent_depth == 1:
        code = next_head(codes) if any(is_index(c) for c in codes) else None
    else:
        prefix = child_prefix(parent_code, children_codes)
        code = next_child(prefix, codes) if prefix is not None else None
    return code if code is not None and len(code) <= MAP_CODE_MAX_LENGTH else None
