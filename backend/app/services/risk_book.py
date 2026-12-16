"""Разбор книги «Матрица управления рисками v3» (11 листов, REQUIREMENTS §2) в структуры
без обращения к БД. Листы берутся по порядку (0–10), шапки ищутся по содержимому первых
строк; колонки реестра — фиксированные A–X. Лист 4 «Сводка» не читается, лист 7 —
без колонки B «Управляющий» (ФИО)."""

import re
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from app.domain.reference import clean
from app.domain.risk import (
    level_from_text,
    normalize_risk_code,
    parse_rating_params,
)
from app.services.xlsx import XlsxError, open_sheets

SHEETS_REQUIRED = 11
Rows = list[tuple[int, tuple[Any, ...]]]

# колонки реестра (лист 3), 0-based
R_ID, R_SOURCE, R_CATEGORY, R_NAME, R_SCENARIO, R_LEGAL = 0, 1, 2, 3, 4, 5
R_CONSEQ = (6, 7, 8, 9, 10)  # G–K: ОПЕР, ФИН, БЕЗ, ЮР, РЕП
R_LEVEL, R_PROB, R_PRIORITY, R_SCORE, R_ZONE = 11, 12, 13, 14, 15
R_MEASURES, R_OWNER, R_CONTROL, R_OVERSIGHT, R_KRI, R_LINKS, R_ORIGIN, R_STATUS = (
    16, 17, 18, 19, 20, 21, 22, 23,
)  # fmt: skip
FIN_CODE = "ФИН"
_PROB_RE = re.compile(r"^[A-ZА-Я]$")
_K_RE = re.compile(r"^K-(\d+)$", re.I)


@dataclass
class ParsedRisk:
    row: int
    code: str
    sort: int
    source: str | None
    category: str | None
    name: str
    scenario: str | None
    legal_basis: str | None
    consequences: list[str]  # коды типов с «ДА»
    level: int | None
    probability: str | None
    file_priority: str | None
    file_score: Decimal | None
    file_zone: str | None
    measures_text: str | None
    owner_text: str | None
    control_text: str | None
    oversight_text: str | None
    kri_text: str | None
    links_text: str | None
    origin: str | None
    status: str | None

    def texts(self) -> dict[str, str | None]:
        """Текстовые поля для поиска пометок качества (имя поля -> текст)."""
        return {
            "source": self.source,
            "category": self.category,
            "name": self.name,
            "scenario": self.scenario,
            "legal_basis": self.legal_basis,
            "measures": self.measures_text,
            "owner": self.owner_text,
            "control": self.control_text,
            "oversight": self.oversight_text,
            "kri": self.kri_text,
            "links": self.links_text,
            "origin": self.origin,
            "status": self.status,
        }


@dataclass
class ParsedRule:
    sort: int
    source: str | None
    trigger: str | None
    grade_code: str | None
    norm_term: str | None
    responders_text: str | None
    action: str | None
    recorded_in: str | None


@dataclass
class ParsedChecklistItem:
    number: int
    grade_code: str | None
    norm_term: str | None
    area: str | None
    violation_group: str | None
    violation: str
    category: str | None
    legal_basis: str | None
    update_note: str | None
    risks_text: str | None


@dataclass
class ParsedRecord:
    code: str
    risk_code: str | None
    registered_text: str | None
    registered_raw: object
    event: str | None
    legal_entity_text: str | None
    owner_text: str | None
    priority_code: str | None
    status: str | None
    plan_text: str | None
    due_text: str | None
    monthly_result: str | None
    escalation: str | None

    def texts(self) -> dict[str, str | None]:
        return {
            "registered": self.registered_text,
            "event": self.event,
            "legal_entity": self.legal_entity_text,
            "owner": self.owner_text,
            "status": self.status,
            "plan": self.plan_text,
            "due": self.due_text,
            "monthly_result": self.monthly_result,
            "escalation": self.escalation,
        }


@dataclass
class ParsedPlanItem:
    number: int
    name: str
    purpose: str | None
    risks_text: str | None
    responsible_text: str | None
    priority: str | None


@dataclass
class ParsedQuestion:
    number: int
    question: str
    purpose: str | None
    addressee: str | None


@dataclass
class ParsedBook:
    titles: list[str]
    passport: dict[str, str] = field(default_factory=dict)
    type_names: list[str] = field(default_factory=list)  # лист 1, B–F
    type_codes: list[str] = field(default_factory=list)  # лист 3, G–K
    levels: list[tuple[int, str]] = field(default_factory=list)
    criteria: dict[tuple[int, int], str] = field(default_factory=dict)  # (уровень, № типа)
    probability: list[tuple[str, str | None, str | None]] = field(default_factory=list)
    zones: list[tuple[str, str | None, str | None, str | None]] = field(default_factory=list)
    zone_map: dict[str, str] = field(default_factory=dict)  # код -> название зоны
    risks: list[ParsedRisk] = field(default_factory=list)
    rules: list[ParsedRule] = field(default_factory=list)
    checklist: list[ParsedChecklistItem] = field(default_factory=list)
    legal_entities: list[tuple[str, Decimal | None]] = field(default_factory=list)
    violation_groups: list[str] = field(default_factory=list)
    rating: tuple[Decimal, Decimal] = (Decimal(10), Decimal(3))
    records: list[ParsedRecord] = field(default_factory=list)
    plan: list[ParsedPlanItem] = field(default_factory=list)
    questions: list[ParsedQuestion] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)


def _cell(row: tuple[Any, ...], i: int) -> str | None:
    if i >= len(row):
        return None
    v = row[i]
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return clean(v) or None


def _int(row: tuple[Any, ...], i: int) -> int | None:
    v = _cell(row, i)
    if v is None:
        return None
    try:
        return int(float(v.replace(",", ".")))
    except ValueError:
        return None


def _decimal(row: tuple[Any, ...], i: int) -> Decimal | None:
    v = _cell(row, i)
    if v is None:
        return None
    try:
        return Decimal(v.replace(",", "."))
    except ArithmeticError:
        return None


def _find(rows: Rows, pred: Any, probe: int = 12) -> int | None:
    """Индекс строки (в rows), где pred(row) истинно; ищется в первых probe строках."""
    for idx, (_, row) in enumerate(rows[:probe]):
        if pred(row):
            return idx
    return None


def _low(row: tuple[Any, ...], i: int) -> str:
    return (_cell(row, i) or "").lower()


def _block(rows: Rows, start: int) -> list[tuple[Any, ...]]:
    """Строки после rows[start] до первой пустой строки листа (разрыв в номерах строк)."""
    out: list[tuple[Any, ...]] = []
    prev = rows[start][0]
    for row_no, row in rows[start + 1 :]:
        if row_no != prev + 1:
            break
        out.append(row)
        prev = row_no
    return out


def _parse_passport(rows: Rows, book: ParsedBook) -> None:
    for _, row in rows:
        a, b = _cell(row, 0), _cell(row, 1)
        if a and b and a.lower() != "раздел":
            book.passport[a] = b


def _parse_definition(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0).startswith("уровень последствий") and _cell(r, 1))
    if head is None:
        raise XlsxError("Лист 1: не найдена шапка «Уровень последствий»")
    _, header = rows[head]
    book.type_names = [c for i in range(1, len(header)) if (c := _cell(header, i))]
    for row in _block(rows, head):
        level, name = level_from_text(_cell(row, 0))
        if level is None:
            break
        book.levels.append((level, name))
        for t in range(len(book.type_names)):
            if text := _cell(row, t + 1):
                book.criteria[(level, t)] = text
    prob = _find(rows, lambda r: _low(r, 0) == "код", probe=len(rows))
    if prob is None:
        raise XlsxError("Лист 1: не найдена шкала вероятности")
    for row in _block(rows, prob):
        code = _cell(row, 0)
        if not code or not _PROB_RE.match(code):
            break
        book.probability.append((code, _cell(row, 1), _cell(row, 2)))


def _parse_strategy(rows: Rows, book: ParsedBook) -> None:
    zone = _find(rows, lambda r: _low(r, 0) == "зона" and _cell(r, 1), probe=len(rows))
    if zone is not None:
        for row in _block(rows, zone):
            name = _cell(row, 0)
            if not name or not _cell(row, 1):
                break
            book.zones.append((name, _cell(row, 1), _cell(row, 2), _cell(row, 3)))
    head = _find(rows, lambda r: _low(r, 0) == "код" and _low(r, 1) == "зона", probe=len(rows))
    if head is None:
        raise XlsxError("Лист 2: не найден справочник «код → зона»")
    for row in _block(rows, head):
        code, zone_name = _cell(row, 0), _cell(row, 1)
        if not code or not zone_name:
            break
        book.zone_map[code.upper()] = zone_name


def _parse_registry(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0) == "id")
    if head is None:
        raise XlsxError("Лист 3: не найдена шапка реестра (колонка «ID»)")
    _, header = rows[head]
    book.type_codes = [_cell(header, i) or f"T{i}" for i in R_CONSEQ]
    for row_no, row in rows[head + 1 :]:
        code = normalize_risk_code(_cell(row, R_ID))
        if code is None:
            continue
        if any(r.code == code for r in book.risks):
            book.errors.append({"sheet": 3, "row": row_no, "key": code, "error": "Повтор ID"})
            continue
        name = _cell(row, R_NAME)
        if not name:
            book.errors.append({"sheet": 3, "row": row_no, "key": code, "error": "Нет названия"})
            continue
        level = _int(row, R_LEVEL)
        prob = (_cell(row, R_PROB) or "").upper() or None
        if level is None or not 1 <= level <= 5 or prob is None or not _PROB_RE.match(prob):
            book.errors.append(
                {"sheet": 3, "row": row_no, "key": code, "error": "Некорректны уровень/вероятность"}
            )
            level, prob = None, None
        book.risks.append(
            ParsedRisk(
                row=row_no,
                code=code,
                sort=len(book.risks) + 1,
                source=_cell(row, R_SOURCE),
                category=_cell(row, R_CATEGORY),
                name=name,
                scenario=_cell(row, R_SCENARIO),
                legal_basis=_cell(row, R_LEGAL),
                consequences=[
                    book.type_codes[k]
                    for k, i in enumerate(R_CONSEQ)
                    if (_cell(row, i) or "").upper() == "ДА"
                ],
                level=level,
                probability=prob,
                file_priority=_cell(row, R_PRIORITY),
                file_score=_decimal(row, R_SCORE),
                file_zone=_cell(row, R_ZONE),
                measures_text=_cell(row, R_MEASURES),
                owner_text=_cell(row, R_OWNER),
                control_text=_cell(row, R_CONTROL),
                oversight_text=_cell(row, R_OVERSIGHT),
                kri_text=_cell(row, R_KRI),
                links_text=_cell(row, R_LINKS),
                origin=_cell(row, R_ORIGIN),
                status=_cell(row, R_STATUS),
            )
        )


def _parse_rules(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0) == "источник" and _cell(r, 2))
    if head is None:
        raise XlsxError("Лист 5: не найдена шапка «Источник»")
    for _, row in rows[head + 1 :]:
        if not _cell(row, 0) and not _cell(row, 1):
            continue
        book.rules.append(
            ParsedRule(
                sort=len(book.rules) + 1,
                source=_cell(row, 0),
                trigger=_cell(row, 1),
                grade_code=(_cell(row, 2) or "").upper() or None,
                norm_term=_cell(row, 3),
                responders_text=_cell(row, 4),
                action=_cell(row, 5),
                recorded_in=_cell(row, 6),
            )
        )


def _parse_checklist(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0) == "№" and _low(r, 1).startswith("грейд"))
    if head is None:
        raise XlsxError("Лист 6: не найдена шапка чек-листа")
    for row_no, row in rows[head + 1 :]:
        number = _int(row, 0)
        if number is None:
            continue
        violation = _cell(row, 5)
        if not violation:
            book.errors.append(
                {"sheet": 6, "row": row_no, "key": str(number), "error": "Нет нарушения"}
            )
            continue
        book.checklist.append(
            ParsedChecklistItem(
                number=number,
                grade_code=(_cell(row, 1) or "").upper() or None,
                norm_term=_cell(row, 2),
                area=_cell(row, 3),
                violation_group=_cell(row, 4),
                violation=violation,
                category=_cell(row, 6),
                legal_basis=_cell(row, 7),
                update_note=_cell(row, 8),
                risks_text=_cell(row, 9),
            )
        )


def _parse_objects(rows: Rows, book: ParsedBook) -> None:
    """Лист 7: юрлица (A, коэффициент D; B не читается), группы нарушений первого блока,
    параметры рейтинга из пояснения."""
    for _, row in rows[:5]:
        if "балл группы" in _low(row, 0):
            book.rating = parse_rating_params(_cell(row, 0))
    head = _find(rows, lambda r: _low(r, 0).startswith("объект"))
    if head is None:
        raise XlsxError("Лист 7: не найдена шапка «Объект (юрлицо)»")
    for row in _block(rows, head):
        if name := _cell(row, 0):
            book.legal_entities.append((name, _decimal(row, 3)))
    group = _find(rows, lambda r: _low(r, 0) == "группа нарушений", probe=len(rows))
    if group is not None:
        for row in _block(rows, group):
            name = _cell(row, 0)
            if not name or _low(row, 0).startswith("итог"):
                break
            book.violation_groups.append(name)


def _parse_committee(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0).startswith("id записи"))
    if head is None:
        raise XlsxError("Лист 8: не найдена шапка реестра комитета")
    for _, row in rows[head + 1 :]:
        code = _cell(row, 0)
        if not code or not _K_RE.match(code):
            continue
        if not any(_cell(row, i) for i in (1, 3, 9)):  # пустые K-008… пропускаются
            continue
        book.records.append(
            ParsedRecord(
                code=f"K-{int(_K_RE.match(code).group(1)):03d}",  # type: ignore[union-attr]
                risk_code=normalize_risk_code(_cell(row, 1)),
                registered_text=_cell(row, 2),
                registered_raw=row[2] if len(row) > 2 else None,
                event=_cell(row, 3),
                legal_entity_text=_cell(row, 4),
                owner_text=_cell(row, 5),
                priority_code=(_cell(row, 6) or "").upper() or None,
                status=_cell(row, 8),
                plan_text=_cell(row, 9),
                due_text=_cell(row, 10),
                monthly_result=_cell(row, 11),
                escalation=_cell(row, 12),
            )
        )


def _parse_plan(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0) == "№" and _low(r, 1).startswith("документ"))
    if head is None:
        raise XlsxError("Лист 9: не найдена шапка плана разработки")
    for _, row in rows[head + 1 :]:
        number, name = _int(row, 0), _cell(row, 1)
        if number is None or not name:
            continue
        book.plan.append(
            ParsedPlanItem(
                number=number,
                name=name,
                purpose=_cell(row, 2),
                risks_text=_cell(row, 3),
                responsible_text=_cell(row, 4),
                priority=_cell(row, 5),
            )
        )


def _parse_questions(rows: Rows, book: ParsedBook) -> None:
    head = _find(rows, lambda r: _low(r, 0) == "№" and _low(r, 1).startswith("вопрос"))
    if head is None:
        raise XlsxError("Лист 10: не найдена шапка вопросов")
    for _, row in rows[head + 1 :]:
        number, question = _int(row, 0), _cell(row, 1)
        if number is None or not question:
            continue
        book.questions.append(
            ParsedQuestion(
                number=number, question=question, purpose=_cell(row, 2), addressee=_cell(row, 3)
            )
        )


def parse_book(data: bytes) -> ParsedBook:
    sheets = open_sheets(data)
    if len(sheets) < SHEETS_REQUIRED:
        raise XlsxError(f"В книге {len(sheets)} листов, ожидается не меньше {SHEETS_REQUIRED}")
    book = ParsedBook(titles=[t for t, _ in sheets])
    rows = [r for _, r in sheets]
    _parse_passport(rows[0], book)
    _parse_definition(rows[1], book)
    _parse_strategy(rows[2], book)
    _parse_registry(rows[3], book)
    _parse_rules(rows[5], book)
    _parse_checklist(rows[6], book)
    _parse_objects(rows[7], book)
    _parse_committee(rows[8], book)
    _parse_plan(rows[9], book)
    _parse_questions(rows[10], book)
    if not book.risks:
        raise XlsxError("Лист 3: в реестре нет строк с ID R-NN")
    if len(book.type_names) != len(book.type_codes):
        raise XlsxError("Типы последствий листа 1 не совпадают с колонками G–K реестра")
    if not book.zone_map or not book.probability:
        raise XlsxError("Не заполнены карта зон или шкала вероятности")
    return book


METHODOLOGY_SHEETS = 4  # листы 0, 1, 2, 5 книги — по порядку


def parse_methodology(data: bytes) -> ParsedBook:
    """Выгрузка методологии (листы 0–2, 5 структуры v3, по порядку): паспорт, шкалы, карта
    зон и стратегии, правила реагирования — теми же разборщиками, что и книга целиком."""
    sheets = open_sheets(data)
    if len(sheets) != METHODOLOGY_SHEETS:
        raise XlsxError(f"В выгрузке {len(sheets)} листов, ожидается {METHODOLOGY_SHEETS}")
    book = ParsedBook(titles=[t for t, _ in sheets])
    rows = [r for _, r in sheets]
    _parse_passport(rows[0], book)
    _parse_definition(rows[1], book)
    _parse_strategy(rows[2], book)
    _parse_rules(rows[3], book)
    return book
