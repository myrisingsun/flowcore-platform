import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  downloadCompareXlsx,
  fetchCompare,
  fetchRequests,
  fetchVersions,
  requestErrorText,
  RQK,
  type CompareRow,
  type CompareValues,
  type GroupBy,
} from '../../api/requests'
import { Button, Card, Chip, ControlPanel, Select, Tabs } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { useDownload } from '../useDownload'
import type { Column } from '../../components/Table'
import { fmtDate, fmtDelta, fmtFte, fmtFteDelta, fmtUnits } from './format'
import styles from './Requests.module.css'

const GROUP_TABS: Array<{ id: GroupBy; label: string }> = [
  { id: 'bu', label: 'Бизнес-юнит' },
  { id: 'subdivision', label: 'Подразделение' },
  { id: 'position', label: 'Должность' },
]

type Side = 'left' | 'right'

/**
 * Состояние выбора хранится в URL: `<side>_request` — запрос, `<side>` — id версии.
 * Версия не выбрана — берётся последняя версия запроса.
 */
function useSide(side: Side, params: URLSearchParams) {
  const requestId = Number(params.get(`${side}_request`)) || undefined
  const chosen = Number(params.get(side)) || undefined
  const versionsQuery = useQuery({
    queryKey: RQK.versions(requestId ?? 0),
    queryFn: () => fetchVersions(requestId as number),
    enabled: requestId !== undefined,
  })
  const versions = useMemo(
    () => [...(versionsQuery.data ?? [])].sort((a, b) => b.version_no - a.version_no),
    [versionsQuery.data],
  )
  const versionId =
    requestId === undefined
      ? chosen
      : versions.some((v) => v.id === chosen)
        ? chosen
        : versions[0]?.id
  return { requestId, versionId, versions }
}

function PickerSet({
  side,
  title,
  requestOptions,
  state,
  onRequest,
  onVersion,
}: {
  side: Side
  title: string
  requestOptions: Array<{ value: string; label: string }>
  state: ReturnType<typeof useSide>
  onRequest: (side: Side, id: string) => void
  onVersion: (side: Side, id: string) => void
}) {
  return (
    <div className={`${styles.pickerSet} ${side === 'right' ? styles.pickerSetRight : ''}`}>
      <span className={`label ${styles.setTitle}`}>{title}</span>
      <Select
        label={`Запрос (${title.toLowerCase()})`}
        value={state.requestId ? String(state.requestId) : ''}
        options={[{ value: '', label: '— выберите запрос —' }, ...requestOptions]}
        onChange={(event) => onRequest(side, event.target.value)}
      />
      <Select
        label={`Версия (${title.toLowerCase()})`}
        value={state.versionId ? String(state.versionId) : ''}
        disabled={state.versions.length === 0}
        options={
          state.versions.length === 0
            ? [{ value: '', label: '—' }]
            : state.versions.map((v) => ({
                value: String(v.id),
                label: `Версия ${v.version_no} от ${fmtDate(v.calculated_at)}`,
              }))
        }
        onChange={(event) => onVersion(side, event.target.value)}
      />
    </div>
  )
}

const CHIPS: Record<'left_only' | 'right_only', { label: string; tone: 'fixed' | 'input' }> = {
  left_only: { label: 'Только слева', tone: 'fixed' },
  right_only: { label: 'Только справа', tone: 'input' },
}

type Line =
  | { kind: 'row'; key: string; row: CompareRow }
  | {
      kind: 'total'
      key: string
      left: CompareValues
      right: CompareValues
      diff: CompareRow['diff']
    }

const val = (line: Line, side: Side, pick: (v: CompareValues) => string): string => {
  const values = line.kind === 'total' ? line[side] : line.row[side]
  return values ? pick(values) : '—'
}

function nameOf(row: CompareRow, groupBy: GroupBy) {
  if (groupBy === 'position')
    return (
      <>
        {row.position}
        <br />
        <span className={styles.muted}>{row.subdivision}</span>
      </>
    )
  if (groupBy === 'subdivision')
    return (
      <>
        {row.subdivision}
        <br />
        <span className={styles.muted}>{row.business_unit}</span>
      </>
    )
  return row.business_unit
}

export function ComparePage() {
  const [params, setParams] = useSearchParams()
  const download = useDownload()
  const groupBy = (GROUP_TABS.find((t) => t.id === params.get('group_by'))?.id ??
    'position') as GroupBy

  const left = useSide('left', params)
  const right = useSide('right', params)

  const requests = useQuery({
    queryKey: RQK.list({}, 200, 0),
    queryFn: () => fetchRequests({}, 200, 0),
  })
  const requestOptions = (requests.data?.items ?? []).map((r) => ({
    value: String(r.id),
    label: `${r.number} · ${r.object_name}`,
  }))

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setParams(next)
  }
  const onRequest = (side: Side, id: string) =>
    update({ [`${side}_request`]: id || null, [side]: null })
  const onVersion = (side: Side, id: string) => update({ [side]: id || null })

  const ready = left.versionId !== undefined && right.versionId !== undefined
  const compare = useQuery({
    queryKey: RQK.compare(left.versionId ?? 0, right.versionId ?? 0, groupBy),
    queryFn: () => fetchCompare(left.versionId as number, right.versionId as number, groupBy),
    enabled: ready,
  })

  const lines: Line[] = compare.data
    ? [
        ...compare.data.rows.map((row): Line => ({ kind: 'row', key: row.key, row })),
        { kind: 'total', key: '__total', ...compare.data.totals },
      ]
    : []

  const set = (side: Side): Column<Line>[] => {
    const cls = side === 'right' ? styles.rightSet : undefined
    const prefix = side === 'left' ? 'Слева' : 'Справа'
    return [
      {
        key: `${side}-u1`,
        header: `${prefix} · с объектом, шт. ед.`,
        numeric: true,
        className: cls,
        render: (l) => val(l, side, (v) => fmtUnits(v.units_s1)),
      },
      {
        key: `${side}-du`,
        header: `${prefix} · прирост, шт. ед.`,
        numeric: true,
        className: cls,
        render: (l) => val(l, side, (v) => fmtDelta(v.delta_units)),
      },
      {
        key: `${side}-f1`,
        header: `${prefix} · FTE с объектом`,
        numeric: true,
        className: cls,
        render: (l) => val(l, side, (v) => fmtFte(v.fte_s1)),
      },
    ]
  }

  const columns: Column<Line>[] = [
    {
      key: 'name',
      header: GROUP_TABS.find((t) => t.id === groupBy)?.label ?? '',
      required: true,
      render: (l) =>
        l.kind === 'total' ? (
          <span className={styles.totalRow}>Итого</span>
        ) : (
          nameOf(l.row, groupBy)
        ),
    },
    {
      key: 'presence',
      header: 'Наличие',
      render: (l) =>
        l.kind === 'row' && l.row.presence !== 'both' ? (
          <Chip tone={CHIPS[l.row.presence].tone}>{CHIPS[l.row.presence].label}</Chip>
        ) : null,
    },
    ...set('left'),
    ...set('right'),
    {
      key: 'diff-u1',
      header: 'Разница · с объектом, шт. ед.',
      numeric: true,
      render: (l) => fmtDelta((l.kind === 'total' ? l.diff : l.row.diff).units_s1),
    },
    {
      key: 'diff-du',
      header: 'Разница · прирост, шт. ед.',
      numeric: true,
      render: (l) => fmtDelta((l.kind === 'total' ? l.diff : l.row.diff).delta_units),
    },
    {
      key: 'diff-df',
      header: 'Разница · прирост, FTE',
      numeric: true,
      render: (l) => fmtFteDelta((l.kind === 'total' ? l.diff : l.row.diff).delta_fte),
    },
  ]

  return (
    <>
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className="label">Анализ</span>
          <h2 className={styles.title}>Сравнение расчётов</h2>
        </div>
        {ready ? (
          <Button
            variant="secondary"
            disabled={download.pending}
            onClick={() =>
              void download.run(() =>
                downloadCompareXlsx(left.versionId as number, right.versionId as number, groupBy),
              )
            }
          >
            Выгрузить в Excel
          </Button>
        ) : null}
      </div>

      <ControlPanel active={0} hint={ready ? undefined : 'Запросы и версии выбирают на панели'}>
        <div className={styles.pickers}>
          <PickerSet
            side="left"
            title="Первый набор"
            requestOptions={requestOptions}
            state={left}
            onRequest={onRequest}
            onVersion={onVersion}
          />
          <PickerSet
            side="right"
            title="Второй набор"
            requestOptions={requestOptions}
            state={right}
            onRequest={onRequest}
            onVersion={onVersion}
          />
        </div>
      </ControlPanel>

      <Card>
        <div className={styles.tableHead}>
          <h3 className={styles.sectionTitle}>
            {compare.data
              ? `${compare.data.left.request_number} v${compare.data.left.version_no} и ${compare.data.right.request_number} v${compare.data.right.version_no}`
              : 'Разница по структуре'}
          </h3>
          <Tabs
            label="Срез сравнения"
            items={GROUP_TABS}
            value={groupBy}
            onChange={(next) => update({ group_by: next })}
          />
        </div>
        <div className={styles.scroll}>
          {!ready ? (
            <p className={styles.muted}>
              Выберите два запроса или две версии одного запроса, чтобы увидеть разницу.
            </p>
          ) : compare.error ? (
            <p role="alert" className={styles.error}>
              {requestErrorText(compare.error)}
            </p>
          ) : compare.isLoading ? (
            <p className={styles.muted}>Считаем разницу…</p>
          ) : (
            <ResponsiveTable<Line>
              id="requests.compare"
              card={{ summary: 'all' }}
              label="Разница по структуре"
              columns={columns}
              rows={lines}
              rowKey={(l) => l.key}
              isGroup={(l) => l.kind === 'total'}
              stickyFirst
              emptyText="Нет данных"
            />
          )}
        </div>
      </Card>
    </>
  )
}
