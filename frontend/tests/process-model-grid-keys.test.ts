import { describe, expect, it } from 'vitest'
import { nextStop, type Stop } from '../src/features/process-model/gridKeys'

/** Стрелки сетки «Этапы и гейты» и матрицы RACI (спринт 62, ADR-47 и ADR-48). */

const stop = (row: number, line: number, from: number, to = from): Stop => ({ row, line, from, to })

/** Два этапа, гейт у второго; строка из двух линий с подписью; строка-заголовок; строка без подписи. */
const GRID = [
  stop(0, 0, 0),
  stop(0, 0, 1),
  stop(1, 1, 1),
  stop(2, 2, -1),
  stop(2, 2, 0),
  stop(2, 2, 1),
  stop(2, 3, 0, 1),
  stop(3, 4, -1),
  stop(4, 5, 1),
]
const from = (at: number, key: string, ctrl = false, drift = true) =>
  nextStop(GRID, at, key, { ctrl, drift })

describe('nextStop', () => {
  it('влево и вправо — по линии; с первой карточки — на подпись своей строки', () => {
    expect(from(4, 'ArrowRight')).toBe(5)
    expect(from(5, 'ArrowRight')).toBeNull()
    expect(from(4, 'ArrowLeft')).toBe(3)
    expect(from(6, 'ArrowLeft')).toBe(3)
    // подписи нет: чужая не подходит
    expect(from(8, 'ArrowLeft')).toBeNull()
  })

  it('вверх и вниз — ближайшая линия с тем же этапом; подписи — друг за другом', () => {
    expect(from(0, 'ArrowDown')).toBe(4)
    expect(from(1, 'ArrowDown')).toBe(2)
    expect(from(5, 'ArrowDown')).toBe(6)
    expect(from(6, 'ArrowDown')).toBe(8)
    expect(from(5, 'ArrowUp')).toBe(2)
    expect(from(3, 'ArrowDown')).toBe(7)
    expect(from(7, 'ArrowUp')).toBe(3)
  })

  it('своего этапа дальше нет — ближайшее; без `drift` — на месте', () => {
    expect(from(3, 'ArrowUp')).toBe(2)
    expect(nextStop(GRID.slice(0, 6), 4, 'ArrowDown', { ctrl: false, drift: true })).toBeNull()
    const gap = [stop(0, 0, 0), stop(1, 1, 3), stop(2, 2, 5)]
    expect(nextStop(gap, 0, 'ArrowDown', { ctrl: false, drift: true })).toBe(1)
    expect(nextStop(gap, 0, 'ArrowDown', { ctrl: false, drift: false })).toBeNull()
  })

  it('Home / End — края линии, с Ctrl — всей области; другие клавиши не обрабатываются', () => {
    expect(from(5, 'Home')).toBe(3)
    expect(from(3, 'End')).toBe(5)
    expect(from(5, 'Home', true)).toBe(0)
    expect(from(5, 'End', true)).toBe(8)
    expect(from(5, 'PageDown')).toBeNull()
  })
})
