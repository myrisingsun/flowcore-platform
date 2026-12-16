"""Пакет к комитету по рискам (спринт 21, FR-E-07): ZIP по снимку заседания — книга «v3+»
на дату снимка, тепловая карта PDF, мероприятия с просрочками (xlsx), черновик протокола
DOCX (риски со сменой зоны между предыдущим и этим снимком, записи K-NNN заседания,
решения о принятии рисков).

PDF тепловой карты строится на сервере библиотекой fpdf2 (чистый Python, без браузера)
со шрифтом Open Sans (templates/fonts, лицензия OFL) и цветами зон дизайн-кода (--risk-*
из frontend/src/styles/tokens.css). ФИО в пакет не попадают: тексты владельцев и
ответственных — без скобок и ФИО; свободные тексты (номер протокола, названия рисков и
мероприятий, назначение мероприятий, тексты записей) — с маскированием; участники заседания
хранятся маскированными (маскируются ещё раз). Время пакета — по поясу сервиса (TIMEZONE)."""

import io
import zipfile
from datetime import date, datetime
from typing import Any

from fpdf import FPDF
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import now_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import User
from app.domain.risk import mask_person_names
from app.domain.risk.analytics import CHANGED, SAME, snapshot_diff
from app.domain.risk.scoring import ZONE_ORDER
from app.services import risk_analytics, risk_committee, risk_export
from app.services.documents import TEMPLATES_DIR, ZIP_EPOCH, doc_brand, render_docx
from app.services.export import _new_workbook, _table, _workbook_bytes
from app.services.risk_common import Journal

log = get_logger(__name__)

PROTOCOL_TEMPLATE = "risk_protocol.docx"
FONTS = TEMPLATES_DIR / "fonts"
FONT_REGULAR, FONT_BOLD = FONTS / "OpenSans_400Regular.ttf", FONTS / "OpenSans_600SemiBold.ttf"
DASH = "—"
# цвета зон дизайн-кода (frontend/src/styles/tokens.css): основной и фон -100
ZONE_COLORS: dict[str, tuple[str, str]] = {
    "green": ("#56705a", "#e9efe7"),
    "yellow": ("#7f6a1e", "#f3eedc"),
    "orange": ("#9a5a2c", "#f6ebe2"),
    "red": ("#8e3b35", "#f5e7e5"),
}
NO_ZONE = ("#737577", "#e9e9ea")  # --grey-500, --grey-100
TEXT = "#24282a"  # --ink-900


def _d(value: date | None) -> str:
    return f"{value:%d.%m.%Y}" if value else DASH


def _s(value: Any) -> str:
    return DASH if value in (None, "", []) else str(value)


# ---------- тепловая карта PDF ----------


def _rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _fit(pdf: FPDF, text: str, width: float) -> str:
    """Текст, укороченный до ширины (с «…»)."""
    if pdf.get_string_width(text) <= width:
        return text
    while text and pdf.get_string_width(text + "…") > width:
        text = text[:-1]
    return text + "…"


def heatmap_pdf(data: dict[str, Any], title: str, stamp: datetime, author: str) -> bytes:
    """Сетка 5×5 (уровень последствий × вероятность): цвет зоны ячейки, число рисков и код
    ячейки; заголовок, дата, методология, легенда зон с числом рисков."""
    pdf = FPDF(orientation="L", unit="mm", format="A4")
    pdf.set_creation_date(stamp)
    pdf.set_author(author)
    pdf.set_title(title)
    pdf.add_font("OpenSans", "", str(FONT_REGULAR))
    pdf.add_font("OpenSans", "B", str(FONT_BOLD))
    pdf.set_auto_page_break(False)
    pdf.add_page()
    pdf.set_text_color(*_rgb(TEXT))
    pdf.set_font("OpenSans", "B", 16)
    pdf.cell(0, 9, title, new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("OpenSans", "", 10)
    pdf.cell(
        0, 6, f"Методология v{data['version_number']} · рисков {data['total']}"
        + (f" · без оценки {data['outside']}" if data["outside"] else ""),
        new_x="LMARGIN", new_y="NEXT",
    )  # fmt: skip
    probs = [p["code"] for p in data["probabilities"]]
    by_code = {c["code"]: c for c in data["cells"]}
    label_w, cell_w, cell_h = 62.0, 36.0, 24.0
    x0, y0 = pdf.l_margin, pdf.get_y() + 6
    pdf.set_font("OpenSans", "B", 9)
    pdf.set_xy(x0, y0)
    pdf.cell(label_w, 7, "Уровень последствий / вероятность")
    for i, p in enumerate(probs):
        pdf.set_xy(x0 + label_w + i * cell_w, y0)
        pdf.cell(cell_w, 7, p, align="C")
    y = y0 + 8
    for lv in data["levels"]:
        pdf.set_font("OpenSans", "", 9)
        pdf.set_text_color(*_rgb(TEXT))
        pdf.set_xy(x0, y + cell_h / 2 - 3)
        pdf.cell(label_w - 2, 6, _fit(pdf, f"{lv['level']}. {lv['name'] or ''}".strip(),
                                      label_w - 3))  # fmt: skip
        for i, p in enumerate(probs):
            c = by_code[f"{p}{lv['level']}"]
            strong, light = ZONE_COLORS.get(c["zone_code"] or "", NO_ZONE)
            x = x0 + label_w + i * cell_w
            pdf.set_fill_color(*_rgb(light))
            pdf.set_draw_color(*_rgb(strong))
            pdf.rect(x, y, cell_w, cell_h, style="DF")
            pdf.set_text_color(*_rgb(strong))
            pdf.set_font("OpenSans", "B", 18)
            pdf.set_xy(x, y + 3)
            pdf.cell(cell_w, 10, str(c["count"]) if c["count"] else "", align="C")
            pdf.set_font("OpenSans", "", 8)
            pdf.set_xy(x, y + cell_h - 8)
            pdf.cell(cell_w, 6, c["code"], align="C")
        y += cell_h
    counts: dict[str, int] = {}
    for c in data["cells"]:
        counts[c["zone_code"] or ""] = counts.get(c["zone_code"] or "", 0) + c["count"]
    y += 6
    pdf.set_font("OpenSans", "", 9)
    for z in data["zones"]:
        strong, light = ZONE_COLORS.get(z["code"], NO_ZONE)
        pdf.set_fill_color(*_rgb(light))
        pdf.set_draw_color(*_rgb(strong))
        pdf.rect(x0, y, 6, 5, style="DF")
        pdf.set_text_color(*_rgb(TEXT))
        pdf.set_xy(x0 + 8, y)
        pdf.cell(0, 5, _fit(pdf, f"{z['name']}: {counts.get(z['code'], 0)}", 250))
        y += 7
    out = pdf.output()
    return bytes(out)


# ---------- мероприятия ----------


def actions_xlsx(actions: list[dict[str, Any]]) -> bytes:
    """Мероприятия рисков снимка: лист «Просроченные» и лист «Все мероприятия» (колонки
    реестра мероприятий выгрузки «v3+»)."""
    columns: list[tuple[str, str | None]] = [(h, None) for h in risk_export.ACTION_HEADER]
    wb, ws = _new_workbook("Просроченные")
    rows = [risk_export.action_cells(a) for a in actions]
    _table(ws, columns, [r for r, a in zip(rows, actions, strict=True) if a["overdue"]], light=True)
    _table(wb.create_sheet("Все мероприятия"), columns, rows, light=True)
    return _workbook_bytes(wb)


# ---------- черновик протокола ----------


def _zone_label(item: dict[str, Any] | None, names: dict[str, str]) -> str:
    if not item or not item.get("priority_code"):
        return DASH
    zone = names.get(item.get("zone_code") or "", item.get("zone_code") or DASH)
    return f"{item['priority_code']} · {zone}"


def _has_zone(item: Any) -> bool:
    return bool(item.get("priority_code")) and item.get("zone_code") in ZONE_ORDER


def protocol_context(
    meeting: rm.CommitteeMeeting | None,
    snap: rm.Snapshot,
    previous: rm.Snapshot | None,
    zone_names: dict[str, str],
    records: list[dict[str, Any]],
    decisions: list[dict[str, Any]],
    stamp: datetime,
) -> dict[str, Any]:
    items = snap.payload.get("risks", [])
    diff = snapshot_diff(previous.payload.get("risks", []) if previous else [], items)
    zone_changes = [r for r in diff.rows if r.a and r.b and r.change not in (SAME, CHANGED)]
    # без оценки в предыдущем снимке, с оценкой в этом — отдельный раздел
    first = [r for r in diff.rows if r.a and r.b and not _has_zone(r.a) and _has_zone(r.b)]
    zones = risk_committee._zones(items)
    return {
        "protocol_ref": _s(risk_export.masked(meeting.protocol_ref) if meeting else None),
        "generated": f"{stamp:%d.%m.%Y}",
        "meeting_date": _d(meeting.meeting_date if meeting else None),
        "participants": _s(mask_person_names(meeting.participants) if meeting else None),
        "snapshot_date": _d(snap.snapshot_date),
        "version": _s((snap.payload.get("version") or {}).get("number")),
        "previous_date": _d(previous.snapshot_date) if previous else "нет (первый снимок)",
        "total": len(items),
        "zones": "; ".join(
            f"{zone_names.get(z, z)} — {n}" for z, n in zones.items() if n and z != "none"
        )  # fmt: skip
        + (f"; без оценки — {zones['none']}" if zones.get("none") else ""),
        "changes_note": (
            f"Сменили зону: {len(zone_changes)}" if previous else "Предыдущего снимка нет"
        ),
        "changes": [
            {
                "code": r.code,
                "name": risk_export.masked((r.b or {}).get("name")) or "",
                "before": _zone_label(dict(r.a or {}), zone_names),
                "after": _zone_label(dict(r.b or {}), zone_names),
                "change": r.change,
            }
            for r in zone_changes
        ],
        "first_note": str(len(first)) if previous else "предыдущего снимка нет",
        "first_assessed": [
            {
                "code": r.code,
                "name": risk_export.masked((r.b or {}).get("name")) or "",
                "after": _zone_label(dict(r.b or {}), zone_names),
            }
            for r in first
        ],
        "new_risks": _s(", ".join(r.code for r in diff.rows if r.a is None) if previous else ""),
        "closed_risks": _s(", ".join(r.code for r in diff.rows if r.b is None)),
        "records": [
            {
                "code": r["code"],
                "risk": _s(r["risk_code"]),
                "event": _s(risk_export.masked(r["event"])),
                "entity": _s(r["legal_entity_name"] or risk_export.masked(r["legal_entity_text"])),
                "priority": _s(r["priority_code"]),
                "status": _s(r["status"]),
                "plan": _s(risk_export.masked(r["plan_text"])),
                "due": _s(risk_export.masked(r["due_text"])),
                "result": _s(risk_export.masked(r["monthly_result"])),
                "escalation": _s(risk_export.masked(r["escalation"])),
            }
            for r in records
        ],
        "decisions": decisions,
    }


async def _previous(session: AsyncSession, contour: str, snap: rm.Snapshot) -> rm.Snapshot | None:
    """Предыдущий снимок контура: последний по дате (и номеру) раньше этого."""
    s = rm.Snapshot
    return await session.scalar(
        select(s)
        .where(
            s.contour == contour,
            s.id != snap.id,
            or_(
                s.snapshot_date < snap.snapshot_date,
                (s.snapshot_date == snap.snapshot_date) & (s.id < snap.id),
            ),
        )
        .order_by(s.snapshot_date.desc(), s.id.desc())
        .limit(1)
    )


async def _decisions(
    session: AsyncSession, contour: str, meeting: rm.CommitteeMeeting | None,
    records: list[dict[str, Any]],
) -> list[dict[str, Any]]:  # fmt: skip
    """Решения заседания: риски, принятые со ссылкой на заседание или его запись K-NNN."""
    if meeting is None:
        return []
    by_id = {r["id"]: r["code"] for r in records}
    conds = [rm.Risk.accepted_meeting_id == meeting.id]
    if by_id:
        conds.append(rm.Risk.accepted_record_id.in_(list(by_id)))
    rows = (
        await session.execute(
            select(rm.Risk)
            .where(rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None), or_(*conds))
            .order_by(rm.Risk.sort, rm.Risk.code)
        )
    ).scalars()
    out = []
    for r in rows:
        ref = by_id.get(r.accepted_record_id or 0)
        out.append(
            {
                "code": r.code,
                "name": risk_export.masked(r.name) or "",
                "decision": f"Риск принят (запись {ref})"
                if ref
                else "Риск принят решением заседания",
            }
        )
    return out


def _zip(files: list[tuple[str, bytes]]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        for name, data in files:
            zi = zipfile.ZipInfo(name, ZIP_EPOCH)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o600 << 16
            zf.writestr(zi, data)
    return out.getvalue()


async def build_package(
    session: AsyncSession, contour: str, snap: rm.Snapshot, meeting: rm.CommitteeMeeting | None,
    user: User,
) -> tuple[bytes, str]:  # fmt: skip
    stamp = now_local()
    day = f"{snap.snapshot_date:%Y-%m-%d}"
    # книга «v3+» на дату снимка (журнал и risk.exports — как у выгрузки книги)
    book, book_name, book_data = await risk_export.export_book_data(
        session, contour, risk_export.ExportParams(snapshot_id=snap.id), user
    )
    sl = await risk_analytics.build(session, contour, "snapshot", [snap.id], {})
    heat = risk_analytics.heatmap_of(sl)
    brand = await doc_brand(session, contour)
    pdf = heatmap_pdf(heat, f"Тепловая карта рисков — снимок от {snap.snapshot_date:%d.%m.%Y}",
                      stamp, brand.author)  # fmt: skip
    codes = {i["code"] for i in snap.payload.get("risks", [])}
    # мероприятия рисков снимка — из данных книги (load_actions с фильтром по кодам)
    actions = [a for a in book_data.actions if set(a["risks"]) & codes]
    records = (
        await risk_committee.list_records(session, contour, meeting_id=meeting.id)
        if meeting
        else []
    )
    zone_names = {z.code: z.name for z in sl.method.zones}
    context = protocol_context(
        meeting,
        snap,
        await _previous(session, contour, snap),
        zone_names,
        records,
        await _decisions(session, contour, meeting, records),
        stamp,
    )
    protocol = render_docx(PROTOCOL_TEMPLATE, context, stamp, brand)
    data = _zip(
        [
            (book_name, book),
            (f"Тепловая карта {day}.pdf", pdf),
            (f"Мероприятия {day}.xlsx", actions_xlsx(actions)),
            (f"Протокол (черновик) {day}.docx", protocol),
        ]
    )
    name = f"Пакет к комитету {contour} {day}.zip"
    Journal(session, contour, user).add(
        "risk_export", "committee_package", "exported", None, name,
        f"Пакет к комитету: снимок {snap.id}"
        + (f", заседание {meeting.id}" if meeting else "")
        + f"; рисков {len(codes)}, записей {len(records)}",
    )  # fmt: skip
    await session.commit()
    log.info(
        "risk_committee_package",
        extra={"contour": contour, "snapshot_id": snap.id, "risks": len(codes)},
    )
    return data, name


async def meeting_package(
    session: AsyncSession, contour: str, meeting_id: int, user: User
) -> tuple[bytes, str]:
    meeting = await risk_committee._meeting(session, contour, meeting_id)
    if meeting.snapshot_id is None:
        raise AppError(409, "У заседания нет снимка матрицы", title="Конфликт")
    snap = await risk_committee._snapshot(session, contour, meeting.snapshot_id)
    return await build_package(session, contour, snap, meeting, user)


async def snapshot_package(
    session: AsyncSession, contour: str, snapshot_id: int, user: User
) -> tuple[bytes, str]:
    """Пакет по снимку: заседание — то, чей это снимок (если есть)."""
    snap = await risk_committee._snapshot(session, contour, snapshot_id)
    m = rm.CommitteeMeeting
    meeting = await session.scalar(  # снимок у нескольких заседаний — последнее по дате
        select(m)
        .where(m.contour == contour, m.snapshot_id == snap.id)
        .order_by(m.meeting_date.desc().nulls_last(), m.id.desc())
        .limit(1)
    )
    return await build_package(session, contour, snap, meeting, user)
