import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  fetchActions,
  RAK,
  type ActionListParam,
  type RiskAction,
  type RiskActionMetrics,
} from '../../../api/riskActions'
import { downloadActionsXlsx, type ActionOrigin, type ActionStatus } from '../../../api/riskExport'
import {
  Button,
  Card,
  Chip,
  ColGroup,
  ColumnResizer,
  ColumnsButton,
  ControlPanel,
  Input,
  Metric,
  Select,
  type ColumnMeta,
  useColumnSizing,
  useTableColumns,
} from '../../../components'
import type { ColumnSizing } from '../../../components/useColumnSizing'
import tableStyles from '../../../components/Table.module.css'
import { cx } from '../../../components/cx'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { MultiFilter } from '../matrix/MultiFilter'
import { dash, dateRu, ZONE_ORDER, zoneLabel, zoneTone } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import { useLegalEntities, usePositionOptions, useSubdivisionOptions } from '../matrix/hooks'
import matrixStyles from '../matrix/Risk.module.css'
import { CreateActionModal } from './CreateActionModal'
import {
  ACTION_STATUS_LABELS,
  ACTION_STATUSES,
  ACTIONS_PAGE_SIZE,
  actionSearch,
  decimalRu,
  ORIGIN_LABELS,
  ORIGINS,
  pageOf,
  percentRu,
  toggleParam,
  withoutText,
  withPage,
  withParam,
  type ActionSortField,
} from './model'
import {
  ActionRisks,
  ActionStatusChip,
  OverdueMark,
  ResponsibleCell,
  TransfersBadge,
} from './shared'
import { FilterSheet } from '../shared/FilterSheet'
import { useFlushOnApply } from '../shared/flushOnApply'
import mobile from '../shared/Mobile.module.css'
import type { CardColumn } from '../../../components/cardLayout'
import { activeFilters, sortOptions } from '../shared/model'
import { CardList } from '../../../components/ResponsiveTable'
import { SortSelect } from '../shared/SortSelect'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import styles from './Actions.module.css'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Реестр исполнения'

/**
 * «Риски → Реестр исполнения» (FR-A-10): фильтры, сортировка и страница — в адресе, поиск — в
 * состоянии. Список — постранично (ACTIONS_PAGE_SIZE), показатели сервер считает по всему набору.
 */
export function ActionsRegisterPage() {
  return (
    <RiskGate title={TITLE}>
      <Register />
    </RiskGate>
  )
}

interface ColumnDef extends ColumnMeta {
  sort?: ActionSortField
  numeric?: boolean
  render: (row: RiskAction, link: (code: string) => string) => ReactNode
}

const COLUMNS: ColumnDef[] = [
  {
    key: 'code',
    header: 'Код',
    sort: 'code',
    required: true,
    render: (row, link) => (
      <Link to={link(row.code)} className={matrixStyles.nowrap}>
        {row.code}
      </Link>
    ),
  },
  {
    key: 'name',
    header: 'Название',
    required: true,
    render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
  },
  { key: 'type', header: 'Тип', render: (row) => dash(row.action_type?.name) },
  { key: 'risks', header: 'Риски', render: (row) => <ActionRisks risks={row.risks} /> },
  {
    key: 'responsible',
    header: 'Ответственный',
    render: (row) => <ResponsibleCell action={row} />,
  },
  {
    key: 'due_plan',
    header: 'Срок (план)',
    sort: 'due_plan',
    render: (row) => <span className={matrixStyles.nowrap}>{dateRu(row.due_plan)}</span>,
  },
  {
    key: 'due_fact',
    header: 'Срок (факт)',
    render: (row) => <span className={matrixStyles.nowrap}>{dateRu(row.due_fact)}</span>,
  },
  {
    key: 'status',
    header: 'Статус',
    sort: 'status',
    render: (row) => <ActionStatusChip status={row.status} />,
  },
  {
    key: 'overdue',
    header: 'Просрочка',
    sort: 'overdue_days',
    render: (row) => <OverdueMark overdue={row.overdue} days={row.overdue_days} />,
  },
  {
    key: 'transfers',
    header: 'Переносы',
    sort: 'transfers',
    numeric: true,
    render: (row) => <TransfersBadge count={row.transfers} frequent={row.frequent_transfers} />,
  },
  { key: 'origin', header: 'Происхождение', render: (row) => ORIGIN_LABELS[row.origin] },
]

/** Наименьшая ширина реестра без заданных ширин — на столбец (1500 px на 11 столбцов). */
const REGISTRY_COLUMN_MIN = 1500 / COLUMNS.length

/** Карточка на телефоне: код и название, всегда видны статус, просрочка, ответственный, срок. */
const CARD_LAYOUT = {
  title: ['code', 'name'],
  summary: ['status', 'overdue', 'responsible', 'due_plan'],
}

const SORT_OPTIONS = sortOptions(
  COLUMNS.flatMap((column) =>
    column.sort ? [[column.sort, column.header] as [string, string]] : [],
  ),
)

function cardColumns(
  columns: ColumnDef[],
  link: (path: string) => string,
): CardColumn<RiskAction>[] {
  const toCard = (code: string) => link(`/risk-actions/${code}`)
  return columns.map((column) => ({
    key: column.key,
    header: column.header,
    render: (row: RiskAction) => column.render(row, toCard),
  }))
}

interface FilterState {
  params: URLSearchParams
  q: string
}

interface SortState {
  field: string
  desc: boolean
}

const parseSort = (raw: string | null): SortState => {
  const value = raw || 'code'
  return value.startsWith('-')
    ? { field: value.slice(1), desc: true }
    : { field: value, desc: false }
}

const nextSort = (current: SortState, field: ActionSortField) =>
  current.field === field ? (current.desc ? field : `-${field}`) : field

function Register() {
  const canEdit = useCanEdit()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const page = pageOf(params)
  const search = useMemo(() => actionSearch(params, q, page), [params, q, page])
  const sort = parseSort(params.get('sort'))
  const [creating, setCreating] = useState(false)
  const download = useDownload()
  const path = useContourPath()
  const phone = usePhoneLayout()
  const base = path('')
  const list = useQuery({
    queryKey: RAK.list(search),
    queryFn: () => fetchActions(search),
    placeholderData: keepPreviousData,
  })
  // Настройка столбцов (спринт 25): скрытые — и в карточках, ширины — только в таблице.
  const columnsState = useTableColumns('risk.actions', COLUMNS)
  const visible = columnsState.visible
  const [tableRef, sizing] = useColumnSizing({
    columns: visible,
    widths: columnsState.widths,
    setWidth: columnsState.setWidth,
    enabled: !phone,
    contentKey: (list.data?.items.length ?? 0) > 0,
  })
  const cardCols = useMemo(() => cardColumns(visible, (to) => `${base}${to}`), [visible, base])
  // Смена фильтров, сортировки или поиска — с первой страницы.
  const update = useCallback(
    (next: URLSearchParams) => setParams(withPage(withoutText(next), 1), { replace: true }),
    [setParams],
  )
  const changeQ = useCallback(
    (value: string) => {
      setQ(value)
      setParams((prev) => withPage(prev, 1), { replace: true })
    },
    [setParams],
  )
  const tableTop = useRef<HTMLDivElement>(null)
  const goToPage = (next: number) => {
    setParams(withPage(params, next))
    tableTop.current?.scrollIntoView?.({ block: 'start' })
    tableTop.current?.focus({ preventScroll: true })
  }
  // Старая ссылка с текстом в адресе (?q=…): текст из адреса убираем, в поиск он не попадает.
  useEffect(() => {
    if (params.has('q')) update(params)
  }, [params, update])

  const items = list.data?.items
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / ACTIONS_PAGE_SIZE))
  // Страница за пределами набора (ссылка устарела, набор сократился) — на последнюю.
  const outOfRange = list.data !== undefined && !list.isPlaceholderData && page > pages
  useEffect(() => {
    if (outOfRange) setParams((prev) => withPage(prev, pages), { replace: true })
  }, [outOfRange, pages, setParams])
  const from = total === 0 ? 0 : (page - 1) * ACTIONS_PAGE_SIZE + 1
  const to = Math.min(page * ACTIONS_PAGE_SIZE, total)
  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE}>
        <Link to={path('/risk-unassigned')}>Неназначенные</Link>
        <Button
          variant="secondary"
          disabled={download.pending}
          title="В выгрузку попадают фильтры: статус, происхождение, риск"
          onClick={() =>
            void download.run(() =>
              downloadActionsXlsx({
                status: params.getAll('status') as ActionStatus[],
                origin: params.getAll('origin') as ActionOrigin[],
                risk: params.getAll('risk_code'),
              }),
            )
          }
        >
          Выгрузить в Excel
        </Button>
        {canEdit ? (
          <Button variant="accent" onClick={() => setCreating(true)}>
            Создать мероприятие
          </Button>
        ) : null}
      </PageHead>

      {list.data ? <Metrics metrics={list.data.metrics} /> : null}
      <ControlPanel
        active={activeFilters(params, Number(Boolean(q)))}
        onReset={() => {
          setQ('')
          update(withParam(new URLSearchParams(), 'sort', params.getAll('sort')))
        }}
      >
        {phone ? (
          <div className={mobile.controls}>
            <FilterSheet<FilterState>
              count={activeFilters(params, Number(Boolean(q)))}
              value={{ params, q }}
              onApply={(next) => {
                setQ(next.q)
                update(next.params)
              }}
              reset={(draft) => {
                const sortValue = draft.params.get('sort')
                return { params: new URLSearchParams(sortValue ? { sort: sortValue } : {}), q: '' }
              }}
            >
              {(draft, setDraft) => (
                <Filters
                  params={draft.params}
                  onChange={(next) => setDraft((current) => ({ ...current, params: next }))}
                  q={draft.q}
                  onQ={(value) => setDraft((current) => ({ ...current, q: value }))}
                />
              )}
            </FilterSheet>
            <SortSelect
              value={params.get('sort') || 'code'}
              options={SORT_OPTIONS}
              onChange={(value) => update(withParam(params, 'sort', [value]))}
            />
          </div>
        ) : (
          <Filters params={params} onChange={update} q={q} onQ={changeQ} />
        )}
      </ControlPanel>

      <Card>
        <div
          ref={tableTop}
          tabIndex={-1}
          className={matrixStyles.section}
          aria-label="Список мероприятий"
          role="region"
        >
          <div className={matrixStyles.sectionHead}>
            <div className={matrixStyles.counters} role="status">
              {list.data ? <span>Найдено мероприятий: {total}</span> : null}
              {list.data && pages > 1 ? (
                <span>
                  Показаны {from}–{to}
                </span>
              ) : null}
              {list.isFetching && list.data ? (
                <span className={matrixStyles.meta}>Обновляем…</span>
              ) : null}
            </div>
            <ColumnsButton state={columnsState} />
          </div>
          <ErrorLine error={list.error} />
          {list.isLoading ? <Loading text="Загружаем реестр исполнения…" /> : null}
          {items && phone ? (
            <CardList<RiskAction>
              label="Реестр исполнения"
              columns={cardCols}
              rows={items}
              rowKey={(row) => row.code}
              card={CARD_LAYOUT}
              emptyText="Мероприятий по условиям фильтра нет"
              rowClassName={(row) => row.frequent_transfers && styles.frequentCard}
            />
          ) : null}
          {items && !phone ? (
            <div className={matrixStyles.scroll}>
              <table
                ref={tableRef}
                className={cx(
                  tableStyles.table,
                  styles.registry,
                  sizing.fixed && tableStyles.fixed,
                )}
                style={
                  sizing.tableStyle ?? {
                    minWidth: Math.round(REGISTRY_COLUMN_MIN * visible.length),
                  }
                }
                aria-label="Реестр исполнения"
              >
                <ColGroup columns={visible} sizing={sizing} />
                <thead>
                  <tr>
                    {visible.map((column) => (
                      <HeaderCell
                        key={column.key}
                        column={column}
                        sizing={sizing}
                        sort={sort}
                        onSort={(field) =>
                          update(withParam(params, 'sort', [nextSort(sort, field)]))
                        }
                      />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.length === 0 ? (
                    <tr>
                      <td colSpan={visible.length} className={tableStyles.empty}>
                        Мероприятий по условиям фильтра нет
                      </td>
                    </tr>
                  ) : (
                    items.map((row) => (
                      <Row key={row.code} row={row} columns={visible} fixed={sizing.fixed} />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
          {list.data && pages > 1 ? (
            <nav className={styles.pager} aria-label="Страницы реестра исполнения">
              <Button variant="secondary" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
                Назад
              </Button>
              <span className={matrixStyles.meta}>
                Страница {page} из {pages}
              </span>
              <Button
                variant="secondary"
                disabled={page >= pages}
                onClick={() => goToPage(page + 1)}
              >
                Вперёд
              </Button>
            </nav>
          ) : null}
        </div>
      </Card>
      {creating ? <CreateActionModal onClose={() => setCreating(false)} /> : null}
    </div>
  )
}

/** Показатели по отфильтрованному набору (пересчитываются сервером при смене фильтра). */
function Metrics({ metrics }: { metrics: RiskActionMetrics }) {
  return (
    <Card>
      <section className={styles.metrics} aria-label="Показатели исполнения">
        <Metric label="Доля в срок" value={percentRu(metrics.on_time_share)} />
        <Metric label="Просрочено" value={metrics.overdue} delta={`из ${metrics.total}`} />
        <Metric label="Без ответственного" value={metrics.without_responsible} />
        <Metric label="Среднее число переносов" value={decimalRu(metrics.avg_transfers)} />
      </section>
    </Card>
  )
}

function HeaderCell({
  column,
  sizing,
  sort,
  onSort,
}: {
  column: ColumnDef
  sizing: ColumnSizing
  sort: SortState
  onSort: (field: ActionSortField) => void
}) {
  const className = cx(tableStyles.th, column.numeric && tableStyles.numeric)
  const resizer = <ColumnResizer column={column} sizing={sizing} />
  const title = sizing.fixed ? column.header : undefined
  // Имя заголовка — подпись столбца (без подписи разделителя ширины внутри).
  const label = sizing.resizable(column) ? column.header : undefined
  if (!column.sort)
    return (
      <th className={className} data-col={column.key} title={title} aria-label={label}>
        {column.header}
        {resizer}
      </th>
    )
  const field = column.sort
  const active = sort.field === field
  return (
    <th
      className={className}
      data-col={column.key}
      title={title}
      aria-label={label}
      aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
    >
      <button type="button" className={matrixStyles.sortButton} onClick={() => onSort(field)}>
        {column.header}
        {active ? <span aria-hidden="true">{sort.desc ? '↓' : '↑'}</span> : null}
      </button>
      {resizer}
    </th>
  )
}

const Row = memo(function Row({
  row,
  columns,
  fixed,
}: {
  row: RiskAction
  columns: ColumnDef[]
  fixed: boolean
}) {
  const path = useContourPath()
  const link = (code: string) => path(`/risk-actions/${code}`)
  return (
    <tr className={cx(row.frequent_transfers && styles.frequentRow)}>
      {columns.map((column) => {
        const value = column.render(row, link)
        return (
          <td
            key={column.key}
            className={cx(tableStyles.td, column.numeric && tableStyles.numeric)}
            title={fixed && typeof value === 'string' ? value : undefined}
          >
            {value}
          </td>
        )
      })}
    </tr>
  )
})

// ---------- фильтры ----------

function Toggle({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button type="button" className={matrixStyles.toggle} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  )
}

const Filters = memo(function Filters({
  params,
  onChange,
  q,
  onQ,
}: {
  params: URLSearchParams
  onChange: (next: URLSearchParams) => void
  q: string
  onQ: (value: string) => void
}) {
  const entities = useLegalEntities()
  const subdivisions = useSubdivisionOptions()
  const positions = usePositionOptions()
  const multi = (key: ActionListParam) => ({
    value: params.getAll(key),
    onChange: (values: string[]) => onChange(withParam(params, key, values)),
  })
  const has = (key: ActionListParam, value: string) => params.getAll(key).includes(value)
  const toggle = (key: ActionListParam, value: string) => onChange(toggleParam(params, key, value))
  const flag = (key: ActionListParam, value: string, label: string) => (
    <Toggle
      pressed={params.get(key) === value}
      onClick={() => onChange(withParam(params, key, params.get(key) === value ? [] : [value]))}
    >
      <Chip tone={params.get(key) === value ? 'input' : 'neutral'}>{label}</Chip>
    </Toggle>
  )
  const filtered = [...params.keys()].some((key) => key !== 'sort' && key !== 'page') || Boolean(q)

  return (
    <Card>
      <div className={matrixStyles.section} role="search" aria-label="Фильтры реестра исполнения">
        <div className={matrixStyles.grid}>
          <SearchField value={q} onCommit={onQ} />
          <MultiFilter
            label="Ответственный (должность)"
            options={positions.options}
            {...multi('responsible')}
          />
          <MultiFilter
            label="Подразделение ответственного"
            options={subdivisions.options}
            {...multi('subdivision_id')}
          />
          <MultiFilter label="Юрлицо" options={entities.options} {...multi('legal_entity_id')} />
          <MultiFilter
            label="Владелец риска (должность)"
            options={positions.options}
            {...multi('owner_position_key')}
          />
          <Select
            label="Слитые мероприятия"
            options={[
              { value: '', label: 'Скрыть' },
              { value: 'include', label: 'Показать' },
              { value: 'only', label: 'Только слитые' },
            ]}
            value={params.get('merged') ?? ''}
            onChange={(event) => onChange(withParam(params, 'merged', [event.target.value]))}
          />
        </div>
        <div className={matrixStyles.toggles} role="group" aria-label="Статус">
          <span className={matrixStyles.toggleLabel}>Статус</span>
          {ACTION_STATUSES.map((status) => (
            <Toggle
              key={status}
              pressed={has('status', status)}
              onClick={() => toggle('status', status)}
            >
              <Chip tone={has('status', status) ? 'input' : 'neutral'}>
                {ACTION_STATUS_LABELS[status]}
              </Chip>
            </Toggle>
          ))}
        </div>
        <div className={matrixStyles.toggles} role="group" aria-label="Зона риска">
          <span className={matrixStyles.toggleLabel}>Зона риска</span>
          {ZONE_ORDER.map((zone) => (
            <Toggle key={zone} pressed={has('zone', zone)} onClick={() => toggle('zone', zone)}>
              <Chip tone={has('zone', zone) ? zoneTone(zone) : 'neutral'}>{zoneLabel(zone)}</Chip>
            </Toggle>
          ))}
        </div>
        <div className={matrixStyles.toggles} role="group" aria-label="Происхождение">
          <span className={matrixStyles.toggleLabel}>Происхождение</span>
          {ORIGINS.map((origin) => (
            <Toggle
              key={origin}
              pressed={has('origin', origin)}
              onClick={() => toggle('origin', origin)}
            >
              <Chip tone={has('origin', origin) ? 'input' : 'neutral'}>
                {ORIGIN_LABELS[origin]}
              </Chip>
            </Toggle>
          ))}
        </div>
        <div className={matrixStyles.toggles} role="group" aria-label="Исполнение">
          <span className={matrixStyles.toggleLabel}>Исполнение</span>
          {flag('overdue', 'true', 'Просрочено')}
          {flag('has_responsible', 'false', 'Без ответственного')}
          {flag('frequent_transfers', 'true', 'Частые переносы')}
        </div>
        {params.getAll('risk_code').length > 0 ? (
          <div className={matrixStyles.toolbar}>
            <span className={matrixStyles.meta}>Риск: {params.getAll('risk_code').join(', ')}</span>
            <Button variant="text" onClick={() => onChange(withParam(params, 'risk_code', []))}>
              Все риски
            </Button>
          </div>
        ) : null}
        {filtered ? (
          <div className={matrixStyles.toolbar}>
            <Button
              variant="text"
              onClick={() => {
                const sortValue = params.get('sort')
                onQ('')
                onChange(new URLSearchParams(sortValue ? { sort: sortValue } : {}))
              }}
            >
              Сбросить фильтры
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  )
})

/** Поиск по коду и названию: в запрос — после паузы ввода, в адрес не попадает. */
function SearchField({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [synced, setSynced] = useState(value)
  if (value !== synced) {
    setSynced(value)
    setDraft(value)
  }
  useEffect(() => {
    if (draft.trim() === value) return
    const timer = window.setTimeout(() => onCommit(draft.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [draft, value, onCommit])
  // «Применить» в панели фильтров — без ожидания паузы ввода.
  useFlushOnApply(() => {
    if (draft.trim() !== value) onCommit(draft.trim())
  })
  return (
    <Input
      label="Поиск по коду и названию"
      type="search"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
    />
  )
}
