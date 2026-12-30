import type { HTMLAttributes, ReactNode } from 'react'
import styles from './Chip.module.css'
import { cx } from './cx'
import { IconClose } from './icons'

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
  /** Метка включённой настройки: кнопка «×» снимает её (спринт 55) */
  onRemove?: () => void
  /** Подпись «×» для экранного диктора: что снимается */
  removeLabel?: string
  children: ReactNode
}

/** Статусная метка (чип) из дизайн-кода. */
export function Chip({
  tone = 'neutral',
  onRemove,
  removeLabel = 'Убрать',
  children,
  className,
  ...rest
}: ChipProps) {
  return (
    <span
      className={cx(
        styles.chip,
        tone !== 'neutral' && styles[tone],
        onRemove && styles.removable,
        className,
      )}
      {...rest}
    >
      {onRemove ? (
        <>
          <span className={styles.text}>{children}</span>
          <button
            type="button"
            className={styles.remove}
            aria-label={removeLabel}
            onClick={onRemove}
          >
            <IconClose />
          </button>
        </>
      ) : (
        children
      )}
    </span>
  )
}
