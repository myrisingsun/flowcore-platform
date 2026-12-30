import { itLevelOf } from '../../api/it'
import {
  maturityOf,
  type DurationUnit,
  type OrgPerson,
  type ProcessNode,
  type TreePosition,
} from '../../api/processes'
import type { TriggerInput } from '../../api/processModel'

export interface ProcessFilters {
  kind: string
  businessUnit: string
  onlyClarify: boolean
  /** только процессы без оценки зрелости (заголовки типов не в счёт) */
  onlyUnassessed: boolean
  /** только процессы без ИТ-оценки */
  onlyItUnassessed: boolean
  query: string
}

export const EMPTY_FILTERS: ProcessFilters = {
  kind: '',
  businessUnit: '',
  onlyClarify: false,
  onlyUnassessed: false,
  onlyItUnassessed: false,
  query: '',
}

export function isActive(f: ProcessFilters): boolean {
  return (
    f.kind !== '' ||
    f.businessUnit !== '' ||
    f.onlyClarify ||
    f.onlyUnassessed ||
    f.onlyItUnassessed ||
    f.query.trim() !== ''
  )
}

/**
 * Уровень процесса в дереве: 0 — тип (корни «1», «2», «3»), 1 — процессы карты, 2 и далее —
 * подпроцессы. Сервер отдаёт `depth` = число сегментов номера (корень — 1), уровень — на 1 меньше.
 */
export const levelOf = (p: { depth: number }): number => p.depth - 1

/** Обход дерева в порядке отображения (по `sort`). */
export function flatten(tree: readonly ProcessNode[]): ProcessNode[] {
  const out: ProcessNode[] = []
  const walk = (nodes: readonly ProcessNode[]) => {
    for (const node of [...nodes].sort((a, b) => a.sort - b.sort)) {
      out.push(node)
      walk(node.children)
    }
  }
  walk(tree)
  return out
}

/** Строка для поиска: нижний регистр, «ё» = «е». */
export const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/ё/g, 'е')

/** Поиск: номер, код карты, наименование, владелец. */
export function matchesQuery(p: ProcessNode, query: string): boolean {
  const q = norm(query.trim())
  if (!q) return true
  return [p.number, p.map_code, p.name, p.owner].some((field) => norm(field).includes(q))
}

export function matchesFilters(p: ProcessNode, f: ProcessFilters): boolean {
  if (f.kind && p.kind !== f.kind) return false
  if (f.businessUnit && p.business_unit !== f.businessUnit) return false
  if (f.onlyClarify && !p.needs_clarification) return false
  if (f.onlyUnassessed && (levelOf(p) === 0 || maturityOf(p) !== null)) return false
  if (f.onlyItUnassessed && (levelOf(p) === 0 || itLevelOf(p) !== null)) return false
  return matchesQuery(p, f.query)
}

/** Номера процессов, прошедших фильтры и поиск. */
export function findMatches(tree: readonly ProcessNode[], f: ProcessFilters): Set<string> {
  const out = new Set<string>()
  for (const p of flatten(tree)) if (matchesFilters(p, f)) out.add(p.number)
  return out
}

/** Совпавшие процессы и все их предки — чтобы в дереве был виден путь. */
export function withAncestors(
  tree: readonly ProcessNode[],
  matched: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>()
  const walk = (node: ProcessNode): boolean => {
    let keep = matched.has(node.number)
    for (const child of node.children) if (walk(child)) keep = true
    if (keep) out.add(node.number)
    return keep
  }
  tree.forEach(walk)
  return out
}

export function uniqueValues(
  tree: readonly ProcessNode[],
  pick: (p: ProcessNode) => string | null,
): string[] {
  const set = new Set<string>()
  for (const p of flatten(tree)) {
    const v = pick(p)?.trim()
    if (v) set.add(v)
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'ru'))
}

/** Поля процесса, где бывают пометки заказчика (clarify_fields), — русские названия. */
export const CLARIFY_FIELD_LABELS: Record<string, string> = {
  owner: 'Владелец',
  manager: 'Менеджер',
  methodologist: 'Методолог',
  responsible_unit: 'Подразделение',
  business_unit: 'Бизнес-юнит',
  it_level: 'Уровень обеспечения ИТ',
  direction: 'Направление',
  note: 'Примечание',
  trigger: 'Триггер',
  name: 'Наименование',
}

/**
 * Поля карточки процесса (спринт 33): подписи формы, вкладки «Основное», истории правок
 * (`duration` — срок и единица одной версией) и отчёта загрузки (коды столбцов файла).
 */
export const PROCESS_FIELD_LABELS: Record<string, string> = {
  number: '№ БП',
  name: 'Название',
  kind: 'Тип бизнес-процесса',
  map_code: 'Код по карте',
  business_unit: 'Бизнес-юнит',
  responsible_unit: 'Ответственное подразделение',
  owner: 'Владелец',
  manager: 'Менеджер',
  methodologist: 'Методолог',
  it_level: 'Уровень обеспечения ИТ',
  direction: 'Направление',
  duration: 'Нормативный срок',
  duration_value: 'Нормативный срок',
  duration_unit: 'Единица срока',
  trigger: 'Триггер',
  note: 'Примечание',
  /** столбец «Условия» (спринт 39) — в отчёте загрузки */
  conditions: 'Условия',
  /** этапы проекта (спринт 56): история правок и отчёт загрузки */
  stages: 'Этапы',
  /** «исполняет», «участвует», «информируется» (спринт 57) */
  roles: 'Роли процесса',
}

/** Русские подписи кодов полей; неизвестный код — как есть. */
export const fieldLabels = (fields: readonly string[]): string =>
  fields.map((f) => PROCESS_FIELD_LABELS[f] ?? f).join(', ')

export interface Segment {
  text: string
  /** пометка заказчика «[уточнить]», «[разрыв: …]», «[расхождение …]» */
  flag?: boolean
  /** совпадение с поиском */
  hit?: boolean
}

const FLAG_RE = /\[(?:уточнить|разрыв|расхождение)[^\]]*\]/giu

/** Режет текст на куски: пометки заказчика и совпадения с поиском выделяются. */
export function segments(text: string, query = ''): Segment[] {
  const parts: Segment[] = []
  let last = 0
  for (const m of text.matchAll(FLAG_RE)) {
    const at = m.index ?? 0
    if (at > last) parts.push({ text: text.slice(last, at) })
    parts.push({ text: m[0], flag: true })
    last = at + m[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  const q = norm(query.trim())
  if (!q) return parts
  const out: Segment[] = []
  for (const part of parts) {
    const low = norm(part.text)
    let from = 0
    let at = low.indexOf(q)
    while (at >= 0) {
      if (at > from) out.push({ ...part, text: part.text.slice(from, at) })
      out.push({ ...part, text: part.text.slice(at, at + q.length), hit: true })
      from = at + q.length
      at = low.indexOf(q, from)
    }
    if (from < part.text.length) out.push({ ...part, text: part.text.slice(from) })
  }
  return out
}

/** Подписи единиц нормативного срока. */
export const DURATION_UNITS: Record<DurationUnit, string> = {
  days: 'дн.',
  workdays: 'раб. дн.',
  hours: 'ч',
}

/** Единицы срока в форме процесса — как в столбце «Единица срока» файла. */
export const DURATION_UNIT_OPTIONS: Array<{ value: DurationUnit; label: string }> = [
  { value: 'days', label: 'календарные дни' },
  { value: 'workdays', label: 'рабочие дни' },
  { value: 'hours', label: 'часы' },
]

/** Нормативный срок: «5 дн.», «2,5 ч»; не задан — null. По умолчанию — календарные дни. */
export function durationText(p: {
  duration_value?: number | null
  duration_unit?: DurationUnit
}): string | null {
  if (p.duration_value === null || p.duration_value === undefined) return null
  const value = Number(p.duration_value)
  if (!Number.isFinite(value)) return null
  return `${value.toLocaleString('ru-RU')} ${DURATION_UNITS[p.duration_unit ?? 'days']}`
}

const DURATION_EDIT_RE = /^(\d+(?:\.\d+)?) (days|workdays|hours)$/

/** Версия срока в истории правок: «5 days» → «5 дн.», «2.5 hours» → «2,5 ч»; иное — как есть. */
export function durationEditText(value: string | null): string | null {
  const m = value ? DURATION_EDIT_RE.exec(value.trim()) : null
  if (!m) return value
  return durationText({ duration_value: Number(m[1]), duration_unit: m[2] as DurationUnit })
}

/** Подпись связи без названия (ADR-31): название связи необязательно. */
export const FLOW_NO_NAME = 'Без названия'

/** Название связи для показа: пустое — «Без названия». */
export function flowNameText(name: string): string {
  return name.trim() || FLOW_NO_NAME
}

/**
 * «Получение «Акт» от Д.1 · Девелопмент»: источник — процесс (код по карте, нет кода — номер, и
 * название; процесса нет в перечне — номер с пометкой) или внешняя сторона текстом; источник не
 * указан — без «от». Вход без названия (ADR-31) — «Получение результата от Д.1 «Девелопмент»».
 */
export function receiptText(input: Omit<TriggerInput, 'flow_id'>): string {
  const named = input.name.trim() !== ''
  const code = input.source_number
    ? displayCode({ map_code: input.source_map_code, number: input.source_number })
    : null
  const from = input.source_number
    ? input.source_name
      ? named
        ? `${code} · ${input.source_name}`
        : `${code} «${input.source_name}»`
      : `${input.source_number} (нет в перечне)`
    : input.source_text?.trim()
  const what = named ? `«${input.name}»` : 'результата'
  return `Получение ${what}${from ? ` от ${from}` : ''}`
}

/**
 * Триггер процесса (спринт 35, ADR-25): запускающий вход — «Получение «…» от …», текст триггера
 * — уточнением через тире; входа нет — только текст. Одна строка для карточки, перечня, карты
 * и PDF карты.
 */
export function triggerText(p: {
  trigger?: string | null
  trigger_input?: TriggerInput | null
}): string | null {
  const text = p.trigger?.trim() || null
  if (!p.trigger_input) return text
  const receipt = receiptText(p.trigger_input)
  return text ? `${receipt} — ${text}` : receipt
}

/** Отступ уровня в списке выбора процесса (пробелы обычной ширины в select схлопываются). */
const indent = (p: { depth: number }) => '\u2003'.repeat(Math.max(0, levelOf(p)))

/** Строка выбора процесса: «номер название» с отступом по уровню. */
export const processOption = (p: { number: string; name: string; depth: number }) => ({
  value: p.number,
  label: `${indent(p)}${p.number} ${p.name}`,
})

/** Процесс в списке выбора с поиском (`ProcessPicker`). */
export interface ProcessChoice {
  /** номер процесса — значение поля */
  value: string
  /** «номер название»; процесса нет в перечне — «номер — нет в перечне» */
  label: string
  /** код по карте; нет кода — null */
  code: string | null
  /** отступ в списке (0 — процесс карты, 1 — подпроцесс, …) */
  indent: number
}

export const processChoice = (p: ProcessNode): ProcessChoice => ({
  value: p.number,
  label: `${p.number} ${p.name}`,
  code: mapCodeOf(p),
  indent: Math.max(0, levelOf(p) - 1),
})

/** Один и тот же процесс, предок или потомок (по номеру): «2.1» и «2.1.3». */
export const sameBranch = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)

/** Код по карте процесса; пустой и «—» — нет кода (null). */
export function mapCodeOf(p: { map_code: string | null }): string | null {
  const code = p.map_code?.trim()
  return code && code !== '—' && code !== '-' ? code : null
}

export function displayCode(p: { map_code: string | null; number: string }): string {
  return mapCodeOf(p) ?? p.number
}

/** Код по схеме (ADR-24): «А», «А1», «А.1.2» — как `is_index` на сервере. */
const INDEX_CODE = /^[А-Я](?:[1-9][0-9]*)?(?:\.[1-9][0-9]*)*$/

/**
 * Пояснение к подсказке кода по карте (ADR-24): процесс в типе — свободная буква; подпроцесс —
 * по коду родителя, если он по схеме, иначе по кодам подпроцессов; подсказки нет, а у родителя
 * есть код (в том числе «—») — ввести вручную; в контуре без кодов (УК) — без пояснения.
 */
export function codeHint(
  parent: { map_code: string | null; number: string; depth: number } | null,
  suggestion: string | null | undefined,
): string | undefined {
  if (!parent || suggestion === undefined) return undefined
  if (levelOf(parent) === 0) return suggestion ? 'Свободная буква' : undefined
  const parentCode = parent.map_code?.trim()
  if (!suggestion) return parentCode ? 'Код родителя не по схеме — укажите вручную' : undefined
  return parentCode && INDEX_CODE.test(parentCode)
    ? `По родителю ${parentCode}`
    : 'По кодам подпроцессов'
}

/**
 * Подробный режим карты: общий режим + индивидуальные исключения (приоритетнее общего).
 * При `all` в `except` — свёрнутые вручную, иначе — раскрытые вручную.
 */
export interface MapDetails {
  all: boolean
  except: ReadonlySet<string>
}

export const COMPACT: MapDetails = { all: false, except: new Set() }

export const isDetailed = (d: MapDetails, number: string): boolean => d.all !== d.except.has(number)

/** Индивидуальный разворот/сворачивание процесса. */
export function toggleDetail(d: MapDetails, number: string): MapDetails {
  const except = new Set(d.except)
  if (!except.delete(number)) except.add(number)
  return { all: d.all, except }
}

const NUMBER_RE = /^\d+(?:\.\d+)*$/
const numbers = (raw: string | null) =>
  new Set((raw ?? '').split(',').filter((n) => NUMBER_RE.test(n)))

/** Адрес: `details=all` (+ `closed=` свёрнутые вручную) или `open=1.1,2.3` — только номера. */
export function readDetails(params: Pick<URLSearchParams, 'get'>): MapDetails {
  return params.get('details') === 'all'
    ? { all: true, except: numbers(params.get('closed')) }
    : { all: false, except: numbers(params.get('open')) }
}

export function writeDetails(params: URLSearchParams, d: MapDetails): URLSearchParams {
  const next = new URLSearchParams(params)
  for (const key of ['details', 'open', 'closed']) next.delete(key)
  if (d.all) next.set('details', 'all')
  const list = [...d.except].join(',')
  if (list) next.set(d.all ? 'closed' : 'open', list)
  return next
}

export const hasDetailParams = (params: URLSearchParams): boolean =>
  ['details', 'open', 'closed'].some((key) => params.has(key))

/**
 * «Иванов Иван Иванович» -> «Иванов И.И.»; «Иванов И. И. (и.о.)» -> «Иванов И.И. (и.о.)». Не больше
 * двух инициалов — из слов из букв (с дефисом или апострофом) и готовых инициалов, остальные слова
 * пропускаются; запятая и точка с запятой в конце слова отбрасываются, скобки в конце строки сохраняются. Ни имени, ни инициалов — строка как есть. То же правило у файлов
 * сервера (`short_fio`): общие случаи — `docs/tests/raci/cases.json`.
 */
export function shortFio(fio: string): string {
  const full = fio.normalize('NFC').trim()
  const tail = /\s*(\([^()]*\))$/.exec(full)
  const [surname, ...rest] = (tail ? full.slice(0, tail.index) : full)
    .split(/\s+/)
    .map((word) => word.replace(/[,;]+$/, ''))
  const letters = rest.flatMap((word) =>
    /^\p{L}+(?:[-'’]\p{L}+)*$/u.test(word)
      ? [word[0]]
      : /^\p{L}\.(?:\p{L}\.?)?$/u.test(word)
        ? [...word.replaceAll('.', '')]
        : [],
  )
  if (letters.length === 0) return full
  const initials = letters.slice(0, 2).map((x) => `${x.toUpperCase()}.`)
  return [`${surname} ${initials.join('')}`, tail?.[1]].filter(Boolean).join(' ')
}

/** Значение поля процесса для выбранного сотрудника: «Фамилия И.О., должность». */
export const personValue = (p: OrgPerson) => `${shortFio(p.fio)}, ${p.position}`

/** Роль процесса, выбранная через сотрудника: «Должность — Фамилия И.О.» (как отдаёт сервер). */
export const personRoleValue = (p: OrgPerson) => `${p.position} — ${shortFio(p.fio)}`

/** Роль процесса по должности дерева: «Должность — Фамилия И.О.[, …]» или «— вакансия». */
export const positionRoleValue = (p: TreePosition) =>
  `${p.name} — ${p.employees.length > 0 ? p.employees.map((e) => shortFio(e.fio)).join(', ') : 'вакансия'}`
