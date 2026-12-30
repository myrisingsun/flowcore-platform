import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONTOUR_CODES, setContour } from '../src/api/contour'
import { fetchReadiness, HK } from '../src/api/home'
import { EXAMPLE_KINDS, type ExampleKind, type TemplateKind } from '../src/api/templates'
import { ToastProvider } from '../src/components'
import { TemplateButtons } from '../src/features/imports/TemplateButtons'
import { ProcessDiagram } from '../src/features/processes/diagram/ProcessDiagram'
import {
  contourOf,
  file,
  json,
  mockApi,
  problem,
  renderApp,
  stubDownloads,
  testUser,
  type TestContour,
  type TestRole,
} from './helpers'

/** Шаблон и пример у каждой загрузки (спринт 54). Данные синтетические. */

const NOTE =
  'Пример — вымышленная организация. Загружайте его только на тестовом или демо-сервере: полностью убрать его можно лишь через «Очистить данные».'
const TEMPLATE = 'Скачать шаблон'
const EXAMPLE = 'Скачать пример'

const TEMPLATE_PATHS: Record<TemplateKind, string> = {
  org: '/imports/org/template.xlsx',
  processes: '/processes/export/xlsx',
  fm: '/imports/fm/template.xlsx',
  'it-systems': '/imports/it-systems/template',
  legal: '/legal/imports/template.xlsx',
  artifacts: '/process-model/dictionaries/artifacts/template.xlsx',
  parties: '/process-model/dictionaries/parties/template.xlsx',
  points: '/process-model/dictionaries/points/template.xlsx',
  conditions: '/process-model/dictionaries/conditions/template.xlsx',
  stages: '/process-model/dictionaries/stages/template.xlsx',
  risks: '/risk/imports/template.xlsx',
  request: '/requests/template.docx',
}

let downloads: string[] = []
beforeEach(() => {
  downloads = stubDownloads()
})
afterEach(() => {
  setContour(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const me = (role: TestRole) => ({
  'GET /auth/me': () => json(testUser(role, ['developer', 'mc'])),
})

function show(ui: React.ReactElement, contour: TestContour = 'developer') {
  setContour(contour)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/${contour}/page`]}>
          <Routes>
            <Route path=":contour/page" element={ui} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

const button = (name: string) => screen.queryByRole('button', { name })

describe('TemplateButtons', () => {
  it.each(Object.entries(TEMPLATE_PATHS))('шаблон %s скачивается из %s', async (kind, path) => {
    const fetchMock = mockApi({ ...me('admin'), [`GET ${path}`]: () => file('Синт-шаблон.xlsx') })
    show(<TemplateButtons template={kind as TemplateKind} />)
    await userEvent.click(await screen.findByRole('button', { name: TEMPLATE }))
    await waitFor(() => expect(downloads).toEqual(['Синт-шаблон.xlsx']))
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(path))
    expect(contourOf(call?.[1])).toBe('developer')
    // примера не просили — нет ни кнопки, ни предупреждения о нём
    expect(button(EXAMPLE)).toBeNull()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it.each(CONTOUR_CODES)('примеры контура %s скачиваются по виду', async (contour) => {
    for (const kind of EXAMPLE_KINDS[contour]) {
      const path = `/imports/examples/${kind}`
      const fetchMock = mockApi({ ...me('viewer'), [`GET ${path}`]: () => file(`Синт-${kind}`) })
      const { unmount } = show(<TemplateButtons example={kind} />, contour)
      await userEvent.click(await screen.findByRole('button', { name: EXAMPLE }))
      await waitFor(() => expect(downloads.at(-1)).toBe(`Синт-${kind}`))
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(path))
      expect(contourOf(call?.[1])).toBe(contour)
      expect(screen.getByText(NOTE)).toBeInTheDocument()
      unmount()
    }
  })

  it('в УК нет примеров матрицы и запроса: ни кнопки, ни предупреждения', async () => {
    const calcOnly: ExampleKind[] = ['fm', 'request']
    expect(EXAMPLE_KINDS.developer.filter((k) => !EXAMPLE_KINDS.mc.includes(k))).toEqual(calcOnly)
    mockApi(me('admin'))
    show(<TemplateButtons template="fm" example="fm" />, 'mc')
    expect(await screen.findByRole('button', { name: TEMPLATE })).toBeInTheDocument()
    expect(button(EXAMPLE)).toBeNull()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it('note={false}: кнопка без предупреждения', async () => {
    mockApi(me('viewer'))
    show(<TemplateButtons example="org" note={false} />)
    expect(await screen.findByRole('button', { name: EXAMPLE })).toBeInTheDocument()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it.each(['org', 'fm', 'risks', 'processes', 'it-systems', 'legal'] as const)(
    'гость: шаблона %s нет, пример есть',
    async (kind) => {
      const fetchMock = mockApi(me('viewer'))
      show(<TemplateButtons template={kind} example={kind} />)
      expect(await screen.findByRole('button', { name: EXAMPLE })).toBeInTheDocument()
      await waitFor(() => expect(fetchMock).toHaveBeenCalled())
      expect(button(TEMPLATE)).toBeNull()
    },
  )

  it.each(['artifacts', 'request'] as const)('гость: шаблон %s есть', async (kind) => {
    mockApi(me('viewer'))
    show(<TemplateButtons template={kind} example={kind} />)
    expect(await screen.findByRole('button', { name: TEMPLATE })).toBeEnabled()
  })

  it('пока файл готовится — «Готовим файл…», вторая кнопка доступна', async () => {
    let finish: (r: Response) => void = () => {}
    mockApi({
      ...me('admin'),
      'GET /imports/examples/org': () => new Promise<Response>((resolve) => (finish = resolve)),
    })
    show(<TemplateButtons template="org" example="org" />)
    await screen.findByRole('button', { name: TEMPLATE })
    await userEvent.click(screen.getByRole('button', { name: EXAMPLE }))
    expect(screen.getByRole('button', { name: 'Готовим файл…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: TEMPLATE })).toBeEnabled()
    finish(file('Синт-пример.xlsx'))
    expect(await screen.findByRole('button', { name: EXAMPLE })).toBeEnabled()
    expect(downloads).toEqual(['Синт-пример.xlsx'])
  })

  it('ошибка скачивания — текст сервера во всплывающем сообщении', async () => {
    mockApi({
      ...me('admin'),
      'GET /imports/examples/org': () => problem(500, 'Синт-ошибка: файл не собран'),
    })
    show(<TemplateButtons example="org" />)
    await userEvent.click(await screen.findByRole('button', { name: EXAMPLE }))
    expect(await screen.findByText('Синт-ошибка: файл не собран')).toBeInTheDocument()
    expect(button(EXAMPLE)).toBeEnabled()
    expect(downloads).toEqual([])
  })
})

const MODEL = {
  artifacts: [],
  parties: [],
  outputs: [],
  flows: [],
  control_points: [],
  process_points: [],
  conditions: [],
  process_conditions: [],
  scenarios: [],
}

const importsApi = (role: TestRole, extra = {}) =>
  mockApi({
    ...me(role),
    'GET /imports/org': () => json([]),
    'GET /imports/processes': () => json([]),
    'GET /risk/imports': () => json([]),
    ...extra,
  })

const ZONES = [
  'Оргструктура',
  'Карта бизнес-процессов',
  'Функциональная матрица',
  'Матрица рисков v3',
]
const zone = (name: string) => screen.findByRole('region', { name })

describe('«Загрузки»', () => {
  it('порядок зон; у каждой — шаблон, пример, что даёт и что загрузить до неё', async () => {
    importsApi('admin')
    renderApp('/developer/imports')
    await zone(ZONES[0])
    expect(
      screen.getAllByTestId('dropzone').map((el) => within(el).getByRole('heading').textContent),
    ).toEqual(ZONES)
    for (const name of ZONES) {
      const area = within(await zone(name))
      for (const label of [TEMPLATE, EXAMPLE]) {
        const target = area.getByRole('button', { name: label })
        expect(target).toBeEnabled()
        // одинаковые кнопки четырёх зон различаются описанием — заголовком зоны
        expect(target).toHaveAccessibleDescription(name)
      }
      expect(area.getByText(NOTE)).toBeInTheDocument()
      expect(area.getByText('Что даёт:')).toBeInTheDocument()
      expect(area.getByText('Что загрузить до неё:')).toBeInTheDocument()
    }
    expect(within(await zone(ZONES[1])).getByText('В файле — текущая карта')).toBeInTheDocument()
    expect(screen.queryByText(/Скачать текущую карту/)).toBeNull()
  })

  it.each(['developer', 'mc'] as const)('гость (%s): примеры без шаблонов', async (contour) => {
    importsApi('viewer')
    renderApp(`/${contour}/imports`)
    for (const name of ZONES) {
      const area = within(await zone(name))
      const hasExample = contour === 'developer' || name !== 'Функциональная матрица'
      expect(area.queryAllByRole('button', { name: EXAMPLE })).toHaveLength(hasExample ? 1 : 0)
      expect(area.queryAllByText(NOTE)).toHaveLength(hasExample ? 1 : 0)
      expect(area.getByRole('button', { name: 'Выбрать файл' })).toBeDisabled()
    }
    expect(button(TEMPLATE)).toBeNull()
    expect(screen.queryByText('В файле — текущая карта')).toBeNull()
  })

  it('УК: у матрицы шаблон без примера и пояснение', async () => {
    importsApi('admin')
    renderApp('/mc/imports')
    const area = within(await zone('Функциональная матрица'))
    expect(area.getByRole('button', { name: TEMPLATE })).toBeInTheDocument()
    expect(area.queryByRole('button', { name: EXAMPLE })).toBeNull()
    expect(
      area.getByText('В этом контуре матрица не привязывается к должностям'),
    ).toBeInTheDocument()
  })

  it('Застройщик: матрица — только у должностей с номером, до неё — карта процессов', async () => {
    importsApi('admin')
    renderApp('/developer/imports')
    const area = await zone('Функциональная матрица')
    expect(area).toHaveTextContent('в карточках должностей с номером «№ п/п»')
    expect(area).toHaveTextContent('Что загрузить до неё: карту процессов')
    expect(area).toHaveTextContent(
      'У должностей, добавленных загрузкой оргструктуры, номера нет — матрица к ним не привязывается.',
    )
    expect(area).not.toHaveTextContent('Что загрузить до неё: оргструктуру')
    expect(screen.queryByText('В этом контуре матрица не привязывается к должностям')).toBeNull()
  })
})

/** Остальные экраны с загрузкой: что видит пользователь и что — гость. */
const SCREENS: Array<{
  name: string
  path: string
  handlers: Record<string, () => Response>
  guestTemplate: boolean
}> = [
  {
    name: 'ИТ-системы',
    path: '/developer/it-systems',
    handlers: { 'GET /it-systems': () => json([]) },
    guestTemplate: false,
  },
  {
    name: 'юридические должности',
    path: '/developer/legal',
    handlers: {
      'GET /legal/positions': () => json([]),
      'GET /legal/unlinked': () => json([]),
    },
    guestTemplate: false,
  },
  {
    name: 'справочники процессов',
    path: '/developer/process-dictionaries?tab=points',
    handlers: { 'GET /process-model': () => json(MODEL) },
    guestTemplate: true,
  },
  {
    name: 'новый запрос',
    path: '/developer/requests/new',
    handlers: {
      'GET /params/schema': () =>
        json({ object_params: [], phases: [], validation: [], enums: {} }),
    },
    guestTemplate: true,
  },
]

describe.each(SCREENS)('$name', ({ path, handlers, guestTemplate }) => {
  it.each(['calc_user', 'viewer'] as const)('%s: кнопки и предупреждение', async (role) => {
    mockApi({ ...me(role), ...handlers })
    renderApp(path)
    expect(await screen.findByRole('button', { name: EXAMPLE })).toBeEnabled()
    expect(screen.getByText(NOTE)).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: TEMPLATE })).toHaveLength(
      role === 'viewer' && !guestTemplate ? 0 : 1,
    )
  })
})

describe('схема процесса', () => {
  it.each([true, false])('схемы нет (правка: %s) — пример без шаблона', async (editable) => {
    mockApi({ ...me('viewer'), 'GET /processes/1.1/diagram': () => json(null) })
    show(<ProcessDiagram number="1.1" editable={editable} />)
    expect(await screen.findByRole('button', { name: EXAMPLE })).toBeEnabled()
    // загруженный пример удаляется здесь же — предупреждение об «Очистить данные» не нужно
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(button(TEMPLATE)).toBeNull()
  })
})

describe('состояние заполнения', () => {
  it('GET /home/readiness: контур в заголовке и в ключе кэша', async () => {
    const steps = [
      { id: 'org', required: true, done: false, count: 0, updated_at: null, missing: [] },
    ]
    const fetchMock = mockApi({
      'GET /home/readiness': () => json({ contour: 'mc', steps }),
    })
    setContour('mc')
    expect(HK.readiness).toEqual(['mc', 'home', 'readiness'])
    expect(await fetchReadiness()).toEqual({ contour: 'mc', steps })
    expect(contourOf(fetchMock.mock.calls[0][1])).toBe('mc')
  })
})
