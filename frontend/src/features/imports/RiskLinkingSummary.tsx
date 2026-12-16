import type { components } from '../../api/schema'
import { Card } from '../../components'
import styles from './Imports.module.css'

type S = components['schemas']

/**
 * Досопоставление рисков после загрузки книги в контур (S19). Сводку получают все роли (ADR-22);
 * в других контурах risk_linking = null — блока нет.
 */
export function RiskLinkingSummary({
  relink,
  assignments,
}: {
  relink: S['RiskRelinkOut'] | null | undefined
  assignments?: S['OrgAssignmentsSync'] | null
}) {
  if (!relink) return null
  const u = relink.unmatched
  const left = u.owners + u.controls + u.responders + u.processes + u.legal_entities
  return (
    <Card>
      <section aria-label="Увязка рисков">
        <h3 className={styles.cardTitle}>Увязка рисков</h3>
        {assignments ? (
          <p className={styles.meta}>
            Назначения: новых {assignments.opened}, закрыто {assignments.closed}, сохранено{' '}
            {assignments.kept}, вакансий {assignments.vacancies}.
          </p>
        ) : null}
        <p className={styles.meta}>
          Сопоставлено: владельцев {relink.owners}, контроля {relink.controls}, правил{' '}
          {relink.rules}, юрлиц {relink.legal_entities}. Осталось в отчёте досопоставления: {left}.
          {relink.process_gaps.length > 0
            ? ` Процессы-разрывы: ${relink.process_gaps.join(', ')}.`
            : ''}
        </p>
      </section>
    </Card>
  )
}
