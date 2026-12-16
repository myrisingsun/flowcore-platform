"""Доказательства исполнения мероприятий (FR-A-01, решение 8): файл до 20 МБ или ссылка.

Файл: тип определяется по сигнатуре (PDF, DOCX, XLSX, PNG, JPEG) и должен совпадать с
расширением; офисные файлы — zip без макросов, ActiveX, внедрённых двоичных объектов и
внешних связей (кроме гиперссылок), не zip-бомба (лимиты app.services.xlsx, не больше
10 000 элементов). Хранение — отдельный том: RISK_EVIDENCE_DIR/<контур>/<uuid> (каталог
0700, файл 0600); имя файла — только в БД (на диске и в журнале его нет: там может быть
ФИО). Выдача — attachment, no-store. Ссылка — http(s) без учётных данных и ФИО, хранится
нормализованной. Файлы без записи в БД (сироты) и недописанные *.tmp удаляет
`python -m app.cli risk-evidence-gc`."""

import asyncio
import hashlib
import io
import lzma
import os
import re
import time
import unicodedata
import uuid
import zipfile
import zlib
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from defusedxml import ElementTree
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.contours import RISK_CONTOURS
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import User
from app.domain.risk import contains_person_name, mask_person_names
from app.services.risk_actions import ACTION, NAMES_FORBIDDEN, evidence_out, get_action, no_names
from app.services.risk_common import Journal, logins
from app.services.xlsx import MAX_COMPRESSION_RATIO, MAX_UNPACKED_BYTES

log = get_logger(__name__)

MAX_EVIDENCE_BYTES = 20 * 1024 * 1024
_RATIO_FLOOR = 1024 * 1024
EVIDENCE_NOT_FOUND = "Доказательство не найдено"
BAD_TYPE = (
    "Допускаются файлы PDF, DOCX, XLSX, PNG, JPG; содержимое должно соответствовать расширению"
)
DAMAGED = "Файл повреждён или слишком велик"
ACTIVE_CONTENT = (
    "Файлы с макросами, элементами ActiveX, внедрёнными объектами или внешними связями "
    "не принимаются"
)
MAX_ZIP_MEMBERS = 10_000
_MAX_XML_PART = 2 * 1024 * 1024  # [Content_Types].xml и *.rels читаются целиком
_HYPERLINK = "/hyperlink"
GC_AGE_SECONDS = 3600  # сироты и *.tmp старше часа (свежий файл может ждать фиксации)
# расширение -> (тип по сигнатуре, MIME)
TYPES: dict[str, tuple[str, str]] = {
    "pdf": ("pdf", "application/pdf"),
    "png": ("png", "image/png"),
    "jpg": ("jpeg", "image/jpeg"),
    "jpeg": ("jpeg", "image/jpeg"),
    "docx": (
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    "xlsx": ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
}
_OFFICE_MAIN = {"docx": "word/document.xml", "xlsx": "xl/workbook.xml"}


def _active_member(name: str) -> bool:
    low = name.lower()
    return (
        "vbaproject" in low
        or low.startswith("xl/macrosheets/")
        or "/activex/" in f"/{low}"
        or ("/embeddings/" in f"/{low}" and low.endswith(".bin"))
    )


def _external_link(rels: bytes) -> bool:
    """Внешняя связь в *.rels (attachedTemplate, oleObject и др.), кроме гиперссылок."""
    try:
        root = ElementTree.fromstring(rels)
    except Exception:  # повреждённый или опасный XML (defusedxml)
        raise AppError(422, DAMAGED) from None
    for rel in root.iter():
        if not str(rel.tag).endswith("Relationship"):
            continue
        if (rel.get("TargetMode") or "").lower() == "external" and not (
            rel.get("Type") or ""
        ).endswith(_HYPERLINK):
            return True
    return False


def _office_kind(data: bytes) -> str | None:
    """docx / xlsx по содержимому архива; макросы, ActiveX, внедрённые объекты, внешние
    связи и zip-бомба — 422."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
            if len(infos) > MAX_ZIP_MEMBERS:
                raise AppError(422, DAMAGED)
            names = {i.filename for i in infos}
            if sum(i.file_size for i in infos) > MAX_UNPACKED_BYTES or any(
                i.file_size > _RATIO_FLOOR and i.file_size > MAX_COMPRESSION_RATIO * i.compress_size
                for i in infos
            ):
                raise AppError(422, DAMAGED)
            if any(_active_member(n) for n in names):
                raise AppError(422, ACTIVE_CONTENT)
            parts = [
                i
                for i in infos
                if i.filename == "[Content_Types].xml" or i.filename.lower().endswith(".rels")
            ]
            if any(i.file_size > _MAX_XML_PART for i in parts):
                raise AppError(422, DAMAGED)
            for i in parts:
                body = z.read(i)
                if i.filename == "[Content_Types].xml":
                    if b"macroenabled" in body.lower():
                        raise AppError(422, ACTIVE_CONTENT)
                elif _external_link(body):
                    raise AppError(422, ACTIVE_CONTENT)
    except (zipfile.BadZipFile, zipfile.LargeZipFile, NotImplementedError, RuntimeError):
        return None
    except (OSError, EOFError, zlib.error, lzma.LZMAError):  # битый поток внутри архива
        raise AppError(422, DAMAGED) from None
    if "[Content_Types].xml" not in names:
        return None
    return next((kind for kind, main in _OFFICE_MAIN.items() if main in names), None)


def sniff(data: bytes) -> str | None:
    """Тип файла по сигнатуре: pdf, png, jpeg, docx, xlsx; иное — None."""
    if data.startswith(b"%PDF-"):
        return "pdf"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data.startswith(b"PK\x03\x04"):
        return _office_kind(data)
    return None


def check_file(file_name: str, data: bytes) -> str:
    """Проверка загрузки; возвращает MIME. Размер > 20 МБ — 413, тип — 422."""
    if len(data) > MAX_EVIDENCE_BYTES:
        raise AppError(413, "Размер файла превышает 20 МБ", title="Файл слишком большой")
    if not data:
        raise AppError(422, "Файл пуст")
    ext = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else ""
    expected = TYPES.get(ext)
    if expected is None or sniff(data) != expected[0]:
        raise AppError(422, BAD_TYPE)
    return expected[1]


def storage_dir(contour: str) -> Path:
    if contour not in RISK_CONTOURS:  # имя каталога — только код контура модуля
        raise AppError(404, "Модуль рисков недоступен в этом контуре")
    return Path(get_settings().RISK_EVIDENCE_DIR) / contour


def storage_path(contour: str, key: str) -> Path:
    if len(key) != 32 or not all(c in "0123456789abcdef" for c in key):
        raise AppError(404, EVIDENCE_NOT_FOUND)
    return storage_dir(contour) / key


def _write(path: Path, data: bytes) -> None:
    """Запись через временный файл: каталог 0700, файл 0600 (только владелец процесса)."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def _unlink(paths: list[Path]) -> None:
    for p in paths:
        try:
            p.unlink()
        except FileNotFoundError:
            pass


async def remove_files(contour: str, keys: list[str]) -> None:
    """Удаление файлов доказательств с диска (после фиксации транзакции)."""
    await asyncio.to_thread(_unlink, [storage_path(contour, k) for k in keys])


def _safe_name(file_name: str) -> str:
    """Имя без каталогов, управляющих символов (Cc) и символов форматирования (Cf: в том
    числе смена направления текста, которой маскируют расширение)."""
    name = os.path.basename(file_name.replace("\\", "/"))
    name = "".join(c for c in name if unicodedata.category(c) not in ("Cc", "Cf")).strip()
    return (name or "file")[:255]


def ascii_name(name: str) -> str:
    """ASCII-вариант имени для filename= в Content-Disposition: только печатные символы."""
    out = "".join(c for c in name if 32 <= ord(c) < 127 and c not in '"\\')
    return out.strip() or "file"


async def _out(session: AsyncSession, e: rm.ActionEvidence) -> dict[str, Any]:
    return evidence_out(e, await logins(session, [e.uploaded_by]))


async def upload(
    session: AsyncSession, contour: str, code: str, file_name: str, data: bytes, user: User
) -> dict[str, Any]:
    a = await get_action(session, contour, code, alive=True)
    content_type = check_file(file_name, data)
    key = uuid.uuid4().hex
    path = storage_path(contour, key)
    await asyncio.to_thread(_write, path, data)
    e = rm.ActionEvidence(
        contour=contour,
        action_id=a.id,
        kind="file",
        file_name=_safe_name(file_name),
        content_type=content_type,
        size_bytes=len(data),
        storage_key=key,
        sha256=hashlib.sha256(data).hexdigest(),
        uploaded_by=user.id,
    )
    session.add(e)
    try:
        await session.flush()
        # в журнал — без имени файла (там может быть ФИО)
        Journal(session, contour, user).add(
            ACTION, a.code, "evidence", None, f"файл №{e.id} ({content_type}, {len(data)} байт)"
        )
        await session.commit()
    except Exception:
        await asyncio.to_thread(_unlink, [path])
        raise
    log.info("risk_evidence_uploaded", extra={"contour": contour, "action": a.code,
                                               "size": len(data)})  # fmt: skip
    return await _out(session, e)


_URL_SEPARATORS = re.compile(r"[/_+=&?#~-]+")


def _check_url(url: str) -> str:
    """http(s)-ссылка без учётных данных и ФИО; хранится нормализованной (geturl)."""
    url = url.strip()
    if any(ord(c) <= 32 or ord(c) == 127 for c in url):
        raise AppError(422, "Ссылка содержит пробелы или управляющие символы")
    try:
        parts = urlsplit(url)
        host = parts.hostname
        user, password = parts.username, parts.password
        parts.port  # noqa: B018  (неверный порт — ValueError)
    except ValueError:
        raise AppError(422, "Некорректная ссылка") from None
    if parts.scheme not in ("http", "https") or not host:
        raise AppError(422, "Ссылка должна начинаться с http:// или https://")
    if user is not None or password is not None:
        raise AppError(422, "Ссылка не должна содержать имя пользователя или пароль")
    if contains_person_name(_URL_SEPARATORS.sub(" ", unquote(url))):
        raise AppError(422, NAMES_FORBIDDEN)
    return parts.geturl()


async def add_link(
    session: AsyncSession, contour: str, code: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    a = await get_action(session, contour, code, alive=True)
    title = (data.get("title") or "").strip() or None
    no_names(title)
    e = rm.ActionEvidence(
        contour=contour,
        action_id=a.id,
        kind="link",
        url=_check_url(data["url"]),
        title=title,
        uploaded_by=user.id,
    )
    session.add(e)
    await session.flush()
    Journal(session, contour, user).add(ACTION, a.code, "evidence", None, f"ссылка №{e.id}")
    await session.commit()
    return await _out(session, e)


async def _evidence(
    session: AsyncSession, contour: str, code: str, evidence_id: int
) -> tuple[rm.Action, rm.ActionEvidence]:
    a = await get_action(session, contour, code)
    e = await session.scalar(
        select(rm.ActionEvidence).where(
            rm.ActionEvidence.contour == contour,
            rm.ActionEvidence.action_id == a.id,
            rm.ActionEvidence.id == evidence_id,
        )
    )
    if e is None:
        raise AppError(404, EVIDENCE_NOT_FOUND)
    return a, e


async def download(
    session: AsyncSession, contour: str, code: str, evidence_id: int
) -> tuple[bytes, str, str]:
    """(содержимое, имя файла, MIME); ссылка — 404 (открывается по url)."""
    _, e = await _evidence(session, contour, code, evidence_id)
    if e.kind != "file" or not e.storage_key:
        raise AppError(404, "Доказательство — ссылка, файла нет")
    path = storage_path(contour, e.storage_key)
    try:
        data = await asyncio.to_thread(path.read_bytes)
    except FileNotFoundError:
        log.error("risk_evidence_missing", extra={"contour": contour, "evidence": e.id})
        raise AppError(404, "Файл доказательства не найден в хранилище") from None
    # ПДн: имя файла хранится как загружено, в выдаче (Content-Disposition) ФИО маскированы
    name = mask_person_names(e.file_name) if e.file_name else "file"
    return data, name, e.content_type or "application/octet-stream"


async def remove(
    session: AsyncSession, contour: str, code: str, evidence_id: int, user: User
) -> None:
    """Удаление доказательства; у выполненного или подтверждённого мероприятия последний
    результат (без комментария) не удаляется — 409."""
    a, e = await _evidence(session, contour, code, evidence_id)
    if a.status in ("done", "confirmed") and not a.result_comment:
        others = await session.scalar(
            select(rm.ActionEvidence.id).where(
                rm.ActionEvidence.contour == contour,
                rm.ActionEvidence.action_id == a.id,
                rm.ActionEvidence.id != e.id,
            )
        )
        if others is None:
            raise AppError(
                409,
                "Это единственный результат выполненного мероприятия — добавьте другой "
                "результат или комментарий",
                title="Конфликт",
            )
    key = e.storage_key
    Journal(session, contour, user).add(ACTION, a.code, "evidence", f"{e.kind} №{e.id}", None)
    await session.delete(e)
    await session.commit()
    if key:
        await remove_files(contour, [key])


# ---------- очистка тома ----------


def _sweep(root: Path, keys: dict[str, set[str]], dry_run: bool, now: float) -> dict[str, int]:
    stats = {"orphans": 0, "tmp": 0, "kept": 0}
    for contour, known in keys.items():
        base = root / contour
        if not base.is_dir():
            continue
        for p in base.iterdir():
            if not p.is_file() or p.is_symlink():
                continue
            old = now - p.stat().st_mtime > GC_AGE_SECONDS
            if p.name.endswith(".tmp"):
                kind = "tmp"
            elif _KEY.fullmatch(p.name) and p.name not in known:
                kind = "orphans"
            else:
                stats["kept"] += 1
                continue
            if not old:  # загрузка может ещё ждать фиксации транзакции
                stats["kept"] += 1
                continue
            stats[kind] += 1
            if not dry_run:
                _unlink([p])
    return stats


_KEY = re.compile(r"[0-9a-f]{32}")


async def collect_garbage(session: AsyncSession, dry_run: bool = False) -> dict[str, int]:
    """Очистка тома доказательств: файлы без записи в БД (сироты — например, после
    отката миграции 0018 или сбоя между записью файла и фиксацией) и недописанные *.tmp
    старше часа. dry_run — только подсчёт."""
    keys: dict[str, set[str]] = {}
    for contour in sorted(RISK_CONTOURS):
        rows = await session.execute(
            select(rm.ActionEvidence.storage_key).where(
                rm.ActionEvidence.contour == contour, rm.ActionEvidence.storage_key.is_not(None)
            )
        )
        keys[contour] = {k for k in rows.scalars() if k}
    root = Path(get_settings().RISK_EVIDENCE_DIR)
    stats = await asyncio.to_thread(_sweep, root, keys, dry_run, time.time())
    log.info("risk_evidence_gc", extra={"dry_run": dry_run, **stats})
    return stats
