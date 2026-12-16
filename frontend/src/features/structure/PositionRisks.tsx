import { useQueries } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { errorText } from '../../api/reference'
import {
  fetchPositionRisks,
  RLK,
  type RiskPositionRisk,
  type RiskPositionRole,
} from '../../api/riskLinking'
import { Chip, ResponsiveTable } from '../../components'
import type { CardLayout, Column } from '../../components'
import { useContour } from '../contour/useContour'
import { zoneLabel, zoneTone } from '../risk/methodology/model'
import { mergeRisks } from './positionModel'
import styles from './Structure.module.css'

const ROLE_LABELS: Record<RiskPositionRole, string> = {
  owner: 'Владелец риска',
  control: 'Контроль',
  action: 'Ответственный за мероприятие',
}

const CARD: CardLayout<RiskPositionRisk> = { title: ['code', 'name'], summary: 'all' }

/** Таблица рисков должности; строка ведёт в карточку риска. */
export function PositionRisks({
  keys,
  onNavigate,
}: {
  keys: string[]
  /** Переход в карточку риска (закрыть окно должности) */
  onNavigate?: () => void
}) {
  const { path } = useContour()
  const results = useQueries({
    queries: keys.map((key) => ({
      queryKey: RLK.positionRisks(key),
      queryFn: () => fetchPositionRisks(key),
    })),
  })
  const error = results.find((r) => r.error)?.error
  if (error)
    return (
      <p role="alert" className={styles.error}>
        {errorText(error)}
      </p>
    )
  if (results.some((r) => r.isLoading))
    return (
      <p role="status" className={styles.meta}>
        Загрузка…
      </p>
    )
  const rows = mergeRisks(results.map((r) => r.data ?? []))

  const columns: Column<RiskPositionRisk>[] = [
    {
      key: 'code',
      header: 'Код',
      render: (r) => (
        <Link
          className={styles.link}
          to={path(`/risks/${r.code}`)}
          onClick={onNavigate}
          aria-label={`Риск ${r.code}: карточка`}
        >
          {r.code}
        </Link>
      ),
    },
    { key: 'name', header: 'Название', render: (r) => r.name },
    {
      key: 'zone',
      header: 'Зона',
      render: (r) =>
        r.zone ? <Chip tone={zoneTone(r.zone)}>{zoneLabel(r.zone)}</Chip> : <Chip>Нет оценки</Chip>,
    },
    {
      key: 'roles',
      header: 'Роль должности',
      render: (r) => (
        <span className={styles.chips}>
          {r.roles.map((role) => (
            <Chip key={role}>{ROLE_LABELS[role]}</Chip>
          ))}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Открытых мероприятий',
      numeric: true,
      render: (r) => r.actions_open,
    },
  ]

  return (
    <ResponsiveTable<RiskPositionRisk>
      label="Риски должности"
      columns={columns}
      rows={rows}
      rowKey={(r) => String(r.risk_id)}
      card={CARD}
      emptyText="Должность не указана ни в одном риске"
    />
  )
}
