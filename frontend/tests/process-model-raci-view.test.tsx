import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { readModelUrl, writeModelUrl } from '../src/features/process-model/urlState'
import { modelNode } from './fixtures/processModel'
import { flow, toTree } from './fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import { gate, gateArtifact, processStages, STAGES } from './fixtures/stages'
import {
  ANALYST,
  DIRECTOR,
  DIRECTOR_TWIN,
  ENGINEER,
  GONE,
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

/** Раздел «Матрица RACI» (спринты 61 и 63, ADR-48, ADR-49). Данные — «Синт-…». */

let search = ''
let pathname = ''
let go: NavigateFunction = () => {}
function Probe() {
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    search = location.search
    pathname = location.pathname
    go = navigate
  }, [location.search, location.pathname, navigate])
  return null
}
const params = () => Object.fromEntries(new URLSearchParams(search))

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()
  // в jsdom прокрутки нет
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

const STAGE_2 = STAGES[1]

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

const TREE = toTree([
  modelNode('2', 'Синт-Группа', ownedBy(DIRECTOR)),
  modelNode('2.1', 'Синт-Первый', ownedBy(DIRECTOR_TWIN)),
  modelNode('2.2', 'Синт-Второй', ownedBy(ENGINEER)),
  modelNode('2.3', 'Синт-Третий', { owner: 'Синт-Внешний владелец', owner_key: null }),
  modelNode('2.10', 'Синт-Десятый', { owner: null, owner_key: null }),
])
const ROLES = [
  processRoles('2.1', [
    role('executor', ANALYST),
    role('executor', ENGINEER),
    role('participant', DIRECTOR),
    role('informed', VACANT),
  ]),
  processRoles('2.2', [role('executor', ANALYST)]),
  processRoles('2.3', [role('executor', GONE, false)]),
]
const FILE = 'GET /process-model/raci.xlsx?'

async function open(
  query: string,
  {
    who = 'admin',
    contour = 'developer',
    structure = () => json(structureFixture()),
    tree = TREE,
    file = () => new Response('xlsx', { status: 200 }),
    codes = [],
    model = {},
    section = 'raci',
  }: {
    who?: TestRole
    contour?: TestContour
    structure?: (init?: RequestInit) => Response
    tree?: ReturnType<typeof toTree>
    file?: (init?: RequestInit) => Response | Promise<Response>
    codes?: string[]
    model?: object
    /** раздел: матрица или «Процессная модель» (в том числе прежние ссылки) */
    section?: 'raci' | 'process-model'
  } = {},
) {
  const saved: string[][] = []
  const files: { query: URLSearchParams; contour?: string }[] = []
  const handlers = {
    'GET /auth/me': () => json(testUser(who, [contour])),
    'GET /processes/tree': () => json(tree),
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
          processStages('2.2', [[71, 71]]),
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
                key: 'table:process-model.view',
                value: { hidden: codes, order: [] },
                updated_at: '2026-12-28',
              },
            ]
          : [],
      ),
    'PUT /me/ui-preferences/table:process-model.view': (init?: RequestInit) => {
      const value = JSON.parse(String(init?.body))
      saved.push(value.hidden)
      return json({ key: 'table:process-model.view', value, updated_at: '2026-12-28' })
    },
  }
  const fetchMock = mockApi(handlers)
  const inner = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (...args: Parameters<typeof inner>) => {
    const url = String(args[0])
    if (!url.includes(FILE.slice(4))) return inner(...args)
    files.push({
      query: new URLSearchParams(url.split('?')[1]),
      contour: contourOf(args[1] as RequestInit),
    })
    return file(args[1] as RequestInit)
  })
  const { unmount } = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter
          initialEntries={[`/${contour}/requests`, `/${contour}/${section}${query}`]}
          initialIndex={1}
        >
          <App />
          <Probe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('heading', { name: /^(Матрица RACI|Процессная модель)$/, level: 2 })
  return { saved, files, fetchMock, unmount }
}

const at = (extra = '') => extra.replace('&', '?')
const MODEL = { section: 'process-model' } as const
const pos = (key: string) => `&pos=${encodeURIComponent(key)}`
const tab = (name: string) => screen.getByRole('tab', { name })
const table = () => screen.findByRole('table', { name: 'Матрица RACI' })
/** Таблица текстом: шапка столбцов, строки «код: буквы», итоги. */
const read = (el: HTMLElement) => {
  const cells = (row: Element) =>
    [...row.querySelectorAll('td')].map((td) => td.textContent!.trim())
  return {
    // столбцы участников бывают разной глубины: в разметке шапки они стоят не по порядку
    columns: [...el.querySelectorAll<HTMLElement>('thead th[scope="col"][data-column]')]
      .sort((a, b) => Number(a.dataset.column) - Number(b.dataset.column))
      .map((th) => th.textContent),
    rows: Object.fromEntries(
      [...el.querySelectorAll('tbody tr')].map((tr) => [
        tr.querySelector('th')!.dataset.row,
        cells(tr),
      ]),
    ),
    totals: cells(el.querySelector('tfoot tr')!),
  }
}

/** Буква: номер процесса и место столбца от 0. */
const cellOf = (m: HTMLElement, number: string, column: number) =>
  m
    .querySelector(`[data-row="${number}"]`)!
    .closest('tr')!
    .querySelectorAll('td')
    [column].querySelector('button')!

describe('адрес', () => {
  const url = (query: string) => readModelUrl(new URLSearchParams(query), 'raci')

  it('уровень и должность — кодом и ключом; параметров графа и сетки нет; ФИО не ключ', () => {
    expect(url(at(`&level=position&cut=structure${pos(ANALYST)}`))).toMatchObject({
      view: undefined,
      level: 'position',
      cut: undefined,
      pos: ANALYST,
    })
    expect(url(at('&level=Синт')).level).toBeUndefined()
    expect(url(at(`${pos(ANALYST)}&sel=2.1`)).pos).toBeUndefined()
    expect(url(at(pos('Синт-Первый Иван Иванович'))).pos).toBeUndefined()
    const foreign = `&view=stages&gate=1&cp=1&hide=1&trace=to&owner=${encodeURIComponent(ANALYST)}`
    for (const extra of ['', '&sel=2.1'])
      expect(
        Object.fromEntries(
          writeModelUrl(
            new URLSearchParams(),
            url(at(`&level=direction&sc=2${foreign}${extra}`)),
            'raci',
          ),
        ),
      ).toEqual({ level: 'direction', sc: '2', ...(extra ? { sel: '2.1' } : {}) })
  })

  it('в «Процессной модели» уровень без разреза по структуре не читается', () => {
    const model = readModelUrl(new URLSearchParams(`view=raci&level=block${pos(ANALYST)}`))
    expect(model).toMatchObject({ view: undefined, level: undefined, pos: undefined })
  })

  it('должность возвращается в разрез по структуре после графа', async () => {
    const start = { view: 'stages', cut: 'structure', level: 'position', pos: ANALYST }
    await open(`?${new URLSearchParams(start)}`, MODEL)
    await screen.findByRole('complementary', { name: 'Паспорт должности' })
    await userEvent.click(tab('Граф связей'))
    await waitFor(() => expect(params()).toEqual({}))
    await userEvent.click(tab('Этапы и гейты'))
    await waitFor(() => expect(params()).toEqual(start))
  })

  it('«Этапы → Граф → Этапы»: гейт возвращается', async () => {
    await open('?view=stages&cut=owners&gate=1', MODEL)
    await screen.findByRole('complementary', { name: /G1/ })
    await userEvent.click(tab('Граф связей'))
    await waitFor(() => expect(params()).toEqual({}))
    expect(screen.queryByRole('complementary')).toBeNull()
    await userEvent.click(tab('Этапы и гейты'))
    await waitFor(() => expect(params()).toEqual({ view: 'stages', cut: 'owners', gate: '1' }))
    expect(await screen.findByRole('complementary', { name: /G1/ })).toBeInTheDocument()
  })

  it('«Сбросить всё» забывает и гейт, который ждёт возврата', async () => {
    await open('?view=stages&cut=owners&gate=1&cond=12', MODEL)
    await screen.findByRole('complementary', { name: /G1/ })
    await userEvent.click(tab('Граф связей'))
    await waitFor(() => expect(params()).not.toHaveProperty('gate'))
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    await waitFor(() => expect(params()).not.toHaveProperty('cond'))
    await userEvent.click(tab('Этапы и гейты'))
    await waitFor(() => expect(params()).toEqual({ view: 'stages', cut: 'owners' }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('«Сбросить всё» матрицы снимает сценарий и должность, уровень остаётся', async () => {
    await open(at(`&level=position${pos(ANALYST)}&cond=12`))
    await screen.findByRole('complementary', { name: 'Паспорт должности' })
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    await waitFor(() => expect(params()).toEqual({ level: 'position' }))
  })

  it('уровень — из настройки учётной записи и дописан в адрес', async () => {
    const { saved } = await open(at(), { codes: ['position'] })
    await table()
    expect(tab('Должность')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(params()).toEqual({ level: 'position' }))
    expect(saved).toEqual([])
  })

  it('неизвестная должность из адреса убирается', async () => {
    await open(at(`&level=block${pos('Синт-Нет||Синт-Нет')}`))
    await table()
    await waitFor(() => expect(params()).toEqual({ level: 'block' }))
  })
})

describe('раздел (ADR-49)', () => {
  const link = (name: string) =>
    within(screen.getByRole('navigation', { name: 'Основное меню' })).getByRole('link', { name })

  it.each([
    ['sc=2&level=direction&sel=2.1', { sc: '2', level: 'direction', sel: '2.1' }],
    [`cond=12&level=position${pos(ANALYST)}`, { cond: '12', level: 'position', pos: ANALYST }],
  ])('прежняя ссылка %s: то же состояние, «Назад» на неё не ведёт', async (query, state) => {
    const { fetchMock } = await open(`?view=raci&${query}`, MODEL)
    // ни графа, ни его запроса: сразу матрица
    expect(screen.queryByRole('tab', { name: 'Граф связей' })).toBeNull()
    await table()
    await screen.findByRole('complementary')
    expect(pathname).toBe('/developer/raci')
    expect(params()).toEqual(state)
    const models = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/process-model'))
    expect(models).toHaveLength(1)
    act(() => go(-1))
    await waitFor(() => expect(pathname).toBe('/developer/requests'))
  })

  it.each([
    ['admin', 'developer'],
    ['calc_user', 'mc'],
    ['viewer', 'developer'],
    ['viewer', 'mc'],
  ] as const)('пункт меню подсвечен, заголовки свои: %s, %s', async (who, contour) => {
    await open('', { who, contour })
    await table()
    expect(link('Матрица RACI')).toHaveAttribute('href', `/${contour}/raci`)
    expect(link('Матрица RACI')).toHaveAttribute('aria-current', 'page')
    expect(link('Процессная модель')).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('heading', { name: 'Матрица RACI', level: 1 })).toBeInTheDocument()
    expect(document.title).toMatch(/^Матрица RACI · /)
    expect(screen.queryByRole('tablist', { name: 'Вид процессной модели' })).toBeNull()
  })

  it('переход между разделами: вкладок две, сценарий и поиск не переносятся', async () => {
    await open(at('&level=block&cond=12'))
    await table()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'первый')
    await userEvent.click(link('Процессная модель'))
    const views = await screen.findByRole('tablist', { name: 'Вид процессной модели' })
    expect(
      within(views)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['Граф связей', 'Этапы и гейты'])
    expect(link('Матрица RACI')).not.toHaveAttribute('aria-current')
    expect(link('Процессная модель')).toHaveAttribute('aria-current', 'page')
    expect(params()).toEqual({})
    expect(screen.getByRole('searchbox', { name: 'Поиск процесса' })).toHaveValue('')
    await userEvent.click(link('Матрица RACI'))
    await table()
    await waitFor(() => expect(params()).toEqual({ level: 'block' }))
  })
})

describe('таблица', () => {
  it('«Блок»: старшие роли, итоги, пометки, порядок строк', async () => {
    await open(at('&level=block'))
    const m = await table()
    expect(read(m)).toEqual({
      columns: ['Синт-Деп 1', 'Синт-Деп 2'],
      rows: { '2.1': ['A', 'R'], '2.2': ['R', 'A'], '2.3': ['', ''], '2.10': ['', ''] },
      totals: ['A 1R 1C 0I 0', 'A 1R 1C 0I 0'],
    })
    expect(within(m).getByRole('rowheader', { name: /^2\.1 Синт-Первый/ })).toHaveTextContent(
      /этапы 1–2; 4/,
    )
    expect(within(m).getByRole('rowheader', { name: /^2\.3 / })).toHaveTextContent(
      'A, R вне структуры',
    )
    expect(within(m).getByRole('rowheader', { name: /^2\.10 / })).toHaveTextContent('A нет')
    expect(within(m).getByRole('rowheader', { name: /^2\.10 / })).toHaveTextContent('без этапа')
  })

  it('«Должность»: ФИО в шапке, полоса блоков и направлений, буква названа словом', async () => {
    await open(at('&level=position'))
    const m = await table()
    expect(read(m).columns).toEqual([
      'Синт-Директор Синт-Первый И.И. и ещё 1',
      'Синт-Аналитик Синт-Первый И.И.',
      'Синт-Эксперт Вакансия',
      'Синт-Инженер Синт-Первый И.И.',
    ])
    const groups = [...m.querySelectorAll('th[scope="colgroup"]')].map((th) => [
      th.textContent,
      th.getAttribute('colspan'),
    ])
    expect(groups).toEqual([
      ['Синт-Деп 1', '3'],
      ['Синт-Деп 2', '1'],
      ['Руководство департамента', '1'],
      ['Синт-Блок 1', '2'],
      ['Синт-Блок 2', '1'],
    ])
    expect(read(m).rows['2.1']).toEqual(['A', 'R', 'I', 'R'])
    // процесс и должность таблица объявляет шапками строки и столбца; всё вместе — в подсказке мыши
    const letter = cellOf(m, '2.1', 1)
    expect(letter).toHaveAccessibleName('Исполняет')
    expect(letter).toHaveAccessibleDescription('')
    expect(letter.querySelector('[title]')).toHaveAttribute(
      'title',
      'Исполняет\nСинт-Аналитик — Синт-Первый И.И.\n2.1 Синт-Первый',
    )
  })

  it('«Блок»: в имени буквы — у кого роль; описаний, которые повторяют имя, нет', async () => {
    await open(at('&level=block'))
    const m = await table()
    expect(cellOf(m, '2.1', 1)).toHaveAccessibleName('Исполняет: Синт-Инженер — Синт-Первый И.И.')
    for (const button of within(m).getAllByRole('button'))
      expect(button).toHaveAccessibleDescription('')
  })

  it('расшифровка букв видна сразу; неприменимого к матрице нет', async () => {
    await open(at('&level=block&cp=1'))
    await table()
    expect(document.querySelector('[data-explain]')).toHaveTextContent(
      'A — владеет, R — исполняет, C — участвует, I — информируется',
    )
    for (const name of ['Подсветка', 'Вид'])
      expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'По владельцам' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Как читать' }))
    expect(screen.getByRole('dialog', { name: 'Как читать матрицу' })).toHaveTextContent(
      'A вне структуры',
    )
    await userEvent.keyboard('{Escape}')
    // выгружается текущий вид (спринт 62)
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    expect(screen.getByRole('dialog', { name: 'Выгрузить PDF' })).toHaveTextContent('вся матрица')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
    const panel = await screen.findByRole('complementary', { name: 'Сценарий' })
    expect(within(panel).queryByRole('checkbox', { name: 'Скрыть неактивные' })).toBeNull()
  })

  it('пустые столбцы: число не зависит от флажка', async () => {
    await open(at('&level=position'))
    const m = await table()
    await userEvent.click(screen.getByRole('button', { name: 'Скрыто пустых столбцов: 2' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Показывать пустые столбцы' }))
    expect(read(m).columns).toHaveLength(6)
    expect(
      screen.getByRole('button', { name: 'Показано пустых столбцов: 2', hidden: true }),
    ).toBeInTheDocument()
  })

  it('сценарий убирает строки и меняет итоги; смена — сразу', async () => {
    await open(at('&level=block&cond=12'))
    const m = await table()
    expect(read(m)).toMatchObject({
      rows: { '2.1': ['A', 'R'] },
      totals: ['A 1R 0C 0I 0', 'A 0R 1C 0I 0'],
    })
    expect(read(m).rows).not.toHaveProperty('2.2')
    await userEvent.click(screen.getByRole('button', { name: /^Сбросить: Сценарий/ }))
    await waitFor(() => expect(read(m).rows).toHaveProperty('2.2'))
  })

  it('поиск: строки отобраны, итоги, столбцы и число пустых прежние; сказано про файл', async () => {
    const { files } = await open(at('&level=position'))
    const m = await table()
    const before = read(m)
    expect(screen.queryByText(/файлы Excel/)).toBeNull()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'второй')
    expect(Object.keys(read(m).rows)).toEqual(['2.2'])
    expect(read(m)).toMatchObject({ columns: before.columns, totals: before.totals })
    expect(screen.getByRole('button', { name: 'Скрыто пустых столбцов: 2' })).toBeInTheDocument()
    expect(screen.getByText(/Найдено процессов: 1/)).toHaveTextContent(
      'итоги, файлы Excel и PDF — по всем процессам: 4',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(files).toHaveLength(1))
    expect(Object.fromEntries(files[0].query)).toEqual({ level: 'position' })
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'нет')
    expect(await screen.findByText('Процесс не найден')).toBeInTheDocument()
  })
})

describe('строка пояснения', () => {
  const explain = () => document.querySelector('[data-explain]')

  it.each([
    ['block', false, 'Нажмите процесс или букву, чтобы'],
    ['direction', false, 'Нажмите процесс или букву, чтобы'],
    ['position', false, 'Нажмите процесс, должность или букву, чтобы'],
    ['block', true, 'Нажмите процесс, чтобы'],
    ['position', true, 'Нажмите процесс или должность, чтобы'],
  ])('подсказка: уровень %s, телефон %s', async (level, small, text) => {
    if (small) phone()
    await open(at(`&level=${level}`))
    await waitFor(() => expect(document.querySelector('[data-letter]')).not.toBeNull())
    expect(explain()).toHaveTextContent(text)
  })

  it('группа процессов: в паспорте сказано, что она в матрицу не входит', async () => {
    await open(at(`&level=position${pos(DIRECTOR)}`))
    const panel = await screen.findByRole('complementary', { name: 'Паспорт должности' })
    expect(panel).toHaveTextContent('Группа процессов — в матрицу не входит')
  })

  it('группа из адреса не выбирается: о сценарии не сказано', async () => {
    await open(at('&level=position&sel=2&cond=12'), {
      model: { flows: [flow(1, 'Синт-выход', { source_number: '2', target_number: '2.2' })] },
    })
    await table()
    await waitFor(() => expect(params()).not.toHaveProperty('sel'))
    expect(explain()).toHaveTextContent('Нажмите процесс')
    expect(explain()).not.toHaveTextContent('сценарии')
  })

  it('процесс не действует в сценарии', async () => {
    await open(at('&level=position&sel=2.2&cond=12'))
    await table()
    await waitFor(() =>
      expect(explain()).toHaveTextContent('В выбранном сценарии не действует, в матрице его нет'),
    )
  })

  it.each(['', '&cond=12'])('числа должности равны итогу столбца; сценарий «%s»', async (cond) => {
    for (const key of [DIRECTOR, ENGINEER]) {
      const { unmount } = await open(at(`&level=position${pos(key)}${cond}`))
      const m = await table()
      await screen.findByRole('complementary', { name: 'Паспорт должности' })
      const i = [...m.querySelectorAll('thead [data-position]')].findIndex(
        (el) => el.getAttribute('aria-pressed') === 'true',
      )
      const totals = [...m.querySelectorAll('tfoot td')[i].querySelectorAll('b')].map((b) =>
        Number(b.textContent),
      )
      const words = ['владеет', 'исполняет', 'участвует', 'информируется']
      const said = words.map((w) =>
        Number(
          new RegExp(`Выбрана должность.*${w} (\\d+)`).exec(explain()!.textContent!)?.[1] ?? 0,
        ),
      )
      expect(said).toEqual(totals)
      unmount()
    }
  })
})

describe('паспорта', () => {
  it('буква и процесс — паспорт процесса, второе нажатие снимает; фокус — на нажатую', async () => {
    await open(at('&level=position'), { who: 'viewer' })
    const m = await table()
    const cell = cellOf(m, '2.2', 1)
    await userEvent.click(cell)
    const panel = await screen.findByRole('complementary', { name: 'Процесс 2.2' })
    expect(params()).toEqual({ level: 'position', sel: '2.2' })
    expect(document.querySelector('[data-explain]')).toHaveTextContent(
      'Выбран процесс 2.2: владеет 1, исполняет 1',
    )
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    expect(cell).toHaveFocus()
    const row = within(m).getByRole('button', { name: /^2\.3 / })
    await userEvent.click(row)
    await screen.findByRole('complementary', { name: 'Процесс 2.3' })
    expect(row).toHaveAttribute('aria-current', 'true')
    await userEvent.click(row)
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
  })

  it('должность — её паспорт с ФИО; гейты в нём не нажимаются', async () => {
    await open(at('&level=position'), { who: 'viewer' })
    const m = await table()
    const column = () => within(m).getByRole('button', { name: /^Синт-Директор/ })
    await userEvent.click(column())
    const panel = await screen.findByRole('complementary', { name: 'Паспорт должности' })
    expect(panel).toHaveTextContent('Синт-Первый Иван Иванович')
    expect(params()).toMatchObject({ pos: DIRECTOR })
    expect(column()).toHaveAttribute('aria-pressed', 'true')
    const gates = within(panel).getByRole('region', { name: 'Гейты, на которые влияет' })
    expect(gates).toHaveTextContent('G1')
    expect(within(gates).queryByRole('button')).toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    expect(column()).toHaveFocus()
  })

  it('свёрнутый столбец паспорта не открывает', async () => {
    await open(at('&level=block'))
    const m = await table()
    expect(m.querySelectorAll('thead button')).toHaveLength(0)
  })

  it('фокус и наведение на букву отмечают столбец', async () => {
    await open(at('&level=block'))
    const m = await table()
    cellOf(m, '2.1', 1).focus()
    await waitFor(() => expect(m.querySelector('[data-hot]')).toHaveTextContent('Синт-Деп 2'))
    expect(m.querySelectorAll('col[class*="hot"]')).toHaveLength(1)
    await userEvent.hover(cellOf(m, '2.1', 0))
    expect(m.querySelector('[data-hot]')).toHaveTextContent('Синт-Деп 1')
  })
})

describe('клавиатура', () => {
  const press = (keys: string) => userEvent.keyboard(keys)
  const stops = (m: HTMLElement) => m.querySelectorAll('button[tabindex="0"]')

  it('одна остановка Tab; стрелки, Home / End, Ctrl+Home / Ctrl+End', async () => {
    await open(at('&level=position'))
    const m = await table()
    const row = (number: string) => m.querySelector<HTMLElement>(`[data-row="${number}"] > button`)!
    const column = (i: number) => m.querySelector<HTMLElement>(`[data-column="${i}"] > button`)!
    expect(stops(m)).toHaveLength(1)
    // порядок строк — по этапам: 2.1, 2.2, 2.3, 2.10
    screen.getByRole('button', { name: 'Как читать' }).focus()
    while (!m.contains(document.activeElement)) await userEvent.tab()
    expect(row('2.1')).toHaveFocus()
    await press('{ArrowRight}')
    expect(cellOf(m, '2.1', 0)).toHaveFocus()
    expect(stops(m)).toHaveLength(1)
    expect(cellOf(m, '2.1', 0)).toHaveAttribute('tabindex', '0')
    await press('{End}')
    expect(cellOf(m, '2.1', 3)).toHaveFocus()
    // вниз — следующая буква того же столбца, вверх — должность в шапке
    await press('{ArrowDown}')
    expect(cellOf(m, '2.2', 3)).toHaveFocus()
    await press('{ArrowDown}')
    expect(cellOf(m, '2.2', 3)).toHaveFocus()
    await press('{ArrowUp}{ArrowUp}')
    expect(column(3)).toHaveFocus()
    await press('{ArrowLeft}')
    expect(column(2)).toHaveFocus()
    await press('{ArrowDown}')
    expect(cellOf(m, '2.1', 2)).toHaveFocus()
    await press('{Home}{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(row('2.10')).toHaveFocus()
    await press('{Control>}{Home}{/Control}')
    expect(row('2.1')).toHaveFocus()
    await press('{Control>}{End}{/Control}')
    expect(row('2.10')).toHaveFocus()
    // Tab уходит из таблицы, Shift+Tab возвращает на то же место
    await userEvent.tab()
    expect(m.contains(document.activeElement)).toBe(false)
    await userEvent.tab({ shift: true })
    expect(row('2.10')).toHaveFocus()
  })

  it('Enter открывает паспорт, Esc возвращает фокус на букву; поиск убрал строку — остановка есть', async () => {
    await open(at('&level=position'))
    const m = await table()
    cellOf(m, '2.2', 1).focus()
    await press('{Enter}')
    const panel = await screen.findByRole('complementary', { name: 'Процесс 2.2' })
    expect(within(panel).getByRole('heading', { level: 3 })).toHaveFocus()
    await press('{Escape}')
    expect(cellOf(m, '2.2', 1)).toHaveFocus()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), '2.1')
    await waitFor(() => expect(m.querySelector('[data-row="2.2"]')).toBeNull())
    expect(stops(m)).toHaveLength(1)
    expect(m.querySelector('[data-row="2.1"] > button')).toHaveAttribute('tabindex', '0')
  })

  it('наведение не меряет высоту области заново', async () => {
    await open(at('&level=position'))
    const m = await table()
    const measured = vi.spyOn(Element.prototype, 'getBoundingClientRect')
    for (const i of [0, 1, 2, 3]) await userEvent.hover(cellOf(m, '2.1', i))
    expect(m.querySelector('[data-hot]')).toHaveTextContent('Синт-Инженер')
    expect(measured).not.toHaveBeenCalled()
  })
})

describe('проверка модели', () => {
  it('ссылка с числом замечаний, панель и «Ещё»; процесс — в матрице; фокус обратно на ссылку', async () => {
    await open(at('&level=position'))
    const m = await table()
    const link = screen.getByRole('button', { name: /^Проверка модели · \d+$/ })
    const count = link.textContent!.match(/\d+/)![0]
    await userEvent.click(link)
    const panel = await screen.findByRole('complementary', { name: 'Проверка модели' })
    expect(within(panel).getByRole('region', { name: 'Замечания' })).toHaveTextContent(
      `Замечания · ${count}`,
    )
    // подсветки в матрице нет
    expect(within(panel).queryByRole('button', { name: 'Подсветить' })).toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    expect(link).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Ещё' }))
    const more = screen.getByRole('dialog', { name: 'Ещё' })
    expect(within(more).queryByRole('button', { name: /Контрольные точки/ })).toBeNull()
    await userEvent.click(within(more).getByRole('button', { name: `Проверка модели · ${count}` }))
    const again = await screen.findByRole('complementary', { name: 'Проверка модели' })
    const executor = within(again).getByRole('region', { name: 'Процесс без исполнителя' })
    await userEvent.click(within(executor).getAllByRole('button')[0])
    await waitFor(() => expect(params()).toHaveProperty('sel'))
    expect(m.querySelector('[aria-current="true"]')).not.toBeNull()
  })

  it('число одно и то же в обоих разделах и равно числу в панели', async () => {
    const names: string[] = []
    for (const [query, section] of [
      ['', 'raci'],
      ['?view=stages', 'process-model'],
      ['', 'process-model'],
    ] as const) {
      const { unmount } = await open(query, { section })
      const button = await screen.findByRole('button', { name: /^Проверка модели · / })
      names.push(button.textContent!)
      await userEvent.click(button)
      const panel = await screen.findByRole('complementary', { name: 'Проверка модели' })
      expect(within(panel).getByRole('region', { name: 'Замечания' })).toHaveTextContent(
        names[0].replace('Проверка модели', 'Замечания'),
      )
      unmount()
    }
    expect(new Set(names).size).toBe(1)
  })

  it('замечаний нет — ссылки нет, в «Ещё» пункт без числа', async () => {
    await open(at(), {
      tree: toTree([
        modelNode('2', 'Синт-Группа', ownedBy(DIRECTOR)),
        modelNode('2.1', 'Синт-Первый', ownedBy(DIRECTOR)),
        modelNode('2.2', 'Синт-Второй', ownedBy(ENGINEER)),
      ]),
      model: {
        gates: [],
        process_stages: [processStages('2.1', [[71, 71]]), processStages('2.2', [[72, 72]])],
        process_roles: [
          processRoles('2.1', [role('executor', ANALYST)]),
          processRoles('2.2', [role('executor', ANALYST)]),
        ],
      },
    })
    await table()
    expect(screen.queryByRole('button', { name: /^Проверка модели/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Ещё' }))
    expect(screen.getByRole('button', { name: 'Проверка модели' })).toBeInTheDocument()
  })
})

describe('объявления', () => {
  const statuses = () =>
    screen
      .getAllByRole('status')
      .map((el) => el.textContent)
      .filter(Boolean)

  it('подсказка не объявляется; выбор и снятие сценария — по одному разу', async () => {
    await open(at('&cond=12'))
    const m = await table()
    expect(statuses().join()).not.toContain('Нажмите')
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    await waitFor(() => expect(statuses()).toEqual(['Настройки сброшены']))
    await userEvent.click(cellOf(m, '2.1', 0))
    await waitFor(() => expect(statuses().filter((t) => t!.includes('2.1'))).toHaveLength(1))
  })
})

describe('выгрузка', () => {
  const button = () => screen.getByRole('button', { name: /Excel/ })

  it('сохранённый сценарий — его id, флажок — признаком; контур — свой; кнопка занята', async () => {
    let done: (response: Response) => void = () => {}
    const { files } = await open(at('&level=direction&sc=2'), {
      who: 'viewer',
      contour: 'mc',
      file: () => new Promise<Response>((resolve) => (done = resolve)),
    })
    await table()
    await userEvent.click(screen.getByRole('button', { name: /^Скрыто пустых столбцов/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Показывать пустые столбцы' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(button())
    // занята, но фокус на ней остаётся; второе нажатие ничего не делает
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    expect(button()).toHaveFocus()
    expect(button()).toHaveTextContent('Формируем Excel…')
    expect(screen.getByText('Формируем файл Excel')).toHaveAttribute('role', 'status')
    await userEvent.click(button())
    expect(files).toHaveLength(1)
    expect(files[0].contour).toBe('mc')
    expect([...files[0].query]).toEqual([
      ['level', 'direction'],
      ['scenario_id', '2'],
      ['show_empty', 'true'],
    ])
    done(new Response('xlsx', { status: 200 }))
    await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled'))
    expect(button()).toHaveFocus()
    expect(screen.getByText('Файл Excel готов')).toHaveAttribute('role', 'status')
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('свой выбор условий — только значениями, параметр повторяется', async () => {
    const { files } = await open(at('&level=block&cond=12,21'))
    await table()
    await userEvent.click(button())
    await waitFor(() => expect(files).toHaveLength(1))
    expect([...files[0].query]).toEqual([
      ['level', 'block'],
      ['value_ids', '12'],
      ['value_ids', '21'],
    ])
  })

  it.each([
    [404, 'Сценарий удалён'],
    [500, 'Не удалось сформировать файл'],
  ])('ошибка %s — уведомлением без технических текстов', async (status, text) => {
    await open(at('&level=block&sc=2'), {
      file: () => problem(status, 'Traceback Синт-технический текст'),
    })
    await table()
    await userEvent.click(button())
    expect(await screen.findByText(new RegExp(text))).toBeInTheDocument()
    expect(screen.queryByText(/Traceback/)).toBeNull()
    await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled'))
    expect(screen.queryByText('Файл Excel готов')).toBeNull()
  })

  it('сценарий удалён: его условия остались выбором, повтор — по ним', async () => {
    let gone = false
    const model = {
      get scenarios() {
        return gone ? [] : scenariosFixture()
      },
    }
    const { files } = await open(at('&level=block&sc=2'), {
      model,
      file: () => {
        if (gone) return new Response('xlsx', { status: 200 })
        gone = true
        return problem(404, 'Сценарий не найден')
      },
    })
    await table()
    await userEvent.click(button())
    expect(
      await screen.findByText(
        'Сценарий удалён. Его условия остались выбранными — проверьте их и повторите выгрузку',
      ),
    ).toBeInTheDocument()
    const values = scenariosFixture()
      .find((x) => x.id === 2)!
      .values.map((v) => String(v.value_id))
    await waitFor(() => expect(params()).not.toHaveProperty('sc'))
    expect(params().cond.split(',').sort()).toEqual([...values].sort())
    await userEvent.click(button())
    await screen.findByText('Файл Excel готов')
    expect(files).toHaveLength(2)
    expect(files[1].query.has('scenario_id')).toBe(false)
    expect(files[1].query.getAll('value_ids').sort()).toEqual([...values].sort())
  })

  it('удалено значение своего выбора — о сценарии не сказано', async () => {
    await open(at('&level=block&cond=12'), { file: () => problem(404, 'Нет значения') })
    await table()
    await userEvent.click(button())
    expect(
      await screen.findByText('Одно из условий удалено. Проверьте выбор и повторите выгрузку'),
    ).toBeInTheDocument()
  })
})

describe('пустые состояния', () => {
  it('нет оргструктуры: что делать; гостю — без ссылки', async () => {
    await open(at(), { who: 'viewer', structure: () => json({ import: null, blocks: [] }) })
    await screen.findByRole('heading', { name: 'Оргструктура ещё не загружена' })
    expect(screen.queryByRole('link', { name: 'Открыть загрузки' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Выгрузить в Excel' })).toBeDisabled()
  })

  it('нет процессов', async () => {
    await open(at(), { tree: [] })
    expect(await screen.findByText(/загрузите карту бизнес-процессов/)).toBeInTheDocument()
  })

  it('сценарий убрал всё', async () => {
    await open(at('&cond=12'), {
      model: { process_conditions: [processConditionsRow('2', [11])] },
    })
    expect(
      await screen.findByText('В выбранном сценарии нет действующих процессов'),
    ).toBeInTheDocument()
  })

  /** владельцы-тексты: оргструктура есть, а ролей в ней нет ни у кого */
  const TEXTS = {
    tree: toTree([
      modelNode('2', 'Синт-Группа'),
      modelNode('2.1', 'Синт-Первый', { owner: 'Синт-Внешний владелец', owner_key: null }),
      modelNode('2.2', 'Синт-Второй', { owner: null, owner_key: null }),
    ]),
    model: { process_roles: [], process_conditions: [] },
  }
  const NOT_FOUND = 'У этих процессов нет ролей в оргструктуре'

  it('владельцы-тексты: процессы показаны и без столбцов', async () => {
    await open(at('&level=position'), TEXTS)
    const m = await table()
    expect(screen.getByText(NOT_FOUND)).toBeInTheDocument()
    expect(read(m)).toEqual({ columns: [], rows: { '2.1': [], '2.2': [] }, totals: [] })
    const row = within(m).getByRole('button', { name: /^2\.1 / })
    expect(row).toHaveAccessibleName('2.1 Синт-Первый; этапы 1–2; 4; A вне структуры')
    expect(within(m).getByRole('button', { name: /^2\.2 / })).toHaveTextContent('A нет')
    expect(document.querySelector('[data-explain]')).toHaveTextContent('Нажмите процесс, чтобы')
    await userEvent.click(row)
    expect(await screen.findByRole('complementary', { name: 'Процесс 2.1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить в Excel' })).toBeEnabled()
  })

  it('владельцы-тексты на телефоне: список процессов', async () => {
    phone()
    await open(at('&level=position'), TEXTS)
    const list = await screen.findByRole('list', { name: 'Матрица RACI по процессам' })
    expect(screen.getByText(NOT_FOUND)).toBeInTheDocument()
    expect(within(list).getByRole('listitem', { name: /^2\.1 / })).toHaveTextContent(
      'A вне структуры',
    )
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
  })

  it('сценарий оставил только процессы без ролей в структуре', async () => {
    await open(at('&cond=12'), {
      model: {
        process_conditions: [processConditionsRow('2.1', [11]), processConditionsRow('2.2', [11])],
      },
    })
    const m = await table()
    await waitFor(() => expect(Object.keys(read(m).rows)).toEqual(['2.3', '2.10']))
    expect(read(m).columns).toEqual([])
    expect(screen.getByText(NOT_FOUND)).toBeInTheDocument()
  })

  it('структура не загрузилась: ошибка вместо матрицы', async () => {
    await open(at(), { structure: () => problem(500, 'Синт-ошибка') })
    expect(await screen.findByText(/Синт-ошибка/)).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })
})

describe('телефон', () => {
  it('список процессов, внутри — должности по ролям; паспорта открываются', async () => {
    phone()
    await open(at('&level=position'))
    const list = await screen.findByRole('list', { name: 'Матрица RACI по процессам' })
    expect(screen.queryByRole('table')).toBeNull()
    const item = within(list).getByRole('listitem', { name: /^2\.1 / })
    expect(within(item).getByRole('group', { name: 'Исполняет' })).toHaveTextContent(
      /Синт-Аналитик.*Синт-Инженер/,
    )
    expect(within(item).getByRole('group', { name: 'Владеет' })).toHaveTextContent('Синт-Директор')
    expect(within(item).queryByRole('group', { name: 'Участвует' })).toBeNull()
    await userEvent.click(within(item).getByRole('button', { name: /^Синт-Инженер/ }))
    expect(
      await screen.findByRole('complementary', { name: 'Паспорт должности' }),
    ).toBeInTheDocument()
    await userEvent.click(within(item).getByRole('button', { name: /^2\.1 / }))
    expect(await screen.findByRole('complementary', { name: 'Процесс 2.1' })).toBeInTheDocument()
    // итогов в списке нет — о них не сказано
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'второй')
    expect(
      screen.getByText('Найдено процессов: 1 · файлы Excel и PDF — по всем процессам: 4'),
    ).toBeVisible()
  })
})

describe('участники (ADR-49)', () => {
  const who = (...ids: string[]) => ids.map((id) => `&who=${encodeURIComponent(id)}`).join('')
  const chosen = () => new URLSearchParams(search).getAll('who')
  const button = (name: RegExp | string = /^Участники/) =>
    screen.getByRole('button', { name, hidden: true })
  const dialog = () => screen.getByRole('dialog', { name: 'Участники' })
  const item = (name: RegExp | string) => within(dialog()).getByRole('treeitem', { name })
  const TWO = who(`p:${DIRECTOR}`, 'b:Синт-Деп 2')
  const OPENED = async (name: string) => {
    act(() => item(name).focus())
    await userEvent.keyboard('{ArrowRight}')
  }

  describe('адрес', () => {
    const url = (query: string, section: 'raci' | 'model' = 'raci') =>
      readModelUrl(new URLSearchParams(query.replace('&', '')), section)

    it('узлы трёх уровней; неверный формат и повтор отбрасываются; больше 30 — первые 30', () => {
      const good = ['b:Синт-Деп 1', 'd:Синт-Деп 1|', `p:${ANALYST}`, 'p:Синт\nД||Синт']
      const bad = [
        'Синт',
        'b:',
        'd:Синт-Деп 1',
        'x:Синт',
        'p:',
        'b:Синт\u0000',
        `b:${'я'.repeat(609)}`,
      ]
      expect(url(who(...good, ...bad, good[0])).who).toEqual(good)
      const many = Array.from({ length: 31 }, (_, i) => `b:Синт-${i}`)
      expect(url(who(...many)).who).toEqual(many.slice(0, 30))
      expect(url(who(...bad)).who).toBeUndefined()
    })

    it('`all` — только с участниками; в «Процессной модели» ни того, ни другого', () => {
      expect(url(`${TWO}&all=1`)).toMatchObject({ all: true })
      expect(url(`${TWO}&all=2`).all).toBeUndefined()
      expect(url('&all=1').all).toBeUndefined()
      expect(url(`${TWO}&all=1`, 'model')).toMatchObject({ who: undefined, all: undefined })
      const next = writeModelUrl(new URLSearchParams(), url(`${TWO}&all=1`), 'raci')
      expect([...next]).toEqual([
        ['who', `p:${DIRECTOR}`],
        ['who', 'b:Синт-Деп 2'],
        ['all', '1'],
      ])
      expect([...writeModelUrl(next, url(''), 'model')]).toEqual([])
    })

    it('ссылка открывает ту же матрицу: два столбца разной глубины', async () => {
      await open(at(`&level=block${TWO}`))
      const m = await table()
      const heads = [...m.querySelectorAll('thead [data-column]')]
      expect(heads.map((th) => [th.textContent, th.getAttribute('rowspan')])).toEqual([
        ['Синт-Деп 2', '3'],
        ['Синт-Директор Синт-Первый И.И. и ещё 1', '1'],
      ])
      expect(read(m).rows).toEqual({ '2.1': ['A', 'R'], '2.2': ['', 'A'] })
      expect(read(m).totals).toEqual(['A 1R 0C 0I 0', 'A 1R 1C 0I 0'])
      expect(params()).toMatchObject({ level: 'block' })
      expect(chosen()).toEqual([`p:${DIRECTOR}`, 'b:Синт-Деп 2'])
    })

    it('ключ слитой должности — основной, без повтора и без сообщения', async () => {
      await open(at(`&level=block${who(`p:${DIRECTOR_TWIN}`, `p:${DIRECTOR}`)}`))
      await table()
      await waitFor(() => expect(chosen()).toEqual([`p:${DIRECTOR}`]))
      expect(button('Участники · 1')).toBeInTheDocument()
      expect(screen.queryByText(/Не найдено участников/)).toBeNull()
    })

    it('неизвестный узел убирается с сообщением — один раз; запись истории заменяется', async () => {
      await open(at(`&level=block${who('b:Синт-Нет', 'b:Синт-Деп 2', 'p:Синт-Нет||Синт-Нет')}`))
      await table()
      expect(await screen.findAllByText('Не найдено участников: 2')).toHaveLength(1)
      await waitFor(() => expect(chosen()).toEqual(['b:Синт-Деп 2']))
      act(() => go(-1))
      await waitFor(() => expect(pathname).toBe('/developer/requests'))
    })

    it('не найден никто: вся структура и то же сообщение', async () => {
      await open(at(`&level=block${who('b:Синт-Нет')}&all=1`))
      const m = await table()
      expect(await screen.findAllByText('Не найдено участников: 1')).toHaveLength(1)
      await waitFor(() => expect(params()).toEqual({ level: 'block' }))
      expect(read(m).columns).toEqual(['Синт-Деп 1', 'Синт-Деп 2'])
      expect(button('Участники')).toBeInTheDocument()
    })
  })

  describe('окно', () => {
    it('гость: дерево раскрывается, блок и должность отмечаются, матрица и метка меняются', async () => {
      const { fetchMock } = await open(at('&level=block'), { who: 'viewer' })
      await table()
      await userEvent.click(button('Участники'))
      expect(within(dialog()).getByText('Выбрано: 0 из 30')).toHaveAttribute('role', 'status')
      expect(dialog()).toHaveTextContent(/подчинённые .*не отмечаются/)
      expect(
        within(dialog())
          .getAllByRole('treeitem')
          .map((el) => el.getAttribute('aria-label')),
      ).toEqual(['Синт-Деп 1', 'Синт-Деп 2', 'Синт-Деп 3'])
      expect(within(dialog()).getByRole('searchbox')).toHaveAttribute('autocomplete', 'off')
      await OPENED('Синт-Деп 1')
      expect(item('Синт-Деп 1')).toHaveAttribute('aria-expanded', 'true')
      await OPENED('Руководство департамента')
      await userEvent.click(item('Синт-Директор Синт-Первый И.И., Синт-Второй И.И.'))
      await userEvent.click(item('Синт-Деп 2'))
      // отметка блока его подчинённых не отмечает
      await OPENED('Синт-Деп 2')
      expect(item('Синт-Блок 2')).toHaveAttribute('aria-checked', 'false')
      expect(within(dialog()).getByText('Выбрано: 2 из 30')).toBeInTheDocument()
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Применить' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      await waitFor(() => expect(chosen().sort()).toEqual(['b:Синт-Деп 2', `p:${DIRECTOR}`].sort()))
      expect(button('Участники · 2')).toHaveFocus()
      expect(read(await table()).columns).toHaveLength(2)
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('positions-tree'))).toBe(
        false,
      )
      const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }])
      expect(stored + decodeURIComponent(search)).not.toMatch(/Синт-Первый/)
      // метка снимает только участников
      await userEvent.click(screen.getByRole('button', { name: 'Сбросить: Участники: 2' }))
      await waitFor(() => expect(params()).toEqual({ level: 'block' }))
      expect(button('Участники')).toHaveFocus()
    })

    it('«Отмена» и Esc ничего не меняют; «Снять все» и «Применить» — вся структура', async () => {
      await open(at(`&level=block${TWO}`))
      await table()
      for (const leave of ['cancel', 'esc']) {
        await userEvent.click(button())
        // отмеченное видно сразу: узлы над ним раскрыты
        expect(item(/^Синт-Директор/)).toHaveAttribute('aria-checked', 'true')
        expect(item('Синт-Деп 1')).toHaveAttribute('aria-checked', 'false')
        await userEvent.click(within(dialog()).getByRole('button', { name: 'Снять все' }))
        expect(within(dialog()).getByText('Выбрано: 0 из 30')).toBeInTheDocument()
        if (leave === 'esc') await userEvent.keyboard('{Escape}')
        else await userEvent.click(within(dialog()).getByRole('button', { name: 'Отмена' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(chosen()).toHaveLength(2)
      }
      await userEvent.click(button())
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Снять все' }))
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Применить' }))
      await waitFor(() => expect(params()).toEqual({ level: 'block' }))
    })

    it('поиск — по подразделению, должности и ФИО; отметки сохраняются', async () => {
      await open(at('&level=block'))
      await table()
      await userEvent.click(button())
      const names = () =>
        within(dialog())
          .queryAllByRole('treeitem')
          .map((el) => el.getAttribute('aria-label'))
      const field = within(dialog()).getByRole('searchbox')
      await userEvent.type(field, 'второй иван')
      expect(names()).toEqual([
        'Синт-Деп 1',
        'Руководство департамента',
        'Синт-Директор Синт-Первый И.И., Синт-Второй И.И.',
      ])
      await userEvent.click(item(/^Синт-Директор/))
      await userEvent.clear(field)
      // найденный блок — свёрнутым: его подчинённые открываются нажатием
      await userEvent.type(field, 'синт-деп 2')
      expect(names()).toEqual(['Синт-Деп 2'])
      await OPENED('Синт-Деп 2')
      expect(names()).toEqual(['Синт-Деп 2', 'Синт-Блок 2'])
      await userEvent.clear(field)
      await userEvent.type(field, 'аналитик')
      expect(names()).toEqual(['Синт-Деп 1', 'Синт-Блок 1', 'Синт-Аналитик Синт-Первый И.И.'])
      await userEvent.type(field, ' нет такого')
      expect(names()).toEqual([])
      expect(dialog()).toHaveTextContent('Ничего не найдено')
      expect(within(dialog()).getByText('Выбрано: 1 из 30')).toBeInTheDocument()
      // Esc очищает поле, окно остаётся
      await userEvent.keyboard('{Escape}')
      expect(field).toHaveValue('')
      expect(dialog()).toBeInTheDocument()
    })

    it('клавиатура: стрелки, пробел, Enter; одна остановка Tab', async () => {
      await open(at('&level=block'))
      await table()
      await userEvent.click(button())
      act(() => within(dialog()).getByRole('searchbox').focus())
      await userEvent.keyboard('{ArrowDown}')
      expect(item('Синт-Деп 1')).toHaveFocus()
      await userEvent.keyboard(' ')
      expect(item('Синт-Деп 1')).toHaveAttribute('aria-checked', 'true')
      expect(item('Синт-Деп 1')).toHaveAttribute('aria-expanded', 'false')
      await userEvent.keyboard('{Enter}')
      expect(item('Синт-Деп 1')).toHaveAttribute('aria-expanded', 'true')
      await userEvent.keyboard('{ArrowRight}')
      expect(item('Руководство департамента')).toHaveFocus()
      await userEvent.keyboard('{ArrowLeft}')
      expect(item('Синт-Деп 1')).toHaveFocus()
      await userEvent.keyboard('{End}')
      expect(item('Синт-Деп 3')).toHaveFocus()
      await userEvent.keyboard('{Home}{ArrowLeft}')
      expect(item('Синт-Деп 1')).toHaveAttribute('aria-expanded', 'false')
      expect(dialog().querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1)
    })

    it('выбрано 30: остальные недоступны, сказано почему; снять можно', async () => {
      const blocks = Array.from({ length: 31 }, (_, i) => ({
        id: `Синт-Б${i}`,
        name: `Синт-Б${i}`,
        directions: [],
      }))
      await open(at(`&level=block${who(...blocks.slice(0, 30).map((b) => `b:${b.id}`))}`), {
        structure: () => json({ import: null, blocks }),
      })
      await userEvent.click(await screen.findByRole('button', { name: 'Участники · 30' }))
      expect(item('Синт-Б30')).toHaveAttribute('aria-disabled', 'true')
      expect(item('Синт-Б0')).not.toHaveAttribute('aria-disabled')
      expect(dialog()).toHaveTextContent('Больше 30 выбрать нельзя')
      await userEvent.click(item('Синт-Б30'))
      expect(item('Синт-Б30')).toHaveAttribute('aria-checked', 'false')
      await userEvent.click(item('Синт-Б0'))
      expect(item('Синт-Б30')).not.toHaveAttribute('aria-disabled')
      expect(dialog()).not.toHaveTextContent('Больше 30 выбрать нельзя')
    })

    it('оргструктуры нет — кнопка недоступна', async () => {
      await open(at(), { structure: () => json({ import: null, blocks: [] }) })
      await screen.findByRole('heading', { name: 'Оргструктура ещё не загружена' })
      expect(button('Участники')).toBeDisabled()
    })
  })

  describe('матрица', () => {
    it('«Скрыто процессов без участия»: число до поиска, флажок возвращает строки и пишет адрес', async () => {
      await open(at(`&level=block${TWO}`))
      const m = await table()
      expect(Object.keys(read(m).rows)).toEqual(['2.1', '2.2'])
      await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'второй')
      expect(screen.getByText(/Найдено процессов: 1/)).toHaveTextContent(
        'по всем процессам участников: 2',
      )
      await userEvent.click(screen.getByRole('button', { name: 'Скрыто процессов без участия: 2' }))
      await userEvent.click(screen.getByRole('checkbox', { name: 'Показывать все процессы' }))
      await waitFor(() => expect(params()).toHaveProperty('all', '1'))
      await userEvent.keyboard('{Escape}')
      await userEvent.clear(screen.getByRole('searchbox', { name: 'Поиск процесса' }))
      expect(Object.keys(read(m).rows)).toEqual(['2.1', '2.2', '2.3', '2.10'])
      expect(
        screen.getByRole('button', { name: 'Показано процессов без участия: 2' }),
      ).toBeInTheDocument()
      // сценарий убирает 2.2
      await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
      await waitFor(() => expect(params()).toEqual({ level: 'block' }))
      expect(screen.queryByRole('button', { name: /процессов без участия/ })).toBeNull()
    })

    it('у участников нет ролей в действующих процессах: сказано, что делать', async () => {
      await open(at(`&level=block${who('b:Синт-Деп 3')}`))
      expect(
        await screen.findByText(/У выбранных участников нет ролей в этих процессах/),
      ).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Скрыто процессов без участия: 4' }))
      await userEvent.click(screen.getByRole('checkbox', { name: 'Показывать все процессы' }))
      // столбец отмеченного узла виден и без ролей
      expect(read(await table())).toMatchObject({ columns: ['Синт-Деп 3'] })
    })

    it('«Раскрыть до» раскрывает блок, должность не меняет; шапка с путём для диктора', async () => {
      await open(at(`&level=direction${who('b:Синт-Деп 1', `p:${ANALYST}`)}`))
      const m = await table()
      const heads = [...m.querySelectorAll('thead [data-column]')]
      expect(heads.map((th) => [th.textContent, th.getAttribute('rowspan')])).toEqual([
        ['Руководство департамента', '2'],
        ['Синт-Блок 1', '2'],
        ['Синт-Аналитик Синт-Первый И.И.', '1'],
      ])
      expect(
        [...m.querySelectorAll('th[scope="colgroup"]')].map((th) => [
          th.textContent,
          th.getAttribute('colspan'),
        ]),
      ).toEqual([
        ['Синт-Деп 1', '3'],
        ['Синт-Блок 1', '1'],
      ])
      expect(
        within(m).getByRole('columnheader', { name: 'Руководство департамента; Синт-Деп 1' }),
      ).toBeInTheDocument()
      expect(document.querySelector('[data-explain]')).toHaveTextContent(
        'Нажмите процесс, должность или букву',
      )
      // между шапками разной глубины — стрелками
      act(() => m.querySelector<HTMLElement>('thead button')!.focus())
      await userEvent.keyboard('{ArrowDown}')
      expect(cellOf(m, '2.1', 2)).toHaveFocus()
      await userEvent.keyboard('{ArrowLeft}')
      expect(cellOf(m, '2.1', 1)).toHaveFocus()
    })

    it('должность — и отдельно, и внутри блока: выделен её столбец', async () => {
      const errors = vi.spyOn(console, 'error')
      const both = who('b:Синт-Деп 1', `p:${ANALYST}`)
      await open(at(`&level=block${both}${pos(ANALYST)}`))
      const m = await table()
      await screen.findByRole('complementary', { name: 'Паспорт должности' })
      expect(m.querySelector('col[class*="chosen"]')).toBe(m.querySelectorAll('col')[2])
      expect(m.querySelector('thead [aria-pressed="true"]')).toHaveTextContent('Синт-Аналитик')
      // блок и полоса над его должностью — в одной строке шапки, ключи React у них разные
      expect(errors.mock.calls.filter(([text]) => String(text).includes('same key'))).toEqual([])
    })

    it('процесс без участия выбран по ссылке: сказано, почему его нет в таблице', async () => {
      await open(at(`&level=block${who('b:Синт-Деп 2')}&sel=2.3`))
      await table()
      await waitFor(() =>
        expect(document.querySelector('[data-explain]')).toHaveTextContent(
          'У выбранных участников роли в нём нет, в матрице он скрыт',
        ),
      )
    })

    it('телефон: блок и его должность — отдельными строками списка', async () => {
      phone()
      await open(at(`&level=block${who('b:Синт-Деп 1', `p:${ANALYST}`)}`))
      const list = await screen.findByRole('list', { name: 'Матрица RACI по процессам' })
      const row = within(list).getByRole('listitem', { name: /^2\.2 / })
      expect(within(row).getByRole('group', { name: 'Исполняет' })).toHaveTextContent(
        /Синт-Деп 1.*Синт-Аналитик/,
      )
      expect(button('Участники · 2')).toBeInTheDocument()
    })
  })

  it('Excel: `who` повторяется, `all_rows` — по флажку', async () => {
    const { files } = await open(at(`&level=block${TWO}&all=1`), { who: 'viewer' })
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(files).toHaveLength(1))
    expect([...files[0].query]).toEqual([
      ['level', 'block'],
      ['who', `p:${DIRECTOR}`],
      ['who', 'b:Синт-Деп 2'],
      ['all_rows', 'true'],
    ])
  })

  it('надпись панелей в разделе — «Матрица RACI»', async () => {
    await open(at('&level=block'))
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
    const scenario = await screen.findByRole('complementary', { name: 'Сценарий' })
    expect(scenario).toHaveTextContent('Матрица RACI')
    await userEvent.click(screen.getByRole('button', { name: /^Проверка модели · / }))
    const checks = await screen.findByRole('complementary', { name: 'Проверка модели' })
    expect(checks).toHaveTextContent('Матрица RACI')
    expect(checks).not.toHaveTextContent('Процессная модель')
  })
})

describe('этапы и гейты (спринт 65)', () => {
  /** строки таблицы: заголовки групп и строк */
  const heads = (m: HTMLElement) =>
    [...m.querySelectorAll('tbody tr')].map((tr) => {
      const th = tr.querySelector('th')
      return th?.dataset.row ?? tr.textContent!.trim()
    })
  const GATES = [
    gate(1, 72, 'G1', [
      gateArtifact(1, 'Синт-Акт', '2.1'),
      gateArtifact(2, 'Синт-Справка', null),
      gateArtifact(3, 'Синт-Договор', '2.2', { condition_value_ids: [11] }),
      gateArtifact(4, 'Синт-Выписка', '9.9', { source_missing: true }),
    ]),
    gate(2, 73, 'G2'),
  ]
  const model = { gates: GATES }
  const rows = (name: string) =>
    userEvent.click(
      within(screen.getByRole('tablist', { name: 'Строки' })).getByRole('tab', { name }),
    )
  const stageList = () => screen.getByRole('combobox', { name: 'Этап' })

  describe('адрес', () => {
    const url = (query: string) => readModelUrl(new URLSearchParams(query), 'raci')
    it('`rows` и `stage`: неверное отбрасывается, этап — только с группами, гейт — только при `gates`', () => {
      expect(url('rows=gates&stage=72&gate=1')).toMatchObject({ rows: 'gates', stage: 72, gate: 1 })
      expect(url('rows=stages&stage=none&gate=1')).toMatchObject({
        rows: 'stages',
        stage: 'none',
        gate: undefined,
      })
      for (const query of ['stage=72&gate=1', 'rows=Синт&stage=72&gate=1'])
        expect(url(query)).toMatchObject({ rows: undefined, stage: undefined, gate: undefined })
      expect(url('rows=stages&stage=Синт').stage).toBeUndefined()
      expect(url('rows=gates&gate=1&sel=2.1').gate).toBeUndefined()
      const query = 'rows=gates&stage=none'
      expect(writeModelUrl(new URLSearchParams(), url(query), 'raci').toString()).toBe(query)
      // в «Процессной модели» их нет
      expect(readModelUrl(new URLSearchParams(query))).toMatchObject({
        rows: undefined,
        stage: undefined,
      })
    })

    it('неизвестный этап убирается, неизвестный гейт — тоже; строки остаются', async () => {
      await open(at('&level=block&rows=gates&stage=999&gate=999'), { model })
      const m = await table()
      await waitFor(() => expect(params()).toEqual({ level: 'block', rows: 'gates' }))
      expect(heads(m)).toContain('Без этапа')
    })
  })

  it('«По этапам»: процесс — в каждом своём этапе, роли и итоги — как у строк «Процессы»', async () => {
    await open(at('&level=block'), { model })
    const before = read(await table())
    expect(screen.queryByRole('combobox', { name: 'Этап' })).toBeNull()
    await rows('По этапам')
    const m = await table()
    expect(heads(m)).toEqual([
      'Этап 1 · Синт-Участок',
      '2.1',
      '2.2',
      'Этап 2 · Синт-Проект',
      '2.1',
      'Этап 3 · Синт-Стройка',
      '2.3',
      'Этап 4 · Синт-Гарантия',
      '2.1',
      'Без этапа',
      '2.10',
    ])
    expect(m.querySelectorAll('tbody')).toHaveLength(5)
    for (const th of m.querySelectorAll('[data-stage-row] th'))
      expect(th).toHaveAttribute('scope', 'rowgroup')
    const totals = [...m.querySelectorAll('tfoot td')].map((td) => td.textContent)
    expect(totals).toEqual(before.totals)
    expect(m.querySelector('tfoot th')).toHaveTextContent('Итого · процессов: 4')
    for (const th of m.querySelectorAll('[data-row="2.1"]'))
      expect([...th.closest('tr')!.querySelectorAll('td')].map((td) => td.textContent)).toEqual(
        before.rows['2.1'],
      )
    await waitFor(() => expect(params()).toEqual({ level: 'block', rows: 'stages' }))
    await rows('Процессы')
    await waitFor(() => expect(params()).toEqual({ level: 'block' }))
  })

  it('гейт и документы: роли источника, пометки; гейт и документ открывают паспорта', async () => {
    await open(at('&level=block&rows=gates'), { model })
    const m = await table()
    expect(heads(m).slice(3, 9)).toEqual([
      'Этап 2 · Синт-Проект',
      '2.1',
      'G1 Синт-Решение G1 — решает: Синт-Комитет',
      expect.stringMatching(/^Синт-Акт 2\.1 · Синт-Первый\s+AR$/),
      'Синт-Справка источник не указан',
      expect.stringMatching(/^Синт-Договор 2\.2 · Синт-Второй\s+RA$/),
    ])
    expect(heads(m)).toContain('Синт-Выписка процесса 9.9 нет в перечне')
    expect(heads(m)).toContain('обязательных документов нет')
    // без источника в перечне нажимать нечего
    expect(screen.queryByRole('button', { name: /Синт-Справка|Синт-Выписка/ })).toBeNull()

    const button = screen.getByRole('button', { name: /^G1 Синт-Решение/ })
    await userEvent.click(button)
    const passport = await screen.findByRole('complementary', { name: 'Гейт G1' })
    expect(passport).toHaveTextContent('Обязательные артефакты · 4')
    expect(passport).toHaveTextContent('2 · Синт-Проект')
    expect(button).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(params()).toMatchObject({ gate: '1' }))
    expect(document.querySelector('[data-explain]')).toHaveTextContent('Выбран гейт G1')
    await userEvent.keyboard('{Escape}')
    expect(button).toHaveFocus()

    const doc = screen.getByRole('button', { name: /^Синт-Акт/ })
    await userEvent.click(doc)
    expect(await screen.findByRole('complementary', { name: 'Процесс 2.1' })).toBeInTheDocument()
    await waitFor(() => expect(params()).not.toHaveProperty('gate'))
    // выделены все повторы процесса и его документ
    expect(m.querySelectorAll('tbody tr[class*="chosen"]')).toHaveLength(4)
    await userEvent.keyboard('{Escape}')
    expect(doc).toHaveFocus()
  })

  it('сценарий убирает ненужный документ; у неподходящего источника буквы нет', async () => {
    await open(at('&level=block&rows=gates&cond=12'), { model })
    const m = await table()
    expect(m).not.toHaveTextContent('Синт-Договор')
    expect(m).toHaveTextContent('Синт-Акт')
  })

  it('фокус — на нажатый повтор; на виду остаётся он, а по ссылке — первый', async () => {
    const shown: Element[] = []
    Element.prototype.scrollIntoView = function () {
      shown.push(this)
    }
    await open(at('&level=block&rows=stages'), { model })
    const m = await table()
    const repeats = [...m.querySelectorAll<HTMLElement>('[data-row="2.1"]')]
    await userEvent.click(repeats[2].querySelector('button')!)
    await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    expect(shown).toContain(repeats[2])
    expect(shown).not.toContain(repeats[0])
    await userEvent.keyboard('{Escape}')
    expect(repeats[2].querySelector('button')).toHaveFocus()
    act(() => go(`?level=block&rows=stages&sel=2.1`))
    await waitFor(() => expect(shown).toContain(repeats[0]))
  })

  it('клавиатура: стрелки проходят группы, гейт и документы; заголовок — не остановка', async () => {
    await open(at('&level=block&rows=gates'), { model })
    const m = await table()
    const press = (keys: string) => userEvent.keyboard(keys)
    const focused = () => document.activeElement!
    expect(m.querySelectorAll('button[tabindex="0"]')).toHaveLength(1)
    act(() => m.querySelector<HTMLElement>('tbody button')!.focus())
    expect(focused()).toHaveAttribute('data-process', '2.1')
    await press('{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(focused()).toHaveAttribute('data-gate', '1')
    await press('{ArrowRight}')
    expect(focused()).toHaveAttribute('data-gate', '1')
    await press('{ArrowDown}')
    expect(focused()).toHaveTextContent('Синт-Акт')
    await press('{ArrowRight}')
    expect(focused()).toHaveAccessibleName(/^Владеет/)
    // с буквы — по своему столбцу, через строки без кнопок
    await press('{ArrowDown}')
    expect(focused().closest('tr')).toHaveTextContent('Синт-Договор')
    await press('{ArrowLeft}{ArrowDown}')
    expect(focused()).toHaveAttribute('data-process', '2.3')
    await press('{ArrowUp}{ArrowUp}')
    expect(focused()).toHaveTextContent('Синт-Акт')
    await press('{Control>}{End}{/Control}')
    expect(focused()).toHaveAttribute('data-process', '2.10')
    await press('{Control>}{Home}{/Control}')
    expect(focused().closest('tbody')).toBe(m.querySelector('tbody'))
    expect(m.querySelectorAll('button[tabindex="0"]')).toHaveLength(1)
    await press('{Enter}')
    await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    await press('{Escape}')
    expect(focused().closest('tbody')).toBe(m.querySelector('tbody'))
  })

  it('поиск: процессы, документы и гейты; итоги прежние, сказано о файлах', async () => {
    await open(at('&level=block&rows=gates'), { model })
    const m = await table()
    const search = screen.getByRole('searchbox', { name: 'Поиск процесса' })
    await userEvent.type(search, 'справка')
    expect(heads(m)).toEqual([
      'Этап 2 · Синт-Проект',
      'G1 Синт-Решение G1 — решает: Синт-Комитет',
      'Синт-Справка источник не указан',
    ])
    expect(screen.getByText(/^Найдено: документов 1 · итоги, файлы/)).toBeVisible()
    expect(m.querySelector('tfoot th')).toHaveTextContent('процессов: 4')
    await userEvent.clear(search)
    await userEvent.type(search, 'g2')
    expect(heads(m)).toEqual([
      'Этап 3 · Синт-Стройка',
      'G2 Синт-Решение G2 — решает: Синт-Комитет',
      'обязательных документов нет',
    ])
    await userEvent.type(search, ' нет')
    expect(screen.getByRole('heading', { name: 'Ничего не найдено' })).toBeVisible()
  })

  it('один этап: список, метка, итоги — по нему; «Сбросить всё» снимает этап, строки остаются', async () => {
    await open(at('&level=block&rows=gates'), { model })
    await table()
    expect([...stageList().querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Все этапы',
      '1 · Синт-Участок',
      '2 · Синт-Проект',
      '3 · Синт-Стройка',
      '4 · Синт-Гарантия',
      'Без этапа',
    ])
    await userEvent.selectOptions(stageList(), '2 · Синт-Проект')
    await waitFor(() => expect(params()).toMatchObject({ stage: '72' }))
    const m = await table()
    expect(heads(m)[0]).toBe('Этап 2 · Синт-Проект')
    expect(m.querySelector('tfoot th')).toHaveTextContent('процессов: 1')
    // процесс другого этапа и гейт другого этапа: сказано, что их нет
    act(() => go('?level=block&rows=gates&stage=72&sel=2.3'))
    await waitFor(() =>
      expect(document.querySelector('[data-explain]')).toHaveTextContent(
        'На выбранном этапе его нет',
      ),
    )
    act(() => go('?level=block&rows=gates&stage=72&gate=2'))
    await waitFor(() =>
      expect(document.querySelector('[data-explain]')).toHaveTextContent('он сейчас скрыт'),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    await waitFor(() => expect(params()).toEqual({ level: 'block', rows: 'gates' }))
  })

  it('этап без процессов: гейт показан с пояснением; без гейта — только пояснение', async () => {
    const empty = { ...model, process_stages: [] }
    await open(at('&level=block&rows=gates&stage=73'), { model: empty })
    const m = await table()
    expect(heads(m)).toHaveLength(3)
    expect(screen.getByText('На этом этапе нет процессов')).toBeVisible()
    await rows('По этапам')
    await waitFor(() => expect(screen.queryByRole('table')).toBeNull())
    expect(screen.getByText('На этом этапе нет процессов')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Выгрузить в Excel' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Выгрузить PDF' })).toBeDisabled()
  })

  it('этапы не заведены: подсказка со ссылкой, строки «Процессы» работают; гостю — без ссылки', async () => {
    const none = { stages: [], gates: [], process_stages: [] }
    const { unmount } = await open(at('&level=block&rows=stages'), { model: none })
    const link = await screen.findByRole('link', { name: 'Открыть справочник этапов' })
    expect(link).toHaveAttribute('href', '/developer/process-dictionaries?tab=stages')
    expect(screen.queryByRole('combobox', { name: 'Этап' })).toBeNull()
    await rows('Процессы')
    expect(heads(await table())).toHaveLength(4)
    unmount()
    await open(at('&level=block&rows=gates'), { model: none, who: 'viewer' })
    expect(await screen.findByText(/Группы появятся, когда этапы заведут/)).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Открыть справочник этапов' })).toBeNull()
  })

  it('участники: документы без ролей скрыты, число — на кнопке; «Показывать все процессы» возвращает', async () => {
    const who = `&who=${encodeURIComponent(`p:${VACANT}`)}`
    await open(at(`&level=block&rows=gates${who}`), { model })
    const m = await table()
    // информируется только в 2.1: гейт остаётся из-за его документа
    expect(heads(m).join()).toContain('Синт-Акт')
    expect(heads(m).join()).not.toMatch(/Синт-Справка|G2/)
    await userEvent.click(
      screen.getByRole('button', { name: 'Скрыто без участия: процессов 3, документов 3' }),
    )
    await userEvent.click(screen.getByRole('checkbox', { name: 'Показывать все процессы' }))
    await waitFor(() => expect(heads(m).join()).toMatch(/Синт-Справка.*G2/))
    expect(
      screen.getByRole('button', {
        name: 'Показано без участия: процессов 3, документов 3',
        hidden: true,
      }),
    ).toBeInTheDocument()
  })

  it('Excel: `rows` и `stage` — в запросе; этап удалён — сказано о нём', async () => {
    let gone = false
    const { files } = await open(at('&level=block&rows=gates&stage=72'), {
      who: 'viewer',
      file: () => (gone ? problem(404, 'Этап не найден') : new Response('xlsx', { status: 200 })),
    })
    await table()
    const button = screen.getByRole('button', { name: 'Выгрузить в Excel' })
    await userEvent.click(button)
    await waitFor(() => expect(files).toHaveLength(1))
    expect([...files[0].query]).toEqual([
      ['level', 'block'],
      ['rows', 'gates'],
      ['stage', '72'],
    ])
    gone = true
    STAGES.splice(1, 1)
    try {
      await waitFor(() => expect(button).toHaveTextContent('Выгрузить в Excel'))
      await userEvent.click(button)
      expect(await screen.findByText(/^Этап удалён/)).toBeVisible()
      await waitFor(() => expect(params()).not.toHaveProperty('stage'))
    } finally {
      STAGES.splice(1, 0, STAGE_2)
    }
  })

  it('телефон: списки вместо вкладок; этапы, гейт и документы — карточками', async () => {
    phone()
    await open(at('&level=block&rows=gates'), { model })
    const list = await screen.findByRole('group', { name: 'Матрица RACI по этапам' })
    expect(screen.queryByRole('tablist', { name: 'Строки' })).toBeNull()
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(5)
    const second = within(list).getByRole('list', { name: 'Этап 2 · Синт-Проект' })
    const doc = within(second).getByRole('listitem', { name: 'Синт-Акт' })
    expect(within(doc).getByRole('group', { name: 'Владеет' })).toHaveTextContent('Синт-Деп 1')
    await userEvent.click(within(second).getByRole('button', { name: /^G1 / }))
    expect(await screen.findByRole('complementary', { name: 'Гейт G1' })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Строки' }), 'По этапам')
    await waitFor(() => expect(screen.queryByText('Синт-Акт')).toBeNull())
    await waitFor(() => expect(params()).toEqual({ level: 'block', rows: 'stages' }))
  })
})

// ---------- «Скрыть панель» (спринт 66, ADR-50) ----------

describe('«Матрица RACI» · «Скрыть панель»', () => {
  const top = () => document.querySelector<HTMLElement>('header [data-panel-toggle]')!
  const visibleToggle = () =>
    [...document.querySelectorAll<HTMLElement>('[role="group"] [data-panel-toggle]')].find(
      (el) => !el.closest('[hidden]'),
    )!

  it('число — поиск, участники, этап и сценарий; уровень не считается', async () => {
    await open(`?level=block&sc=1&who=${encodeURIComponent(`p:${ANALYST}`)}&rows=stages&stage=71`)
    const field = await screen.findByRole('searchbox', { name: 'Поиск процесса' })
    await userEvent.type(field, 'Синт')
    await userEvent.click(top())
    expect(field).not.toBeVisible()
    expect(screen.getByText('Включено фильтров: 4')).toBeInTheDocument()
    await userEvent.click(top())
    expect(field).toHaveValue('Синт')
  })

  it('панель «Сценарий» остаётся; её «×» ставит фокус на «Показать панель»', async () => {
    await open('?level=block')
    await userEvent.click(await screen.findByRole('button', { name: 'Сценарий' }))
    const panel = await screen.findByRole('complementary')
    await userEvent.click(top())
    expect(panel).toBeVisible()
    await userEvent.click(within(panel).getByRole('button', { name: /^Закрыть/ }))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(top()).toHaveFocus()
    expect(top()).toHaveAccessibleName('Показать панель')
  })

  it('во весь экран: скрыть, показать и выйти; положение общее со страницей', async () => {
    await open('?level=block&sc=1')
    await userEvent.click(await screen.findByRole('button', { name: 'Во весь экран' }))
    const layer = screen.getByRole('group', { name: 'Матрица во весь экран' })
    await userEvent.click(within(layer).getByRole('button', { name: 'Скрыть панель' }))
    expect(visibleToggle()).toHaveTextContent('Показать панель')
    expect(visibleToggle()).toHaveFocus()
    expect(within(layer).queryByRole('searchbox')).not.toBeInTheDocument()
    expect(within(layer).getByText('Включено фильтров: 1')).toBeInTheDocument()

    await userEvent.click(visibleToggle())
    expect(visibleToggle()).toHaveTextContent('Скрыть панель')
    expect(visibleToggle()).toHaveFocus()
    expect(within(layer).getByRole('searchbox')).toBeVisible()

    await userEvent.click(visibleToggle())
    await userEvent.click(within(layer).getByRole('button', { name: 'Выйти' }))
    expect(screen.getByRole('button', { name: 'Во весь экран' })).toHaveFocus()
    expect(top()).toHaveAccessibleName('Показать панель')
    // открыт со скрытой панелью — фокус внутри, на «Показать панель»
    await userEvent.click(screen.getByRole('button', { name: 'Во весь экран' }))
    expect(visibleToggle()).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Матрица во весь экран' })).toBeNull()
  })
})
