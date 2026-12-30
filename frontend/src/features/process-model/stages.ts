import type { Stage } from '../../api/processModel'

/**
 * Этапы проекта (спринт 56, ADR-45): справочник по id, интервалы процесса словами и номерами,
 * проверка интервалов до сохранения. Чистые функции. Части ответа модели сервер читает разными
 * запросами: этапа интервала или гейта может не быть в `stages` — такой интервал пропускается.
 */

export type StageLookup = ReadonlyMap<number, Stage>

export const stageLookup = (stages: readonly Stage[]): StageLookup =>
  new Map(stages.map((s) => [s.id, s]))

/** Интервал процесса «с этапа — по этап» включительно. */
export interface Interval {
  from_stage_id: number
  to_stage_id: number
}

/** Интервал с этапами справочника; `index` из `total` — номер повтора. */
export interface Span {
  from: Stage
  to: Stage
  index: number
  total: number
}

/** Интервалы по порядку начала; с неизвестным этапом — пропускаются. */
export function spansOf(intervals: readonly Interval[], stages: StageLookup): Span[] {
  return intervals
    .flatMap((i) => {
      const from = stages.get(i.from_stage_id)
      const to = stages.get(i.to_stage_id)
      return from && to ? [{ from, to }] : []
    })
    .sort((a, b) => a.from.number - b.from.number)
    .map((span, i, all) => ({ ...span, index: i + 1, total: all.length }))
}

/** «Проект — Стройка»; интервал из одного этапа — «Проект». */
export const spanText = ({ from, to }: Pick<Span, 'from' | 'to'>): string =>
  from.id === to.id ? from.name : `${from.name} — ${to.name}`

/** «этапы 3–5», «этап 3»; у повторов — « · 1 из 2». */
export const spanNote = ({ from, to, index, total }: Span): string =>
  `${from.id === to.id ? `этап ${from.number}` : `этапы ${from.number}–${to.number}`}${
    total > 1 ? ` · ${index} из ${total}` : ''
  }`

/** Строка правки: id этапов из списков; пусто — не выбран. */
export interface IntervalRow {
  from: string
  to: string
}

export interface IntervalErrors {
  from?: string
  to?: string
}

/**
 * Ошибки строк правки: конец раньше начала и пересечение — сразу, незаполненные списки — только с
 * `complete` (при сохранении). Пересечение отмечается у более поздней строки списка.
 */
export function intervalErrors(
  rows: readonly IntervalRow[],
  stages: StageLookup,
  complete = false,
): IntervalErrors[] {
  const spans = rows.map((row) => ({
    from: stages.get(Number(row.from))?.number,
    to: stages.get(Number(row.to))?.number,
  }))
  const valid = (s: (typeof spans)[number]): s is { from: number; to: number } =>
    s.from !== undefined && s.to !== undefined && s.from <= s.to
  return spans.map((span, i) => {
    const errors: IntervalErrors = {}
    if (complete && span.from === undefined) errors.from = 'Выберите этап'
    if (complete && span.to === undefined) errors.to = 'Выберите этап'
    if (span.from !== undefined && span.to !== undefined && span.from > span.to)
      errors.to = 'Конец раньше начала'
    if (valid(span)) {
      const other = spans.findIndex(
        (s, j) => j < i && valid(s) && s.from <= span.to && span.from <= s.to,
      )
      if (other >= 0) errors.from = `Пересекается с повтором ${other + 1}`
    }
    return errors
  })
}

export const hasIntervalErrors = (errors: readonly IntervalErrors[]): boolean =>
  errors.some((e) => e.from !== undefined || e.to !== undefined)

/** Тот же набор интервалов без учёта порядка строк. */
export function sameIntervals(a: readonly IntervalRow[], b: readonly IntervalRow[]): boolean {
  const key = (rows: readonly IntervalRow[]) =>
    rows
      .map((r) => `${r.from}-${r.to}`)
      .sort()
      .join(',')
  return key(a) === key(b)
}

/** Строки правки из этапов процесса. */
export const intervalRows = (intervals: readonly Interval[] | undefined): IntervalRow[] =>
  (intervals ?? []).map((i) => ({ from: String(i.from_stage_id), to: String(i.to_stage_id) }))
