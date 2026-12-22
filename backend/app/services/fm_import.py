import asyncio
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models import FmImport, FmRow, FmRowProcess, Position, Process
from app.domain.reference import clean
from app.services.process_import import number_key
from app.services.xlsx import XlsxError, check_upload, open_sheet_rows

log = get_logger(__name__)

SHEET = "Функциональная матрица"
# Колонка с именами сотрудников («Фамилия, имя сотрудника») намеренно не читается.
_COLUMNS: dict[str, tuple[str, ...]] = {
    "n": ("№ п/п", "№п/п"),
    "block_bu": ("дирекция",),
    "department": ("отдел",),
    "level": ("группа",),
    "head_position": ("должность",),
    "functions": ("функционал",),
    "requirements": ("требования к должности",),
    "processes": ("бизнес-процессы",),
    "driver_text": ("драйвер численности", "драйвер численоннсти"),
}
# заголовки шаблона матрицы (fm_template): каждый распознаётся загрузкой (_COLUMNS)
TEMPLATE_TITLES: dict[str, str] = {
    "n": "№ п/п",
    "block_bu": "Дирекция",
    "department": "Отдел",
    "level": "Группа",
    "head_position": "Должность",
    "functions": "Функционал",
    "requirements": "Требования к должности",
    "processes": "Бизнес-процессы",
    "driver_text": "Драйвер численности",
}

# «№ БП» в свободном тексте: 1.1 / 2.7.6.1. (хвостовая точка отбрасывается)
_PROCESS_NUMBER_RE = re.compile(r"\b\d+(?:\.\d+)+\.?\b")
_ROLE_MARKER_RE = re.compile(r"владеет|владелец|участвует|участник", re.IGNORECASE)
OWNER = "owner"
PARTICIPANT = "participant"


def parse_process_links(text: str | None) -> list[tuple[str, str, str]]:
    """Колонка «Бизнес-процессы» -> [(номер, роль, исходный фрагмент)] в порядке появления.

    Роль — по ближайшему предшествующему маркеру «Владеет/владелец» (owner) или
    «Участвует/участник» (participant); без маркера — participant. Повтор номера в строке
    схлопывается, owner побеждает. Фрагмент — текст от номера до конца строки.
    """
    if not text:
        return []
    markers = [
        (m.start(), OWNER if m.group().lower().startswith("владе") else PARTICIPANT)
        for m in _ROLE_MARKER_RE.finditer(text)
    ]
    links: dict[str, tuple[str, str]] = {}
    for m in _PROCESS_NUMBER_RE.finditer(text):
        role = PARTICIPANT
        for pos, r in markers:
            if pos > m.start():
                break
            role = r
        number = m.group().rstrip(".")
        end = text.find("\n", m.start())
        raw = text[m.start() : end if end >= 0 else len(text)].strip()[:500]
        prev = links.get(number)
        if prev is None or (role == OWNER and prev[0] != OWNER):
            links[number] = (role, prev[1] if prev else raw)
    return [(n, r, raw) for n, (r, raw) in links.items()]


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower())


def _n(value: object) -> int | None:
    text = clean(value)
    if text.isdigit():
        return int(text)
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def parse_fm_xlsx(data: bytes) -> list[dict[str, Any]]:
    cols: dict[str, int] | None = None
    out: list[dict[str, Any]] = []
    for idx, row in enumerate(open_sheet_rows(data, SHEET), start=1):
        if cols is None:
            heads = [_head(c) for c in row]
            cand = {f: heads.index(n) for f, ns in _COLUMNS.items() for n in ns if n in heads}
            if "n" in cand:
                cols = cand
            elif idx >= 10:
                break
            continue
        n = _n(row[cols["n"]]) if cols["n"] < len(row) else None
        if n is None:  # примечания и пустые служебные строки
            continue
        rec: dict[str, Any] = {"n": n}
        for f in _COLUMNS:
            if f != "n":
                i = cols.get(f)
                rec[f] = (clean(row[i]) or None) if i is not None and i < len(row) else None
        out.append(rec)
    if cols is None:
        raise XlsxError(f"На листе «{SHEET}» не найдена колонка «№ п/п»")
    return out


async def import_fm(
    session: AsyncSession, contour: str, file_name: str, data: bytes, user_id: Any
) -> dict[str, Any]:
    check_upload(file_name, data)
    try:
        rows = await asyncio.to_thread(parse_fm_xlsx, data)
    except XlsxError:
        raise
    except Exception as exc:
        log.error("fm_import_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать файл функциональной матрицы", 400) from None
    if not rows:
        raise XlsxError("На листе «Функциональная матрица» нет строк с № п/п")

    linked = set(
        (
            await session.execute(
                select(Position.fm_row_n).where(
                    Position.contour == contour, Position.fm_row_n.is_not(None)
                )
            )
        )
        .scalars()
        .all()
    )
    ns = {r["n"] for r in rows}
    matched = len(ns & linked)
    imp = FmImport(
        contour=contour,
        file_name=file_name[:300],
        uploaded_by=user_id,
        rows_count=len(rows),
        matched=matched,
        unmatched=len(ns) - matched,
    )
    session.add(imp)
    await session.flush()
    fm_rows = [FmRow(import_id=imp.id, **r) for r in rows]
    session.add_all(fm_rows)
    await session.flush()

    known = set(
        (await session.execute(select(Process.number).where(Process.contour == contour))).scalars()
    )
    counts = {OWNER: 0, PARTICIPANT: 0}
    unmatched: set[str] = set()
    for fm_row in fm_rows:
        for number, role, raw in parse_process_links(fm_row.processes):
            session.add(
                FmRowProcess(fm_row_id=fm_row.id, process_number=number, role=role, raw=raw)
            )
            counts[role] += 1
            if number not in known:
                unmatched.add(number)
    await session.commit()
    report = {
        "links_total": counts[OWNER] + counts[PARTICIPANT],
        "links_owner": counts[OWNER],
        "links_participant": counts[PARTICIPANT],
        "unmatched_processes": sorted(unmatched, key=number_key),
    }
    log.info(
        "fm_import",
        extra={
            "import_id": imp.id,
            "contour": contour,
            "rows": len(rows),
            "matched": matched,
            "links": report["links_total"],
            "unmatched_processes": len(unmatched),
        },
    )
    return {
        "id": imp.id,
        "file_name": imp.file_name,
        "rows_count": imp.rows_count,
        "matched": imp.matched,
        "unmatched": imp.unmatched,
        **report,
    }
