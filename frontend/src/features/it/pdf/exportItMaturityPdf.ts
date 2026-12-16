import type { ItOverview } from '../../../api/it'
import type { RadarSeries } from '../../../components/radar'
import { fmtAvg } from '../../maturity/levels'
import { axisValue } from '../../maturity/model'
import { exportRadarReportPdf } from '../../maturity/pdf/radarReportPdf'
import { IT_MAX, IT_MIN, IT_RADAR_ZONES } from '../levels'
import { coverage, fmtTop, IT_TITLE, itPdfFileName } from '../model'

export interface ItPdfOptions {
  overview: ItOverview
  parent: string | null
  caption: string
  contourName: string
  /** оценка → название (справочник /maturity/it/levels) */
  levelNames: ReadonlyMap<number, string>
  today: string
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null
  /** название сервиса — автор в свойствах PDF */
  creator: string
  /** второй ряд — зрелость процессов 0–5 без нормировки (если включено сравнение) */
  compare?: RadarSeries | null
}

/** Колонки (pt, пропорции): таблица растягивается на ширину листа A3. */
const COLUMNS = [
  { title: 'Код', w: 48 },
  { title: 'Наименование', w: 146 },
  { title: 'Среднее', w: 50, right: true },
  { title: 'Собственная оценка', w: 86 },
  { title: 'Покрытие', w: 70 },
  { title: 'Топ систем', w: 110 },
]

/** PDF раздела «ИТ-зрелость»: паутинка (с рядом сравнения) и таблица осей. */
export function exportItMaturityPdf(o: ItPdfOptions) {
  const { axes, overall } = o.overview
  const main: RadarSeries = { name: 'Средняя автоматизация', values: axes.map(axisValue) }
  return exportRadarReportPdf({
    title: IT_TITLE,
    filename: itPdfFileName(o.parent),
    caption: o.caption,
    contourName: o.contourName,
    today: o.today,
    logoSrc: o.logoSrc,
    creator: o.creator,
    summary:
      `Средний уровень автоматизации: ${fmtAvg(overall.avg)} из ${IT_MAX} · ` +
      coverage(overall.assessed, overall.total) +
      ` · недостаточно ${overall.zones.low}, эффективно ${overall.zones.ok}, ` +
      `избыточно ${overall.zones.high}` +
      (o.compare ? ' · сравнение: БП 0–5, ИТ 1–5' : ''),
    axes: axes.map((axis) => ({ key: axis.number, code: axis.number, name: axis.name })),
    series: o.compare ? [main, o.compare] : [main],
    max: IT_MAX,
    min: IT_MIN,
    zones: IT_RADAR_ZONES,
    columns: COLUMNS,
    rows: axes.map((axis) => [
      axis.number,
      axis.name,
      fmtAvg(axis.avg),
      axis.own_level === null
        ? 'не оценено'
        : `${axis.own_level} · ${o.levelNames.get(axis.own_level) ?? ''}`.replace(/ · $/, ''),
      coverage(axis.assessed, axis.total),
      fmtTop(axis) || '—',
    ]),
  })
}
