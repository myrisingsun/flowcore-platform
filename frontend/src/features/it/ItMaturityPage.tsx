import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { downloadItXlsx, fetchItOverview, IK, type ItAxis } from '../../api/it'
import { fetchMaturityProcesses, MK } from '../../api/maturity'
import { fetchProcessTree, PK } from '../../api/processes'
import { errorText } from '../../api/reference'
import {
  Button,
  Card,
  Metric,
  RadarChart,
  Table,
  Tabs,
  useToast,
  type RadarSeries,
} from '../../components'
import { useServiceNames } from '../settings/useServiceNames'
import { resolveLogoSrc } from '../branding/useBranding'
import { useContour } from '../contour/useContour'
import { fmtAvg } from '../maturity/levels'
import mStyles from '../maturity/Maturity.module.css'
import { ancestorsOf, axisValue } from '../maturity/model'
import { flatten } from '../processes/model'
import { useDownload } from '../useDownload'
import { ItChip } from './ItChip'
import { ItProcessesTable } from './ItProcessesTable'
import { IT_MAX, IT_MIN, IT_RADAR_ZONES, ZONE_TOKENS, useItLevels } from './levels'
import { MethodologyMatrix } from './Methodology'
import { coverage, IT_TITLE } from './model'
import styles from './It.module.css'

const VIEW_TABS = [
  { id: 'chart', label: 'Паутинка' },
  { id: 'processes', label: 'Процессы' },
]
const SERIES_NAME = 'Средняя автоматизация'
const COMPARE_NAME = 'Зрелость процессов'
const COMPARE_NOTE = 'БП 0–5, ИТ 1–5'
/** Метрики распределения процессов по зонам методологии. */
const ZONE_METRICS = [
  { zone: 'low', label: 'Недостаточно', delta: 'уровни 1–2' },
  { zone: 'ok', label: 'Эффективно', delta: 'уровни 3–4' },
  { zone: 'high', label: 'Избыточно', delta: 'уровень 5' },
] as const

/** «Анализ» → «ИТ-зрелость»: паутинка автоматизации с проваливанием и таблица процессов. */
export function ItMaturityPage() {
  const toast = useToast()
  const download = useDownload()
  const contour = useContour()
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const [params, setParams] = useSearchParams()
  const parent = params.get('parent')
  const [view, setView] = useState<'chart' | 'processes'>('chart')
  const [compare, setCompare] = useState(false)
  const [exporting, setExporting] = useState(false)
  // ось, подсвеченная на паутинке и в таблице (наведение или фокус)
  const [active, setActive] = useState<string | null>(null)
  const { names: levelNames, methodology } = useItLevels()

  const overview = useQuery({
    queryKey: IK.overview(parent),
    queryFn: () => fetchItOverview(parent),
  })
  const maturity = useQuery({
    queryKey: MK.processes(parent),
    queryFn: () => fetchMaturityProcesses(parent),
    enabled: compare,
  })
  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  const treeData = useMemo(() => tree.data ?? [], [tree.data])
  const nodes = useMemo(() => new Map(flatten(treeData).map((p) => [p.number, p])), [treeData])

  const data = overview.data
  const axes = useMemo(() => data?.axes ?? [], [data])
  const canDrill = (axis: ItAxis) => {
    const node = nodes.get(axis.number)
    return node ? node.children.length > 0 : true
  }
  const drill = (number: string) => setParams({ parent: number })

  const nameOf = (number: string) =>
    number === parent && data?.parent ? data.parent.name : (nodes.get(number)?.name ?? '')
  const crumbs = parent ? [...ancestorsOf(parent), parent] : []
  const crumbLabel = (number: string) => `${number} ${nameOf(number)}`.trim()
  const caption = parent ? crumbs.map(crumbLabel).join(' › ') : 'Все процессы'

  // Второй ряд: зрелость БП по тем же осям — без нормировки (обе шкалы до 5)
  const compareSeries = useMemo<RadarSeries | null>(() => {
    if (!compare || !maturity.data) return null
    const byNumber = new Map(maturity.data.axes.map((a) => [a.number, axisValue(a)]))
    return {
      name: COMPARE_NAME,
      values: axes.map((axis) => byNumber.get(axis.number) ?? null),
    }
  }, [compare, maturity.data, axes])
  const series: RadarSeries[] = [
    { name: SERIES_NAME, values: axes.map(axisValue) },
    ...(compareSeries ? [compareSeries] : []),
  ]

  const exportPdf = async () => {
    if (!data) return
    setExporting(true)
    try {
      const { exportItMaturityPdf } = await import('./pdf/exportItMaturityPdf')
      await exportItMaturityPdf({
        overview: data,
        parent,
        caption,
        contourName: contour.name,
        levelNames,
        today: new Date().toLocaleDateString('ru-RU'),
        compare: compareSeries,
        logoSrc: await resolveLogoSrc(queryClient, contour.code),
        creator: serviceName,
      })
    } catch {
      toast.show('Не удалось сформировать PDF. Попробуйте ещё раз.')
    } finally {
      setExporting(false)
    }
  }

  const empty = !overview.isLoading && !overview.error && axes.length === 0
  const link = (number: string | null) =>
    contour.path(`/it-maturity${number ? `?parent=${encodeURIComponent(number)}` : ''}`)

  return (
    <>
      <div className={mStyles.head}>
        <div className={mStyles.headText}>
          <span className="label">Анализ</span>
          <h2 className={mStyles.title}>{IT_TITLE}</h2>
        </div>
        <div className={mStyles.actions}>
          <Button
            variant="secondary"
            disabled={!data || download.pending}
            onClick={() => download.run(() => downloadItXlsx(parent))}
          >
            {download.pending ? 'Готовим файл…' : 'Выгрузить в Excel'}
          </Button>
          <Button disabled={!data || axes.length === 0 || exporting} onClick={exportPdf}>
            {exporting ? 'Формируем PDF…' : 'Выгрузить PDF'}
          </Button>
        </div>
      </div>

      <nav aria-label="Путь">
        <ol className={mStyles.crumbs}>
          <li>
            {parent ? (
              <Link to={link(null)}>Все процессы</Link>
            ) : (
              <span aria-current="page">Все процессы</span>
            )}
          </li>
          {crumbs.map((number) => (
            <li key={number}>
              {number === parent ? (
                <span aria-current="page">{crumbLabel(number)}</span>
              ) : (
                <Link to={link(number)}>{crumbLabel(number)}</Link>
              )}
            </li>
          ))}
        </ol>
      </nav>

      {overview.error ? (
        <p className={mStyles.error} role="alert">
          {errorText(overview.error)}
        </p>
      ) : null}

      {data ? (
        <div className={styles.metrics}>
          <Card>
            <Metric
              label="Средний уровень автоматизации"
              value={fmtAvg(data.overall.avg)}
              muted={data.overall.avg === null}
              delta={`из ${IT_MAX}`}
            />
          </Card>
          {ZONE_METRICS.map((item) => (
            <Card
              key={item.zone}
              className={styles.zoneCard}
              style={{ ['--zone-accent' as string]: `var(--${ZONE_TOKENS[item.zone].main})` }}
            >
              <Metric label={item.label} value={data.overall.zones[item.zone]} delta={item.delta} />
            </Card>
          ))}
          <Card>
            <Metric
              label="Не оценено"
              value={data.overall.zones.unassessed}
              muted={data.overall.zones.unassessed === 0}
              delta={`из ${data.overall.total}`}
            />
          </Card>
        </div>
      ) : null}

      {methodology ? (
        <details className={styles.methodology}>
          <summary className={styles.methodologySummary}>
            Методология оценки: 1–2 — недостаточно, 3–4 — эффективно, 5 — избыточно
          </summary>
          <MethodologyMatrix methodology={methodology} />
        </details>
      ) : null}

      <Tabs
        label="Вид"
        items={VIEW_TABS}
        value={view}
        onChange={(id) => setView(id as 'chart' | 'processes')}
      />

      {view === 'processes' ? (
        <ItProcessesTable tree={treeData} parent={parent} />
      ) : (
        <>
          {overview.isLoading ? <p className={mStyles.state}>Загрузка…</p> : null}
          {empty ? (
            <Card>
              <p className={mStyles.state}>
                {parent
                  ? 'У процесса нет подпроцессов.'
                  : 'Нет процессов для анализа: загрузите карту бизнес-процессов в разделе «Загрузки».'}
              </p>
            </Card>
          ) : null}

          {axes.length > 0 ? (
            <div className={mStyles.stack}>
              <Card>
                {maturity.error ? (
                  <p className={styles.error}>{errorText(maturity.error)}</p>
                ) : null}
                <RadarChart
                  title={`${IT_TITLE}: ${caption}`}
                  axes={axes.map((axis) => ({
                    key: axis.number,
                    code: axis.number,
                    name: axis.name,
                    note: coverage(axis.assessed, axis.total),
                    clickable: canDrill(axis),
                  }))}
                  series={series}
                  max={IT_MAX}
                  min={IT_MIN}
                  zones={IT_RADAR_ZONES}
                  formatValue={fmtAvg}
                  onAxisClick={drill}
                  activeKey={active}
                  onActiveChange={setActive}
                  legendExtra={
                    <span className={styles.compareBox}>
                      <label className={styles.compare}>
                        <input
                          type="checkbox"
                          checked={compare}
                          onChange={(event) => setCompare(event.target.checked)}
                        />
                        Сравнить со зрелостью процессов
                      </label>
                      {compare ? <span className={styles.note}>{COMPARE_NOTE}</span> : null}
                    </span>
                  }
                />
              </Card>
              <Card className={mStyles.tableWrap}>
                <Table<(typeof axes)[number]>
                  id="it-maturity.axes"
                  label="ИТ-зрелость по осям"
                  rows={axes}
                  rowKey={(axis) => axis.number}
                  rowProps={(axis) => ({
                    'data-axis-row': axis.number,
                    'data-active': active === axis.number || undefined,
                    className: active === axis.number ? mStyles.rowActive : undefined,
                    onMouseEnter: () => setActive(axis.number),
                    onMouseLeave: () => setActive(null),
                    onFocus: () => setActive(axis.number),
                    onBlur: () => setActive(null),
                  })}
                  columns={[
                    {
                      key: 'code',
                      header: 'Код',
                      required: true,
                      className: mStyles.code,
                      render: (axis) => axis.number,
                    },
                    {
                      key: 'name',
                      header: 'Наименование',
                      required: true,
                      render: (axis) =>
                        canDrill(axis) ? (
                          <button
                            type="button"
                            className={mStyles.nameButton}
                            aria-label={`Подпроцессы: ${axis.number} ${axis.name}`}
                            onClick={() => drill(axis.number)}
                          >
                            {axis.name}
                          </button>
                        ) : (
                          axis.name
                        ),
                    },
                    {
                      key: 'avg',
                      header: 'Среднее',
                      numeric: true,
                      render: (axis) => fmtAvg(axis.avg),
                    },
                    {
                      key: 'own',
                      header: 'Собственная оценка',
                      render: (axis) => (
                        <Link
                          className={mStyles.chipLink}
                          to={contour.path(`/processes?process=${encodeURIComponent(axis.number)}`)}
                          title={`Открыть карточку процесса ${axis.number} для ИТ-оценки`}
                        >
                          <ItChip level={axis.own_level} />
                        </Link>
                      ),
                    },
                    {
                      key: 'coverage',
                      header: 'Покрытие',
                      render: (axis) => coverage(axis.assessed, axis.total),
                    },
                    {
                      key: 'systems',
                      header: 'Топ систем',
                      render: (axis) =>
                        axis.systems_top.length > 0 ? (
                          <ul className={styles.top} aria-label={`Топ систем ${axis.number}`}>
                            {axis.systems_top.map((s) => (
                              <li key={s.id}>
                                {s.name} ({s.count})
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span className={styles.muted}>—</span>
                        ),
                    },
                  ]}
                />
              </Card>
            </div>
          ) : null}
        </>
      )}
    </>
  )
}
