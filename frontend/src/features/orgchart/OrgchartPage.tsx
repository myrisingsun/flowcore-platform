import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { fetchOrgchart, OK, type OrgChartRoot } from '../../api/orgchart'
import { fetchRequests, fetchVersions, RQK } from '../../api/requests'
import { errorText } from '../../api/reference'
import { Button, Card, ControlPanel, Input, Select, Tabs, useToast } from '../../components'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useServiceNames } from '../settings/useServiceNames'
import { resolveLogoSrc } from '../branding/useBranding'
import { useContour } from '../contour/useContour'
import { fmtDate, fmtDelta, fmtUnits } from '../requests/format'
import { PositionDialog, type PositionTarget } from '../structure/PositionDialog'
import { buildLayout, DEFAULT_ASPECT, type Columns } from './layout'
import { MATRIX_LEGEND, matrixPaths } from './matrix'
import {
  deptId,
  findMatches,
  matchCount,
  occupied,
  rootCounts,
  type Matches,
  type Mode,
} from './model'
import styles from './Orgchart.module.css'
import type { PaperFormat } from './pdf/pages'
import { ZoomCanvas } from './ZoomCanvas'

const MODE_TABS = [
  { id: 'fact', label: 'Факт' },
  { id: 'calc', label: 'Расчёт по запросу' },
]
const SCOPE_TABS = [
  { id: 'company', label: 'Вся компания' },
  { id: 'dept', label: 'Департамент' },
]
const PAPER_OPTIONS = [
  { value: 'a3', label: 'A3' },
  { value: 'a2', label: 'A2' },
]
/** «В ряд»: департаментов (вся компания) или блоков (департамент); в адресе — ?cols=. */
const COLS = [2, 3, 4, 6, 8]
const COLS_OPTIONS = [
  { value: 'auto', label: 'Авто' },
  ...COLS.map((n) => ({ value: String(n), label: String(n) })),
]
const parseCols = (value: string | null): Columns =>
  COLS.includes(Number(value)) ? Number(value) : 'auto'
const NO_MATRIX = 'В загруженной оргструктуре нет матричного подчинения'

export function OrgchartPage() {
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const toast = useToast()
  const contourCode = useContour().code
  // телефон: параметры схемы свёрнуты под кнопку, на экране — поиск и холст
  const narrow = usePhoneLayout()
  const [paramsOpen, setParamsOpen] = useState(false)
  const paramsId = useId()
  const [params, setParams] = useSearchParams()
  const cols = parseCols(params.get('cols'))
  const setCols = (value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (value === 'auto') next.delete('cols')
        else next.set('cols', value)
        return next
      },
      { replace: true },
    )
  // соотношение сторон холста — цель для «Авто» (шаг 0,1: без перестроения на каждый пиксель)
  const [aspect, setAspect] = useState(DEFAULT_ASPECT)
  const onCanvasResize = useCallback((w: number, h: number) => {
    if (w > 0 && h > 0) setAspect(Math.round((w / h) * 10) / 10)
  }, [])

  const [modeChoice, setModeChoice] = useState<Mode>('fact')
  const [scope, setScope] = useState<'company' | 'dept'>('company')
  const [deptName, setDeptName] = useState('')
  const [requestId, setRequestId] = useState('')
  const [versionChoice, setVersionChoice] = useState('')
  const [query, setQuery] = useState('')
  const [withNames, setWithNames] = useState(false)
  // контакты (ADR-16) — только вместе с ФИО; не в URL и localStorage
  const [contactsChoice, setContactsChoice] = useState(false)
  const withContacts = withNames && contactsChoice
  const contactsHintId = useId()
  // матричное подчинение — пунктир и подписи; состояние только здесь, не в URL и localStorage
  const [matrixChoice, setMatrixChoice] = useState(false)
  const matrixHintId = useId()
  const [paper, setPaper] = useState<PaperFormat>('a3')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  // раскрытые списки сотрудников: id прямоугольников должностей (p:<ключ>), без ФИО
  const [staffOpen, setStaffOpen] = useState<ReadonlySet<string>>(new Set())
  const [exporting, setExporting] = useState(false)
  // окно должности: только ключи и название должности, без ФИО
  const [position, setPosition] = useState<PositionTarget | null>(null)

  // ФИО сотрудников — всем ролям (ADR-07); выключение возвращает запрос без with_names.
  const requests = useQuery({
    queryKey: RQK.list({}, 200, 0),
    queryFn: () => fetchRequests({}, 200, 0),
    enabled: modeChoice === 'calc',
  })
  const requestOptions = useMemo(
    () =>
      (requests.data?.items ?? [])
        .filter((r) => r.versions_count > 0)
        .map((r) => ({ value: String(r.id), label: `${r.number} · ${r.object_name}` })),
    [requests.data],
  )
  const versions = useQuery({
    queryKey: RQK.versions(Number(requestId) || 0),
    queryFn: () => fetchVersions(Number(requestId)),
    enabled: modeChoice === 'calc' && requestId !== '',
  })
  const versionList = useMemo(
    () => [...(versions.data ?? [])].sort((a, b) => b.version_no - a.version_no),
    [versions.data],
  )
  const versionId = versionList.some((v) => String(v.id) === versionChoice)
    ? Number(versionChoice)
    : (versionList[0]?.id ?? null)
  const overlayVersionId = modeChoice === 'calc' ? versionId : null

  const chart = useQuery({
    queryKey: OK.one(withNames, overlayVersionId, withContacts),
    queryFn: () => fetchOrgchart(overlayVersionId, withNames, withContacts),
    // ответы с ФИО и контактами не задерживаются в кэше после ухода с экрана
    gcTime: withNames ? 0 : undefined,
    staleTime: 60_000,
  })
  const data = chart.data
  const hasMatrix = (data?.matrix.length ?? 0) > 0
  const matrix = matrixChoice && hasMatrix ? data?.matrix : undefined

  // При выключении переключателя и уходе с экрана ФИО и контакты удаляются из кэша.
  useEffect(() => {
    if (!withNames) queryClient.removeQueries({ queryKey: OK.names })
  }, [withNames, queryClient])
  useEffect(() => {
    if (!withContacts) queryClient.removeQueries({ queryKey: OK.contacts })
  }, [withContacts, queryClient])
  useEffect(() => {
    // Ключ берётся при монтировании: очистка при смене контура идёт уже в новом контуре.
    // Префикс ФИО включает и ответы с контактами.
    const names = OK.names
    return () => queryClient.removeQueries({ queryKey: names })
  }, [queryClient])

  const mode: Mode = modeChoice === 'calc' && data?.overlay ? 'calc' : 'fact'
  const departments = data?.root.departments
  const selectedDept = departments?.find((d) => d.name === deptName) ?? departments?.[0]
  const inDeptScope = scope === 'dept' && !!selectedDept

  const viewRoot: OrgChartRoot | null = useMemo(() => {
    if (!data) return null
    return inDeptScope && selectedDept ? { ...data.root, departments: [selectedDept] } : data.root
  }, [data, inDeptScope, selectedDept])

  // скрытый прямоугольник (в должности только руководитель) зависит от режима численности
  const matches = useMemo<Matches>(
    () =>
      viewRoot
        ? findMatches(viewRoot, query, mode)
        : { blocks: new Map(), positions: new Set(), depts: new Set() },
    [viewRoot, query, mode],
  )
  // должность руководителя, найденная в карточке и в прямоугольнике, — одна
  const found = viewRoot ? matchCount(viewRoot, matches) : 0
  const searching = query.trim() !== ''

  // Найденные должности раскрывают свои узлы, даже если они были свёрнуты.
  const effectiveCollapsed = useMemo(() => {
    if (!searching) return collapsed
    const next = new Set(collapsed)
    next.delete('root')
    for (const id of matches.depts) next.delete(id)
    return next
  }, [collapsed, matches, searching])

  const layout = useMemo(
    () =>
      viewRoot
        ? buildLayout(viewRoot, {
            mode,
            collapsed: effectiveCollapsed,
            includeRoot: !inDeptScope,
            // «В ряд»: в охвате «Департамент» — блоков, во всей компании — департаментов
            ...(inDeptScope ? { columns: cols } : { deptColumns: cols }),
            targetAspect: aspect,
            showNames: withNames,
            showContacts: withContacts,
            expanded: staffOpen,
            matches,
            matrix,
          })
        : null,
    [
      viewRoot,
      mode,
      effectiveCollapsed,
      inDeptScope,
      cols,
      aspect,
      withNames,
      withContacts,
      staffOpen,
      matches,
      matrix,
    ],
  )
  // пунктир — по готовой раскладке, отдельно от линий дерева
  const matrixLines = useMemo(
    () => (layout && matrix ? matrixPaths(layout, matrix) : undefined),
    [layout, matrix],
  )

  const onToggle = useCallback((id: string) => setCollapsed((current) => flip(current, id)), [])
  const onToggleStaff = useCallback(
    (key: string) => setStaffOpen((current) => flip(current, key)),
    [],
  )

  const counts = viewRoot ? rootCounts(viewRoot, mode) : null
  const structureDate = data?.import.structure_date ?? null
  const modeLabel =
    mode === 'calc' && data?.overlay
      ? `Расчёт: запрос ${data.overlay.request_number}, версия ${data.overlay.version_no}`
      : 'Факт'

  const exportPdf = async () => {
    if (!viewRoot) return
    setExporting(true)
    try {
      // PDF-генератор — отдельный чанк: не попадает в основной бандл
      const { exportOrgchartPdf } = await import('./pdf/exportPdf')
      await exportOrgchartPdf({
        root: viewRoot,
        mode,
        paper,
        structureDate,
        modeLabel,
        withOverview: !inDeptScope,
        showNames: withNames,
        showContacts: withContacts,
        // листы департаментов: блоков в ряд — как выбрано в охвате «Департамент»
        columns: inDeptScope && cols !== 'auto' ? cols : undefined,
        matrix,
        logoSrc: await resolveLogoSrc(queryClient, contourCode),
        creator: serviceName,
      })
    } catch {
      toast.show('Не удалось сформировать PDF. Попробуйте ещё раз.')
    } finally {
      setExporting(false)
    }
  }

  const fitKey = `${mode}|${inDeptScope ? selectedDept?.name : ''}|${data?.import.id}|${withNames}|${withContacts}|${!!matrix}|${cols}|${cols === 'auto' ? aspect : ''}`

  // условия под кнопкой «Параметры», отличные от умолчания (поиск — на виду)
  const paramsActive =
    Number(modeChoice === 'calc') +
    Number(scope === 'dept') +
    Number(cols !== 'auto') +
    Number(withNames) +
    Number(withContacts) +
    Number(!!matrix)
  const search = (
    <Input
      className={styles.grow}
      label="Поиск должности"
      type="search"
      placeholder={withNames ? 'Должность или ФИО' : 'Например, инженер'}
      value={query}
      onChange={(event) => setQuery(event.target.value)}
    />
  )

  return (
    <>
      <div className={styles.head}>
        <span className="label">Справочники</span>
        <h2 className={styles.title}>Органиграмма</h2>
      </div>

      {/* отбирают содержимое поиск и охват; остальное — настройки вида */}
      <ControlPanel active={Number(searching) + Number(inDeptScope)}>
        <Card className={styles.toolbar}>
          {narrow ? (
            <div className={styles.toolbarHead}>
              {search}
              <Button
                variant="secondary"
                aria-expanded={paramsOpen}
                aria-controls={paramsId}
                onClick={() => setParamsOpen((v) => !v)}
              >
                {paramsActive > 0 ? `Параметры (${paramsActive})` : 'Параметры'}
              </Button>
            </div>
          ) : null}
          {!narrow || paramsOpen ? (
            <div id={paramsId} className={styles.toolbar}>
              <div className={styles.row}>
                <div className={styles.group}>
                  <span className={styles.muted}>Численность</span>
                  <Tabs
                    label="Режим численности"
                    items={MODE_TABS}
                    value={modeChoice}
                    onChange={(id) => setModeChoice(id as Mode)}
                  />
                </div>
                <div className={styles.group}>
                  <span className={styles.muted}>Охват</span>
                  <Tabs
                    label="Охват схемы"
                    items={SCOPE_TABS}
                    value={scope}
                    onChange={(id) => setScope(id as 'company' | 'dept')}
                  />
                </div>
                {scope === 'dept' ? (
                  <Select
                    className={styles.select}
                    label="Департамент"
                    value={selectedDept?.name ?? ''}
                    options={(departments ?? []).map((d) => ({ value: d.name, label: d.name }))}
                    onChange={(event) => setDeptName(event.target.value)}
                  />
                ) : null}
                <Select
                  className={styles.selectNarrow}
                  label="В ряд"
                  title={inDeptScope ? 'Блоков в ряду' : 'Департаментов в ряду'}
                  value={String(cols)}
                  options={COLS_OPTIONS}
                  onChange={(event) => setCols(event.target.value)}
                />
                {modeChoice === 'calc' ? (
                  <>
                    <Select
                      className={styles.select}
                      label="Запрос"
                      value={requestId}
                      options={[{ value: '', label: '— выберите запрос —' }, ...requestOptions]}
                      onChange={(event) => {
                        setRequestId(event.target.value)
                        setVersionChoice('')
                      }}
                    />
                    <Select
                      className={styles.select}
                      label="Версия"
                      value={versionId ? String(versionId) : ''}
                      disabled={versionList.length === 0}
                      options={
                        versionList.length === 0
                          ? [{ value: '', label: '—' }]
                          : versionList.map((v) => ({
                              value: String(v.id),
                              label: `Версия ${v.version_no} от ${fmtDate(v.calculated_at)}`,
                            }))
                      }
                      onChange={(event) => setVersionChoice(event.target.value)}
                    />
                  </>
                ) : null}
              </div>

              <div className={styles.row}>
                {narrow ? null : search}
                <Select
                  className={styles.selectNarrow}
                  label="Формат"
                  value={paper}
                  options={PAPER_OPTIONS}
                  onChange={(event) => setPaper(event.target.value as PaperFormat)}
                />
                <Button
                  className={narrow ? undefined : 'field-row-action'}
                  disabled={!viewRoot || exporting}
                  onClick={exportPdf}
                >
                  {exporting ? 'Формируем PDF…' : 'Выгрузить PDF'}
                </Button>
              </div>
              {/* переключатели и текстовые кнопки — своя линия: без подписей, без отступа под них */}
              <div className={`${styles.row} ${styles.switchRow}`}>
                <div className={styles.switches}>
                  <label className={styles.switch}>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={withNames}
                      onChange={(event) => {
                        setWithNames(event.target.checked)
                        if (!event.target.checked) setContactsChoice(false)
                      }}
                    />
                    ФИО сотрудников
                  </label>
                  <label
                    className={styles.switch}
                    title={withNames ? undefined : 'Доступно при включённых ФИО сотрудников'}
                  >
                    <input
                      type="checkbox"
                      role="switch"
                      checked={withContacts}
                      disabled={!withNames}
                      aria-describedby={withNames ? undefined : contactsHintId}
                      onChange={(event) => setContactsChoice(event.target.checked)}
                    />
                    Контакты
                  </label>
                  {withNames ? null : (
                    <span id={contactsHintId} className="visually-hidden">
                      Доступно при включённых ФИО сотрудников
                    </span>
                  )}
                  <label
                    className={styles.switch}
                    title={data && !hasMatrix ? NO_MATRIX : undefined}
                  >
                    <input
                      type="checkbox"
                      role="switch"
                      checked={!!matrix}
                      disabled={!hasMatrix}
                      aria-describedby={data && !hasMatrix ? matrixHintId : undefined}
                      onChange={(event) => setMatrixChoice(event.target.checked)}
                    />
                    Матричное подчинение
                  </label>
                  {data && !hasMatrix ? (
                    <span id={matrixHintId} className="visually-hidden">
                      {NO_MATRIX}
                    </span>
                  ) : null}
                </div>
                <div className={styles.switchButtons}>
                  <Button
                    variant="text"
                    onClick={() => setCollapsed(new Set(departments?.map(deptId)))}
                  >
                    Свернуть департаменты
                  </Button>
                  <Button variant="text" onClick={() => setCollapsed(new Set())}>
                    Развернуть всё
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {matrix ? <p className={styles.muted}>{MATRIX_LEGEND}</p> : null}
          {modeChoice === 'calc' && requestId === '' ? (
            <p className={styles.muted}>Выберите запрос и версию — в карточках появится прирост.</p>
          ) : null}
          {searching ? (
            <p className={styles.muted} role="status">
              {found > 0
                ? `Найдено должностей: ${found}`
                : withNames
                  ? 'Ничего не найдено'
                  : 'Должность не найдена'}
            </p>
          ) : null}
        </Card>
      </ControlPanel>

      {counts ? (
        <div className={styles.summary} data-testid="orgchart-summary">
          <span className={styles.muted}>
            {inDeptScope && selectedDept ? selectedDept.name : 'Вся компания'}
            {structureDate ? ` · оргструктура на ${fmtDate(structureDate)}` : ''}
          </span>
          {mode === 'calc' ? (
            <>
              <span className={styles.total}>
                {`База ${fmtUnits(counts.base)} → с объектом ${fmtUnits(counts.withObject)}`}
              </span>
              {counts.delta !== 0 ? (
                <span className={styles.delta}>{fmtDelta(counts.delta)}</span>
              ) : null}
              <span className={styles.muted}>{`вакансий: ${fmtUnits(counts.vacancies)}`}</span>
              <span className={styles.muted}>{modeLabel}</span>
            </>
          ) : (
            <span className={styles.total}>
              {`Штат: ${fmtUnits(counts.staff)} · занято: ${fmtUnits(occupied(counts))} · вакансий: ${fmtUnits(counts.vacancies)}`}
            </span>
          )}
        </div>
      ) : null}

      {chart.error ? (
        <p className={styles.error} role="alert">
          {errorText(chart.error)}
        </p>
      ) : null}

      <Card className={styles.canvas}>
        {layout && viewRoot ? (
          <ZoomCanvas
            layout={layout}
            mode={mode}
            showNames={withNames}
            searching={searching}
            onToggle={onToggle}
            onToggleStaff={onToggleStaff}
            onOpenPosition={setPosition}
            matrix={matrixLines}
            fitKey={fitKey}
            onResize={onCanvasResize}
          />
        ) : (
          <div className={styles.state}>
            {chart.isLoading
              ? 'Загрузка схемы…'
              : 'Нет данных: загрузите оргструктуру в разделе «Загрузки».'}
          </div>
        )}
      </Card>
      <PositionDialog target={position} onClose={() => setPosition(null)} />
    </>
  )
}

function flip(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}
