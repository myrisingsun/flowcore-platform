import { renderToStaticMarkup } from 'react-dom/server'
import type { RiskHeatmap } from '../../../api/riskAnalytics'
import { resolvedTheme } from '../../orgchart/theme'
import { HeatmapSvg } from './HeatmapSvg'

/** Что выгружается вместе с картой: подпись режима и пометки среза (фильтры, current_fields). */
export interface HeatmapExportInfo {
  caption: string
  notes: string[]
}

/**
 * Разметка SVG карты для выгрузки: PNG — с заголовком и встроенным шрифтом; PDF — без
 * заголовка (он в колонтитуле страницы), сразу пометки и сетка.
 */
export function heatmapMarkup(
  data: RiskHeatmap,
  info: HeatmapExportInfo,
  kind: 'pdf' | 'png',
  fontCss = '',
): string {
  const svg = renderToStaticMarkup(
    <HeatmapSvg
      data={data}
      theme={resolvedTheme()}
      caption={info.caption}
      title={kind === 'png'}
      notes={info.notes}
    />,
  )
  return fontCss ? svg.replace(/^<svg([^>]*)>/, `<svg$1><style>${fontCss}</style>`) : svg
}
