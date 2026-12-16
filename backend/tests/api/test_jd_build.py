"""Сборка должностных инструкций (спринт 29): выбор должностей, контекст формы, DOCX.

Данные синтетические: юрлица «ООО «Синт-N»», должности «Синт-…», ФИО — маркер
«Синт-Сотрудник NNN» (в ДИ его быть не должно)."""

import asyncio
import dataclasses
import io
import threading
from collections.abc import Callable
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from docx import Document
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errors import AppError
from app.db.models import JdTemplate, LegalPosition
from app.services import jd_build, jd_form, jd_templates, legal_positions
from app.services.jd_render import MARKS, render_docx
from tests.api.test_legal_import import E1, E2, E3, FIO, ORG, A, B, C, add_org
from tests.api.test_legal_positions import add_process, add_reference
from tests.unit.test_jd_form import NOW, field, with_body

CONTOUR = "developer"
TODAY = date(2026, 11, 2)
EMPTY = "Нет юридических должностей для формирования"
SECTIONS = {
    "general": "Синт-общее 1\n\nСинт-общее 2\n",
    "rights": "Синт-право",
    "responsibility": "Синт-ответственность 1\nСинт-ответственность 2",
}
MANAGEMENT = {
    "key": A,
    "keys": [A],
    "name": "Синт-Начальник",
    "department": "Деп 1",
    "block": "Блок 1",
    "in_orgchart": True,
}
NO_CONTENT = {"functions": "", "requirements": "", "processes": []}
# все метки формы в одном документе; по абзацу на метку или список
FORM = (
    "{{ legal_entity }}|{{ subdivision }}|{{ position }}|{{ rate }}|{{ management_position }}"
    "|{{ department }}|{{ block }}|{{ date }}",
    "{% for x in functions %}Ф:{{ x }};{% endfor %}",
    "{% for x in requirements %}Т:{{ x }};{% endfor %}",
    "{% for p in processes %}П:{{ p.number }} {{ p.name }} ({{ p.roles }});{% endfor %}",
    "{% for x in general %}О:{{ x }};{% endfor %}",
    "{% for x in rights %}Р:{{ x }};{% endfor %}",
    "{% for x in responsibility %}В:{{ x }};{% endfor %}",
)


def make_docx(*paragraphs: str) -> bytes:
    """Форма, как она хранится, — нормализованная (jd_form.normalize)."""
    doc = Document()
    for text in paragraphs:
        doc.add_paragraph(text)
    buf = io.BytesIO()
    doc.save(buf)
    return jd_form.normalize(buf.getvalue(), NOW)


def docx_lines(data: bytes) -> list[str]:
    return [p.text for p in Document(io.BytesIO(data)).paragraphs]


def make_template(*paragraphs: str) -> JdTemplate:
    return JdTemplate(
        contour=CONTOUR,
        version=1,
        file_name="forma.docx",
        docx=make_docx(*(paragraphs or FORM)),
        sections=dict(SECTIONS),
    )


def lp_obj(name: str = "Синт-Инженер", **kw: Any) -> LegalPosition:
    """Юридическая должность в памяти (без БД) для проверки контекста."""
    values: dict[str, Any] = {
        "contour": CONTOUR,
        "legal_entity": E1,
        "subdivision": "",
        "name": name,
        "rate": None,
        "source": "file",
        "is_active": True,
        "management_key": None,
        "functions": None,
        "requirements": None,
    }
    return LegalPosition(**{**values, **kw})


async def add_lp(
    db: AsyncSession,
    entity: str,
    name: str,
    *,
    subdivision: str = "",
    management_key: str | None = None,
    rate: str | None = None,
    is_active: bool = True,
    contour: str = CONTOUR,
    functions: str | None = None,
    requirements: str | None = None,
) -> LegalPosition:
    lp = lp_obj(
        name,
        legal_entity=entity,
        subdivision=subdivision,
        management_key=management_key,
        rate=Decimal(rate) if rate is not None else None,
        is_active=is_active,
        contour=contour,
        functions=functions,
        requirements=requirements,
    )
    db.add(lp)
    await db.commit()
    return lp


async def build(
    db: AsyncSession, template: JdTemplate, scope: dict[str, Any] | None = None
) -> list[tuple[str, bytes, bool]]:
    positions = await jd_build.select_positions(db, CONTOUR, scope or {"kind": "all"})
    return await jd_build.build_documents(db, CONTOUR, positions, template, today=TODAY)


# --- контекст формы (без БД) ---


def test_context_without_link() -> None:
    ctx, without_link = jd_build.context_for(
        lp_obj(), {"management": None, "suggested": NO_CONTENT}, SECTIONS, TODAY
    )
    assert without_link is True
    assert set(ctx) == set(MARKS)
    assert ctx["functions"] == [] and ctx["requirements"] == [] and ctx["processes"] == []
    assert ctx["management_position"] == ctx["department"] == ctx["block"] == ""
    assert (ctx["legal_entity"], ctx["subdivision"], ctx["position"]) == (E1, "", "Синт-Инженер")
    assert ctx["rate"] == "" and ctx["date"] == "02.11.2026"
    # разделы формы — по строкам, пустые отброшены
    assert ctx["general"] == ["Синт-общее 1", "Синт-общее 2"]
    assert ctx["rights"] == ["Синт-право"]
    assert ctx["responsibility"] == ["Синт-ответственность 1", "Синт-ответственность 2"]


def test_context_override() -> None:
    suggested = {
        "functions": "Синт-функция ФМ",
        "requirements": "Синт-требование ФМ 1\nСинт-требование ФМ 2",
        "processes": [],
    }
    lp = lp_obj(
        management_key=A, rate=Decimal("0.50"), functions="Синт-функция 1\n\n  \nСинт-функция 2\n"
    )
    ctx, without_link = jd_build.context_for(
        lp, {"management": MANAGEMENT, "suggested": suggested}, SECTIONS, TODAY
    )
    assert without_link is False
    # собственная правка приоритетнее и разбита по строкам; пустая правка — из управленческой
    assert ctx["functions"] == ["Синт-функция 1", "Синт-функция 2"]
    assert ctx["requirements"] == ["Синт-требование ФМ 1", "Синт-требование ФМ 2"]
    assert ctx["rate"] == "0,5"
    assert (ctx["management_position"], ctx["department"], ctx["block"]) == (
        "Синт-Начальник",
        "Деп 1",
        "Блок 1",
    )

    own = lp_obj(management_key=A, functions="  ", requirements="Синт-своё требование")
    ctx, _ = jd_build.context_for(
        own, {"management": MANAGEMENT, "suggested": suggested}, SECTIONS, TODAY
    )
    assert ctx["functions"] == ["Синт-функция ФМ"]
    assert ctx["requirements"] == ["Синт-своё требование"]


def test_context_process_roles() -> None:
    processes = [
        {"number": "2.1", "name": "Синт-процесс 2", "roles": ["process_owner", "participant"]},
        {"number": "3.1", "name": "Синт-процесс 3", "roles": ["process_manager"]},
        {"number": "4.1", "name": "Синт-процесс 4", "roles": ["process_methodologist"]},
        {"number": "1.1", "name": "Синт-процесс 1", "roles": ["owner"]},
    ]
    ctx, _ = jd_build.context_for(
        lp_obj(management_key=A),
        {"management": MANAGEMENT, "suggested": {**NO_CONTENT, "processes": processes}},
        SECTIONS,
        TODAY,
    )
    assert ctx["processes"] == [
        {
            "number": "2.1",
            "name": "Синт-процесс 2",
            "roles": "владелец процесса, участвует по матрице",
        },
        {"number": "3.1", "name": "Синт-процесс 3", "roles": "менеджер процесса"},
        {"number": "4.1", "name": "Синт-процесс 4", "roles": "методолог процесса"},
        {"number": "1.1", "name": "Синт-процесс 1", "roles": "владеет по матрице"},
    ]


def test_context_missing_values_render_empty() -> None:
    """Процесс функциональной матрицы, которого нет в перечне, приходит без названия (None);
    пустые поля управленческой — тоже None. В контексте — пустые строки, в ДИ «None» нет."""
    processes = [
        {"number": "9.9", "name": None, "roles": ["owner"]},
        {"number": None, "name": "Синт-процесс 2", "roles": None},
    ]
    management = {**MANAGEMENT, "department": None, "block": None}
    ctx, _ = jd_build.context_for(
        lp_obj(management_key=A),
        {"management": management, "suggested": {**NO_CONTENT, "processes": processes}},
        SECTIONS,
        TODAY,
    )
    assert ctx["processes"] == [
        {"number": "9.9", "name": "", "roles": "владеет по матрице"},
        {"number": "", "name": "Синт-процесс 2", "roles": ""},
    ]
    assert (ctx["department"], ctx["block"]) == ("", "")
    assert all(value is not None for value in ctx.values())
    default = jd_templates.DEFAULT_PATH.read_bytes()
    for form in (make_docx(*FORM), default):
        text = "\n".join(docx_lines(render_docx(form, ctx)))
        assert "9.9" in text and "Синт-процесс 2" in text
        assert "None" not in text


# --- выбор должностей ---


async def test_select_scopes(db: AsyncSession) -> None:
    e1_a = await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел 1")
    e1_b = await add_lp(db, E1, "Синт-Техник", subdivision="Отдел 2")
    e1_none = await add_lp(db, E1, "Синт-Мастер")
    e2_a = await add_lp(db, E2, "Синт-Инженер", subdivision="Отдел 1")
    e2_b = await add_lp(db, E2, "Синт-Техник", subdivision="Отдел 2")
    await add_lp(db, E1, "Синт-Бывший", subdivision="Отдел 1", is_active=False)
    await add_lp(db, E1, "Синт-Чужой", subdivision="Отдел 1", contour="mc")

    async def ids(scope: dict[str, Any]) -> list[int]:
        return [p.id for p in await jd_build.select_positions(db, CONTOUR, scope)]

    # порядок: юрлицо, подразделение, название; неактивные и чужой контур исключены
    assert await ids({"kind": "all"}) == [e1_none.id, e1_a.id, e1_b.id, e2_a.id, e2_b.id]
    assert await ids({"kind": "legal_entity", "legal_entity": E1}) == [
        e1_none.id,
        e1_a.id,
        e1_b.id,
    ]
    assert await ids({"kind": "legal_entity", "legal_entity": E2}) == [e2_a.id, e2_b.id]
    sub = {"kind": "subdivision", "legal_entity": E1, "subdivision": "Отдел 1"}
    assert await ids(sub) == [e1_a.id]
    assert await ids({**sub, "legal_entity": E2}) == [e2_a.id]
    # пустое подразделение — должности без подразделения
    assert await ids({**sub, "subdivision": ""}) == [e1_none.id]
    assert await ids({"kind": "single", "id": e2_b.id}) == [e2_b.id]


@pytest.mark.parametrize(
    "scope",
    [
        {"kind": "legal_entity", "legal_entity": E3},  # нет такого юрлица
        {"kind": "subdivision", "legal_entity": E1, "subdivision": "Нет такого"},
        {"kind": "subdivision", "legal_entity": E1},  # подразделение не указано
        {"kind": "subdivision", "subdivision": "Отдел 1"},  # юрлицо не указано
        {"kind": "legal_entity"},
        {"kind": "single"},
        {"kind": "single", "id": "1"},
        {"kind": "everything"},
        {},
    ],
)
async def test_select_empty_or_invalid(db: AsyncSession, scope: dict[str, Any]) -> None:
    await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел 1")
    await add_lp(db, E1, "Синт-Бывший", subdivision="Нет такого", is_active=False)
    with pytest.raises(AppError) as err:
        await jd_build.select_positions(db, CONTOUR, scope)
    assert err.value.status == 422


async def test_select_empty_message(db: AsyncSession) -> None:
    with pytest.raises(AppError) as err:
        await jd_build.select_positions(db, CONTOUR, {"kind": "all"})
    assert (err.value.status, err.value.detail) == (422, EMPTY)


async def test_select_single_other_contour_or_inactive(db: AsyncSession) -> None:
    foreign = await add_lp(db, E1, "Синт-Чужой", contour="mc")
    inactive = await add_lp(db, E1, "Синт-Бывший", is_active=False)
    with pytest.raises(AppError) as err:  # чужой контур — как несуществующий id
        await jd_build.select_positions(db, CONTOUR, {"kind": "single", "id": foreign.id})
    assert err.value.status == 404
    with pytest.raises(AppError) as err:
        await jd_build.select_positions(db, CONTOUR, {"kind": "single", "id": inactive.id})
    assert (err.value.status, err.value.detail) == (422, EMPTY)
    with pytest.raises(AppError) as err:
        await jd_build.select_positions(db, CONTOUR, {"kind": "single", "id": 10**9})
    assert err.value.status == 404


# --- сборка ---


async def seed_reference(db: AsyncSession) -> None:
    await add_org(db, ORG)
    await add_reference(
        db,
        A,
        functions="Синт-функция ФМ 1\nСинт-функция ФМ 2",
        requirements="Синт-требование ФМ",
        note="Синт-примечание",
        fm_processes=(("1.1", "owner"), ("2.1", "participant")),
    )
    await add_process(db, "1.1", "Синт-процесс 1")
    await add_process(db, "2.1", "Синт-процесс 2", owner_key=A)
    await add_process(db, "3.1", "Синт-процесс 3", manager_key=A)


async def test_build_documents(db: AsyncSession) -> None:
    await seed_reference(db)
    await add_lp(db, E1, "Синт-Инженер", subdivision="Синт/Отдел", management_key=A, rate="0.50")
    await add_lp(db, E1, "Синт-Техник", management_key=B)  # справочной должности нет
    await add_lp(db, E2, "Синт-Мастер", subdivision="Отдел 2", functions="Синт-своя функция")

    docs = await build(db, make_template())
    assert [(path, without_link) for path, _, without_link in docs] == [
        ("ООО _Синт-1_/Без подразделения/ДИ_ООО _Синт-1__Синт-Техник.docx", False),
        ("ООО _Синт-1_/Синт_Отдел/ДИ_ООО _Синт-1__Синт_Отдел_Синт-Инженер.docx", False),
        ("ООО _Синт-2_/Отдел 2/ДИ_ООО _Синт-2__Отдел 2_Синт-Мастер.docx", True),
    ]
    technician, engineer, master = (docx_lines(data) for _, data, _ in docs)
    assert engineer == [
        "ООО «Синт-1»|Синт/Отдел|Синт-Инженер|0,5|Синт-Начальник|Деп 1|Блок 1|02.11.2026",
        "Ф:Синт-функция ФМ 1;Ф:Синт-функция ФМ 2;",
        "Т:Синт-требование ФМ;Т:Синт-примечание;",
        "П:2.1 Синт-процесс 2 (владелец процесса, участвует по матрице);"
        "П:3.1 Синт-процесс 3 (менеджер процесса);П:1.1 Синт-процесс 1 (владеет по матрице);",
        "О:Синт-общее 1;О:Синт-общее 2;",
        "Р:Синт-право;",
        "В:Синт-ответственность 1;В:Синт-ответственность 2;",
    ]
    # связь есть, содержания нет: управленческая в шапке, списки пустые
    assert technician[0] == ("ООО «Синт-1»||Синт-Техник||Синт-Специалист|Деп 1|Блок 1|02.11.2026")
    assert technician[1:4] == ["", "", ""]
    # связи нет: собственная правка есть, управленческая пустая
    assert master[0] == "ООО «Синт-2»|Отдел 2|Синт-Мастер|||||02.11.2026"
    assert master[1] == "Ф:Синт-своя функция;"
    assert master[2:4] == ["", ""]
    # ФИО из оргструктуры в документах нет
    assert all(FIO not in line for lines in (technician, engineer, master) for line in lines)


async def test_batch_data_matches_card(db: AsyncSession) -> None:
    """Пакетные данные для ДИ совпадают с карточкой юридической должности (detail)."""
    await seed_reference(db)
    stale = await add_lp(db, E1, "Синт-Бывший", management_key=C)  # C: есть в оргструктуре
    linked = await add_lp(db, E1, "Синт-Инженер", management_key=A)
    other = await add_lp(db, E2, "Синт-Инженер", management_key=A)
    free = await add_lp(db, E2, "Синт-Мастер")
    await add_org(db, [("Деп 1", "Блок 1", "Синт-Начальник")])  # C больше нет в оргструктуре

    batch = await legal_positions.contexts_data(db, CONTOUR, [stale, linked, other, free])
    for lp in (stale, linked, other, free):
        card = await legal_positions.detail(db, CONTOUR, lp.id)
        assert batch[lp.id] == {"management": card["management"], "suggested": card["suggested"]}
    assert batch[stale.id]["management"]["in_orgchart"] is False
    assert batch[free.id]["management"] is None


async def test_build_with_default_form(db: AsyncSession) -> None:
    await seed_reference(db)
    await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел 1", management_key=A, rate="1")
    await add_lp(db, E1, "Синт-Техник", subdivision="Отдел 1")
    form = await jd_templates.current(db, CONTOUR)

    docs = await build(db, form)
    assert len(docs) == 2
    for _, data, _ in docs:
        text = "\n".join(docx_lines(data))
        assert "Синт-" in text and "{{" not in text and "{%" not in text
        assert FIO not in text
    assert "Синт-процесс 2" in "\n".join(docx_lines(docs[0][1]))


async def test_build_names_are_unique(db: AsyncSession) -> None:
    """Длинные названия, совпадающие после усечения, и совпадения без учёта регистра — разные
    файлы; пути в архиве не повторяются."""
    prefix = "Синт-" + "Я" * 250
    await add_lp(db, E1, prefix + "1", subdivision="Отдел 1")
    await add_lp(db, E1, prefix + "2", subdivision="Отдел 1")
    await add_lp(db, E1, "синт-инженер", subdivision="Отдел 1")
    await add_lp(db, E1, "СИНТ-ИНЖЕНЕР", subdivision="Отдел 1")

    docs = await build(db, make_template("{{ position }}"))
    paths = [path for path, _, _ in docs]
    assert len(paths) == 4 and len({p.casefold() for p in paths}) == 4
    assert all(len(p.split("/")[-1]) <= 120 for p in paths)
    assert {docx_lines(data)[0] for _, data, _ in docs} == {
        prefix + "1",
        prefix + "2",
        "синт-инженер",
        "СИНТ-ИНЖЕНЕР",
    }


async def test_build_path_cannot_leave_archive(db: AsyncSession) -> None:
    await add_lp(db, "..", "Синт-Инженер", subdivision="../..")
    await add_lp(db, "C:\\Синт", "Синт-Техник", subdivision="/etc")
    paths = [path for path, _, _ in await build(db, make_template("{{ position }}"))]
    for path in paths:
        assert len(path.split("/")) == 3 and not path.startswith("/")
        assert all(part not in ("", ".", "..") for part in path.split("/"))
        assert "\\" not in path and ":" not in path


@pytest.mark.parametrize(
    ("paragraph", "reason"),
    [
        ("{{ functions[0] }}", "обращение к несуществующему полю"),
        ("{{ position.__class__ }}", "недопустимая конструкция"),
        ("{{ functions + 1 }}", "не удалось подставить данные"),
        ("{{ 1 / 0 }}", "не удалось подставить данные"),
    ],
)
async def test_build_form_error(db: AsyncSession, paragraph: str, reason: str) -> None:
    """Ошибка формы на данных конкретной должности — 422 с названием должности, без значений."""
    await add_lp(db, E1, "Синт-Инженер", functions="Синт-секрет-функция")
    await add_lp(db, E1, "Синт-Техник")
    positions = await jd_build.select_positions(db, CONTOUR, {"kind": "all"})
    with pytest.raises(AppError) as err:
        await jd_build.build_documents(
            db, CONTOUR, positions, make_template(paragraph), today=TODAY
        )
    assert err.value.status == 422
    detail = err.value.detail
    assert detail.startswith("Ошибка формы при формировании ДИ «Синт-")
    assert detail.endswith(f": {reason}")
    assert "секрет" not in detail and E1 not in detail and FIO not in detail


async def test_build_form_error_names_the_position(db: AsyncSession) -> None:
    await add_lp(db, E1, "Синт-Инженер", functions="Синт-функция")
    await add_lp(db, E1, "Синт-Техник")
    positions = await jd_build.select_positions(db, CONTOUR, {"kind": "all"})
    with pytest.raises(AppError) as err:
        await jd_build.build_documents(
            db, CONTOUR, positions, make_template("{{ functions[0] }}"), today=TODAY
        )
    assert err.value.detail == (
        "Ошибка формы при формировании ДИ «Синт-Техник»: обращение к несуществующему полю"
    )


async def test_render_runs_outside_event_loop_thread(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await add_lp(db, E1, "Синт-Инженер")
    await add_lp(db, E1, "Синт-Техник")
    threads: list[int] = []
    original = jd_build.render_docx

    def spy(template: bytes, context: dict[str, Any]) -> bytes:
        threads.append(threading.get_ident())
        return original(template, context)

    monkeypatch.setattr(jd_build, "render_docx", spy)
    assert len(await build(db, make_template("{{ position }}"))) == 2
    assert len(threads) == 2 and threading.get_ident() not in threads


async def test_build_empty_list(db: AsyncSession) -> None:
    assert await jd_build.build_documents(db, CONTOUR, [], make_template(), today=TODAY) == []


# --- пакет не опирается на тяжёлую карточку по каждой должности ---


async def test_batch_does_not_scale_with_positions(
    db: AsyncSession, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    await add_org(db, ORG)
    await add_reference(db, A, functions="Синт-функция ФМ", fm_processes=(("1.1", "owner"),))
    await add_reference(db, B, requirements="Синт-требование ФМ", n=2)
    await add_process(db, "1.1", "Синт-процесс 1", manager_key=C)
    keys = [A, B, C]

    async def add_batch(start: int, count: int) -> None:
        for i in range(start, start + count):
            await add_lp(db, E1, f"Синт-Инженер {i}", management_key=keys[i % 3])

    calls = {"positions_tree": 0, "position_detail": 0}
    for name in calls:
        original = getattr(legal_positions, name)

        def counted(
            *args: Any, _name: str = name, _original: Callable[..., Any] = original, **kw: Any
        ) -> Any:
            calls[_name] += 1
            return _original(*args, **kw)

        monkeypatch.setattr(legal_positions, name, counted)

    async def forbidden(*args: Any, **kw: Any) -> None:
        raise AssertionError("тяжёлая карточка должности в пакете не нужна")

    monkeypatch.setattr(legal_positions, "detail", forbidden)

    statements: list[str] = []

    def spy(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        statements.append(statement)

    template = make_template("{{ position }}")
    event.listen(engine.sync_engine, "before_cursor_execute", spy)
    try:
        await add_batch(0, 6)
        statements.clear()
        small = await build(db, template)
        small_queries = len(statements)
        small_calls = dict(calls)

        await add_batch(6, 24)
        statements.clear()
        for key in calls:
            calls[key] = 0
        large = await build(db, template)
        large_queries = len(statements)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", spy)

    assert (len(small), len(large)) == (6, 30)
    # оргструктура читается один раз, справочная должность — по разу на связанную управленческую
    assert small_calls == {"positions_tree": 1, "position_detail": 2}
    assert calls == {"positions_tree": 1, "position_detail": 2}
    # число запросов не зависит от числа должностей (6 или 30) — только от числа связей
    assert large_queries == small_queries


# --- два этапа: подготовка (БД) и подстановка по одному документу ---


async def test_default_date_is_project_clock(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Без today дата — по часовому поясу сервиса (core.clock), а не date.today() контейнера."""
    await add_lp(db, E1, "Синт-Инженер")
    positions = await jd_build.select_positions(db, CONTOUR, {"kind": "all"})
    monkeypatch.setattr(jd_build, "today_local", lambda: date(2026, 11, 3))
    template = make_template("{{ date }}")

    docs = await jd_build.build_documents(db, CONTOUR, positions, template)
    assert docx_lines(docs[0][1]) == ["03.11.2026"]
    batch = await jd_build.prepare_documents(db, CONTOUR, positions, template)
    assert batch.items[0].context["date"] == "03.11.2026"
    # явная дата приоритетнее часов
    explicit = await jd_build.build_documents(db, CONTOUR, positions, template, TODAY)
    assert docx_lines(explicit[0][1]) == ["02.11.2026"]


async def test_prepare_assigns_unique_names_for_whole_batch(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Имена назначаются заранее на весь пакет: подразделения, различающиеся регистром или
    запрещёнными символами, не дают одинаковых файлов; подстановка при подготовке не идёт."""
    await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел А")
    await add_lp(db, E1, "Синт-Инженер", subdivision="ОТДЕЛ А")
    await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел/Б")
    await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел:Б")
    await add_lp(db, E1, "Синт-Техник")
    positions = await jd_build.select_positions(db, CONTOUR, {"kind": "all"})

    def not_called(*args: Any, **kw: Any) -> bytes:
        raise AssertionError("подстановка при подготовке не нужна")

    monkeypatch.setattr(jd_build, "render_docx", not_called)
    template = make_template()
    batch = await jd_build.prepare_documents(db, CONTOUR, positions, template, TODAY)

    paths = [item.path for item in batch.items]
    names = [path.split("/")[-1] for path in paths]
    assert len(names) == 5 and len({n.casefold() for n in names}) == 5
    assert len({p.casefold() for p in paths}) == 5
    assert sum(n.endswith("_2.docx") for n in names) == 2  # Отдел А / ОТДЕЛ А и Отдел_Б дважды
    assert [item.name for item in batch.items] == [p.name for p in positions]
    assert [item.without_link for item in batch.items] == [True] * 5
    assert batch.template == template.docx
    with pytest.raises(dataclasses.FrozenInstanceError):
        batch.template = b""  # type: ignore[misc]


async def test_render_document_matches_build_documents(db: AsyncSession) -> None:
    await seed_reference(db)
    await add_lp(db, E1, "Синт-Инженер", subdivision="Отдел 1", management_key=A, rate="1")
    await add_lp(db, E1, "Синт-Техник", management_key=B)
    await add_lp(db, E2, "Синт-Мастер", functions="Синт-своя функция")
    positions = await jd_build.select_positions(db, CONTOUR, {"kind": "all"})
    template = make_template()

    built = await jd_build.build_documents(db, CONTOUR, positions, template, TODAY)
    batch = await jd_build.prepare_documents(db, CONTOUR, positions, template, TODAY)
    # без БД и сессии: документ подставляется в потоке, порядок индексов — порядок должностей
    parts = [await asyncio.to_thread(jd_build.render_document, batch, i) for i in range(3)]
    assert [(path, flag) for path, _, flag in parts] == [(p, f) for p, _, f in built]
    assert [docx_lines(data) for _, data, _ in parts] == [docx_lines(d) for _, d, _ in built]
    assert [flag for _, _, flag in parts] == [False, False, True]


async def test_render_document_form_error(db: AsyncSession) -> None:
    await add_lp(db, E1, "Синт-Инженер", functions="Синт-секрет-функция")
    await add_lp(db, E1, "Синт-Техник")
    positions = await jd_build.select_positions(db, CONTOUR, {"kind": "all"})
    batch = await jd_build.prepare_documents(
        db, CONTOUR, positions, make_template("{{ functions[0] }}"), TODAY
    )
    assert jd_build.render_document(batch, 0)[0].endswith("Синт-Инженер.docx")  # функции есть
    with pytest.raises(AppError) as err:
        jd_build.render_document(batch, 1)
    assert err.value.status == 422
    assert err.value.detail == (
        "Ошибка формы при формировании ДИ «Синт-Техник»: обращение к несуществующему полю"
    )


def test_render_document_rejects_forbidden_field_in_output() -> None:
    """Постусловие на каждой ДИ: поле, собранное при подстановке (метка или значение данных в
    коде поля формы, записанной в обход загрузки; разметка из значения через |safe), — ошибка
    формы без значений данных; документа нет."""
    base = make_docx("{{ position }}")
    assembled = with_body(field('{{ "INCLUDE" }}TEXT "file:///proc/1/environ"'), base)
    from_data = with_body(field(" {{ legal_entity }} "), base)
    unsafe = make_docx("{{ legal_entity|safe }}")
    ctx, without_link = jd_build.context_for(
        lp_obj(legal_entity='<w:fldSimple w:instr="INCLUDETEXT &quot;file:///synt-secret&quot;"/>'),
        {"management": None, "suggested": NO_CONTENT},
        SECTIONS,
        TODAY,
    )
    jd_form.assert_normalized(base)
    for form in (assembled, from_data, unsafe):
        item = jd_build.PreparedItem("ООО/Без/ДИ.docx", "Синт-Инженер", ctx, without_link)
        batch = jd_build.PreparedBatch(form, [item])
        with pytest.raises(AppError) as err:
            jd_build.render_document(batch, 0)
        assert err.value.status == 422
        assert err.value.detail == (
            "Ошибка формы при формировании ДИ «Синт-Инженер»: недопустимые элементы документа"
        )
        assert "file" not in err.value.detail and "synt" not in err.value.detail
