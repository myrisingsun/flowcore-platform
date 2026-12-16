import type { ControlPoint, Flow, Output, ProcessPoint } from '../../../api/processModel'
import type { ProcessNode } from '../../../api/processes'
import { displayCode, flowNameText } from '../../processes/model'
import { conditionsText, type ConditionLookup } from '../conditions'
import { compareNumbers, outputItems } from '../graph'
import { KIND_LABELS } from '../points'
import type { Activity } from '../scenario'

/**
 * Приложения PDF процессной модели (спринт 40, ADR-30): строки таблиц «Входы и выходы» и
 * «Контрольные точки» — тексты, которые уже видны в разделе (панели, карточка процесса,
 * ADR-25, ADR-28, ADR-29). Названия, внешние стороны, примечания и ответственные могут
 * содержать ФИО: только в PDF, не в имени файла, адресе страницы и консоли. Чистые функции.
 *
 * Охват — вся модель контура: все связи и привязки (схема одна, уровней декомпозиции нет — ADR-31).
 * При выбранном сценарии с «Скрыть неактивные» неактивных строк нет, без него — строка с пометкой
 * «неактивна» и приглушена.
 *
 * Спринт 43 (ADR-33): выход без передач — строка «Входы и выходы» с получателем «не используется».
 */

export interface AppendixColumn {
  title: string
  /** доля ширины таблицы */
  share: number
}

export interface AppendixRow {
  cells: string[]
  /** неактивна при выбранных условиях — приглушённый текст */
  muted: boolean
}

export interface AppendixTable {
  title: string
  columns: AppendixColumn[]
  rows: AppendixRow[]
  /** текст листа без строк */
  empty: string
}

export interface AppendixInput {
  processes: ReadonlyMap<string, ProcessNode>
  flows: readonly Flow[]
  /** выходы процессов (спринт 43): выходы без передач — строками «не используется» */
  outputs: readonly Output[]
  points: readonly ControlPoint[]
  links: readonly ProcessPoint[]
  conditions: ConditionLookup
  /** активность при выбранных условиях; null — выбора нет */
  activity: Activity | null
  /** «Скрыть неактивные» */
  hide: boolean
}

export const FLOW_COLUMNS: AppendixColumn[] = [
  { title: 'Источник', share: 0.2 },
  { title: 'Выход', share: 0.2 },
  { title: 'Получатель', share: 0.2 },
  { title: 'Запускает', share: 0.08 },
  { title: 'Условия', share: 0.14 },
  { title: 'Примечание', share: 0.18 },
]

export const POINT_COLUMNS: AppendixColumn[] = [
  { title: 'Точка', share: 0.22 },
  { title: 'Вид', share: 0.08 },
  { title: 'Процесс', share: 0.22 },
  { title: 'Ответственный', share: 0.24 },
  { title: 'Примечание', share: 0.24 },
]

const DASH = '—'
const INACTIVE_FLOW = 'неактивна при выбранных условиях'
const INACTIVE_PROCESS = 'неактивен при выбранных условиях'
/** Получатель выхода без передач (спринт 43). */
export const UNUSED_RECIPIENT = 'не используется'

/** Процесс словами: «код — название»; удалён — «Процесс N удалён». */
function processText(
  processes: ReadonlyMap<string, ProcessNode>,
  number: string,
  missing: boolean,
): string {
  const p = processes.get(number)
  if (missing || !p) return `Процесс ${number} удалён`
  return `${displayCode(p)} — ${p.name}`
}

/** Сторона связи: процесс, внешняя сторона или «не указан». */
function sideText(
  processes: ReadonlyMap<string, ProcessNode>,
  number: string | null,
  text: string | null,
  missing: boolean,
  none: string,
): string {
  if (number) return processText(processes, number, missing)
  const external = text?.trim()
  return external ? `${external} (внешняя сторона)` : none
}

export function flowsAppendix(input: AppendixInput): AppendixTable {
  const { processes, activity, hide } = input
  const rows = [...input.flows]
    .filter((f) => !(hide && activity?.inactiveFlows.has(f.id)))
    .sort((a, b) => a.sort - b.sort || a.id - b.id)
    .map((f): AppendixRow => {
      const muted = !!activity?.inactiveFlows.has(f.id)
      const conditions = conditionsText(f.condition_value_ids ?? [], input.conditions)
      return {
        muted,
        cells: [
          sideText(processes, f.source_number, f.source_text, f.source_missing, 'не указан'),
          flowNameText(f.name),
          sideText(processes, f.target_number, f.target_text, f.target_missing, 'не указан'),
          f.is_trigger ? 'Да' : DASH,
          [conditions, muted ? INACTIVE_FLOW : null].filter(Boolean).join(' · ') || DASH,
          f.note?.trim() || DASH,
        ],
      }
    })
  // выходы без передач — после связей, по номеру процесса и порядку выходов; процесс неактивен —
  // как у контрольных точек: с пометкой у процесса или без строки при «Скрыть неактивные»
  const unused = [...outputItems(input.outputs, input.flows)]
    .sort((a, b) => compareNumbers(a[0], b[0]))
    .flatMap(([number, items]) => {
      const muted = !!activity?.inactiveProcesses.has(number)
      if (hide && muted) return []
      // процесса нет в перечне — «Процесс N удалён»
      const source = processText(processes, number, false) + (muted ? ` · ${INACTIVE_PROCESS}` : '')
      return items
        .filter((o) => !o.used)
        .map((o): AppendixRow => ({
          muted,
          cells: [source, o.name, UNUSED_RECIPIENT, DASH, DASH, DASH],
        }))
    })
  return {
    title: 'Входы и выходы',
    columns: FLOW_COLUMNS,
    rows: [...rows, ...unused],
    empty: 'Связей нет',
  }
}

/** Ответственный за точку: «должность — ФИО» или «Владелец процесса: …». */
function responsible(link: ProcessPoint, process: ProcessNode | undefined): string {
  if (link.responsible_key)
    return link.responsible_text ?? link.responsible ?? 'должности нет в оргструктуре'
  return `Владелец процесса: ${process?.owner?.trim() || 'не указан'}`
}

export function pointsAppendix(input: AppendixInput): AppendixTable {
  const { processes, activity, hide } = input
  const order = new Map(
    [...input.points].sort((a, b) => a.sort - b.sort || a.id - b.id).map((p, i) => [p.id, i]),
  )
  const byId = new Map(input.points.map((p) => [p.id, p]))
  const rows = input.links
    .filter((l) => byId.has(l.control_point_id))
    .filter((l) => !(hide && activity?.inactiveProcesses.has(l.process_number)))
    .sort(
      (a, b) =>
        (order.get(a.control_point_id) ?? 0) - (order.get(b.control_point_id) ?? 0) ||
        compareNumbers(a.process_number, b.process_number) ||
        a.sort - b.sort ||
        a.id - b.id,
    )
    .map((l): AppendixRow => {
      const point = byId.get(l.control_point_id) as ControlPoint
      const process = l.process_missing ? undefined : processes.get(l.process_number)
      const muted = !!activity?.inactiveProcesses.has(l.process_number)
      return {
        muted,
        cells: [
          point.name,
          KIND_LABELS[point.kind],
          processText(processes, l.process_number, l.process_missing) +
            (muted ? ` · ${INACTIVE_PROCESS}` : ''),
          responsible(l, process),
          l.note?.trim() || DASH,
        ],
      }
    })
  return {
    title: 'Контрольные точки',
    columns: POINT_COLUMNS,
    rows,
    empty: 'Контрольных точек нет',
  }
}
