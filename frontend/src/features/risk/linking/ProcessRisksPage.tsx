import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { fetchProcessProfiles, RLK, type RiskProcessProfile } from '../../../api/riskLinking'
import { Card, Chip } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { cx } from '../../../components/cx'
import { levelOf } from '../../processes/model'
import { dash } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { PROCESS_STATUS_LABELS, scoreRu } from './model'
import { ProcessRiskPanel } from './ProcessRiskPanel'
import { ZoneCounts } from './shared'
import styles from './Linking.module.css'

const TITLE = 'Риски по процессам'

const INDENT = [undefined, styles.indent1, styles.indent2, styles.indent3]

/** Отступ узла: без родителя (parent_number = null) — верхний уровень, иначе по уровню. */
const indentOf = (row: RiskProcessProfile) =>
  row.parent_number === null ? 0 : Math.min(Math.max(levelOf(row), 1), 3)

/** «Риски → Риски по процессам» (S19): дерево процессов с профилем по зонам и панель процесса. */
export function ProcessRisksPage() {
  return (
    <RiskGate title={TITLE}>
      <ProcessRisks />
    </RiskGate>
  )
}

function ProcessRisks() {
  const [params, setParams] = useSearchParams()
  const selected = params.get('process')
  const withEmpty = params.get('empty') === '1'
  const list = useQuery({
    queryKey: RLK.processes(withEmpty),
    queryFn: () => fetchProcessProfiles(withEmpty),
    placeholderData: keepPreviousData,
  })
  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE} />
      <div className={cx(styles.layout, selected && styles.withPanel)}>
        <Card>
          <section className={matrixStyles.section} aria-label="Процессы">
            <label className={matrixStyles.switch}>
              <input
                type="checkbox"
                checked={withEmpty}
                onChange={(event) => set('empty', event.target.checked ? '1' : null)}
              />
              Показывать процессы без рисков
            </label>
            <ErrorLine error={list.error} />
            {list.isLoading ? <Loading /> : null}
            {list.data ? (
              <div className={matrixStyles.scroll}>
                <ResponsiveTable<RiskProcessProfile>
                  id="risk.processes"
                  rows={list.data}
                  rowKey={(row) => row.number}
                  emptyText="Рисков, связанных с процессами, нет"
                  columns={[
                    {
                      key: 'number',
                      header: 'Процесс',
                      required: true,
                      render: (row) => (
                        <span className={INDENT[indentOf(row)]} data-level={indentOf(row)}>
                          <button
                            type="button"
                            className={styles.rowButton}
                            aria-pressed={selected === row.number}
                            onClick={() => set('process', row.number)}
                          >
                            {row.number}
                          </button>{' '}
                          {row.name ?? ''}
                        </span>
                      ),
                    },
                    {
                      key: 'status',
                      header: 'Статус',
                      render: (row) =>
                        row.status === 'gap' ? (
                          <Chip tone="undefined">{PROCESS_STATUS_LABELS.gap}</Chip>
                        ) : (
                          PROCESS_STATUS_LABELS.linked
                        ),
                    },
                    {
                      key: 'total',
                      header: 'Рисков',
                      numeric: true,
                      render: (row) =>
                        row.direct_risks === row.total
                          ? row.total
                          : `${row.total} (свои: ${row.direct_risks})`,
                    },
                    {
                      key: 'zones',
                      header: 'По зонам',
                      render: (row) => <ZoneCounts zones={row.zones} />,
                    },
                    {
                      key: 'avg',
                      header: 'Средний балл',
                      numeric: true,
                      render: (row) => scoreRu(row.avg_score),
                    },
                    {
                      key: 'max',
                      header: 'Макс. балл',
                      numeric: true,
                      render: (row) => dash(row.max_score),
                    },
                    {
                      key: 'vacant',
                      header: 'Владелец не назначен',
                      numeric: true,
                      render: (row) => row.vacant_owners,
                    },
                  ]}
                />
              </div>
            ) : null}
          </section>
        </Card>
        {selected ? (
          <Card>
            <ProcessRiskPanel key={selected} number={selected} />
          </Card>
        ) : null}
      </div>
    </div>
  )
}
