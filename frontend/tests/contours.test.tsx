import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  flowsReport,
  pointsReport,
  mcProcessTreeFixture,
  processTreeFixture,
} from './fixtures/processes'
import { contourOf, json, mockApi, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const YEAR = new Date().getFullYear()
const BOTH = testUser('admin', ['developer', 'mc'])
const EMPTY_PAGE = { items: [], total: 0 }
const STATS = {
  requests_in_year: 0,
  total_delta_units: 0,
  total_delta_fte: 0,
  positions_undefined_norm: 0,
}

/** Ответы зависят от заголовка X-Contour: у каждого контура свои данные. */
function api(user: ReturnType<typeof testUser> = BOTH, extra = {}) {
  return mockApi({
    'GET /auth/me': () => json(user),
    'GET /processes/tree': (init) =>
      json(contourOf(init) === 'mc' ? mcProcessTreeFixture() : processTreeFixture()),
    'GET /requests?limit=50&offset=0': () => json(EMPTY_PAGE),
    [`GET /requests/stats?year=${YEAR}`]: () => json(STATS),
    'GET /imports/org': () => json([]),
    'GET /imports/processes': () => json([]),
    'GET /risk/imports': () => json([]),
    'GET /drivers': () => json([]),
    'GET /settings': () => json([]),
    ...extra,
  })
}

const menu = () => screen.findByRole('navigation', { name: 'Основное меню' })
/** Активный пункт меню — адрес текущей страницы. */
async function currentPath(): Promise<string | null> {
  const nav = await menu()
  await waitFor(() => expect(nav.querySelector('[aria-current="page"]')).not.toBeNull())
  return nav.querySelector('[aria-current="page"]')?.getAttribute('href') ?? null
}
const contourName = () => screen.getByTestId('contour-name')

/** Минимальный XHR для загрузки файла: запоминает заголовки запроса. */
function stubUpload() {
  const headers: Record<string, string> = {}
  class FakeXhr {
    status = 200
    // предпросмотр загрузки карты (dry_run, спринт 33)
    responseText = JSON.stringify({
      id: null,
      file_name: 'карта.xlsx',
      rows_count: 1,
      created_at: '2026-09-29T10:00:00Z',
      dry_run: true,
      report: {
        new: [],
        removed: [],
        changed: [],
        unchanged: 1,
        errors: [],
        edits_kept: [],
        kept_columns: [],
        roles_text_only: [],
        warnings: [],
        orphans: [],
        flows: flowsReport(),
        control_points: pointsReport(),
      },
    })
    upload = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    open() {}
    setRequestHeader(name: string, value: string) {
      headers[name] = value
    }
    send() {
      setTimeout(() => this.onload?.(), 0)
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return headers
}

describe('контур в запросах к API', () => {
  it('X-Contour — во всех запросах раздела, кроме /auth и своих настроек /me', async () => {
    const fetchMock = api()
    renderApp('/mc/processes')
    expect(await screen.findByText('Эксплуатация жилого фонда')).toBeInTheDocument()

    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url), contourOf(init)])
    expect(calls).toContainEqual(['/api/v1/auth/me', undefined])
    // настройки столбцов таблиц — свои у пользователя, не данные контура (спринт 25)
    expect(calls).toContainEqual(['/api/v1/me/ui-preferences?prefix=table:', undefined])
    const domain = calls.filter(
      ([url]) => !url?.startsWith('/api/v1/auth/') && !url?.startsWith('/api/v1/me/'),
    )
    expect(domain.length).toBeGreaterThan(0)
    for (const [, contour] of domain) expect(contour).toBe('mc')
  })

  it('изменение данных уходит с контуром текущего раздела', async () => {
    const patch = vi.fn(() => json({ code: 'G01', name: 'Площадь', value: 2, unit: null }))
    const fetchMock = api(BOTH, {
      'GET /settings': () => json([{ code: 'G01', name: 'Площадь', value: 1, unit: null }]),
      'GET /audit?limit=50&offset=0': () => json(EMPTY_PAGE),
      'PATCH /settings/G01': patch,
    })
    renderApp('/developer/drivers')
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить параметр G01' }))
    await userEvent.clear(screen.getByLabelText('Значение', { selector: 'input' }))
    await userEvent.type(screen.getByLabelText('Значение', { selector: 'input' }), '2')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patch).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(contourOf(call?.[1])).toBe('developer')
  })

  it('загрузка файла (XHR) несёт X-Contour', async () => {
    api()
    const headers = stubUpload()
    renderApp('/mc/imports')
    await userEvent.upload(
      await screen.findByLabelText('Файл: Карта бизнес-процессов'),
      new File(['x'], 'карта.xlsx'),
    )
    await screen.findByRole('region', { name: 'Отчёт сверки процессов' })
    expect(headers['X-Contour']).toBe('mc')
  })
})

describe('контур в адресе', () => {
  it('старый адрес без контура ведёт в контур по умолчанию', async () => {
    const fetchMock = api(testUser('admin', ['mc']))
    renderApp('/processes?process=2.1')
    expect(await currentPath()).toBe('/mc/processes')
    expect(contourName()).toHaveTextContent('Управляющая компания')
    await screen.findAllByText('Эксплуатация жилого фонда')
    const tree = fetchMock.mock.calls.find(([url]) => url === '/api/v1/processes/tree')
    expect(contourOf(tree?.[1])).toBe('mc')
  })

  it('корень — главная первого доступного контура', async () => {
    api(testUser('admin'))
    renderApp('/')
    expect(await currentPath()).toBe('/developer')
  })

  it('неизвестный раздел внутри контура — главная контура', async () => {
    api(testUser('admin'))
    renderApp('/developer/unknown/page')
    expect(await currentPath()).toBe('/developer')
  })

  it('недоступный контур в адресе заменяется на доступный', async () => {
    const fetchMock = api(testUser('admin', ['developer']))
    renderApp('/mc/processes')
    expect(await currentPath()).toBe('/developer/processes')
    await screen.findByText('Девелопмент')
    const sent = fetchMock.mock.calls.map(([, init]) => contourOf(init)).filter(Boolean)
    expect(sent).not.toContain('mc')
  })
})

describe('переключатель контура', () => {
  it('скрыт при одном контуре, название контура видно всегда', async () => {
    api(testUser('admin', ['developer']))
    renderApp('/developer/requests')
    await menu()
    expect(contourName()).toHaveTextContent('Застройщик')
    expect(screen.queryByRole('tablist', { name: 'Контур' })).not.toBeInTheDocument()
  })

  it('виден при двух контурах', async () => {
    api()
    renderApp('/developer/requests')
    const tabs = await screen.findByRole('tablist', { name: 'Контур' })
    expect(within(tabs).getByRole('tab', { name: 'Застройщик' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(within(tabs).getByRole('tab', { name: 'УК' })).toBeInTheDocument()
  })

  it('переключение открывает тот же раздел, меняет ключи кэша и данные', async () => {
    const fetchMock = api()
    const { queryClient } = renderApp('/developer/processes')
    expect(await screen.findByText('Девелопмент')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    expect(await screen.findByText('Эксплуатация жилого фонда')).toBeInTheDocument()
    expect(screen.queryByText('Девелопмент')).not.toBeInTheDocument()
    expect(await currentPath()).toBe('/mc/processes')
    expect(contourName()).toHaveTextContent('Управляющая компания')

    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey)
    expect(keys).toContainEqual(['developer', 'processes', 'tree'])
    expect(keys).toContainEqual(['mc', 'processes', 'tree'])
    const trees = fetchMock.mock.calls.filter(([url]) => url === '/api/v1/processes/tree')
    expect(trees.map(([, init]) => contourOf(init))).toEqual(['developer', 'mc'])

    // Обратно — данные Застройщика из его кэша, без данных УК.
    await userEvent.click(screen.getByRole('tab', { name: 'Застройщик' }))
    expect(await screen.findByText('Девелопмент')).toBeInTheDocument()
    expect(screen.queryByText('Эксплуатация жилого фонда')).not.toBeInTheDocument()
  })

  it('раздел, которого нет в УК, — на главную УК', async () => {
    api(BOTH, { 'GET /audit?limit=50&offset=0': () => json(EMPTY_PAGE) })
    renderApp('/developer/drivers')
    await userEvent.click(await screen.findByRole('tab', { name: 'УК' }))
    expect(await currentPath()).toBe('/mc')
  })
})

describe('права по роли в текущем контуре', () => {
  const user = testUser({ developer: 'viewer', mc: 'admin' })

  it('viewer в одном контуре, admin — в другом', async () => {
    api(user)
    renderApp('/developer/imports')
    const choose = async () =>
      within(await screen.findByRole('region', { name: 'Карта бизнес-процессов' })).getByRole(
        'button',
        { name: 'Выбрать файл' },
      )
    expect(await choose()).toBeDisabled()
    expect(screen.getByText('Гость')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    await waitFor(async () => expect(await choose()).toBeEnabled())
    expect(screen.getByText('Администратор')).toBeInTheDocument()
  })

  it('«Новый запрос» — только при праве записи в контуре', async () => {
    api(testUser({ developer: 'viewer', mc: 'admin' }))
    renderApp('/developer/requests')
    await screen.findByText('Запросы на расчёт')
    expect(screen.queryByRole('button', { name: 'Новый запрос' })).not.toBeInTheDocument()
  })
})

describe('контур УК без методики расчёта', () => {
  it('меню без «Нового запроса» и «Драйверов», остальные разделы на месте', async () => {
    api()
    renderApp('/mc/requests')
    const nav = await menu()
    expect(within(nav).queryByRole('link', { name: 'Новый запрос' })).not.toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: 'Драйверы' })).not.toBeInTheDocument()
    for (const label of [
      'Запросы',
      'Функциональная структура',
      'Органиграмма',
      'Загрузки',
      'Журнал изменений',
      'Карта процессов',
    ])
      expect(within(nav).getByRole('link', { name: label })).toHaveAttribute(
        'href',
        expect.stringMatching(/^\/mc\//),
      )
  })

  it('пустой реестр без кнопки «Новый запрос», с пояснением', async () => {
    api()
    renderApp('/mc/requests')
    expect(
      await screen.findByText(/Методика расчёта УК будет подключена после загрузки модели/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Новый запрос' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить в Excel' })).toBeInTheDocument()
  })

  it.each([
    ['/mc/drivers', 'Драйверы'],
    ['/mc/requests/new', 'Новый запрос'],
  ])('%s по прямой ссылке — заглушка', async (path, title) => {
    const fetchMock = api()
    renderApp(path)
    expect(await screen.findByRole('heading', { name: title, level: 2 })).toBeInTheDocument()
    expect(
      screen.getByText('Методика расчёта УК будет подключена после загрузки модели.'),
    ).toBeInTheDocument()
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some((url) => /drivers|settings|params/.test(url))).toBe(false)
  })

  it('результат запроса без «Пересчитать», «Скопировать» и документов', async () => {
    const version = {
      id: 12,
      request_id: 7,
      version_no: 1,
      calculated_at: '2026-09-29T10:00:00Z',
      calculated_by: 'admin',
      totals: {
        fact: 1,
        fte_s0: 1,
        fte_s1: 1,
        units_s0: 1,
        units_s1: 1,
        delta_units: 0,
        delta_fte: 0,
      },
      by_business_unit: [],
    }
    api(BOTH, {
      'GET /requests/7': () =>
        json({
          id: 7,
          number: 'УК-ЧС-2026-001',
          request_date: '2026-09-29',
          initiator: 'HR',
          basis: '',
          object_name: 'Дом на Садовой',
          object_type: 'Дом',
          params: {},
          milestones: {},
          special_conditions: '',
          copied_from_id: null,
          warnings: [],
        }),
      'GET /requests/7/versions': () => json([version]),
      'GET /versions/12/results?group_by=position': () => json([]),
    })
    renderApp('/mc/requests/7/result')
    expect(await screen.findByRole('heading', { name: 'Дом на Садовой' })).toBeInTheDocument()
    for (const name of ['Пересчитать', 'Скопировать запрос', 'Выгрузить документы'])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })
})
