import { Link } from 'react-router-dom'
import type { RiskAction, RiskActionStatus, RiskPlanGap } from '../../../api/riskActions'
import type { RiskPositionRef } from '../../../api/riskLinking'
import { Chip } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { positionName, positionPlace } from '../linking/model'
import { zoneLabel, zoneTone } from '../matrix/model'
import matrixStyles from '../matrix/Risk.module.css'
import { ACTION_STATUS_LABELS, ACTION_STATUS_TONES, isActionStatus, PLAN_GAP_LABELS } from './model'
import styles from './Actions.module.css'

export function ActionStatusChip({ status }: { status: RiskActionStatus }) {
  return <Chip tone={ACTION_STATUS_TONES[status]}>{ACTION_STATUS_LABELS[status]}</Chip>
}

/** Статус из краткого описания меры (строка кода): известный — чипом, иначе как есть. */
export function ActionStatusText({ status }: { status: string }) {
  return isActionStatus(status) ? <ActionStatusChip status={status} /> : <>{status}</>
}

/** Число переносов срока; с третьего (frequent_transfers) — подсветка. */
export function TransfersBadge({ count, frequent }: { count: number; frequent: boolean }) {
  if (!frequent) return <span>{count}</span>
  return (
    <span title="Частые переносы срока" aria-label={`Частые переносы: ${count}`}>
      <Chip tone="undefined">{count}</Chip>
    </span>
  )
}

/** Просрочка: «12 дн.» чипом ошибки; без просрочки — «—». */
export function OverdueMark({ overdue, days }: { overdue: boolean; days: number }) {
  if (!overdue) return <>—</>
  return <Chip tone="undefined">{`Просрочено: ${days} дн.`}</Chip>
}

/** Риски меры: код ссылкой и чип зоны (зона — текущая оценка риска). */
export function ActionRisks({ risks }: { risks: RiskAction['risks'] }) {
  const path = useContourPath()
  if (risks.length === 0) return <>—</>
  return (
    <span className={styles.riskList}>
      {risks.map((risk) => (
        <span key={risk.code} className={styles.riskItem}>
          <Link to={path(`/risks/${risk.code}`)}>{risk.code}</Link>
          {risk.zone_code ? (
            <Chip tone={zoneTone(risk.zone_code)}>{zoneLabel(risk.zone_code)}</Chip>
          ) : null}
        </span>
      ))}
    </span>
  )
}

/** Должность: «название · подразделение»; сотрудник не показывается (ADR-07). */
export function PositionText({ position }: { position: RiskPositionRef | null }) {
  if (!position) return <>—</>
  const place = positionPlace(position)
  return (
    <span className={matrixStyles.clamp}>
      {positionName(position)}
      {place ? <span className={styles.place}>{` · ${place}`}</span> : null}
    </span>
  )
}

/** Ответственный меры: должность; без неё — текст книги или «Не назначен». */
export function ResponsibleCell({ action }: { action: RiskAction }) {
  if (action.responsible_position) return <PositionText position={action.responsible_position} />
  if (action.responsible_text)
    return (
      <span className={matrixStyles.clamp} title="Текст книги, должность не сопоставлена">
        {action.responsible_text}
      </span>
    )
  return <Chip tone="undefined">Не назначен</Chip>
}

/** Флаг «Нет плана» (FR-A-04) с причинами. */
export function PlanGapChip({ gaps }: { gaps: RiskPlanGap[] }) {
  const text = gaps.map((gap) => PLAN_GAP_LABELS[gap]).join('; ')
  return (
    <span title={text} aria-label={`Нет плана: ${text}`}>
      <Chip tone="undefined">Нет плана</Chip>
    </span>
  )
}

/** Предупреждение «Нет плана» в карточке риска: что не выполнено по правилам зоны. */
export function PlanGapsWarning({ gaps }: { gaps: RiskPlanGap[] }) {
  return (
    <div className={styles.warning} role="note" aria-label="Нет плана">
      <strong>Нет плана мероприятий по правилам зоны:</strong>
      <ul>
        {gaps.map((gap) => (
          <li key={gap}>{PLAN_GAP_LABELS[gap]}</li>
        ))}
      </ul>
    </div>
  )
}
