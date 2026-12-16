import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { ApiError } from '../../api/client'
import { fetchLegalByManagement, LK } from '../../api/legal'
import {
  fetchSubordination,
  OK,
  type OrgPositionRef,
  type OrgSubordination,
} from '../../api/orgchart'
import { errorText } from '../../api/reference'
import { singleLabel } from '../jobs/model'
import { formatRate } from '../legal/model'
import styles from './Structure.module.css'

/** «Должность (департамент · блок)»; блока может не быть. */
function refLabel(ref: OrgPositionRef): string {
  const place = [ref.department, ref.block].filter(Boolean).join(' · ')
  return place ? `${ref.position} (${place})` : ref.position
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className={styles.subRow}>
      <dt className={styles.subTerm}>{term}</dt>
      <dd className={styles.subValue}>{children}</dd>
    </div>
  )
}

function Items({ items }: { items: string[] }) {
  if (items.length === 0) return <>нет</>
  return (
    <ul className={styles.subItems}>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  )
}

function adminText({ admin, admin_rule }: OrgSubordination): string {
  if (!admin) return 'Акционер / руководство'
  return admin_rule === 'structure' ? `${refLabel(admin)} — по структуре` : refLabel(admin)
}

/** Юридические должности, связанные с этой управленческой (ADR-19); любая роль (ADR-22). */
function LegalRow({ keys }: { keys: string[] }) {
  const legal = useQuery({
    queryKey: LK.byManagement(keys),
    queryFn: () => fetchLegalByManagement(keys),
  })
  let value: ReactNode
  if (legal.error) value = <span className={styles.error}>{errorText(legal.error)}</span>
  else if (!legal.data) value = 'Загрузка…'
  else if (legal.data.length === 0) value = 'Нет юридических должностей'
  else
    value = (
      <Items items={legal.data.map((p) => `${singleLabel(p)} · ставки: ${formatRate(p.rate)}`)} />
    )
  return <Row term="Юридическое:">{value}</Row>
}

/**
 * Раздел «Подчинение» окна должности: административное, матричное, кто подчинён матрично и
 * юридические должности. Один запрос на все ключи слитой должности; ФИО нет, должности —
 * текстом, без вложенных окон.
 */
export function PositionSubordination({ keys }: { keys: string[] }) {
  const sub = useQuery({
    queryKey: OK.subordination(keys),
    queryFn: () => fetchSubordination(keys),
  })

  let rows: ReactNode
  if (sub.error instanceof ApiError && sub.error.status === 404)
    rows = <p className={styles.meta}>Должности нет в текущей оргструктуре</p>
  else if (sub.error)
    rows = (
      <p role="alert" className={styles.error}>
        {errorText(sub.error)}
      </p>
    )
  else if (!sub.data) rows = <p className={styles.meta}>Загрузка…</p>
  else
    rows = (
      <dl className={styles.subRows}>
        <Row term="Административное:">{adminText(sub.data)}</Row>
        <Row term="Матричное:">
          <Items items={sub.data.matrix.map(refLabel)} />
        </Row>
        <Row term="Матрично подчинены:">
          <Items items={sub.data.matrix_subordinates.map(refLabel)} />
        </Row>
        <LegalRow keys={keys} />
      </dl>
    )

  return (
    <section aria-label="Подчинение" className={styles.subordination}>
      <span className="label">Подчинение</span>
      {rows}
    </section>
  )
}
