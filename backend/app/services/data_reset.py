"""Очистка всех данных сервиса и демо-набор (S49, ADR-38).

Только администратор сервиса и только при флаге сервера ALLOW_DATA_RESET. Данные обоих
контуров и конфигурация расчёта стираются одним TRUNCATE по явному списку — без CASCADE
(ни одна сохраняемая таблица не ссылается на стираемые) и без RESTART IDENTITY (id не
повторяются, кэши других процессов не отдадут старое по новому id). Затем загружается
нейтральный seed, в режиме demo — демо-набор. Сохраняются пользователи и их роли, настройки
интерфейса, логотипы, настройки и изображения сервиса; из change_log — записи user, service
и branding. Блокировку таблиц берёт сам TRUNCATE (ACCESS EXCLUSIVE) с lock_timeout, jobs —
раньше, до проверки заданий; второй сброс в том же процессе отсекает _RESET_LOCK. В лог —
режим, id пользователя и счётчики, без ФИО и названий."""

import asyncio
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

from sqlalchemy import delete, func, not_, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.contours import CONTOUR_CODES, DEVELOPER, MC
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, Job, OrgRow, Process, Request, User
from app.db.risk_models import Risk
from app.demo.fill import fill_demo
from app.demo.seed import load_neutral_seed
from app.services.org_import import latest_import_id
from app.services.orgchart import vacant_sql
from app.services.orgchart_cache import invalidate_cache

log = get_logger(__name__)

Mode = Literal["empty", "demo"]

# не стираются; alembic_version — вне метаданных
PRESERVED_TABLES: frozenset[str] = frozenset(
    {
        "contours",
        "users",
        "user_contour_roles",
        "ui_preferences",
        "branding",
        "service_settings",
        "service_images",
        "change_log",  # частично: остаются KEEP_LOG_ENTITIES
    }
)
# стираются одним TRUNCATE; новая таблица без решения роняет test_tables_split_covers_metadata
RESET_TABLES: tuple[str, ...] = (
    "business_units",
    "calc_results",
    "calc_versions",
    "control_point",
    "drivers",
    "external_party",
    "fm_imports",
    "fm_row_processes",
    "fm_rows",
    "gate_artifact",
    "gate_artifact_condition",
    "it_system_functions",
    "it_systems",
    "jd_templates",
    "jobs",
    "legal_imports",
    "legal_positions",
    "org_imports",
    "org_rows",
    "positions",
    "process_applicability",
    "process_artifact",
    "process_assessments",
    "process_condition",
    "process_condition_value",
    "process_control_point",
    "process_diagrams",
    "process_edit",
    "process_flow",
    "process_flow_condition",
    "process_imports",
    "process_it_assessments",
    "process_it_systems",
    "process_link",
    "process_output",
    "process_role",
    "process_scenario",
    "process_scenario_value",
    "process_stage",
    "processes",
    "project_gate",
    "project_stage",
    "requests",
    "settings",
    "subdivisions",
    "user_notifications",
    "risk.action_due_changes",
    "risk.action_evidence",
    "risk.action_legal_entities",
    "risk.action_risks",
    "risk.action_types",
    "risk.actions",
    "risk.calibration_questions",
    "risk.categories",
    "risk.checklist_areas",
    "risk.checklist_categories",
    "risk.checklist_item_risks",
    "risk.checklist_items",
    "risk.committee_meetings",
    "risk.committee_records",
    "risk.consequence_criteria",
    "risk.consequence_levels",
    "risk.consequence_types",
    "risk.data_quality_flags",
    "risk.export_reimports",
    "risk.exports",
    "risk.fin_thresholds",
    "risk.grade_rule_positions",
    "risk.grade_rule_risks",
    "risk.grade_rules",
    "risk.grades",
    "risk.kri",
    "risk.legal_entities",
    "risk.match_aliases",
    "risk.methodology_versions",
    "risk.notification_settings",
    "risk.notifications",
    "risk.objects",
    "risk.origins",
    "risk.position_assignments",
    "risk.probability_scale",
    "risk.question_risks",
    "risk.risk_assessments",
    "risk.risk_consequence_types",
    "risk.risk_imports",
    "risk.risk_legal_entities",
    "risk.risk_processes",
    "risk.risk_statuses",
    "risk.risk_tasks",
    "risk.risk_vnd",
    "risk.risks",
    "risk.snapshots",
    "risk.sources",
    "risk.violation_groups",
    "risk.vnd",
    "risk.zone_map",
    "risk.zones",
)
LOCK_TIMEOUT = "5s"  # ожидание блокировки каждой таблицы TRUNCATE; читается при вызове
KEEP_LOG_ENTITIES = ("user", "service", "branding")
ACTIVE_JOBS = ("queued", "running")
# lock_not_available (lock_timeout) и deadlock_detected — таблицы заняты другой операцией
_LOCK_CONFLICTS = frozenset({"55P03", "40P01"})
_RESET_LOCK = asyncio.Lock()

DISABLED = "Очистка данных на этом сервере выключена"
IN_PROGRESS = "Очистка уже идёт"
JOBS_ACTIVE = "Идёт подготовка документов — дождитесь окончания заданий"
BUSY = "Сервис занят: идёт загрузка или другая операция. Повторите через минуту"


@dataclass(frozen=True)
class ContourData:
    code: str
    employees: int
    processes: int
    requests: int
    risks: int


@dataclass(frozen=True)
class DataState:
    allowed: bool
    jobs_active: int
    contours: list[ContourData]


async def _count(session: AsyncSession, model: type[Process | Request | Risk], code: str) -> int:
    stmt = select(func.count()).select_from(model).where(model.contour == code)
    return (await session.execute(stmt)).scalar_one()


async def _jobs_active(session: AsyncSession) -> int:
    stmt = select(func.count()).select_from(Job).where(Job.status.in_(ACTIVE_JOBS))
    return (await session.execute(stmt)).scalar_one()


async def _contour_data(session: AsyncSession, code: str) -> ContourData:
    employees = 0
    import_id = await latest_import_id(session, code)
    if import_id is not None:
        stmt = (
            select(func.count())
            .select_from(OrgRow)
            .where(OrgRow.import_id == import_id, not_(vacant_sql(OrgRow.fio.expression)))
        )
        employees = (await session.execute(stmt)).scalar_one()
    return ContourData(
        code=code,
        employees=employees,
        processes=await _count(session, Process, code),
        requests=await _count(session, Request, code),
        risks=await _count(session, Risk, code),
    )


async def data_state(session: AsyncSession) -> DataState:
    """Флаг сервера, активные задания всех контуров и счётчики контуров developer, mc."""
    return DataState(
        allowed=get_settings().ALLOW_DATA_RESET,
        jobs_active=await _jobs_active(session),
        contours=[await _contour_data(session, code) for code in (DEVELOPER, MC)],
    )


def ensure_allowed() -> None:
    """Флаг сервера ALLOW_DATA_RESET; без него — 403. Роут вызывает до разбора тела."""
    if not get_settings().ALLOW_DATA_RESET:
        raise AppError(403, DISABLED)


def remove_files(root: Path) -> int:
    """Удаляет файлы и символические ссылки в root/<контур>/ — без обхода вложенных каталогов.
    Ссылки не разыменовываются (удаляется сама ссылка), каталоги остаются, каталог контура —
    ссылка или его нет — пропускается. Возвращает число удалённых."""
    removed = 0
    for code in CONTOUR_CODES:
        folder = root / code
        if folder.is_symlink() or not folder.is_dir():
            continue
        for entry in folder.iterdir():
            if entry.is_symlink() or entry.is_file():
                entry.unlink(missing_ok=True)
                removed += 1
    return removed


async def _wipe(session: AsyncSession, user_id: uuid.UUID, mode: Mode) -> None:
    """Одна транзакция: блокировка jobs, проверка заданий, TRUNCATE, журнал, запись о сбросе,
    commit. jobs блокируется до подсчёта (EXCLUSIVE: чтение можно, новые задания — нет), чтобы
    задание, поставленное между проверкой и TRUNCATE, не стёрлось."""
    try:
        await session.execute(select(func.set_config("lock_timeout", LOCK_TIMEOUT, True)))
        await session.execute(text("LOCK TABLE jobs IN EXCLUSIVE MODE"))
        if await _jobs_active(session):
            await session.rollback()
            raise AppError(409, JOBS_ACTIVE)
        await session.execute(text("TRUNCATE TABLE " + ", ".join(RESET_TABLES)))
        await session.execute(delete(ChangeLog).where(ChangeLog.entity.not_in(KEEP_LOG_ENTITIES)))
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) not in _LOCK_CONFLICTS:
            raise
        await session.rollback()
        raise AppError(409, BUSY) from None
    session.add(
        ChangeLog(
            contour=DEVELOPER,
            user_id=user_id,
            entity="service",
            entity_key="data",
            field=f"reset_{mode}",
            old_value=None,
            new_value=None,
        )
    )
    await session.commit()


async def reset_data(session: AsyncSession, user: User, mode: Mode) -> DataState:
    """Стирает данные обоих контуров и файлы заданий и доказательств, загружает нейтральный
    seed, в режиме demo — демо-набор. Сбой после commit очистки (файлы, seed, демо) её не
    откатывает, а загрузки коммитят сами — часть примера может остаться: восстановление —
    повторный сброс."""
    ensure_allowed()  # роут проверил раньше; здесь — для прямых вызовов сервиса
    if _RESET_LOCK.locked():
        raise AppError(409, IN_PROGRESS)
    async with _RESET_LOCK:
        user_id = user.id
        await _wipe(session, user_id, mode)
        invalidate_cache()  # сразу после commit: дальше любой шаг может упасть
        settings = get_settings()
        files = 0
        step = "files"
        try:
            for root in (settings.JOBS_DIR, settings.RISK_EVIDENCE_DIR):
                files += await asyncio.to_thread(remove_files, Path(root))
            step = "seed"
            await load_neutral_seed(session)
            if mode == "demo":
                step = "demo"
                await fill_demo(session, user)
        except Exception as exc:
            log.error(
                "data_reset_load_failed",
                extra={
                    "mode": mode,
                    "user_id": str(user_id),
                    "step": step,
                    "error_type": type(exc).__name__,
                },
            )
            raise
        state = await data_state(session)
    log.info(
        "data_reset",
        extra={
            "mode": mode,
            "user_id": str(user_id),
            "files_removed": files,
            "contours": {
                c.code: {k: v for k, v in asdict(c).items() if k != "code"} for c in state.contours
            },
        },
    )
    return state
