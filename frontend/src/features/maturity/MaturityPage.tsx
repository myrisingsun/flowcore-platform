import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  downloadMaturityXlsx,
  fetchMaturityProcesses,
  MK,
  type MaturityAxis,
} from '../../api/maturity'
import { fetchProcessTree, PK } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Card, Metric, RadarChart, Table, useToast } from '../../components'
import { useServiceNames } from '../settings/useServiceNames'
import { resolveLogoSrc } from '../branding/useBranding'
import { useContour } from '../contour/useContour'
import { flatten } from '../processes/model'
import { useDownload } from '../useDownload'
import { fmtAvg, MAX_LEVEL, useMaturityLevels } from './levels'
import { MaturityChip } from './MaturityChip'
import { ancestorsOf, axisValue } from './model'
import styles from './Maturity.module.css'

const CHART_TITLE = 'Зрелость процессов'
const SERIES_NAME = 'Средний уровень'

const coverage = (assessed: number, total: number) => `оценено ${assessed} из ${total}`

export function MaturityPage() {
  const toast = useToast()
  const download = useDownload()
  const contour = useContour()
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const [params, setParams] = useSearchParams()
  const parent = params.get('parent')
  const [exporting, setExporting] = useState(false)
  // ось, подсвеченная на паутинке и в таблице (наведение или фокус)
  const [active, setActive] = useState<string | null>(null)
  const { names: levelNames } = useMaturityLevels()

  const overview = useQuery({
    queryKey: MK.processes(parent),
    queryFn: () => fetchMaturityProcesses(parent),
  })
  // Дерево — для названий в хлебных крошках и признака «есть подпроцессы»
  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  const nodes = useMemo(
    () => new Map(flatten(tree.data ?? []).map((p) => [p.number, p])),
    [tree.data],
  )

  const data = overview.data
  const axes = useMemo(() => data?.axes ?? [], [data])
  // Пока дерево не загружено, проваливание разрешено; у листа подпроцессов нет.
  const canDrill = (axis: MaturityAxis) => {
    const node = nodes.get(axis.number)
    return node ? node.children.length > 0 : true
  }
  const drill = (number: string) => setParams({ parent: number })

  const nameOf = (number: string) =>
    number === parent && data?.parent ? data.parent.name : (nodes.get(number)?.name ?? '')
  const crumbs = parent ? [...ancestorsOf(parent), parent] : []
  const crumbLabel = (number: string) => `${number} ${nameOf(number)}`.trim()
  const caption = parent ? crumbs.map(crumbLabel).join(' › ') : 'Все процессы'

  const exportPdf = async () => {
    if (!data) return
    setExporting(true)
    try {
      // PDF-генератор — отдельный чанк: не попадает в основной бандл
      const { exportMaturityPdf } = await import('./pdf/exportMaturityPdf')
      await exportMaturityPdf({
        overview: data,
        parent,
        caption,
        contourName: contour.name,
        levelNames,
        today: new Date().toLocaleDateString('ru-RU'),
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

  return (
    <>
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className="label">Анализ</span>
          <h2 className={styles.title}>Зрелость процессов</h2>
        </div>
        <div className={styles.actions}>
          <Button
            variant="secondary"
            disabled={!data || download.pending}
            onClick={() => download.run(() => downloadMaturityXlsx(parent))}
          >
            {download.pending ? 'Готовим файл…' : 'Выгрузить в Excel'}
          </Button>
          <Button disabled={!data || axes.length === 0 || exporting} onClick={exportPdf}>
            {exporting ? 'Формируем PDF…' : 'Выгрузить PDF'}
          </Button>
        </div>
      </div>

      <nav aria-label="Путь">
        <ol className={styles.crumbs}>
          <li>
            {parent ? (
              <Link to={contour.path('/maturity')}>Все процессы</Link>
            ) : (
              <span aria-current="page">Все процессы</span>
            )}
          </li>
          {crumbs.map((number) => (
            <li key={number}>
              {number === parent ? (
                <span aria-current="page">{crumbLabel(number)}</span>
              ) : (
                <Link to={contour.path(`/maturity?parent=${encodeURIComponent(number)}`)}>
                  {crumbLabel(number)}
                </Link>
              )}
            </li>
          ))}
        </ol>
      </nav>

      {overview.error ? (
        <p className={styles.error} role="alert">
          {errorText(overview.error)}
        </p>
      ) : null}

      {data ? (
        <div className={styles.metrics}>
          <Card>
            <Metric
              label="Средний уровень зрелости"
              value={fmtAvg(data.overall.avg)}
              muted={data.overall.avg === null}
              delta={`из ${MAX_LEVEL}`}
            />
          </Card>
          <Card>
            <Metric
              label="Покрытие оценками"
              value={`${data.overall.assessed} из ${data.overall.total}`}
              delta="процессов оценено"
            />
          </Card>
        </div>
      ) : null}

      {overview.isLoading ? <p className={styles.state}>Загрузка…</p> : null}
      {empty ? (
        <Card>
          <p className={styles.state}>
            {parent
              ? 'У процесса нет подпроцессов.'
              : 'Нет процессов для анализа: загрузите карту бизнес-процессов в разделе «Загрузки».'}
          </p>
        </Card>
      ) : null}

      {axes.length > 0 ? (
        <div className={styles.stack}>
          <Card>
            <RadarChart
              title={`${CHART_TITLE}: ${caption}`}
              axes={axes.map((axis) => ({
                key: axis.number,
                code: axis.number,
                name: axis.name,
                note: coverage(axis.assessed, axis.total),
                clickable: canDrill(axis),
              }))}
              series={[{ name: SERIES_NAME, values: axes.map(axisValue) }]}
              max={MAX_LEVEL}
              formatValue={fmtAvg}
              onAxisClick={drill}
              activeKey={active}
              onActiveChange={setActive}
            />
          </Card>
          <Card className={styles.tableWrap}>
            <Table<(typeof axes)[number]>
              id="maturity.axes"
              label="Зрелость по осям"
              rows={axes}
              rowKey={(axis) => axis.number}
              rowProps={(axis) => ({
                'data-axis-row': axis.number,
                'data-active': active === axis.number || undefined,
                className: active === axis.number ? styles.rowActive : undefined,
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
                  className: styles.code,
                  render: (axis) => (
                    <>
                      {axis.number}
                      {axis.map_code && axis.map_code !== axis.number ? (
                        <span className={styles.mapCode}>{axis.map_code}</span>
                      ) : null}
                    </>
                  ),
                },
                {
                  key: 'name',
                  header: 'Наименование',
                  required: true,
                  render: (axis) =>
                    canDrill(axis) ? (
                      <button
                        type="button"
                        className={styles.nameButton}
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
                      className={styles.chipLink}
                      to={contour.path(`/processes?process=${encodeURIComponent(axis.number)}`)}
                      title={`Открыть карточку процесса ${axis.number} для оценки`}
                    >
                      <MaturityChip level={axis.own_level} />
                    </Link>
                  ),
                },
                {
                  key: 'coverage',
                  header: 'Покрытие',
                  render: (axis) => coverage(axis.assessed, axis.total),
                },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </>
  )
}
