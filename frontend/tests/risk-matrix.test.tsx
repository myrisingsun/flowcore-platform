import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import type { RiskCard, RiskList } from '../src/api/riskMatrix'
import {
  CATEGORIES,
  checklistItemFixture,
  dict,
  hintsFixture,
  LEGAL_ENTITIES,
  journalFixture,
  meetingDetailFixture,
  meetingFixture,
  ORIGINS,
  recordFixture,
  riskCardFixture,
  riskListFixture,
  SOURCES,
  STATUSES,
} from './fixtures/riskMatrix'
import { contourOf, json, problem, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const ADMIN_MC = testUser('admin', ['developer', 'mc'])

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>

/** Сервер API в памяти: ключ — «МЕТОД /путь» без /api/v1 и без строки запроса. */
function server(extra: Record<string, Handler> = {}, user = ADMIN_MC) {
  const routes: Record<string, Handler> = {
    'GET /auth/me': () => json(user),
    'GET /requests': () => json({ items: [], total: 0 }),
    'GET /risk/dictionaries/sources': () => json(SOURCES),
    'GET /risk/dictionaries/categories': () => json(CATEGORIES),
    'GET /risk/dictionaries/origins': () => json(ORIGINS),
    'GET /risk/dictionaries/risk_statuses': () => json(STATUSES),
    'GET /risk/committee/records': () => json([recordFixture()]),
    'GET /risk/committee/meetings': () => json([meetingFixture()]),
    'GET /risk/legal-entities': () => json(LEGAL_ENTITIES),
    'GET /risk/assessment-hints': (url) => {
      const level = url.searchParams.get('level')
      const probability = url.searchParams.get('probability')
      return json(hintsFixture(level && probability ? `${probability}${level}` : null))
    },
    'GET /risk/risks': (url) => json(listFor(url)),
    ...extra,
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const key = `${init?.method ?? 'GET'} ${url.pathname.replace('/api/v1', '')}`
    const handler = routes[key]
    if (!handler) throw new Error(`Нет обработчика для ${key}`)
    return handler(url, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Реестр с фильтром по зоне и сортировкой по баллу — как сервер. */
function listFor(url: URL): RiskList {
  const zones = url.searchParams.getAll('zone')
  const list = riskListFixture(
    6,
    (row) => !zones.length || zones.includes(row.current?.zone_code ?? ''),
  )
  const sort = url.searchParams.get('sort') ?? 'code'
  if (sort.endsWith('score')) {
    const dir = sort.startsWith('-') ? -1 : 1
    list.items.sort((a, b) => dir * ((a.current?.score ?? 0) - (b.current?.score ?? 0)))
  }
  return list
}

const requests = (fetchMock: ReturnType<typeof server>, method: string, path: string) =>
  fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(String(input), 'http://localhost')
      return url.pathname === `/api/v1${path}` && (init?.method ?? 'GET') === method
    })
    .map(([input, init]) => ({
      url: new URL(String(input), 'http://localhost'),
      init,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }))

const location = { current: '' }
function LocationProbe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    location.current = pathname + search
  }, [pathname, search])
  return null
}

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

const registry = () => screen.findByRole('table', { name: 'Реестр рисков' })
const codesIn = (table: HTMLElement) =>
  within(table)
    .getAllByRole('link')
    .map((link) => link.textContent)

const RISK_MENU = [
  'Реестр рисков',
  'Комитет',
  'Чек-лист',
  'Правила грейдов',
  'Флаги качества',
  'Вопросы калибровки',
]

describe('меню и доступ', () => {
  it('admin в контуре УК видит пункты матрицы в разделе «Риски»', async () => {
    server()
    renderAt('/mc/requests')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    for (const name of RISK_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Реестр рисков' })).toHaveAttribute(
      'href',
      '/mc/risks',
    )
    expect(within(nav).getByRole('link', { name: 'Комитет' })).toHaveAttribute(
      'href',
      '/mc/committee',
    )
  })

  it('гость в контуре УК: пункты есть, реестр без создания и отметок строк (ADR-22)', async () => {
    const fetchMock = server({}, testUser({ developer: 'admin', mc: 'viewer' }))
    renderAt('/mc/risks')
    const table = await registry()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    for (const name of RISK_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(codesIn(table).length).toBeGreaterThan(0)
    expect(within(table).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Создать риск' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить в Excel' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('гость: карточка риска только для чтения — поля заблокированы, действий нет', async () => {
    const fetchMock = server(
      {
        'GET /risk/risks/R-01': () => json(riskCardFixture()),
        'GET /risk/risks/R-01/journal': () => json(journalFixture()),
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    renderAt('/mc/risks/R-01')
    const form = await screen.findByRole('form', { name: 'Описание' })
    expect(await within(form).findByLabelText('Название')).toBeDisabled()
    expect(within(form).queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
    for (const name of ['Сменить статус', 'Удалить риск'])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Паспорт (DOCX)' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Оценка и история' }))
    const current = await screen.findByRole('region', { name: 'Текущая и целевая оценка' })
    expect(within(current).getByText('B4 · Оранжевая')).toBeInTheDocument()
    expect(within(current).queryByRole('button', { name: 'Переоценить' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('гость: комитет и заседание без создания, снимков и правки записей', async () => {
    server(
      {
        'GET /risk/snapshots': () => json([]),
        'GET /risk/committee/meetings/1': () => json(meetingDetailFixture()),
        'GET /risk/snapshots/1': () => json({ ...snapshotStub(), id: 1 }),
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    renderAt('/mc/committee')
    const link = await screen.findByRole('link', { name: '03.09.2026' })
    expect(screen.queryByRole('button', { name: 'Новое заседание' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сделать снимок' })).not.toBeInTheDocument()
    await userEvent.click(link)
    const records = await screen.findByRole('region', { name: 'Записи комитета' })
    expect(await within(records).findByText('K-001')).toBeInTheDocument()
    for (const name of ['Добавить запись', 'Изменить'])
      expect(within(records).queryByRole('button', { name })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Удалить заседание' })).not.toBeInTheDocument()
    const meeting = screen.getByRole('form', { name: 'Данные заседания' })
    expect(within(meeting).getByLabelText('Дата заседания')).toBeDisabled()
    expect(within(meeting).queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
  })

  it('в контуре Застройщика — те же пункты и раздел, запросы с X-Contour: developer', async () => {
    const fetchMock = server()
    renderAt('/developer/committee')
    expect(await screen.findByRole('link', { name: '03.09.2026' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/developer\/committee/),
    )
    expect(screen.queryByText('Модуль рисков недоступен в этом контуре')).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    for (const name of RISK_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Комитет' })).toHaveAttribute(
      'href',
      '/developer/committee',
    )
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/risk/'))
    expect(calls.length).toBeGreaterThan(0)
    expect(new Set(calls.map(([, init]) => contourOf(init)))).toEqual(new Set(['developer']))
  })

  it('переключение УК → Застройщик на реестре рисков остаётся в реестре', async () => {
    server()
    renderAt('/mc/risks')
    await registry()
    await userEvent.click(screen.getByRole('tab', { name: 'Застройщик' }))
    await waitFor(() => expect(location.current).toBe('/developer/risks'))
    expect(await registry()).toBeInTheDocument()
  })
})

describe('реестр рисков', () => {
  it('поля v3, приоритет и зона чипом, счётчик; запросы с X-Contour: mc', async () => {
    const fetchMock = server()
    renderAt('/mc/risks')
    const table = await registry()
    expect(codesIn(table)).toEqual(['R-01', 'R-02', 'R-03', 'R-04', 'R-05', 'R-06'])
    expect(screen.getByText('Найдено рисков: 6')).toBeInTheDocument()
    const r01 = within(table).getByRole('link', { name: 'R-01' }).closest('tr') as HTMLElement
    expect(within(r01).getByText('B4 · Оранжевая')).toBeInTheDocument()
    expect(within(r01).getByText('Генеральный директор')).toBeInTheDocument()
    expect(within(table).getByRole('link', { name: 'R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01',
    )
    const [first] = requests(fetchMock, 'GET', '/risk/risks')
    expect(first.url.searchParams.get('sort')).toBe('code')
    expect(contourOf(first.init)).toBe('mc')
  })

  it('фильтр «Оранжевая» → запрос zone=orange и параметр в адресе; ссылка восстанавливает фильтр', async () => {
    const fetchMock = server()
    const view = renderAt('/mc/risks')
    await registry()
    const zones = screen.getByRole('group', { name: 'Зона' })
    await userEvent.click(within(zones).getByRole('button', { name: 'Оранжевая' }))

    await waitFor(() => expect(screen.getByText('Найдено рисков: 2')).toBeInTheDocument())
    expect(codesIn(await registry())).toEqual(['R-01', 'R-04'])
    const last = requests(fetchMock, 'GET', '/risk/risks').at(-1)
    expect(last?.url.searchParams.getAll('zone')).toEqual(['orange'])
    expect(location.current).toBe('/mc/risks?zone=orange')
    expect(within(zones).getByRole('button', { name: 'Оранжевая' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // ссылкой можно поделиться: тот же адрес открывает то же представление
    view.unmount()
    const again = server()
    renderAt('/mc/risks?zone=orange')
    await waitFor(() => expect(screen.getByText('Найдено рисков: 2')).toBeInTheDocument())
    expect(requests(again, 'GET', '/risk/risks')[0].url.searchParams.getAll('zone')).toEqual([
      'orange',
    ])
    expect(
      within(screen.getByRole('group', { name: 'Зона' })).getByRole('button', {
        name: 'Оранжевая',
      }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('сортировка по клику на заголовок: по возрастанию, затем по убыванию; в адресе', async () => {
    const fetchMock = server()
    renderAt('/mc/risks')
    const table = await registry()
    await userEvent.click(within(table).getByRole('button', { name: 'Балл' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?sort=score'))
    await waitFor(() =>
      expect(requests(fetchMock, 'GET', '/risk/risks').at(-1)?.url.searchParams.get('sort')).toBe(
        'score',
      ),
    )
    expect(within(table).getByRole('button', { name: 'Балл' }).closest('th')).toHaveAttribute(
      'aria-sort',
      'ascending',
    )

    await userEvent.click(within(table).getByRole('button', { name: 'Балл' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?sort=-score'))
    await waitFor(() => expect(codesIn(table)[0]).toBe('R-01'))
    expect(requests(fetchMock, 'GET', '/risk/risks').at(-1)?.url.searchParams.get('sort')).toBe(
      '-score',
    )
    expect(within(table).getByRole('button', { name: 'Балл' }).closest('th')).toHaveAttribute(
      'aria-sort',
      'descending',
    )
  })

  it('создание риска: обоснование обязательно, код/балл/зона на лету, затем карточка', async () => {
    const created = riskCardFixture({ code: 'R-52', name: 'Новый риск' })
    const fetchMock = server({
      'POST /risk/risks': () => json(created, 201),
      'GET /risk/risks/R-52': () => json(created),
    })
    renderAt('/mc/risks')
    await registry()
    await userEvent.click(screen.getByRole('button', { name: 'Создать риск' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новый риск' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать риск' }))
    expect(await within(dialog).findByText('Выберите источник')).toBeInTheDocument()
    expect(within(dialog).getByText('Укажите владельца — должность или орган')).toBeInTheDocument()
    expect(within(dialog).getByText('Укажите обоснование оценки')).toBeInTheDocument()

    await userEvent.selectOptions(within(dialog).getByLabelText('Источник'), 'Эксплуатация')
    await userEvent.selectOptions(within(dialog).getByLabelText('Категория'), 'Операционный')
    await userEvent.type(within(dialog).getByLabelText('Название'), 'Новый риск')
    await userEvent.type(within(dialog).getByLabelText('Владелец (должность)'), 'Главный инженер')
    await userEvent.click(within(dialog).getByLabelText('Операционные'))
    await userEvent.selectOptions(within(dialog).getByLabelText('Уровень последствий'), '4')
    expect(within(dialog).getByText('Операционные: Критерий ОПЕР-4')).toBeInTheDocument()
    await userEvent.selectOptions(within(dialog).getByLabelText('Вероятность'), 'B')
    expect(within(dialog).getByText('Определение B')).toBeInTheDocument()
    const result = within(dialog).getByRole('status', { name: 'Результат оценки' })
    expect(await within(result).findByText('B4 · Оранжевая')).toBeInTheDocument()
    expect(within(result).getByText('балл 8')).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать риск' }))
    expect(within(dialog).getByText('Укажите обоснование оценки')).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/risks')).toHaveLength(0)

    await userEvent.type(within(dialog).getByLabelText('Обоснование'), 'Инциденты за год')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать риск' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks/R-52'))
    expect(requests(fetchMock, 'POST', '/risk/risks')[0].body).toEqual({
      source_id: 1,
      category_id: 11,
      name: 'Новый риск',
      owner_text: 'Главный инженер',
      scenario: null,
      assessment: {
        consequence_types: ['ОПЕР'],
        level: 4,
        probability_code: 'B',
        justification: 'Инциденты за год',
      },
    })
    expect(await screen.findByText('Риск R-52 создан')).toBeInTheDocument()
  })

  it('массовая смена владельца: выбранные риски одним запросом; ошибки 422 — по кодам', async () => {
    let attempt = 0
    const fetchMock = server({
      'POST /risk/risks/bulk': () => {
        attempt += 1
        if (attempt === 1)
          return new Response(
            JSON.stringify({
              status: 422,
              detail: 'Операция не выполнена: R-02: Риск R-02 удалён',
              errors: [{ code: 'R-02', message: 'Риск R-02 удалён — изменения недоступны' }],
            }),
            { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
          )
        return json({ risks: 2, changed: 2, journal_entries: 2 })
      },
    })
    renderAt('/mc/risks')
    const table = await registry()
    await userEvent.click(within(table).getByLabelText('Выбрать R-01'))
    await userEvent.click(within(table).getByLabelText('Выбрать R-02'))
    const bar = screen.getByRole('region', { name: 'Массовые операции' })
    expect(within(bar).getByText('Выбрано: 2')).toBeInTheDocument()
    await userEvent.click(within(bar).getByRole('button', { name: 'Сменить владельца' }))

    const dialog = await screen.findByRole('dialog', { name: 'Смена владельца: выбрано 2' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Применить' }))
    expect(await within(dialog).findByText('Укажите владельца')).toBeInTheDocument()
    await userEvent.type(
      within(dialog).getByLabelText('Новый владелец (должность)'),
      'Финансовый директор',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Применить' }))
    const errors = await within(dialog).findByRole('list', { name: 'Ошибки по рискам' })
    expect(
      within(errors).getByText('R-02: Риск R-02 удалён — изменения недоступны'),
    ).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Применить' }))
    expect(
      await screen.findByText('Изменено рисков: 2 из 2, записей журнала: 2'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Массовые операции' })).not.toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/risks/bulk')[1].body).toEqual({
      codes: ['R-01', 'R-02'],
      owner_text: 'Финансовый директор',
    })
  })
})

describe('карточка риска', () => {
  const cardServer = (card: RiskCard = riskCardFixture(), extra: Record<string, Handler> = {}) =>
    server({
      'GET /risk/risks/R-01': () => json(card),
      'GET /risk/risks/R-01/journal': () => json(journalFixture()),
      ...extra,
    })

  it('оценка и история: текущая → целевая, записи с версиями методологии и каналом', async () => {
    cardServer()
    renderAt('/mc/risks/R-01?tab=assessment')
    const current = await screen.findByRole('region', { name: 'Текущая и целевая оценка' })
    expect(within(current).getByText('B4 · Оранжевая')).toBeInTheDocument()
    expect(within(current).getByText('A3 · Жёлтая')).toBeInTheDocument()
    expect(within(current).getByText('до 31.12.2026')).toBeInTheDocument()
    expect(within(current).getByText(/по методологии версии 1\.0/)).toBeInTheDocument()

    const history = screen.getByRole('region', { name: 'История оценок' })
    const rows = within(history).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('1.1')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Пересчёт')).toBeInTheDocument()
    expect(within(rows[1]).getByText('1.0')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Книга v3')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Оценка из книги v3')).toBeInTheDocument()
  })

  it('переоценка — та же форма с подсказками, обоснование обязательно; новая запись истории', async () => {
    const fetchMock = cardServer(riskCardFixture(), {
      'POST /risk/risks/R-01/assessments': () =>
        json({ ...riskCardFixture().history[0], id: 3, channel: 'ui', priority_code: 'B3' }, 201),
    })
    renderAt('/mc/risks/R-01?tab=assessment')
    await userEvent.click(await screen.findByRole('button', { name: 'Переоценить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Переоценка R-01' })
    // текущие значения подставлены
    expect(await within(dialog).findByLabelText('Операционные')).toBeChecked()
    expect(within(dialog).getByLabelText('Уровень последствий')).toHaveValue('4')
    await userEvent.selectOptions(within(dialog).getByLabelText('Уровень последствий'), '3')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить оценку' }))
    expect(await within(dialog).findByText('Укажите обоснование оценки')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Обоснование'), 'Мероприятия выполнены')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить оценку' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(requests(fetchMock, 'POST', '/risk/risks/R-01/assessments')[0].body).toEqual({
      consequence_types: ['ОПЕР', 'ФИН'],
      level: 3,
      probability_code: 'B',
      justification: 'Мероприятия выполнены',
    })
  })

  it('«Принят» оранжевого риска без решения комитета — ошибка, запрос не уходит; 422 — текстом', async () => {
    const fetchMock = cardServer(riskCardFixture(), {
      'PATCH /risk/risks/R-01': () =>
        problem(422, 'Запись комитета K-001 относится к другому риску'),
    })
    renderAt('/mc/risks/R-01')
    await userEvent.click(await screen.findByRole('button', { name: 'Сменить статус' }))
    const dialog = await screen.findByRole('dialog', { name: 'Статус риска R-01' })
    await userEvent.selectOptions(within(dialog).getByLabelText('Статус'), 'Принят')
    expect(
      within(dialog).getByText('Риск вне зелёной зоны принимается только по решению комитета.'),
    ).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(dialog).findByText(
        'Для статуса «Принят» вне зелёной зоны укажите решение комитета — запись K-NNN или заседание',
      ),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')).toHaveLength(0)

    await userEvent.selectOptions(within(dialog).getByLabelText('Решение комитета'), 'record:K-001')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(dialog).findByText('Запись комитета K-001 относится к другому риску'),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')[0].body).toEqual({
      status_id: 33,
      status_reason: null,
      decision_record_code: 'K-001',
    })
  })

  it('«Закрыт» требует причины', async () => {
    const fetchMock = cardServer()
    renderAt('/mc/risks/R-01')
    await userEvent.click(await screen.findByRole('button', { name: 'Сменить статус' }))
    const dialog = await screen.findByRole('dialog', { name: 'Статус риска R-01' })
    await userEvent.selectOptions(within(dialog).getByLabelText('Статус'), 'Закрыт')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(dialog).findByText('Для статуса «Закрыт» укажите причину закрытия'),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')).toHaveLength(0)
  })

  it('вкладки: флаги, связи с чек-листом и правилами, журнал; удаление — с причиной', async () => {
    const fetchMock = cardServer(riskCardFixture(), {
      'DELETE /risk/risks/R-01': () => new Response(null, { status: 204 }),
    })
    renderAt('/mc/risks/R-01?tab=flags')
    expect(await screen.findByText('[уточнить владельца]')).toBeInTheDocument()
    expect(screen.getByText('Флаги: 1')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Чек-лист и грейды' }))
    expect(screen.getByText('Нет пломб')).toBeInTheDocument()
    expect(screen.getByText('Замечание')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Журнал' }))
    expect(await screen.findByText('Финансовый директор')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Удалить риск' }))
    const dialog = await screen.findByRole('dialog', { name: 'Удалить риск R-01?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    expect(await within(dialog).findByText('Укажите причину удаления')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Причина удаления'), 'Дубль R-02')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks'))
    expect(requests(fetchMock, 'DELETE', '/risk/risks/R-01')[0].body).toEqual({
      reason: 'Дубль R-02',
    })
  })
})

describe('комитет', () => {
  it('создание заседания: дата обязательна, участники — без ФИО; снимок фиксируется', async () => {
    const created = meetingDetailFixture({
      id: 2,
      meeting_date: '2026-10-20',
      protocol_ref: 'Протокол № 2',
      items: [],
      records: 0,
      snapshot_id: 2,
      snapshot_date: '2026-10-20',
    })
    const fetchMock = server({
      'GET /risk/snapshots': () => json([]),
      'POST /risk/committee/meetings': () => json(created, 201),
      'GET /risk/committee/meetings/2': () => json(created),
      'GET /risk/snapshots/2': () =>
        json({
          id: 2,
          snapshot_date: '2026-10-20',
          kind: 'committee',
          version_id: 1,
          version_number: '1.0',
          created_at: '2026-10-20T09:00:00Z',
          created_by: 'admin',
          meeting_id: 2,
          risks: 51,
          zones: { green: 2, yellow: 33, orange: 16, red: 0, none: 0 },
          items: [],
        }),
    })
    renderAt('/mc/committee')
    expect(await screen.findByRole('link', { name: '03.09.2026' })).toHaveAttribute(
      'href',
      '/mc/committee/1',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Новое заседание' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новое заседание комитета' })
    expect(within(dialog).getByText('Должности и органы, без ФИО')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    expect(await within(dialog).findByText('Укажите дату заседания')).toBeInTheDocument()

    await userEvent.type(within(dialog).getByLabelText('Дата заседания'), '2026-10-20')
    await userEvent.type(within(dialog).getByLabelText('Протокол'), 'Протокол № 2')
    await userEvent.type(within(dialog).getByLabelText('Участники'), 'Генеральный директор')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    await waitFor(() => expect(location.current).toBe('/mc/committee/2'))
    expect(requests(fetchMock, 'POST', '/risk/committee/meetings')[0].body).toEqual({
      meeting_date: '2026-10-20',
      protocol_ref: 'Протокол № 2',
      participants: 'Генеральный директор',
    })
    expect(
      await screen.findByText(/рисков 51: зелёных 2, жёлтых 33, оранжевых 16, красных 0/),
    ).toBeInTheDocument()
  })

  it('запись K-NNN: приоритет риска; создание записи с риском и юрлицом', async () => {
    const fetchMock = server({
      'GET /risk/committee/meetings/1': () => json(meetingDetailFixture()),
      'GET /risk/snapshots/1': () => json({ ...snapshotStub(), id: 1 }),
      'POST /risk/committee/records': () =>
        json(recordFixture({ id: 8, code: 'K-008', risk_code: 'R-04' }), 201),
    })
    renderAt('/mc/committee/1')
    const records = await screen.findByRole('region', { name: 'Записи комитета' })
    const k001 = (await within(records).findByText('K-001')).closest('tr') as HTMLElement
    expect(within(k001).getByRole('link', { name: 'R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01',
    )
    expect(within(k001).getAllByText('B4 · Оранжевая')).toHaveLength(2)

    await userEvent.click(within(records).getByRole('button', { name: 'Добавить запись' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новая запись комитета' })
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Сохранить' }))
    expect(await within(dialog).findByText('Выберите риск')).toBeInTheDocument()
    await userEvent.selectOptions(within(dialog).getByLabelText('Риск'), 'R-04')
    await userEvent.selectOptions(within(dialog).getByLabelText('Юрлицо'), 'ООО «Синт-Объект-1»')
    await userEvent.type(within(dialog).getByLabelText('Событие'), 'Протечка кровли')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Запись K-008 сохранена, приоритет B4')).toBeInTheDocument()
    const [created] = requests(fetchMock, 'POST', '/risk/committee/records')
    expect(created.body).toMatchObject({
      meeting_id: 1,
      risk_code: 'R-04',
      legal_entity_id: 5,
      event: 'Протечка кровли',
      plan_text: null,
    })
  })
})

describe('доработки: юрлица, мультивыбор, правка чек-листа', () => {
  it('фильтр «Юрлицо» — из GET /risk/legal-entities, только действующие; мультивыбор → повторяющийся параметр', async () => {
    const fetchMock = server()
    renderAt('/mc/risks')
    await registry()
    await userEvent.click(screen.getByRole('button', { name: /^Юрлицо/ }))
    const panel = screen.getByRole('group', { name: 'Юрлицо' })
    expect(
      within(panel)
        .getAllByRole('checkbox')
        .map((box) => box.parentElement?.textContent),
    ).toEqual(['ООО «Синт-Управляющая компания»', 'ООО «Синт-Объект-1»', 'ООО «Синт-Объект-2»'])
    await userEvent.click(within(panel).getByLabelText('ООО «Синт-Объект-1»'))
    await userEvent.click(within(panel).getByLabelText('ООО «Синт-Объект-2»'))
    await waitFor(() =>
      expect(location.current).toBe('/mc/risks?legal_entity_id=5&legal_entity_id=6'),
    )
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/risks')
          .at(-1)
          ?.url.searchParams.getAll('legal_entity_id'),
      ).toEqual(['5', '6']),
    )
    expect(screen.getByRole('button', { name: /^Юрлицо Выбрано: 2/ })).toBeInTheDocument()
    expect(requests(fetchMock, 'GET', '/risk/legal-entities')[0].init).toBeDefined()
  })

  it('мультивыбор источника и статуса: «или» внутри фильтра, адрес восстанавливает отметки', async () => {
    const fetchMock = server({
      'GET /risk/dictionaries/sources': () => json([...SOURCES, dict(3, 'Надзор')]),
    })
    renderAt('/mc/risks?status_id=32')
    await registry()
    const filters = screen.getByRole('search', { name: 'Фильтры реестра' })
    expect(within(filters).getByRole('button', { name: /^Статус В работе/ })).toBeInTheDocument()
    await userEvent.click(within(filters).getByRole('button', { name: /^Источник/ }))
    const panel = screen.getByRole('group', { name: 'Источник' })
    await userEvent.click(within(panel).getByLabelText('Эксплуатация'))
    await userEvent.click(within(panel).getByLabelText('Надзор'))
    await waitFor(() =>
      expect(location.current).toBe('/mc/risks?status_id=32&source_id=1&source_id=3'),
    )
    await waitFor(() => {
      const last = requests(fetchMock, 'GET', '/risk/risks').at(-1)
      expect(last?.url.searchParams.getAll('source_id')).toEqual(['1', '3'])
      expect(last?.url.searchParams.getAll('status_id')).toEqual(['32'])
    })
    await userEvent.click(within(panel).getByRole('button', { name: 'Сбросить' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?status_id=32'))
  })

  it('массовая применимость к юрлицам: список из справочника юрлиц', async () => {
    const fetchMock = server({
      'POST /risk/risks/bulk': () => json({ risks: 1, changed: 1, journal_entries: 1 }),
    })
    renderAt('/mc/risks')
    const table = await registry()
    await userEvent.click(within(table).getByLabelText('Выбрать R-03'))
    await userEvent.click(screen.getByRole('button', { name: 'Применимость к юрлицам' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Применимость к юрлицам: выбрано 1',
    })
    await userEvent.click(await within(dialog).findByLabelText('ООО «Синт-Объект-2»'))
    expect(within(dialog).queryByLabelText('ООО «Синт-Объект-архив»')).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/risks/bulk')).toHaveLength(1))
    expect(requests(fetchMock, 'POST', '/risk/risks/bulk')[0].body).toEqual({
      codes: ['R-03'],
      legal_entity_ids: [6],
    })
  })

  it('чек-лист: правка текстов позиции — лимиты и обязательное нарушение, уходят только изменения', async () => {
    const item = checklistItemFixture()
    const fetchMock = server({
      'GET /risk/checklist': () => json([item]),
      'GET /risk/dictionaries/checklist_areas': () => json([dict(41, 'Безопасность')]),
      'GET /risk/dictionaries/checklist_categories': () => json([dict(51, 'Техническая')]),
      'PATCH /risk/checklist/1': () => json({ ...item, norm_term: '4 ч' }),
    })
    renderAt('/mc/checklist')
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить позицию 1' }))
    const dialog = await screen.findByRole('dialog', { name: 'Позиция чек-листа № 1' })
    expect(await within(dialog).findByLabelText('Область')).toHaveValue('41')
    const violation = within(dialog).getByLabelText('Нарушение')
    await userEvent.clear(violation)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await within(dialog).findByText('Укажите нарушение')).toBeInTheDocument()
    await userEvent.type(violation, 'Нет пломб на щитах')
    const note = within(dialog).getByLabelText('Примечание об актуализации')
    await userEvent.click(note)
    await userEvent.paste('я'.repeat(5001))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await within(dialog).findByText('Не длиннее 5 000 символов')).toBeInTheDocument()
    await userEvent.clear(note)
    const norm = within(dialog).getByLabelText('Нормо-срок')
    await userEvent.clear(norm)
    await userEvent.type(norm, '4 ч')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Позиция № 1 сохранена')).toBeInTheDocument()
    expect(requests(fetchMock, 'PATCH', '/risk/checklist/1')).toHaveLength(1)
    expect(requests(fetchMock, 'PATCH', '/risk/checklist/1')[0].body).toEqual({ norm_term: '4 ч' })
  })
})

describe('ревью: ПДн в адресе, правка K-NNN, снимки, массовые операции', () => {
  it('поиск и «Владелец содержит» уходят в запрос, но не в адрес страницы', async () => {
    const fetchMock = server()
    renderAt('/mc/risks?zone=orange')
    await registry()
    await userEvent.type(screen.getByLabelText('Поиск по тексту'), 'пломб')
    await userEvent.type(screen.getByLabelText('Владелец содержит'), 'директор')
    await waitFor(() => {
      const last = requests(fetchMock, 'GET', '/risk/risks').at(-1)
      expect(last?.url.searchParams.get('q')).toBe('пломб')
      expect(last?.url.searchParams.get('owner')).toBe('директор')
      expect(last?.url.searchParams.getAll('zone')).toEqual(['orange'])
    })
    expect(location.current).toBe('/mc/risks?zone=orange')
    expect(decodeURIComponent(location.current)).not.toMatch(/пломб|директор/)
  })

  it('старая ссылка с текстом (?q=) — текст убирается из адреса и в поиск не попадает', async () => {
    const fetchMock = server()
    renderAt('/mc/risks?q=%D0%BF%D0%BB%D0%BE%D0%BC%D0%B1&zone=orange')
    await registry()
    await waitFor(() => expect(location.current).toBe('/mc/risks?zone=orange'))
    expect(
      requests(fetchMock, 'GET', '/risk/risks').every((r) => !r.url.searchParams.has('q')),
    ).toBe(true)
  })

  it('чек-лист: поиск — в запросе, не в адресе; грейд — в адресе', async () => {
    const fetchMock = server({
      'GET /risk/checklist': () => json([checklistItemFixture()]),
      'GET /risk/dictionaries/checklist_areas': () => json([dict(41, 'Безопасность')]),
      'GET /risk/dictionaries/checklist_categories': () => json([dict(51, 'Техническая')]),
    })
    renderAt('/mc/checklist')
    await screen.findByText('Нет пломб на щитах')
    await userEvent.type(screen.getByLabelText('Поиск'), 'щит')
    await userEvent.selectOptions(screen.getByLabelText('Грейд', { selector: 'select' }), 'A')
    await waitFor(() => {
      const last = requests(fetchMock, 'GET', '/risk/checklist').at(-1)
      expect(last?.url.searchParams.get('q')).toBe('щит')
      expect(last?.url.searchParams.get('grade')).toBe('A')
    })
    expect(location.current).toBe('/mc/checklist?grade=A')
  })

  it('правка K-NNN: уходят только изменённые поля, risk_code без смены риска не отправляется', async () => {
    const fetchMock = server({
      'GET /risk/committee/meetings/1': () => json(meetingDetailFixture()),
      'GET /risk/snapshots/1': () => json(snapshotStub()),
      'PATCH /risk/committee/records/K-001': () =>
        json(recordFixture({ event: 'Срыв пломб на щитах' })),
    })
    renderAt('/mc/committee/1')
    const records = await screen.findByRole('region', { name: 'Записи комитета' })
    const k001 = (await within(records).findByText('K-001')).closest('tr') as HTMLElement
    await userEvent.click(within(k001).getByRole('button', { name: 'Изменить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Запись K-001' })
    const event = await within(dialog).findByLabelText('Событие')
    await userEvent.type(event, ' на щитах')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', '/risk/committee/records/K-001')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'PATCH', '/risk/committee/records/K-001')[0].body).toEqual({
      event: 'Срыв пломб на щитах',
    })
  })

  it('ручной снимок: вид manual, дата не позже сегодняшней', async () => {
    const pad = (n: number) => String(n).padStart(2, '0')
    const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const today = iso(new Date())
    const tomorrow = iso(new Date(Date.now() + 86_400_000))
    const fetchMock = server({
      'GET /risk/snapshots': () => json([]),
      'POST /risk/snapshots': () =>
        json({ ...snapshotStub(), kind: 'manual', snapshot_date: today }, 201),
    })
    renderAt('/mc/committee')
    await userEvent.click(await screen.findByRole('button', { name: 'Сделать снимок' }))
    const dialog = await screen.findByRole('dialog', { name: 'Ручной снимок матрицы' })
    const date = within(dialog).getByLabelText('Дата снимка')
    expect(date).toHaveValue(today)
    await userEvent.clear(date)
    await userEvent.type(date, tomorrow)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сделать снимок' }))
    expect(
      await within(dialog).findByText('Дата снимка — не позже сегодняшней'),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/snapshots')).toHaveLength(0)
    await userEvent.clear(date)
    await userEvent.type(date, today)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сделать снимок' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/snapshots')).toHaveLength(1))
    expect(requests(fetchMock, 'POST', '/risk/snapshots')[0].body).toEqual({
      kind: 'manual',
      snapshot_date: today,
    })
  })

  it('массовый «Принят»: для нескольких рисков — только заседание; для одного — и запись K-NNN', async () => {
    const fetchMock = server({
      'POST /risk/risks/bulk': () => json({ risks: 2, changed: 2, journal_entries: 2 }),
    })
    renderAt('/mc/risks')
    const table = await registry()
    await userEvent.click(within(table).getByLabelText('Выбрать R-01'))
    await userEvent.click(within(table).getByLabelText('Выбрать R-04'))
    await userEvent.click(screen.getByRole('button', { name: 'Сменить статус' }))
    let dialog = await screen.findByRole('dialog', { name: 'Смена статуса: выбрано 2' })
    await userEvent.selectOptions(await within(dialog).findByLabelText('Статус'), 'Принят')
    expect(within(dialog).getByText(/решение — только заседание/)).toBeInTheDocument()
    const decision = within(dialog).getByLabelText('Решение комитета (заседание)')
    expect(within(decision).queryByRole('option', { name: /^Запись/ })).not.toBeInTheDocument()
    await userEvent.selectOptions(decision, 'meeting:1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/risks/bulk')).toHaveLength(1))
    expect(requests(fetchMock, 'POST', '/risk/risks/bulk')[0].body).toEqual({
      codes: ['R-01', 'R-04'],
      status_id: 33,
      status_reason: null,
      decision_meeting_id: 1,
    })

    await userEvent.click(within(table).getByLabelText('Выбрать R-01'))
    await userEvent.click(screen.getByRole('button', { name: 'Сменить статус' }))
    dialog = await screen.findByRole('dialog', { name: 'Смена статуса: выбрано 1' })
    await userEvent.selectOptions(await within(dialog).findByLabelText('Статус'), 'Принят')
    expect(within(dialog).queryByText(/решение — только заседание/)).not.toBeInTheDocument()
    expect(
      await within(dialog).findByRole('option', { name: 'Запись K-001 · Срыв пломб' }),
    ).toBeInTheDocument()
  })

  it('массовая операция — не больше 200 рисков: кнопки неактивны с подсказкой', async () => {
    server({ 'GET /risk/risks': () => json(riskListFixture(201)) })
    renderAt('/mc/risks')
    const table = await registry()
    await userEvent.click(within(table).getByLabelText('Выбрать все'))
    const bar = screen.getByRole('region', { name: 'Массовые операции' })
    expect(within(bar).getByText('Выбрано: 201')).toBeInTheDocument()
    expect(within(bar).getByText(/не больше 200 рисков/)).toBeInTheDocument()
    for (const name of ['Сменить владельца', 'Сменить статус', 'Применимость к юрлицам'])
      expect(within(bar).getByRole('button', { name })).toBeDisabled()
    await userEvent.click(within(table).getByLabelText('Выбрать R-201'))
    expect(within(bar).getByRole('button', { name: 'Сменить владельца' })).toBeEnabled()
  }, 20_000) // 201 строка реестра в jsdom: под нагрузкой раннера дольше 5 с по умолчанию
})

function snapshotStub() {
  return {
    id: 1,
    snapshot_date: '2026-09-03',
    kind: 'committee' as const,
    version_id: 1,
    version_number: '1.0',
    created_at: '2026-10-01T09:00:00Z',
    created_by: 'admin',
    meeting_id: 1,
    risks: 51,
    zones: { green: 2, yellow: 33, orange: 16, red: 0, none: 0 },
    items: [],
  }
}
