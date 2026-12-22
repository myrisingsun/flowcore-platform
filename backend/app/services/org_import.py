import asyncio
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import RISK_CONTOURS
from app.core.logging import get_logger
from app.db.models import (
    BusinessUnit,
    ChangeLog,
    OrgImport,
    OrgRow,
    Position,
    Subdivision,
)
from app.domain.reference import (
    DEFAULT_DEPARTMENT,
    block_key,
    clean,
    is_absent_in_org,
    label_match_key,
    make_key,
    normalize_email,
    normalize_phone,
    normalize_position,
    position_label,
)
from app.services.orgchart_cache import invalidate_cache
from app.services.xlsx import XlsxError, check_upload, open_sheet_rows_numbered

log = get_logger(__name__)

SHEET = "Оргструктура"
UNASSIGNED = "Не распределено"

# нормализованный заголовок -> поле; сопоставление по заголовкам, не по номерам колонок
_COLUMNS: dict[str, tuple[str, ...]] = {
    "department": ("департамент",),
    "level": ("уровень",),
    "fio": ("фио",),
    "position": ("должность",),
    "block": ("блок / направление", "блок/направление", "блок"),
    "manager": ("непосредственный руководитель", "руководитель"),
    "legal_entity": ("юридическое лицо", "юрлицо", "юр. лицо"),
    "note": ("примечание",),
    # контакты сотрудника — ПДн (ADR-16): значения не логируются
    "email": ("почта", "e-mail", "email", "эл. почта", "электронная почта"),
    "phone": ("телефон", "тел.", "моб. телефон"),
    # матричный руководитель — должность из этого же файла (спринт 30); заголовок точный,
    # поэтому столбец не путается с «Руководитель»
    "matrix": (
        "матричное подчинение",
        "функциональное подчинение",
        "функциональный руководитель",
        "матричный руководитель",
    ),
}
_REQUIRED = {"department": "Департамент", "position": "Должность"}
# ячейка «Матричное подчинение» длиннее — «не найдено» без сопоставления (аудит безопасности
# спринта 30): подписи должности такой длины не бывает
MATRIX_RAW_MAX = 1000

# заголовки шаблона оргструктуры (ADR-20): порядок = порядок столбцов; каждый заголовок
# распознаётся импортом (_COLUMNS), поэтому скачанный шаблон загружается обратно без правок
TEMPLATE_TITLES: dict[str, str] = {
    "level": "Уровень",
    "department": "Департамент",
    "fio": "ФИО",
    "position": "Должность",
    "block": "Блок / направление",
    "manager": "Непосредственный руководитель",
    "matrix": "Матричное подчинение",
    "legal_entity": "Юридическое лицо",
    "note": "Примечание",
    "email": "Почта",
    "phone": "Телефон",
}
# лист подписей должностей в шаблоне оргструктуры и выгрузке карты процессов (для выбора)
LIST_SHEET = "Должности"
LIST_TITLE = "Должность — Блок — Департамент"


@dataclass
class ParsedRow:
    row_no: int
    department: str
    level: int | None
    # ФИО, руководитель, почта и телефон — ПДн: не в repr (трассировки, отладочный вывод)
    fio: str | None = field(repr=False)
    position_raw: str
    position_norm: str
    block: str
    manager_fio: str | None = field(repr=False)
    legal_entity: str | None
    note: str | None
    key: str
    email: str | None = field(default=None, repr=False)
    phone: str | None = field(default=None, repr=False)
    sheet_row: int = 0  # номер строки листа Excel (row_no — счётчик непустых строк)
    # текст ячейки «Матричное подчинение»: может содержать ФИО — не сохраняется, не логируется
    matrix_raw: str | None = field(default=None, repr=False)
    matrix_key: str | None = None  # ключ первой строки должности-цели (resolve_matrix)


@dataclass
class ParsedOrg:
    rows: list[ParsedRow] = field(default_factory=list)
    invalid_emails: int = 0  # непустых ячеек «Почта», не похожих на почту (записаны пустыми)


def _header(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower())


def _find_columns(row: tuple[Any, ...]) -> dict[str, int]:
    heads = [_header(c) for c in row]
    found: dict[str, int] = {}
    for fld, names in _COLUMNS.items():
        for name in names:
            if name in heads:
                found[fld] = heads.index(name)
                break
    return found


def _level(value: object) -> int | None:
    try:
        return int(float(clean(value).replace(",", ".")))
    except ValueError:
        return None


def parse_org_xlsx(data: bytes) -> ParsedOrg:
    parsed = ParsedOrg()
    cols: dict[str, int] | None = None
    for row_no, (sheet_row, row) in enumerate(open_sheet_rows_numbered(data, SHEET), start=1):
        if cols is None:
            cand = _find_columns(row)
            if all(f in cand for f in _REQUIRED):
                cols = cand
            elif row_no >= 10:
                break
            continue

        def raw(name: str, row: tuple[Any, ...] = row, cols: dict[str, int] = cols) -> object:
            i = cols.get(name)
            return row[i] if i is not None and i < len(row) else None

        def cell(name: str) -> str:
            return clean(raw(name))

        position_raw = cell("position")
        if not position_raw:
            continue
        department = cell("department") or DEFAULT_DEPARTMENT
        block = cell("block")
        email, invalid_email = normalize_email(raw("email"))
        parsed.invalid_emails += invalid_email
        parsed.rows.append(
            ParsedRow(
                row_no=row_no,
                department=department,
                level=_level(cell("level")) if cell("level") else None,
                fio=cell("fio") or None,
                position_raw=position_raw,
                position_norm=normalize_position(position_raw),
                block=block,
                manager_fio=cell("manager") or None,
                legal_entity=cell("legal_entity") or None,
                note=cell("note") or None,
                key=make_key(department, block, position_raw),
                email=email,
                phone=normalize_phone(raw("phone")),
                sheet_row=sheet_row,
                matrix_raw=cell("matrix") or None,
            )
        )
    if cols is None:
        missing = ", ".join(f"«{v}»" for k, v in _REQUIRED.items())
        raise XlsxError(f"На листе «{SHEET}» не найдены обязательные колонки: {missing}")
    return parsed


# должность как в органиграмме: (департамент, блок по block_key, название)
PosKey = tuple[str, str, str]


def resolve_matrix(rows: list[ParsedRow]) -> dict[str, Any]:
    """Матричное подчинение: значение ячейки сравнивается с подписями должностей этого же
    файла (domain.reference.position_label, без учёта регистра, пробелов и вида тире).
    Заполняет r.matrix_key — ключом первой строки должности-цели. Должность строки —
    (департамент, блок по block_key, название), как слияние в органиграмме.

    Возвращает счётчик связей (различные пары «должность — цель») и номера строк Excel
    (sheet_row): не найдено, ссылка на себя (связь не сохраняется), конфликт (строки одной
    должности с разными целями, связи сохраняются), неоднозначно (подпись совпала с несколькими
    должностями, связь не создаётся). Текст ячеек в результат не попадает."""

    def position_of(r: ParsedRow) -> PosKey:
        return (r.department, block_key(r.block), r.position_norm)

    first_key: dict[PosKey, str] = {}
    index: dict[str, set[PosKey]] = {}
    for r in rows:
        pos = position_of(r)
        first_key.setdefault(pos, r.key)
        label = position_label(r.department, r.block, r.position_norm)
        index.setdefault(label_match_key(label), set()).add(pos)

    not_found: list[int] = []
    self_link: list[int] = []
    ambiguous: list[int] = []
    targets: dict[PosKey, set[PosKey]] = {}
    linked: dict[PosKey, list[int]] = {}
    for r in rows:
        r.matrix_key = None
        if not r.matrix_raw:
            continue
        if len(r.matrix_raw) > MATRIX_RAW_MAX:
            not_found.append(r.sheet_row)
            continue
        found = index.get(label_match_key(r.matrix_raw), set())
        if not found:
            not_found.append(r.sheet_row)
        elif len(found) > 1:
            ambiguous.append(r.sheet_row)
        else:
            (target,) = found
            pos = position_of(r)
            if target == pos:
                self_link.append(r.sheet_row)
                continue
            r.matrix_key = first_key[target]
            targets.setdefault(pos, set()).add(target)
            linked.setdefault(pos, []).append(r.sheet_row)
    conflicts = sorted(n for pos, nums in linked.items() if len(targets[pos]) > 1 for n in nums)
    return {
        "matrix_links": sum(len(t) for t in targets.values()),
        "matrix_not_found": not_found,
        "matrix_self": self_link,
        "matrix_conflicts": conflicts,
        "matrix_ambiguous": ambiguous,
    }


def structure_date_from_name(file_name: str) -> date | None:
    """«…-17092026.xlsx» -> 2026-09-17."""
    m = re.search(r"(\d{2})(\d{2})(\d{4})", file_name)
    if not m:
        return None
    try:
        return date(int(m[3]), int(m[2]), int(m[1]))
    except ValueError:
        return None


async def facts_of_import(session: AsyncSession, import_id: int | None) -> dict[str, int]:
    if import_id is None:
        return {}
    rows = await session.execute(
        select(OrgRow.key, func.count()).where(OrgRow.import_id == import_id).group_by(OrgRow.key)
    )
    return {k: n for k, n in rows.all()}


async def latest_import_id(session: AsyncSession, contour: str) -> int | None:
    return (
        await session.execute(select(func.max(OrgImport.id)).where(OrgImport.contour == contour))
    ).scalar_one()


async def _default_subdivision(session: AsyncSession, contour: str, department: str) -> int:
    """Подразделение для новой должности: самое частое среди должностей того же департамента
    в контуре, иначе «Не распределено» контура."""
    row = (
        await session.execute(
            select(Position.subdivision_id, func.count().label("n"))
            .where(Position.contour == contour, Position.department == department)
            .group_by(Position.subdivision_id)
            .order_by(func.count().desc(), Position.subdivision_id)
            .limit(1)
        )
    ).first()
    if row is not None:
        return int(row[0])
    bu = (
        await session.execute(
            select(BusinessUnit).where(
                BusinessUnit.contour == contour, BusinessUnit.name == UNASSIGNED
            )
        )
    ).scalar_one_or_none()
    if bu is None:
        bu = BusinessUnit(contour=contour, name=UNASSIGNED, sort=999)
        session.add(bu)
        await session.flush()
    sub = (
        await session.execute(
            select(Subdivision).where(
                Subdivision.business_unit_id == bu.id, Subdivision.name == UNASSIGNED
            )
        )
    ).scalar_one_or_none()
    if sub is None:
        sub = Subdivision(contour=contour, business_unit_id=bu.id, name=UNASSIGNED, sort=999)
        session.add(sub)
        await session.flush()
    return sub.id


async def import_org(
    session: AsyncSession,
    contour: str,
    file_name: str,
    data: bytes,
    user_id: Any,
    structure_date: date | None = None,
) -> OrgImport:
    check_upload(file_name, data)
    try:
        parsed = await asyncio.to_thread(parse_org_xlsx, data)
    except XlsxError:
        raise
    except Exception as exc:  # текст исключения не пишем: может содержать данные файла
        log.error("org_import_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать файл оргструктуры", 400) from None
    if not parsed.rows:
        raise XlsxError("На листе «Оргструктура» нет строк с должностями")
    # сопоставление (CPU на каждую строку) — вне цикла событий, как и разбор файла
    matrix = await asyncio.to_thread(resolve_matrix, parsed.rows)

    prev_id = await latest_import_id(session, contour)
    prev_facts = await facts_of_import(session, prev_id)
    facts = Counter(r.key for r in parsed.rows)

    positions = {
        p.key: p
        for p in (
            await session.execute(select(Position).where(Position.contour == contour))
        ).scalars()
    }
    first_row: dict[str, ParsedRow] = {}
    for r in parsed.rows:
        first_row.setdefault(r.key, r)

    new: list[dict[str, Any]] = []
    for key, r in first_row.items():
        if key not in positions:
            new.append(
                {
                    "key": key,
                    "name": r.position_norm,
                    "department": r.department,
                    "fact": facts[key],
                }
            )
    missing = [
        {"key": k, "name": p.name, "fact_prev": prev_facts.get(k, 0)}
        for k, p in positions.items()
        if k not in facts and not is_absent_in_org(p.block)
    ]
    changed: list[dict[str, Any]] = []
    unchanged = 0
    for key in facts:
        if key not in positions:
            continue
        if prev_id is not None and prev_facts.get(key, 0) != facts[key]:
            changed.append(
                {
                    "key": key,
                    "name": positions[key].name,
                    "old": prev_facts.get(key, 0),
                    "new": facts[key],
                }
            )
        else:
            unchanged += 1
    report = {
        "new": new,
        "missing": missing,
        "changed": changed,
        "unchanged": unchanged,
        "invalid_emails": parsed.invalid_emails,
        **matrix,
    }

    imp = OrgImport(
        contour=contour,
        file_name=file_name[:300],
        structure_date=structure_date or structure_date_from_name(file_name),
        uploaded_by=user_id,
        rows_count=len(parsed.rows),
        report=report,
    )
    session.add(imp)
    await session.flush()
    session.add_all(
        OrgRow(
            import_id=imp.id,
            row_no=r.row_no,
            department=r.department[:200],
            level=r.level,
            fio=r.fio,
            position_raw=r.position_raw,
            position_norm=r.position_norm,
            block=r.block or None,
            manager_fio=r.manager_fio,
            legal_entity=r.legal_entity,
            note=r.note,
            key=r.key,
            email=r.email,
            phone=r.phone,
            matrix_key=r.matrix_key,
        )
        for r in parsed.rows
    )
    for item in new:
        r = first_row[item["key"]]
        sub_id = await _default_subdivision(session, contour, r.department)
        session.add(
            Position(
                contour=contour,
                key=r.key,
                subdivision_id=sub_id,
                department=r.department[:200],
                block=r.block or None,
                name=r.position_norm[:300],
                calc_type="fixed",
                base_min=facts[r.key],
                is_active=False,
            )
        )
        session.add(
            ChangeLog(
                contour=contour,
                user_id=user_id,
                entity="position",
                entity_key=r.key,
                field="created",
                new_value=None,
                comment=f"Создана при импорте оргструктуры №{imp.id}",
            )
        )
        await session.flush()
    if contour in RISK_CONTOURS:  # модуль рисков: назначения на должности и досопоставление
        from app.services import risk_linking  # noqa: PLC0415 — цикл импорта через calc

        await session.flush()
        linking = await risk_linking.after_org_import(session, contour, imp, user_id)
        imp.report = {**report, "risk_linking": linking}
    await session.commit()
    invalidate_cache(contour)  # кэш органиграммы контура живёт до новой загрузки в контур
    log.info(
        "org_import",
        extra={
            "import_id": imp.id,
            "contour": contour,
            "rows": len(parsed.rows),
            "keys": len(facts),
            "new": len(new),
            "missing": len(missing),
            "changed": len(changed),
            "invalid_emails": parsed.invalid_emails,
            "matrix_links": matrix["matrix_links"],
        },
    )
    return imp
