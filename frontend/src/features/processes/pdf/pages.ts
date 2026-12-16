import type { ProcessNode } from '../../../api/processes'
import { BASE_SCALE, contentArea, type PaperFormat } from '../../orgchart/pdf/pages'
import { buildMapLayout, type MapLayout, type MapOptions } from '../layout'

export interface MapPage {
  layout: MapLayout
  /** масштаб относительно 100 % (1 px = 0,75 pt) */
  scale: number
  caption: string
}

/** Режим карты на экране: раскрытые подробности и риски — PDF выгружается в нём же. */
export type MapMode = Omit<MapOptions, 'only'>

/** Обзорная страница (вся карта) + по странице на полосу; масштаб — вписать, не больше 100 %. */
export function planMapPages(
  tree: readonly ProcessNode[],
  paper: PaperFormat,
  mode: MapMode = {},
): MapPage[] {
  const area = contentArea(paper)
  const fit = (layout: MapLayout) =>
    Math.min(
      1,
      area.w / (layout.width * BASE_SCALE || 1),
      area.h / (layout.height * BASE_SCALE || 1),
    )
  const overview = buildMapLayout(tree, mode)
  const pages: MapPage[] = [
    { layout: overview, scale: fit(overview), caption: 'Обзор: все типы процессов' },
  ]
  for (const band of overview.bands) {
    const layout = buildMapLayout(tree, { ...mode, only: new Set([band.process.number]) })
    pages.push({ layout, scale: fit(layout), caption: band.title })
  }
  return pages
}

export function mapPdfFileName(paper: PaperFormat): string {
  return `Карта_ключевых_бизнес-процессов_${paper.toUpperCase()}.pdf`
}
