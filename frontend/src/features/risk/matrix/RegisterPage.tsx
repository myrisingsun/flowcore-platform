import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { memo, useCallback, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { fetchRisks, RMK, type RiskRow } from '../../../api/riskMatrix'
import { downloadRegistryXlsx, downloadV3Book } from '../../../api/riskExport'
import {
  Button,
  Card,
  Chip,
  ColGroup,
  ColumnResizer,
  ColumnsButton,
  ControlPanel,
  type ColumnMeta,
  useColumnSizing,
  useTableColumns,
} from '../../../components'
import tableStyles from '../../../components/Table.module.css'
import type { ColumnSizing } from '../../../components/useColumnSizing'
import { cx } from '../../../components/cx'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { BulkModal, type BulkOp } from './BulkModal'
import { CreateRiskModal } from './CreateRiskModal'
import { Filters, FiltersSheet } from './RiskFilters'
import {
  apiSearch,
  BULK_MAX,
  NO_TEXT,
  TEXT_PARAMS,
  withoutText,
  type TextFilters,
  dash,
  dateRu,
  nextSort,
  parseSort,
  withParam,
  ZONE_ORDER,
  zoneLabel,
  zoneTone,
  type SortField,
  type SortState,
} from './model'
import { ErrorLine, FlagsBadge, Loading, PageHead, RiskGate, ZoneChip } from './shared'
import { positionName, positionPlace } from '../linking/model'
import { PlanGapChip } from '../actions/shared'
import { useCanEdit } from '../../useCanEdit'
import { BulkBar } from '../shared/BulkBar'
import type { CardColumn } from '../../../components/cardLayout'
import { activeFilters, sortOptions } from '../shared/model'
import { CardList } from '../../../components/ResponsiveTable'
import { SortSelect } from '../shared/SortSelect'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import mobile from '../shared/Mobile.module.css'
import styles from './Risk.module.css'

const TITLE = 'Реестр рисков'
const V3_FILTERS_HINT =
  'В книгу попадают фильтры: юрлицо, зона, владелец; остальные фильтры реестра не применяются'

/** «Риски → Реестр рисков» (FR-R-01, FR-R-12): фильтры и сортировка — в адресе страницы. */
export function RegisterPage() {
  return (
    <RiskGate title={TITLE}>
      <Register />
    </RiskGate>
  )
}

interface ColumnDef extends ColumnMeta {
  sort?: SortField
  numeric?: boolean
  render: (row: RiskRow, link: (code: string) => string) => ReactNode
}

const clamp = (value: string | null) => <span className={styles.clamp}>{dash(value)}</span>

/** Все поля v3 и вычисляемые: приоритет, балл, зона (FR-R-01). */
const COLUMNS: ColumnDef[] = [
  {
    key: 'code',
    header: 'Код',
    sort: 'code',
    required: true,
    render: (row, link) => (
      <Link to={link(row.code)} className={styles.nowrap}>
        {row.code}
      </Link>
    ),
  },
  {
    key: 'name',
    header: 'Название',
    sort: 'name',
    required: true,
    render: (row) => clamp(row.name),
  },
  { key: 'source', header: 'Источник', sort: 'source', render: (row) => dash(row.source?.name) },
  {
    key: 'category',
    header: 'Категория',
    sort: 'category',
    render: (row) => dash(row.category?.name),
  },
  { key: 'scenario', header: 'Сценарий', render: (row) => clamp(row.scenario) },
  { key: 'legal_basis', header: 'Нормативная база', render: (row) => clamp(row.legal_basis) },
  {
    key: 'types',
    header: 'Последствия',
    render: (row) => dash(row.consequence_codes.join(', ')),
  },
  {
    key: 'level',
    header: 'Уровень',
    sort: 'level',
    numeric: true,
    render: (row) => dash(row.current?.level),
  },
  {
    key: 'probability',
    header: 'Вероятность',
    sort: 'probability',
    render: (row) => dash(row.current?.probability_code),
  },
  {
    key: 'priority',
    header: 'Приоритет',
    sort: 'priority',
    render: (row) => <ZoneChip code={row.current?.priority_code} zone={row.current?.zone_code} />,
  },
  {
    key: 'score',
    header: 'Балл',
    sort: 'score',
    numeric: true,
    render: (row) => dash(row.current?.score),
  },
  {
    key: 'zone',
    header: 'Зона',
    sort: 'zone',
    render: (row) =>
      row.current ? (
        <Chip tone={zoneTone(row.current.zone_code)}>{zoneLabel(row.current.zone_code)}</Chip>
      ) : (
        '—'
      ),
  },
  { key: 'measures', header: 'Меры', render: (row) => clamp(row.measures_text) },
  { key: 'owner', header: 'Владелец', sort: 'owner', render: (row) => clamp(row.owner_text) },
  {
    key: 'owner_position',
    header: 'Должность владельца',
    render: (row) =>
      row.owner_position ? (
        <span className={styles.clamp}>
          {[positionName(row.owner_position), positionPlace(row.owner_position)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      ) : (
        '—'
      ),
  },
  {
    key: 'owner_vacant',
    header: 'Вакансия',
    render: (row) =>
      row.owner_vacant ? (
        <Chip tone="undefined">Не назначен</Chip>
      ) : row.owner_position ? (
        'Назначен'
      ) : (
        '—'
      ),
  },
  { key: 'control', header: 'Внутренний контроль', render: (row) => clamp(row.control_text) },
  { key: 'oversight', header: 'Внешний надзор', render: (row) => clamp(row.oversight_text) },
  { key: 'kri', header: 'KRI', render: (row) => clamp(row.kri_text) },
  { key: 'links', header: 'Связи', render: (row) => clamp(row.links_text) },
  {
    key: 'processes',
    header: 'Процессы',
    render: (row) => <span className={styles.nowrap}>{dash(row.process_numbers.join(', '))}</span>,
  },
  {
    key: 'status',
    header: 'Статус',
    sort: 'status',
    render: (row) => (row.deleted ? <Chip tone="undefined">Удалён</Chip> : dash(row.status?.name)),
  },
  {
    key: 'origin',
    header: 'Происхождение',
    sort: 'origin',
    render: (row) => dash(row.origin?.name),
  },
  {
    key: 'target',
    header: 'Целевая',
    render: (row) =>
      row.target.priority_code ? (
        <ZoneChip code={row.target.priority_code} zone={row.target.zone_code} />
      ) : (
        '—'
      ),
  },
  {
    key: 'target_due',
    header: 'Срок',
    sort: 'target_due',
    render: (row) => <span className={styles.nowrap}>{dateRu(row.target.due)}</span>,
  },
  {
    key: 'entities',
    header: 'Юрлица',
    render: (row) =>
      row.legal_entity_ids.length === 0 ? 'Все' : `Исключения: ${row.legal_entity_ids.length}`,
  },
  {
    key: 'flags',
    header: 'Флаги',
    render: (row) => <FlagsBadge count={row.flag_count} kinds={row.flag_kinds} />,
  },
  {
    key: 'no_plan',
    header: 'План',
    render: (row) => (row.no_plan ? <PlanGapChip gaps={row.plan_gaps} /> : '—'),
  },
  {
    key: 'updated',
    header: 'Изменён',
    sort: 'updated_at',
    render: (row) => <span className={styles.nowrap}>{dateRu(row.updated_at)}</span>,
  },
]

/** Столбец выбора строк — служебный: не настраивается, ширина — естественная. */
const SELECT_COLUMN: ColumnMeta = { key: 'select', header: '' }
/** Наименьшая ширина реестра без заданных ширин — на столбец (2400 px на 29 столбцов). */
const REGISTRY_COLUMN_MIN = 2400 / COLUMNS.length

/** Карточка на телефоне: код и название, всегда видны зона, статус, должность владельца, срок. */
const CARD_LAYOUT = {
  title: ['code', 'name'],
  summary: ['zone', 'status', 'owner_position', 'target_due'],
}

/** Сортировка списка карточек — те же поля, что у заголовков колонок. */
const SORT_OPTIONS = sortOptions(
  COLUMNS.flatMap((column) =>
    column.sort ? [[column.sort, column.header] as [string, string]] : [],
  ),
)

type SelectionAction = { type: 'toggle'; code: string } | { type: 'set'; codes: string[] }

function selection(current: Set<string>, action: SelectionAction): Set<string> {
  if (action.type === 'set') return new Set(action.codes)
  const next = new Set(current)
  if (next.has(action.code)) next.delete(action.code)
  else next.add(action.code)
  return next
}

function Register() {
  // Гость читает реестр: без создания, отметки строк и массовых операций (ADR-22).
  const canEdit = useCanEdit()
  const [params, setParams] = useSearchParams()
  const [text, setText] = useState<TextFilters>(NO_TEXT)
  const search = useMemo(() => apiSearch(params, text), [params, text])
  const sort = parseSort(params.get('sort'))
  // dispatch стабилен — строки (memo) не перерисовываются при отметке соседней строки.
  const [selected, select] = useReducer(selection, new Set<string>())
  const [creating, setCreating] = useState(false)
  const [bulk, setBulk] = useState<BulkOp | null>(null)
  const download = useDownload()
  const phone = usePhoneLayout()
  const link = useContourPath()

  const list = useQuery({
    queryKey: RMK.list(search),
    queryFn: () => fetchRisks(search),
    placeholderData: keepPreviousData,
  })
  const items = list.data?.items
  const selectable = useMemo(
    () => (canEdit ? (items ?? []).filter((row) => !row.deleted).map((row) => row.code) : []),
    [items, canEdit],
  )
  const chosen = selectable.filter((code) => selected.has(code))
  const allChosen = selectable.length > 0 && chosen.length === selectable.length
  // Настройка столбцов (спринт 25): скрытые — и в карточках, ширины — только в таблице.
  const columnsState = useTableColumns('risk.register', COLUMNS)
  const visible = columnsState.visible
  const sized = useMemo(() => (canEdit ? [SELECT_COLUMN, ...visible] : visible), [visible, canEdit])
  const [tableRef, sizing] = useColumnSizing({
    columns: sized,
    widths: columnsState.widths,
    setWidth: columnsState.setWidth,
    enabled: !phone,
    contentKey: (items?.length ?? 0) > 0,
  })
  // Колонки и выбор карточек — стабильны: отметка одной карточки перерисовывает только её.
  const base = link('')
  const cardCols = useMemo(() => cardColumns(visible, (to) => `${base}${to}`), [visible, base])
  const toggleRow = useCallback(
    (row: RiskRow) => select({ type: 'toggle', code: row.code }),
    [select],
  )
  const cardSelection = useMemo(
    () => ({
      isSelected: (row: RiskRow) => selected.has(row.code),
      onToggle: toggleRow,
      isDisabled: (row: RiskRow) => row.deleted,
      label: (row: RiskRow) => `Выбрать ${row.code}`,
    }),
    [selected, toggleRow],
  )
  const tooMany = chosen.length > BULK_MAX

  const update = useCallback(
    (next: URLSearchParams) => setParams(withoutText(next), { replace: true }),
    [setParams],
  )
  // «Показывать удалённые» — у таблицы, а не на панели: на виду и в число не входит
  const active = activeFilters(
    withParam(params, 'deleted', []),
    Number(Boolean(text.q)) + Number(Boolean(text.owner)),
  )
  const resetFilters = () => {
    setText(NO_TEXT)
    const kept = withParam(new URLSearchParams(), 'sort', params.getAll('sort'))
    update(withParam(kept, 'deleted', params.getAll('deleted')))
  }
  // Старая ссылка с текстом в адресе (?q=…): текст убираем из адреса, в поиск он не попадает.
  useEffect(() => {
    if (TEXT_PARAMS.some((key) => params.has(key))) update(params)
  }, [params, update])

  return (
    <div className={styles.page}>
      <PageHead title={TITLE}>
        {/* Выгрузки — с текущими фильтрами, включая текстовые из состояния экрана. */}
        <Button
          variant="secondary"
          disabled={download.pending}
          onClick={() => void download.run(() => downloadRegistryXlsx(search))}
        >
          Выгрузить в Excel
        </Button>
        <Button
          variant="secondary"
          disabled={download.pending}
          title={V3_FILTERS_HINT}
          aria-description={V3_FILTERS_HINT}
          onClick={() =>
            void download.run(() =>
              downloadV3Book({
                legal_entity_id: params.getAll('legal_entity_id').map(Number),
                zone: ZONE_ORDER.filter((zone) => params.getAll('zone').includes(zone)),
                owner: text.owner || null,
                owner_position_key: params.getAll('owner_position_key'),
              }),
            )
          }
        >
          Книга v3+ по фильтрам
        </Button>
        {canEdit ? (
          <Button variant="accent" onClick={() => setCreating(true)}>
            Создать риск
          </Button>
        ) : null}
      </PageHead>

      <ControlPanel active={active} onReset={resetFilters}>
        {phone ? (
          <div className={mobile.controls}>
            <FiltersSheet params={params} onChange={update} text={text} onText={setText} />
            <SortSelect
              value={params.get('sort') || 'code'}
              options={SORT_OPTIONS}
              onChange={(value) => update(withParam(params, 'sort', [value]))}
            />
          </div>
        ) : (
          <Filters params={params} onChange={update} text={text} onText={setText} />
        )}
      </ControlPanel>

      <Card>
        <div className={styles.section}>
          <div className={styles.sectionHead}>
            <div className={styles.counters} role="status">
              {list.data ? <span>Найдено рисков: {list.data.total}</span> : null}
              {list.isFetching && list.data ? (
                <span className={styles.meta}>Обновляем…</span>
              ) : null}
            </div>
            <div className={styles.headTools}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={params.get('deleted') === 'include'}
                  onChange={(event) =>
                    update(withParam(params, 'deleted', event.target.checked ? ['include'] : []))
                  }
                />
                Показывать удалённые
              </label>
              <ColumnsButton state={columnsState} />
            </div>
          </div>

          {chosen.length > 0 ? (
            <BulkBar label="Массовые операции">
              <span>Выбрано: {chosen.length}</span>
              {(
                [
                  ['owner', 'Сменить владельца'],
                  ['status', 'Сменить статус'],
                  ['entities', 'Применимость к юрлицам'],
                ] as Array<[BulkOp, string]>
              ).map(([op, label]) => (
                <Button
                  key={op}
                  variant="secondary"
                  disabled={tooMany}
                  aria-describedby={tooMany ? 'risk-bulk-limit' : undefined}
                  onClick={() => setBulk(op)}
                >
                  {label}
                </Button>
              ))}
              {tooMany ? (
                <span id="risk-bulk-limit" role="status" className={styles.error}>
                  За раз — не больше {BULK_MAX} рисков. Снимите отметку с части строк.
                </span>
              ) : null}
              <Button variant="text" onClick={() => select({ type: 'set', codes: [] })}>
                Снять выбор
              </Button>
            </BulkBar>
          ) : null}

          <ErrorLine error={list.error} />
          {list.isLoading ? <Loading text="Загружаем реестр…" /> : null}
          {items && phone ? (
            <>
              {selectable.length > 0 ? (
                <label className={styles.switch}>
                  <input
                    type="checkbox"
                    checked={allChosen}
                    onChange={() => select({ type: 'set', codes: allChosen ? [] : selectable })}
                  />
                  Выбрать все
                </label>
              ) : null}
              <CardList<RiskRow>
                label="Реестр рисков"
                columns={cardCols}
                rows={items}
                rowKey={(row) => row.code}
                card={CARD_LAYOUT}
                emptyText="Рисков по условиям фильтра нет"
                rowClassName={(row) => row.deleted && styles.deleted}
                selection={canEdit ? cardSelection : undefined}
              />
            </>
          ) : null}
          {items && !phone ? (
            <div className={styles.scroll}>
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
                aria-label="Реестр рисков"
              >
                <ColGroup columns={sized} sizing={sizing} />
                <thead>
                  <tr>
                    {canEdit ? (
                      <th className={tableStyles.th} data-col={SELECT_COLUMN.key}>
                        <input
                          type="checkbox"
                          className={styles.check}
                          aria-label="Выбрать все"
                          checked={allChosen}
                          onChange={() =>
                            select({ type: 'set', codes: allChosen ? [] : selectable })
                          }
                        />
                      </th>
                    ) : null}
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
                      <td colSpan={sized.length} className={tableStyles.empty}>
                        Рисков по условиям фильтра нет
                      </td>
                    </tr>
                  ) : (
                    items.map((row) => (
                      <Row
                        key={row.code}
                        row={row}
                        columns={visible}
                        fixed={sizing.fixed}
                        selected={selected.has(row.code)}
                        onToggle={canEdit ? select : undefined}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </Card>

      {creating ? <CreateRiskModal onClose={() => setCreating(false)} /> : null}
      {bulk ? (
        <BulkModal
          op={bulk}
          codes={chosen}
          onClose={() => setBulk(null)}
          onDone={() => {
            setBulk(null)
            select({ type: 'set', codes: [] })
          }}
        />
      ) : null}
    </div>
  )
}

/** Колонки реестра для карточек: ссылка на карточку риска — в контуре. */
function cardColumns(columns: ColumnDef[], link: (path: string) => string): CardColumn<RiskRow>[] {
  const toCard = (code: string) => link(`/risks/${code}`)
  return columns.map((column) => ({
    key: column.key,
    header: column.header,
    render: (row: RiskRow) => column.render(row, toCard),
  }))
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
  onSort: (field: SortField) => void
}) {
  const active = column.sort !== undefined && sort.field === column.sort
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
  return (
    <th
      className={className}
      data-col={column.key}
      title={title}
      aria-label={label}
      aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
    >
      <button type="button" className={styles.sortButton} onClick={() => onSort(field)}>
        {column.header}
        {active ? <span aria-hidden="true">{sort.desc ? '↓' : '↑'}</span> : null}
      </button>
      {resizer}
    </th>
  )
}

/** Строка реестра: перерисовывается только при смене данных риска или отметки выбора. */
const Row = memo(function Row({
  row,
  columns,
  fixed,
  selected,
  onToggle,
}: {
  row: RiskRow
  columns: ColumnDef[]
  fixed: boolean
  selected: boolean
  /** Нет — строка без отметки (гость) */
  onToggle?: (action: SelectionAction) => void
}) {
  const link = useContourPath()
  const toCard = (code: string) => link(`/risks/${code}`)
  return (
    <tr className={cx(selected && styles.selectedRow, row.deleted && styles.deleted)}>
      {onToggle ? (
        <td className={tableStyles.td}>
          <input
            type="checkbox"
            className={styles.check}
            aria-label={`Выбрать ${row.code}`}
            checked={selected}
            disabled={row.deleted}
            onChange={() => onToggle({ type: 'toggle', code: row.code })}
          />
        </td>
      ) : null}
      {columns.map((column) => {
        const value = column.render(row, toCard)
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
