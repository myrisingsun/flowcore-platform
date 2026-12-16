import { fmtDate, fmtDelta, fmtFteDelta, fmtUnits } from '../requests/format'
import { fmtAvg } from '../maturity/levels'
import { percentRu } from '../risk/actions/model'

export { fmtDate, fmtDelta, fmtFteDelta, fmtAvg }

/** Целое с разделителем разрядов (count-up даёт дробные промежуточные значения). */
export const fmtInt = (value: number) => fmtUnits(Math.round(value))

/** Доля 0..1 → «87 %» (как в реестре исполнения). */
export const fmtShare = (value: number) => percentRu(value)

/** Дата и время формирования сводки: «20.10.2026, 14:05». */
export function fmtDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Склонение: plural(5, ['запрос', 'запроса', 'запросов']) → «запросов». */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return forms[0]
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1]
  return forms[2]
}
