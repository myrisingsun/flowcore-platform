"""Импорт книги «Матрица управления рисками v3» в схему risk (REQUIREMENTS §2, спринт 15).

Идемпотентность: объекты сверяются по ключам (R-NN, K-NNN, № чек-листа, № плана,
№ вопроса; меры и KRI — риск + нормализованный текст). Повтор книги — new=0/changed=0;
записи, которых нет в файле, не удаляются и попадают в отчёт как «отсутствуют в файле».
N/O/P реестра пересчитываются ядром app.domain.risk и сверяются с файлом.
ФИО в скобках из колонок R–T в отчёт и логи не попадают (текст без скобок)."""

import asyncio
import hashlib
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import delete, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.contours import DEVELOPER
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.base import Base
from app.db.models import ChangeLog, Process
from app.demo.risk_book import THEME_MC, BookOptions, build_book
from app.demo.risk_book_developer import THEME_DEVELOPER
from app.domain.risk import (
    BASE_STATUSES,
    PERSONAL_FIELDS,
    STATUS_ACCEPTED,
    ZONE_ORDER,
    acceptance_needs_decision,
    flag_fragments,
    links_remainder,
    mask_person_names,
    normalize_name,
    normalize_text,
    parse_date,
    parse_fin_threshold,
    parse_norm_term,
    parse_process_refs,
    parse_risk_refs,
    parse_vnd_refs,
    priority_code,
    public_text,
    score,
    split_semicolon,
    status_kind,
    strip_notes,
    zone_by_map,
    zone_code_by_name,
)
from app.domain.risk.linking import (
    Resolver,
    lookup_alias,
    match_key,
    resolved_keys,
    unmatched_parts,
)
from app.services import risk_actions, risk_linking
from app.services.process_import import contour_lock
from app.services.risk_book import FIN_CODE, ParsedBook, ParsedRisk, parse_book
from app.services.template_help import with_help
from app.services.xlsx import XlsxError, check_upload

log = get_logger(__name__)

VERSION_NUMBER = "1.0"
METHODOLOGY_FLAG_ENTITIES = ("methodology", "grade_rule")
METHODOLOGY_SKIPPED = (
    "Методология ведётся в сервисе: листы 0–2, 5 пропущены, "
    "оценки рисков — по активной версии {number}"
)
ACTION_TYPE_BY_ORIGIN = {
    "registry_q": "Мера предупреждения (контроль)",
    "committee": "Превентивная мера комитета",
    "dev_plan": "Разработка ВНД / реестра",
}
ACCEPTED_WITHOUT_DECISION = "«Принят» вне зелёной зоны без решения комитета"
SUMMARY_KEYS = (
    "risks",
    "actions",
    "kri",
    "checklist",
    "rules",
    "committee",
    "dev_plan",
    "questions",
)
Values = dict[str, Any]


@dataclass
class SheetDiff:
    sheet: int
    object: str
    title: str = ""
    loaded: int = 0
    new: list[str] = field(default_factory=list)
    changed: list[dict[str, Any]] = field(default_factory=list)
    unchanged: int = 0
    missing: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "sheet": self.sheet,
            "title": self.title,
            "object": self.object,
            "loaded": self.loaded,
            "new": len(self.new),
            "changed": len(self.changed),
            "unchanged": self.unchanged,
            "missing": len(self.missing),
            "details": {
                "new": self.new,
                "changed": [c["key"] for c in self.changed],
                "missing": self.missing,
            },
        }

    def note(self, key: str, fld: str) -> None:
        """Изменение связи/оценки у записи из файла, не новой."""
        if key in self.new:
            return
        item = next((c for c in self.changed if c["key"] == key), None)
        if item is None:
            item = {"key": key, "fields": []}
            self.changed.append(item)
            self.unchanged -= 1
        if fld not in item["fields"]:
            item["fields"].append(fld)


def _hash(text: str | None) -> str:
    return hashlib.sha256(normalize_text(text).encode()).hexdigest()


def _sync[T: Base](
    session: AsyncSession,
    existing: dict[str, T],
    parsed: dict[str, Values],
    diff: SheetDiff,
    factory: Callable[[str, Values], T],
) -> None:
    """Создаёт новые, обновляет изменённые поля существующих; отсутствующие в файле —
    в diff.missing (не удаляются)."""
    for key, values in parsed.items():
        obj = existing.get(key)
        if obj is None:
            obj = existing[key] = factory(key, values)
            session.add(obj)
            diff.new.append(key)
            continue
        fields = [f for f, v in values.items() if getattr(obj, f) != v]
        for f in fields:
            setattr(obj, f, values[f])
        if fields:
            diff.changed.append({"key": key, "fields": fields})
    diff.loaded = len(parsed)
    diff.unchanged = len(parsed) - len(diff.new) - len(diff.changed)
    diff.missing = [k for k in existing if k not in parsed]


async def _all[T: Base](session: AsyncSession, model: type[T], contour: str) -> list[T]:
    stmt = select(model).where(model.contour == contour)  # type: ignore[attr-defined]
    return list((await session.execute(stmt)).scalars())


async def _by_version[T: Base](
    session: AsyncSession,
    contour: str,
    model: type[T],
    version_id: int,
    key: Callable[[T], str],
) -> dict[str, T]:
    stmt = select(model).where(
        model.contour == contour,  # type: ignore[attr-defined]
        model.version_id == version_id,  # type: ignore[attr-defined]
    )
    return {key(r): r for r in (await session.execute(stmt)).scalars()}


async def _dictionary[T: Base](
    session: AsyncSession, model: type[T], contour: str, names: Iterable[str | None]
) -> dict[str, T]:
    """Справочник контура: недостающие значения добавляются, лишние не трогаются."""
    rows: dict[str, T] = {r.name: r for r in await _all(session, model, contour)}  # type: ignore[attr-defined]
    for name in names:
        if name and name not in rows:
            rows[name] = model(contour=contour, name=name[:300], sort=len(rows) + 1)
            session.add(rows[name])
    await session.flush()
    return rows


Pair = tuple[int, Any]


async def _sync_links(
    session: AsyncSession,
    model: type[Base],
    left: str,
    right: str,
    contour: str,
    wanted: set[Pair],
    scope: set[int],
) -> set[int]:
    """Связи n:m объектов из файла (scope — их id в колонке left): добавить недостающие,
    убрать лишние. У связей с происхождением (origin) снимаются только связи из файла —
    добавленные вручную сохраняются (S19). Возвращает id объектов с изменёнными связями."""
    lcol, rcol = getattr(model, left), getattr(model, right)
    origin = getattr(model, "origin", None)
    cols = (lcol, rcol) if origin is None else (lcol, rcol, origin)
    rows = await session.execute(select(*cols).where(lcol.in_(scope)))
    existing: set[Pair] = set()
    removable: set[Pair] = set()
    for row in rows.all():
        existing.add((row[0], row[1]))
        if origin is None or row[2] == "file":
            removable.add((row[0], row[1]))
    touched: set[int] = set()
    for a, b in wanted - existing:
        session.add(model(**{left: a, right: b, "contour": contour}))
        touched.add(a)
    for a, b in removable - wanted:
        await session.execute(delete(model).where(lcol == a, rcol == b))
        touched.add(a)
    return touched


@dataclass
class _Ctx:
    session: AsyncSession
    contour: str
    book: ParsedBook
    user_id: Any
    sheets: list[SheetDiff] = field(default_factory=list)
    unmatched: dict[str, list[dict[str, Any]]] = field(
        default_factory=lambda: {
            "owners": [],
            "controls": [],
            "processes": [],
            "legal_entities": [],
            "responders": [],
        }
    )
    flags: list[tuple[str, str, str, str, str]] = field(default_factory=list)
    mismatches: list[dict[str, str]] = field(default_factory=list)
    version_id: int = 0
    zones_by_name: dict[str, rm.Zone] = field(default_factory=dict)
    zone_map: dict[str, str] = field(default_factory=dict)  # код -> название зоны
    warnings: list[str] = field(default_factory=list)
    methodology_skipped: bool = False
    ranks: dict[str, int] = field(default_factory=dict)
    risks: dict[str, rm.Risk] = field(default_factory=dict)
    risk_code_by_id: dict[int, str] = field(default_factory=dict)
    assessments: dict[int, rm.RiskAssessment] = field(default_factory=dict)
    vnd: dict[str, rm.Vnd] = field(default_factory=dict)
    action_types: dict[str, int] = field(default_factory=dict)
    action_codes: int = 0
    # связи мер из файла с рисками — всех происхождений, сверяются одним проходом
    action_links: dict[int, set[int]] = field(default_factory=dict)
    action_link_notes: list[tuple[dict[int, str], SheetDiff]] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=dict)

    def diff(self, sheet: int, obj: str) -> SheetDiff:
        d = SheetDiff(sheet, obj, self.book.titles[sheet])
        self.sheets.append(d)
        return d

    def flag(self, entity: str, key: str, fld: str, kind: str, text: str) -> None:
        self.flags.append((entity, key, fld, kind, text))

    def flag_texts(self, entity: str, key: str, texts: dict[str, str | None]) -> None:
        for fld, text in texts.items():
            by_kind: dict[str, list[str]] = defaultdict(list)
            personal = (entity, fld) in PERSONAL_FIELDS
            for kind, frag in flag_fragments(text, personal=personal):
                by_kind[kind].append(frag)
            for kind, frags in by_kind.items():
                self.flag(entity, key, fld, kind, "; ".join(frags))

    def next_action_code(self) -> str:
        self.action_codes += 1
        return f"M-{self.action_codes:04d}"

    def risk_id(self, code: str | None) -> int | None:
        return self.risks[code].id if code and code in self.risks else None


# ---------- методология (листы 0–2, 5, 7) ----------


async def _backfill_1_0(ctx: _Ctx, version: rm.MethodologyVersion) -> list[str]:
    """Дозаполнение у версии 1.0 только пустых полей миграции 0013 (вместо data-миграции для
    уже развёрнутой 1.0): коэффициенты объектов — из листа 7 книги, нормо-срок грейда числом —
    из его же текста. Заполненные значения не меняются."""
    filled: list[str] = []
    coefs = {n: str(c) for n, c in ctx.book.legal_entities if c is not None}
    if not version.object_coefficients and coefs:
        version.object_coefficients = coefs
        filled.append("коэффициенты объектов")
    grades = await _by_version(ctx.session, ctx.contour, rm.Grade, version.id, lambda r: r.code)
    for code, g in sorted(grades.items()):
        if g.norm_value is None and g.norm_unit is None:
            value, unit = parse_norm_term(g.norm_term)
            if value is not None:
                g.norm_value, g.norm_unit = value, unit
                filled.append(f"нормо-срок грейда {code}")
    return filled


async def _active_methodology(ctx: _Ctx, versions: list[rm.MethodologyVersion]) -> None:
    """Методология уже есть в контуре и ведётся в сервисе: листы 0–2, 5 книги её не
    перезаписывают (в отчёте листов нет, правил загружено 0), оценки рисков считаются по
    активной опубликованной версии. Исключение — _backfill_1_0."""
    s, contour = ctx.session, ctx.contour
    active = next((v for v in versions if v.status == "published"), None)
    if active is None:
        raise AppError(409, "В контуре нет опубликованной версии методологии")
    vid = ctx.version_id = active.id
    prob = await _by_version(s, contour, rm.ProbabilityScale, vid, lambda r: r.code)
    ctx.ranks = {code: p.rank for code, p in prob.items()}
    zones = await _by_version(s, contour, rm.Zone, vid, lambda r: str(r.id))
    ctx.zones_by_name = {z.name: z for z in zones.values()}
    cells = await _by_version(s, contour, rm.ZoneMapCell, vid, lambda r: r.code)
    ctx.zone_map = {code: zones[str(c.zone_id)].name for code, c in cells.items()}
    ctx.methodology_skipped = True
    ctx.warnings.append(METHODOLOGY_SKIPPED.format(number=active.number))
    v10 = next((v for v in versions if v.number == VERSION_NUMBER), None)
    if v10 is not None and (filled := await _backfill_1_0(ctx, v10)):
        ctx.warnings.append(f"Версия {VERSION_NUMBER}: дозаполнены новые поля: {', '.join(filled)}")
    ctx.counts["rules"] = 0


async def _methodology(ctx: _Ctx) -> None:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    all_versions = await _all(s, rm.MethodologyVersion, contour)
    if all_versions:  # методология уже есть: книга её не перезаписывает
        await _active_methodology(ctx, all_versions)
        return
    ctx.zone_map = dict(book.zone_map)
    versions: dict[str, rm.MethodologyVersion] = {}
    _sync(
        s,
        versions,
        {
            VERSION_NUMBER: {
                "passport": book.passport,
                "rating_base": book.rating[0],
                "rating_divisor": book.rating[1],
                "object_coefficients": {
                    name: str(coef) for name, coef in book.legal_entities if coef is not None
                },
            }
        },
        ctx.diff(0, "methodology"),
        lambda k, v: rm.MethodologyVersion(
            contour=contour,
            number=k,
            status="published",
            published_at=today_local(),
            author_id=ctx.user_id,
            comment="Импорт книги v3",
            **v,
        ),
    )
    await s.flush()
    vid = ctx.version_id = versions[VERSION_NUMBER].id
    ctx.flag_texts("methodology", VERSION_NUMBER, dict(book.passport))

    _sync(
        s,
        await _by_version(s, contour, rm.ConsequenceType, vid, lambda r: r.code),
        {
            code: {"name": name[:200], "sort": i + 1}
            for i, (code, name) in enumerate(zip(book.type_codes, book.type_names, strict=True))
        },
        ctx.diff(1, "consequence_types"),
        lambda k, v: rm.ConsequenceType(contour=contour, version_id=vid, code=k, **v),
    )
    _sync(
        s,
        await _by_version(s, contour, rm.ConsequenceLevel, vid, lambda r: str(r.level)),
        {str(lvl): {"level": lvl, "name": name} for lvl, name in book.levels},
        ctx.diff(1, "consequence_levels"),
        lambda k, v: rm.ConsequenceLevel(contour=contour, version_id=vid, **v),
    )
    _sync(
        s,
        await _by_version(
            s, contour, rm.ConsequenceCriterion, vid, lambda r: f"{r.level}:{r.type_code}"
        ),
        {
            f"{lvl}:{book.type_codes[t]}": {
                "level": lvl,
                "type_code": book.type_codes[t],
                "text": txt,
            }
            for (lvl, t), txt in book.criteria.items()
        },
        ctx.diff(1, "consequence_criteria"),
        lambda k, v: rm.ConsequenceCriterion(contour=contour, version_id=vid, **v),
    )
    fin: dict[str, Values] = {}
    if FIN_CODE in book.type_codes:
        fin_idx = book.type_codes.index(FIN_CODE)
        for (lvl, t), txt in book.criteria.items():
            if t == fin_idx:
                lo, hi = parse_fin_threshold(txt)
                fin[str(lvl)] = {"level": lvl, "min_rub": lo, "max_rub": hi, "text": txt}
    _sync(
        s,
        await _by_version(s, contour, rm.FinThreshold, vid, lambda r: str(r.level)),
        fin,
        ctx.diff(1, "fin_thresholds"),
        lambda k, v: rm.FinThreshold(contour=contour, version_id=vid, **v),
    )
    prob = await _by_version(s, contour, rm.ProbabilityScale, vid, lambda r: r.code)
    _sync(
        s,
        prob,
        {
            code: {"rank": i + 1, "definition": definition, "application_rule": rule}
            for i, (code, definition, rule) in enumerate(book.probability)
        },
        ctx.diff(1, "probability_scale"),
        lambda k, v: rm.ProbabilityScale(contour=contour, version_id=vid, code=k, **v),
    )
    ctx.ranks = {code: p.rank for code, p in prob.items()}

    zones = await _by_version(s, contour, rm.Zone, vid, lambda r: r.code)
    parsed_zones: dict[str, Values] = {}
    for i, (name, strategy, actions, period) in enumerate(book.zones):
        code = zone_code_by_name(name) or f"zone{i + 1}"
        parsed_zones[code] = {
            "name": name,
            "strategy": strategy,
            "owner_actions": actions,
            "report_period": period,
            "color": code if code in ZONE_ORDER else None,
            "sort": ZONE_ORDER.index(code) + 1 if code in ZONE_ORDER else 10 + i,
        }
    for name in book.zone_map.values():  # зона из карты без строки стратегии
        code = zone_code_by_name(name) or f"zone{len(parsed_zones) + 1}"
        parsed_zones.setdefault(code, {"name": name, "sort": 10 + len(parsed_zones)})
    _sync(
        s,
        zones,
        parsed_zones,
        ctx.diff(2, "zones"),
        lambda k, v: rm.Zone(contour=contour, version_id=vid, code=k, **v),
    )
    await s.flush()
    ctx.zones_by_name = {z.name: z for z in zones.values()}
    _sync(
        s,
        await _by_version(s, contour, rm.ZoneMapCell, vid, lambda r: r.code),
        {
            code: {
                "probability_code": code[:1],
                "level": int(code[1:]) if code[1:].isdigit() else 0,
                "zone_id": ctx.zones_by_name[name].id,
            }
            for code, name in book.zone_map.items()
        },
        ctx.diff(2, "zone_map"),
        lambda k, v: rm.ZoneMapCell(contour=contour, version_id=vid, code=k, **v),
    )

    norm_terms = {i.grade_code: i.norm_term for i in reversed(book.checklist) if i.grade_code}
    grade_codes = sorted({r.grade_code for r in book.rules if r.grade_code} | set(norm_terms))
    _sync(
        s,
        await _by_version(s, contour, rm.Grade, vid, lambda r: r.code),
        {
            g: {
                "norm_term": norm_terms.get(g),
                "norm_value": parse_norm_term(norm_terms.get(g))[0],
                "norm_unit": parse_norm_term(norm_terms.get(g))[1],
                "sort": i + 1,
            }
            for i, g in enumerate(grade_codes)
        },
        ctx.diff(5, "grades"),
        lambda k, v: rm.Grade(contour=contour, version_id=vid, code=k, **v),
    )
    _sync(
        s,
        await _by_version(s, contour, rm.GradeRule, vid, lambda r: str(r.sort)),
        {
            str(r.sort): {
                "sort": r.sort,
                "source": r.source,
                "trigger": r.trigger,
                "grade_code": r.grade_code,
                "norm_term": r.norm_term,
                "responders_text": r.responders_text,
                "action": r.action,
                "recorded_in": r.recorded_in,
            }
            for r in book.rules
        },
        ctx.diff(5, "grade_rules"),
        lambda k, v: rm.GradeRule(contour=contour, version_id=vid, **v),
    )
    for r in book.rules:
        ctx.flag_texts(
            "grade_rule",
            str(r.sort),
            {"trigger": r.trigger, "responders": r.responders_text, "action": r.action},
        )
    ctx.counts["rules"] = len(book.rules)


# ---------- ВНД из плана разработки (лист 9, до реестра: реестр только ссылается) ----------


async def _dev_plan_vnd(ctx: _Ctx) -> None:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    ctx.vnd = {v.source_key: v for v in await _all(s, rm.Vnd, contour)}
    parsed: dict[str, Values] = {}
    for p in book.plan:
        codes, procs = parse_vnd_refs(p.name), parse_process_refs(p.name)
        parsed[codes[0] if codes else f"plan:{p.number}"] = {
            "code": codes[0] if codes else None,
            "name": p.name,
            "status": "to_develop",
            "process_number": procs[0] if procs else None,
            "plan_no": p.number,
            "purpose": p.purpose,
            "responsible_text": p.responsible_text,
            "priority": p.priority,
        }
        ctx.flag_texts(
            "dev_plan",
            str(p.number),
            {"name": p.name, "purpose": p.purpose, "responsible": p.responsible_text},
        )
    d = ctx.diff(9, "vnd")
    _sync(s, ctx.vnd, parsed, d, lambda k, v: rm.Vnd(contour=contour, source_key=k, **v))
    d.missing = [k for k in d.missing if ctx.vnd[k].plan_no is not None]
    await s.flush()


# ---------- реестр (лист 3) ----------


def _owner_keys(
    res: Resolver, r: ParsedRisk, prev: rm.Risk | None
) -> tuple[str | None, str | None, list[str]]:
    """Должности владельца и контроля из текстов R/S (S19): журнал досопоставления
    и однозначные названия -> (владелец, его происхождение, контроль). Ручной выбор
    в сервисе не меняется: ручной владелец (в т.ч. снятый) сохраняется, к контролю
    не добавляются снятые вручную, выбранные вручную остаются. Текст в файле не
    изменился — сохраняется и автосопоставленное ранее."""
    owner = resolved_keys(r.owner_text, res)
    owner_key = owner[0] if owner else None
    origin: str | None
    if prev is not None and prev.owner_position_origin == "manual":
        owner_key, origin = prev.owner_position_key, "manual"
    else:
        if prev is not None and prev.owner_text == (strip_notes(r.owner_text) or None):
            owner_key = prev.owner_position_key or owner_key
        origin = "auto" if owner_key else None
    excluded = set(prev.control_positions_excluded or []) if prev else set()
    manual = set(prev.control_positions_manual or []) if prev else set()
    have = list(prev.control_position_keys or []) if prev else []
    if prev is None or prev.control_text != (strip_notes(r.control_text) or None):
        have = [k for k in have if k in manual]
    found = [k for k in resolved_keys(r.control_text, res) if k not in excluded]
    return owner_key, origin, have + [k for k in found if k not in have]


def _assess(ctx: _Ctx, r: ParsedRisk) -> Values | None:
    if r.level is None or r.probability is None or r.probability not in ctx.ranks:
        return None
    code = priority_code(r.level, r.probability)
    zone_name = zone_by_map(code, ctx.zone_map)
    zone = ctx.zones_by_name.get(zone_name) if zone_name else None
    return {
        "level": r.level,
        "probability_code": r.probability,
        "priority_code": code,
        "score": score(r.level, r.probability, ctx.ranks),
        "zone_id": zone.id if zone else None,
        "zone_code": zone.code if zone else None,
    }


def _check_file_values(ctx: _Ctx, r: ParsedRisk) -> None:
    """Сверка N/O/P из файла (кэш формул) с пересчётом по карте и рангам самой книги
    (не по активной версии сервиса: её правка не должна давать расхождений при импорте)."""
    ranks = {code: i + 1 for i, (code, _, _) in enumerate(ctx.book.probability)}
    if r.level is None or r.probability is None or r.probability not in ranks:
        return
    code = priority_code(r.level, r.probability)
    a = {"priority_code": code, "score": score(r.level, r.probability, ranks)}
    zone_name = zone_by_map(code, ctx.book.zone_map)
    fs = r.file_score
    file_score = None if fs is None else str(int(fs) if fs == fs.to_integral_value() else fs)
    pairs = (
        ("priority", r.file_priority, a["priority_code"]),
        ("score", file_score, str(a["score"])),
        ("zone", r.file_zone, zone_name),
    )
    for fld, file_value, computed in pairs:
        if file_value is None:
            continue
        if file_value.strip().upper() != (computed or "").strip().upper():
            ctx.mismatches.append(
                {"risk": r.code, "field": fld, "file": file_value, "computed": computed or ""}
            )
            ctx.flag(
                "risk", r.code, fld, "mismatch", f"в файле «{file_value}», пересчёт «{computed}»"
            )


async def _registry(ctx: _Ctx) -> None:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    sources = await _dictionary(s, rm.Source, contour, (r.source for r in book.risks))
    categories = await _dictionary(s, rm.Category, contour, (r.category for r in book.risks))
    origins = await _dictionary(s, rm.Origin, contour, (r.origin for r in book.risks))
    # статусы v3 (FR-R-06) заводятся всегда — переводы статусов доступны сразу после импорта
    statuses = await _dictionary(
        s,
        rm.RiskStatus,
        contour,
        (*(name for _, name in BASE_STATUSES), *(r.status for r in book.risks)),
    )
    res = await risk_linking.resolver(s, contour)
    processes = {p.number for p in await _all(s, Process, contour)}

    ctx.risks = {r.code: r for r in await _all(s, rm.Risk, contour)}
    parsed: dict[str, Values] = {}
    refs: dict[str, tuple[list[str], list[str]]] = {}
    for r in book.risks:
        owner_key, owner_origin, control_keys = _owner_keys(res, r, ctx.risks.get(r.code))
        # ПДн: тексты отчёта импорта — без скобок, ФИО маскированы
        ctx.unmatched["owners"] += [
            {"risk": r.code, "text": mask_person_names(t)}
            for t in unmatched_parts(r.owner_text, res, [owner_key])
        ]
        ctx.unmatched["controls"] += [
            {"risk": r.code, "text": mask_person_names(t)}
            for t in unmatched_parts(r.control_text, res, control_keys)
        ]
        vnd_refs, proc_refs = parse_vnd_refs(r.links_text), parse_process_refs(r.links_text)
        refs[r.code] = (vnd_refs, proc_refs)
        parsed[r.code] = {
            "sort": r.sort,
            "source_id": sources[r.source].id if r.source else None,
            "category_id": categories[r.category].id if r.category else None,
            "name": r.name,
            "scenario": r.scenario,
            "legal_basis": r.legal_basis,
            "measures_text": r.measures_text,
            # ПДн: тексты в скобках (там бывают ФИО) не хранятся
            "owner_text": strip_notes(r.owner_text) or None,
            "control_text": strip_notes(r.control_text) or None,
            "oversight_text": strip_notes(r.oversight_text) or None,
            "kri_text": r.kri_text,
            "links_text": r.links_text,
            "links_comment": links_remainder(r.links_text, vnd_refs + proc_refs) or None,
            "origin_id": origins[r.origin].id if r.origin else None,
            "status_id": statuses[r.status].id if r.status else None,
            "owner_position_key": owner_key,
            "owner_position_origin": owner_origin,
            "control_position_keys": control_keys,
        }
        ctx.flag_texts("risk", r.code, r.texts())
    d = ctx.diff(3, "risks")
    _sync(s, ctx.risks, parsed, d, lambda k, v: rm.Risk(contour=contour, code=k, **v))
    await s.flush()
    ctx.risk_code_by_id = {r.id: code for code, r in ctx.risks.items()}
    ctx.counts["risks"] = len(book.risks)
    ids = {code: ctx.risks[code].id for code in parsed}
    scope = set(ids.values())

    # оценки: новая запись (канал file) только при изменении уровня/вероятности/зоны/балла
    rows = await s.execute(
        select(rm.RiskAssessment)
        .where(rm.RiskAssessment.contour == contour)
        .order_by(rm.RiskAssessment.assessed_at.desc(), rm.RiskAssessment.id.desc())
    )
    for prev in rows.scalars():
        ctx.assessments.setdefault(prev.risk_id, prev)
    for r in book.risks:
        a = _assess(ctx, r)
        if a is None:
            continue
        _check_file_values(ctx, r)
        last = ctx.assessments.get(ids[r.code])
        # зона сравнивается по коду: после публикации новой версии id зон другие
        if last is not None and all(getattr(last, f) == v for f, v in a.items() if f != "zone_id"):
            continue
        if last is not None:
            for fld in ("level", "probability_code"):
                if getattr(last, fld) != a[fld]:
                    d.note(r.code, fld)
            d.note(r.code, "assessment")
        new = rm.RiskAssessment(
            contour=contour,
            risk_id=ids[r.code],
            version_id=ctx.version_id,
            assessed_by=ctx.user_id,
            channel="file",
            **a,
        )
        s.add(new)
        ctx.assessments[ids[r.code]] = new

    # «Принят» (FR-R-06): статус из файла не меняется; уход из «Принят» снимает ссылку на
    # решение, «Принят» вне зелёной зоны без решения — пометка качества
    status_names = {st.id: name for name, st in statuses.items()}
    for r in book.risks:
        risk = ctx.risks[r.code]
        kind = status_kind(status_names.get(risk.status_id)) if risk.status_id else None
        if kind != STATUS_ACCEPTED:
            risk.accepted_record_id = None
            risk.accepted_meeting_id = None
            continue
        last = ctx.assessments.get(risk.id)
        decided = risk.accepted_record_id is not None or risk.accepted_meeting_id is not None
        if not decided and acceptance_needs_decision(last.zone_code if last else None):
            ctx.flag("risk", r.code, "status", "mismatch", ACCEPTED_WITHOUT_DECISION)

    all_types = await _all(s, rm.ConsequenceType, contour)
    types = {t.code: t.id for t in all_types if t.version_id == ctx.version_id}
    # связь с типом прежней версии того же кода сохраняется (не пересоздаётся после публикации)
    type_code = {t.id: t.code for t in all_types}
    linked: dict[tuple[int, str], int] = {
        (rid, type_code[tid]): tid
        for rid, tid in (
            await s.execute(
                select(
                    rm.RiskConsequenceType.risk_id, rm.RiskConsequenceType.consequence_type_id
                ).where(
                    rm.RiskConsequenceType.contour == contour,
                    rm.RiskConsequenceType.risk_id.in_(scope),
                )
            )
        ).all()
    }
    touched = await _sync_links(
        s,
        rm.RiskConsequenceType,
        "risk_id",
        "consequence_type_id",
        contour,
        {
            (ids[r.code], linked.get((ids[r.code], c), types[c]))
            for r in book.risks
            for c in r.consequences
            if c in types
        },
        scope,
    )
    for rid in touched:
        d.note(ctx.risk_code_by_id[rid], "consequence_types")

    wanted_rp: set[Pair] = set()
    for r in book.risks:
        for code in refs[r.code][1]:
            wanted_rp.add((ids[r.code], code))
            if code not in processes:
                ctx.unmatched["processes"].append({"risk": r.code, "text": code})
                ctx.flag(
                    "risk", r.code, "processes", "gap", f"Процесс {code} отсутствует в перечне"
                )
    for rid in await _sync_links(
        s, rm.RiskProcess, "risk_id", "process_number", contour, wanted_rp, scope
    ):
        d.note(ctx.risk_code_by_id[rid], "processes")

    # регламенты -> ВНД (статус referenced; заведённые планом разработки не меняются)
    parsed_vnd: dict[str, Values] = {}
    for r in book.risks:
        for code in refs[r.code][0]:
            parsed_vnd.setdefault(
                code,
                {"code": code}
                if code in ctx.vnd
                else {"code": code, "name": code, "status": "referenced"},
            )
    vd = ctx.diff(3, "vnd")
    _sync(s, ctx.vnd, parsed_vnd, vd, lambda k, v: rm.Vnd(contour=contour, source_key=k, **v))
    vd.missing = [k for k in vd.missing if ctx.vnd[k].plan_no is None]
    await s.flush()
    for rid in await _sync_links(
        s,
        rm.RiskVnd,
        "risk_id",
        "vnd_id",
        contour,
        {(ids[r.code], ctx.vnd[c].id) for r in book.risks for c in refs[r.code][0]},
        scope,
    ):
        d.note(ctx.risk_code_by_id[rid], "vnd")

    await _registry_actions(ctx, ids)
    kri = {
        f"{ctx.risk_code_by_id[k.risk_id]}:{k.norm_hash}": k
        for k in await _all(s, rm.Kri, contour)
        if k.risk_id in scope
    }
    parsed_kri: dict[str, Values] = {}
    for r in book.risks:
        for i, part in enumerate(split_semicolon(r.kri_text)):
            parsed_kri.setdefault(
                f"{r.code}:{_hash(part)}", {"risk_id": ids[r.code], "name": part, "sort": i + 1}
            )
    _sync(
        s,
        kri,
        parsed_kri,
        ctx.diff(3, "kri"),
        lambda k, v: rm.Kri(contour=contour, norm_hash=k.split(":", 1)[1], **v),
    )
    ctx.counts["kri"] = len(parsed_kri)


# ---------- мероприятия ----------


async def _load_actions(ctx: _Ctx, origin: str) -> dict[str, rm.Action]:
    rows = await ctx.session.execute(
        select(rm.Action).where(rm.Action.contour == ctx.contour, rm.Action.origin == origin)
    )
    return {
        f"{a.origin_ref}:{a.norm_hash}" if a.norm_hash else a.origin_ref: a for a in rows.scalars()
    }


def _action_factory(ctx: _Ctx, origin: str) -> Callable[[str, Values], rm.Action]:
    def make(key: str, values: Values) -> rm.Action:
        ref, _, norm_hash = key.partition(":")
        return rm.Action(
            contour=ctx.contour,
            code=ctx.next_action_code(),
            origin=origin,
            origin_ref=ref,
            norm_hash=norm_hash,
            action_type_id=ctx.action_types[origin],
            status="unassigned",
            **values,
        )

    return make


async def _collect_action_risks(
    ctx: _Ctx, actions: dict[str, rm.Action], wanted_by_key: dict[str, set[int]]
) -> None:
    """Связи мер из файла с рисками копятся по всем происхождениям (колонка Q, комитет,
    план разработки) и сверяются одним проходом (_sync_action_risks): после слияния мер
    разного происхождения связи приёмника из другого происхождения не снимаются."""
    await ctx.session.flush()  # у новых мер появляются id
    for key, rids in wanted_by_key.items():
        ctx.action_links.setdefault(actions[key].id, set()).update(rids)


async def _sync_action_risks(ctx: _Ctx) -> None:
    """Сверка связей мер из файла: связи слитой меры (S20) относятся к мере-приёмнику,
    добавленные в сервисе (origin manual) не снимаются."""
    into = await risk_actions.merged_targets(ctx.session, ctx.contour)
    wanted = {(into.get(a, a), rid) for a, rids in ctx.action_links.items() for rid in rids}
    touched = await _sync_links(
        ctx.session,
        rm.ActionRisk,
        "action_id",
        "risk_id",
        ctx.contour,
        wanted,
        {into.get(a, a) for a in ctx.action_links},
    )
    for by_id, diff in ctx.action_link_notes:
        for aid in touched:
            if aid in by_id:  # приёмник слитой меры может быть другого происхождения
                diff.note(by_id[aid], "risks")


async def _registry_actions(ctx: _Ctx, ids: dict[str, int]) -> None:
    actions = await _load_actions(ctx, "registry_q")
    parsed: dict[str, Values] = {}
    wanted: dict[str, set[int]] = {}
    for r in ctx.book.risks:
        for i, part in enumerate(split_semicolon(r.measures_text)):
            key = f"{r.code}:{_hash(part)}"
            parsed.setdefault(key, {"name": part, "sort": i + 1})
            wanted.setdefault(key, set()).add(ids[r.code])
    _sync(ctx.session, actions, parsed, ctx.diff(3, "actions"), _action_factory(ctx, "registry_q"))
    ctx.counts["actions"] = len(parsed)
    await _collect_action_risks(ctx, actions, wanted)


# ---------- чек-лист (6), юрлица (7), комитет (8), план (9), вопросы (10) ----------


async def _checklist(ctx: _Ctx) -> None:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    areas = await _dictionary(s, rm.ChecklistArea, contour, (i.area for i in book.checklist))
    cats = await _dictionary(s, rm.ChecklistCategory, contour, (i.category for i in book.checklist))
    items = {str(i.number): i for i in await _all(s, rm.ChecklistItem, contour)}
    parsed = {
        str(i.number): {
            "number": i.number,
            "grade_code": i.grade_code,
            "norm_term": i.norm_term,
            "area_id": areas[i.area].id if i.area else None,
            "violation_group": i.violation_group,
            "violation": i.violation,
            "category_id": cats[i.category].id if i.category else None,
            "legal_basis": i.legal_basis,
            "update_note": i.update_note,
        }
        for i in book.checklist
    }
    d = ctx.diff(6, "checklist_items")
    _sync(s, items, parsed, d, lambda k, v: rm.ChecklistItem(contour=contour, **v))
    await s.flush()
    for i in book.checklist:
        ctx.flag_texts(
            "checklist_item",
            str(i.number),
            {"violation": i.violation, "legal_basis": i.legal_basis, "update_note": i.update_note},
        )
    by_id = {items[k].id: k for k in parsed}
    wanted: set[Pair] = set()
    for i in book.checklist:
        for c in parse_risk_refs(i.risks_text):
            if (rid := ctx.risk_id(c)) is not None:
                wanted.add((items[str(i.number)].id, rid))
    for item_id in await _sync_links(
        s, rm.ChecklistItemRisk, "item_id", "risk_id", contour, wanted, set(by_id)
    ):
        d.note(by_id[item_id], "risks")
    ctx.counts["checklist"] = len(parsed)


async def _objects(ctx: _Ctx) -> dict[str, rm.LegalEntity]:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    entities = {e.name: e for e in await _all(s, rm.LegalEntity, contour)}
    _sync(
        s,
        entities,
        {
            name: {"sort": i + 1, "coefficient": coef}
            for i, (name, coef) in enumerate(book.legal_entities)
        },
        ctx.diff(7, "legal_entities"),
        lambda k, v: rm.LegalEntity(contour=contour, name=k[:300], **v),
    )
    groups = {g.name: g for g in await _all(s, rm.ViolationGroup, contour)}
    _sync(
        s,
        groups,
        {name: {"sort": i + 1} for i, name in enumerate(book.violation_groups)},
        ctx.diff(7, "violation_groups"),
        lambda k, v: rm.ViolationGroup(contour=contour, name=k[:300], **v),
    )
    await s.flush()
    return entities


async def _committee(ctx: _Ctx, entities: dict[str, rm.LegalEntity]) -> None:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    d = ctx.diff(8, "committee_records")
    ctx.counts["committee"] = len(book.records)
    if not book.records:
        return
    meeting = next(
        (m for m in await _all(s, rm.CommitteeMeeting, contour) if m.origin == "import"), None
    )
    if meeting is None:
        meeting = rm.CommitteeMeeting(
            contour=contour,
            meeting_date=parse_date(book.records[0].registered_raw),
            protocol_ref="Реестр комитета книги v3",
            origin="import",
        )
        s.add(meeting)
        await s.flush()
    by_name = {normalize_name(n): e for n, e in entities.items()}
    by_id = {e.id: e for e in entities.values()}
    aliases = await risk_linking.entity_resolver(s, contour)  # однозначные и досопоставленные
    records = {r.code: r for r in await _all(s, rm.CommitteeRecord, contour)}
    parsed: dict[str, Values] = {}
    for r in book.records:
        le_name = normalize_name(r.legal_entity_text)
        entity = by_name.get(le_name) or by_id.get(
            lookup_alias(aliases, match_key(r.legal_entity_text)) or 0
        )
        prev = records.get(r.code)
        if entity is None and prev is not None and prev.legal_entity_text == r.legal_entity_text:
            entity = by_id.get(prev.legal_entity_id or 0)  # выбор в сервисе сохраняется
        if entity is None and le_name not in ("", "все"):
            ctx.unmatched["legal_entities"].append(
                {"risk": r.risk_code, "text": public_text(r.legal_entity_text) or ""}
            )
        zone_name = zone_by_map(r.priority_code, ctx.zone_map) if r.priority_code else None
        zone = ctx.zones_by_name.get(zone_name) if zone_name else None
        parsed[r.code] = {
            "meeting_id": meeting.id,
            "risk_id": ctx.risk_id(r.risk_code),
            "registered_on": parse_date(r.registered_raw),
            "registered_text": r.registered_text,
            "event": r.event,
            "legal_entity_text": r.legal_entity_text,
            "legal_entity_id": entity.id if entity else None,
            "owner_text": strip_notes(r.owner_text) or None,
            "priority_code": r.priority_code,
            "zone_code": zone.code if zone else None,
            "status": r.status,
            "plan_text": r.plan_text,
            "due_text": r.due_text,
            "monthly_result": r.monthly_result,
            "escalation": r.escalation,
        }
        ctx.flag_texts("committee_record", r.code, r.texts())
    _sync(s, records, parsed, d, lambda k, v: rm.CommitteeRecord(contour=contour, code=k, **v))
    await s.flush()

    actions = await _load_actions(ctx, "committee")
    parsed_a: dict[str, Values] = {}
    wanted: dict[str, set[int]] = {}
    for r in book.records:
        if not r.plan_text:
            continue
        parsed_a[r.code] = {
            "name": r.plan_text,
            "committee_record_id": records[r.code].id,
            "responsible_text": strip_notes(r.owner_text) or None,
        }
        rid = parsed[r.code]["risk_id"]
        wanted[r.code] = {rid} if rid else set()
    _sync(s, actions, parsed_a, ctx.diff(8, "actions"), _action_factory(ctx, "committee"))
    await _collect_action_risks(ctx, actions, wanted)


async def _dev_plan_actions(ctx: _Ctx) -> None:
    s, book = ctx.session, ctx.book
    actions = await _load_actions(ctx, "dev_plan")
    parsed: dict[str, Values] = {}
    wanted: dict[str, set[int]] = {}
    for p in book.plan:
        codes = parse_vnd_refs(p.name)
        parsed[str(p.number)] = {
            "name": p.name,
            "purpose": p.purpose,
            "vnd_id": ctx.vnd[codes[0] if codes else f"plan:{p.number}"].id,
            "responsible_text": strip_notes(p.responsible_text) or None,
            "priority": p.priority,
            "sort": p.number,
        }
        wanted[str(p.number)] = {
            rid for c in parse_risk_refs(p.risks_text) if (rid := ctx.risk_id(c)) is not None
        }
    d = ctx.diff(9, "actions")
    _sync(s, actions, parsed, d, _action_factory(ctx, "dev_plan"))
    await _collect_action_risks(ctx, actions, wanted)
    ctx.action_link_notes.append(({actions[k].id: k for k in parsed}, d))
    ctx.counts["dev_plan"] = len(parsed)


async def _questions(ctx: _Ctx) -> None:
    s, contour, book = ctx.session, ctx.contour, ctx.book
    questions = {str(q.number): q for q in await _all(s, rm.CalibrationQuestion, contour)}
    parsed = {
        str(q.number): {
            "number": q.number,
            "question": q.question,
            "purpose": q.purpose,
            "addressee": strip_notes(q.addressee) or None,
        }
        for q in book.questions
    }
    d = ctx.diff(10, "calibration_questions")
    _sync(
        s,
        questions,
        parsed,
        d,
        lambda k, v: rm.CalibrationQuestion(contour=contour, status="open", **v),
    )
    await s.flush()
    for q in book.questions:
        ctx.flag_texts(
            "question", str(q.number), {"question": q.question, "addressee": q.addressee}
        )
    by_id = {questions[k].id: k for k in parsed}
    wanted: set[Pair] = set()
    for q in book.questions:
        for c in parse_risk_refs(f"{q.question} {q.purpose or ''}"):
            if (rid := ctx.risk_id(c)) is not None:
                wanted.add((questions[str(q.number)].id, rid))
    for qid in await _sync_links(
        s, rm.QuestionRisk, "question_id", "risk_id", contour, wanted, set(by_id)
    ):
        d.note(by_id[qid], "risks")
    ctx.counts["questions"] = len(parsed)


# ---------- отчёт ----------


def _group_summary(ctx: _Ctx, key: Callable[[ParsedRisk], str | None]) -> list[dict[str, Any]]:
    groups: dict[str, list[rm.RiskAssessment]] = {}
    for r in ctx.book.risks:
        name = key(r)
        a = ctx.assessments.get(ctx.risks[r.code].id)
        if name is not None and a is not None:
            groups.setdefault(name, []).append(a)
    out = []
    for name, items in groups.items():
        scores = [Decimal(a.score) for a in items]
        avg = (sum(scores, Decimal(0)) / len(scores)).quantize(Decimal("0.1"), ROUND_HALF_UP)
        out.append(
            {
                "name": name,
                "risks": len(items),
                "avg_score": float(avg),
                "max_score": int(max(scores)),
                "orange": sum(a.zone_code == "orange" for a in items),
                "red": sum(a.zone_code == "red" for a in items),
            }
        )
    return out


def _report(ctx: _Ctx) -> dict[str, Any]:
    zones = dict.fromkeys(ZONE_ORDER, 0)
    for r in ctx.book.risks:
        a = ctx.assessments.get(ctx.risks[r.code].id)
        if a is not None and a.zone_code in zones:
            zones[a.zone_code] += 1
    by_type: dict[str, int] = defaultdict(int)
    for _, _, _, kind, _ in ctx.flags:
        by_type[kind] += 1
    summary: dict[str, Any] = {k: ctx.counts.get(k, 0) for k in SUMMARY_KEYS}
    summary["zones"] = zones
    summary["by_category"] = _group_summary(ctx, lambda r: r.category)
    summary["by_source"] = _group_summary(ctx, lambda r: r.source)
    summary["no_plan"] = ctx.counts.get("no_plan", 0)
    return {
        "file_values_available": any(r.file_priority for r in ctx.book.risks),
        "sheets": [d.as_dict() for d in sorted(ctx.sheets, key=lambda d: d.sheet)],
        "unmatched": ctx.unmatched,
        "flags": {"total": len(ctx.flags), "by_type": dict(by_type)},
        "mismatches": ctx.mismatches,
        "summary": summary,
        "errors": [
            f"Лист {e['sheet']}, строка {e['row']} ({e['key']}): {e['error']}"
            for e in ctx.book.errors
        ],
        "warnings": ctx.warnings,
    }


async def import_v3(
    session: AsyncSession, contour: str, file_name: str, data: bytes, user_id: Any
) -> rm.RiskImport:
    check_upload(file_name, data)
    try:
        book = await asyncio.to_thread(parse_book, data)
    except XlsxError:
        raise
    except Exception as exc:  # текст исключения не пишем: может содержать данные файла
        log.error("risk_import_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать книгу матрицы рисков", 400) from None

    # связи рисков с процессами и пометки «разрыв» сверяются с перечнем процессов контура —
    # под его блокировкой, как создание и удаление процессов
    await contour_lock(session, contour)
    ctx = _Ctx(session, contour, book, user_id)
    codes = (
        await session.execute(select(rm.Action.code).where(rm.Action.contour == contour))
    ).scalars()
    ctx.action_codes = max((int(c[2:]) for c in codes if c[2:].isdigit()), default=0)
    types = await _dictionary(session, rm.ActionType, contour, ACTION_TYPE_BY_ORIGIN.values())
    ctx.action_types = {origin: types[name].id for origin, name in ACTION_TYPE_BY_ORIGIN.items()}

    await _methodology(ctx)
    await _dev_plan_vnd(ctx)
    await _registry(ctx)
    await _checklist(ctx)
    await _committee(ctx, await _objects(ctx))
    await _dev_plan_actions(ctx)
    await _sync_action_risks(ctx)
    await _questions(ctx)

    imp = rm.RiskImport(contour=contour, file_name=file_name[:300], uploaded_by=user_id)
    session.add(imp)
    await session.flush()
    await session.execute(
        delete(rm.DataQualityFlag).where(
            rm.DataQualityFlag.contour == contour,
            rm.DataQualityFlag.import_id.is_not(None),
            # листы методологии пропущены — их пометки от прежней загрузки остаются
            rm.DataQualityFlag.entity.not_in(METHODOLOGY_FLAG_ENTITIES)
            if ctx.methodology_skipped
            else true(),
        )
    )
    # пометки, поставленные правкой в интерфейсе (import_id пуст), у записей из файла
    # заменяются пометками файла: тексты этих записей перезаписаны книгой
    for entity, keys in (
        ("risk", [r.code for r in book.risks]),
        ("checklist_item", [str(i.number) for i in book.checklist]),
        ("committee_record", [r.code for r in book.records]),
        ("question", [str(q.number) for q in book.questions]),
    ):
        await session.execute(
            delete(rm.DataQualityFlag).where(
                rm.DataQualityFlag.contour == contour,
                rm.DataQualityFlag.import_id.is_(None),
                rm.DataQualityFlag.entity == entity,
                rm.DataQualityFlag.entity_key.in_(keys),
            )
        )
    session.add_all(
        rm.DataQualityFlag(
            contour=contour,
            entity=entity,
            entity_key=key[:100],
            field=fld[:50],
            kind=kind,
            text=text,
            import_id=imp.id,
        )
        for entity, key, fld, kind, text in ctx.flags
    )
    # досопоставление (S19): правила реагирования, юрлица, разрывы процессов
    jr = await risk_linking.journal_for(session, contour, user_id)
    await risk_linking.relink(session, contour, jr, f"импорт книги v3 №{imp.id}")
    # правила зон к плану мероприятий (S20, FR-A-04): флаг «Нет плана»; задачи
    # «Переоценить риск» — по составу мер после загрузки (FR-A-07)
    await risk_actions.refresh_plan_flags(session, contour)
    all_risks = await session.execute(select(rm.Risk.id).where(rm.Risk.contour == contour))
    await risk_actions.sync_reassess_tasks(session, contour, all_risks.scalars(), jr)
    await risk_actions.ensure_action_types(session, contour)  # типы мероприятий FR-A-01
    ctx.counts["no_plan"] = sum(
        bool(r.plan_gaps)
        for r in (
            await session.execute(
                select(rm.Risk).where(rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None))
            )
        ).scalars()
    )
    ctx.unmatched["responders"] = [
        {"risk": None, "rule": no, "text": g["text"]}
        for g in (await risk_linking.report(session, contour, light=True))["responders"]
        for no in g["rules"]
    ]
    imp.report = _report(ctx)
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user_id,
            entity="risk_import",
            entity_key=str(imp.id),
            field="created",
            comment=f"Импорт книги v3: рисков {ctx.counts.get('risks', 0)}",
        )
    )
    await session.commit()
    log.info(
        "risk_import",
        extra={
            "import_id": imp.id,
            "contour": contour,
            **ctx.counts,
            "flags": len(ctx.flags),
            "mismatches": len(ctx.mismatches),
        },
    )
    return imp


# ---------- шаблон ----------

TEMPLATE_NAME = "Шаблон_Матрица_рисков.xlsx"


def template_xlsx(contour: str) -> bytes:
    """Пустая книга v3 (спринт 54): методика и грейды контура заполнены, остальные листы —
    только шапки, 12-й лист — «Как заполнять». Синхронно (CPU) — через asyncio.to_thread."""
    theme = THEME_DEVELOPER if contour == DEVELOPER else THEME_MC
    return with_help(build_book(BookOptions(blank=True, demo=True, theme=theme)), "risks")
