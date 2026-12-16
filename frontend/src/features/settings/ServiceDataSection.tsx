import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { ContourCode } from '../../api/contour'
import { DK, fetchDataState, type DataContour, type DataResetIn } from '../../api/serviceData'
import { Button, Card, Metric } from '../../components'
import { ResetDataDialog } from './ResetDataDialog'
import styles from './Settings.module.css'
import { useServiceNames } from './useServiceNames'

type Counter = readonly [Exclude<keyof DataContour, 'code'>, string]

const EMPLOYEES: Counter = ['employees', 'Сотрудники']
const PROCESSES: Counter = ['processes', 'Процессы']
const RISKS: Counter = ['risks', 'Риски']
/** Заявки — у Застройщика, риски — у обоих контуров (ADR-39). */
const COUNTERS: Record<ContourCode, readonly Counter[]> = {
  developer: [EMPLOYEES, PROCESSES, ['requests', 'Заявки'], RISKS],
  mc: [EMPLOYEES, PROCESSES, RISKS],
}

/**
 * «Данные сервиса» (спринт 49): счётчики по контурам и очистка — пустая или с демо-набором.
 * Кнопки есть, только если сервер включил очистку (`allowed`).
 */
export function ServiceDataSection() {
  const data = useQuery({ queryKey: DK.state, queryFn: fetchDataState })
  const names = useServiceNames()
  const [mode, setMode] = useState<DataResetIn['mode'] | null>(null)

  return (
    <section className={styles.section} data-testid="settings-data">
      <h3 className={styles.sectionTitle}>Данные сервиса</h3>
      {data.data ? (
        <Card>
          <div className={styles.cardBody}>
            <div className={styles.contours}>
              {data.data.contours.map((item) => (
                <div
                  key={item.code}
                  role="group"
                  aria-label={names.contourLabel(item.code as ContourCode).name}
                  className={styles.cardBody}
                >
                  <h4 className={styles.cardTitle}>
                    {names.contourLabel(item.code as ContourCode).name}
                  </h4>
                  <div className={styles.counters}>
                    {COUNTERS[item.code as ContourCode].map(([key, label]) => (
                      <Metric key={key} label={label} value={item[key]} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {data.data.allowed ? (
              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  className={styles.danger}
                  onClick={() => setMode('empty')}
                >
                  Очистить данные
                </Button>
                <Button
                  variant="secondary"
                  className={styles.danger}
                  onClick={() => setMode('demo')}
                >
                  Очистить и заполнить примером
                </Button>
              </div>
            ) : (
              <p className={styles.hint}>
                Очистка выключена на этом сервере. Её включает администратор сервера
                (ALLOW_DATA_RESET)
              </p>
            )}
          </div>
        </Card>
      ) : data.isLoading ? (
        <p className={styles.hint} role="status">
          Загружаем данные…
        </p>
      ) : (
        <p role="alert" className={styles.error}>
          Не удалось загрузить счётчики. Обновите страницу.
        </p>
      )}
      {mode ? <ResetDataDialog mode={mode} onClose={() => setMode(null)} /> : null}
    </section>
  )
}
