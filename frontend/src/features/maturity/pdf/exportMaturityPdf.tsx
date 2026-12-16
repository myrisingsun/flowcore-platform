import type { MaturityOverview } from '../../../api/maturity'
import { fmtAvg, MAX_LEVEL } from '../levels'
import { axisValue, maturityPdfFileName } from '../model'
import { exportRadarReportPdf } from './radarReportPdf'

export const MATURITY_TITLE = 'Зрелость процессов'

export interface MaturityPdfOptions {
  overview: MaturityOverview
  parent: string | null
  /** путь «Все процессы» или «2.7 … › 2.7.3 …» — подпись колонтитула */
  caption: string
  contourName: string
  /** уровень → название (справочник /maturity/levels) */
  levelNames: ReadonlyMap<number, string>
  /** дата формирования (ДД.ММ.ГГГГ) */
  today: string
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null
  /** название сервиса — автор в свойствах PDF */
  creator: string
}

/** Колонки таблицы (pt): код, наименование, среднее, собственная оценка, покрытие. */
const COLUMNS = [
  { title: 'Код', w: 56 },
  { title: 'Наименование', w: 200 },
  { title: 'Среднее', w: 54, right: true },
  { title: 'Собственная оценка', w: 110 },
  { title: 'Покрытие', w: 90 },
]

/** PDF раздела «Зрелость процессов»: паутинка и таблица осей. */
export function exportMaturityPdf(o: MaturityPdfOptions) {
  const { axes, overall } = o.overview
  return exportRadarReportPdf({
    title: MATURITY_TITLE,
    filename: maturityPdfFileName(o.parent),
    caption: o.caption,
    contourName: o.contourName,
    today: o.today,
    logoSrc: o.logoSrc,
    creator: o.creator,
    summary:
      `Средний уровень зрелости: ${fmtAvg(overall.avg)} из ${MAX_LEVEL} · ` +
      `оценено ${overall.assessed} из ${overall.total}`,
    axes: axes.map((axis) => ({ key: axis.number, code: axis.number, name: axis.name })),
    series: [{ name: 'Средний уровень', values: axes.map(axisValue) }],
    max: MAX_LEVEL,
    columns: COLUMNS,
    rows: axes.map((axis) => [
      axis.number,
      axis.name,
      fmtAvg(axis.avg),
      axis.own_level === null
        ? 'не оценено'
        : `${axis.own_level} · ${o.levelNames.get(axis.own_level) ?? ''}`.replace(/ · $/, ''),
      `оценено ${axis.assessed} из ${axis.total}`,
    ]),
  })
}
