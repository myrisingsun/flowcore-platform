import type { OwnerRef } from './highlight'
import { PARTICIPANTS_MAX, type RowsMode } from './raci'
import type { StructureLevel } from './structure'
import type { TraceDepth, TraceDirection } from './trace'
import type { GridCut } from './viewFields'

/**
 * Адрес раздела «Процессная модель» (спринт 37, ADR-27): открытая карточка, выбранный процесс (узел
 * схемы или строка списка «Не связаны», спринт 42), трассировка, владелец-должность и контрольная точка подсветки (спринт 38, ADR-28). В
 * адресе — только номера процессов, ключи должности (название должности с подразделением, без
 * ФИО) и id точки; «Направление», подразделение, владелец, записанный текстом, и название точки
 * — свободные тексты и остаются в состоянии страницы. Сценарий (спринт 39, ADR-29) — id
 * сохранённого сценария (`sc`) или id выбранных значений условий (`cond`) и «Скрыть неактивные»
 * (`hide`); названия условий, значений и сценариев в адрес не попадают. «Матрица RACI» (спринт 63,
 * ADR-49) — тот же адрес без параметров графа и сетки, но с участниками (`who`, `all`, спринт 64): в
 * них названия подразделений и должностей, без ФИО, — и видом строк (`rows`, `stage`, спринт 65).
 */

/** Раздел меню, который показывает страница процессной модели. */
export type ModelSection = 'model' | 'raci'

export interface ModelUrlState {
  /** `process` — номер процесса открытой карточки */
  process: string | null
  /** `sel` — номер выбранного процесса: узел схемы или строка списка «Не связаны» */
  sel: string | null
  /** `trace` — трассировка от выбранного узла (`to` | `from` | `both`); без `sel` не бывает */
  trace: TraceDirection | null
  /** `depth` — `1` (соседи) или `all` (вся цепочка); имеет смысл только с `trace` */
  depth: TraceDepth
  /**
   * `owner` — ключи должности владельца для подсветки: параметр повторяется по числу ключей
   * (строка органиграммы может объединять несколько строк оргструктуры); пусто — владельца нет;
   * при трассировке не задаётся
   */
  owner: string[]
  /**
   * `cp` — id контрольной точки для подсветки (только число, не название); при трассировке и
   * владельце не задаётся (подсветка одна)
   */
  cp: number | null
  /** `sc` — id применённого сохранённого сценария; с ним `cond` не задаётся */
  sc: number | null
  /**
   * `cond` — свой выбор: id значений условий через запятую. Неизвестные id и второе значение
   * того же условия страница убирает сама, когда справочник загружен.
   */
  cond: number[]
  /** `hide=1` — «Скрыть неактивные» */
  hide: boolean
  /**
   * `view` — `stages`: «Этапы и гейты» (спринт 58, ADR-47); нет или другое значение — граф. Прежнее
   * `raci` открывает раздел «Матрица RACI» (ADR-49)
   */
  view?: 'stages'
  /**
   * `gate` — id выбранного гейта (спринт 59): только в «Этапах и гейтах» — сетке или строках матрицы —
   * и без `sel`: выбран или процесс, или гейт
   */
  gate?: number
  /** `cut` — строки сетки (ADR-48), только в «Этапах и гейтах»; нет — страница допишет по настройке */
  cut?: GridCut
  /** `level` — «Раскрыть до»: в сетке по структуре и в матрице */
  level?: StructureLevel
  /** `pos` — ключ выбранной должности: там же, без `sel` и `gate` */
  pos?: string
  /**
   * `who` — участники матрицы (`participantIds`): параметр повторяется; нет — вся структура.
   * Неизвестные узлы страница убирает сама, когда структура загружена
   */
  who?: string[]
  /** `all=1` — и процессы, где у участников нет роли; без `who` не бывает */
  all?: true
  /** `rows` — строки матрицы по этапам или с гейтами; нет — процессы */
  rows?: Exclude<RowsMode, 'processes'>
  /**
   * `stage` — id одного этапа или `none` («Без этапа»); без `rows` не бывает. Этап, которого нет в
   * справочнике, страница убирает сама
   */
  stage?: number | 'none'
}

export const EMPTY_URL_STATE: ModelUrlState = {
  process: null,
  sel: null,
  trace: null,
  depth: 'all',
  owner: [],
  cp: null,
  sc: null,
  cond: [],
  hide: false,
}

const KEYS = [
  'process',
  'sel',
  'trace',
  'depth',
  'owner',
  'cp',
  'sc',
  'cond',
  'hide',
  'view',
  'gate',
  'cut',
  'level',
  'pos',
  'who',
  'all',
  'rows',
  'stage',
] as const

/**
 * Параметры прежних версий раздела: `focus` — уровень декомпозиции (спринт 37), убран в спринте 42
 * (ADR-31). Старая ссылка открывает схему без него: сборка адреса его удаляет.
 */
const LEGACY_KEYS = ['focus'] as const

const NUMBER_RE = /^\d+(?:\.\d+)*$/
/** Номер процесса не длиннее, чем бывает в перечне: длинная строка цифр — не номер. */
const NUMBER_MAX = 64
/** Ключ должности «департамент|блок|должность» — не длиннее трёх названий. */
const OWNER_MAX = 600
/** Ключей одной должности в адресе — не больше: каждый ключ — запрос карточки должности. */
const OWNER_KEYS_MAX = 32
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/

const numberOf = (raw: string | null): string | null =>
  raw !== null && raw.length <= NUMBER_MAX && NUMBER_RE.test(raw) ? raw : null

/** id точки — положительное целое без ведущих нулей, не длиннее 9 цифр. */
const ID_RE = /^[1-9]\d{0,8}$/
const idOf = (raw: string | null): number | null =>
  raw !== null && ID_RE.test(raw) ? Number(raw) : null

/** Значений условий в адресе — не больше: условий у контура немного, длинная строка — не выбор. */
const COND_MAX = 100

/** `cond`: id через запятую; испорченный список отбрасывается целиком, повторы — убираются. */
function condOf(raw: string | null): number[] {
  if (!raw) return []
  const parts = raw.split(',')
  if (parts.length > COND_MAX || !parts.every((p) => ID_RE.test(p))) return []
  return [...new Set(parts.map(Number))]
}

const TRACES: readonly TraceDirection[] = ['to', 'from', 'both']
const VIEWS = ['stages'] as const
const ROWS = ['stages', 'gates'] as const
const CUTS: readonly GridCut[] = ['owners', 'structure']
const LEVELS: readonly StructureLevel[] = ['block', 'direction', 'position']
const oneOf = <T extends string>(list: readonly T[], raw: string | null): T | undefined =>
  list.find((item) => item === raw)
const DEPTHS: Record<string, TraceDepth> = { '1': 'neighbours', all: 'all' }

/**
 * Строка — ключ должности «департамент|блок|должность»: не меньше двух разделителей и непустая
 * должность. Произвольный текст (в том числе `.` и `..`) ключом не считается: значение из
 * адреса уходит в путь запроса карточки должности.
 */
export function isPositionKey(raw: string): boolean {
  if (raw.length > OWNER_MAX || CONTROL_RE.test(raw)) return false
  const parts = raw.split('|')
  return parts.length >= 3 && parts[parts.length - 1].trim() !== ''
}

/**
 * Участник матрицы: «b:<блок>», «d:<блок>|<направление>» (id направления бывает пустым), «p:<ключ
 * должности>» — то же правило, что у выгрузки. Перенос строки и табуляция бывают в ключе должности.
 */
const WHO_MAX = 610
const WHO_RE = /^(?:b:.+|d:.+\|.*|p:.+)$/s
// eslint-disable-next-line no-control-regex
const WHO_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/
const isParticipant = (raw: string) =>
  raw.length <= WHO_MAX && WHO_RE.test(raw) && !WHO_CONTROL_RE.test(raw)

/** Ключи должности для адреса: у владельца, записанного текстом, ключа нет — в адрес он не идёт. */
export const ownerKeysOf = (owner: OwnerRef | null): string[] =>
  owner?.kind === 'position' ? [owner.key] : []

/**
 * Разбор адреса: неизвестные и испорченные значения отбрасываются. Трассировка без выбранного
 * узла отбрасывается; при трассировке `owner` и `cp` отбрасываются, при `owner` — `cp`
 * (подсветка одна); без `depth` — вся цепочка. `owner` — только строки в виде ключа должности
 * (`isPositionKey`), без повторов; `cp` — только id. Точки, которой нет в справочнике, страница
 * убирает из адреса сама, когда справочник загружен. Сценарий: `sc` — только id, при нём `cond`
 * отбрасывается; `hide` — только `1`. В матрице нет вида, подсветки, трассировки, разреза и «Скрыть
 * неактивные»: эти параметры отбрасываются; участники (`who`, `all`) и вид строк (`rows`, `stage`) —
 * только в ней, `gate` — при `rows=gates`.
 */
export function readModelUrl(
  params: Pick<URLSearchParams, 'get' | 'getAll'>,
  section: ModelSection = 'model',
): ModelUrlState {
  const raci = section === 'raci'
  const sel = numberOf(params.get('sel'))
  const direction = params.get('trace') as TraceDirection
  const trace = !raci && sel !== null && TRACES.includes(direction) ? direction : null
  const depth = trace ? DEPTHS[params.get('depth') ?? ''] : undefined
  const owner = raci
    ? []
    : [...new Set(params.getAll('owner').filter(isPositionKey))].slice(0, OWNER_KEYS_MAX)
  const sc = idOf(params.get('sc'))
  const view = raci ? undefined : oneOf(VIEWS, params.get('view'))
  const stages = view === 'stages'
  const rows = raci ? oneOf(ROWS, params.get('rows')) : undefined
  const stage = params.get('stage')
  const hasGates = stages || rows === 'gates'
  const gate = hasGates && sel === null ? (idOf(params.get('gate')) ?? undefined) : undefined
  const cut = stages ? oneOf(CUTS, params.get('cut')) : undefined
  /** столбцы матрицы и строки сетки — структура */
  const structure = raci || cut === 'structure'
  const pos = params.get('pos')
  const who = raci
    ? [...new Set(params.getAll('who').filter(isParticipant))].slice(0, PARTICIPANTS_MAX)
    : []
  return {
    process: numberOf(params.get('process')),
    sel,
    trace,
    depth: depth ?? EMPTY_URL_STATE.depth,
    owner: trace ? [] : owner,
    cp: raci || trace || owner.length > 0 ? null : idOf(params.get('cp')),
    sc,
    cond: sc === null ? condOf(params.get('cond')) : [],
    hide: !raci && params.get('hide') === '1',
    view,
    gate,
    cut,
    level: structure ? oneOf(LEVELS, params.get('level')) : undefined,
    pos:
      structure && sel === null && gate === undefined && pos && isPositionKey(pos)
        ? pos
        : undefined,
    who: who.length > 0 ? who : undefined,
    all: (who.length > 0 && params.get('all') === '1') || undefined,
    rows,
    stage: rows && (stage === 'none' ? stage : (idOf(stage) ?? undefined)),
  }
}

/**
 * Сборка адреса: параметры раздела заменяются, прежние (`LEGACY_KEYS`) удаляются, остальные
 * параметры `params` сохраняются.
 * Состояние проходит те же проверки, что и адрес (`readModelUrl`): недопустимое значение в
 * адрес не попадает, `depth` пишется только вместе с `trace`.
 */
export function writeModelUrl(
  params: URLSearchParams,
  state: ModelUrlState,
  section: ModelSection = 'model',
): URLSearchParams {
  const put = (target: URLSearchParams, s: ModelUrlState) => {
    const depth = s.trace ? (s.depth === 'neighbours' ? '1' : 'all') : null
    const values = {
      ...s,
      depth,
      cp: s.cp === null ? null : String(s.cp),
      sc: s.sc === null ? null : String(s.sc),
      cond: s.cond.length > 0 ? s.cond.join(',') : null,
      hide: s.hide ? '1' : null,
      gate: s.gate === undefined ? null : String(s.gate),
      all: s.all ? '1' : null,
      stage: s.stage === undefined ? null : String(s.stage),
    }
    for (const key of KEYS) {
      const value = values[key]
      if (Array.isArray(value)) {
        target.delete(key)
        for (const item of value) target.append(key, item)
      } else if (value) target.set(key, value)
      else target.delete(key)
    }
  }
  const raw = new URLSearchParams()
  put(raw, state)
  const next = new URLSearchParams(params)
  for (const key of LEGACY_KEYS) next.delete(key)
  put(next, readModelUrl(raw, section))
  return next
}
