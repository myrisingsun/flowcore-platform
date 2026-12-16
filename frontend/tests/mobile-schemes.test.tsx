import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { labelLayout, radarBounds, screenLabelSize } from '../src/components/radar'
import { pinchTransform } from '../src/features/orgchart/gestures'
import { PanZoom } from '../src/features/orgchart/PanZoom'
import { HEAT_SCREEN, heatScreenLayout } from '../src/features/risk/analytics/heatmap'
import { WIDE_PROCESSES } from './fixtures/wide'

/** Спринт 24: жесты холста, раскладка подписей радара, геометрия тепловой карты. */

const scaleOf = (g: Element) => {
  const m = /scale\(([\d.]+)\)/.exec(g.getAttribute('transform') ?? '')
  return m ? Number(m[1]) : 1
}
const translateOf = (g: Element) => {
  const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(g.getAttribute('transform') ?? '')
  return m ? [Number(m[1]), Number(m[2])] : [0, 0]
}

function canvas() {
  render(
    <PanZoom width={400} height={300} fitKey="a" label="Схема">
      <rect width={400} height={300} />
    </PanZoom>,
  )
  const svg = screen.getByRole('group', { name: 'Схема' })
  return { svg, g: svg.querySelector('g') as SVGGElement }
}

const touch = (id: number, x: number, y: number) => ({
  pointerId: id,
  pointerType: 'touch',
  clientX: x,
  clientY: y,
})

describe('жесты холста (pointer events)', () => {
  it('щипок двумя пальцами меняет масштаб', () => {
    const { svg, g } = canvas()
    fireEvent.pointerDown(svg, touch(1, 100, 100))
    fireEvent.pointerDown(svg, touch(2, 200, 100))
    fireEvent.pointerMove(svg, touch(2, 300, 100))
    expect(scaleOf(g)).toBeCloseTo(2, 5)
    fireEvent.pointerMove(svg, touch(1, 250, 100))
    expect(scaleOf(g)).toBeCloseTo(0.5, 5)
    fireEvent.pointerUp(svg, touch(1, 250, 100))
    fireEvent.pointerUp(svg, touch(2, 300, 100))
  })

  it('один палец — перетаскивание без смены масштаба; малый сдвиг — нажатие', () => {
    const { svg, g } = canvas()
    fireEvent.pointerDown(svg, touch(1, 50, 50))
    fireEvent.pointerMove(svg, touch(1, 53, 52))
    expect(g.getAttribute('transform')).toBeNull()
    fireEvent.pointerMove(svg, touch(1, 90, 20))
    expect(translateOf(g)).toEqual([40, -30])
    expect(scaleOf(g)).toBe(1)
    fireEvent.pointerUp(svg, touch(1, 90, 20))
  })

  it('мышь не запускает жесты касания; кнопки «+ / −» меняют масштаб', () => {
    const { svg, g } = canvas()
    fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0 })
    fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'mouse', clientX: 80, clientY: 0 })
    expect(g.getAttribute('transform')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Приблизить' }))
    expect(scaleOf(g)).toBeCloseTo(1.5, 5)
    fireEvent.click(screen.getByRole('button', { name: 'Отдалить' }))
    expect(scaleOf(g)).toBeCloseTo(1, 5)
    expect(screen.getByRole('button', { name: 'Вписать в экран' })).toBeInTheDocument()
  })

  it('двойное касание: пустой холст — приблизить; узел (noPanSelector) — без масштаба и второго нажатия', () => {
    const onNode = vi.fn()
    render(
      <PanZoom width={400} height={300} fitKey="a" label="Схема" noPanSelector='[role="button"]'>
        <g role="button" aria-label="Узел" onClick={onNode}>
          <rect width={40} height={40} />
        </g>
      </PanZoom>,
    )
    const svg = screen.getByRole('group', { name: 'Схема' })
    const g = svg.querySelector('g') as SVGGElement
    const node = screen.getByRole('button', { name: 'Узел' })
    const tap = (target: Element, x: number, y: number) => {
      fireEvent.pointerDown(target, touch(1, x, y))
      fireEvent.pointerUp(target, touch(1, x, y))
      fireEvent.click(target)
    }
    tap(node, 10, 10)
    tap(node, 12, 11)
    expect(onNode).toHaveBeenCalledTimes(1)
    expect(g.getAttribute('transform')).toBeNull()

    tap(svg, 200, 150)
    tap(svg, 202, 151)
    expect(scaleOf(g)).toBeCloseTo(1.5, 5)
    expect(onNode).toHaveBeenCalledTimes(1)
  })

  it('pinchTransform: точка под серединой пальцев остаётся под ними', () => {
    const start = { x: 10, y: 20, k: 1 }
    const next = pinchTransform(
      start,
      [
        [0, 0],
        [100, 0],
      ],
      [
        [50, 50],
        [250, 50],
      ],
    )
    expect(next.k).toBe(2)
    // середина (50, 0) в начале → точка схемы (40, -20); после жеста она под (150, 50)
    expect(next.x + 40 * next.k).toBeCloseTo(150)
    expect(next.y - 20 * next.k).toBeCloseTo(50)
    expect(
      pinchTransform(
        start,
        [
          [0, 0],
          [100, 0],
        ],
        [
          [0, 0],
          [900, 0],
        ],
        (k) => Math.min(3, k),
      ).k,
    ).toBe(3)
  })
})

type Box = { left: number; top: number; right: number; bottom: number }
const hit = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('раскладка подписей радара', () => {
  const codes = (n: number) =>
    Array.from({ length: n }, (_, i) => WIDE_PROCESSES[i % WIDE_PROCESSES.length][0])

  it.each([3, 4, 6, 8, 12, 24, 35, 60])('%i осей: зоны нажатия подписей не пересекаются', (n) => {
    // кегль экрана: 1440 / 768 / 375 / 320 px ширины сцены
    for (const stage of [760, 680, 311, 256]) {
      const labels = labelLayout(codes(n), screenLabelSize(n, stage))
      for (let i = 0; i < n; i += 1)
        for (let j = i + 1; j < n; j += 1)
          expect(hit(labels[i].hit, labels[j].hit), `${n}: ${i} × ${j} (${stage})`).toBe(false)
    }
  })

  it('на узкой сцене кегль крупнее (не мельче 12 px), рамка вмещает все подписи', () => {
    expect(screenLabelSize(4, null)).toBe(15)
    const size = screenLabelSize(4, 311)
    expect((size * 311) / 760).toBeGreaterThanOrEqual(11.5)
    const labels = labelLayout(['1.1', '2.1', '2.2', '3.1'], size)
    const box = radarBounds(labels)
    for (const l of labels) {
      expect(l.hit.left).toBeGreaterThanOrEqual(box.x)
      expect(l.hit.right).toBeLessThanOrEqual(box.x + box.width)
      expect(l.hit.top).toBeGreaterThanOrEqual(box.y)
      expect(l.hit.bottom).toBeLessThanOrEqual(box.y + box.height)
    }
  })
})

describe('тепловая карта на экране', () => {
  it('viewBox по геометрии: широкая — как выгрузка, компактная — уже, ячейки 5×5 внутри', () => {
    const wide = heatScreenLayout(HEAT_SCREEN.wide)
    expect(wide.viewBox).toBe('0 0 688 428')
    const compact = heatScreenLayout(HEAT_SCREEN.compact)
    expect(compact.viewBox).toBe(`0 0 ${compact.width} ${compact.height}`)
    expect(compact.width).toBeLessThanOrEqual(320)
    const last = compact.cellAt(4, 4)
    expect(last.x + last.width).toBe(compact.width)
    expect(last.y + last.height).toBe(compact.height)
    // на 320 px (ширина карточки ≈ 240 px) число в ячейке — не мельче 16 px
    expect((HEAT_SCREEN.compact.count * 240) / compact.width).toBeGreaterThanOrEqual(16)
  })
})
