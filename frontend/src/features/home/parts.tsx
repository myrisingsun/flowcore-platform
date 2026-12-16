import { useId, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cx } from '../../components/cx'
import { useCountUp } from './motion'
import { useSortableBlock } from './sortableItem'
import styles from './Home.module.css'

export type CardTone = 'white' | 'dark' | 'accent'

/**
 * Блок главной. Вся карточка — переход в раздел: ссылка заголовка растянута на карточку
 * (::after), внутренние ссылки (зоны, ячейки, строки списка) лежат поверх неё. Внутри
 * `SortableBlock` в шапке — ручка перестановки (тоже поверх ссылки).
 */
export function HomeCard({
  title,
  icon,
  to,
  label,
  wide,
  tone = 'white',
  children,
}: {
  title: string
  icon: ReactNode
  /** Полный адрес раздела в контуре */
  to: string
  /** aria-label перехода: что откроется */
  label: string
  /** Шире (две колонки) на сетке от двух колонок */
  wide?: boolean
  tone?: CardTone
  children: ReactNode
}) {
  const titleId = useId()
  const sortable = useSortableBlock()
  return (
    <article
      ref={sortable?.attach}
      style={sortable?.style}
      className={cx(
        styles.card,
        styles[tone],
        wide && styles.wide,
        sortable?.dragging && styles.placeholder,
        sortable?.overlay && styles.overlayCard,
      )}
      aria-labelledby={titleId}
      data-testid="home-card"
    >
      <header className={styles.cardHead}>
        <span className={styles.cardIcon}>{icon}</span>
        <h4 className={styles.cardTitle}>
          <Link to={to} className={styles.cardLink} aria-label={label}>
            <span id={titleId}>{title}</span>
          </Link>
        </h4>
        <span className={styles.cardArrow} aria-hidden="true">
          →
        </span>
        {sortable?.handle}
      </header>
      <div className={styles.cardBody}>{children}</div>
    </article>
  )
}

/** Ключевое число блока: подпись-метка и крупное значение с count-up. */
export function KeyNumber({
  label,
  value,
  format,
  hint,
  size = 'metric',
}: {
  label: string
  value: number | null
  format: (value: number) => string
  hint?: ReactNode
  size?: 'metric' | 'display'
}) {
  return (
    <div className={styles.key}>
      <span className={cx('label', styles.keyLabel)}>{label}</span>
      <div className={styles.keyRow}>
        {value === null ? (
          <span className={cx(styles[size], styles.muted)}>—</span>
        ) : (
          <Num value={value} format={format} className={styles[size]} />
        )}
        {hint ? <span className={styles.keyHint}>{hint}</span> : null}
      </div>
    </div>
  )
}

/** Второстепенный показатель: число и подпись; со ссылкой — переход в раздел с фильтром. */
export function Stat({
  label,
  value,
  format,
  to,
  linkLabel,
  alert,
  animate = true,
}: {
  label: string
  value: number | null
  format: (value: number) => string
  to?: string
  linkLabel?: string
  /** Число требует внимания (просрочки и т. п.) — выделяется, если больше нуля */
  alert?: boolean
  /** false — без count-up */
  animate?: boolean
}) {
  const body = (
    <>
      {value === null ? (
        <span className={cx(styles.statValue, styles.muted)}>—</span>
      ) : (
        <Num
          animate={animate}
          value={value}
          format={format}
          className={cx(styles.statValue, alert && value > 0 && styles.statAlert)}
        />
      )}
      <span className={styles.statLabel}>{label}</span>
    </>
  )
  if (!to) return <div className={styles.stat}>{body}</div>
  return (
    <Link to={to} className={cx(styles.stat, styles.inner)} aria-label={linkLabel}>
      {body}
    </Link>
  )
}

export interface BarSegment {
  key: string
  value: number
  /** Класс цвета из Home.module.css: risk_green … zone_low … none, fill */
  tone: string
  label: string
}

/** Полоса долей (зоны риска / зрелости, доля в срок): анимированное заполнение слева. */
export function Bar({ segments, label }: { segments: BarSegment[]; label: string }) {
  const total = segments.reduce((sum, item) => sum + item.value, 0)
  return (
    <div className={styles.bar} role="img" aria-label={label}>
      <div className={styles.barFill}>
        {total > 0
          ? segments
              .filter((item) => item.value > 0)
              .map((item) => (
                <span
                  key={item.key}
                  className={cx(styles.segment, styles[item.tone])}
                  style={{ flexGrow: item.value }}
                  title={`${item.label}: ${item.value}`}
                />
              ))
          : null}
      </div>
    </div>
  )
}

/** Строка-переход внутри карточки (последние запросы, заседания и т. п.). */
export function InnerLink({
  to,
  label,
  className,
  children,
}: {
  to: string
  label?: string
  className?: string
  children: ReactNode
}) {
  return (
    <Link to={to} className={cx(styles.inner, className)} aria-label={label}>
      {children}
    </Link>
  )
}

/**
 * Число с count-up. Дикторам и поиску — сразу итоговое значение (скрытый текст),
 * анимируемые цифры — aria-hidden.
 */
export function Num({
  value,
  format,
  className,
  animate = true,
}: {
  value: number
  format: (value: number) => string
  className?: string
  /** false — без count-up (дельты со знаком: промежуточные «+0» не показываем) */
  animate?: boolean
}) {
  const current = useCountUp(value, animate)
  const final = format(value)
  if (current === value) return <span className={className}>{final}</span>
  return (
    <span className={className}>
      <span className="visually-hidden">{final}</span>
      <span aria-hidden="true">{format(current)}</span>
    </span>
  )
}
