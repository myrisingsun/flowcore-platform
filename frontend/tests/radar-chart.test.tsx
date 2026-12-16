import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { RadarChart, type RadarAxis } from '../src/components'
import { codeSize, labelLayout } from '../src/components/radar'
import { textWidth } from '../src/features/orgchart/text'
import { IT_RADAR_ZONES } from '../src/features/it/levels'
import { WIDE_PROCESSES } from './fixtures/wide'

const AXES: RadarAxis[] = [
  { key: '1.1', code: '1.1', name: 'Стратегическое управление', note: 'оценено 2 из 2' },
  { key: '2.1', code: '2.1', name: 'Девелопмент' },
  {
    key: '2.2',
    code: '2.2',
    name: 'Строительство объектов жилой и коммерческой недвижимости полного цикла',
  },
  { key: '3.1', code: '3.1', name: 'Управление персоналом', clickable: false },
]

const chart = () => screen.getByRole('img')
const axisOf = (key: string) => chart().querySelector(`[data-axis="${key}"]`) as SVGGElement

describe('RadarChart', () => {
  it('на осях только коды; полное название — в подсказке при наведении', () => {
    render(
      <RadarChart
        title="Зрелость"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2.5, 3, 4, 1] }]}
        max={5}
      />,
    )
    const svg = chart()
    expect(svg).toHaveAttribute('data-view', 'radar')
    for (const axis of AXES) expect(axisOf(axis.key).textContent).toBe(axis.code)
    expect(svg.textContent).not.toContain('Строительство')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    fireEvent.mouseEnter(axisOf('2.2'))
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent(
      '2.2 Строительство объектов жилой и коммерческой недвижимости полного цикла',
    )
    expect(tip).toHaveTextContent('Значение: 4')
    expect(axisOf('2.2')).toHaveAttribute('data-active', 'true')
    fireEvent.mouseLeave(axisOf('2.2'))
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    // наведение на точку ряда — та же подсказка; пояснение оси (покрытие) — в ней
    fireEvent.mouseEnter(svg.querySelector('circle[data-point="1.1"]') as Element)
    expect(screen.getByRole('tooltip')).toHaveTextContent('1.1 Стратегическое управление')
    expect(screen.getByRole('tooltip')).toHaveTextContent('оценено 2 из 2')
  })

  it('кольца 1..max, подписи делений на одной оси; min — подписи с нижнего уровня', () => {
    const { unmount } = render(
      <RadarChart
        title="Зрелость"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2.5, 3, 4, 1] }]}
        max={5}
      />,
    )
    expect(chart().querySelectorAll('[data-ring]')).toHaveLength(5)
    const ticks = [...chart().querySelectorAll('[data-tick]')]
    expect(ticks.map((t) => t.textContent)).toEqual(['0', '1', '2', '3', '4', '5'])
    expect(new Set(ticks.map((t) => t.getAttribute('x'))).size).toBe(1)
    expect(chart().querySelectorAll('[data-zone]')).toHaveLength(0)
    unmount()
    render(
      <RadarChart
        title="ИТ"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2.5, 3, 4, 1] }]}
        max={5}
        min={1}
        zones={IT_RADAR_ZONES}
      />,
    )
    expect([...chart().querySelectorAll('[data-tick]')].map((t) => t.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ])
  })

  it('зоны ИТ: три концентрические заливки токенами зон и легенда', () => {
    render(
      <RadarChart
        title="ИТ"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2.5, 3, 4, 1] }]}
        max={5}
        min={1}
        zones={IT_RADAR_ZONES}
      />,
    )
    const zones = [...chart().querySelectorAll('polygon[data-zone]')]
    expect(zones.map((z) => z.getAttribute('fill'))).toEqual([
      'var(--zone-high-100)',
      'var(--zone-ok-100)',
      'var(--zone-low-100)',
    ])
    const legend = screen.getByRole('figure').querySelector('figcaption') as HTMLElement
    for (const label of ['Недостаточно (1–2)', 'Эффективно (3–4)', 'Избыточно (5)'])
      expect(within(legend).getByText(label)).toBeInTheDocument()
  })

  it('значения: точка на каждую оценённую ось, aria-label и скрытая таблица', () => {
    render(
      <RadarChart
        title="Зрелость"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2.5, 3, 4, 1] }]}
        max={5}
      />,
    )
    const svg = chart()
    expect(svg.querySelectorAll('circle[data-point]')).toHaveLength(4)
    expect(svg).toHaveAttribute(
      'aria-label',
      'Зрелость: 1.1 Стратегическое управление — 2,5; 2.1 Девелопмент — 3; ' +
        '2.2 Строительство объектов жилой и коммерческой недвижимости полного цикла — 4; ' +
        '3.1 Управление персоналом — 1',
    )
    const table = screen.getByRole('table', { name: 'Зрелость' })
    expect(
      within(table).getByRole('rowheader', { name: '1.1 Стратегическое управление' }),
    ).toBeInTheDocument()
    expect(within(table).getByRole('cell', { name: '2,5' })).toBeInTheDocument()
  })

  it('null: полый маркер и пунктирная ось без текста «не оценено» у подписи', () => {
    render(
      <RadarChart
        title="Зрелость"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2, null, 4, 1] }]}
        max={5}
      />,
    )
    const svg = chart()
    expect(svg.querySelector('[data-point="2.1"]')).toBeNull()
    expect(svg.querySelectorAll('circle[data-point]')).toHaveLength(3)
    expect(svg.querySelectorAll('[data-unassessed]')).toHaveLength(1)
    expect(axisOf('2.1').querySelector('[data-unassessed]')).not.toBeNull()
    expect(axisOf('2.1').textContent).toBe('2.1')
    expect(svg.querySelector('[data-spoke="2.1"]')).toHaveAttribute('stroke-dasharray', '3 4')
    expect(svg.getAttribute('aria-label')).toContain('2.1 Девелопмент — не оценено')
    expect(within(screen.getByRole('figure')).getByText('не оценено', { selector: 'span' }))
    fireEvent.mouseEnter(axisOf('2.1'))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Значение: не оценено')
  })

  it('клик по оси → onAxisClick; некликабельная ось не реагирует', () => {
    const onAxisClick = vi.fn()
    render(
      <RadarChart
        title="Зрелость"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2, 3, 4, 1] }]}
        max={5}
        onAxisClick={onAxisClick}
      />,
    )
    fireEvent.click(axisOf('2.1').querySelector('text') as Element)
    expect(onAxisClick).toHaveBeenCalledWith('2.1')
    fireEvent.click(axisOf('3.1').querySelector('text') as Element)
    expect(onAxisClick).toHaveBeenCalledTimes(1)
  })

  it('клавиатура: одна точка табуляции, стрелки — соседняя ось, Enter — проваливание', () => {
    const onAxisClick = vi.fn()
    render(
      <RadarChart
        title="Зрелость"
        axes={AXES}
        series={[{ name: 'Среднее', values: [2, 3, 4, 1] }]}
        max={5}
        onAxisClick={onAxisClick}
      />,
    )
    const focusable = AXES.map((a) => axisOf(a.key).getAttribute('tabindex'))
    expect(focusable).toEqual(['0', '-1', '-1', '-1'])
    const first = screen.getByRole('button', { name: '1.1 Стратегическое управление' })
    act(() => first.focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent('1.1 Стратегическое управление')
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(axisOf('2.1'))
    expect(axisOf('2.1')).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tooltip')).toHaveTextContent('2.1 Девелопмент')
    fireEvent.keyDown(axisOf('2.1'), { key: 'Enter' })
    expect(onAxisClick).toHaveBeenCalledWith('2.1')
    fireEvent.keyDown(axisOf('2.1'), { key: 'ArrowLeft' })
    fireEvent.keyDown(axisOf('1.1'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(axisOf('3.1'))
    // некликабельная ось: Enter ничего не делает
    fireEvent.keyDown(axisOf('3.1'), { key: 'Enter' })
    expect(onAxisClick).toHaveBeenCalledTimes(1)
  })

  it('связь с таблицей: activeKey снаружи подсвечивает ось, наведение на ось — строку', () => {
    function Page() {
      const [active, setActive] = useState<string | null>(null)
      return (
        <>
          <RadarChart
            title="Зрелость"
            axes={AXES}
            series={[{ name: 'Среднее', values: [2, 3, 4, 1] }]}
            max={5}
            activeKey={active}
            onActiveChange={setActive}
          />
          <table aria-label="Оси">
            <tbody>
              {AXES.map((a) => (
                <tr
                  key={a.key}
                  data-active={active === a.key || undefined}
                  onMouseEnter={() => setActive(a.key)}
                  onMouseLeave={() => setActive(null)}
                >
                  <td>{a.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )
    }
    render(<Page />)
    const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement
    fireEvent.mouseEnter(axisOf('2.1'))
    expect(row('Девелопмент')).toHaveAttribute('data-active', 'true')
    fireEvent.mouseLeave(axisOf('2.1'))
    expect(row('Девелопмент')).not.toHaveAttribute('data-active')

    fireEvent.mouseEnter(row('Управление персоналом'))
    expect(axisOf('3.1')).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('tooltip')).toHaveTextContent('3.1 Управление персоналом')
  })

  it('35 осей: меньший кегль, выравнивание по стороне, подписи не пересекаются', () => {
    const n = WIDE_PROCESSES.length
    expect(codeSize(n)).toBeLessThan(codeSize(12))
    const labels = labelLayout(WIDE_PROCESSES.map(([code]) => code))
    expect(labels.every((l) => l.size === codeSize(n))).toBe(true)
    for (const l of labels) {
      if (l.cos > 0.2) expect(l.anchor).toBe('start')
      if (l.cos < -0.2) expect(l.anchor).toBe('end')
      // рамка текста — по оценке ширины кода
      const w = textWidth(WIDE_PROCESSES[labels.indexOf(l)][0], l.size, true)
      expect(l.box.right - l.box.left).toBeCloseTo(w)
    }
    for (let i = 0; i < n; i += 1)
      for (let j = i + 1; j < n; j += 1) {
        const a = labels[i].hit
        const b = labels[j].hit
        const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
        expect(overlap, `${WIDE_PROCESSES[i][0]} × ${WIDE_PROCESSES[j][0]}`).toBe(false)
      }
  })

  it('меньше трёх осей — столбчатый вид', () => {
    const onAxisClick = vi.fn()
    render(
      <RadarChart
        title="Зрелость"
        axes={AXES.slice(0, 2)}
        series={[{ name: 'Среднее', values: [2.5, null] }]}
        max={5}
        onAxisClick={onAxisClick}
      />,
    )
    const svg = chart()
    expect(svg).toHaveAttribute('data-view', 'bars')
    expect(svg.querySelectorAll('[data-point]')).toHaveLength(1)
    expect(axisOf('2.1').textContent).toContain('не оценено')
    fireEvent.click(axisOf('1.1').querySelector('text') as Element)
    expect(onAxisClick).toHaveBeenCalledWith('1.1')
  })

  it('два ряда: легенда и оба ряда в aria-label; без осей — пустое состояние', () => {
    const { unmount } = render(
      <RadarChart
        title="Сравнение"
        axes={AXES}
        series={[
          { name: 'Сейчас', values: [2, 3, 4, 1] },
          { name: 'Ранее', values: [1, 2, null, 1] },
        ]}
        max={5}
      />,
    )
    expect(screen.getByRole('figure').querySelector('figcaption')).toHaveTextContent('СейчасРанее')
    expect(chart().querySelectorAll('[data-series]')).toHaveLength(2)
    expect(chart().getAttribute('aria-label')).toContain(
      '1.1 Стратегическое управление — Сейчас 2, Ранее 1',
    )
    fireEvent.mouseEnter(axisOf('2.2'))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Сейчас: 4')
    expect(screen.getByRole('tooltip')).toHaveTextContent('Ранее: не оценено')
    unmount()
    render(<RadarChart title="Пусто" axes={[]} series={[]} max={5} />)
    expect(screen.getByText('Нет данных для диаграммы.')).toBeInTheDocument()
  })
})
