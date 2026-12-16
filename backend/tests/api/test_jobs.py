"""Очередь заданий, обработчик и уведомления пользователя (спринт 29).

Данные синтетические: юрлица «ООО «Синт-N»», должности «Синт-…», ФИО в оргструктуре —
маркер «Синт-Сотрудник NNN» (в ДИ, ошибках и журнале его быть не должно). Каталог
результатов — временный (JOBS_DIR)."""

import asyncio
import io
import logging
import os
import stat
import uuid
import zipfile
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from docx import Document
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.clock import today_local
from app.core.config import get_settings
from app.core.errors import AppError
from app.core.logging import JsonFormatter
from app.db.models import JdTemplate, Job, LegalPosition, UserNotification
from app.domain.legal import safe_component
from app.services import jd_build, jd_form, jobs, jobs_worker, pdf_convert, user_notifications
from app.services.jd_render import SAMPLE_CONTEXT, render_docx
from app.services.pdf_convert import ConvertError
from tests.api.test_jd_build import add_lp
from tests.api.test_legal_import import E1, E2, FIO, ORG, A, B, add_org
from tests.api.test_requests import login
from tests.unit.test_jd_form import RELS, WEB_REL, field, hyperlink, with_body, with_rel

API = "/api/v1"
MC = {"X-Contour": "mc"}
SUB = "Синт-отдел"
SCOPE_SUB = {"kind": "subdivision", "legal_entity": E1, "subdivision": SUB}
EMPTY = "Нет юридических должностей для формирования"
LIMIT = "Не больше 3 заданий в очереди"
GONE = "Результат удалён"
PDF_FAILED = "Не удалось сформировать PDF"
INTERNAL = "Внутренняя ошибка при формировании"
ZIP_PREFIX = f"{safe_component(E1, '')}/{safe_component(SUB, '')}/"
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


@pytest.fixture(autouse=True)
def jobs_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    path = tmp_path / "jobs"
    monkeypatch.setenv("JOBS_DIR", str(path))
    get_settings.cache_clear()
    yield path
    get_settings.cache_clear()


@pytest.fixture
def maker(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)


async def seed(db: AsyncSession) -> list[int]:
    """Подразделение «Синт-отдел» юрлица 1: три должности, одна без связи; ещё одна должность
    в юрлице 2 (вне подразделения)."""
    await add_org(db, ORG)
    ids = []
    for name, key in (("Синт-Инженер", A), ("Синт-Техник", B), ("Синт-Стажёр", None)):
        lp = await add_lp(db, E1, name, subdivision=SUB, management_key=key)
        ids.append(lp.id)
    lp = await add_lp(db, E2, "Синт-Юрист", management_key=A)
    ids.append(lp.id)
    return ids


async def post_job(
    client: httpx.AsyncClient,
    scope: dict[str, Any],
    fmt: str = "docx",
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    return await client.post(
        f"{API}/jobs", json={"kind": "jd", "scope": scope, "format": fmt}, headers=headers or {}
    )


async def create(client: httpx.AsyncClient, scope: dict[str, Any], fmt: str = "docx") -> str:
    r = await post_job(client, scope, fmt)
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def get_job(
    client: httpx.AsyncClient, job_id: str, headers: dict[str, str] | None = None
) -> dict[str, Any]:
    r = await client.get(f"{API}/jobs/{job_id}", headers=headers or {})
    assert r.status_code == 200, r.text
    return dict(r.json())


async def notifications(
    client: httpx.AsyncClient, headers: dict[str, str] | None = None
) -> dict[str, Any]:
    r = await client.get(f"{API}/notifications", headers=headers or {})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return dict(r.json())


async def job_notes(db: AsyncSession, job_id: str) -> list[UserNotification]:
    rows = await db.execute(
        select(UserNotification).where(UserNotification.job_id == uuid.UUID(job_id))
    )
    return list(rows.scalars())


def fake_convert(calls: list[int] | None = None, fail_first: bool = False) -> Any:
    """Подмена pdf_convert.convert: PDF с именем входного файла; fail_first — первый вызов
    как зависший soffice (ConvertError)."""

    def convert(paths: list[Path], outdir: Path, timeout: int = 120) -> list[Path]:
        if calls is not None:
            calls.append(len(paths))
            if fail_first and len(calls) == 1:
                raise ConvertError("timeout")
        outdir.mkdir(parents=True, exist_ok=True)
        out = []
        for p in paths:
            target = outdir / f"{p.stem}.pdf"
            target.write_bytes(b"%PDF-1.7 " + p.read_bytes()[:2])
            out.append(target)
        return out

    return convert


# --- создание, лимит, права, контуры ---


async def test_create_and_limits(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    ids = await seed(db)
    assert (await post_job(client, SCOPE_SUB)).status_code == 401
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        r = await post_job(client, SCOPE_SUB)
        assert r.status_code == 403, role
        # гость читает очередь и (свою, пустую) ленту (ADR-22)
        assert (await client.get(f"{API}/jobs")).status_code == 200
        assert (await client.get(f"{API}/notifications")).status_code == 200
        await client.post(f"{API}/auth/logout")

    await login(client, "admin")
    empty = {"kind": "subdivision", "legal_entity": E1, "subdivision": "Нет такого"}
    r = await post_job(client, empty)
    assert r.status_code == 422
    assert r.json()["detail"] == EMPTY
    for bad in (
        {"kind": "jd", "scope": SCOPE_SUB, "format": "odt"},
        {"kind": "other", "scope": SCOPE_SUB, "format": "docx"},
        {"kind": "jd", "scope": {"kind": "everything"}, "format": "docx"},
    ):
        assert (await client.post(f"{API}/jobs", json=bad)).status_code == 422, bad

    r = await post_job(client, SCOPE_SUB)
    assert r.status_code == 201, r.text
    first = r.json()
    assert first["kind"] == "jd"
    assert first["status"] == "queued"
    assert first["format"] == "docx"
    assert (first["total"], first["done"]) == (3, 0)
    assert first["queue_position"] == 1
    assert first["scope_label"] == f"{E1} · {SUB}"
    assert first["created_by_login"] == "admin"
    assert first["summary"] == {}
    for key in ("error", "result_name", "started_at", "finished_at", "expires_at"):
        assert first[key] is None, key
    r = await post_job(client, {"kind": "single", "id": ids[3]}, "pdf")
    assert r.json()["scope_label"] == f"{E2} · Синт-Юрист"
    assert r.json()["total"] == 1
    r = await post_job(client, {"kind": "all"})
    assert (r.json()["scope_label"], r.json()["total"]) == ("Все юридические должности", 4)
    r = await post_job(client, {"kind": "legal_entity", "legal_entity": E1})
    assert r.status_code == 409
    assert r.json()["detail"] == LIMIT
    assert [j["queue_position"] for j in (await client.get(f"{API}/jobs")).json()] == [3, 2, 1]
    await client.post(f"{API}/auth/logout")

    # лимит — на пользователя: другой admin контура ставит своё задание
    await login(client, "both_admin")
    r = await post_job(client, {"kind": "legal_entity", "legal_entity": E1})
    assert r.status_code == 201, r.text
    assert r.json()["scope_label"] == E1
    await client.post(f"{API}/auth/logout")

    # чужой контур: задания developer в mc не видны (404), список пуст
    await login(client, "mc_admin")
    job_id = first["id"]
    for method, path in (
        ("GET", f"/jobs/{job_id}"),
        ("POST", f"/jobs/{job_id}/cancel"),
        ("GET", f"/jobs/{job_id}/result"),
    ):
        r = await client.request(method, f"{API}{path}", headers=MC)
        assert r.status_code == 404, (method, path)
        assert r.json()["detail"] == "Задание не найдено"
    assert (await client.get(f"{API}/jobs", headers=MC)).json() == []
    # должности developer по id в mc не найдены
    r = await post_job(client, {"kind": "single", "id": ids[0]}, headers=MC)
    assert r.status_code == 404
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")
    assert (await client.get(f"{API}/jobs", headers=MC)).status_code == 200  # гость читает
    r = await client.get(f"{API}/jobs", headers={"X-Contour": "developer"})
    assert r.status_code == 403  # чужой контур


# --- обработчик: DOCX-пакет ---


async def test_run_once_docx_zip(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    jobs_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await seed(db)
    await login(client, "admin")
    job_id = await create(client, SCOPE_SUB)

    # прогресс фиксируется после каждой ДИ: перед подстановкой i-й API видит done == i
    loop = asyncio.get_running_loop()
    seen: list[tuple[int, int, str]] = []
    real = jd_build.render_document

    async def progress() -> tuple[int, str]:
        async with maker() as s:
            job = await s.get(Job, uuid.UUID(job_id))
            assert job is not None
            return job.done, job.status

    def spy(batch: jd_build.PreparedBatch, index: int) -> tuple[str, bytes, bool]:
        done, status = asyncio.run_coroutine_threadsafe(progress(), loop).result(timeout=10)
        seen.append((index, done, status))
        return real(batch, index)

    monkeypatch.setattr(jd_build, "render_document", spy)
    assert await jobs_worker.run_once(maker) is True
    assert seen == [(0, 0, "running"), (1, 1, "running"), (2, 2, "running")]
    assert await jobs_worker.run_once(maker) is False  # очередь пуста

    job = await get_job(client, job_id)
    assert job["status"] == "done"
    assert job["done"] == job["total"] == 3
    assert job["summary"] == {"without_link": 1}
    assert job["error"] is None
    assert job["queue_position"] is None
    assert job["result_name"] == f"ДИ_пакет_{today_local():%Y-%m-%d}.zip"
    started = datetime.fromisoformat(job["started_at"])
    finished = datetime.fromisoformat(job["finished_at"])
    assert started <= finished
    assert datetime.fromisoformat(job["expires_at"]) == finished + timedelta(days=7)

    # файл: <JOBS_DIR>/<контур>/<id>.zip, каталог 0700, файл 0600
    path = jobs_dir / "developer" / f"{job_id}.zip"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(path.parent).st_mode) == 0o700
    assert sorted(p.name for p in path.parent.iterdir()) == [path.name]

    r = await client.get(f"{API}/jobs/{job_id}/result")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/zip"
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    assert r.headers["cache-control"] == "no-store"
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        names = z.namelist()
        assert len(names) == 3
        assert all(n.startswith(ZIP_PREFIX) and n.endswith(".docx") for n in names), names
        texts = [
            "\n".join(p.text for p in Document(io.BytesIO(z.read(n))).paragraphs) for n in names
        ]
    for name in ("Синт-Инженер", "Синт-Техник", "Синт-Стажёр"):
        assert sum(name in t for t in texts) == 1, name
    assert not any(FIO in t for t in texts)

    # уведомление — только автору
    feed = await notifications(client)
    assert feed["unread"] == 1
    [note] = feed["items"]
    assert note["kind"] == "job_done"
    assert note["title"] == "ДИ сформированы: 3"
    assert "без связи: 1" in note["body"]
    assert note["job_id"] == job_id
    assert note["read"] is False
    await client.post(f"{API}/auth/logout")
    await login(client, "both_admin")
    assert (await notifications(client)) == {"unread": 0, "items": []}
    r = await client.post(f"{API}/notifications/{note['id']}/read")
    assert r.status_code == 404  # чужое уведомление
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_admin")
    assert (await notifications(client, MC)) == {"unread": 0, "items": []}
    await client.post(f"{API}/auth/logout")

    await login(client, "admin")
    r = await client.post(f"{API}/notifications/{note['id']}/read")
    assert r.status_code == 200, r.text
    assert r.json()["read"] is True
    assert (await notifications(client))["unread"] == 0


async def test_single_and_pdf_packs(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    jobs_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await seed(db)
    await login(client, "admin")
    single_docx = await create(client, {"kind": "single", "id": ids[3]})
    single_pdf = await create(client, {"kind": "single", "id": ids[3]}, "pdf")
    pack_pdf = await create(client, SCOPE_SUB, "pdf")

    # PDF — пачками SOFFICE_BATCH: done растёт после каждой пачки
    monkeypatch.setattr(jobs_worker, "SOFFICE_BATCH", 2)
    calls: list[int] = []
    loop = asyncio.get_running_loop()
    seen: list[int] = []

    async def done_now(job_id: str) -> int:
        async with maker() as s:
            job = await s.get(Job, uuid.UUID(job_id))
            assert job is not None
            return job.done

    inner = fake_convert(calls)

    def convert(paths: list[Path], outdir: Path, timeout: int = 120) -> list[Path]:
        seen.append(asyncio.run_coroutine_threadsafe(done_now(pack_pdf), loop).result(10))
        assert timeout == pdf_convert.SOFFICE_TIMEOUT
        return list(inner(paths, outdir, timeout))

    for _ in range(3):
        assert await jobs_worker.run_once(maker, convert=convert) is True

    one = await get_job(client, single_docx)
    assert one["status"] == "done"
    assert one["result_name"].startswith("ДИ_") and one["result_name"].endswith(".docx")
    r = await client.get(f"{API}/jobs/{single_docx}/result")
    assert r.status_code == 200
    assert r.headers["content-type"] == DOCX_MIME
    assert "Синт-Юрист" in "\n".join(p.text for p in Document(io.BytesIO(r.content)).paragraphs)
    assert (jobs_dir / "developer" / f"{single_docx}.docx").is_file()

    one_pdf = await get_job(client, single_pdf)
    assert one_pdf["status"] == "done"
    assert one_pdf["result_name"] == one["result_name"][: -len(".docx")] + ".pdf"
    r = await client.get(f"{API}/jobs/{single_pdf}/result")
    assert r.headers["content-type"] == "application/pdf"
    assert r.content.startswith(b"%PDF")

    pack = await get_job(client, pack_pdf)
    assert pack["status"] == "done"
    assert pack["done"] == pack["total"] == 3
    assert pack["summary"] == {"without_link": 1}
    assert calls == [1, 2, 1]  # одиночный PDF, затем пачки 2 + 1
    assert seen[1:] == [0, 2]
    r = await client.get(f"{API}/jobs/{pack_pdf}/result")
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        names = z.namelist()
        assert len(names) == 3
        assert all(n.startswith(ZIP_PREFIX) and n.endswith(".pdf") for n in names), names
        assert all(z.read(n).startswith(b"%PDF") for n in names)


async def test_queue_position(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    await seed(db)
    await add_lp(db, E1, "Синт-Инженер", contour="mc")
    await login(client, "admin")
    first = await create(client, SCOPE_SUB)
    second = await create(client, {"kind": "all"})
    assert (await get_job(client, first))["queue_position"] == 1
    assert (await get_job(client, second))["queue_position"] == 2
    await client.post(f"{API}/auth/logout")

    # очередь общая для контуров: место — среди всех заданий, видны только свои
    await login(client, "mc_admin")
    r = await post_job(client, {"kind": "all"}, headers=MC)
    assert r.status_code == 201, r.text
    mc_job = r.json()["id"]
    assert r.json()["queue_position"] == 3
    assert [j["id"] for j in (await client.get(f"{API}/jobs", headers=MC)).json()] == [mc_job]
    await client.post(f"{API}/auth/logout")

    await login(client, "admin")
    listed = (await client.get(f"{API}/jobs")).json()
    assert [(j["id"], j["queue_position"]) for j in listed] == [(second, 2), (first, 1)]
    assert await jobs_worker.run_once(maker) is True
    assert (await get_job(client, first))["queue_position"] is None
    assert (await get_job(client, second))["queue_position"] == 1
    active = (await client.get(f"{API}/jobs", params={"active": "true"})).json()
    assert [j["id"] for j in active] == [second]
    finished = (await client.get(f"{API}/jobs", params={"active": "false"})).json()
    assert [j["id"] for j in finished] == [first]


async def test_cancel(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    await seed(db)
    await login(client, "admin")
    queued = await create(client, SCOPE_SUB)
    r = await client.post(f"{API}/jobs/{queued}/cancel")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "canceled"
    assert r.json()["finished_at"] is not None
    assert r.json()["queue_position"] is None
    r = await client.post(f"{API}/jobs/{queued}/cancel")
    assert r.status_code == 409
    r = await client.get(f"{API}/jobs/{queued}/result")
    assert r.status_code == 409  # результата нет: задание не выполнено
    assert await jobs_worker.run_once(maker) is False  # отменённое не берётся

    running = await create(client, SCOPE_SUB)
    async with maker() as s:
        claimed = await jobs.claim(s)
        assert claimed is not None and str(claimed.id) == running
        assert claimed.status == "running"
    r = await client.post(f"{API}/jobs/{running}/cancel")
    assert r.status_code == 409
    assert (await get_job(client, running))["status"] == "running"
    # отменённые не считаются в лимите: ещё 2 задания помещаются
    await create(client, SCOPE_SUB)
    await create(client, SCOPE_SUB)
    assert (await post_job(client, SCOPE_SUB)).status_code == 409


async def test_requeue_on_restart(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    await seed(db)
    await login(client, "admin")
    job_id = await create(client, SCOPE_SUB)
    async with maker() as s:
        claimed = await jobs.claim(s)
        assert claimed is not None
        await s.execute(update(Job).where(Job.id == claimed.id).values(done=2))
        await s.commit()
    assert (await get_job(client, job_id))["status"] == "running"

    async with maker() as s:  # перезапуск обработчика
        assert await jobs.requeue_running(s) == 1
    job = await get_job(client, job_id)
    assert (job["status"], job["done"], job["started_at"]) == ("queued", 0, None)
    assert await jobs_worker.run_once(maker) is True
    assert (await get_job(client, job_id))["status"] == "done"
    assert len(await job_notes(db, job_id)) == 1

    # повторное выполнение того же задания второе уведомление не создаёт
    async with maker() as s:
        await s.execute(update(Job).where(Job.id == uuid.UUID(job_id)).values(status="running"))
        await s.commit()
        assert await jobs.requeue_running(s) == 1
    assert await jobs_worker.run_once(maker) is True
    assert (await get_job(client, job_id))["status"] == "done"
    assert len(await job_notes(db, job_id)) == 1
    assert (await notifications(client))["unread"] == 1


async def test_requeue_attempts_cap(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    """Задание, которое валит или вешает обработчик, не держит очередь вечно: каждый запуск
    считается (params.attempts), после третьего прерванного запуска задание — failed с общим
    текстом и одним уведомлением; следующее задание очереди выполняется."""
    await seed(db)
    await login(client, "admin")
    stuck = await create(client, SCOPE_SUB)
    nxt = await create(client, SCOPE_SUB)
    for attempt in (1, 2, 3):
        async with maker() as s:
            claimed = await jobs.claim(s)
            assert claimed is not None and str(claimed.id) == stuck
        async with maker() as s:  # счётчик зафиксирован вместе с running
            row = await s.get(Job, uuid.UUID(stuck))
            assert row is not None
            assert (row.status, row.params["attempts"]) == ("running", attempt)
            assert row.params["scope"] == SCOPE_SUB
        async with maker() as s:  # перезапуск обработчика посреди задания
            assert await jobs.requeue_running(s) == (1 if attempt < 3 else 0)
        if attempt < 3:
            assert (await get_job(client, stuck))["status"] == "queued"
    job = await get_job(client, stuck)
    assert (job["status"], job["error"], job["result_name"]) == ("failed", INTERNAL, None)
    assert job["finished_at"] is not None and job["expires_at"] is None
    [note] = await job_notes(db, stuck)
    assert (note.kind, note.title, note.body) == ("job_failed", "Задание не выполнено", INTERNAL)
    async with maker() as s:  # повторный старт: отметок и уведомлений больше нет
        assert await jobs.requeue_running(s) == 0
    assert len(await job_notes(db, stuck)) == 1
    assert (await get_job(client, stuck))["status"] == "failed"

    assert await jobs_worker.run_once(maker) is True  # очередь идёт дальше
    assert (await get_job(client, nxt))["status"] == "done"


async def test_convert_timeout(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    jobs_dir: Path,
) -> None:
    await seed(db)
    await login(client, "admin")
    hung = await create(client, SCOPE_SUB, "pdf")
    nxt = await create(client, SCOPE_SUB, "pdf")
    convert = fake_convert([], fail_first=True)
    assert await jobs_worker.run_once(maker, convert=convert) is True
    job = await get_job(client, hung)
    assert job["status"] == "failed"
    assert job["error"] == PDF_FAILED
    assert job["result_name"] is None
    assert job["finished_at"] is not None
    assert job["expires_at"] is None
    [note] = await job_notes(db, hung)
    assert (note.kind, note.title, note.body) == ("job_failed", "Задание не выполнено", PDF_FAILED)

    assert await jobs_worker.run_once(maker, convert=convert) is True  # очередь продолжается
    assert (await get_job(client, nxt))["status"] == "done"
    assert sorted(p.name for p in (jobs_dir / "developer").iterdir()) == [f"{nxt}.zip"]


async def test_form_and_unexpected_errors(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await seed(db)
    await login(client, "admin")
    form = await create(client, SCOPE_SUB)
    crash = await create(client, SCOPE_SUB)
    ok = await create(client, SCOPE_SUB)
    real = jd_build.render_document
    form_error = "Ошибка формы при формировании ДИ «Синт-Инженер»: обращение к несуществующему полю"

    def broken_form(batch: jd_build.PreparedBatch, index: int) -> tuple[str, bytes, bool]:
        raise AppError(422, form_error)

    def crashing(batch: jd_build.PreparedBatch, index: int) -> tuple[str, bytes, bool]:
        raise RuntimeError(f"сбой {FIO}001")

    monkeypatch.setattr(jd_build, "render_document", broken_form)
    assert await jobs_worker.run_once(maker) is True
    monkeypatch.setattr(jd_build, "render_document", crashing)
    with caplog.at_level(logging.INFO):
        assert await jobs_worker.run_once(maker) is True
    monkeypatch.setattr(jd_build, "render_document", real)
    assert await jobs_worker.run_once(maker) is True

    assert (await get_job(client, form))["error"] == form_error
    failed = await get_job(client, crash)
    assert (failed["status"], failed["error"]) == ("failed", INTERNAL)
    formatter = JsonFormatter()
    assert not any(FIO in formatter.format(r) for r in caplog.records)
    assert any(getattr(r, "error_type", None) == "RuntimeError" for r in caplog.records)
    assert (await get_job(client, ok))["status"] == "done"
    feed = await notifications(client)
    assert [n["kind"] for n in feed["items"]] == ["job_done", "job_failed", "job_failed"]
    assert feed["items"][1]["body"] == INTERNAL
    assert feed["items"][2]["body"] == form_error
    r = await client.post(f"{API}/notifications/read-all")
    assert r.status_code == 200
    assert r.json() == {"marked": 3}
    assert (await notifications(client))["unread"] == 0


async def test_error_text_rejected_by_db(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Текст ошибки, который БД не принимает (NUL в text), не делает задание вечным: отметка
    ошибки повторяется с общим текстом, уведомление одно, очередь идёт дальше."""
    await seed(db)
    await login(client, "admin")
    poison = await create(client, SCOPE_SUB)
    nxt = await create(client, SCOPE_SUB)
    real = jd_build.render_document

    def nul_error(batch: jd_build.PreparedBatch, index: int) -> tuple[str, bytes, bool]:
        raise AppError(422, "Ошибка формы при формировании ДИ «Синт\x00»: синтаксическая ошибка")

    monkeypatch.setattr(jd_build, "render_document", nul_error)
    assert await jobs_worker.run_once(maker) is True
    monkeypatch.setattr(jd_build, "render_document", real)
    job = await get_job(client, poison)
    assert (job["status"], job["error"]) == ("failed", INTERNAL)
    [note] = await job_notes(db, poison)
    assert (note.kind, note.body) == ("job_failed", INTERNAL)
    assert await jobs_worker.run_once(maker) is True
    assert (await get_job(client, nxt))["status"] == "done"


async def test_positions_gone_before_run(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    """Должности выбираются заново при выполнении: пропали — задание не выполнено с текстом
    сервиса, без данных."""
    await seed(db)
    await login(client, "admin")
    job_id = await create(client, SCOPE_SUB)
    await db.execute(update(LegalPosition).values(is_active=False))
    await db.commit()
    assert await jobs_worker.run_once(maker) is True
    job = await get_job(client, job_id)
    assert (job["status"], job["error"]) == ("failed", EMPTY)


async def test_cleanup_and_410(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    jobs_dir: Path,
) -> None:
    await seed(db)
    await login(client, "admin")
    old = await create(client, SCOPE_SUB)
    fresh = await create(client, SCOPE_SUB)
    lost = await create(client, SCOPE_SUB)
    for _ in range(3):
        assert await jobs_worker.run_once(maker) is True
    await db.execute(
        update(Job)
        .where(Job.id == uuid.UUID(old))
        .values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
    )
    await db.commit()
    (jobs_dir / "developer" / f"{lost}.zip").unlink()  # файл пропал с тома

    async with maker() as s:
        assert await jobs_worker.cleanup(s) == 1
    assert not (jobs_dir / "developer" / f"{old}.zip").exists()
    assert (jobs_dir / "developer" / f"{fresh}.zip").is_file()
    job = await get_job(client, old)
    assert job["result_name"] is None
    assert job["status"] == "done"
    for job_id in (old, lost):
        r = await client.get(f"{API}/jobs/{job_id}/result")
        assert r.status_code == 410, job_id
        assert r.json()["detail"] == GONE
    assert (await client.get(f"{API}/jobs/{fresh}/result")).status_code == 200
    async with maker() as s:
        assert await jobs_worker.cleanup(s) == 0  # повторная очистка — ничего


async def test_expired_before_cleanup(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    await seed(db)
    await login(client, "admin")
    job_id = await create(client, SCOPE_SUB)
    assert await jobs_worker.run_once(maker) is True
    await db.execute(
        update(Job)
        .where(Job.id == uuid.UUID(job_id))
        .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
    )
    await db.commit()
    r = await client.get(f"{API}/jobs/{job_id}/result")
    assert r.status_code == 410
    assert r.json()["detail"] == GONE


async def test_serve_requeues_and_processes(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    """Цикл обработчика: при старте running → queued, затем задания по очереди; без заданий —
    пауза; остановка по событию."""
    await seed(db)
    await login(client, "admin")
    stuck = await create(client, SCOPE_SUB)
    queued = await create(client, {"kind": "all"})
    async with maker() as s:
        assert await jobs.claim(s) is not None  # «упавший» обработчик оставил running
    stop = asyncio.Event()
    task = asyncio.create_task(jobs_worker.serve(maker, stop=stop, idle=0.05))
    for _ in range(200):
        async with maker() as s:
            left = await s.scalar(select(func.count()).select_from(Job).where(Job.status != "done"))
        if left == 0:
            break
        await asyncio.sleep(0.05)
    stop.set()
    await asyncio.wait_for(task, 10)
    for job_id in (stuck, queued):
        assert (await get_job(client, job_id))["status"] == "done"


async def test_serve_requeues_after_db_failure(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Сбой БД посреди задания: не удаётся ни завершить его, ни отметить ошибку (и повтор с
    общим текстом) — исключение выходит из run_once. Задание не остаётся `running`: на
    следующем круге обработчик возвращает его в очередь и выполняет заново; уведомление одно."""
    await seed(db)
    await login(client, "admin")
    job_id = await create(client, SCOPE_SUB)
    real = user_notifications.notify
    calls = 0

    async def flaky(session: AsyncSession, **kw: Any) -> bool:
        nonlocal calls
        calls += 1
        if calls <= 3:  # завершение, отметка ошибки и её повтор — все при обрыве соединения
            raise ConnectionResetError("связь с БД потеряна")
        return await real(session, **kw)

    monkeypatch.setattr(user_notifications, "notify", flaky)
    stop = asyncio.Event()
    task = asyncio.create_task(jobs_worker.serve(maker, stop=stop, idle=0.05))
    status = "running"
    for _ in range(200):
        await asyncio.sleep(0.05)
        async with maker() as s:
            job = await s.get(Job, uuid.UUID(job_id))
            assert job is not None
            status = job.status
        if status in ("done", "failed"):
            break
    stop.set()
    await asyncio.wait_for(task, 10)
    assert status == "done"
    assert calls == 4
    assert len(await job_notes(db, job_id)) == 1


async def test_notify_duplicate_check_is_per_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    """«Одно уведомление на задание» проверяется в контуре задания (ADR-08): запись другого
    контура с тем же job_id проверку не проходит и не прячет уведомление."""
    await seed(db)
    await login(client, "admin")
    job_id = uuid.UUID(await create(client, SCOPE_SUB))
    job = await db.get(Job, job_id)
    assert job is not None and job.created_by is not None
    note = {"user_id": job.created_by, "job_id": job_id, "kind": "job_done", "title": "Синт"}
    async with maker() as s:
        assert await user_notifications.notify(s, contour="mc", body="Синт-mc", **note) is True
        await s.commit()
    async with maker() as s:
        assert await user_notifications.notify(s, contour="developer", body="Синт", **note)
        await s.commit()
    async with maker() as s:  # повтор в том же контуре — не создаётся
        assert await user_notifications.notify(s, contour="developer", body="Синт", **note) is False
    assert sorted(n.contour for n in await job_notes(db, str(job_id))) == ["developer", "mc"]


async def test_notification_id_out_of_range_is_422(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """id уведомления вне BigInteger (и не больше нуля) — 422, а не 500 из БД."""
    await login(client, "admin")
    for bad in (2**63, 10**30, 0, -1):
        r = await client.post(f"{API}/notifications/{bad}/read")
        assert r.status_code == 422, bad
    assert (await client.post(f"{API}/notifications/{2**63 - 1}/read")).status_code == 404


def test_stored_path_only_known_extensions(jobs_dir: Path) -> None:
    """Путь к результату строится только для расширений docx / pdf / zip: иное имя (в том
    числе с разделителями путей) файла на томе не даёт."""
    job_id = uuid.uuid4()

    def path(name: str | None) -> Path | None:
        return jobs.stored_path(Job(id=job_id, contour="developer", result_name=name))

    for ext in ("docx", "pdf", "zip"):
        assert path(f"ДИ_Синт.{ext}") == jobs_dir / "developer" / f"{job_id}.{ext}"
    for name in (None, "", "ДИ_Синт", "ДИ.sh", "ДИ.ZIP", "ДИ.zip/../../x", "ДИ.docx\\..\\x", "."):
        assert path(name) is None, name


async def test_cleanup_skips_unknown_extension(
    db: AsyncSession, maker: async_sessionmaker[AsyncSession], jobs_dir: Path
) -> None:
    """Очистка не удаляет файл по имени с неизвестным расширением, но обнуляет result_name."""
    job_id = uuid.uuid4()
    victim = jobs_dir / "developer" / f"{job_id}.sh"
    victim.parent.mkdir(parents=True)
    victim.write_bytes(b"synt")
    db.add(
        Job(
            id=job_id,
            contour="developer",
            kind="jd",
            params={},
            status="done",
            result_name="ДИ.sh",
            created_at=datetime.now(UTC) - timedelta(days=8),
            expires_at=datetime.now(UTC) - timedelta(days=1),
        )
    )
    await db.commit()
    async with maker() as s:
        assert await jobs_worker.cleanup(s) == 1
    assert victim.is_file()
    async with maker() as s:
        row = await s.get(Job, job_id)
        assert row is not None and row.result_name is None


async def test_forbidden_field_in_rendered_document_is_not_converted(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    jobs_dir: Path,
) -> None:
    """Форма в БД (в обход загрузки), где поле INCLUDETEXT собирается при подстановке: ДИ
    с таким полем не конвертируется в PDF, задание — ошибка формы без значений, файла нет."""
    await seed(db)
    await login(client, "admin")
    assert (await client.get(f"{API}/legal/jd-template")).status_code == 200  # версия 1
    form = with_body(field('{{ "INCLUDE" }}TEXT "file:///proc/1/environ"'))
    db.add(
        JdTemplate(contour="developer", version=2, file_name="synt.docx", docx=form, sections={})
    )
    await db.commit()
    job_id = await create(client, SCOPE_SUB, "pdf")
    calls: list[int] = []
    assert await jobs_worker.run_once(maker, convert=fake_convert(calls)) is True
    assert calls == []
    job = await get_job(client, job_id)
    assert job["status"] == "failed"
    assert job["error"].startswith("Ошибка формы при формировании ДИ «Синт-")
    assert job["error"].endswith(": недопустимые элементы документа")
    assert "environ" not in job["error"]
    assert not (jobs_dir / "developer").exists() or not any((jobs_dir / "developer").iterdir())


async def test_notification_carries_result_expiry(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Уведомление о готовом задании несёт срок хранения результата (expires_at задания):
    колокольчик показывает «Результат удалён» без «Скачать», когда срок истёк."""
    await seed(db)
    await login(client, "admin")
    done = await create(client, SCOPE_SUB)
    failed = await create(client, SCOPE_SUB)
    assert await jobs_worker.run_once(maker) is True

    def crashing(batch: jd_build.PreparedBatch, index: int) -> tuple[str, bytes, bool]:
        raise RuntimeError("сбой")

    monkeypatch.setattr(jd_build, "render_document", crashing)
    assert await jobs_worker.run_once(maker) is True
    expires = (await get_job(client, done))["expires_at"]
    assert expires is not None
    items = {n["job_id"]: n for n in (await notifications(client))["items"]}
    assert items[done]["expires_at"] == expires
    assert items[failed]["expires_at"] is None
    r = await client.post(f"{API}/notifications/{items[done]['id']}/read")
    assert r.status_code == 200
    assert r.json()["expires_at"] == expires


# --- настоящая конвертация (CI, job excel-formulas) ---


@pytest.mark.excel_formulas
async def test_pdf_real(
    soffice: str,
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    maker: async_sessionmaker[AsyncSession],
) -> None:
    """Пачка из 3 ДИ — один запуск soffice (как в обработчике), каждый файл архива — PDF;
    одна ДИ — сам PDF."""
    ids = await seed(db)
    await login(client, "admin")
    pack_id = await create(client, SCOPE_SUB, "pdf")
    single_id = await create(client, {"kind": "single", "id": ids[3]}, "pdf")
    calls: list[int] = []

    def convert(paths: list[Path], outdir: Path, timeout: int = 120) -> list[Path]:
        calls.append(len(paths))
        return pdf_convert.convert(paths, outdir, timeout)

    for _ in range(2):
        assert await jobs_worker.run_once(maker, convert=convert) is True
    assert calls == [3, 1]
    pack = await get_job(client, pack_id)
    assert pack["status"] == "done", pack["error"]
    r = await client.get(f"{API}/jobs/{pack_id}/result")
    assert r.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        names = z.namelist()
        assert len(names) == 3
        for name in names:
            assert name.startswith(ZIP_PREFIX) and name.endswith(".pdf"), name
            assert z.read(name).startswith(b"%PDF"), name
    single = await get_job(client, single_id)
    assert single["status"] == "done", single["error"]
    assert single["result_name"].endswith(".pdf")
    r = await client.get(f"{API}/jobs/{single_id}/result")
    assert r.status_code == 200
    assert r.content.startswith(b"%PDF")


@pytest.mark.excel_formulas
async def test_includetext_field_not_expanded_by_soffice(soffice: str, tmp_path: Path) -> None:
    """Эмпирически (ADR-18, LibreOffice 25.2): headless LibreOffice при конвертации в PDF не
    выполняет INCLUDETEXT / INCLUDEPICTURE — показывает сохранённый результат поля и не вставляет
    файл или рисунок. Страховка на случай смены версии LibreOffice (нормализация формы и так
    превращает такие поля в текст). Контроли: текст документа и результат поля в PDF есть,
    встроенный рисунок PDF считается."""
    import pdfplumber
    from docx import Document
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls
    from PIL import Image

    marker = "SYNTMARKER4242"
    (tmp_path / "marker.txt").write_text(f"{marker} included text\n")
    Image.new("RGB", (240, 80), (0, 160, 0)).save(tmp_path / "marker.png")

    def build(name: str, code: str | None) -> Path:
        doc = Document()
        doc.add_paragraph("before-field")
        para = doc.add_paragraph()
        if code is None:  # контроль подсчёта рисунков: рисунок встроен в документ
            doc.add_picture(str(tmp_path / "marker.png"))
        else:
            for xml in (
                '<w:fldChar w:fldCharType="begin"/>',
                f'<w:instrText xml:space="preserve">{code}</w:instrText>',
                '<w:fldChar w:fldCharType="separate"/>',
                "<w:t>placeholder</w:t>",
                '<w:fldChar w:fldCharType="end"/>',
            ):
                para._p.append(parse_xml(f"<w:r {nsdecls('w')}>{xml}</w:r>"))
        doc.add_paragraph("after-field")
        path = tmp_path / f"{name}.docx"
        doc.save(path)
        return path

    docs = [
        build("text", f' INCLUDETEXT "{tmp_path}/marker.txt" '),
        build("picture", f' INCLUDEPICTURE "{tmp_path}/marker.png" \\d '),
        build("embedded", None),
    ]
    pdfs = pdf_convert.convert(docs, tmp_path / "pdf", timeout=pdf_convert.SOFFICE_TIMEOUT)
    seen: dict[str, tuple[str, int]] = {}
    for doc_path, pdf in zip(docs, pdfs, strict=True):
        with pdfplumber.open(pdf) as rendered:
            text = "\n".join(page.extract_text() or "" for page in rendered.pages)
            images = sum(len(page.images) for page in rendered.pages)
        seen[doc_path.stem] = (text, images)
    for name in ("text", "picture"):
        text, images = seen[name]
        assert "before-field" in text and "after-field" in text, name  # документ отрисован
        assert "placeholder" in text, name  # виден сохранённый результат поля
        assert marker not in text, f"LibreOffice выполнил {name}: нужна настройка профиля"
        assert images == 0, f"LibreOffice вставил рисунок поля ({name})"
    assert seen["embedded"][1] >= 1  # встроенный рисунок PDF виден — подсчёт работает


@pytest.mark.excel_formulas
async def test_hyperlink_attributes_do_not_reach_pdf(soffice: str, tmp_path: Path) -> None:
    """Эмпирически (ADR-18, R45, LibreOffice 25.2): из w:hyperlink LibreOffice собирает поле
    HYPERLINK без экранирования — кавычка в anchor или tgtFrame дописывала в PDF ссылку smb://.
    После нормализации формы и подстановки в PDF нет smb:. Контроль: обычная ссылка https
    остаётся ссылкой, текст ссылок — на месте."""
    import pdfplumber

    smb = "smb://synt-server/share/x"
    control = (
        f'<Relationship Id="rIdControl" Type="{RELS}/hyperlink" '
        'Target="https://example.invalid/control" TargetMode="External"/>'
    )
    body = (
        hyperlink(f'w:anchor="x&quot; &quot;{smb}"', "Синт-закладка")
        + hyperlink(f'r:id="rIdWeb" w:tgtFrame="_blank&quot; &quot;{smb}"', "Синт-кадр")
        + hyperlink('r:id="rIdControl"', "Синт-контроль")
    )
    stored = jd_form.normalize(
        with_rel(control, with_rel(WEB_REL, with_body(body))), datetime.now(UTC)
    )
    jd_form.assert_normalized(stored)
    doc = tmp_path / "links.docx"
    doc.write_bytes(render_docx(stored, dict(SAMPLE_CONTEXT)))
    (pdf,) = pdf_convert.convert([doc], tmp_path / "pdf", timeout=pdf_convert.SOFFICE_TIMEOUT)
    assert b"smb:" not in pdf.read_bytes()
    with pdfplumber.open(pdf) as rendered:
        uris = [a.get("uri") for page in rendered.pages for a in page.annots or ()]
        text = "\n".join(page.extract_text() or "" for page in rendered.pages)
    assert "https://example.invalid/control" in uris  # ссылка https — ссылка в PDF
    assert all(str(uri).startswith("https://example.invalid/") for uri in uris), uris
    for label in ("Синт-закладка", "Синт-кадр", "Синт-контроль"):
        assert label in text, label
