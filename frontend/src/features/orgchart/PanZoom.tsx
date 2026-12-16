import { select } from 'd3-selection'
import { zoom, zoomIdentity, zoomTransform, type ZoomBehavior, type ZoomTransform } from 'd3-zoom'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  type ReactNode,
} from 'react'
import { Button } from '../../components'
import { pinchTransform, type Point } from './gestures'
import styles from './Orgchart.module.css'

export interface PanZoomHandle {
  fit: () => void
  zoomBy: (factor: number) => void
  /** показать точку холста в центре экрана, масштаб не меняется */
  panTo: (x: number, y: number) => void
  /**
   * Закрепить текущий вид, как после сдвига пользователем: смена размера холста и схемы его
   * больше не возвращает к исходному. Сам вид не меняется; закрепление снимают смена `fitKey` и
   * «Вписать».
   */
  hold: () => void
}

export interface PanZoomProps {
  width: number
  height: number
  /** смена ключа — автоподгонка «Вписать в экран» (при `start` — первый вид) */
  fitKey: string
  /**
   * Первый вид вместо «Вписать в экран»: масштаб 1, точка холста — у левого края по центру
   * высоты. Если до точки от левого края холста не больше половины ширины экрана, холст показан
   * с левого края; выше верхнего края холст не опускается. Кнопка «Вписать» вписывает как обычно;
   * смена размера холста повторяет тот вид, что был применён последним, — первый или вписанный.
   */
  start?: { x: number; y: number }
  /**
   * Исходный вид оставляет место кнопкам масштаба (слева внизу): первый вид ставит точку `start`
   * правее кнопок, если они не шире половины холста; «Вписать» вписывает схему над кнопками.
   */
  clearControls?: boolean
  label: string
  /** элементы, нажатие мышью на которые не начинает перетаскивание */
  noPanSelector?: string
  /** размер холста в px — при монтировании и при изменении, пока пользователь не двигал схему
   * сам (иначе перестроение «Авто» сбросило бы его масштаб и сдвиг) */
  onResize?: (width: number, height: number) => void
  children: ReactNode
}

const MARGIN = 24
/** Зазор между кнопками масштаба и схемой (`clearControls`). */
const CONTROLS_GAP = 12
const SCALE_EXTENT: [number, number] = [0.05, 3]
/** Шаг кнопок «+ / −» и двойного касания. */
const ZOOM_STEP = 1.5
/** Сдвиг пальца (px), после которого касание — перетаскивание, а не нажатие. */
const TAP_SLOP = 8
/** Двойное касание: пауза и разброс между касаниями. */
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_PX = 32
/** После касания совместимые события мыши (mousedown, dblclick) d3-zoom не обрабатывает. */
const TOUCH_MOUSE_MS = 800

/**
 * SVG-холст: мышь, колесо и трекпад — d3-zoom; касания — pointer events (один палец —
 * перетаскивание, два — масштаб щипком, двойное касание — приблизить). Состояние трансформации
 * хранит d3-zoom, трансформация применяется к <g> напрямую, без перерисовки React.
 */
export const PanZoom = forwardRef<PanZoomHandle, PanZoomProps>(function PanZoom(
  { width, height, fitKey, start, clearControls = false, label, noPanSelector, onResize, children },
  ref,
) {
  const svgRef = useRef<SVGSVGElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const gRef = useRef<SVGGElement>(null)
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null)
  // пользователь сдвигал или масштабировал схему: смена размера холста больше не вписывает её
  const movedByUser = useRef(false)
  // какой исходный вид применён последним: смена размера холста повторяет его же
  const lastHome = useRef<'fit' | 'start' | null>(null)

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    let lastTouch = -Infinity
    const behavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent(SCALE_EXTENT)
      // явная область: без чтения width.baseVal (нет в jsdom)
      .extent(() => [
        [0, 0],
        [svg.clientWidth, svg.clientHeight],
      ])
      // касания обрабатываются ниже через pointer events
      .touchable(() => false)
      // небольшой сдвиг мыши ещё считается щелчком
      .clickDistance(4)
      .filter((event: Event) => {
        const mouse = event as MouseEvent
        if (event.type !== 'wheel' && performance.now() - lastTouch < TOUCH_MOUSE_MS) return false
        return (
          (!mouse.ctrlKey || event.type === 'wheel') &&
          !mouse.button &&
          !(noPanSelector && (event.target as Element).closest(noPanSelector))
        )
      })
      .on('zoom', (event) => {
        if (event.sourceEvent) movedByUser.current = true
        gRef.current?.setAttribute('transform', event.transform.toString())
      })
    const selection = select(svg)
    selection.call(behavior)
    zoomRef.current = behavior

    const apply = (t: ZoomTransform) => selection.call(behavior.transform, t)
    const clampK = (k: number) => Math.max(SCALE_EXTENT[0], Math.min(SCALE_EXTENT[1], k))
    const local = (event: PointerEvent): Point => {
      const rect = svg.getBoundingClientRect()
      return [event.clientX - rect.left, event.clientY - rect.top]
    }

    // Активные пальцы и опорное состояние жеста (пересчитывается при смене числа пальцев).
    const fingers = new Map<number, Point>()
    let base: { transform: ZoomTransform; points: Point[] } | null = null
    let moved = false
    let startPoint: Point | null = null
    let lastTap: { time: number; point: Point } | null = null
    let suppressClick = false

    const rebase = () => {
      base = { transform: zoomTransform(svg), points: [...fingers.values()].slice(0, 2) }
    }

    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return
      lastTouch = performance.now()
      const point = local(event)
      fingers.set(event.pointerId, point)
      if (fingers.size === 1) {
        moved = false
        suppressClick = false
        startPoint = point
      } else moved = true
      rebase()
    }

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !fingers.has(event.pointerId) || !base) return
      lastTouch = performance.now()
      const point = local(event)
      fingers.set(event.pointerId, point)
      if (!moved && startPoint) {
        const dist = Math.hypot(point[0] - startPoint[0], point[1] - startPoint[1])
        if (dist < TAP_SLOP) return
        moved = true
      }
      event.preventDefault()
      movedByUser.current = true
      const now = [...fingers.values()].slice(0, 2)
      const t0 = base.transform
      if (now.length >= 2 && base.points.length >= 2) {
        const next = pinchTransform(
          { x: t0.x, y: t0.y, k: t0.k },
          [base.points[0], base.points[1]],
          [now[0], now[1]],
          clampK,
        )
        apply(zoomIdentity.translate(next.x, next.y).scale(next.k))
      } else {
        const [x0, y0] = base.points[0]
        apply(zoomIdentity.translate(t0.x + now[0][0] - x0, t0.y + now[0][1] - y0).scale(t0.k))
      }
    }

    const onUp = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !fingers.has(event.pointerId)) return
      lastTouch = performance.now()
      const point = fingers.get(event.pointerId) as Point
      fingers.delete(event.pointerId)
      if (fingers.size > 0) {
        rebase()
        return
      }
      base = null
      if (moved || event.type === 'pointercancel') {
        suppressClick = moved
        lastTap = null
        return
      }
      // двойное касание: по пустому холсту — приблизить к точке касания; по элементу
      // управления (noPanSelector) — без масштаба, второе нажатие не срабатывает
      const now = performance.now()
      if (
        lastTap &&
        now - lastTap.time < DOUBLE_TAP_MS &&
        Math.hypot(point[0] - lastTap.point[0], point[1] - lastTap.point[1]) < DOUBLE_TAP_PX
      ) {
        lastTap = null
        const target = event.target instanceof Element ? event.target : null
        if (noPanSelector && target?.closest(noPanSelector)) {
          suppressClick = true
          return
        }
        movedByUser.current = true
        selection.call(behavior.scaleBy, ZOOM_STEP, [point[0], point[1]])
      } else lastTap = { time: now, point }
    }

    // нажатие после перетаскивания пальцем не выбирает узел под пальцем
    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClick) return
      suppressClick = false
      event.stopPropagation()
      event.preventDefault()
    }

    svg.addEventListener('pointerdown', onDown)
    svg.addEventListener('pointermove', onMove)
    svg.addEventListener('pointerup', onUp)
    svg.addEventListener('pointercancel', onUp)
    svg.addEventListener('click', onClickCapture, true)
    return () => {
      selection.on('.zoom', null)
      svg.removeEventListener('pointerdown', onDown)
      svg.removeEventListener('pointermove', onMove)
      svg.removeEventListener('pointerup', onUp)
      svg.removeEventListener('pointercancel', onUp)
      svg.removeEventListener('click', onClickCapture, true)
    }
  }, [noPanSelector])

  /**
   * Место кнопок масштаба на холсте (`clearControls`): `right` — от левого края холста до правого
   * края кнопок с зазором, `bottom` — от верхнего края кнопок до нижнего края холста; без
   * `clearControls` — нули.
   */
  const controlsBox = useCallback(() => {
    const svg = svgRef.current
    const bar = barRef.current
    if (!clearControls || !svg || !bar) return { right: 0, bottom: 0 }
    const area = svg.getBoundingClientRect()
    const box = bar.getBoundingClientRect()
    if (box.width === 0) return { right: 0, bottom: 0 }
    // с шагом 4 px: ширина подписей кнопок дробная и зависит от загрузки шрифта — первый вид не
    // должен сдвигаться на доли пикселя от загрузки к загрузке
    const grid = (v: number) => Math.ceil(v / 4) * 4
    return {
      right: grid(box.right - area.left + CONTROLS_GAP),
      bottom: grid(Math.max(0, area.bottom - box.top)),
    }
  }, [clearControls])

  const fit = useCallback(() => {
    const svg = svgRef.current
    const behavior = zoomRef.current
    if (!svg || !behavior || !width || !height) return
    const w = svg.clientWidth
    const h = svg.clientHeight
    if (!w || !h) return
    // схема — над кнопками масштаба
    const below = controlsBox().bottom
    const k = Math.min(1.5, (w - MARGIN * 2) / width, (h - MARGIN * 2 - below) / height)
    const t = zoomIdentity
      .translate((w - width * k) / 2, Math.max(MARGIN, (h - below - height * k) / 2))
      .scale(k)
    movedByUser.current = false
    lastHome.current = 'fit'
    select(svg).call(behavior.transform, t)
  }, [width, height, controlsBox])

  const startX = start?.x
  const startY = start?.y
  /** Исходный вид: «Вписать в экран» или, при `start`, начало схемы в масштабе 1. */
  const home = useCallback(() => {
    if (startX === undefined || startY === undefined) return fit()
    const svg = svgRef.current
    const behavior = zoomRef.current
    if (!svg || !behavior) return
    const w = svg.clientWidth
    const h = svg.clientHeight
    if (!w || !h) return
    let x = startX <= w / 2 ? MARGIN : MARGIN - startX
    // точка — правее кнопок масштаба: узлы у левого края не уходят под них (на узком холсте, где
    // кнопки шире половины, — нет)
    const { right } = controlsBox()
    if (right <= w / 2) x = Math.max(x, right - startX)
    const t = zoomIdentity.translate(x, Math.min(MARGIN, h / 2 - startY))
    movedByUser.current = false
    lastHome.current = 'start'
    select(svg).call(behavior.transform, t)
  }, [fit, startX, startY, controlsBox])

  const zoomBy = useCallback((factor: number) => {
    const svg = svgRef.current
    const behavior = zoomRef.current
    if (!svg || !behavior) return
    movedByUser.current = true
    select(svg).call(behavior.scaleBy, factor)
  }, [])

  const panTo = useCallback((x: number, y: number) => {
    const svg = svgRef.current
    const behavior = zoomRef.current
    if (!svg || !behavior) return
    movedByUser.current = true
    select(svg).call(behavior.translateTo, x, y)
  }, [])

  const hold = useCallback(() => {
    movedByUser.current = true
  }, [])

  useImperativeHandle(ref, () => ({ fit, zoomBy, panTo, hold }), [fit, zoomBy, panTo, hold])

  // Автоподгонка при смене fitKey (не при каждой перерисовке).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => home(), [fitKey])

  // Холст сменил размер (раскладка страницы, поворот экрана) — вписать заново, пока
  // пользователь не двигал схему сам; при `start` — повторить последний исходный вид.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (movedByUser.current) return
      onResize?.(svg.clientWidth, svg.clientHeight)
      if (lastHome.current === 'fit') fit()
      else home()
    })
    observer.observe(svg)
    return () => observer.disconnect()
  }, [fit, home, onResize])

  return (
    <>
      <svg ref={svgRef} className={styles.svg} role="group" aria-label={label}>
        <g ref={gRef}>{children}</g>
      </svg>
      <div
        ref={barRef}
        className={styles.zoomBar}
        role="group"
        aria-label="Масштаб схемы"
        data-floating
      >
        <Button
          variant="secondary"
          className={styles.zoomButton}
          aria-label="Отдалить"
          title="Отдалить"
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          −
        </Button>
        <Button
          variant="secondary"
          className={styles.zoomButton}
          aria-label="Приблизить"
          title="Приблизить"
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          +
        </Button>
        <Button
          variant="secondary"
          className={styles.zoomButton}
          aria-label="Вписать в экран"
          onClick={fit}
        >
          Вписать
        </Button>
      </div>
    </>
  )
})
