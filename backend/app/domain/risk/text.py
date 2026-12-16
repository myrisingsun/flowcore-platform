"""Разбор текстов книги v3: разбиение ячеек, пометки качества, ссылки на риски, процессы
и регламенты, пороги в рублях. Логика пометок — та же, что у перечня процессов
(services.process_import: «[уточнить» / «[разрыв» / «[расхождение»)."""

import re
from datetime import date, datetime
from decimal import Decimal

# пометка в тексте -> тип флага качества (порядок фиксированный)
_MARKS: tuple[tuple[str, str], ...] = (
    ("[уточнить", "clarify"),
    ("[разрыв", "gap"),
    ("[расхождение", "mismatch"),
)
FLAG_KINDS: tuple[str, ...] = tuple(kind for _, kind in _MARKS)

_SPLIT_RE = re.compile(r"\s*(?:;|\r?\n)+\s*")
_WS_RE = re.compile(r"\s+")
_NOTE_RE = re.compile(r"\s*(?:\([^()]*\)|\[[^\[\]]*\])")
_BRACKET_RE = re.compile(r"\[[^\[\]]*\]")
_PAREN_RE = re.compile(r"\s*\([^()]*\)")
# ФИО (ADR-07): «Фамилия И.О.», «Фамилия И. О.», «И.О. Фамилия» — без учёта регистра
# (у «Фамилия И.О» последняя точка необязательна: strip_notes срезает её в конце текста);
# полные «Имя Отчество» / «Фамилия Имя Отчество» по окончанию отчества.
_L = "А-ЯЁа-яё"
_WORD = rf"[{_L}]{{2,}}(?:-[{_L}]{{2,}})?"
_CAP = r"[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?"
_INITIALS = rf"[{_L}]\.\s?[{_L}]\."
# «Фамилия И.О» без последней точки — только в конце текста или перед «;», «,», «)»
_INITIALS_END = rf"[{_L}]\.\s?[{_L}](?:\.|(?=\s*(?:$|[;,)\]])))"
# сокращения вида «т.д.», «т.е.» и «и.о.» (исполняющий обязанности) — не инициалы
_NOT_INITIALS = frozenset(
    {"тд", "тп", "те", "тк", "тч", "то", "нв", "сг", "гг", "вт", "ио", "пп", "сш", "рф", "ао"}
)
# служебные слова не бывают фамилией перед инициалами («в т.ч.», «и т.д.»)
_NOT_SURNAME = frozenset(
    {"по", "до", "на", "за", "от", "из", "со", "об", "во", "ко", "не", "ни", "то", "их", "его",
     "ее", "её", "или", "при", "для", "без", "под", "над", "про", "через", "так", "как"}
)  # fmt: skip
# отчество: мужские -ович/-евич — в любом регистре; -ич, -ична и женские -овна/-евна/-инична
# (есть в обычных словах: «кирпич», «условна», «типична») — только оба слова с заглавной
_PATR_ANY = rf"[{_L}]{{2,}}(?:ович|евич|ОВИЧ|ЕВИЧ)"
_PATR_CAP = r"[А-ЯЁ][а-яё]{2,}(?:ич|ична|овна|евна|инична)"
_PERSON_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(rf"(?<![{_L}])({_WORD})\s+({_INITIALS_END})", re.I), "after"),
    (re.compile(rf"(?<![{_L}.])({_INITIALS})\s?({_WORD})(?![{_L}])", re.I), "before"),
    (re.compile(rf"(?<![{_L}])(?:{_CAP}\s+)?{_CAP}\s+{_PATR_CAP}(?:\s+{_CAP})?(?![{_L}])"), ""),
    (re.compile(rf"(?<![{_L}])(?:{_WORD}\s+)?{_WORD}\s+{_PATR_ANY}(?:\s+{_CAP})?(?![{_L}])"), ""),
)
PERSON_MASK = "[ФИО скрыто]"
# поля, где в книге v3 бывают ФИО в скобках: хранятся без скобок, пометки — без скобок и ФИО
PERSONAL_FIELDS: frozenset[tuple[str, str]] = frozenset(
    {
        ("risk", "owner"),
        ("risk", "control"),
        ("risk", "oversight"),
        ("committee_record", "owner"),
        ("question", "addressee"),
    }
)
_RISK_RE = re.compile(r"\bR-0*(\d+)\b")
_VND_RE = re.compile(r"\bР-\d+(?:\.\d+)*-\d+[А-Яа-яA-Za-z]?\b")
_PROC_MC_RE = re.compile(r"\bУК\s*(\d+(?:\.\d+)+)\.?(?![\d.])")
_PROC_BARE_RE = re.compile(r"(?<![\w.\-])(\d+(?:\.\d+)+)\.?(?![\w.\-])")
_DATE_LIKE_RE = re.compile(r"^\d{1,2}\.\d{1,2}\.\d{2,4}$")
_LEVEL_RE = re.compile(r"^\s*(\d)\s*[.)]?\s*(.*)$", re.S)
_AMOUNT_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(тыс|млн|млрд)?", re.I)
_UNITS: dict[str, Decimal] = {
    "тыс": Decimal(1_000),
    "млн": Decimal(1_000_000),
    "млрд": Decimal(1_000_000_000),
}
_DATE_RE = re.compile(r"^(\d{1,2})\.(\d{1,2})\.(\d{4})$")
_RATING_BASE_RE = re.compile(r"=\s*(\d+)\s*[−–-]")
_RATING_DIV_RE = re.compile(r"/\s*(\d+)")


def split_semicolon(text: str | None) -> list[str]:
    """Части ячейки через «;» (в т.ч. «; ») и переносы строк; пустые отбрасываются."""
    if not text:
        return []
    return [p.strip(" \t.") for p in _SPLIT_RE.split(text) if p.strip(" \t.")]


def quality_flags(text: str | None) -> list[str]:
    """Типы пометок в тексте: clarify / gap / mismatch (без учёта регистра)."""
    low = (text or "").lower()
    return [kind for mark, kind in _MARKS if mark in low]


def _initials_ok(initials: str) -> bool:
    return re.sub(rf"[^{_L}]", "", initials).lower() not in _NOT_INITIALS


def _person_spans(text: str) -> list[tuple[int, int]]:
    """Отрезки ФИО в тексте (с перекрытием: «Доложил Т.Т. Тестов» — обе формы)."""
    spans: list[tuple[int, int]] = []
    for pattern, form in _PERSON_PATTERNS:
        pos = 0
        while (m := pattern.search(text, pos)) is not None:
            pos = m.start() + 1
            if form == "after" and (
                m.group(1).lower() in _NOT_SURNAME or not _initials_ok(m.group(2))
            ):
                continue
            if form == "before" and not _initials_ok(m.group(1)):
                continue
            spans.append((m.start(), m.end()))
    return spans


def contains_person_name(text: str | None) -> bool:
    """Есть ли в тексте ФИО: «Фамилия И.О.», «И.О. Фамилия» (без учёта регистра), «Имя
    Отчество», «Фамилия Имя Отчество». Названия должностей и органов не срабатывают
    («Главный инженер», «и.о. главного инженера», «Заместитель генерального директора»)."""
    return bool(text) and bool(_person_spans(text or ""))


def mask_person_names(text: str | None) -> str:
    """ФИО (шаблоны contains_person_name) -> «[ФИО скрыто]»; перекрывающиеся совпадения
    маскируются объединением."""
    text = text or ""
    spans = _person_spans(text)
    if not spans:
        return text
    merged: list[list[int]] = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    out, pos = [], 0
    for start, end in merged:
        out += [text[pos:start], PERSON_MASK]
        pos = end
    return "".join([*out, text[pos:]])


def public_text(text: str | None) -> str | None:
    """Текст владельца, контроля, надзора, ответственного для ответов модуля рисков: без
    скобок и пометок (strip_notes), ФИО маскированы; пусто — None."""
    return mask_person_names(strip_notes(text)) or None


def strip_parens(text: str | None) -> str:
    """Без «(…)» (там бывают ФИО), квадратные скобки с пометками остаются."""
    return _WS_RE.sub(" ", _PAREN_RE.sub("", text or "")).strip()


def flag_fragments(text: str | None, *, personal: bool = False) -> list[tuple[str, str]]:
    """(тип, фрагмент «[…]» с пометкой) для каждого помеченного фрагмента ячейки.
    Незакрытая пометка — фрагментом становится весь текст без «(…)».
    personal — поле с возможными ФИО: фрагменты без «(…)» и с маскированными ФИО."""
    if not text:
        return []
    out: list[tuple[str, str]] = []
    rest = text
    for frag in _BRACKET_RE.findall(text):
        for kind in quality_flags(frag):
            out.append((kind, frag))
        rest = rest.replace(frag, "", 1)
    for kind in quality_flags(rest):
        out.append((kind, strip_parens(text)))
    if personal:
        out = [(kind, mask_person_names(strip_parens(frag))) for kind, frag in out]
    return out


def strip_notes(text: str | None) -> str:
    """Без скобок «(…)» и «[…]» (ФИО, пометки), пробелы схлопнуты."""
    cleaned = _NOTE_RE.sub("", text or "")
    return _WS_RE.sub(" ", cleaned).strip(" ,;.\t")


def normalize_name(text: str | None) -> str:
    """Ключ сопоставления по названию: без скобок и пометок, без регистра."""
    return strip_notes(text).lower()


def normalize_text(text: str | None) -> str:
    """Ключ идемпотентности текста меры/KRI: без регистра, пробелы схлопнуты, без точки в конце."""
    return _WS_RE.sub(" ", (text or "")).strip(" ;.\t").lower()


def normalize_risk_code(value: str | None) -> str | None:
    """«R-1» / «r-01 » -> «R-01»; не похоже на код — None."""
    m = _RISK_RE.search((value or "").upper().replace("Р-", "R-"))
    return f"R-{int(m.group(1)):02d}" if m else None


def parse_risk_refs(text: str | None) -> list[str]:
    """Упоминания рисков «R-xx» в порядке появления, без повторов, нормализованные."""
    out: list[str] = []
    for m in _RISK_RE.finditer((text or "").replace("Р-", "R-")):
        code = f"R-{int(m.group(1)):02d}"
        if code not in out:
            out.append(code)
    return out


def parse_vnd_refs(text: str | None) -> list[str]:
    """Ссылки на регламенты «Р-2.3-01» (кириллическая Р), без повторов."""
    out: list[str] = []
    for m in _VND_RE.finditer(text or ""):
        if m.group(0) not in out:
            out.append(m.group(0))
    return out


def parse_process_refs(text: str | None) -> list[str]:
    """Коды процессов «УК 2.2.4» и «2.2.4» (не внутри кодов регламентов, не даты)."""
    rest = _VND_RE.sub(" ", text or "")
    out: list[str] = []
    for m in _PROC_MC_RE.finditer(rest):
        if m.group(1) not in out:
            out.append(m.group(1))
    rest = _PROC_MC_RE.sub(" ", rest)
    for m in _PROC_BARE_RE.finditer(rest):
        code = m.group(1)
        if _DATE_LIKE_RE.match(code) or code in out:
            continue
        out.append(code)
    return out


def links_remainder(text: str | None, refs: list[str]) -> str:
    """Текст колонки V без найденных ссылок — «Комментарий к связям»."""
    rest = text or ""
    for ref in sorted(refs, key=len, reverse=True):
        rest = re.sub(r"(?:УК\s*)?" + re.escape(ref) + r"\.?", " ", rest)
    rest = re.sub(r"\s*[;|,]\s*(?=[;|,])", "", rest)
    rest = re.sub(r"\(\s*\)", "", rest)
    rest = _WS_RE.sub(" ", rest).strip(" ;|,.\t")
    return re.sub(r"\s+([;,])", r"\1", rest)


def level_from_text(text: str | None) -> tuple[int | None, str]:
    """«4. Высокая угроза — …» -> (4, «Высокая угроза — …»)."""
    m = _LEVEL_RE.match(text or "")
    if not m:
        return None, (text or "").strip()
    return int(m.group(1)), m.group(2).strip()


def parse_fin_threshold(text: str | None) -> tuple[Decimal | None, Decimal | None]:
    """Пороги ФИН в рублях из критерия: «до 100 тыс. ₽» -> (None, 100000);
    «1 – 10 млн ₽» -> (1e6, 1e7); «> 40 млн ₽» -> (4e7, None). Единица первого числа
    без единицы — как у следующего («100 тыс. – 1 млн»: тыс. и млн — свои)."""
    head = re.split(r"[;(]", text or "", maxsplit=1)[0]
    found = [
        (Decimal(v.replace(",", ".")), u.lower() if u else None)
        for v, u in _AMOUNT_RE.findall(head)
    ]
    if not found:
        return None, None
    units: list[str | None] = [u for _, u in found]
    for i in range(len(units) - 2, -1, -1):
        if units[i] is None:
            units[i] = units[i + 1]
    values = [v * _UNITS.get(u or "", Decimal(1)) for (v, _), u in zip(found, units, strict=True)]
    prefix = head[: _AMOUNT_RE.search(head).start()].lower()  # type: ignore[union-attr]
    if len(values) >= 2:
        return values[0], values[1]
    if any(w in prefix for w in ("до", "<", "≤", "менее", "не более")):
        return None, values[0]
    if any(w in prefix for w in (">", "свыше", "более", "от")):
        return values[0], None
    return None, values[0]


def parse_date(value: object) -> date | None:
    """Дата из ячейки: date/datetime или строка «дд.мм.гггг»; иное — None."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    m = _DATE_RE.match(str(value or "").strip())
    if not m:
        return None
    try:
        return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
    except ValueError:
        return None


def parse_rating_params(text: str | None) -> tuple[Decimal, Decimal]:
    """База и делитель рейтинга объекта из пояснения листа 7
    («Балл группы = 10 − (… / 3)»); не найдено — 10 и 3."""
    base = _RATING_BASE_RE.search(text or "")
    div = _RATING_DIV_RE.search(text or "")
    return (
        Decimal(base.group(1)) if base else Decimal(10),
        Decimal(div.group(1)) if div else Decimal(3),
    )
