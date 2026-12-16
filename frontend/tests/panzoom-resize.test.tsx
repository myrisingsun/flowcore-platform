import { act, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PanZoom, type PanZoomHandle } from '../src/features/orgchart/PanZoom'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('холст органиграммы: смена размера', () => {
  it('после ручного масштаба размер холста не сообщается — «Авто» не сбрасывает вид', () => {
    let notify: () => void = () => {}
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          notify = cb
        }
        observe() {}
        disconnect() {}
      },
    )
    const onResize = vi.fn()
    const ref = createRef<PanZoomHandle>()
    render(
      <PanZoom ref={ref} width={800} height={600} fitKey="a" label="Схема" onResize={onResize}>
        <rect width={10} height={10} />
      </PanZoom>,
    )
    act(() => notify())
    expect(onResize).toHaveBeenCalledTimes(1)
    act(() => ref.current?.zoomBy(1.5))
    act(() => notify())
    expect(onResize).toHaveBeenCalledTimes(1)
  })
})

describe('холст с первым видом (`start`) и `panTo`', () => {
  /** Размер холста: в jsdom clientWidth / clientHeight всегда 0. */
  const size = { w: 800, h: 600 }
  /** ResizeObserver: как в браузере, сообщает размер при подписке; `notify` — смена размера. */
  let notify: () => void = () => {}

  function setup(w: number, h: number) {
    size.w = w
    size.h = h
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => size.w)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => size.h)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private cb: () => void
        constructor(cb: () => void) {
          this.cb = cb
          notify = cb
        }
        observe() {
          this.cb()
        }
        disconnect() {}
      },
    )
  }

  const START = { x: 224, y: 250 }

  function chart(width: number, start: { x: number; y: number } | null = START) {
    return (
      <PanZoom width={width} height={500} fitKey="a" start={start ?? undefined} label="Схема">
        <rect width={10} height={10} />
      </PanZoom>
    )
  }

  /** Трансформация холста: сдвиг и масштаб. */
  const view = () => {
    const transform = screen.getByRole('group', { name: 'Схема' }).firstElementChild
    const m = /^translate\(([-\d.]+),([-\d.]+)\) scale\(([-\d.]+)\)$/.exec(
      transform?.getAttribute('transform') ?? '',
    )
    if (!m) throw new Error('у холста нет трансформации')
    return { x: Number(m[1]), y: Number(m[2]), k: Number(m[3]) }
  }
  const fitted = (canvas: number, width: number) => (canvas - 48) / width
  const resize = (w: number, h = size.h) => {
    size.w = w
    size.h = h
    act(() => notify())
  }

  it('первый вид — масштаб 1: широкий холст — схема с левого края, узкий — точка у края', () => {
    setup(800, 600)
    const { unmount } = render(chart(3000))
    // до точки не больше половины ширины холста; точка выше середины — схема от верхнего поля
    expect(view()).toEqual({ x: 24, y: 24, k: 1 })
    unmount()

    setup(300, 400)
    render(chart(3000))
    // точка — у левого поля и по центру высоты
    expect(view()).toEqual({ x: 24 - START.x, y: 400 / 2 - START.y, k: 1 })
  })

  it('смена размера холста повторяет первый вид, пока пользователь не вписал или не сдвинул схему', () => {
    setup(800, 600)
    render(chart(3000))
    resize(300, 400)
    expect(view()).toEqual({ x: 24 - START.x, y: 400 / 2 - START.y, k: 1 })
    resize(800, 600)
    expect(view()).toEqual({ x: 24, y: 24, k: 1 })
  })

  it('после «Вписать» смена размера холста и размера схемы вписывает заново, а не возвращает первый вид', () => {
    setup(800, 600)
    const { rerender } = render(chart(3000))
    fireEvent.click(screen.getByRole('button', { name: 'Вписать в экран' }))
    expect(view().k).toBeCloseTo(fitted(800, 3000), 6)

    resize(1000)
    expect(view().k).toBeCloseTo(fitted(1000, 3000), 6)
    expect(view().x).toBeCloseTo(24, 6)

    // схема стала шире (добавлена связь): тот же вписанный вид под новый размер
    rerender(chart(4000))
    expect(view().k).toBeCloseTo(fitted(1000, 4000), 6)

    // новый ключ — снова первый вид
    rerender(
      <PanZoom width={4000} height={500} fitKey="b" start={START} label="Схема">
        <rect width={10} height={10} />
      </PanZoom>,
    )
    expect(view()).toEqual({ x: 24, y: 24, k: 1 })
  })

  it('вид, сдвинутый вручную или через panTo, смена размера не трогает', () => {
    setup(800, 600)
    const ref = createRef<PanZoomHandle>()
    render(
      <PanZoom ref={ref} width={3000} height={500} fitKey="a" start={START} label="Схема">
        <rect width={10} height={10} />
      </PanZoom>,
    )
    // точка схемы — в центре холста, масштаб прежний
    act(() => ref.current?.panTo(1000, 300))
    expect(view()).toEqual({ x: 800 / 2 - 1000, y: 600 / 2 - 300, k: 1 })
    resize(1000)
    expect(view()).toEqual({ x: 800 / 2 - 1000, y: 600 / 2 - 300, k: 1 })

    // после «Вписать» и ручного масштаба — тоже
    fireEvent.click(screen.getByRole('button', { name: 'Вписать в экран' }))
    fireEvent.click(screen.getByRole('button', { name: 'Приблизить' }))
    const zoomed = view()
    expect(zoomed.k).toBeCloseTo(fitted(1000, 3000) * 1.5, 6)
    resize(800)
    expect(view()).toEqual(zoomed)

    // panTo при другом масштабе: точка — в центре, масштаб не меняется
    act(() => ref.current?.panTo(1000, 300))
    expect(view().k).toBe(zoomed.k)
    expect(view().x).toBeCloseTo(800 / 2 - 1000 * zoomed.k, 6)
    expect(view().y).toBeCloseTo(600 / 2 - 300 * zoomed.k, 6)
  })

  it('`hold` закрепляет вид, не меняя его: смена размера холста и схемы его не трогает до нового ключа', () => {
    setup(800, 600)
    const ref = createRef<PanZoomHandle>()
    const chartOf = (width: number, fitKey: string) => (
      <PanZoom ref={ref} width={width} height={500} fitKey={fitKey} start={START} label="Схема">
        <rect width={10} height={10} />
      </PanZoom>
    )
    const { rerender } = render(chartOf(3000, 'a'))
    const first = view()
    act(() => ref.current?.hold())
    expect(view()).toEqual(first)
    resize(300, 400)
    expect(view()).toEqual(first)
    // схема сменила размер (панель, переключатели вида) — наблюдатель пересоздан, вид прежний
    rerender(chartOf(4000, 'a'))
    expect(view()).toEqual(first)
    // новый ключ снимает закрепление: первый вид под текущий размер холста
    rerender(chartOf(4000, 'b'))
    expect(view()).toEqual({ x: 24 - START.x, y: 400 / 2 - START.y, k: 1 })
    resize(800, 600)
    expect(view()).toEqual({ x: 24, y: 24, k: 1 })
  })

  it('без `start` — как раньше: схема вписана при открытии и при смене размера', () => {
    setup(800, 600)
    render(chart(3000, null))
    expect(view().k).toBeCloseTo(fitted(800, 3000), 6)
    resize(1000)
    expect(view().k).toBeCloseTo(fitted(1000, 3000), 6)
    fireEvent.click(screen.getByRole('button', { name: 'Отдалить' }))
    const zoomed = view()
    resize(600)
    expect(view()).toEqual(zoomed)
  })
})
