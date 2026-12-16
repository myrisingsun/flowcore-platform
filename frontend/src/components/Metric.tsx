import type { ReactNode } from 'react'
import styles from './Metric.module.css'
import { cx } from './cx'

export interface MetricProps {
  label: string
  value: ReactNode
  /** Прирост или пояснение рядом со значением */
  delta?: ReactNode
  /** Приглушённое значение (пустое состояние) */
  muted?: boolean
}

export function Metric({ label, value, delta, muted }: MetricProps) {
  return (
    <div className={styles.metric}>
      <span className="label">{label}</span>
      <div className={styles.row}>
        <span className={cx(styles.value, muted && styles.muted)}>{value}</span>
        {delta ? <span className={styles.delta}>{delta}</span> : null}
      </div>
    </div>
  )
}
