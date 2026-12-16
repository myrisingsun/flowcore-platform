import type { HTMLAttributes, ReactNode } from 'react'
import styles from './Chip.module.css'
import { cx } from './cx'

export interface ChipProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /**
   * zone_* — только индикация зон ИТ-зрелости, risk_* — только зон риска, maturity_* — только
   * зон зрелости процессов (docs/design/README.md)
   */
  tone?:
    | 'neutral'
    | 'fixed'
    | 'input'
    | 'from_fact'
    | 'undefined'
    | 'zone_low'
    | 'zone_ok'
    | 'zone_high'
    | 'risk_green'
    | 'risk_yellow'
    | 'risk_orange'
    | 'risk_red'
    | 'maturity_low'
    | 'maturity_mid'
    | 'maturity_high'
  children: ReactNode
}

/** Статусная метка (чип) из дизайн-кода. */
export function Chip({ tone = 'neutral', children, className, ...rest }: ChipProps) {
  return (
    <span className={cx(styles.chip, tone !== 'neutral' && styles[tone], className)} {...rest}>
      {children}
    </span>
  )
}
