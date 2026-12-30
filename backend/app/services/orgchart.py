"""Органиграмма: дерево «корень → департаменты → блоки → должности» из org_rows.

ПДн: ФИО читаются из БД и попадают в результат только при with_names=True (доступно любой
аутентифицированной роли, ADR-07); почта и телефон — только при with_names=True и
with_contacts=True (ADR-16). Кэш хранится в памяти процесса, варианты с ФИО, с контактами
и без — разные ключи. Вакансии (is_vacant) — не ПДн, считаются всегда, в том числе признак
«руководитель блока — вакансия» (head.vacant). Матричные связи (ADR-19) — пары должностей
без ФИО, входят в кэшируемый результат.
"""

from typing import Any

from sqlalchemy import ColumnElement, case, func, literal_column, or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db.models import CalcResultRow, CalcVersion, OrgImport, OrgRow, Request
from app.domain.process_roles import VACANCY_MARK, is_vacant
from app.domain.reference import EMPTY_BLOCK
from app.domain.reference import block_key as _block_key
from app.services.org_import import latest_import_id
from app.services.orgchart_cache import CacheKey, cache_get, cache_put

ROOT_NAME = "Акционер / руководство"

# Уровни управленческой структуры сверху вниз (ADR-48): «блок» сетки — столбец «Департамент»
# файла, «направление» — столбец «Блок / направление». Допущение плана от 27.12.2026: другой
# порядок — ("block", "department"). Схема ответа та же, но пустой `id` окажется на другом уровне,
# верхние узлы пойдут в другом порядке, описания полей нужно поправить.
STRUCTURE_LEVELS = ("department", "block")


def vacant_sql(fio: ColumnElement[str | None]) -> ColumnElement[bool]:
    """SQL-двойник domain.process_roles.is_vacant: ФИО NULL, из одних пробельных символов
    или содержит «ваканс» без учёта регистра. Совпадение правил — тест на БД."""
    return or_(fio.is_(None), fio.regexp_match(r"^\s*$"), fio.ilike(f"%{VACANCY_MARK}%"))


def _add(acc: dict[str, int | None], src: dict[str, int | None]) -> None:
    for f in ("units_s0", "units_s1", "delta_units"):
        if src[f] is not None:
            acc[f] = (acc[f] or 0) + src[f]  # type: ignore[operator]


def _units_zero() -> dict[str, int | None]:
    return {"units_s0": None, "units_s1": None, "delta_units": None}


async def _overlay(session: AsyncSession, version_id: int) -> dict[str, dict[str, Any]]:
    rows = await session.execute(
        select(
            CalcResultRow.position_key,
            CalcResultRow.department,
            CalcResultRow.block,
            CalcResultRow.position,
            CalcResultRow.units_s0,
            CalcResultRow.units_s1,
            CalcResultRow.delta_units,
        ).where(CalcResultRow.version_id == version_id)
    )
    return {
        r.position_key: {
            "department": r.department,
            "block": r.block,
            "position": r.position,
            "units": {"units_s0": r.units_s0, "units_s1": r.units_s1, "delta_units": r.delta_units},
        }
        for r in rows.all()
    }


async def _matrix(
    session: AsyncSession,
    import_id: int,
    block_col: ColumnElement[Any],
    department: str | None,
) -> list[dict[str, Any]]:
    """Матричные связи загрузки (ADR-19): различные пары «подчинённая должность → матричный
    руководитель» в порядке строк. Концы сливаются так же, как должности в блоке (департамент,
    блок, название): key — ключ первой строки, keys — все ключи, block — отображаемое имя.
    Считаются по всей загрузке, чтобы у связи с другим департаментом были подписи обоих
    концов; при фильтре department остаются связи, у которых хоть один конец в нём. ФИО не
    читаются."""
    rows = await session.execute(
        select(
            OrgRow.department,
            block_col.label("block"),
            OrgRow.key,
            OrgRow.position_norm,
            OrgRow.matrix_key,
        )
        .where(OrgRow.import_id == import_id)
        .order_by(OrgRow.row_no)
    )
    by_name: dict[tuple[str, str, str], dict[str, Any]] = {}
    by_key: dict[str, dict[str, Any]] = {}
    pairs: list[tuple[dict[str, Any], str]] = []
    for r in rows.all():
        ref = by_name.get((r.department, r.block, r.position_norm))
        if ref is None:
            ref = by_name[(r.department, r.block, r.position_norm)] = {
                "key": r.key,
                "keys": [r.key],
                "position": r.position_norm,
                "department": r.department,
                "block": r.block or EMPTY_BLOCK,
            }
        elif r.key not in ref["keys"]:
            ref["keys"].append(r.key)
        by_key[r.key] = ref
        if r.matrix_key:
            pairs.append((ref, r.matrix_key))
    links: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for source, target_key in pairs:
        target = by_key.get(target_key)  # ключ цели — из той же загрузки (импорт)
        if target is None or (source["key"], target["key"]) in seen:
            continue
        seen.add((source["key"], target["key"]))
        if department is None or department in (source["department"], target["department"]):
            links.append({"source": source, "target": target})
    return links


async def build_orgchart(
    session: AsyncSession,
    contour: str,
    import_id: int | None,
    department: str | None,
    overlay_version_id: int | None,
    with_names: bool,
    with_contacts: bool = False,
) -> dict[str, Any]:
    """with_contacts действует только вместе с with_names (без ФИО контакты не отдаются)."""
    with_contacts = with_contacts and with_names
    if import_id is None:
        import_id = await latest_import_id(session, contour)
    imp = await session.get(OrgImport, import_id) if import_id is not None else None
    if imp is None or imp.contour != contour:
        raise AppError(404, "Загрузка оргструктуры не найдена")

    version_key: int | None = None
    overlay_info: dict[str, Any] | None = None
    if overlay_version_id is not None:
        row = (
            await session.execute(
                select(Request.id, Request.number, CalcVersion.version_no)
                .join(CalcVersion, CalcVersion.request_id == Request.id)
                .where(CalcVersion.id == overlay_version_id, CalcVersion.contour == contour)
            )
        ).first()
        if row is None:
            raise AppError(404, "Версия расчёта не найдена")
        version_key = overlay_version_id
        overlay_info = {
            "version_id": overlay_version_id,
            "request_number": row.number,
            "version_no": row.version_no,
        }

    cache_key: CacheKey = (contour, imp.id, department, version_key, with_names, with_contacts)
    cached = cache_get(cache_key)
    if cached is not None:
        return cached

    # см. _block_key: None, '' и EMPTY_BLOCK — один ключ ''
    # константы — литералами SQL: одно выражение в SELECT, GROUP BY и DISTINCT ON
    empty = literal_column("''")
    block_col = case(
        (
            func.coalesce(OrgRow.block, empty).in_([empty, literal_column(f"'{EMPTY_BLOCK}'")]),
            empty,
        ),
        else_=OrgRow.block,
    )
    base = OrgRow.import_id == imp.id
    dep_filter = [OrgRow.department == department] if department is not None else []

    pos_rows = (
        await session.execute(
            select(
                OrgRow.department,
                block_col.label("block"),
                OrgRow.key,
                func.min(OrgRow.position_norm).label("position"),
                func.count().label("fact"),
                func.count().filter(vacant_sql(OrgRow.fio)).label("vacancies"),
                func.min(OrgRow.level).label("level"),
                func.min(OrgRow.row_no).label("first_no"),
            )
            .where(base, *dep_filter)
            .group_by(OrgRow.department, block_col, OrgRow.key)
            .order_by(func.min(OrgRow.row_no))
        )
    ).all()
    if department is not None and not pos_rows:
        raise AppError(404, "Департамент не найден в выбранной загрузке")

    # руководитель блока — строка с наименьшим уровнем (без уровня — в конце), затем по порядку;
    # признак вакансии — в SQL: без with_names ФИО не выбирается
    head_cols = [
        OrgRow.department,
        block_col.label("block"),
        OrgRow.key,
        OrgRow.position_norm,
        OrgRow.level,
        vacant_sql(OrgRow.fio).label("vacant"),
    ]
    if with_names:
        head_cols.append(OrgRow.fio)
    if with_contacts:
        head_cols += [OrgRow.email, OrgRow.phone]
    head_rows = (
        await session.execute(
            select(*head_cols)
            .where(base, *dep_filter)
            .ext(distinct_on(OrgRow.department, block_col))
            .order_by(OrgRow.department, block_col, OrgRow.level.asc().nulls_last(), OrgRow.row_no)
        )
    ).all()
    heads: dict[tuple[str, str], dict[str, Any]] = {}
    for h in head_rows:
        head: dict[str, Any] = {
            "key": h.key,
            "position": h.position_norm,
            "level": h.level,
            "vacant": h.vacant,
        }
        if with_names:
            head["fio"] = h.fio
        if with_contacts:
            head |= {"email": h.email, "phone": h.phone}
        heads[(h.department, h.block)] = head

    # сотрудники по должностям блока — в порядке строк файла
    employees: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    if with_names:
        emp_cols = [OrgRow.department, block_col.label("block"), OrgRow.key, OrgRow.fio]
        if with_contacts:
            emp_cols += [OrgRow.email, OrgRow.phone]
        emp_rows = await session.execute(
            select(*emp_cols).where(base, *dep_filter).order_by(OrgRow.row_no)
        )
        for e in emp_rows.all():
            emp: dict[str, Any] = {"fio": e.fio}
            if with_contacts:
                emp |= {"email": e.email, "phone": e.phone}
            employees.setdefault((e.department, e.block, e.key), []).append(emp)

    overlay = await _overlay(session, overlay_version_id) if overlay_version_id else {}
    positions: list[dict[str, Any]] = [
        {"department": p.department, "block": p.block, "key": p.key, "position": p.position}
        | {"fact": p.fact, "vacancies": p.vacancies, "level": p.level}
        for p in pos_rows
    ]
    # должности расчёта, которых нет в загрузке (новые, факт 0), но с численностью — иначе
    # итог наложения не сойдётся с расчётом
    org_keys = {p["key"] for p in positions}
    for key, o in overlay.items():
        u = o["units"]
        if key in org_keys or not (u["units_s0"] or u["units_s1"]):
            continue
        if department is not None and o["department"] != department:
            continue
        positions.append(
            {"department": o["department"], "block": _block_key(o["block"]), "key": key}
            | {"position": o["position"], "fact": 0, "vacancies": 0, "level": None}
        )

    root: dict[str, Any] = {
        "name": ROOT_NAME,
        "total_fact": 0,
        "vacancies": 0,
        **_units_zero(),
        "departments": [],
    }
    deps: dict[str, dict[str, Any]] = {}
    blocks: dict[tuple[str, str], dict[str, Any]] = {}
    # должность в блоке — по названию: в слитом «Руководстве департамента» одна должность
    # приходит под двумя ключами (ключ содержит исходный блок) — одна строка, ключ первого
    by_name: dict[tuple[str, str, str], dict[str, Any]] = {}
    for p in positions:
        dep = deps.get(p["department"])
        if dep is None:
            dep = deps[p["department"]] = {
                "name": p["department"],
                "total_fact": 0,
                "vacancies": 0,
                **_units_zero(),
                "blocks": [],
            }
            root["departments"].append(dep)
        blk = blocks.get((p["department"], p["block"]))
        if blk is None:
            blk = blocks[(p["department"], p["block"])] = {
                "id": p["block"],
                "name": p["block"] or EMPTY_BLOCK,
                "headcount": 0,
                "vacancies": 0,
                "head": heads.get((p["department"], p["block"])),
                **_units_zero(),
                "positions": [],
            }
            dep["blocks"].append(blk)
        units = overlay[p["key"]]["units"] if p["key"] in overlay else _units_zero()
        staff = employees.get((p["department"], p["block"], p["key"]), [])
        name_key = (p["department"], p["block"], p["position"])
        same = by_name.get(name_key)
        if same is None:
            pos: dict[str, Any] = {
                "key": p["key"],
                "keys": [p["key"]],  # ключи всех строк, слитых в эту строку
                "position": p["position"],
                "fact": p["fact"],
                "vacancies": p["vacancies"],
                "level": p["level"],  # у слитой — наименьший по всем ключам
            }
            pos |= units
            if with_names:
                pos["employees"] = list(staff)
            by_name[name_key] = pos
            blk["positions"].append(pos)
        else:
            same["fact"] += p["fact"]
            same["vacancies"] += p["vacancies"]
            if p["level"] is not None and (same["level"] is None or p["level"] < same["level"]):
                same["level"] = p["level"]
            if p["key"] not in same["keys"]:
                same["keys"].append(p["key"])
            _add(same, units)
            if with_names:
                same["employees"].extend(staff)
        blk["headcount"] += p["fact"]
        dep["total_fact"] += p["fact"]
        root["total_fact"] += p["fact"]
        for node in (blk, dep, root):
            node["vacancies"] += p["vacancies"]
        for node in (blk, dep, root):
            _add(node, units)
    # руководитель блока — все ключи его слитой должности (окно должности по всем ключам)
    for (dep_name, block_id), blk in blocks.items():
        head = blk["head"]
        if head is not None:
            merged = by_name.get((dep_name, block_id, head["position"]))
            head["keys"] = list(merged["keys"]) if merged else [head["key"]]

    result: dict[str, Any] = {
        "import": {
            "id": imp.id,
            "file_name": imp.file_name,
            "structure_date": imp.structure_date,
        },
        "with_names": with_names,
        "with_contacts": with_contacts,
        "overlay": overlay_info,
        "root": root,
        "matrix": await _matrix(session, imp.id, block_col, department),
    }
    cache_put(cache_key, result)
    return result


async def positions_tree(session: AsyncSession, contour: str) -> dict[str, Any]:
    """Дерево должностей последней загрузки оргструктуры контура: департамент → блок →
    должность {key, keys, name, employees} — для выбора роли процесса (ADR-15). Блоки и
    должности сливаются так же, как в органиграмме (_block_key, должность — по названию).
    ПДн: ФИО сотрудников (ADR-07), вакансии не выводятся; ответ no-store."""
    import_id = await latest_import_id(session, contour)
    imp = await session.get(OrgImport, import_id) if import_id is not None else None
    if imp is None:
        return {"import": None, "departments": []}
    rows = await session.execute(
        select(OrgRow.department, OrgRow.block, OrgRow.key, OrgRow.position_norm, OrgRow.fio)
        .where(OrgRow.import_id == imp.id)
        .order_by(OrgRow.row_no)
    )
    deps: dict[str, dict[str, Any]] = {}
    blocks: dict[tuple[str, str], dict[str, Any]] = {}
    positions: dict[tuple[str, str, str], dict[str, Any]] = {}
    for department, block, key, name, fio in rows.all():
        dep = deps.setdefault(department, {"name": department, "blocks": []})
        bkey = _block_key(block)
        blk = blocks.get((department, bkey))
        if blk is None:
            blk = blocks[(department, bkey)] = {
                "id": bkey,
                "name": bkey or EMPTY_BLOCK,
                "positions": [],
            }
            dep["blocks"].append(blk)
        pos = positions.get((department, bkey, name))
        if pos is None:
            pos = positions[(department, bkey, name)] = {
                "key": key,
                "keys": [key],
                "name": name,
                "employees": [],
            }
            blk["positions"].append(pos)
        elif key not in pos["keys"]:
            pos["keys"].append(key)
        if not is_vacant(fio):
            pos["employees"].append({"fio": fio})
    return {
        "import": {"id": imp.id, "file_name": imp.file_name, "structure_date": imp.structure_date},
        "departments": list(deps.values()),
    }


async def management_tree(session: AsyncSession, contour: str) -> dict[str, Any]:
    """Дерево структуры для сетки «Этапы и гейты» (ADR-48): блок → направление → должность.
    Должности, их порядок и слияние — positions_tree, уровни — STRUCTURE_LEVELS. vacant —
    в должности нет сотрудников (как у ролей процесса). ПДн: ФИО (ADR-07); ответ no-store."""
    tree = await positions_tree(session, contour)
    blocks: dict[str, dict[str, Any]] = {}
    for dep in tree["departments"]:
        for blk in dep["blocks"]:
            source = {"department": (dep["name"], dep["name"]), "block": (blk["id"], blk["name"])}
            (top_id, top_name), (sub_id, sub_name) = (source[level] for level in STRUCTURE_LEVELS)
            top = blocks.setdefault(top_id, {"id": top_id, "name": top_name, "directions": []})
            positions = [{**p, "vacant": not p["employees"]} for p in blk["positions"]]
            top["directions"].append({"id": sub_id, "name": sub_name, "positions": positions})
    return {"import": tree["import"], "blocks": list(blocks.values())}
