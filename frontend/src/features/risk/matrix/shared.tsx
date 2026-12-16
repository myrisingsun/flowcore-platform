import type { ReactNode } from 'react'
import { errorText } from '../../../api/reference'
import { Card, Chip } from '../../../components'
import { useContour } from '../../contour/useContour'
import { flagLabel, zoneLabel, zoneTone } from './model'
import styles from './Risk.module.css'

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={styles.headRow}>
      <div className={styles.head}>
        <span className="label">Риски</span>
        <h2 className={styles.title}>{title}</h2>
      </div>
      {children ? <div className={styles.headActions}>{children}</div> : null}
    </div>
  )
}

/**
 * Раздел матрицы рисков: контуры модуля (S17, ADR-09, ADR-39). Гость читает, администратор и
 * пользователь — и меняют (ADR-22). Вне контура — сообщение и ни одного запроса к модулю.
 */
export function RiskGate({ title, children }: { title: string; children: ReactNode }) {
  const { riskEnabled } = useContour()
  if (riskEnabled) return children
  return (
    <div className={styles.page}>
      <PageHead title={title} />
      <Card>
        <p className={styles.text} role="status">
          Модуль рисков недоступен в этом контуре
        </p>
      </Card>
    </div>
  )
}

export function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null
  return (
    <p role="alert" className={styles.error}>
      {errorText(error)}
    </p>
  )
}

export function Loading({ text = 'Загрузка…' }: { text?: string }) {
  return (
    <p className={styles.meta} role="status">
      {text}
    </p>
  )
}

/** Чип зоны риска: «B4 · Оранжевая»; без оценки — «Нет оценки». */
export function ZoneChip({
  code,
  zone,
}: {
  code: string | null | undefined
  zone: string | null | undefined
}) {
  if (!code) return <Chip>Нет оценки</Chip>
  return <Chip tone={zoneTone(zone)}>{`${code} · ${zoneLabel(zone)}`}</Chip>
}

/** Значок пометок качества (FR-R-07): число и типы в подсказке. */
export function FlagsBadge({ count, kinds }: { count: number; kinds: string[] }) {
  if (count === 0) return null
  return (
    <span title={kinds.map(flagLabel).join(', ')} aria-label={`Пометок качества: ${count}`}>
      <Chip tone="undefined">{`Флаги: ${count}`}</Chip>
    </span>
  )
}
