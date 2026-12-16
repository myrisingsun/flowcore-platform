import argparse
import asyncio
import getpass
import json
import logging
import sys
from datetime import date
from pathlib import Path

from sqlalchemy.exc import IntegrityError

from app.core.config import get_settings
from app.core.contours import CONTOUR_CODES, DEVELOPER, RISK_CONTOURS
from app.core.logging import configure_logging
from app.core.rbac import Role
from app.db.session import get_engine, get_sessionmaker
from app.services import auth as auth_service
from app.services.seed import load_seed

log = logging.getLogger(__name__)


def _read_password() -> str:
    if sys.stdin.isatty():
        password = getpass.getpass("Пароль: ")
        if getpass.getpass("Повторите пароль: ") != password:
            raise SystemExit("Пароли не совпадают")
        return password
    return sys.stdin.readline().rstrip("\n")


async def _create_user(
    login: str, role: str, full_name: str | None, contour: str, password: str
) -> None:
    async with get_sessionmaker()() as session:
        try:
            await auth_service.create_user(session, login, password, Role(role), full_name, contour)
        except IntegrityError:
            raise SystemExit(f"Пользователь «{login}» уже существует") from None
        except ValueError as exc:
            raise SystemExit(str(exc)) from None
    if role == Role.ADMIN:
        print(f"Пользователь «{login}» создан, администратор сервиса (все контуры)")
    else:
        print(f"Пользователь «{login}» создан, роль {role} в контуре {contour}")


async def _grant_role(login: str, contour: str | None, role: str) -> None:
    async with get_sessionmaker()() as session:
        try:
            await auth_service.grant_role(session, login, contour, Role(role))
        except ValueError as exc:
            raise SystemExit(str(exc)) from None
    if role == Role.ADMIN:
        print(f"Пользователь «{login}» — администратор сервиса (все контуры)")
    else:
        print(f"Пользователю «{login}» выдана роль {role} в контуре {contour}")


async def _revoke_role(login: str, contour: str) -> None:
    async with get_sessionmaker()() as session:
        try:
            revoked = await auth_service.revoke_role(session, login, contour)
        except ValueError as exc:
            raise SystemExit(str(exc)) from None
    if not revoked:
        raise SystemExit(f"У пользователя «{login}» нет роли в контуре {contour}")
    print(f"У пользователя «{login}» снята роль в контуре {contour}")


async def _load_seed(path: Path, contour: str) -> None:
    async with get_sessionmaker()() as session:
        report = await load_seed(session, path, contour)
    print(f"Контур {contour}")
    for name, count in report.created.items():
        print(f"{name}: добавлено {count}")


async def _risk_import_v3(path: Path, contour: str) -> None:
    """Импорт книги рисков v3; печатаются только счётчики (без текстов книги)."""
    from app.services.risk_import import SUMMARY_KEYS, import_v3

    async with get_sessionmaker()() as session:
        data = await asyncio.to_thread(path.read_bytes)
        imp = await import_v3(session, contour, path.name, data, None)
    report = imp.report
    summary = report["summary"]
    print(f"Импорт №{imp.id}, контур {contour}")
    print(", ".join(f"{k}: {summary[k]}" for k in SUMMARY_KEYS))
    print("Зоны: " + ", ".join(f"{k}: {v}" for k, v in summary["zones"].items()))
    new = sum(sh["new"] for sh in report["sheets"])
    changed = sum(sh["changed"] for sh in report["sheets"])
    print(f"Новых записей: {new}, изменённых: {changed}")
    print(
        f"Флагов качества: {report['flags']['total']}, расхождений с файлом: "
        f"{len(report['mismatches'])}, ошибок строк: {len(report['errors'])}"
    )
    print("Несопоставлено: " + ", ".join(f"{k}: {len(v)}" for k, v in report["unmatched"].items()))


async def _risk_digest(contours: list[str], on: date | None, digest: bool | None) -> list[str]:
    """Напоминания и дайджест мероприятий рисков (для cron); печатаются только счётчики.
    Контуры независимы: сбой одного откатывается, пишется в журнал (контур и класс
    исключения) и не мешает остальным; возвращает контуры, завершившиеся сбоем."""
    from app.services.risk_notifications import run

    failed: list[str] = []
    for contour in contours:
        async with get_sessionmaker()() as session:
            try:
                res = await run(session, contour, on, digest=digest)
            except Exception as exc:
                try:
                    await session.rollback()
                except Exception as rb:
                    log.error(
                        "risk_digest_rollback_failed",
                        extra={"contour": contour, "error": type(rb).__name__},
                    )
                log.error(
                    "risk_digest_failed",
                    extra={"contour": contour, "error": type(exc).__name__},
                )
                failed.append(contour)
                continue
        d = res["digest"]
        summary = (
            f"дайджест {d['key']} ({'создан' if d['created'] else 'обновлён'}): "
            f"просрочено {d['overdue']}, срок ≤ 7 дней {d['due_soon']}, "
            f"ждёт подтверждения {d['awaiting_confirmation']}"
            if d
            else "дайджест не формировался"
        )
        print(f"Контур {contour}, {res['on']}: напоминаний {res['reminders_created']}; {summary}")
    return failed


async def _risk_evidence_gc(dry_run: bool) -> None:
    """Очистка тома доказательств: файлы без записи в БД и *.tmp старше часа."""
    from app.services.risk_evidence import collect_garbage

    async with get_sessionmaker()() as session:
        stats = await collect_garbage(session, dry_run)
    verb = "к удалению" if dry_run else "удалено"
    print(
        f"Файлов без записи в БД {verb}: {stats['orphans']}, недописанных *.tmp {verb}: "
        f"{stats['tmp']}, оставлено: {stats['kept']}"
    )


async def _jobs_worker() -> None:
    """Обработчик очереди заданий (сервис worker): до остановки процесса."""
    from app.services.jobs_worker import serve

    await serve(get_sessionmaker())


def _export_openapi(path: Path) -> None:
    from app.main import create_app

    schema = create_app().openapi()
    path.write_text(json.dumps(schema, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"OpenAPI записан: {path}")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    cu = sub.add_parser(
        "create-user", help="создать пользователя (пароль — интерактивно или из stdin)"
    )
    cu.add_argument("--login", required=True, help="латиница, цифры и . _ @ -, до 100 символов")
    cu.add_argument("--role", required=True, choices=[r.value for r in Role])
    cu.add_argument("--full-name")
    cu.add_argument("--contour", choices=CONTOUR_CODES, default=DEVELOPER)
    gr = sub.add_parser(
        "grant-role",
        help="выдать или изменить роль пользователя в контуре; admin — администратор сервиса "
        "во всех контурах (ADR-22). Флаг администратора снимается только на экране "
        "«Пользователи» (последнего администратора разжаловать нельзя)",
    )
    gr.add_argument("--login", required=True)
    gr.add_argument(
        "--contour", choices=CONTOUR_CODES, help="контур роли; для admin не нужен и не проверяется"
    )
    gr.add_argument("--role", required=True, choices=[r.value for r in Role])
    rr = sub.add_parser(
        "revoke-role",
        help="снять роль пользователя в контуре (calc_user / viewer); флаг администратора "
        "сервиса снимается только на экране «Пользователи»",
    )
    rr.add_argument("--login", required=True)
    rr.add_argument("--contour", required=True, choices=CONTOUR_CODES)
    ls = sub.add_parser("load-seed", help="загрузить справочники из каталога seed в контур")
    ls.add_argument("path", type=Path)
    ls.add_argument("--contour", choices=CONTOUR_CODES, default=DEVELOPER)
    ri = sub.add_parser("risk-import-v3", help="импорт книги «Матрица управления рисками v3»")
    ri.add_argument("path", type=Path)
    ri.add_argument("--contour", required=True, choices=sorted(RISK_CONTOURS))
    rd = sub.add_parser(
        "risk-digest",
        help="уведомления по мероприятиям рисков: напоминания за N дней и еженедельный "
        "дайджест (в день недели из настроек контура) — в ленту сервиса и журнал",
    )
    rd.add_argument("--contour", choices=sorted(RISK_CONTOURS), action="append")
    rd.add_argument("--date", type=date.fromisoformat, help="дата формирования (ГГГГ-ММ-ДД)")
    mode = rd.add_mutually_exclusive_group()
    mode.add_argument("--digest", dest="digest", action="store_const", const=True,
                      help="сформировать дайджест независимо от дня недели")  # fmt: skip
    mode.add_argument("--no-digest", dest="digest", action="store_const", const=False,
                      help="только напоминания")  # fmt: skip
    gc = sub.add_parser(
        "risk-evidence-gc",
        help="очистка тома доказательств рисков: файлы без записи в БД и *.tmp старше часа",
    )
    gc.add_argument("--dry-run", action="store_true", help="только подсчитать, не удалять")
    sub.add_parser(
        "jobs-worker",
        help="обработчик очереди заданий (ДИ в DOCX / PDF): при старте прерванные задания — "
        "снова в очередь, без заданий — пауза 3 с, раз в час — удаление результатов старше 7 дней",
    )
    eo = sub.add_parser("export-openapi", help="записать OpenAPI-схему в файл")
    eo.add_argument("path", type=Path, nargs="?", default=Path("openapi.json"))
    args = parser.parse_args(argv)

    if args.command == "export-openapi":
        _export_openapi(args.path)  # БД и окружение не нужны
        return

    if args.command == "load-seed" and not args.path.is_dir():
        raise SystemExit(f"Каталог seed не найден: {args.path}")
    if args.command == "risk-import-v3" and not args.path.is_file():
        raise SystemExit(f"Файл не найден: {args.path}")
    configure_logging(get_settings().LOG_LEVEL)

    async def run() -> None:
        try:
            if args.command == "create-user":
                await _create_user(
                    args.login, args.role, args.full_name, args.contour, _read_password()
                )
            elif args.command == "grant-role":
                await _grant_role(args.login, args.contour, args.role)
            elif args.command == "revoke-role":
                await _revoke_role(args.login, args.contour)
            elif args.command == "risk-import-v3":
                await _risk_import_v3(args.path, args.contour)
            elif args.command == "risk-digest":
                contours = args.contour or sorted(RISK_CONTOURS)
                failed = await _risk_digest(contours, args.date, args.digest)
                if failed:
                    print(f"Сбой дайджеста в контурах: {', '.join(failed)}", file=sys.stderr)
                    raise SystemExit(1)
            elif args.command == "risk-evidence-gc":
                await _risk_evidence_gc(args.dry_run)
            elif args.command == "jobs-worker":
                await _jobs_worker()
            else:
                await _load_seed(args.path, args.contour)
        finally:
            await get_engine().dispose()

    asyncio.run(run())


if __name__ == "__main__":
    main()
