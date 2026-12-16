import { useQuery } from '@tanstack/react-query'
import { fetchMaturityLevels, MK } from '../../api/maturity'

/** Верх шкалы зрелости (CMMI 0–5). */
export const MAX_LEVEL = 5

/** Подсказки к уровням в форме оценки (названия уровней приходят с сервера). */
export const LEVEL_HINTS: Record<number, string> = {
  0: 'Процесс не выполняется.',
  1: 'Выполняется стихийно, результат зависит от конкретных исполнителей.',
  2: 'Выполняется повторяемо по сложившейся практике, но не описан.',
  3: 'Процесс описан и регламентирован, выполняется единообразно.',
  4: 'Процесс измеряется метриками и управляется по ним.',
  5: 'Процесс непрерывно улучшается на основе метрик и анализа.',
}

const avgFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })

/** Средний уровень: до двух знаков, запятая; null — «—». */
export const fmtAvg = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : avgFormat.format(Number(value))

/** Дата и время оценки: ДД.ММ.ГГГГ ЧЧ:ММ. */
export function fmtAssessedAt(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(iso)
  if (!m) return iso
  return `${m[3]}.${m[2]}.${m[1]}${m[4] ? ` ${m[4]}:${m[5]}` : ''}`
}

/** Справочник уровней (0–5 с названиями): уровень → название. */
export function useMaturityLevels() {
  const query = useQuery({
    queryKey: MK.levels,
    queryFn: fetchMaturityLevels,
    staleTime: Infinity,
  })
  const names = new Map((query.data ?? []).map((item) => [item.level, item.name]))
  return { levels: query.data ?? [], names, isLoading: query.isLoading }
}
