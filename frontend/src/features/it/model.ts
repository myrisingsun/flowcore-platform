import type { ItAxis } from '../../api/it'

export const IT_TITLE = 'ИТ-зрелость'

/** «1С:ERP (3), СЭД (2)» — самые частые системы среди процессов оси. */
export const fmtTop = (axis: ItAxis) =>
  axis.systems_top.map((s) => `${s.name} (${s.count})`).join(', ')

export const coverage = (assessed: number, total: number) => `оценено ${assessed} из ${total}`

export function itPdfFileName(parent: string | null): string {
  return `ИТ-зрелость${parent ? `_${parent}` : ''}.pdf`
}
