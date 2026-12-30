import type { PositionControlPoint, PositionProcess, ProcessRole } from '../../api/reference'
import type { RiskPositionRisk, RiskPositionRole } from '../../api/riskLinking'
import { useContour } from '../contour/useContour'
import { ZONE_ORDER } from '../risk/methodology/model'

/**
 * Что открыть в окне должности: ключи должности (строка органиграммы может объединять
 * несколько строк оргструктуры — тогда данные объединяются), название и место для заголовка,
 * пока карточка не загружена. ФИО сюда не передаются.
 */
export interface PositionTarget {
  keys: string[]
  name?: string
  /** «Департамент · блок» */
  place?: string
}

const PROCESS_ROLE_ORDER: ProcessRole[] = [
  'process_owner',
  'process_executor',
  'process_participant',
  'process_informed',
  'process_manager',
  'process_methodologist',
  'owner',
  'participant',
]

/** Процессы нескольких ключей должности: одна строка на процесс, роли без повторов. */
export function mergeProcesses(lists: PositionProcess[][]): PositionProcess[] {
  const byNumber = new Map<string, PositionProcess>()
  for (const list of lists)
    for (const p of list) {
      const seen = byNumber.get(p.number)
      if (!seen) byNumber.set(p.number, { ...p, roles: [...p.roles] })
      else {
        seen.roles = PROCESS_ROLE_ORDER.filter((r) => seen.roles.includes(r) || p.roles.includes(r))
        seen.name ??= p.name
        seen.map_code ??= p.map_code
      }
    }
  return [...byNumber.values()].sort((a, b) =>
    a.number.localeCompare(b.number, 'ru', { numeric: true }),
  )
}

const byNumber = (a: string, b: string) => a.localeCompare(b, 'ru', { numeric: true })

/**
 * Контрольные точки нескольких ключей должности (спринт 38, ADR-28): одна строка на привязку
 * (номер процесса и точка); привязка, где должность и ответственная, и владелец, — как
 * ответственная. Порядок — по номеру процесса, внутри — как в ответе первого ключа.
 */
export function mergeControlPoints(lists: PositionControlPoint[][]): PositionControlPoint[] {
  const byLink = new Map<string, PositionControlPoint>()
  for (const list of lists)
    for (const item of list) {
      const id = `${item.process_number}\n${item.control_point_id}`
      const seen = byLink.get(id)
      if (!seen) byLink.set(id, { ...item })
      else {
        if (item.via === 'responsible') seen.via = 'responsible'
        seen.process_name ??= item.process_name
        seen.map_code ??= item.map_code
      }
    }
  // сортировка устойчива: внутри процесса — порядок привязок из ответа
  return [...byLink.values()].sort((a, b) => byNumber(a.process_number, b.process_number))
}

const RISK_ROLE_ORDER: RiskPositionRole[] = ['owner', 'control', 'action']

/** Риски должности видны в контуре модуля рисков любой роли, гостю — для чтения (ADR-22). */
export function usePositionRisksVisible(): boolean {
  return useContour().riskEnabled
}

const zoneRank = (zone: string | null) => (ZONE_ORDER as string[]).indexOf(zone ?? '')

/** Объединение рисков по ключам должности: один риск — одна строка, роли без повторов. */
export function mergeRisks(lists: RiskPositionRisk[][]): RiskPositionRisk[] {
  const byId = new Map<number, RiskPositionRisk>()
  for (const list of lists)
    for (const risk of list) {
      const seen = byId.get(risk.risk_id)
      if (!seen) byId.set(risk.risk_id, { ...risk, roles: [...risk.roles] })
      else
        seen.roles = RISK_ROLE_ORDER.filter((r) => seen.roles.includes(r) || risk.roles.includes(r))
    }
  // как в API: сначала более опасная зона, затем код по возрастанию
  return [...byId.values()].sort(
    (a, b) =>
      zoneRank(b.zone) - zoneRank(a.zone) || a.code.localeCompare(b.code, 'ru', { numeric: true }),
  )
}
