import type { ControlPointKind } from '../../api/processModel'
import type { BandTone } from '../processes/layout'
import type { ModelGraph } from './graph'
import type { OwnerScope } from './highlight'
import type { ModelLayout } from './layout'
import type { TraceDepth, TraceDirection } from './trace'

/**
 * Подписи схемы процессной модели, общие для экрана и PDF (спринт 37, ADR-27): легенда, подсветка
 * словами. Чистые функции.
 */

/**
 * Цвет типа процесса в легенде: образец — узел в миниатюре (рамка и полоса слева цвета типа, как
 * у узла схемы), подпись — название типа.
 */
export interface LegendBand {
  tone: BandTone
  label: string
}

/**
 * Цвета типов (спринт 42, ADR-31): только типы, у процессов которых есть узлы на схеме, в порядке
 * `sort` типов.
 */
export function legendBands(graph: Pick<ModelGraph, 'tones' | 'nodes'>): LegendBand[] {
  const present = new Set(graph.nodes.map((n) => n.number.split('.')[0]))
  return graph.tones
    .filter((t) => present.has(t.number))
    .map(({ tone, title }) => ({ tone, label: title }))
}

/** Размер образца цвета типа (px): экран и PDF. */
export const TYPE_SAMPLE = { w: 20, h: 14 } as const

export type LegendSampleKind =
  | 'arrow'
  | 'count'
  | 'junction'
  | ControlPointKind
  /** маркер «⚠ N» неиспользуемых выходов (спринт 43) */
  | 'unused'
  /** сценарий (спринт 39): неактивный узел и стрелка; пояснение без рисунка */
  | 'inactive'
  | 'scenario-note'

export interface LegendSampleInfo {
  kind: LegendSampleKind
  w: number
  h: number
  label: string
}

/** Образцы легенды после цветов типов: размер рисунка образца (px) и подпись. */
export const LEGEND_SAMPLES: readonly LegendSampleInfo[] = [
  { kind: 'arrow', w: 34, h: 12, label: 'Передача результата получателю' },
  { kind: 'count', w: 34, h: 14, label: 'Число связей в стрелке' },
  { kind: 'junction', w: 26, h: 18, label: 'Ветвление стрелки (без точки — пересечение)' },
]

/** Образцы маркеров контрольных точек (спринт 38, ADR-28): по виду точки. */
export const MARKER_SAMPLES: readonly LegendSampleInfo[] = [
  { kind: 'milestone', w: 12, h: 12, label: 'Веха' },
  { kind: 'control', w: 12, h: 12, label: 'Контроль' },
  { kind: 'decision', w: 12, h: 12, label: 'Решение' },
]

/** Образец маркера «⚠ N» неиспользуемых выходов (спринт 43, ADR-33). */
export const UNUSED_SAMPLE: LegendSampleInfo = {
  kind: 'unused',
  w: 12,
  h: 12,
  label: 'Неиспользуемые выходы процесса (число)',
}

/** Образец неактивного по сценарию (спринт 39, ADR-29). */
export const INACTIVE_SAMPLE: LegendSampleInfo = {
  kind: 'inactive',
  w: 46,
  h: 14,
  label: 'Неактивно при выбранных условиях',
}

/** Пояснение к сценарию: без рисунка. */
export const SCENARIO_NOTE: LegendSampleInfo = {
  kind: 'scenario-note',
  w: 0,
  h: 0,
  label: 'Условие не выбрано — показаны все ветви',
}

/** Что легенде известно о сценарии: есть условия в справочнике, есть выбор. */
export interface LegendScenario {
  conditions: boolean
  selected: boolean
}

/**
 * Образцы легенды схемы: маркеры точек — когда они есть на схеме (переключатель «Контрольные
 * точки» включён и у узлов схемы есть точки); маркер «⚠ N» — когда на схеме есть узел с
 * неиспользуемыми выходами (спринт 43); образец неактивного — когда выбрано хотя бы одно
 * условие, пояснение «Условие не выбрано…» — когда в справочнике есть условия.
 */
export const legendSamples = (
  layout: Pick<ModelLayout, 'nodes'>,
  scenario: LegendScenario = { conditions: false, selected: false },
): LegendSampleInfo[] => [
  ...LEGEND_SAMPLES,
  ...(layout.nodes.some((n) => n.markers.length > 0) ? MARKER_SAMPLES : []),
  ...(layout.nodes.some((n) => n.unused !== null) ? [UNUSED_SAMPLE] : []),
  ...(scenario.selected ? [INACTIVE_SAMPLE] : []),
  ...(scenario.conditions ? [SCENARIO_NOTE] : []),
]

export const TRACE_DIRECTION_LABELS: Record<TraceDirection, string> = {
  to: 'К процессу',
  from: 'От процесса',
  both: 'В обе стороны',
}

export const TRACE_DEPTH_LABELS: Record<TraceDepth, string> = {
  neighbours: 'Соседи',
  all: 'Вся цепочка',
}

export const OWNER_SCOPE_LABELS: Record<OwnerScope, string> = {
  result: 'Отвечает за результат',
  all: 'Все процессы',
}

/**
 * Действующая подсветка для подписи (PDF): вид и значение. `label` — как в списке выбора: текст
 * владельца может содержать ФИО (ADR-12) — в имя файла и адрес страницы не идёт.
 */
export type HighlightInfo =
  | { kind: 'direction' | 'unit'; label: string }
  | { kind: 'owner'; label: string; scope: OwnerScope }
  /** `code` — код (или номер) узла, от которого идёт трассировка */
  | { kind: 'trace'; code: string; direction: TraceDirection; depth: TraceDepth }
  /** контрольная точка: название (свободный текст — в имя файла и адрес не идёт) */
  | { kind: 'point'; label: string }
  /** неиспользуемые выходы (спринт 43): без значения */
  | { kind: 'unused' }

const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)

/** Подсветка словами; null — подсветки нет. */
export function highlightText(info: HighlightInfo | null): string | null {
  if (!info) return null
  switch (info.kind) {
    case 'direction':
      return `Подсветка: направление — ${info.label}`
    case 'unit':
      return `Подсветка: подразделение — ${info.label}`
    case 'owner':
      return `Подсветка: владелец — ${info.label} (${lower(OWNER_SCOPE_LABELS[info.scope])})`
    case 'point':
      return `Подсветка: контрольная точка — ${info.label}`
    case 'unused':
      return 'Подсветка: неиспользуемые выходы'
    case 'trace':
      return `Трассировка: ${info.code} — ${lower(TRACE_DIRECTION_LABELS[info.direction])}, ${lower(TRACE_DEPTH_LABELS[info.depth])}`
  }
}

/** Метка подсветки в строке состояния (спринт 55): владелец — коротко, без вида подсветки. */
export function highlightChipText(info: HighlightInfo): string {
  if (info.kind === 'owner') return `Владелец: ${info.label}`
  return highlightText(info) ?? ''
}

/**
 * Сценарий для колонтитула PDF (спринт 39, ADR-29): сохранённый сценарий — по названию, свой
 * выбор — парами «Условие: значение». Свободные тексты: в имя файла и адрес не идут.
 */
export type ScenarioInfo =
  | { kind: 'saved'; name: string; hidden: boolean }
  /** `pairs` — «Генподряд: собственный; Паркинг: есть» */
  | { kind: 'own'; pairs: string; hidden: boolean }

/** Сценарий словами; null — выбора нет. */
export function scenarioText(info: ScenarioInfo | null): string | null {
  if (!info) return null
  const hidden = info.hidden ? ' · неактивные скрыты' : ''
  return info.kind === 'saved'
    ? `Сценарий: ${info.name}${hidden}`
    : `Выбор условий: ${info.pairs}${hidden}`
}
