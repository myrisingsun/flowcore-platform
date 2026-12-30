import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { downloadProcessesXlsx, fetchProcessTree, PK, type Process } from '../../api/processes'
import { errorText } from '../../api/reference'
import { fetchProcessProfiles, RLK } from '../../api/riskLinking'
import {
  Button,
  Card,
  ColumnsButton,
  ControlPanel,
  Input,
  Select,
  Tabs,
  useTableColumns,
  useToast,
} from '../../components'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { PanZoom } from '../orgchart/PanZoom'
import type { PaperFormat } from '../orgchart/pdf/pages'
import { screenTheme } from '../orgchart/theme'
import { useServiceNames } from '../settings/useServiceNames'
import { resolveLogoSrc } from '../branding/useBranding'
import { useContour } from '../contour/useContour'
import { useCanEdit } from '../useCanEdit'
import { useDownload } from '../useDownload'
import { buildMapLayout, type RiskMark } from './layout'
import { MAP_FIELDS_ID, mapFieldsOf } from './mapFields'
import { MapContent } from './MapSvg'
import {
  EMPTY_FILTERS,
  findMatches,
  flatten,
  hasDetailParams,
  isActive,
  levelOf,
  readDetails,
  toggleDetail,
  uniqueValues,
  withAncestors,
  writeDetails,
  type MapDetails,
  type ProcessFilters,
} from './model'
import { FillRolesDialog } from './FillRolesDialog'
import { ProcessCard } from './ProcessCard'
import { CreateProcessModal } from './ProcessForm'
import { ProcessList } from './ProcessList'
import styles from './Processes.module.css'

const VIEW_TABS = [
  { id: 'list', label: 'Перечень' },
  { id: 'map', label: 'Карта' },
]
const PAPER_OPTIONS = [
  { value: 'a3', label: 'A3' },
  { value: 'a2', label: 'A2' },
]

export function ProcessesPage() {
  const toast = useToast()
  // ?process=<№ БП> (ссылка из карточки должности) — открыть процесс на карте с карточкой
  // (в адресе — только номер процесса, без ФИО)
  // подробный режим карты — тоже в адресе: details=all (+ closed=…) или open=1.1,2.3
  const [params, setParams] = useSearchParams()
  const selectedNumber = params.get('process')
  const [view, setView] = useState<'list' | 'map'>(() =>
    selectedNumber || hasDetailParams(params) ? 'map' : 'list',
  )
  const [filters, setFilters] = useState<ProcessFilters>(EMPTY_FILTERS)
  const [open, setOpen] = useState<ReadonlySet<string> | null>(null)
  const [paper, setPaper] = useState<PaperFormat>('a3')
  const [exporting, setExporting] = useState(false)
  // новый процесс: родитель выбирается в окне (из панели) или задан (карточка, «+» на карте и в
  // перечне)
  const [creating, setCreating] = useState<{ parent?: Process } | null>(null)
  const [filling, setFilling] = useState(false)
  const canEdit = useCanEdit()
  const addTo = canEdit ? (parent: Process) => setCreating({ parent }) : undefined
  const download = useDownload()
  // телефон: фильтры и действия свёрнуты под кнопку «Фильтры» — холст ближе к началу экрана
  const narrow = usePhoneLayout()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filtersId = useId()
  const showMore = !narrow || filtersOpen

  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  const data = useMemo(() => tree.data ?? [], [tree.data])

  // риски процессов — контур с модулем рисков, любая роль (ADR-22); одним запросом на карту
  const { code: contourCode, riskEnabled } = useContour()
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const profiles = useQuery({
    queryKey: RLK.processes(false),
    queryFn: () => fetchProcessProfiles(false),
    enabled: riskEnabled,
  })
  const risks = useMemo(() => {
    const map = new Map<string, RiskMark>()
    if (riskEnabled)
      for (const p of profiles.data ?? []) map.set(p.number, { total: p.total, zones: p.zones })
    return map
  }, [profiles.data, riskEnabled])

  // снимок режима меняется только при смене его параметров (не при выборе процесса)
  const mode = params.get('details')
  const openParam = params.get('open')
  const closedParam = params.get('closed')
  const details = useMemo(() => {
    const values: Record<string, string | null> = {
      details: mode,
      open: openParam,
      closed: closedParam,
    }
    return readDetails({ get: (key: string) => values[key] ?? null })
  }, [mode, openParam, closedParam])

  // «Поля на карте»: строки подробностей карточек — на экране и в PDF, хранятся у пользователя
  const fieldsState = useTableColumns(MAP_FIELDS_ID, mapFieldsOf(riskEnabled))
  const fields = useMemo(
    () => new Set(fieldsState.visible.map((f) => f.key)),
    [fieldsState.visible],
  )

  const active = isActive(filters)
  const matched = useMemo(
    () => (active ? findMatches(data, filters) : null),
    [active, data, filters],
  )
  const found = matched
    ? matched.size > 0
      ? `Найдено процессов: ${matched.size}`
      : 'Ничего не найдено'
    : undefined
  const visible = useMemo(() => (matched ? withAncestors(data, matched) : null), [data, matched])
  const layout = useMemo(
    () => buildMapLayout(data, { details, risks, fields }),
    [data, details, risks, fields],
  )
  const selected = useMemo(
    () =>
      selectedNumber ? (flatten(data).find((p) => p.number === selectedNumber) ?? null) : null,
    [data, selectedNumber],
  )
  // прочие параметры адреса (режим карты) сохраняются
  const select = (number: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (number) next.set('process', number)
        else next.delete('process')
        return next
      },
      { replace: true },
    )
  const setDetails = (next: MapDetails) =>
    setParams((prev) => writeDetails(prev, next), { replace: true })

  const kinds = useMemo(() => uniqueValues(data, (p) => p.kind), [data])
  const units = useMemo(() => uniqueValues(data, (p) => p.business_unit), [data])
  // по умолчанию раскрыты типы — видны процессы уровня 1
  const openSet = useMemo(
    () => open ?? new Set(data.filter((p) => levelOf(p) === 0).map((p) => p.number)),
    [open, data],
  )

  const set = <K extends keyof ProcessFilters>(key: K, value: ProcessFilters[K]) =>
    setFilters((f) => ({ ...f, [key]: value }))

  const onToggle = (number: string) => {
    const next = new Set(openSet)
    if (!next.delete(number)) next.add(number)
    setOpen(next)
  }

  const exportPdf = async () => {
    setExporting(true)
    try {
      // PDF-генератор — отдельный чанк: не попадает в основной бандл
      const { exportProcessMapPdf } = await import('./pdf/exportMapPdf')
      const logoSrc = await resolveLogoSrc(queryClient, contourCode)
      await exportProcessMapPdf(data, paper, { details, risks, fields }, logoSrc, serviceName)
    } catch {
      toast.show('Не удалось сформировать PDF. Попробуйте ещё раз.')
    } finally {
      setExporting(false)
    }
  }

  const empty = !tree.isLoading && data.length === 0
  // условия под кнопкой «Фильтры» (поиск — на виду)
  const filtersActive = [
    filters.kind !== '',
    filters.businessUnit !== '',
    filters.onlyClarify,
    filters.onlyUnassessed,
    filters.onlyItUnassessed,
  ].filter(Boolean).length
  const searchInput = (
    <Input
      className={styles.grow}
      label="Поиск процесса"
      type="search"
      placeholder="Номер, код карты, название или владелец"
      value={filters.query}
      onChange={(event) => set('query', event.target.value)}
    />
  )

  // матрица связана с должностями только у Застройщика (ADR-46); в строке — после пары
  // «Развернуть всё» / «Свернуть всё»: так действия на 1024 занимают две строки
  const fillButton =
    canEdit && contourCode === 'developer' ? (
      <Button variant="secondary" disabled={data.length === 0} onClick={() => setFilling(true)}>
        Роли из матрицы
      </Button>
    ) : null

  return (
    <>
      <div className={styles.head}>
        <span className="label">Процессы</span>
        <h2 className={styles.title}>Карта процессов</h2>
      </div>

      <ControlPanel active={filtersActive + Number(filters.query.trim() !== '')} found={found}>
        <Card className={styles.toolbar}>
          <div className={styles.row}>
            {/* на телефоне вкладки — одни в своей линии: отступ под подпись не нужен */}
            <div className={narrow ? undefined : 'field-row-action'}>
              <Tabs
                label="Вид"
                items={VIEW_TABS}
                value={view}
                onChange={(id) => setView(id as 'list' | 'map')}
              />
            </div>
            {narrow ? (
              <div className={styles.searchRow}>
                {searchInput}
                <Button
                  className="field-row-action"
                  variant="secondary"
                  aria-expanded={filtersOpen}
                  aria-controls={filtersId}
                  onClick={() => setFiltersOpen((v) => !v)}
                >
                  {filtersActive > 0 ? `Фильтры (${filtersActive})` : 'Фильтры'}
                </Button>
              </div>
            ) : (
              searchInput
            )}
            {showMore ? (
              <div id={filtersId} className={styles.more}>
                <Select
                  className={styles.select}
                  label="Тип"
                  value={filters.kind}
                  options={[
                    { value: '', label: 'Все типы' },
                    ...kinds.map((k) => ({ value: k, label: k })),
                  ]}
                  onChange={(event) => set('kind', event.target.value)}
                />
                <Select
                  className={styles.select}
                  label="Бизнес-юнит"
                  value={filters.businessUnit}
                  options={[
                    { value: '', label: 'Все БЮ' },
                    ...units.map((u) => ({ value: u, label: u })),
                  ]}
                  onChange={(event) => set('businessUnit', event.target.value)}
                />
                {/* флажки — своя линия под полями: без отступа под подпись */}
                <div className={styles.filterChecks}>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={filters.onlyClarify}
                      onChange={(event) => set('onlyClarify', event.target.checked)}
                    />
                    Требует уточнения (владелец / менеджер)
                  </label>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={filters.onlyUnassessed}
                      onChange={(event) => set('onlyUnassessed', event.target.checked)}
                    />
                    Не оценено
                  </label>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={filters.onlyItUnassessed}
                      onChange={(event) => set('onlyItUnassessed', event.target.checked)}
                    />
                    ИТ не оценено
                  </label>
                </div>
              </div>
            ) : null}
          </div>
          <div className={`${styles.row} ${styles.rowActions}`}>
            {showMore ? (
              <>
                {canEdit ? (
                  <Button variant="secondary" onClick={() => setCreating({})}>
                    Добавить процесс
                  </Button>
                ) : null}
                <Button
                  variant="secondary"
                  disabled={download.pending}
                  onClick={() => download.run(downloadProcessesXlsx)}
                >
                  {download.pending ? 'Готовим файл…' : 'Выгрузить Excel'}
                </Button>
                {view === 'list' ? (
                  <>
                    <div className={styles.expandPair}>
                      <Button
                        variant="text"
                        disabled={active}
                        onClick={() => setOpen(new Set(flatten(data).map((p) => p.number)))}
                      >
                        Развернуть всё
                      </Button>
                      <Button variant="text" disabled={active} onClick={() => setOpen(new Set())}>
                        Свернуть всё
                      </Button>
                    </div>
                    {fillButton}
                  </>
                ) : (
                  <>
                    {/* общий режим сбрасывает индивидуальные развороты */}
                    <div className={styles.expandPair}>
                      <Button
                        variant="text"
                        disabled={details.all && details.except.size === 0}
                        onClick={() => setDetails({ all: true, except: new Set() })}
                      >
                        Развернуть всё
                      </Button>
                      <Button
                        variant="text"
                        disabled={!details.all && details.except.size === 0}
                        onClick={() => setDetails({ all: false, except: new Set() })}
                      >
                        Свернуть всё
                      </Button>
                    </div>
                    {fillButton}
                    <ColumnsButton state={fieldsState} label="Поля на карте" />
                    <Select
                      className={styles.selectNarrow}
                      label="Формат"
                      value={paper}
                      options={PAPER_OPTIONS}
                      onChange={(event) => setPaper(event.target.value as PaperFormat)}
                    />
                    <Button disabled={data.length === 0 || exporting} onClick={exportPdf}>
                      {exporting ? 'Формируем PDF…' : 'Выгрузить PDF'}
                    </Button>
                  </>
                )}
              </>
            ) : null}
            {found ? (
              <span className={styles.muted} role="status">
                {found}
              </span>
            ) : null}
          </div>
        </Card>
      </ControlPanel>

      {tree.error ? (
        <p className={styles.error} role="alert">
          {errorText(tree.error)}
        </p>
      ) : null}

      {view === 'list' ? (
        <Card>
          {tree.isLoading ? (
            <p className={styles.muted}>Загрузка перечня…</p>
          ) : empty ? (
            <p className={styles.muted}>
              Нет данных: загрузите карту бизнес-процессов в разделе «Загрузки».
            </p>
          ) : (
            <ProcessList
              tree={data}
              query={filters.query}
              matched={matched}
              visible={visible}
              open={openSet}
              onToggle={onToggle}
              onSelect={select}
              onAdd={addTo}
            />
          )}
        </Card>
      ) : (
        <Card className={styles.canvas}>
          {data.length > 0 ? (
            <PanZoom
              width={layout.width}
              height={layout.height}
              fitKey={`${data.length}|${view}|${details.all}`}
              label="Карта ключевых бизнес-процессов"
              noPanSelector="[data-toggle], [data-add]"
            >
              <MapContent
                layout={layout}
                theme={screenTheme}
                matched={matched}
                selected={selected?.number ?? null}
                onSelect={(p) => select(p.number)}
                onToggle={(p) => setDetails(toggleDetail(details, p.number))}
                onAdd={addTo}
              />
            </PanZoom>
          ) : (
            <div className={styles.state}>
              {tree.isLoading
                ? 'Загрузка карты…'
                : 'Нет данных: загрузите карту бизнес-процессов в разделе «Загрузки».'}
            </div>
          )}
        </Card>
      )}
      {/* key: при переключении процесса вкладка, режим и форма не переносятся */}
      {selected ? (
        <ProcessCard
          key={selected.number}
          process={selected}
          onClose={() => select(null)}
          onOpen={select}
          onAddChild={(parent) => setCreating({ parent })}
        />
      ) : null}
      {filling ? <FillRolesDialog onClose={() => setFilling(false)} /> : null}
      {creating ? (
        <CreateProcessModal
          tree={data}
          parent={creating.parent}
          onClose={() => setCreating(null)}
          onCreated={(number) => {
            setCreating(null)
            // дерево уже перечитано: карточка нового процесса открывается сразу
            select(number)
          }}
        />
      ) : null}
    </>
  )
}
