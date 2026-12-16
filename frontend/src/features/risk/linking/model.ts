import type {
  RiskAssignment,
  RiskFundType,
  RiskPositionRef,
  RiskVndStatus,
} from '../../../api/riskLinking'

/** Подсказка досопоставления (152-ФЗ): в сервисе рисков хранится должность, не человек. */
export const POSITION_HINT = 'Указывайте должность, а не ФИО'

/** Должность в ответах API: строка поиска, должность риска или кандидат досопоставления. */
export type PositionLike = Pick<
  RiskPositionRef,
  'key' | 'name' | 'department' | 'block' | 'subdivision' | 'in_structure' | 'assigned'
>

export const positionName = (p: Pick<RiskPositionRef, 'key' | 'name'>) => p.name ?? p.key

export const positionPlace = (p: Pick<RiskPositionRef, 'department' | 'block' | 'subdivision'>) =>
  [p.subdivision ?? p.department, p.block].filter(Boolean).join(' · ')

export const scoreRu = (value: number | null) =>
  value === null ? '—' : value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })

export const PROCESS_STATUS_LABELS = { linked: 'В перечне', gap: 'Разрыв' } as const

export const VND_STATUSES: RiskVndStatus[] = [
  'referenced',
  'to_develop',
  'draft',
  'approved',
  'archived',
]

export const VND_STATUS_LABELS: Record<RiskVndStatus, string> = {
  referenced: 'Упомянут в книге',
  to_develop: 'К разработке',
  draft: 'Проект',
  approved: 'Утверждён',
  archived: 'В архиве',
}

export const FUND_TYPE_LABELS: Record<RiskFundType, string> = {
  apartments: 'Апартаменты',
  mkd: 'МКД',
}

export const ASSIGNMENT_SOURCE_LABELS: Record<RiskAssignment['source'], string> = {
  org: 'Оргструктура',
  manual: 'Вручную',
}
