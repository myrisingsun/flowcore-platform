"""Форма должностной инструкции (спринт 29): метки, песочница jinja, проверка формы.

Данные синтетические: «Синт-…»; ФИО нет."""

import copy
import io
import time
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from docx import Document
from jinja2 import UndefinedError
from jinja2.exceptions import SecurityError

from app.core.errors import AppError
from app.services import jd_form, jd_render
from app.services.jd_render import MARK_DESCRIPTIONS, MARKS, check_template, render_docx

DEFAULT = Path(__file__).resolve().parents[2] / "templates" / "jd_default.docx"
NOW = datetime(2026, 11, 2, 9, 30, tzinfo=UTC)


def make_docx(*paragraphs: str) -> bytes:
    """Форма, как она хранится, — нормализованная (jd_form.normalize)."""
    doc = Document()
    for text in paragraphs:
        doc.add_paragraph(text)
    buf = io.BytesIO()
    doc.save(buf)
    return jd_form.normalize(buf.getvalue(), NOW)


def docx_text(data: bytes) -> str:
    return "\n".join(p.text for p in Document(io.BytesIO(data)).paragraphs)


def context(**over: Any) -> dict[str, Any]:
    ctx: dict[str, Any] = {
        "legal_entity": "ООО «Синт-1»",
        "subdivision": "Синт-подразделение",
        "position": "Синт-Инженер",
        "rate": "1,5",
        "management_position": "Синт-Начальник",
        "department": "Синт-департамент",
        "block": "Синт-блок",
        "functions": ["Синт-функция А", "Синт-функция Б"],
        "requirements": ["Синт-требование"],
        "processes": [{"number": "1.2", "name": "Синт-процесс", "roles": "Исполнитель"}],
        "general": ["Синт-общее положение"],
        "rights": ["Синт-право"],
        "responsibility": ["Синт-ответственность"],
        "date": "02.11.2026",
    }
    ctx.update(over)
    return ctx


def test_marks() -> None:
    assert MARKS == (
        "legal_entity",
        "subdivision",
        "position",
        "rate",
        "management_position",
        "department",
        "block",
        "functions",
        "requirements",
        "processes",
        "general",
        "rights",
        "responsibility",
        "date",
    )
    assert set(jd_render.SAMPLE_CONTEXT) == set(MARKS)


def test_mark_descriptions() -> None:
    """Описание у каждой метки, в порядке MARKS; списочные метки так и названы."""
    assert tuple(MARK_DESCRIPTIONS) == MARKS
    assert all(isinstance(d, str) and d.strip() for d in MARK_DESCRIPTIONS.values())
    for name in ("functions", "requirements", "processes", "general", "rights", "responsibility"):
        assert "список" in MARK_DESCRIPTIONS[name]
    assert all(field in MARK_DESCRIPTIONS["processes"] for field in ("number", "name", "roles"))


def test_default_form_is_valid_and_renders() -> None:
    data = jd_form.normalize(DEFAULT.read_bytes(), NOW)
    check_template(data)
    text = docx_text(render_docx(data, context()))
    for expected in (
        "ДОЛЖНОСТНАЯ ИНСТРУКЦИЯ",
        "Синт-Инженер",
        "ООО «Синт-1»",
        "Синт-подразделение",
        "1. Общие положения",
        "2. Функции",
        "3. Требования к квалификации",
        "4. Участие в процессах",
        "5. Права",
        "6. Ответственность",
        "Синт-функция А",
        "Синт-функция Б",
        "Синт-требование",
        "1.2 Синт-процесс",
        "Исполнитель",
        "Синт-общее положение",
        "Синт-право",
        "Синт-ответственность",
        "02.11.2026",
        "Ознакомлен: ____",
    ):
        assert expected in text, expected
    assert "{{" not in text
    assert "{%" not in text
    assert "None" not in text


def test_default_form_font_is_open_sans() -> None:
    doc = Document(io.BytesIO(DEFAULT.read_bytes()))
    assert doc.styles["Normal"].font.name == "Open Sans"


def test_render_sandbox() -> None:
    for expr in (
        "''.__class__.__mro__",
        "position.__class__.__base__.__subclasses__()",
        "functions.__class__",
    ):
        with pytest.raises(AppError) as exc:
            check_template(make_docx("{{ " + expr + " }}"))
        assert exc.value.status == 422
        assert exc.value.detail == "Ошибка в форме: недопустимая конструкция"


def test_sandbox_blocks_mutation_of_context() -> None:
    before = copy.deepcopy(jd_render.SAMPLE_CONTEXT)
    for expr in (
        "functions.clear()",
        "processes.clear()",
        "requirements.append('X')",
        "processes[0].update(name='X')",
        "functions.pop()",
    ):
        with pytest.raises(AppError) as exc:
            check_template(make_docx("{{ " + expr + " }}"))
        assert exc.value.status == 422
        assert exc.value.detail == "Ошибка в форме: недопустимая конструкция", expr
    assert jd_render.SAMPLE_CONTEXT == before


def test_check_template_uses_a_copy_of_sample_context(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[dict[str, Any]] = []
    original = jd_render._render

    def spy(template: bytes, context: dict[str, Any], env: Any) -> bytes:
        seen.append(context)
        return original(template, context, env)

    monkeypatch.setattr(jd_render, "_render", spy)
    check_template(make_docx("{{ position }}"))
    (ctx,) = seen
    assert ctx == jd_render.SAMPLE_CONTEXT
    assert ctx is not jd_render.SAMPLE_CONTEXT
    assert ctx["functions"] is not jd_render.SAMPLE_CONTEXT["functions"]
    assert ctx["processes"][0] is not jd_render.SAMPLE_CONTEXT["processes"][0]


def test_sandbox_limits_resource_exhaustion() -> None:
    for expr in (
        "9**99**99**99",  # jinja считает слева направо: ((9**99)**99)**99
        "(9**99)**99",
        "2**101",
        "2**-101",
        "2.0**1e10",
        "'a'**2",
        "'a'*100000",
        "'a'*10001",
        "10001*'a'",
        "[1]*100000",
        "(1, 2)*5001",
        "position*10001",
        "functions*10000",
    ):
        form = make_docx("{{ " + expr + " }}")  # сборка формы — вне замера
        started = time.perf_counter()
        with pytest.raises(AppError) as exc:
            check_template(form)
        assert time.perf_counter() - started < 1, expr
        assert exc.value.status == 422
        assert exc.value.detail == "Ошибка в форме: недопустимая конструкция", expr


def test_render_docx_uses_the_same_limits() -> None:
    ctx = context()
    for expr in ("[1]*100000", "functions.clear()", "9**99**99**99"):
        form = make_docx("{{ " + expr + " }}")  # сборка формы — вне замера
        started = time.perf_counter()
        with pytest.raises(SecurityError):
            render_docx(form, ctx)
        assert time.perf_counter() - started < 1, expr
    assert ctx == context()  # данные вызывающего не изменены


def test_sandbox_allows_small_arithmetic() -> None:
    expr_to_text = {
        "2**10": "1024",
        "2**100 == 1267650600228229401496703205376": "True",
        "9**9**9 == (9**9)**9": "True",  # левая ассоциативность: число из 78 цифр, не взрыв
        "2**-3": "0.125",
        "'a'*3": "aaa",
        "'a'*10000 == 'a'*10000": "True",
        "[1, 2]*2": "[1, 2, 1, 2]",
        "3*4": "12",
        "1.5*2": "3.0",
        "'ab'*0": "",
        "'ab'*-3": "",
    }
    for expr, text in expr_to_text.items():
        out = render_docx(make_docx("{{ " + expr + " }}"), context())
        assert docx_text(out) == text, expr


def test_unknown_mark_in_arithmetic_is_still_reported() -> None:
    with pytest.raises(AppError) as exc:
        check_template(make_docx("{{ fio ** 2 }}", "{{ phone * 2 }}"))
    assert exc.value.detail == "Форма содержит неизвестные метки: fio, phone"


def test_unknown_mark() -> None:
    with pytest.raises(AppError) as exc:
        check_template(make_docx("{{ position }}", "{{ fio }}", "{{ phone }} {{ fio }}"))
    assert exc.value.status == 422
    assert exc.value.detail == "Форма содержит неизвестные метки: fio, phone"


def test_unknown_mark_in_branch_not_taken_by_sample() -> None:
    # образец контекста ветку не выполнит, но на других данных форма упала бы
    form = make_docx("{% if not position %}", "{{ fio }}", "{% endif %}")
    with pytest.raises(AppError) as exc:
        check_template(form)
    assert exc.value.detail == "Форма содержит неизвестные метки: fio"


def test_loop_variables_and_jinja_globals_are_not_unknown_marks() -> None:
    check_template(
        make_docx(
            "{%p for p in processes %}",
            "{{ loop.index }}. {{ p.number }} {{ p.name }}",
            "{%p endfor %}",
            "{{ range(3)|join(',') }} {{ position|upper }}",
        )
    )


def test_syntax_error_reports_paragraph_number() -> None:
    cases = (
        (("{{ position }}", "Ничего особенного", "{{ position | }}", "Конец"), 3),
        (("{{ position }}", "Ничего особенного", "{% if position %}", "Нет endif"), 3),
        (("Абзац", "{% for x in functions %}"), 2),
    )
    for paragraphs, line in cases:
        with pytest.raises(AppError) as exc:
            check_template(make_docx(*paragraphs))
        assert exc.value.status == 422
        assert exc.value.detail == f"Ошибка в форме: строка {line}", paragraphs


def test_errors_do_not_echo_data() -> None:
    for form in (
        make_docx("{{ position.nope }}"),  # несуществующее поле
        make_docx("{{ processes[5] }}"),  # нет элемента
        make_docx("{{ rate + 1 }}"),  # ошибка выполнения
        make_docx("{% include 'x' %}"),  # загрузчика нет
    ):
        with pytest.raises(AppError) as exc:
            check_template(form)
        assert exc.value.status == 422
        assert exc.value.detail.startswith("Ошибка в форме")
        assert "Синт" not in exc.value.detail


def test_broken_docx_is_422_not_500() -> None:
    with pytest.raises(AppError) as exc:
        check_template(b"PK\x03\x04not a docx")
    assert exc.value.status == 422


def test_empty_lists_render() -> None:
    data = DEFAULT.read_bytes()
    out = render_docx(data, context(functions=[], requirements=[], processes=[], general=[]))
    text = docx_text(out)
    assert "2. Функции" in text
    assert "Синт-функция" not in text
    assert "{" not in text
    # результат — настоящий DOCX
    assert zipfile.ZipFile(io.BytesIO(out)).testzip() is None


def test_empty_optional_marks_render() -> None:
    text = docx_text(
        render_docx(
            DEFAULT.read_bytes(),
            context(subdivision="", processes=[{"number": "1", "name": "Синт", "roles": ""}]),
        )
    )
    assert "{" not in text
    assert "1 Синт" in text
    assert "1 Синт —" not in text  # без ролей тире не нужно


def test_values_are_escaped() -> None:
    out = render_docx(make_docx("{{ position }}"), context(position="Синт <А> & «Б»"))
    assert docx_text(out) == "Синт <А> & «Б»"


def test_missing_mark_in_context_fails() -> None:
    ctx = context()
    del ctx["position"]
    with pytest.raises(UndefinedError, match="position"):
        render_docx(make_docx("{{ position }}"), ctx)


def test_jinja_helper_globals_are_removed() -> None:
    """lipsum, cycler, joiner форме не нужны: lipsum(n=…) даёт десятки мегабайт текста."""
    env = jd_render._environment()
    assert not {"lipsum", "cycler", "joiner"} & set(env.globals)
    assert {"range", "dict", "namespace"} <= set(env.globals)  # остальное как было
    for name, expr in (
        ("lipsum", "lipsum(n=200000)"),
        ("cycler", "cycler('a', 'b').next()"),
        ("joiner", "joiner(',')()"),
    ):
        form = make_docx("{{ " + expr + " }}")  # сборка формы — вне замера
        started = time.perf_counter()
        with pytest.raises(AppError) as exc:
            check_template(form)
        assert time.perf_counter() - started < 1, expr
        assert exc.value.detail == f"Форма содержит неизвестные метки: {name}"
        with pytest.raises(UndefinedError):
            render_docx(make_docx("{{ " + expr + " }}"), context())


def test_sandbox_limits_printf_width() -> None:
    """Оператор % со строкой слева: ширина и точность не больше 1000, без «*»."""
    for expr in (
        "'%50000000s' % position",
        "'%1001s' % position",
        "'%.1001s' % position",
        "'%-01001d' % 1",
        "'%*s' % (5000, position)",
        "'%.*f' % (5000, 1.5)",
        "'%(a)5000s' % {'a': position}",
        "'%((a))5000s' % {'(a)': position}",  # ключ со скобками: ширина после него
        "'%%%5000s' % position",
        "('%' ~ '5000s') % position",
        "'%099999999999999999999s' % position",
        "('%' + '9' * 4400 + 's') % position",
    ):
        form = make_docx("{{ " + expr + " }}")  # сборка формы — вне замера
        started = time.perf_counter()
        with pytest.raises(AppError) as exc:
            check_template(form)
        assert time.perf_counter() - started < 1, expr
        assert exc.value.status == 422
        assert exc.value.detail == "Ошибка в форме: недопустимая конструкция", expr
    with pytest.raises(SecurityError):
        render_docx(make_docx("{{ '%50000000s' % position }}"), context())


def test_sandbox_allows_small_printf() -> None:
    expr_to_text = {
        "'%5s|' % 'ab'": "   ab|",
        "'%.2f' % 1.5": "1.50",
        "'%s · %s' % (position, rate)": "Синт-Инженер · 1,5",
        "'%(p)s' % {'p': position}": "Синт-Инженер",
        "'%%5000s' % ()": "%5000s",  # «%%» — сам знак процента, не ширина
        "('%1000s' % 'a')|length": "1000",
        "7 % 3": "1",
        "7.5 % 2": "1.5",
    }
    for expr, text in expr_to_text.items():
        out = render_docx(make_docx("{{ " + expr + " }}"), context())
        assert docx_text(out) == text, expr
