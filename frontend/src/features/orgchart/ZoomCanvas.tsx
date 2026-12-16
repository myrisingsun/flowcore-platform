import { forwardRef } from 'react'
import { ChartContent, type ChartProps } from './ChartSvg'
import { PanZoom, type PanZoomHandle } from './PanZoom'
import { screenTheme } from './theme'

export type ZoomCanvasHandle = PanZoomHandle

/** Холст органиграммы: нажатия на кнопки и ссылки контактов не начинают перетаскивание. */
export const ZoomCanvas = forwardRef<
  ZoomCanvasHandle,
  Omit<ChartProps, 'theme' | 'contactLinks'> & {
    fitKey: string
    onResize?: (width: number, height: number) => void
  }
>(function ZoomCanvas({ fitKey, onResize, ...chart }, ref) {
  return (
    <PanZoom
      ref={ref}
      width={chart.layout.width}
      height={chart.layout.height}
      fitKey={fitKey}
      onResize={onResize}
      label="Схема управленческой структуры"
      noPanSelector='[role="button"], a'
    >
      <ChartContent {...chart} theme={screenTheme} contactLinks />
    </PanZoom>
  )
})
