import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { modelNode } from './fixtures/processModel'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import { gridOwner, ownerRow } from './fixtures/stageGrid'
import { gate, gateArtifact, processStages, STAGES } from './fixtures/stages'
import { flow, toTree } from './fixtures/processes'
import { json, mockApi, problem, testUser, type TestRole } from './helpers'

/** Страница в виде «Этапы и гейты» (спринт 58, ADR-47). Данные — «Синт-…». */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

let search = ''
let back = () => {}
function Probe() {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    search = location.search
    back = () => navigate(-1)
  }, [location.search, navigate])
  return null
}

const TREE = toTree([
  modelNode('2', 'Синт-Тип'),
  modelNode('2.1', 'Синт-Первый', gridOwner(1)),
  modelNode('2.2', 'Синт-Второй', gridOwner(2)),
  modelNode('2.3', 'Синт-Третий', { owner: null }),
  modelNode('2.4', 'Синт-Четвёртый', gridOwner(1)),
])

async function open(
  query: string,
  role: TestRole = 'admin',
  owners = () => json({}),
  model: object = {},
) {
  mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(TREE),
    'GET /processes/owners': owners,
    'GET /process-model': () =>
      json({
        flows: [flow(1, 'Синт-выход', { source_number: '2.1', target_number: '2.2' })],
        outputs: [],
        control_points: [],
        process_points: [],
        conditions: conditionsFixture(),
        process_conditions: [processConditionsRow('2.2', [11])],
        scenarios: scenariosFixture(),
        stages: STAGES,
        gates: [gate(1, 72, 'G1', [gateArtifact(1, 'Синт-Акт', '2.1')])],
        process_stages: [
          processStages('2.1', [
            [71, 72],
            [74, 74],
          ]),
          processStages('2.2', [[72, 73]]),
          processStages('2.3', [[73, 73]]),
        ],
        ...model,
      }),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[`/developer/process-model${query}`]}>
          <App />
          <Probe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('tab', { name: 'Этапы и гейты' })
}
const inOrder = () => json({ import: null, rows: [ownerRow(2), ownerRow(1)], unmatched: [] })
const board = () => screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
const rows = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-owner-row]')].map((el) => el.getAttribute('aria-label'))

describe('вид «Этапы и гейты»', () => {
  it('строки — по оргструктуре; без владельца и без этапа видны и посчитаны; имя карточки полное', async () => {
    await open('?view=stages', 'admin', inOrder)
    const root = await board()
    expect(rows(root)).toEqual([
      'Владелец: Синт-Должность 2 — Синт-Иванов И.И.',
      'Владелец: Синт-Должность 1 — Синт-Иванов И.И.',
      'Без владельца',
    ])
    expect(within(root).getByText('Без владельца · 1')).toBeInTheDocument()
    expect(root.querySelector('[data-gate]')).toHaveTextContent('G1 · артефактов: 1')
    const toggle = screen.getByRole('button', { name: /^Без этапа · 1/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(screen.getByRole('button', { name: /^2\.4 Синт-Четвёртый/ })).toBeInTheDocument()
    expect(
      within(root)
        .getAllByRole('button', { name: /^2\.1 / })
        .map((el) => el.getAttribute('aria-label')),
    ).toEqual([
      '2.1 · 1 из 2 для G1 Синт-Первый; Этапы: Синт-Участок — Синт-Проект; Владелец: Синт-Должность 1 — Синт-Иванов И.И.; Для гейта G1 даёт документ: Синт-Акт',
      '2.1 · 2 из 2 Синт-Первый; Этап: Синт-Гарантия; Владелец: Синт-Должность 1 — Синт-Иванов И.И.',
    ])
  })

  it('настройки графа не показаны, PDF — вся сетка; в графе всё на месте', async () => {
    await open('?view=stages&sel=2.1&trace=from&depth=all', 'admin', inOrder)
    await board()
    expect(screen.queryByRole('button', { name: 'Вид' })).toBeNull()
    // выгружается текущий вид (спринт 62)
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    expect(screen.getByRole('dialog', { name: 'Выгрузить PDF' })).toHaveTextContent('вся сетка')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('button', { name: /^Сбросить: Трассировка/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Подсветка' }))
    const dialog = screen.getByRole('dialog', { name: 'Подсветка' })
    expect(within(dialog).getByRole('combobox', { name: 'Подсветить по' })).toHaveValue('none')
    expect(within(dialog).queryByRole('combobox', { name: 'Трассировка' })).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('tab', { name: 'Граф связей' }))
    expect(await screen.findByRole('button', { name: /^Сбросить: Трассировка/ })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Вид' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить PDF' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Выгрузить PDF' })).not.toHaveAttribute(
      'aria-disabled',
    )
    expect(screen.getByRole('complementary', { name: 'Процесс 2.1' })).toBeInTheDocument()
    expect(search).toBe('?sel=2.1&trace=from&depth=all')
  })

  it('неизвестный вид — граф', async () => {
    await open('?view=matrix')
    expect(await screen.findByRole('button', { name: /^Процесс 2\.1 «/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Граф связей' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('сценарий: не действующий процесс приглушён, при «Скрыть неактивные» его нет', async () => {
    await open('?view=stages&cond=12', 'admin', inOrder)
    await board()
    const off = () =>
      screen.queryByRole('button', { name: /^2\.2 .*Не действует в выбранном сценарии$/ })
    expect(off()).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /Скрыть неактивные/ }))
    await waitFor(() => expect(off()).toBeNull())
    expect(rows(await board())).toHaveLength(2)
  })

  it('порядок оргструктуры не загрузился — сетка есть, причина названа', async () => {
    await open('?view=stages', 'viewer', () => problem(500, 'Синт-ошибка'))
    expect(rows(await board())[0]).toBe('Владелец: Синт-Должность 1 — Синт-Иванов И.И.')
    expect(screen.getByText(/^Порядок оргструктуры не загрузился/)).toBeInTheDocument()
  })

  it('правка этапов — из панели в карточку на нужной вкладке; у гостя её нет', async () => {
    await open('?view=stages&sel=2.1', 'calc_user', inOrder)
    const panel = await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    expect(within(panel).getByRole('region', { name: 'Этапы' })).toHaveTextContent(
      'этапы 1–2 · 1 из 2',
    )
    await userEvent.click(within(panel).getByRole('button', { name: 'Изменить этапы и роли' }))
    const card = await screen.findByRole('dialog', { name: /Синт-Первый/ })
    expect(within(card).getByRole('tab', { name: 'Этапы и роли' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('«Без этапа»: поиск раскрывает полосу, свернуть её можно', async () => {
    await open('?view=stages', 'viewer', inOrder)
    await board()
    const toggle = screen.getByRole('button', { name: /^Без этапа · 1/ })
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'четверт')
    expect(
      screen.getByText('Найдено процессов: 1 · файл PDF — по всем процессам'),
    ).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('найденное не приглушается: причина «не действует» — меткой', async () => {
    await open('?view=stages&cond=12', 'viewer', inOrder)
    await board()
    const second = screen.getByRole('button', { name: /^2\.2 / })
    expect(second.className).toMatch(/dim/)
    expect(second).toHaveTextContent('не действует')
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'второй')
    expect(second.className).not.toMatch(/dim/)
    expect(second).toHaveTextContent('не действует')
    const first = screen.getAllByRole('button', { name: /^2\.1 / })[0]
    expect(first.className).toMatch(/dim/)
    expect(first).not.toHaveTextContent('не действует')
  })

  it('«Скрыть неактивные» скрыло всё — сказано словами', async () => {
    const off = ['2.1', '2.2', '2.3', '2.4'].map((n) => processConditionsRow(n, [11]))
    await open('?view=stages&cond=12&hide=1', 'viewer', inOrder, { process_conditions: off })
    expect(
      await screen.findByText('В выбранном сценарии нет действующих процессов'),
    ).toBeInTheDocument()
  })

  it('этапов нет: поиск молчит; гостя к правке не зовут', async () => {
    const none = { stages: [], gates: [], process_stages: [] }
    await open('?view=stages', 'viewer', inOrder, none)
    await screen.findByRole('heading', { name: 'Этапы проекта ещё не заведены' })
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), '2.1')
    expect(screen.queryByText(/^Найдено|^Ничего не найдено/)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Открыть справочник этапов' })).toBeNull()
    expect(screen.queryByText(/Начните/)).toBeNull()
  })

  it('«Без этапа»: раскрыта насильно — не кнопка; свёрнута — фокус возвращается на неё', async () => {
    await open('?view=stages', 'viewer', inOrder, { process_stages: [] })
    expect(await screen.findByRole('button', { name: /^2\.4 / })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Без этапа/ })).toBeNull()
  })

  it('«Без этапа» свёрнута при открытой панели — фокус на её заголовок', async () => {
    await open('?view=stages', 'viewer', inOrder)
    await board()
    const toggle = screen.getByRole('button', { name: /^Без этапа · 1/ })
    await userEvent.click(toggle)
    await userEvent.click(screen.getByRole('button', { name: /^2\.4 / }))
    const panel = await screen.findByRole('complementary', { name: 'Процесс 2.4' })
    await userEvent.click(toggle)
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    expect(toggle).toHaveFocus()
  })

  it('этап — кнопка: полные названия, кто решает и документы; «Как читать»', async () => {
    await open('?view=stages', 'viewer', inOrder)
    const root = await board()
    await userEvent.click(within(root).getByRole('button', { name: /^2 · Синт-Проект/ }))
    const info = screen.getByRole('dialog', { name: 'Этап 2 · Синт-Проект' })
    expect(info).toHaveTextContent('Синт-Акт')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Как читать' }))
    expect(screen.getByRole('dialog', { name: 'Как читать сетку' })).toHaveTextContent(
      'Без него следующий этап не начинается',
    )
  })

  it('«Назад» из графа: панели стрелки в сетке нет', async () => {
    await open('?view=stages', 'viewer', inOrder)
    await board()
    await userEvent.click(screen.getByRole('tab', { name: 'Граф связей' }))
    await screen.findByRole('button', { name: /^Процесс 2\.1 «/ })
    fireEvent.click(document.querySelector('[data-edge-hit="2.1>2.2"]')!)
    expect(await screen.findByRole('complementary', { name: 'Связи 2.1 → 2.2' })).toBeVisible()
    act(() => back())
    await board()
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('гость: панель без правки', async () => {
    await open('?view=stages&sel=2.1', 'viewer', inOrder)
    const panel = await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    expect(within(panel).queryByRole('button', { name: 'Изменить этапы и роли' })).toBeNull()
  })
})
