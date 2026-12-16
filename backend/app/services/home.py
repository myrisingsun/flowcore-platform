"""Главная страница контура (спринт 23): сводка, собранная существующими сервисами разделов.

Блоки независимы: каждый собирается в своей точке сохранения (SAVEPOINT), ошибка блока
откатывает только её, пишется в лог (имя блока и тип исключения, без ПДн) и попадает в поле
error блока; остальные блоки ответа собираются. ФИО в сводку не попадают (ADR-07)."""

from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import now_local, today_local
from app.core.contours import RISK_CONTOURS, calc_available
from app.core.logging import get_logger
from app.db.models import OrgImport, User
from app.db.risk_models import RiskImport
from app.domain.risk.text import mask_person_names
from app.services import (
    it_maturity,
    it_systems,
    maturity,
    org_import,
    process_import,
    reference,
    requests,
    risk_actions,
    risk_analytics,
    risk_committee,
    risk_common,
    risk_linking,
    risk_notifications,
)
from app.services.requests import RegistryFilter

log = get_logger(__name__)
BLOCK_FAILED = "Блок временно недоступен"
LATEST = 5  # последних запросов и изменений журнала
# поля строки реестра запросов; инициатор (свободный текст, может быть ФИО) — не отдаётся
REQUEST_FIELDS = ("id", "number", "request_date", "object_name", "latest_version_id",
                  "version_no", "delta_units", "delta_fte")  # fmt: skip

Block = Callable[[], Awaitable[dict[str, Any]]]


async def _block(session: AsyncSession, contour: str, name: str, build: Block) -> dict[str, Any]:
    try:
        async with session.begin_nested():
            return await build()
    except Exception as exc:  # ошибка блока не роняет сводку
        log.warning(
            "home_block_failed",
            extra={"block": name, "contour": contour, "error_type": type(exc).__name__},
        )
        # только общий текст: сообщение исключения (в т.ч. AppError) в ответ не попадает
        return {"available": False, "error": BLOCK_FAILED}


# ---------- блоки разделов ----------


async def _requests(session: AsyncSession, contour: str) -> dict[str, Any]:
    stats = await requests.request_stats(session, contour, None)
    page = await requests.list_requests(session, contour, RegistryFilter(), LATEST, 0)
    latest = [{k: r[k] for k in REQUEST_FIELDS} for r in page["items"]]
    return {"available": bool(page["total"]), **stats, "latest": latest}


async def _structure(session: AsyncSession, contour: str) -> dict[str, Any]:
    import_id = await org_import.latest_import_id(session, contour)
    imp = await session.get(OrgImport, import_id) if import_id else None
    tree = await reference.structure_tree(session, contour)
    units = [
        {"id": b["business_unit"]["id"], "name": b["business_unit"]["name"],
         "fact_total": b["fact_total"]}
        for b in tree
    ]  # fmt: skip
    return {
        "available": imp is not None,
        "import_id": imp.id if imp else None,
        "structure_date": imp.structure_date if imp else None,
        "imported_at": imp.created_at if imp else None,
        "fact_total": sum(u["fact_total"] for u in units),
        "business_units": units,
    }


async def _processes(session: AsyncSession, contour: str) -> dict[str, Any]:
    rows = await process_import.list_processes(session, contour)
    m = (await maturity.axes(session, contour, None))["overall"]
    it = (await it_maturity.axes(session, contour, None))["overall"]
    return {
        "available": bool(rows),
        "total": len(rows),
        "needs_clarification": sum(1 for p in rows if p.needs_clarification),
        "maturity": {k: m[k] for k in ("avg", "assessed", "total")},
        "it_maturity": {k: it[k] for k in ("avg", "assessed", "total", "zones")},
    }


async def _it_systems(session: AsyncSession, contour: str) -> dict[str, Any]:
    active = len(await it_systems.list_systems(session, contour, active=True))
    return {"available": bool(active), "active": active}


async def _audit(session: AsyncSession, contour: str) -> dict[str, Any]:
    """Последние записи журнала — как /audit: все сущности для любой роли (ADR-22)."""
    page = await reference.audit(session, contour, None, None, None, LATEST, 0)
    items = [
        {"at": i["ts"], "entity": i["entity"], "entity_key": i["entity_key"],
         "field": i["field"], "author_login": i["user_login"]}
        for i in page["items"]
    ]  # fmt: skip
    return {"available": bool(items), "total": page["total"], "items": items}


# ---------- модуль рисков ----------


class _Shared:
    """Общие загрузки контура для блоков рисков одного ответа: справочные данные мероприятий
    (load_refs — риски, текущие оценки, связи), лёгкие записи мероприятий и меры рисков —
    по одному разу на ответ, в блоке, который обратился первым (на 20 000 мер каждая
    загрузка заметна). Ошибка загрузки — ошибка обратившегося блока; следующий блок
    пробует снова."""

    def __init__(self, session: AsyncSession, contour: str) -> None:
        self.session, self.contour = session, contour
        self._refs: risk_actions.Refs | None = None
        self._light: list[risk_actions.LightAction] | None = None

    async def refs(self) -> risk_actions.Refs:
        if self._refs is None:
            # на главной строк мероприятий нет: только связи, риски и зоны
            self._refs = await risk_actions.load_refs(self.session, self.contour, rows=False)
        return self._refs

    async def light(self) -> list[risk_actions.LightAction]:
        if self._light is None:
            self._light = await risk_actions.light_actions(self.session, self.contour)
        return self._light


async def _risk_register(
    session: AsyncSession, contour: str, filters: dict[str, Any], sh: _Shared
) -> dict[str, Any]:
    refs = await sh.refs()
    links = risk_analytics.act_links(await sh.light(), refs.action_risks)
    s = await risk_analytics.build(
        session, contour, "current", None, filters, links, refs.risks.values()
    )
    d = risk_analytics.dashboard_counts(s, await risk_analytics.open_questions(session, contour))
    h = risk_analytics.heatmap_of(s)
    return {
        "available": bool(d["total"]),
        **{k: d[k] for k in ("total", "by_zone", "no_plan", "overdue_actions",
                             "risks_with_flags", "open_flags", "open_questions")},
        "heatmap": [
            {k: c[k] for k in ("code", "level", "probability_code", "zone_code", "count")}
            for c in h["cells"]
        ],
        "heatmap_outside": h["outside"],
    }  # fmt: skip


async def _execution(session: AsyncSession, contour: str) -> dict[str, Any]:
    m = await risk_actions.action_metrics(session, contour)
    return {
        "available": bool(m["total"]),
        **{k: m[k] for k in ("total", "on_time_share", "overdue", "without_responsible")},
    }


async def _my_tasks(session: AsyncSession, contour: str, user: User, sh: _Shared) -> dict[str, Any]:
    out = await risk_actions.my_task_counts(
        session, contour, user, refs=await sh.refs(), light=await sh.light()
    )
    return {"available": any(out["counts"].values()), **out}


async def _notifications(session: AsyncSession, contour: str, user: User) -> dict[str, Any]:
    unread = (await risk_notifications.feed(session, contour, user, True, 0))["unread"]
    return {"available": bool(unread), "unread": unread}


def _meeting(m: dict[str, Any] | None) -> dict[str, Any] | None:
    if m is None:
        return None
    # номер протокола — свободный текст: ФИО (если введены) маскируются, как в пакете к комитету
    return {
        "id": m["id"],
        "meeting_date": m["meeting_date"],
        "protocol_ref": mask_person_names(m["protocol_ref"]) or None,
        "records": m["records"],
    }


async def _committee(session: AsyncSession, contour: str) -> dict[str, Any]:
    today = today_local()
    dated = [m for m in await risk_committee.list_meetings(session, contour) if m["meeting_date"]]
    upcoming = min(
        (m for m in dated if m["meeting_date"] >= today),
        key=lambda m: (m["meeting_date"], m["id"]),
        default=None,
    )
    last = max(
        (m for m in dated if m["meeting_date"] < today),
        key=lambda m: (m["meeting_date"], m["id"]),
        default=None,
    )
    return {
        "available": bool(upcoming or last),
        "upcoming": _meeting(upcoming),
        "last": _meeting(last),
    }


async def _linking(session: AsyncSession, contour: str, sh: _Shared) -> dict[str, Any]:
    refs = await sh.refs()
    unmatched = await risk_linking.unmatched_counts(session, contour, refs.risks.values())
    return {"available": True, "unmatched": unmatched}


async def _risks(
    session: AsyncSession,
    contour: str,
    user: User,
    slice_filters: dict[str, Any],
) -> dict[str, Any]:
    async def loaded() -> dict[str, Any]:
        n = await session.scalar(
            select(func.count()).select_from(RiskImport).where(RiskImport.contour == contour)
        )
        return {"available": bool(n), "loaded": bool(n)}

    out = await _block(session, contour, "risks", loaded)
    if not out.get("loaded"):
        return out

    def run(name: str, build: Block) -> Awaitable[dict[str, Any]]:
        return _block(session, contour, f"risks.{name}", build)

    sh = _Shared(session, contour)
    # методология, должности и текущие оценки — один раз на ответ для всех блоков рисков
    with risk_common.request_memo(session):
        out["registry"] = await run(
            "registry", lambda: _risk_register(session, contour, slice_filters, sh)
        )
        out["execution"] = await run("execution", lambda: _execution(session, contour))
        out["my_tasks"] = await run("my_tasks", lambda: _my_tasks(session, contour, user, sh))
        out["notifications"] = await run(
            "notifications", lambda: _notifications(session, contour, user)
        )
        out["committee"] = await run("committee", lambda: _committee(session, contour))
        out["linking"] = await run("linking", lambda: _linking(session, contour, sh))
    return out


# ---------- сводка ----------


async def summary(
    session: AsyncSession,
    contour: str,
    role: str,
    user: User,
    slice_filters: dict[str, Any],
) -> dict[str, Any]:
    """Сводка главной. slice_filters — фильтры реестра рисков по умолчанию (без
    ограничений), как у GET /risk/analytics/dashboard без параметров."""

    def run(name: str, build: Block) -> Awaitable[dict[str, Any]]:
        return _block(session, contour, name, build)

    generated_at: datetime = now_local()
    out: dict[str, Any] = {"contour": contour, "role": role, "generated_at": generated_at}
    out["requests"] = (
        await run("requests", lambda: _requests(session, contour))
        if calc_available(contour)
        else None
    )
    out["structure"] = await run("structure", lambda: _structure(session, contour))
    out["processes"] = await run("processes", lambda: _processes(session, contour))
    out["it_systems"] = await run("it_systems", lambda: _it_systems(session, contour))
    out["audit"] = await run("audit", lambda: _audit(session, contour))
    out["risks"] = (
        await _risks(session, contour, user, slice_filters)
        if contour in RISK_CONTOURS  # любая роль контура: блоки только для чтения (ADR-22)
        else None
    )
    return out
