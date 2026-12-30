import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { readModelUrl, writeModelUrl } from '../src/features/process-model/urlState'
import { toTree } from './fixtures/processes'
import { demoConditions, developerGrid } from './fixtures/stageGrid'
import { processConditionsRow } from './fixtures/scenario'
import { gateArtifact } from './fixtures/stages'
import { json, mockApi, testUser, type TestRole } from './helpers'

/**
 * Связи, фокус и паспорт гейта на странице (спринт 59, ADR-47): демо-набор без названий и людей.
 * Данные — «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const GRID = developerGrid()
let search = ''
function Probe() {
  const location = useLocation()
  useEffect(() => {
    search = location.search
  }, [location.search])
  return null
}

async function open(query = '', role: TestRole = 'admin') {
  mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(toTree(GRID.processes)),
    'GET /processes/owners': () => json({ import: null, rows: GRID.owners, unmatched: [] }),
    'GET /process-model': () =>
      json({
        flows: GRID.flows,
        outputs: [],
        control_points: [],
        process_points: [],
        conditions: demoConditions(),
        process_conditions: GRID.processConditions,
        scenarios: [],
        stages: GRID.stages,
        gates: GRID.gates,
        process_stages: GRID.processStages,
      }),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[`/developer/process-model?view=stages${query}`]}>
          <App />
          <Probe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
}

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
/** номера процессов с яркими карточками */
const lit = () =>
  [
    ...new Set(
      all('[data-card]')
        .filter((el) => !/dim/.test(el.className))
        .map((el) => el.dataset.process!),
    ),
  ].sort()
const lines = (state: string) =>
  all(`[data-link][data-state="${state}"]`).map((el) => el.dataset.link!)
const card = (number: string) => document.querySelector<HTMLElement>(`[data-process="${number}"]`)!
const gateButton = (code: string) =>
  screen.getByRole('button', { name: new RegExp(`^Гейт ${code} `) })
const passport = (code: string) => screen.findByRole('complementary', { name: `Гейт ${code}` })
const note = () => document.querySelector('[data-explain]')!.textContent

describe('линии и фокус сетки', () => {
  it('нарисованы все связи; фокус на процессе — ровно его входы и выходы', async () => {
    await open()
    expect(lines('normal')).toHaveLength(28)
    expect(all('[data-link-tag]')).toHaveLength(1)
    expect(document.querySelector('[data-links]')).toHaveAttribute('aria-hidden', 'true')
    expect(lit()).toHaveLength(34)
    const pairs = GRID.flows.map((f) => [f.source_number!, f.target_number!])
    for (const number of ['3.2', '7.1', '5.2.2', '4.2', '6.1']) {
      fireEvent.click(card(number))
      await waitFor(() => expect(search).toContain(`sel=${number}`))
      const own = pairs.filter((p) => p.includes(number))
      expect(lit()).toEqual([...new Set([number, ...own.flat()])].sort())
      expect(lines('bright').sort()).toEqual(own.map((p) => p.join('>')).sort())
      expect(lines('faint')).toHaveLength(28 - own.length)
      const inputs = own.filter((p) => p[1] === number).length
      expect(note()).toContain(
        `Выбран процесс ${number}: входов ${inputs}, выходов ${own.length - inputs}`,
      )
    }
    // повторное нажатие снимает
    fireEvent.click(card('6.1'))
    await waitFor(() => expect(search).toBe('?view=stages&cut=owners'))
    expect(lines('normal')).toHaveLength(28)
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('фокус на гейте — ровно источники; число на гейте, в паспорте и в списке одно', async () => {
    await open()
    for (const gate of GRID.gates) {
      fireEvent.click(gateButton(gate.code))
      const panel = await passport(gate.code)
      expect(search).toBe(`?view=stages&cut=owners&gate=${gate.id}`)
      expect(lit()).toEqual([...new Set(gate.artifacts.map((a) => a.source_number!))].sort())
      expect(lines('faint')).toHaveLength(28)
      const count = gate.artifacts.length
      expect(gateButton(gate.code)).toHaveTextContent(`артефактов: ${count}`)
      expect(gateButton(gate.code)).toHaveAttribute('aria-pressed', 'true')
      expect(panel).toHaveTextContent(`Обязательные артефакты · ${count}`)
      expect(
        within(within(panel).getByRole('list', { name: /^Артефакты гейта/ })).getAllByRole(
          'listitem',
        ),
      ).toHaveLength(count)
      expect(note()).toContain(`Выбран гейт ${gate.code}: обязательных артефактов ${count}`)
    }
    fireEvent.click(gateButton('G8'))
    await waitFor(() => expect(search).toBe('?view=stages&cut=owners'))
    expect(lit()).toHaveLength(34)
  })

  it('процесс и гейт исключают друг друга; источник в паспорте выбирает процесс', async () => {
    await open('&sel=2.1')
    await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    await userEvent.click(gateButton('G4'))
    const panel = await passport('G4')
    expect(search).not.toContain('sel=')
    await userEvent.click(within(panel).getByRole('button', { name: /^Источник: 5\.2\.1 / }))
    const process = await screen.findByRole('complementary', { name: 'Процесс 5.2.1' })
    expect(search).toBe('?view=stages&cut=owners&sel=5.2.1')
    expect(within(process).getByRole('heading', { level: 3 })).toHaveFocus()
    expect(within(process).getByRole('region', { name: 'Артефакты к гейтам' })).toHaveTextContent(
      'для гейта G4',
    )
    expect(process).toHaveTextContent('Условия: Синт-Финансирование: Синт-Проектное')
  })

  it('клавиатура: Enter — в паспорт, Esc — обратно на гейт', async () => {
    await open()
    gateButton('G2').focus()
    await userEvent.keyboard('{Enter}')
    expect(within(await passport('G2')).getByRole('heading', { level: 3 })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(gateButton('G2')).toHaveFocus()
    expect(search).toBe('?view=stages&cut=owners')
  })

  it('сценарий: процесс зачёркнут, линии пунктиром, счётчик пересчитан; «Сбросить всё» — исходный вид', async () => {
    const g4 = GRID.gates.find((g) => g.code === 'G4')!
    await open(`&gate=${g4.id}&cond=32`)
    const panel = await passport('G4')
    expect(gateButton('G4')).toHaveTextContent('артефактов: 2')
    expect(panel).toHaveTextContent('Обязательные артефакты · 2')
    expect(panel).toHaveTextContent('Не требуются в этом сценарии · 1')
    // 5.2 выключен, вместе с ним — его подпроцессы 5.2.1 и 5.2.2
    expect(card('5.2.1').className).toMatch(/struck/)
    expect(card('5.2.1').className).toMatch(/dim/)
    expect(
      all('[data-link][data-off]')
        .map((el) => el.dataset.link)
        .sort(),
    ).toEqual(['3.2>5.2.2', '4.1>5.2.2', '5.1.1>5.2', '5.2.1>5.2.2'])
    expect(document.querySelector('[data-link="5.2.1>5.2.2"] path')).toHaveAttribute(
      'stroke-dasharray',
      '5 4',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    await waitFor(() => expect(search).toBe('?view=stages&cut=owners'))
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(lit()).toHaveLength(34)
    expect(lines('normal')).toHaveLength(28)
    expect(gateButton('G4')).toHaveTextContent('артефактов: 3')
  })

  it('выбранный процесс скрыт сценарием — сетка в обычном виде, а не вся серая', async () => {
    await open('&sel=5.2.1&cond=32&hide=1')
    await waitFor(() => expect(document.querySelector('[data-process="5.2.1"]')).toBeNull())
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(lines('faint')).toEqual([])
    expect(lines('normal').length).toBeGreaterThan(20)
    expect(all('[data-card]').filter((el) => /dim/.test(el.className))).toEqual([])
    expect(note()).toMatch(/^Тёмная линия/)
    expect(screen.queryByRole('button', { name: 'Снять выбор' })).toBeNull()
  })

  it('скрытый сценарием процесс из «Не связаны» — сетка тоже в обычном виде', async () => {
    const linked = new Set(GRID.flows.flatMap((f) => [f.source_number, f.target_number]))
    const { number } = GRID.processes.find((p) => p.number.includes('.') && !linked.has(p.number))!
    const before = GRID.processConditions
    GRID.processConditions = [...before, processConditionsRow(number, [31])]
    await open(`&sel=${number}&cond=32&hide=1`)
    GRID.processConditions = before
    await waitFor(() => expect(document.querySelector(`[data-process="${number}"]`)).toBeNull())
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(lines('faint')).toEqual([])
    expect(all('[data-card]').filter((el) => /dim/.test(el.className))).toEqual([])
    expect(note()).toMatch(/^Тёмная линия/)
  })

  it('источник без связей скрыт сценарием: из паспорта открывается его панель, «Скрыть неактивные» снято', async () => {
    const linked = new Set(GRID.flows.flatMap((f) => [f.source_number, f.target_number]))
    const { number } = GRID.processes.find((p) => p.number.includes('.') && !linked.has(p.number))!
    const g4 = GRID.gates.find((g) => g.code === 'G4')!
    const before = { conditions: GRID.processConditions, artifacts: g4.artifacts }
    GRID.processConditions = [...before.conditions, processConditionsRow(number, [31])]
    g4.artifacts = [...before.artifacts, gateArtifact(991, 'Синт-Справка', number)]
    try {
      await open(`&gate=${g4.id}&cond=32&hide=1`)
      const source = within(await passport('G4')).getByRole('button', {
        name: new RegExp(`^Источник: ${number.replaceAll('.', '\\.')} `),
      })
      expect(document.querySelector(`[data-process="${number}"]`)).toBeNull()
      await userEvent.click(source)
      expect(
        await screen.findByRole('complementary', { name: `Процесс ${number}` }),
      ).toBeInTheDocument()
      expect(search).toBe(`?view=stages&cond=32&cut=owners&sel=${number}`)
      expect(card(number)).toHaveAttribute('aria-current', 'true')
      expect(screen.getByText(/«Скрыть неактивные» выключено/)).toBeInTheDocument()
    } finally {
      GRID.processConditions = before.conditions
      g4.artifacts = before.artifacts
    }
  })

  it('недействующие связи без выбора: свой вид, ниже действующих; метки бледных линий скрыты', async () => {
    await open('&cond=32')
    const order = all('[data-links] > g [data-link]')
    const off = order.filter((el) => el.dataset.off)
    expect(off).toHaveLength(4)
    expect(off.every((el) => /offLine/.test(el.getAttribute('class')!))).toBe(true)
    expect(order.slice(0, 4)).toEqual(off)
    expect(all('[data-link-tag]')).toHaveLength(1)
    fireEvent.click(card('2.1'))
    await waitFor(() => expect(lines('faint').length).toBeGreaterThan(0))
    expect(all('[data-link-tag]')).toHaveLength(0)
  })

  it('артефакты к гейтам — по сценарию: и на карточке, и в панели процесса', async () => {
    await open('&sel=5.2.1')
    const section = async () =>
      within(await screen.findByRole('complementary', { name: 'Процесс 5.2.1' })).getByRole(
        'region',
        { name: 'Артефакты к гейтам' },
      )
    expect(card('5.2.1')).toHaveTextContent('G4')
    expect(card('5.2.1')).toHaveAccessibleName(/Для гейта G4 даёт документ: /)
    expect(await section()).toHaveTextContent('если Синт-Финансирование: Синт-Проектное')
    expect(await section()).not.toHaveTextContent('Не требуется')
    cleanup()
    await open('&sel=5.2.1&cond=32')
    expect(card('5.2.1')).not.toHaveTextContent('G4')
    expect(card('5.2.1')).toHaveAccessibleName(/Гейту G4 в этом сценарии не требуется: /)
    expect(await section()).toHaveTextContent('Не требуется в этом сценарии')
  })

  it('в заголовке «Артефактов к гейтам» — документы, а не гейты', async () => {
    const own = GRID.gates.find((g) => g.artifacts.some((a) => a.source_number === '2.1'))!
    const before = own.artifacts
    own.artifacts = [...before, gateArtifact(990, 'Синт-Второй документ', '2.1')]
    await open('&sel=2.1')
    const panel = await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    const documents = GRID.gates.flatMap((g) =>
      g.artifacts.filter((a) => a.source_number === '2.1'),
    )
    own.artifacts = before
    const section = within(panel).getByRole('region', { name: 'Артефакты к гейтам' })
    expect(section).toHaveTextContent(`Артефакты к гейтам · ${documents.length}`)
    expect(within(section).getAllByRole('listitem')).toHaveLength(documents.length)
  })

  it('«Снять выбор» — рядом с пояснением, фокус — на гейт или карточку', async () => {
    await open()
    expect(screen.queryByRole('button', { name: 'Снять выбор' })).toBeNull()
    await userEvent.click(gateButton('G4'))
    await passport('G4')
    const clear = screen.getByRole('button', { name: 'Снять выбор' })
    expect(clear.closest('[role="status"]')).toBeNull()
    await userEvent.click(clear)
    await waitFor(() => expect(search).toBe('?view=stages&cut=owners'))
    expect(gateButton('G4')).toHaveFocus()
    await userEvent.click(card('2.1'))
    await userEvent.click(await screen.findByRole('button', { name: 'Снять выбор' }))
    await waitFor(() => expect(search).toBe('?view=stages&cut=owners'))
    expect(card('2.1')).toHaveFocus()
  })

  it('«К паспорту» переносит фокус на заголовок панели', async () => {
    await open()
    await userEvent.click(gateButton('G4'))
    const panel = await passport('G4')
    await userEvent.click(screen.getByText('К паспорту'))
    expect(within(panel).getByRole('heading', { level: 3 })).toHaveFocus()
  })

  it('окно этапа: то же число; источник выбирает процесс в сетке', async () => {
    await open('&cond=32', 'viewer')
    await userEvent.click(screen.getByRole('button', { name: /^4 · / }))
    const info = screen.getByRole('dialog', { name: /^Этап 4 · / })
    expect(info).toHaveTextContent('Обязательные артефакты · 2')
    await userEvent.click(within(info).getByRole('button', { name: /^Источник: 3\.1 / }))
    expect(await screen.findByRole('complementary', { name: 'Процесс 3.1' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('неизвестный гейт в адресе убирается', async () => {
    await open('&gate=999')
    await waitFor(() => expect(search).toBe('?view=stages&cut=owners'))
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})

describe('адрес: gate', () => {
  const read = (query: string) => readModelUrl(new URLSearchParams(query)).gate
  it('только id, только в сетке и без выбранного процесса', () => {
    expect(read('view=stages&gate=7')).toBe(7)
    expect(read('gate=7')).toBeUndefined()
    expect(read('view=stages&sel=2.1&gate=7')).toBeUndefined()
    expect(read('view=stages&gate=G4')).toBeUndefined()
    const start = new URLSearchParams('view=stages&gate=7')
    expect(writeModelUrl(start, { ...readModelUrl(start), sel: '2.1' }).toString()).toBe(
      'view=stages&sel=2.1',
    )
  })
})
