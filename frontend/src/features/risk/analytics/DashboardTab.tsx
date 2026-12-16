import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  downloadDashboardXlsx,
  fetchDashboard,
  RAK,
  type RiskDashboard,
  type RiskExecutionMonth,
  type RiskOwnerShare,
  type RiskSliceItem,
} from '../../../api/riskAnalytics'
import { Button, Card, Chip, Table } from '../../../components'
import metricStyles from '../../../components/Metric.module.css'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { dash, ZONE_ORDER, zoneLabel, zoneTone } from '../matrix/model'
import { ErrorLine, Loading, ZoneChip } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import {
  flagsTarget,
  monthRu,
  overdueTarget,
  shareRu,
  sliceCaption,
  zoneDrill,
  type DrillTarget,
} from './model'
import { CurrentFields } from './CurrentFields'
import styles from './Analytics.module.css'

/**
 * Дашборд (FR-S-03): всего и по зонам, без плана, просрочки, флаги и вопросы, топ-10 по баллу,
 * концентрация владельцев (клик — переход), динамика исполнения мероприятий за 12 месяцев.
 */
export function DashboardTab({
  slice,
  params,
  textSet,
  onDrill,
}: {
  slice: string
  params: URLSearchParams
  /** Заданы текстовые фильтры: переход в реестр их не перенесёт */
  textSet: boolean
  onDrill: (target: DrillTarget) => void
}) {
  const download = useDownload()
  const dashboard = useQuery({
    queryKey: RAK.dashboard(slice),
    queryFn: () => fetchDashboard(slice),
    placeholderData: keepPreviousData,
  })
  const data = dashboard.data
  return (
    <div className={matrixStyles.stack}>
      <Card>
        <section className={matrixStyles.section} aria-label="Показатели">
          <div className={matrixStyles.sectionHead}>
            <div>
              <h3 className={matrixStyles.sectionTitle}>Показатели</h3>
              {data ? <p className={matrixStyles.meta}>{sliceCaption(data)}</p> : null}
              {data ? <CurrentFields fields={data.current_fields} /> : null}
            </div>
            <Button
              variant="secondary"
              disabled={download.pending}
              onClick={() => void download.run(() => downloadDashboardXlsx(slice))}
            >
              Выгрузить в Excel
            </Button>
          </div>
          <ErrorLine error={dashboard.error} />
          {dashboard.isLoading ? <Loading text="Собираем показатели…" /> : null}
          {data ? (
            <Indicators data={data} params={params} textSet={textSet} onDrill={onDrill} />
          ) : null}
        </section>
      </Card>
      {data ? (
        <div className={styles.columns}>
          <Card>
            <section className={matrixStyles.section} aria-label="Топ-10 по баллу">
              <h3 className={matrixStyles.sectionTitle}>Топ-10 по баллу</h3>
              <TopTable rows={data.top} />
            </section>
          </Card>
          <Card>
            <section className={matrixStyles.section} aria-label="Концентрация владельцев">
              <h3 className={matrixStyles.sectionTitle}>Концентрация владельцев</h3>
              <p className={matrixStyles.hint}>
                Владелец — должность в оргструктуре или текст владельца без ФИО.
              </p>
              <OwnersTable rows={data.owners} total={data.total} onDrill={onDrill} />
            </section>
          </Card>
        </div>
      ) : null}
      {data ? (
        <Card>
          <section className={matrixStyles.section} aria-label="Исполнение мероприятий">
            <h3 className={matrixStyles.sectionTitle}>Исполнение мероприятий по месяцам</h3>
            <ExecutionChart months={data.execution} />
          </section>
        </Card>
      ) : null}
    </div>
  )
}

/** Показатель в разметке Metric дизайн-кода, но из span — допустим внутри кнопки и ссылки. */
function MetricView({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <span className={metricStyles.metric}>
      <span className="label">{label}</span>
      <span className={metricStyles.row}>
        <span className={metricStyles.value}>{value}</span>
        {note ? <span className={metricStyles.delta}>{note}</span> : null}
      </span>
    </span>
  )
}

const WHOLE = 'переход — по всему контуру'

function Indicators({
  data,
  params,
  textSet,
  onDrill,
}: {
  data: RiskDashboard
  params: URLSearchParams
  textSet: boolean
  onDrill: (target: DrillTarget) => void
}) {
  const path = useContourPath()
  const overdue = overdueTarget(params, textSet)
  const flags = flagsTarget(params, textSet)
  return (
    <>
      <div className={styles.metrics}>
        <MetricView label="Всего рисков" value={data.total} />
        <button
          type="button"
          className={styles.metricLink}
          disabled={data.no_plan === 0}
          aria-label={`Риски без плана: ${data.no_plan}. Показать`}
          onClick={() => onDrill({ ...data.no_plan_drill, title: 'Риски без плана' })}
        >
          <MetricView label="Без плана" value={data.no_plan} />
        </button>
        <Link
          to={path(overdue.href)}
          className={styles.metricLink}
          aria-label={`Просроченные мероприятия: ${data.overdue_actions}${overdue.wholeContour ? `, ${WHOLE}` : ''}`}
        >
          <MetricView
            label="Просроченные мероприятия"
            value={data.overdue_actions}
            note={overdue.wholeContour ? WHOLE : undefined}
          />
        </Link>
        <Link
          to={path(flags.href)}
          className={styles.metricLink}
          aria-label={`Риски с флагами: ${data.risks_with_flags}${flags.wholeContour ? `, ${WHOLE}` : ''}`}
        >
          <MetricView
            label="Риски с флагами"
            value={data.risks_with_flags}
            note={`открытых флагов: ${data.open_flags}${flags.wholeContour ? `; ${WHOLE}` : ''}`}
          />
        </Link>
        <Link to={path('/questions')} className={styles.metricLink}>
          <MetricView
            label="Открытые вопросы"
            value={data.open_questions}
            note="по всему контуру"
          />
        </Link>
      </div>
      <ZoneLinks counts={data.by_zone} params={params} onDrill={onDrill} />
    </>
  )
}

/** Риски по зонам — чипами; клик — реестр с зоной и фильтрами среза или список ячейки. */
function ZoneLinks({
  counts,
  params,
  onDrill,
}: {
  counts: RiskDashboard['by_zone']
  params: URLSearchParams
  onDrill: (target: DrillTarget) => void
}) {
  return (
    <div className={matrixStyles.toggles} role="group" aria-label="По зонам">
      {ZONE_ORDER.filter((zone) => counts[zone] > 0).map((zone) => (
        <button
          key={zone}
          type="button"
          className={matrixStyles.toggle}
          aria-label={`${zoneLabel(zone)}: ${counts[zone]}. Показать`}
          onClick={() => onDrill({ ...zoneDrill(params, zone), title: `Зона: ${zoneLabel(zone)}` })}
        >
          <Chip tone={zoneTone(zone)}>{`${zoneLabel(zone)}: ${counts[zone]}`}</Chip>
        </button>
      ))}
      {counts.none > 0 ? <Chip>{`Без оценки: ${counts.none}`}</Chip> : null}
    </div>
  )
}

function TopTable({ rows }: { rows: RiskSliceItem[] }) {
  const path = useContourPath()
  return (
    <div className={matrixStyles.scroll}>
      <Table<RiskSliceItem>
        id="risk.analytics.top"
        rows={rows}
        rowKey={(row) => row.id}
        emptyText="Рисков нет"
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
            render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
          },
          {
            key: 'priority',
            header: 'Приоритет',
            render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
          },
          { key: 'score', header: 'Балл', numeric: true, render: (row) => dash(row.score) },
        ]}
      />
    </div>
  )
}

function OwnersTable({
  rows,
  total,
  onDrill,
}: {
  rows: RiskOwnerShare[]
  total: number
  onDrill: (target: DrillTarget) => void
}) {
  return (
    <div className={matrixStyles.scroll}>
      <Table<RiskOwnerShare>
        id="risk.analytics.owners"
        rows={rows}
        rowKey={(row) => row.key}
        emptyText="Владельцев нет"
        columns={[
          {
            key: 'label',
            header: 'Владелец',
            required: true,
            render: (row) => (
              <button
                type="button"
                className={styles.valueButton}
                aria-label={`Риски владельца «${row.label}»: ${row.count}`}
                onClick={() =>
                  onDrill({
                    cell: row.cell,
                    registry: row.registry,
                    title: `Риски владельца «${row.label}»`,
                  })
                }
              >
                {row.label}
              </button>
            ),
          },
          {
            key: 'count',
            header: 'Рисков',
            numeric: true,
            render: (row) => `${row.count} из ${total}`,
          },
          {
            key: 'share',
            header: 'Доля',
            render: (row) => (
              <span className={styles.share}>
                <span className={styles.shareTrack} aria-hidden="true">
                  <span
                    className={styles.shareFill}
                    style={{ width: `${Math.round(row.share * 100)}%` }}
                  />
                </span>
                {shareRu(row.share)}
              </span>
            ),
          },
        ]}
      />
    </div>
  )
}

/** Цвета серий: контраст с белым ≥ 3:1 (graphite-700, grey-400; sand-400 — с рамкой graphite-700). */
const SERIES: Array<{
  key: 'done' | 'confirmed' | 'overdue'
  label: string
  token: string
  stroke?: string
}> = [
  { key: 'done', label: 'Выполнено', token: 'graphite-700' },
  { key: 'confirmed', label: 'Подтверждено', token: 'grey-400' },
  { key: 'overdue', label: 'Просрочено', token: 'sand-400', stroke: 'graphite-700' },
]
const SWATCH = {
  done: styles.swatchDone,
  confirmed: styles.swatchConfirmed,
  overdue: styles.swatchOverdue,
}

/** Столбчатый график на SVG: три столбца на месяц, цвета — токены дизайн-кода. */
function ExecutionChart({ months }: { months: RiskExecutionMonth[] }) {
  const max = Math.max(1, ...months.flatMap((m) => [m.done, m.confirmed, m.overdue]))
  const bar = 14
  const group = SERIES.length * bar + 20
  const left = 8
  const chartH = 160
  const top = 16
  const width = left + months.length * group
  const height = top + chartH + 24
  return (
    <>
      <div className={styles.legend}>
        {SERIES.map((s) => (
          <span key={s.key}>
            <span className={`${styles.swatch} ${SWATCH[s.key]}`} aria-hidden="true" />
            {s.label}
          </span>
        ))}
      </div>
      {/* по ширине карточки; на телефоне — не мельче 640 px, прокрутка внутри обёртки */}
      <div className={styles.chartScroll}>
        <svg
          className={styles.chart}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Исполнение мероприятий за 12 месяцев"
          aria-describedby="risk-execution-table"
        >
          <line
            x1={0}
            x2={width}
            y1={top + chartH}
            y2={top + chartH}
            stroke="var(--grey-300)"
            strokeWidth={1}
          />
          {months.map((m, i) => {
            const x0 = left + i * group
            return (
              <g key={m.month}>
                {SERIES.map((s, j) => {
                  const value = m[s.key]
                  const h = (value / max) * chartH
                  return (
                    <g key={s.key}>
                      <rect
                        x={x0 + j * bar}
                        y={top + chartH - h}
                        width={bar - 2}
                        height={h}
                        fill={`var(--${s.token})`}
                        stroke={s.stroke && h > 0 ? `var(--${s.stroke})` : undefined}
                        strokeWidth={s.stroke ? 1 : undefined}
                      >
                        <title>{`${monthRu(m.month)} · ${s.label}: ${value}`}</title>
                      </rect>
                      {value > 0 ? (
                        <text
                          x={x0 + j * bar + (bar - 2) / 2}
                          y={top + chartH - h - 4}
                          fontSize={10}
                          textAnchor="middle"
                          fill="var(--graphite-700)"
                        >
                          {value}
                        </text>
                      ) : null}
                    </g>
                  )
                })}
                <text
                  x={x0 + (SERIES.length * bar) / 2}
                  y={top + chartH + 16}
                  fontSize={11}
                  textAnchor="middle"
                  fill="var(--grey-500)"
                >
                  {monthRu(m.month)}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
      {/* обёртка: абсолютная таблица не растягивает документ по ширине */}
      <div className={styles.srOnly}>
        <table id="risk-execution-table">
          <caption>Исполнение мероприятий по месяцам</caption>
          <thead>
            <tr>
              <th scope="col">Месяц</th>
              {SERIES.map((s) => (
                <th key={s.key} scope="col">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <th scope="row">{monthRu(m.month)}</th>
                {SERIES.map((s) => (
                  <td key={s.key}>{m[s.key]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
