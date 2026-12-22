"""Файл связки управленческих и юридических должностей (спринт 29): шаблон и загрузка.

Шаблон заполнен из последней загрузки оргструктуры контура и активных юридических
должностей. Загрузка — под блокировкой контура; файл главный для связей: связь юридической
должности из файла берётся из файла (пусто — без связи). ФИО в шаблоне, отчёте и логах нет:
из дерева должностей берутся только департамент, блок, название и ключи."""

import asyncio
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import LegalImport, LegalPosition, User
from app.domain.legal import (
    LINK_COLUMNS,
    LINK_TITLES,
    LinkParse,
    LinkRow,
    link_columns,
    missing_columns,
)
from app.domain.legal import parse_link_file as parse_rows
from app.domain.reference import make_key
from app.services.export import _new_workbook, _table, _workbook_bytes
from app.services.orgchart import EMPTY_BLOCK, _block_key, positions_tree
from app.services.process_roles import MergedPosition, merged_positions
from app.services.template_help import add_help_sheet
from app.services.xlsx import XlsxError, check_upload, find_sheet_rows

log = get_logger(__name__)

SHEET = "Связка"
TEMPLATE_NAME = "Шаблон_связки_должностей.xlsx"
RATE_FMT = "#,##0.00"

Identity = tuple[str, str, str]  # (юрлицо, подразделение, юр. должность)


def _legal_order(p: LegalPosition) -> tuple[str, str, str, int]:
    """Внутри управленческой и в хвосте шаблона — по юрлицу и юр. должности."""
    return (p.legal_entity, p.name, p.subdivision, p.id)


def parse_link_xlsx(data: bytes) -> LinkParse:
    """Лист «Связка» (иначе первый лист, где в первых 10 строках есть заголовок со всеми
    обязательными столбцами). Номера строк — как в Excel: пустые строки до заголовка
    восстанавливаются."""
    found = find_sheet_rows(data, SHEET, lambda row: not missing_columns(link_columns(list(row))))
    if found is None:  # для текста ошибки — лист с частью заголовков (какие столбцы не найдены)
        found = find_sheet_rows(data, SHEET, lambda row: bool(link_columns(list(row))))
    rows: list[list[object]] = []
    for row_no, values in found or []:
        rows.extend([] for _ in range(row_no - 1 - len(rows)))
        rows.append(list(values))
    return parse_rows(rows)


def _candidates(r: LinkRow) -> list[str]:
    """Ключи по понятным столбцам. Пустой блок и «Руководство департамента» — один блок
    органиграммы (orgchart._block_key): пробуются оба написания."""
    if not r.management:
        return []
    if _block_key(r.block) == "":
        blocks = (r.block, "", EMPTY_BLOCK)
        return list(dict.fromkeys(make_key(r.department, b, r.management) for b in blocks))
    return [make_key(r.department, r.block, r.management)]


@dataclass
class _Resolved:
    key: str | None
    position: MergedPosition | None
    stale: str | None = None  # ключ строки, которого нет в текущей оргструктуре

    @property
    def canon(self) -> str | None:
        """Одна слитая должность — один канонический ключ (первый ключ-брат)."""
        return self.position.keys[0] if self.position else None


@dataclass
class _Entry:
    row_no: int
    link: _Resolved
    rate: Decimal | None


def _resolve(
    r: LinkRow,
    merged: dict[str, MergedPosition],
    not_found: list[int],
    key_mismatch: list[int],
) -> _Resolved:
    readable = _candidates(r)
    if r.key and r.key in merged:
        pos = merged[r.key]
        if readable and not any(k in pos.keys for k in readable):
            key_mismatch.append(r.row_no)  # ключ главнее понятных столбцов
        return _Resolved(r.key, pos)
    for key in readable:
        if key in merged:
            return _Resolved(key, merged[key])
    if r.key or r.management:
        not_found.append(r.row_no)
    return _Resolved(None, None, r.key)


def _add_rate(a: Decimal | None, b: Decimal | None) -> Decimal | None:
    return b if a is None else a if b is None else a + b


def key_columns(key: str | None) -> list[str | None]:
    """Понятные столбцы по ключу make_key «департамент|блок|должность» (связь на должность,
    которой нет в текущей оргструктуре): шаблон показывает прежнюю связь. Пустой блок —
    «Руководство департамента», как в органиграмме."""
    parts = key.split("|") if key else []
    if len(parts) != 3:
        return [None, None, None]
    department, block, position = parts
    return [department or None, block or EMPTY_BLOCK, position or None]


async def contour_lock(session: AsyncSession, contour: str) -> None:
    """Загрузка файла связки и ручная правка юридических должностей контура не идут
    одновременно."""
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"legal:{contour}"))))


async def import_links(
    session: AsyncSession, contour: str, file_name: str, data: bytes, user: User
) -> dict[str, Any]:
    check_upload(file_name, data)
    try:
        parsed = await asyncio.to_thread(parse_link_xlsx, data)
    except AppError:
        raise
    except Exception as exc:  # текст исключения не пишем: может содержать данные файла
        log.error("legal_import_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать файл связки", 400) from None

    await contour_lock(session, contour)
    wanted = {k for r in parsed.rows for k in ([r.key] if r.key else []) + _candidates(r)}
    merged = await merged_positions(session, contour, wanted)

    not_found: list[int] = []
    key_mismatch: list[int] = []
    conflicts: list[int] = []
    duplicates = 0
    entries: dict[Identity, _Entry] = {}
    for r in parsed.rows:
        link = _resolve(r, merged, not_found, key_mismatch)
        ident = (r.legal_entity, r.subdivision, r.name)
        first = entries.get(ident)
        if first is None:
            entries[ident] = _Entry(r.row_no, link, r.rate)
        elif first.link.canon == link.canon:
            first.rate = _add_rate(first.rate, r.rate)
            duplicates += 1
        else:
            conflicts.append(r.row_no)  # связь — по первой строке

    existing = {
        (p.legal_entity, p.subdivision, p.name): p
        for p in (
            await session.execute(select(LegalPosition).where(LegalPosition.contour == contour))
        ).scalars()
    }
    added = updated = links_changed = deactivated = 0
    for ident, e in entries.items():
        lp = existing.get(ident)
        if lp is None:
            legal_entity, subdivision, name = ident
            session.add(
                LegalPosition(
                    contour=contour,
                    legal_entity=legal_entity,
                    subdivision=subdivision,
                    name=name,
                    rate=e.rate,
                    source="file",
                    is_active=True,
                    management_key=e.link.key,
                )
            )
            added += 1
            continue
        key = e.link.key
        if e.link.position is not None and lp.management_key in e.link.position.keys:
            key = lp.management_key  # ключ-брат той же слитой должности — связь не меняется
        elif e.link.stale is not None and e.link.stale == lp.management_key:
            key = lp.management_key  # должности нет в оргструктуре: связь из шаблона сохраняется
        changed = False
        if lp.management_key != key:
            lp.management_key = key
            links_changed += 1
            changed = True
        if lp.rate != e.rate:
            lp.rate = e.rate
            changed = True
        if not lp.is_active:
            lp.is_active = True
            changed = True
        if changed:
            updated += 1
    for ident, lp in existing.items():
        if ident not in entries and lp.source == "file" and lp.is_active:
            lp.is_active = False
            deactivated += 1

    session.add(
        LegalImport(
            contour=contour,
            file_name=file_name[:300],
            rows_count=len(parsed.rows),
            uploaded_by=user.id,
        )
    )
    report: dict[str, Any] = {
        "added": added,
        "updated": updated,
        "deactivated": deactivated,
        "links_changed": links_changed,
        "duplicates": duplicates,
        "management_only": parsed.management_only,
        "not_found": not_found,
        "conflicts": conflicts,
        "key_mismatch": key_mismatch,
    }
    await session.commit()
    log.info(
        "legal_import",
        extra={"contour": contour, "rows": len(parsed.rows)}
        | {k: len(v) if isinstance(v, list) else v for k, v in report.items()},
    )
    return report


def _build(rows: list[list[Any]]) -> bytes:
    """Книга шаблона (openpyxl, CPU) — из asyncio.to_thread."""
    wb, ws = _new_workbook(SHEET)
    columns = [(LINK_TITLES[f], RATE_FMT if f == "rate" else None) for f in LINK_COLUMNS]
    _table(ws, columns, rows)
    ws.column_dimensions["A"].hidden = True
    add_help_sheet(wb, "legal")
    return _workbook_bytes(wb)


async def template_xlsx(session: AsyncSession, contour: str) -> bytes:
    """Заполненный шаблон: связанные юридические должности (строка на каждую) под своей
    управленческой, управленческие без юридических — строкой с пустыми юр. столбцами, в конце
    юридические без связи и со связью на должность, которой нет в текущей оргструктуре (ключ
    и понятные столбцы из ключа — загрузка без правок связь не снимает). Только активные
    юридические должности. Столбец «Ключ» скрыт, последний лист — «Как заполнять»."""
    tree = await positions_tree(session, contour)
    legal = sorted(
        (
            await session.execute(
                select(LegalPosition).where(
                    LegalPosition.contour == contour, LegalPosition.is_active.is_(True)
                )
            )
        ).scalars(),
        key=_legal_order,
    )
    by_key: dict[str, list[LegalPosition]] = {}
    for p in legal:
        if p.management_key is not None:
            by_key.setdefault(p.management_key, []).append(p)

    def legal_cells(p: LegalPosition) -> list[Any]:
        return [p.legal_entity, p.subdivision or None, p.name, p.rate]

    management = sorted(
        (
            (dep["name"], blk["name"], pos["name"], pos)
            for dep in tree["departments"]
            for blk in dep["blocks"]
            for pos in blk["positions"]
        ),
        key=lambda t: t[:3],
    )
    rows: list[list[Any]] = []
    placed: set[int] = set()
    for dep_name, block_name, pos_name, pos in management:
        head = [dep_name, block_name, pos_name]
        linked = sorted((p for k in pos["keys"] for p in by_key.get(k, [])), key=_legal_order)
        if not linked:
            rows.append([pos["key"], *head, None, None, None, None])
        for p in linked:
            rows.append([p.management_key, *head, *legal_cells(p)])
            placed.add(p.id)
    for p in legal:
        if p.id not in placed:  # без связи или связь на должность вне текущей оргструктуры
            rows.append([p.management_key, *key_columns(p.management_key), *legal_cells(p)])

    return await asyncio.to_thread(_build, rows)
