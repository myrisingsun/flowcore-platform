import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { NORM_STATUS_LABELS } from '../../api/reference'
import {
  calculateRequest,
  copyRequest,
  fetchRequest,
  fetchResults,
  fetchVersion,
  fetchVersions,
  requestErrorText,
  RQK,
  downloadVersionXlsx,
  type CalcVersion,
  type GroupBy,
  type PositionRow,
} from '../../api/requests'
import { BarChart } from './BarChart'
import { SliceTree } from './SliceTree'
import { buildTree, deltaByBusinessUnit } from './slices'
import { Button, Card, Chip, Metric, Tabs, useToast } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { useContour } from '../contour/useContour'
import { useDownload } from '../useDownload'
import type { Column } from '../../components/Table'
import { fmtDate, fmtDelta, fmtFte, fmtFteDelta, fmtNumber, fmtUnits } from './format'
import { DocumentsModal } from './DocumentsModal'
import { useCanWrite } from './useCanWrite'
import styles from './Requests.module.css'

const GROUP_TABS: Array<{ id: GroupBy; label: string }> = [
  { id: 'bu', label: 'Бизнес-юнит' },
  { id: 'subdivision', label: 'Подразделение' },
  { id: 'position', label: 'Должность' },
]

type SumFields = Pick<
  PositionRow,
  'fact' | 'fte_s0' | 'fte_s1' | 'units_s0' | 'units_s1' | 'delta_units' | 'delta_fte'
>

type TableRow =
  | ({ kind: 'group'; key: string; name: string } & SumFields)
  | { kind: 'position'; key: string; row: PositionRow }

const SUM_KEYS: Array<keyof SumFields> = [
  'fact',
  'fte_s0',
  'fte_s1',
  'units_s0',
  'units_s1',
  'delta_units',
  'delta_fte',
]

/** Позиции, сгруппированные по бизнес-юнитам, с итоговой строкой группы. */
function groupByBusinessUnit(rows: PositionRow[]): TableRow[] {
  const groups = new Map<string, PositionRow[]>()
  for (const row of rows)
    groups.set(row.business_unit, [...(groups.get(row.business_unit) ?? []), row])
  const result: TableRow[] = []
  for (const [name, items] of groups) {
    const sums = Object.fromEntries(
      SUM_KEYS.map((key) => [key, items.reduce((acc, item) => acc + Number(item[key]), 0)]),
    ) as unknown as SumFields
    result.push({ kind: 'group', key: `g:${name}`, name, ...sums })
    for (const row of items) result.push({ kind: 'position', key: row.position_key, row })
  }
  return result
}

export function ResultPage() {
  const { id, versionId } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const canWrite = useCanWrite()
  const { path, calcEnabled } = useContour()
  const download = useDownload()
  const [groupBy, setGroupBy] = useState<GroupBy>('position')
  const [onlyDelta, setOnlyDelta] = useState(false)
  const [docsOpen, setDocsOpen] = useState(false)

  const versionQuery = useQuery({
    queryKey: RQK.version(Number(versionId)),
    queryFn: () => fetchVersion(Number(versionId)),
    enabled: !!versionId,
  })
  const requestId = versionId ? versionQuery.data?.request_id : Number(id)
  const requestQuery = useQuery({
    queryKey: RQK.one(requestId ?? 0),
    queryFn: () => fetchRequest(requestId as number),
    enabled: requestId !== undefined,
  })
  const versionsQuery = useQuery({
    queryKey: RQK.versions(requestId ?? 0),
    queryFn: () => fetchVersions(requestId as number),
    enabled: requestId !== undefined,
  })

  const versions = useMemo(
    () => [...(versionsQuery.data ?? [])].sort((a, b) => b.version_no - a.version_no),
    [versionsQuery.data],
  )
  const active: CalcVersion | undefined = versionId ? versionQuery.data : versions[0]
  const request = requestQuery.data

  // Один запрос group_by=position: дерево БЮ → подразделение → должность и диаграмма
  // считаются на клиенте, переключение среза не ходит на сервер.
  const resultsQuery = useQuery({
    queryKey: RQK.results(active?.id ?? 0, 'position'),
    queryFn: () => fetchResults<PositionRow>(active?.id as number, 'position'),
    enabled: !!active,
  })

  const recalc = useMutation({
    mutationFn: () => calculateRequest(requestId as number),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RQK.all })
      toast.show('Создана новая версия расчёта')
      navigate(path(`/requests/${requestId}/result`))
    },
  })
  const copy = useMutation({
    mutationFn: () => copyRequest(requestId as number),
    onSuccess: async (copied) => {
      await queryClient.invalidateQueries({ queryKey: RQK.all })
      toast.show(`Создана копия ${copied.number}`)
      navigate(path(`/requests/${copied.id}/edit`))
    },
  })

  const failure = versionQuery.error ?? requestQuery.error ?? versionsQuery.error
  if (failure)
    return (
      <p role="alert" className={styles.error}>
        {requestErrorText(failure)}
      </p>
    )
  if (!request || !versionsQuery.data) return <p className={styles.muted}>Загружаем результат…</p>

  const actionError = recalc.error ?? copy.error

  const header = (
    <div className={styles.headText}>
      <span className="label">
        Запрос {request.number}
        {active ? ` · версия ${active.version_no} от ${fmtDate(active.calculated_at)}` : ''}
      </span>
      <h2 className={styles.title}>{request.object_name}</h2>
    </div>
  )

  const actions = (
    <div className={styles.actions}>
      {canWrite && calcEnabled ? (
        <>
          <Button variant="secondary" disabled={recalc.isPending} onClick={() => recalc.mutate()}>
            {recalc.isPending ? 'Считаем…' : 'Пересчитать'}
          </Button>
          <Button variant="secondary" disabled={copy.isPending} onClick={() => copy.mutate()}>
            Скопировать запрос
          </Button>
        </>
      ) : null}
      <Button variant="secondary" onClick={() => navigate(path(`/requests/${request.id}/edit`))}>
        {canWrite ? 'Изменить запрос' : 'Открыть запрос'}
      </Button>
      {actionError ? (
        <p role="alert" className={styles.error}>
          {requestErrorText(actionError)}
        </p>
      ) : null}
    </div>
  )

  if (!active)
    return (
      <>
        {header}
        <Card className={styles.empty}>
          <p className={styles.sub}>Расчёт по этому запросу ещё не выполнен.</p>
          {actions}
        </Card>
      </>
    )

  const totals = active.totals
  const rows = resultsQuery.data ?? []
  const shownRows = onlyDelta ? rows.filter((row) => row.delta_units !== 0) : rows

  return (
    <>
      <div className={styles.resultLayout}>
        <div className={styles.main}>
          {header}
          <div className={styles.cards}>
            <Card>
              <Metric
                label="Численность в базе"
                value={fmtUnits(totals.units_s0)}
                delta={`факт ${fmtUnits(totals.fact)}`}
              />
            </Card>
            <Card>
              <Metric label="С новым объектом" value={fmtUnits(totals.units_s1)} />
            </Card>
            <Card className={styles.accent}>
              <Metric label="Прирост, шт. ед." value={fmtDelta(totals.delta_units)} />
            </Card>
            <Card tone="dark">
              <Metric label="Прирост, FTE" value={fmtFteDelta(totals.delta_fte)} />
            </Card>
          </div>

          <Card>
            <h3 className={styles.sectionTitle}>Прирост по бизнес-юнитам, шт. ед.</h3>
            {resultsQuery.data ? (
              <BarChart
                title="Прирост по бизнес-юнитам, шт. ед."
                data={deltaByBusinessUnit(rows)}
              />
            ) : (
              <p className={styles.muted}>Загружаем диаграмму…</p>
            )}
          </Card>

          <Card>
            <div className={styles.tableHead}>
              <h3 className={styles.sectionTitle}>Численность по структуре</h3>
              <div className={styles.tableTools}>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={onlyDelta}
                    onChange={(event) => setOnlyDelta(event.target.checked)}
                  />
                  Только с приростом
                </label>
                <Tabs
                  label="Группировка"
                  items={GROUP_TABS}
                  value={groupBy}
                  onChange={(next) => setGroupBy(next as GroupBy)}
                />
              </div>
            </div>
            <div className={styles.scroll}>
              {resultsQuery.error ? (
                <p role="alert" className={styles.error}>
                  {requestErrorText(resultsQuery.error)}
                </p>
              ) : resultsQuery.isLoading ? (
                <p className={styles.muted}>Загружаем таблицу…</p>
              ) : groupBy === 'position' ? (
                <PositionTable rows={rows} onlyDelta={onlyDelta} />
              ) : (
                <SliceTree
                  key={groupBy}
                  nodes={buildTree(shownRows, groupBy)}
                  header={groupBy === 'bu' ? 'Бизнес-юнит' : 'Подразделение'}
                  emptyText={onlyDelta ? 'Строк с приростом нет.' : 'Нет данных'}
                />
              )}
            </div>
          </Card>
        </div>

        <aside className={styles.side} aria-label="Версии расчёта">
          {actions}
          <Button
            variant="secondary"
            disabled={download.pending}
            onClick={() => void download.run(() => downloadVersionXlsx(active.id))}
          >
            Выгрузить в Excel
          </Button>
          {calcEnabled ? (
            <>
              <Button variant="secondary" onClick={() => setDocsOpen(true)}>
                Выгрузить документы
              </Button>
              <DocumentsModal
                versionId={active.id}
                open={docsOpen}
                onClose={() => setDocsOpen(false)}
              />
            </>
          ) : null}
          <Card>
            <span className="label">Версии расчёта</span>
            <div className={styles.versions}>
              {versions.map((version) => (
                <button
                  key={version.id}
                  type="button"
                  aria-current={version.id === active.id ? 'true' : undefined}
                  className={`${styles.version} ${version.id === active.id ? styles.versionActive : ''}`}
                  onClick={() => navigate(path(`/versions/${version.id}`))}
                >
                  <span className={styles.versionTop}>
                    <span>Версия {version.version_no}</span>
                    <span>{fmtDelta(version.totals.delta_units)}</span>
                  </span>
                  <span>
                    {fmtDate(version.calculated_at)} · {version.calculated_by}
                  </span>
                </button>
              ))}
            </div>
          </Card>
        </aside>
      </div>
    </>
  )
}

function PositionTable({ rows, onlyDelta }: { rows: PositionRow[]; onlyDelta: boolean }) {
  const tableRows = useMemo(
    () => groupByBusinessUnit(onlyDelta ? rows.filter((row) => row.delta_units !== 0) : rows),
    [rows, onlyDelta],
  )
  const pick = <T,>(
    row: TableRow,
    group: (r: Extract<TableRow, { kind: 'group' }>) => T,
    pos: (r: PositionRow) => T,
  ) => (row.kind === 'group' ? group(row) : pos(row.row))
  const columns: Column<TableRow>[] = [
    {
      key: 'name',
      header: 'Должность',
      required: true,
      render: (row) =>
        row.kind === 'group' ? (
          <span className={styles.groupRow}>{row.name}</span>
        ) : (
          <span className={styles.indent}>
            {row.row.position}
            <br />
            <span className={styles.muted}>{row.row.subdivision}</span>
          </span>
        ),
    },
    {
      key: 'fact',
      header: 'Факт',
      numeric: true,
      render: (r) =>
        pick(
          r,
          (g) => fmtUnits(g.fact),
          (p) => fmtUnits(p.fact),
        ),
    },
    {
      key: 'norm',
      header: 'Норматив',
      render: (r) =>
        r.kind === 'group' ? null : (
          <>
            <Chip tone={r.row.norm_status}>{NORM_STATUS_LABELS[r.row.norm_status]}</Chip>{' '}
            <span className={styles.muted}>{fmtNumber(r.row.norm_applied)}</span>
          </>
        ),
    },
    {
      key: 'driver',
      header: 'Драйвер',
      render: (r) => (r.kind === 'group' ? null : (r.row.driver_code ?? '—')),
    },
    {
      key: 'd0',
      header: 'Драйвер S0',
      numeric: true,
      render: (r) => (r.kind === 'group' ? null : fmtNumber(r.row.driver_s0)),
    },
    {
      key: 'd1',
      header: 'Драйвер S1',
      numeric: true,
      render: (r) => (r.kind === 'group' ? null : fmtNumber(r.row.driver_s1)),
    },
    {
      key: 'f0',
      header: 'FTE база',
      numeric: true,
      render: (r) =>
        pick(
          r,
          (g) => fmtFte(g.fte_s0),
          (p) => fmtFte(p.fte_s0),
        ),
    },
    {
      key: 'f1',
      header: 'FTE с объектом',
      numeric: true,
      render: (r) =>
        pick(
          r,
          (g) => fmtFte(g.fte_s1),
          (p) => fmtFte(p.fte_s1),
        ),
    },
    {
      key: 'u0',
      header: 'Шт. ед. база',
      numeric: true,
      render: (r) =>
        pick(
          r,
          (g) => fmtUnits(g.units_s0),
          (p) => fmtUnits(p.units_s0),
        ),
    },
    {
      key: 'u1',
      header: 'Шт. ед. с объектом',
      numeric: true,
      render: (r) =>
        pick(
          r,
          (g) => fmtUnits(g.units_s1),
          (p) => fmtUnits(p.units_s1),
        ),
    },
    {
      key: 'du',
      header: 'Прирост, шт. ед.',
      numeric: true,
      render: (r) =>
        pick(
          r,
          (g) => fmtDelta(g.delta_units),
          (p) => fmtDelta(p.delta_units),
        ),
    },
  ]
  return (
    <ResponsiveTable<TableRow>
      id="requests.result.positions"
      card={{ summary: 'all' }}
      label="Численность по должностям"
      columns={columns}
      rows={tableRows}
      rowKey={(row) => row.key}
      isGroup={(row) => row.kind === 'group'}
      stickyFirst
      emptyText={onlyDelta ? 'Должностей с приростом нет.' : 'Нет данных'}
    />
  )
}
