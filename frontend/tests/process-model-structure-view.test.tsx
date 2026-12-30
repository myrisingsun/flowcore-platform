import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { positionProcessGroups } from '../src/features/structure/positionProcesses'
import { readModelUrl, writeModelUrl } from '../src/features/process-model/urlState'
import {
  GRID_FIELDS,
  savedGridView,
  VIEW_FIELDS,
  VIEW_TOGGLES,
} from '../src/features/process-model/viewFields'
import { modelNode } from './fixtures/processModel'
import { flow, toTree } from './fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import { gate, gateArtifact, processStages, STAGES } from './fixtures/stages'
import {
  ANALYST,
  DIRECTOR,
  DIRECTOR_TWIN,
  ENGINEER,
  IDLE,
  ownedBy,
  processRoles,
  role,
  structureFixture,
  VACANT,
} from './fixtures/structure'
import {
  contourOf,
  json,
  mockApi,
  problem,
  testUser,
  type TestContour,
  type TestRole,
} from './helpers'

/** Страница в разрезе «По структуре» (спринт 60, ADR-48). Данные — «Синт-…». */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

/** Ширина окна 375 px: раскладка телефона. */
const phone = () =>
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)/.exec(query)
    const max = /max-width:\s*(\d+)/.exec(query)
    return {
      matches: (!min || 375 >= Number(min[1])) && (!max || 375 <= Number(max[1])),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }
  })

let search = ''
function Probe() {
  const location = useLocation()
  useEffect(() => {
    search = location.search
  }, [location.search])
  return null
}
const params = () => Object.fromEntries(new URLSearchParams(search))

const TREE = toTree([
  modelNode('2', 'Синт-Группа', ownedBy(DIRECTOR)),
  modelNode('2.1', 'Синт-Первый', ownedBy(DIRECTOR_TWIN)),
  modelNode('2.2', 'Синт-Второй', ownedBy(ENGINEER)),
  modelNode('2.3', 'Синт-Третий', { owner: 'Синт-Внешний владелец', owner_key: null }),
])
const ROLES = [
  processRoles('2.1', [
    role('executor', ANALYST),
    role('executor', ENGINEER),
    role('participant', DIRECTOR),
    role('informed', VACANT),
  ]),
  processRoles('2.2', [role('executor', ANALYST)]),
]
const PREF = 'process-model.view'

async function open(
  query: string,
  {
    who = 'admin',
    contour = 'developer',
    structure = () => json(structureFixture()),
    codes = [],
    model = {},
  }: {
    who?: TestRole
    contour?: TestContour
    structure?: (init?: RequestInit) => Response
    /** сохранённые в учётной записи коды */
    codes?: string[]
    model?: object
  } = {},
) {
  const saved: string[][] = []
  const fetchMock = mockApi({
    'GET /auth/me': () => json(testUser(who, [contour])),
    'GET /processes/tree': () => json(TREE),
    'GET /processes/owners': () => json({ import: null, rows: [], unmatched: [] }),
    'GET /process-model/structure': structure,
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
        process_roles: ROLES,
        ...model,
      }),
    'GET /me/ui-preferences?prefix=table:': () =>
      json(
        codes.length > 0
          ? [
              {
                key: `table:${PREF}`,
                value: { hidden: codes, order: [] },
                updated_at: '2026-12-28',
              },
            ]
          : [],
      ),
    [`PUT /me/ui-preferences/table:${PREF}`]: (init) => {
      const value = JSON.parse(String(init?.body))
      saved.push(value.hidden)
      return json({ key: `table:${PREF}`, value, updated_at: '2026-12-28' })
    },
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[`/${contour}/process-model${query}`]}>
          <App />
          <Probe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('tab', { name: 'Этапы и гейты' })
  return { saved, fetchMock }
}
const board = () => screen.findByRole('group', { name: 'Процессы по этапам и структуре' })
const rows = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-owner-row]')].map((el) => el.getAttribute('aria-label'))
const tab = (name: string) => screen.getByRole('tab', { name })
const at = (extra = '') => `?view=stages&cut=structure${extra}`
const pos = (key: string) => `&pos=${encodeURIComponent(key)}`

describe('адрес и настройка', () => {
  const read = (query: string) => readModelUrl(new URLSearchParams(query))

  it('разрез и уровень — только известными кодами; уровень — только со структурой', () => {
    expect(read(at('&level=position'))).toMatchObject({ cut: 'structure', level: 'position' })
    expect(read('?view=stages&cut=owners&level=position').level).toBeUndefined()
    expect(read('?view=stages&cut=Синт&level=1').cut).toBeUndefined()
    expect(read(at('&level=Синт')).level).toBeUndefined()
  })

  it('должность — ключом и только без процесса и гейта; текст не ключ', () => {
    expect(read(at(pos(ANALYST))).pos).toBe(ANALYST)
    expect(read('?cut=structure').cut).toBeUndefined()
    expect(read(at(`${pos(ANALYST)}&sel=2.1`)).pos).toBeUndefined()
    expect(read(at(`${pos(ANALYST)}&gate=1`)).pos).toBeUndefined()
    expect(read(at(pos('Синт-Первый Иван Иванович'))).pos).toBeUndefined()
    expect(read(`?view=stages${pos(ANALYST)}`).pos).toBeUndefined()
    const written = writeModelUrl(
      new URLSearchParams(),
      read(at(`&level=direction${pos(ANALYST)}`)),
    )
    expect(Object.fromEntries(written)).toEqual({
      view: 'stages',
      cut: 'structure',
      level: 'direction',
      pos: ANALYST,
    })
  })

  it('оба уровня в настройке — «Должность»', () => {
    expect(savedGridView(new Set(['structure', 'direction', 'position']))).toEqual({
      cut: 'structure',
      level: 'position',
    })
    expect(savedGridView(new Set())).toEqual({ cut: 'owners', level: 'block' })
  })

  it('коды разреза — не среди полей графа и его галочек', () => {
    const graph = [...VIEW_FIELDS, ...VIEW_TOGGLES].map((f) => f.key as string)
    for (const { key } of GRID_FIELDS) expect(graph).not.toContain(key)
  })

  it('«включить всё» в графе коды разреза не включает', async () => {
    const { saved } = await open('', { codes: ['expanded'] })
    await userEvent.click(await screen.findByRole('button', { name: 'Вид' }))
    const dialog = screen.getByRole('dialog', { name: 'Вид' })
    expect(within(dialog).queryByText(/По структуре|Раскрыть до/)).toBeNull()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Все' }))
    await waitFor(() => expect(saved.length).toBeGreaterThan(0))
    expect(saved.at(-1)).toEqual(expect.arrayContaining(['owner', 'io', 'external']))
    for (const { key } of GRID_FIELDS) expect(saved.flat()).not.toContain(key)
  })

  it('смена разреза и уровня: в адрес и в учётную запись — только коды', async () => {
    const { saved } = await open('?view=stages&sel=2.1&cond=12')
    await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
    expect(screen.queryByRole('tablist', { name: 'Раскрыть до' })).toBeNull()
    await userEvent.click(tab('По структуре'))
    await board()
    await userEvent.click(tab('Должность'))
    await waitFor(() => expect(saved.at(-1)).toEqual(['structure', 'position']))
    // сценарий и процесс на месте
    expect(params()).toEqual({
      view: 'stages',
      sel: '2.1',
      cond: '12',
      cut: 'structure',
      level: 'position',
    })
    expect(screen.getByRole('complementary', { name: 'Процесс 2.1' })).toBeInTheDocument()
    await userEvent.click(tab('По владельцам'))
    await waitFor(() => expect(saved.at(-1)).toEqual(['position']))
    expect(params()).toMatchObject({ cut: 'owners', sel: '2.1', cond: '12' })
    const codes = new Set(saved.flat())
    for (const code of codes) expect(['structure', 'direction', 'position']).toContain(code)
  })

  it('сохранённый разрез восстановлен и записан в адрес', async () => {
    await open('?view=stages', { codes: ['structure', 'direction'] })
    await board()
    expect(tab('Направление')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() =>
      expect(params()).toEqual({ view: 'stages', cut: 'structure', level: 'direction' }),
    )
  })

  it('разрез по владельцам — тоже в адресе: у коллеги откроется он', async () => {
    await open('?view=stages')
    await waitFor(() => expect(params()).toEqual({ view: 'stages', cut: 'owners' }))
    // в графе разреза нет
    await userEvent.click(tab('Граф связей'))
    await waitFor(() => expect(params()).toEqual({}))
  })

  it('разрез и уровень из ссылки не теряются при переходе в граф и обратно', async () => {
    const { saved } = await open(at('&level=position&sel=2.1'))
    await board()
    await userEvent.click(tab('Граф связей'))
    await waitFor(() => expect(params()).toEqual({ sel: '2.1' }))
    await userEvent.click(tab('Этапы и гейты'))
    await board()
    expect(tab('Должность')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() =>
      expect(params()).toEqual({
        view: 'stages',
        sel: '2.1',
        cut: 'structure',
        level: 'position',
      }),
    )
    // настройка учётной записи — прежняя
    expect(saved).toEqual([])
  })

  it('адрес главнее настройки и её не меняет', async () => {
    const { saved } = await open('?view=stages&cut=owners', { codes: ['structure', 'position'] })
    await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
    expect(params()).toEqual({ view: 'stages', cut: 'owners' })
    expect(saved).toEqual([])
  })

  it('неизвестная должность из адреса убирается', async () => {
    await open(at(pos('Синт-Нет||Синт-Нет')))
    await board()
    await waitFor(() => expect(params()).toEqual({ view: 'stages', cut: 'structure' }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})

describe('строки', () => {
  it('блок → направление → должность нажатием; «Без исполнителя» — последней', async () => {
    await open(at())
    const root = await board()
    expect(rows(root)).toEqual([
      'Синт-Деп 1; владеет 2 · исполняет 1 · вместе с подчинёнными',
      'Синт-Деп 2; владеет 1 · исполняет 1 · вместе с подчинёнными',
      'Не сопоставлены с оргструктурой; владеет 1 · вместе с подчинёнными',
      'Без исполнителя',
    ])
    const block = within(root).getByRole('button', { name: /^Синт-Деп 1;/ })
    expect(block).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(block)
    const opened = within(root).getByRole('button', { name: 'Синт-Деп 1' })
    expect(opened).toHaveAttribute('aria-expanded', 'true')
    expect(opened).toHaveFocus()
    await userEvent.click(within(root).getByRole('button', { name: /^Синт-Блок 1;/ }))
    expect(rows(root).slice(2, 5)).toEqual([
      'Синт-Блок 1',
      'Синт-Аналитик — Синт-Первый И.И.; исполняет 2',
      'Синт-Эксперт — Вакансия; информируется 1',
    ])
    // раскрытое вручную не сохраняется и в адрес не идёт
    expect(params()).toEqual({ view: 'stages', cut: 'structure' })
  })

  it('«Без исполнителя» при «Скрыть неактивные»: число — как в «Проверке модели», скрытые названы', async () => {
    const noExecutor = (process_conditions: object[]) => ({
      process_conditions,
      process_roles: [ROLES[0]],
    })
    /** строка сетки и число процессов в «Проверке модели» */
    const read = async () => {
      const label = rows(await board()).at(-1)
      const text = document.querySelector('[data-owner-row]:last-child')!.textContent
      await userEvent.click(screen.getByRole('button', { name: /^Проверка модели · / }))
      const panel = await screen.findByRole('complementary', { name: 'Проверка модели' })
      const group = within(panel).getByRole('heading', { name: /^Процесс без исполнителя · / })
      return { label, text, checked: group.textContent!.split(' · ')[1] }
    }
    // 2.2 действует, 2.3 — нет
    await open(at('&cond=12&hide=1'), { model: noExecutor([processConditionsRow('2.3', [11])]) })
    const some = await read()
    expect(some.label).toBe('Без исполнителя; из них скрыто сценарием 1')
    expect(some.text).toContain(`Без исполнителя · ${some.checked}`)
    expect(some.checked).toBe('2')
    expect(document.querySelector('[data-process="2.3"]')).toBeNull()
    cleanup()
    // скрыты оба: строка остаётся, карточек в ней нет
    await open(at('&cond=12&hide=1'), {
      model: noExecutor([processConditionsRow('2.2', [11]), processConditionsRow('2.3', [11])]),
    })
    const all = await read()
    expect(all.label).toBe('Без исполнителя; из них скрыто сценарием 2')
    expect(all.text).toContain('Без исполнителя · 2')
    expect(all.checked).toBe('2')
  })

  it('один сценарий в двух разрезах: не действуют одни и те же процессы', async () => {
    const off = () =>
      [
        ...new Set(
          [...document.querySelectorAll<HTMLElement>('[data-card]')]
            .filter((el) => /не действует/i.test(el.getAttribute('aria-label') ?? ''))
            .map((el) => el.dataset.process!),
        ),
      ].sort()
    await open(at('&level=position&cond=12'), {
      model: {
        process_conditions: [processConditionsRow('2.2', [11]), processConditionsRow('2.3', [11])],
      },
    })
    await board()
    await waitFor(() => expect(off()).toEqual(['2.2', '2.3']))
    await userEvent.click(tab('По владельцам'))
    await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
    expect(off()).toEqual(['2.2', '2.3'])
  })

  it('сценарий скрыл все процессы: об этом сказано, строка «Без исполнителя» сетку не держит', async () => {
    await open(at('&cond=12&hide=1'), {
      model: { process_conditions: [processConditionsRow('2', [11])] },
    })
    expect(
      await screen.findByText('В выбранном сценарии нет действующих процессов'),
    ).toBeInTheDocument()
  })

  it('роль карточки названа словом, метка видна; владелец процесса — тот же', async () => {
    await open(at('&level=position'))
    const root = await board()
    const analyst = root.querySelector<HTMLElement>('[aria-label^="Синт-Аналитик"]')!
    const card = within(analyst).getByRole('button', { name: /^2\.2 / })
    expect(card).toHaveAccessibleName(/Роль: исполняет/)
    expect(card).toHaveAccessibleName(/Владелец: Синт-Инженер — Синт-Первый И\.И\./)
    expect(card.querySelector('[data-glyph]')).toHaveAttribute('data-glyph', 'И')
    expect(card.dataset.role).toBe('executor')
  })

  it('строки без ролей: число названо, включаются в «Виде»', async () => {
    await open(at('&level=position'))
    const root = await board()
    const view = screen.getByRole('button', { name: 'Скрыто без ролей: 4' })
    await userEvent.click(view)
    const option = screen.getByRole('checkbox', { name: 'Показывать строки без ролей' })
    expect(option).toHaveAccessibleDescription(/блоков 1, направлений 1, должностей 2$/)
    expect(rows(root).join()).not.toContain('Синт-Стажёр')
    await userEvent.click(option)
    expect(rows(root).join()).toContain('Синт-Стажёр')
    expect(rows(root).join()).toContain('Синт-Деп 3')
  })

  it('телефон: строк без ролей в списке нет — нет и флажка', async () => {
    phone()
    await open(at('&level=position'))
    await screen.findByRole('tablist', { name: 'Раскрыть до' })
    await waitFor(() => expect(document.querySelector('[data-card]')).not.toBeNull())
    expect(screen.queryByRole('button', { name: /без ролей/ })).toBeNull()
  })

  it.each([
    ['сетка', false],
    ['телефон', true],
  ])('«Как читать», %s: почему число в строке больше числа карточек', async (_, small) => {
    if (small) phone()
    await open(at('&level=position'))
    await waitFor(() => expect(document.querySelector('[data-card]')).not.toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Как читать' }))
    const legend = screen.getByRole('dialog', { name: 'Как читать сетку' })
    const text = 'группы процессов верхнего уровня и процессы без этапа'
    // в списке телефона числа — по карточкам этапа
    if (small) expect(legend).not.toHaveTextContent(text)
    else expect(legend).toHaveTextContent(text)
  })

  it('на другом уровне строк без ролей нет: сказано только о показанных строках', async () => {
    await open(at('&level=position'), {
      structure: () => json({ import: null, blocks: structureFixture().blocks.slice(0, 2) }),
    })
    await board()
    await userEvent.click(screen.getByRole('button', { name: 'Скрыто без ролей: 1' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Показывать строки без ролей' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(tab('Блок'))
    await userEvent.click(await screen.findByRole('button', { name: 'Показано без ролей: 0' }))
    expect(
      screen.getByRole('checkbox', { name: 'Показывать строки без ролей' }),
    ).toHaveAccessibleDescription('У всех показанных строк есть роли')
  })

  it('сценарий: карточка приглушена, в подписи не считается; «Скрыть неактивные» её убирает', async () => {
    await open(at('&level=position&cond=12'))
    const root = await board()
    expect(rows(root)).toContain('Синт-Аналитик — Синт-Первый И.И.; исполняет 1')
    const off = () =>
      within(root).queryAllByRole('button', { name: /^2\.2 .*Не действует в выбранном сценарии/ })
    expect(off()).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /Скрыть неактивные/ }))
    await waitFor(() => expect(off()).toHaveLength(0))
  })

  it('оргструктуры нет: сказано, что делать; ссылка — только у кого есть право', async () => {
    const structure = () => json({ import: null, blocks: [] })
    await open(at(), { structure })
    expect(
      await screen.findByRole('heading', { name: 'Оргструктура ещё не загружена' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть загрузки' })).toHaveAttribute(
      'href',
      '/developer/imports',
    )
    // разрез можно сменить обратно
    await userEvent.click(tab('По владельцам'))
    await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
  })

  it('оргструктуры нет, гость: ссылки нет', async () => {
    await open(at(), { who: 'viewer', structure: () => json({ import: null, blocks: [] }) })
    await screen.findByRole('heading', { name: 'Оргструктура ещё не загружена' })
    expect(screen.queryByRole('link', { name: 'Открыть загрузки' })).toBeNull()
  })

  it('структура не загрузилась: ошибка вместо сетки, «По владельцам» работает', async () => {
    await open(at(), { structure: () => problem(500, 'Синт-ошибка') })
    expect(await screen.findByText(/Синт-ошибка/)).toBeInTheDocument()
    await userEvent.click(tab('По владельцам'))
    await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
  })

  it('УК: структура запрошена в своём контуре', async () => {
    const seen: (string | undefined)[] = []
    await open(at(), {
      contour: 'mc',
      who: 'viewer',
      structure: (init) => {
        seen.push(contourOf(init))
        return json(structureFixture())
      },
    })
    await board()
    expect(seen).toEqual(['mc'])
  })

  it('по владельцам структура не запрашивается', async () => {
    const { fetchMock } = await open('?view=stages')
    await screen.findByRole('group', { name: 'Процессы по этапам и владельцам' })
    expect(fetchMock.mock.calls.map(([url]) => String(url)).join()).not.toContain('/structure')
  })
})

describe('паспорт должности', () => {
  const passport = () => screen.findByRole('complementary', { name: 'Паспорт должности' })
  const MATRIX_NOTE =
    'Здесь роли из карточек процессов. Роли из функциональной матрицы — в окне должности на органиграмме.'

  it('место, ФИО, процессы по ролям и гейты; яркими — её процессы; закрытие возвращает фокус', async () => {
    await open(at('&level=position'), { who: 'viewer' })
    const root = await board()
    const director = () => within(root).getByRole('button', { name: /^Синт-Директор/ })
    await userEvent.click(director())
    const panel = await passport()
    expect(within(panel).getByRole('region', { name: 'Кто на должности' })).toHaveTextContent(
      'Синт-Первый Иван ИвановичСинт-Второй Иван Иванович',
    )
    expect(within(panel).getByRole('region', { name: 'Место в структуре' })).toHaveTextContent(
      'Синт-Деп 1 → Руководство департамента',
    )
    // числа — как в окне должности: те же процессы той же функцией, группа процессов — тоже
    const own = positionProcessGroups([
      { number: '2', name: null, map_code: null, role: 'process_owner', roles: ['process_owner'] },
      {
        number: '2.1',
        name: null,
        map_code: null,
        role: 'process_owner',
        roles: ['process_owner', 'process_participant'],
      },
    ])
    expect(within(panel).getByRole('region', { name: 'Владеет' })).toHaveTextContent(
      `Владеет · ${own.result.length}`,
    )
    // 2.1 — и владеет, и участвует: процесс один раз, под старшей ролью
    expect(own.participant).toHaveLength(0)
    expect(panel).toHaveTextContent('Нет процессов: исполняет, участвует, информируется')
    expect(panel).toHaveTextContent('Роли: владелец, участник')
    expect(panel).toHaveTextContent(MATRIX_NOTE)
    expect(
      within(panel).getByRole('region', { name: 'Гейты, на которые влияет' }),
    ).toHaveTextContent('G1')
    expect(params()).toMatchObject({ pos: DIRECTOR, level: 'position' })
    for (const el of within(root).getAllByRole('button', { name: /^2\.1 / }))
      expect(el.className).not.toMatch(/dim/)
    for (const el of within(root).getAllByRole('button', { name: /^2\.2 / }))
      expect(el.className).toMatch(/dim/)
    expect(director()).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    expect(director()).toHaveFocus()
    expect(params()).not.toHaveProperty('pos')
  })

  it('УК: матрица к должностям не привязана — о ней не сказано', async () => {
    await open(at('&level=position'), { contour: 'mc' })
    await userEvent.click(within(await board()).getByRole('button', { name: /^Синт-Директор/ }))
    expect(await passport()).not.toHaveTextContent('функциональной матрицы')
  })

  it('процесс и гейт из паспорта; выбрано что-то одно', async () => {
    await open(at(`&level=position${pos(ANALYST)}`))
    const panel = await passport()
    await userEvent.click(
      within(within(panel).getByRole('region', { name: 'Гейты, на которые влияет' })).getByRole(
        'button',
      ),
    )
    expect(await screen.findByRole('complementary', { name: 'Гейт G1' })).toBeInTheDocument()
    expect(params()).not.toHaveProperty('pos')
  })

  it('строка свёрнута — отмечен ближайший узел, фокус на него; вакансия подписана', async () => {
    await open(at(pos(VACANT)))
    const panel = await passport()
    const holder = within(await board()).getByRole('button', { name: /^Синт-Деп 1;/ })
    expect(holder).toHaveAccessibleName(/здесь выбранная должность/)
    expect(holder.className).toMatch(/nodeChosen/)
    expect(document.querySelectorAll('[class*="nodeChosen"]')).toHaveLength(1)
    expect(within(panel).getByRole('region', { name: 'Кто на должности' })).toHaveTextContent(
      'Вакансия',
    )
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    expect(holder).toHaveFocus()
    expect(holder).not.toHaveAccessibleName(/здесь выбранная/)
  })

  it('пустые роли — одной строкой, разделов с «Нет» нет; гейтов нет — «Нет»', async () => {
    await open(at(`&level=position${pos(VACANT)}`))
    const panel = await passport()
    expect(within(panel).getByRole('region', { name: 'Информируется' })).toHaveTextContent('· 1')
    for (const name of ['Владеет', 'Исполняет', 'Участвует'])
      expect(within(panel).queryByRole('region', { name })).toBeNull()
    expect(panel).toHaveTextContent('Нет процессов: владеет, исполняет, участвует')
    expect(
      within(panel).getByRole('region', { name: 'Гейты, на которые влияет' }),
    ).toHaveTextContent(/Нет$/)
    expect(document.querySelector('[data-explain]')).not.toHaveTextContent('гейты')
  })

  it('должность без ролей: сказано один раз', async () => {
    await open(at(`&level=position${pos(IDLE)}`))
    expect(await passport()).toHaveTextContent(
      'Нет процессов: владеет, исполняет, участвует, информируется',
    )
  })

  it('смена разреза сохраняет выбранный гейт', async () => {
    await open('?view=stages&cut=owners&gate=1')
    expect(await screen.findByRole('complementary', { name: 'Гейт G1' })).toBeInTheDocument()
    await userEvent.click(tab('По структуре'))
    await board()
    expect(screen.getByRole('complementary', { name: 'Гейт G1' })).toBeInTheDocument()
    expect(params()).toMatchObject({ gate: '1', cut: 'structure' })
  })

  it('во весь экран фокус — на «Подсветке», как в разрезе по владельцам', async () => {
    await open(at())
    await board()
    await userEvent.click(screen.getByRole('button', { name: 'Во весь экран' }))
    expect(screen.getByRole('button', { name: 'Подсветка' })).toHaveFocus()
  })

  it('ФИО нет в адресе, хранилищах, запросах и консоли', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m))
    const { saved, fetchMock } = await open(at(`&level=position${pos(DIRECTOR)}`))
    await passport()
    await userEvent.click(tab('Направление'))
    await waitFor(() => expect(saved.length).toBeGreaterThan(0))
    const seen = JSON.stringify([
      decodeURIComponent(search),
      { ...localStorage },
      { ...sessionStorage },
      fetchMock.mock.calls.map(([url, init]) => [String(url), init?.body]),
      logs.flatMap((l) => l.mock.calls.map(String)),
    ])
    expect(seen).not.toMatch(/Иван|И\.И\./)
  })
})
