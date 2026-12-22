import { Link } from 'react-router-dom'
import { Button, Card } from '../../components'
import type { Report } from '../../api/reference'
import { useContourPath } from '../contour/useContour'
import { rowsText } from '../legal/model'
import { RiskLinkingSummary } from './RiskLinkingSummary'
import styles from './Imports.module.css'

export interface ReconciliationReportProps {
  report: Report
  canEdit: boolean
  /** В контуре есть расчёт: новые должности в него не входят, пока их не включат */
  calcEnabled?: boolean
  onAssign: (key: string) => void
}

const positionLink = (key: string) => `/structure?position=${encodeURIComponent(key)}`

/** Строки с ошибками столбца «Матричное подчинение» — номера строк Excel, текст ячейки не выводится. */
const MATRIX_ERRORS = [
  { field: 'matrix_not_found', title: 'Не найдена должность' },
  { field: 'matrix_self', title: 'Ссылка на свою должность' },
  { field: 'matrix_conflicts', title: 'Разные значения у одной должности' },
  { field: 'matrix_ambiguous', title: 'Неоднозначно' },
] as const

export function ReconciliationReport({
  report,
  canEdit,
  calcEnabled = false,
  onAssign,
}: ReconciliationReportProps) {
  const path = useContourPath()
  const matrixErrors = MATRIX_ERRORS.filter(({ field }) => report[field].length > 0)
  return (
    <section aria-label="Отчёт сверки" className={styles.report}>
      <RiskLinkingSummary
        relink={report.risk_linking?.relink}
        assignments={report.risk_linking?.assignments}
      />
      <div className={styles.cards}>
        <Card>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>Новые</h3>
            <span className={styles.count}>{report.new.length}</span>
          </div>
          <p className={styles.cardHint}>
            Должности, которых не было в справочнике.
            {calcEnabled
              ? ' В расчёт они войдут, когда вы отметите у них «Участвует в расчёте»: в карточке должности или сразу у нескольких в «Функциональной структуре».'
              : ''}
          </p>
          {report.new.length === 0 ? (
            <p className={styles.empty}>Новых должностей нет</p>
          ) : (
            <ul className={styles.list}>
              {report.new.map((item) => (
                <li key={item.key} className={styles.item}>
                  <div className={styles.itemMain}>
                    <Link to={path(positionLink(item.key))}>{item.name}</Link>
                    <span className={styles.meta}>
                      {item.department} · факт {item.fact}
                    </span>
                  </div>
                  {canEdit ? (
                    <Button variant="secondary" onClick={() => onAssign(item.key)}>
                      Назначить драйвер
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>Исчезнувшие</h3>
            <span className={styles.count}>{report.missing.length}</span>
          </div>
          <p className={styles.cardHint}>Есть в справочнике, но отсутствуют в загрузке.</p>
          {report.missing.length === 0 ? (
            <p className={styles.empty}>Исчезнувших должностей нет</p>
          ) : (
            <ul className={styles.list}>
              {report.missing.map((item) => (
                <li key={item.key} className={styles.item}>
                  <div className={styles.itemMain}>
                    <Link to={path(positionLink(item.key))}>{item.name}</Link>
                    <span className={styles.meta}>был факт {item.fact_prev}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>Изменён факт</h3>
            <span className={styles.count}>{report.changed.length}</span>
          </div>
          <p className={styles.cardHint}>Без изменений: {report.unchanged}.</p>
          {report.changed.length === 0 ? (
            <p className={styles.empty}>Изменений факта нет</p>
          ) : (
            <ul className={styles.list}>
              {report.changed.map((item) => (
                <li key={item.key} className={styles.item}>
                  <div className={styles.itemMain}>
                    <Link to={path(positionLink(item.key))}>{item.name}</Link>
                    <span className={styles.meta}>
                      было {item.old} → стало {item.new}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {report.matrix_links > 0 || matrixErrors.length > 0 ? (
          <Card>
            <h3 className={styles.cardTitle}>Матричное подчинение</h3>
            <p className={styles.cardHint}>Связей: {report.matrix_links}</p>
            {matrixErrors.length > 0 ? (
              <ul className={styles.list}>
                {matrixErrors.map(({ field, title }) => (
                  <li key={field} className={styles.item}>
                    {title}: {rowsText(report[field])}
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>
        ) : null}
      </div>
      {report.invalid_emails > 0 ? (
        <p className={styles.note}>Некорректных адресов почты: {report.invalid_emails}</p>
      ) : null}
    </section>
  )
}
