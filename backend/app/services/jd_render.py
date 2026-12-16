"""Форма должностной инструкции (спринт 29): метки и подстановка данных в DOCX.

Форма — обычный DOCX с метками jinja (docxtpl). Её загружает администратор, поэтому шаблон
выполняется в песочнице (FormEnvironment): обращение к служебным атрибутам объектов
запрещено, методы, изменяющие списки и словари, недоступны, возведение в степень, умножение
последовательностей и ширина в `строка % значения` ограничены, встроенных lipsum / cycler /
joiner нет, неизвестная метка — ошибка (StrictUndefined), значения экранируются. Ошибки
формы говорят только об именах меток и номере абзаца — значения данных в них не попадают."""

import copy
import io
import re
from collections.abc import Iterator
from decimal import Decimal
from typing import Any

from docxtpl import DocxTemplate
from jinja2 import StrictUndefined, TemplateSyntaxError, Undefined, UndefinedError
from jinja2.exceptions import SecurityError
from jinja2.nodes import EvalContext
from jinja2.sandbox import ImmutableSandboxedEnvironment

from app.core.errors import AppError
from app.core.logging import get_logger
from app.services.jd_form import assert_normalized

log = get_logger(__name__)

# Единственный набор меток формы и их описания для администратора (вкладка «Форма ДИ»).
# Списки строк — functions, requirements, general, rights, responsibility; processes — список
# {number, name, roles}; date — «дд.мм.гггг». Порядок — порядок показа.
MARK_DESCRIPTIONS: dict[str, str] = {
    "legal_entity": "Юридическое лицо",
    "subdivision": "Подразделение юрлица (может быть пустым)",
    "position": "Название юридической должности",
    "rate": "Количество ставок, например «1,5» (может быть пустым)",
    "management_position": "Связанная управленческая должность (без связи — пусто)",
    "department": "Департамент управленческой должности",
    "block": "Блок / направление управленческой должности",
    "functions": "Функции — список строк: правка юридической должности или функции управленческой",
    "requirements": (
        "Требования — список строк: правка юридической должности или требования управленческой"
    ),
    "processes": (
        "Процессы управленческой должности — список; у пункта поля number (номер), "
        "name (название), roles (роли через запятую)"
    ),
    "general": "Общие положения — список строк из раздела формы",
    "rights": "Права — список строк из раздела формы",
    "responsibility": "Ответственность — список строк из раздела формы",
    "date": "Дата формирования ДИ, «дд.мм.гггг»",
}
MARKS: tuple[str, ...] = tuple(MARK_DESCRIPTIONS)

# Образец данных для проверки формы при загрузке: все метки, синтетические значения.
SAMPLE_CONTEXT: dict[str, Any] = {
    "legal_entity": "ООО «Синт-1»",
    "subdivision": "Синт-подразделение",
    "position": "Синт-Инженер",
    "rate": "1,5",
    "management_position": "Синт-Начальник",
    "department": "Синт-департамент",
    "block": "Синт-блок",
    "functions": ["Синт-функция 1", "Синт-функция 2"],
    "requirements": ["Синт-требование 1", "Синт-требование 2"],
    "processes": [{"number": "1.1", "name": "Синт-процесс", "roles": "Исполнитель"}],
    "general": ["Синт-общее положение"],
    "rights": ["Синт-право"],
    "responsibility": ["Синт-ответственность"],
    "date": "01.01.2026",
}

_FORM_ERROR = "Ошибка в форме: "
_MAX_NAMES = 20  # сколько неизвестных меток перечислить в сообщении
_MAX_NAME_LEN = 50


MAX_EXPONENT = 100  # |показатель| степени; 2**100 ещё считается, 2**101 — нет
MAX_POWER_BITS = 16_384  # размер целого результата степени (~4900 цифр): цепочка a**99**99**99
# в jinja левоассоциативна и при показателях ≤ 100 растёт до сотен мегабит
MAX_SEQUENCE = 10_000  # длина строки, списка или кортежа, полученного умножением на число
MAX_FORMAT_WIDTH = 1000  # ширина и точность в `строка % значения`
_DIGITS = "0123456789"
_FORBIDDEN_GLOBALS = ("lipsum", "cycler", "joiner")  # форме не нужны; lipsum(n=…) — мегабайты


def _printf_sizes(fmt: str) -> Iterator[str]:
    """Ширина и точность каждой подстановки `%…` строки формата — как их читает Python:
    `%%` — знак процента; ключ `%(…)` с вложенными скобками; флаги; `*` или цифры."""
    i, n = 0, len(fmt)
    while (i := fmt.find("%", i) + 1) > 0:
        if i < n and fmt[i] == "%":
            i += 1
            continue
        if i < n and fmt[i] == "(":
            depth, i = 1, i + 1
            while i < n and depth:
                depth += {"(": 1, ")": -1}.get(fmt[i], 0)
                i += 1
        while i < n and fmt[i] in "-+ #0":
            i += 1
        for prefix in ("", "."):
            if prefix and not (i < n and fmt[i] == "."):
                break
            i += len(prefix)
            start = i
            if i < n and fmt[i] == "*":
                i += 1
            else:
                while i < n and fmt[i] in _DIGITS:
                    i += 1
            yield fmt[start:i]


def _check_printf(fmt: str) -> None:
    for size in _printf_sizes(fmt):
        if size == "*" or (size and (len(size) > 4 or int(size) > MAX_FORMAT_WIDTH)):
            raise SecurityError("слишком большая ширина форматирования")


class FormEnvironment(ImmutableSandboxedEnvironment):
    """Песочница форм: без изменения списков и словарей, с ограничением `**`, `*` и ширины в
    `строка % значения`, без lipsum / cycler / joiner, чтобы форма не могла занять процесс
    (`9**9**9`, `'a'*10**9`, `'%50000000s' % x`). Диапазон range() ограничен jinja."""

    intercepted_binops = frozenset({"**", "*", "%"})

    def __init__(self, **options: Any) -> None:
        super().__init__(**options)
        for name in _FORBIDDEN_GLOBALS:
            self.globals.pop(name, None)

    def call_binop(self, context: EvalContext, operator: str, left: Any, right: Any) -> Any:
        if operator == "%":
            if isinstance(left, str):
                _check_printf(left)
        elif operator == "**":
            if not isinstance(left, Undefined | Decimal | int | float):
                raise SecurityError("степень не числа")
            if isinstance(right, Decimal | int | float) and abs(right) > MAX_EXPONENT:
                raise SecurityError("слишком большая степень")
            if isinstance(left, int) and isinstance(right, int) and right > 0:
                if abs(left).bit_length() * right > MAX_POWER_BITS:
                    raise SecurityError("слишком большой результат степени")
        elif operator == "*":
            for seq, count in ((left, right), (right, left)):
                if (
                    isinstance(seq, str | bytes | list | tuple)
                    and isinstance(count, int)
                    and len(seq) * count > MAX_SEQUENCE
                ):
                    raise SecurityError("слишком длинная последовательность")
        return super().call_binop(context, operator, left, right)


def _environment() -> FormEnvironment:
    return FormEnvironment(undefined=StrictUndefined, autoescape=True)


class _FormTemplate(DocxTemplate):
    """docxtpl без подстановки в свойства документа: render_properties пишет в core.xml пустые
    dc:creator, dc:title и т. п., а свойства формы — только даты (jd_form.normalize)."""

    def render_properties(self, context: dict[str, Any], jinja_env: Any = None) -> None:
        return None


def _render(template: bytes, context: dict[str, Any], env: FormEnvironment) -> bytes:
    tpl = _FormTemplate(io.BytesIO(template))
    tpl.render(context, jinja_env=env, autoescape=True)
    buf = io.BytesIO()
    tpl.save(buf)
    return buf.getvalue()


def render_docx(template: bytes, context: dict[str, Any]) -> bytes:
    """Подстановка данных в форму. Ошибки формы (метка не из MARKS, запрещённая конструкция,
    синтаксис) — исключения jinja; для проверки загрузки есть check_template."""
    return _render(template, context, _environment())


def _unknown_marks(template: bytes, env: FormEnvironment) -> list[str]:
    """Имена, которые форма берёт из данных, но которых нет среди меток (в том числе в ветках,
    которые образец данных не выполняет). Переменные циклов и встроенные функции jinja
    (range и др.) — не метки."""
    names = DocxTemplate(io.BytesIO(template)).get_undeclared_template_variables(env)
    return sorted(names - set(MARKS) - set(env.globals))


def check_template(template: bytes) -> None:
    """Пробный рендер формы с образцом данных. Форма с ошибкой — AppError 422 без значений
    данных: неизвестные метки (только имена), недопустимая конструкция, синтаксис (номер
    абзаца), иная ошибка выполнения, нарушение постусловия на подставленном документе
    (jd_form.assert_normalized: поле или атрибут автора, собранные подстановкой). template —
    нормализованная форма (jd_form.normalize)."""
    env = _environment()
    undefined = False
    rendered: bytes | None = None
    try:
        rendered = _render(template, copy.deepcopy(SAMPLE_CONTEXT), env)
    except TemplateSyntaxError as exc:
        # docxtpl начинает каждый абзац с новой строки, первая строка — начало тела документа
        raise AppError(422, f"{_FORM_ERROR}строка {max((exc.lineno or 2) - 1, 1)}") from None
    except SecurityError:
        raise AppError(422, f"{_FORM_ERROR}недопустимая конструкция") from None
    except UndefinedError:
        undefined = True
    except Exception as exc:  # повреждённый DOCX, ошибка выполнения: текст исключения не пишем
        log.warning("jd_template_check_failed", extra={"error_type": type(exc).__name__})
        raise AppError(422, f"{_FORM_ERROR}не удалось обработать форму") from None
    try:
        unknown = _unknown_marks(template, env)
    except Exception as exc:  # то же: разбор формы не удался
        log.warning("jd_template_check_failed", extra={"error_type": type(exc).__name__})
        raise AppError(422, f"{_FORM_ERROR}не удалось обработать форму") from None
    if unknown:
        names = [re.sub(r"\s+", " ", n)[:_MAX_NAME_LEN] for n in unknown[:_MAX_NAMES]]
        more = ", …" if len(unknown) > _MAX_NAMES else ""
        raise AppError(422, "Форма содержит неизвестные метки: " + ", ".join(names) + more)
    if undefined:
        raise AppError(422, f"{_FORM_ERROR}обращение к несуществующему полю")
    if rendered is not None:
        assert_normalized(rendered)
