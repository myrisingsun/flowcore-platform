import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { fetchTree, QK } from '../../../api/reference'
import {
  fetchSlices,
  RLK,
  type RiskSliceRole,
  type RiskSliceTree,
  type RiskSlices,
} from '../../../api/riskLinking'
import { Card, Chip, ControlPanel, Tabs } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { dash } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { scoreRu } from './model'
import { RiskCodes, ZoneCounts } from './shared'
import styles from './Linking.module.css'

const TITLE = 'Срезы по подразделениям'

const ROLES: Array<{ id: RiskSliceRole; label: string }> = [
  { id: 'owner', label: 'Владелец' },
  { id: 'control', label: 'Контроль' },
]
const TREES: Array<{ id: RiskSliceTree; label: string }> = [
  { id: 'org', label: 'Оргструктура: департамент → блок' },
  { id: 'summary', label: 'Свод: бизнес-юнит → подразделение' },
]

/** «Риски → Срезы по подразделениям» (S19): риски по должностям с агрегацией вверх. */
export function SlicesPage() {
  return (
    <RiskGate title={TITLE}>
      <Slices />
    </RiskGate>
  )
}

/** Строка дерева среза: узел любого уровня и фильтр реестра для перехода (только владелец). */
interface SliceRow {
  id: string
  depth: number
  name: string
  node: RiskSlices['total']
  vacant?: boolean
  /** Параметры адреса реестра; null — перехода нет (контроль, «без должности»). */
  filter: URLSearchParams | null
}

function Slices() {
  const [params, setParams] = useSearchParams()
  const role: RiskSliceRole = params.get('role') === 'control' ? 'control' : 'owner'
  const tree: RiskSliceTree = params.get('tree') === 'summary' ? 'summary' : 'org'
  const slices = useQuery({
    queryKey: RLK.slices(role, tree),
    queryFn: () => fetchSlices(role, tree),
  })
  // Должность → подразделение (оргструктура контура): переход в реестр по подразделению.
  const structure = useQuery({ queryKey: QK.tree, queryFn: fetchTree, staleTime: 60_000 })
  const subdivisionOf = useMemo(() => {
    const map = new Map<string, number>()
    for (const unit of structure.data ?? [])
      for (const sub of unit.subdivisions) for (const p of sub.positions) map.set(p.key, sub.id)
    return map
  }, [structure.data])

  const rows = useMemo<SliceRow[]>(() => {
    const data = slices.data
    if (!data) return []
    /** Фильтр реестра для набора должностей: по подразделениям (свод), иначе по должностям. */
    const filterFor = (keys: string[], bySubdivision: boolean): URLSearchParams | null => {
      if (role !== 'owner' || keys.length === 0) return null
      const next = new URLSearchParams()
      const ids = keys.map((k) => subdivisionOf.get(k))
      if (bySubdivision && ids.every((id) => id !== undefined)) {
        for (const id of [...new Set(ids)].sort()) next.append('owner_subdivision_id', String(id))
      } else for (const key of keys) next.append('owner_position_key', key)
      return next
    }
    const out: SliceRow[] = [
      { id: 'total', depth: 0, name: data.total.name, node: data.total, filter: null },
    ]
    data.nodes.forEach((top, i) => {
      const keys = top.children.flatMap((c) => c.positions.map((p) => p.key))
      out.push({
        id: `n${i}`,
        depth: 0,
        name: top.name,
        node: top,
        filter: filterFor(keys, tree === 'summary'),
      })
      top.children.forEach((group, j) => {
        out.push({
          id: `n${i}-${j}`,
          depth: 1,
          name: group.name,
          node: group,
          filter: filterFor(
            group.positions.map((p) => p.key),
            tree === 'summary',
          ),
        })
        for (const p of group.positions)
          out.push({
            id: `n${i}-${j}-${p.key}`,
            depth: 2,
            name: p.name,
            node: p,
            vacant: p.vacant,
            filter: filterFor([p.key], false),
          })
      })
    })
    out.push({
      id: 'without',
      depth: 0,
      name: data.without_position.name,
      node: data.without_position,
      filter: null,
    })
    return out
  }, [slices.data, role, tree, subdivisionOf])

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    next.set(key, value)
    setParams(next, { replace: true })
  }

  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE} />
      <ControlPanel active={0}>
        <Tabs
          items={ROLES}
          value={role}
          onChange={(id) => set('role', id)}
          label="Роль должности в риске"
        />
        <Tabs items={TREES} value={tree} onChange={(id) => set('tree', id)} label="Дерево" />
      </ControlPanel>
      <Card>
        <section className={matrixStyles.section} aria-label="Срез">
          <p className={matrixStyles.hint}>
            Риск в узле считается один раз. Переход в реестр — по должностям владельца; для контроля
            — список рисков узла.
          </p>
          <ErrorLine error={slices.error} />
          {slices.isLoading ? <Loading /> : null}
          {slices.data ? <SliceTable rows={rows} role={role} /> : null}
        </section>
      </Card>
    </div>
  )
}

const INDENT = [undefined, styles.indent1, styles.indent2]

function SliceTable({ rows, role }: { rows: SliceRow[]; role: RiskSliceRole }) {
  const path = useContourPath()
  return (
    <div className={matrixStyles.scroll}>
      <ResponsiveTable<SliceRow>
        id="risk.slices"
        rows={rows}
        rowKey={(row) => row.id}
        emptyText="Нет данных"
        columns={[
          {
            key: 'name',
            header: 'Узел',
            required: true,
            render: (row) => (
              <span className={INDENT[row.depth]}>
                <span className={row.depth === 0 ? styles.total : undefined}>{row.name}</span>
                {row.vacant ? (
                  <>
                    {' '}
                    <Chip tone="undefined">Вакансия</Chip>
                  </>
                ) : null}
              </span>
            ),
          },
          { key: 'total', header: 'Рисков', numeric: true, render: (row) => row.node.total },
          {
            key: 'zones',
            header: 'По зонам',
            render: (row) => <ZoneCounts zones={row.node.zones} />,
          },
          {
            key: 'avg',
            header: 'Средний балл',
            numeric: true,
            render: (row) => scoreRu(row.node.avg_score),
          },
          {
            key: 'max',
            header: 'Макс. балл',
            numeric: true,
            render: (row) => dash(row.node.max_score),
          },
          {
            key: 'vacant',
            header: 'Владелец не назначен',
            numeric: true,
            render: (row) => row.node.vacant_owners,
          },
          {
            key: 'go',
            header: role === 'owner' ? 'Реестр' : 'Риски',
            render: (row) =>
              row.filter ? (
                <Link
                  to={path(`/risks?${row.filter.toString()}`)}
                  aria-label={`Риски узла «${row.name}» в реестре`}
                >
                  В реестр
                </Link>
              ) : row.id === 'total' ? (
                <Link to={path('/risks')}>Весь реестр</Link>
              ) : (
                <span className={matrixStyles.clamp}>
                  <RiskCodes codes={row.node.risk_codes} />
                </span>
              ),
          },
        ]}
      />
    </div>
  )
}
