import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  fetchSnapshotCompare,
  RAK,
  type RiskCompareRow,
  type RiskSnapshotCompare,
} from '../../../api/riskAnalytics'
import { downloadSnapshotsCompare } from '../../../api/riskExport'
import { fetchSnapshots, RMK } from '../../../api/riskMatrix'
import { Button, Card, Chip, ControlPanel, Select, Table } from '../../../components'
import tableStyles from '../../../components/Table.module.css'
import { cx } from '../../../components/cx'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { dash, dateRu, zoneLabel, zoneTone } from '../matrix/model'
import { ErrorLine, Loading, ZoneChip } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { withValues } from './model'
import styles from './Analytics.module.css'

const positiveId = (raw: string | null) => {
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

const snapshotLabel = (s: { snapshot_date: string; kind: string }) =>
  `на ${dateRu(s.snapshot_date)} · ${s.kind === 'committee' ? 'заседание' : 'вручную'}`

/**
 * Сравнение двух снимков (FR-S-04): матрица переходов зон 4×4 (диагональ — зона не
 * изменилась), новые и исключённые риски, изменения оценки. Снимки — в адресе (?a=&b=).
 */
export function CompareTab({
  params,
  onParams,
}: {
  params: URLSearchParams
  onParams: (next: URLSearchParams) => void
}) {
  const download = useDownload()
  const a = positiveId(params.get('a'))
  const b = positiveId(params.get('b'))
  const snapshots = useQuery({ queryKey: RMK.snapshots, queryFn: fetchSnapshots })
  const compare = useQuery({
    queryKey: RAK.compare(a ?? 0, b ?? 0),
    queryFn: () => fetchSnapshotCompare(a ?? 0, b ?? 0),
    enabled: a !== null && b !== null,
  })
  const options = [
    { value: '', label: 'Выберите снимок' },
    ...(snapshots.data ?? []).map((s) => ({ value: String(s.id), label: snapshotLabel(s) })),
  ]
  return (
    <div className={matrixStyles.stack}>
      <Card>
        <section className={matrixStyles.section} aria-label="Снимки для сравнения">
          <div className={matrixStyles.sectionHead}>
            <h3 className={matrixStyles.sectionTitle}>Сравнение снимков</h3>
            <Button
              variant="secondary"
              disabled={a === null || b === null || download.pending}
              onClick={() =>
                a !== null && b !== null
                  ? void download.run(() => downloadSnapshotsCompare(a, b))
                  : undefined
              }
            >
              Выгрузить в Excel
            </Button>
          </div>
          <ErrorLine error={snapshots.error} />
          <ControlPanel
            active={0}
            hint={a === null || b === null ? 'Снимки выбирают на панели' : undefined}
          >
            <div className={styles.controls}>
              <Select
                label="Было"
                options={options}
                value={a === null ? '' : String(a)}
                onChange={(event) => onParams(withValues(params, 'a', [event.target.value]))}
              />
              <Select
                label="Стало"
                options={options}
                value={b === null ? '' : String(b)}
                onChange={(event) => onParams(withValues(params, 'b', [event.target.value]))}
              />
            </div>
          </ControlPanel>
          {snapshots.data && snapshots.data.length === 0 ? (
            <p className={matrixStyles.hint}>Снимков ещё нет — их делают в разделе «Комитет».</p>
          ) : null}
          <ErrorLine error={compare.error} />
          {compare.isLoading ? <Loading text="Сравниваем…" /> : null}
        </section>
      </Card>
      {compare.data ? <CompareResult data={compare.data} /> : null}
    </div>
  )
}

function CompareResult({ data }: { data: RiskSnapshotCompare }) {
  const empty = data.new.length === 0 && data.closed.length === 0 && data.changes.length === 0
  return (
    <>
      <Card>
        <section className={matrixStyles.section} aria-label="Переходы между зонами">
          <h3 className={matrixStyles.sectionTitle}>Переходы между зонами</h3>
          <p className={matrixStyles.meta}>
            {`Было: ${snapshotLabel(data.a)}, рисков ${data.a.risks}. Стало: ${snapshotLabel(data.b)}, рисков ${data.b.risks}.`}
          </p>
          <TransitionMatrix data={data} />
          <p className={matrixStyles.meta} role="status">
            {empty
              ? `Изменений нет: рисков без изменений — ${data.unchanged}.`
              : `Новых: ${data.new.length}, исключённых: ${data.closed.length}, изменили оценку: ${data.changes.length}, без изменений: ${data.unchanged}.`}
          </p>
        </section>
      </Card>
      {empty ? null : (
        <>
          <DiffCard title="Новые риски" rows={data.new} />
          <DiffCard title="Исключённые риски" rows={data.closed} />
          <DiffCard title="Изменения оценки" rows={data.changes} />
        </>
      )}
    </>
  )
}

function TransitionMatrix({ data }: { data: RiskSnapshotCompare }) {
  const counts = new Map(data.transitions.map((t) => [`${t.from_zone}>${t.to_zone}`, t]))
  return (
    <div className={matrixStyles.scroll}>
      <table className={tableStyles.table} aria-label="Матрица переходов">
        <thead>
          <tr>
            <th className={tableStyles.th}>Было ↓ / Стало →</th>
            {data.zones.map((zone) => (
              <th key={zone} className={tableStyles.th}>
                <Chip tone={zoneTone(zone)}>{zoneLabel(zone)}</Chip>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.zones.map((from) => (
            <tr key={from}>
              <th scope="row" className={tableStyles.td}>
                <Chip tone={zoneTone(from)}>{zoneLabel(from)}</Chip>
              </th>
              {data.zones.map((to) => {
                const t = counts.get(`${from}>${to}`)
                return (
                  <td
                    key={to}
                    className={cx(
                      tableStyles.td,
                      tableStyles.numeric,
                      from === to && styles.diagonal,
                    )}
                    aria-label={`${zoneLabel(from)} → ${zoneLabel(to)}: ${t?.count ?? 0}`}
                    title={t?.risk_codes.join(', ') || undefined}
                  >
                    {t?.count ?? 0}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const evalText = (e: RiskCompareRow['a']) =>
  e ? <ZoneChip code={e.priority_code} zone={e.zone_code} /> : '—'

function DiffCard({ title, rows }: { title: string; rows: RiskCompareRow[] }) {
  const path = useContourPath()
  if (rows.length === 0) return null
  return (
    <Card>
      <section className={matrixStyles.section} aria-label={title}>
        <h3 className={matrixStyles.sectionTitle}>{`${title}: ${rows.length}`}</h3>
        <div className={matrixStyles.scroll}>
          <Table<RiskCompareRow>
            id="risk.analytics.compare"
            rows={rows}
            rowKey={(row) => row.code}
            columns={[
              {
                key: 'code',
                header: 'Код',
                required: true,
                render: (row) => <Link to={path(`/risks/${row.code}`)}>{row.code}</Link>,
              },
              {
                key: 'name',
                header: 'Название',
                required: true,
                render: (row) => <span className={matrixStyles.clamp}>{dash(row.name)}</span>,
              },
              { key: 'a', header: 'Было', render: (row) => evalText(row.a) },
              { key: 'b', header: 'Стало', render: (row) => evalText(row.b) },
              {
                key: 'score',
                header: 'Балл',
                numeric: true,
                render: (row) => `${dash(row.a?.score)} → ${dash(row.b?.score)}`,
              },
              {
                key: 'delta',
                header: 'Δ балла',
                numeric: true,
                render: (row) =>
                  row.score_delta === null
                    ? '—'
                    : row.score_delta > 0
                      ? `+${row.score_delta}`
                      : String(row.score_delta),
              },
              { key: 'change', header: 'Изменение', render: (row) => row.change },
            ]}
          />
        </div>
      </section>
    </Card>
  )
}
