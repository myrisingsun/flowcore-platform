import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import type { RiskActionCard, RiskEvidence } from '../src/api/riskActions'
import {
  actionCardFixture,
  actionListFixture,
  defaultFeed,
  feedFixture,
  monthlyDraftFixture,
  myTasksFixture,
  settingsFixture,
  taskFixture,
  unassignedFixture,
} from './fixtures/riskActions'
import { CHIEF_ENGINEER, GD, MC_TREE } from './fixtures/riskLinking'
import {
  CATEGORIES,
  dict,
  LEGAL_ENTITIES,
  meetingDetailFixture,
  ORIGINS,
  recordFixture,
  riskCardFixture,
  riskListFixture,
  riskRowFixture,
  SOURCES,
  STATUSES,
} from './fixtures/riskMatrix'
import { contourOf, json, problem, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const ADMIN_MC = testUser('admin', ['developer', 'mc'])
const ACTION_TYPES = [dict(61, 'Превентивная'), dict(62, 'Реагирование')]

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
    'GET /risk/dictionaries/action_types': () => json(ACTION_TYPES),
    'GET /risk/legal-entities': () => json(LEGAL_ENTITIES),
    'GET /risk/assessment-hints': () => json({ types: [] }),
    'GET /structure/tree': () => json(MC_TREE),
    'GET /risk/processes': () => json([]),
    'GET /risk/notifications': () => json(feedFixture([])),
    'GET /risk/positions': (url) => {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      return json([GD, CHIEF_ENGINEER].filter((p) => p.name?.toLowerCase().includes(q)))
    },
    'GET /risk/actions/M-0001/journal': () => json([]),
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

const requests = (fetchMock: ReturnType<typeof server>, method: string, path: string) =>
  fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(String(input), 'http://localhost')
      return url.pathname === `/api/v1${path}` && (init?.method ?? 'GET') === method
    })
    .map(([input, init]) => ({
      url: new URL(String(input), 'http://localhost'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }))

/** Минимальный XHR: uploadMultipart шлёт файл через XMLHttpRequest. */
function stubUpload(status: number, body: unknown) {
  const sent: string[] = []
  class FakeXhr {
    status = status
    responseText = JSON.stringify(body)
    upload = { onprogress: null }
    withCredentials = false
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    open(_method: string, url: string) {
      sent.push(url)
    }
    setRequestHeader() {}
    send() {
      setTimeout(() => this.onload?.(), 0)
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return sent
}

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

const rowOf = async (code: string) => (await screen.findByText(code)).closest('tr') as HTMLElement

const ACTION_MENU = ['Реестр исполнения', 'Неназначенные', 'Мои задачи', 'Уведомления']

describe('меню и колокольчик', () => {
  it('admin в контуре УК видит пункты мероприятий и колокольчик', async () => {
    server()
    renderAt('/mc/requests')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    for (const name of ACTION_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Реестр исполнения' })).toHaveAttribute(
      'href',
      '/mc/risk-actions',
    )
    expect(await screen.findByRole('button', { name: 'Уведомления' })).toBeInTheDocument()
  })

  it('колокольчик: уход фокуса из ленты закрывает её', async () => {
    server({
      'GET /risk/notifications': () => json(feedFixture()),
      'GET /risk/my-tasks': () => json(myTasksFixture()),
    })
    renderAt('/mc/my-tasks')
    await userEvent.click(await screen.findByRole('button', { name: /^Уведомления/ }))
    const feed = screen.getByRole('dialog', { name: 'Лента уведомлений' })
    await waitFor(() => expect(feed).toHaveFocus())
    screen.getByRole('link', { name: 'Переоценить R-01' }).focus()
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Лента уведомлений' })).not.toBeInTheDocument(),
    )
  })

  it('гость в контуре УК: пункты и лента рисков для чтения — без отметок «прочитано» (ADR-22)', async () => {
    const fetchMock = server(
      {
        'GET /risk/notifications': () => json(feedFixture(defaultFeed())),
        'GET /risk/actions': () => json(actionListFixture()),
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    renderAt('/mc/risk-actions')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    for (const name of ACTION_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'M-0001' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Создать мероприятие' })).not.toBeInTheDocument()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Уведомления: непрочитанных 2' }),
    )
    const feed = screen.getByRole('dialog', { name: 'Лента уведомлений' })
    expect(within(feed).getByText('Дайджест недели')).toBeInTheDocument()
    // Состояние прочтения уведомлений рисков общее на контур — гость его не меняет
    expect(within(feed).queryByRole('button', { name: 'Прочитать все' })).not.toBeInTheDocument()
    expect(
      within(feed).queryByRole('button', { name: /^Отметить прочитанным/ }),
    ).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('гость: карточка мероприятия только для чтения', async () => {
    const fetchMock = server(
      { 'GET /risk/actions/M-0001': () => json(actionCardFixture({ due_plan: '2026-12-15' })) },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    renderAt('/mc/risk-actions/M-0001')
    const form = await screen.findByRole('form', { name: 'Поля мероприятия' })
    expect(within(form).getByLabelText('Название')).toBeDisabled()
    expect(within(form).queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Сменить статус' })).not.toBeInTheDocument()
    for (const name of [
      'Перенести срок',
      'Удалить мероприятие',
      'Изменить ответственного',
      'Изменить соисполнителей',
      'Изменить юрлица',
    ])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    const evidence = screen.getByRole('region', { name: 'Доказательства' })
    expect(within(evidence).queryByText('Файл-доказательство')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('гость: неназначенные без отметок, мои задачи без закрытия, уведомления без настройки', async () => {
    server(
      {
        'GET /risk/actions/unassigned': () => json(unassignedFixture()),
        'GET /risk/my-tasks': () => json(myTasksFixture()),
        'GET /risk/notifications/settings': () => json(settingsFixture()),
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    const view = renderAt('/mc/risk-unassigned')
    expect(await screen.findByRole('link', { name: 'M-0001' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Выбрать все/ })).not.toBeInTheDocument()
    view.unmount()

    const tasks = renderAt('/mc/my-tasks')
    expect(await screen.findByRole('link', { name: 'Переоценить R-01' })).toBeInTheDocument()
    for (const name of ['Выполнено', 'Отменить'])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    tasks.unmount()

    renderAt('/mc/risk-notifications')
    expect(await screen.findByLabelText('Напоминание за, дней до срока')).toBeDisabled()
    expect(screen.getByLabelText('День еженедельного дайджеста')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сформировать сейчас' })).not.toBeInTheDocument()
  })

  // спринт 29 (R29): колокольчик заданий есть у admin в любом контуре; лента рисков — в обоих
  // контурах (ADR-39), своя у каждого
  it('admin в «Застройщике»: в колокольчике лента рисков контура Застройщика', async () => {
    const fetchMock = server({
      'GET /requests/stats': () => json({}),
      'GET /risk/my-tasks': () => json(myTasksFixture()),
    })
    renderAt('/developer/requests')
    await screen.findByRole('navigation', { name: 'Основное меню' })
    await userEvent.click(await screen.findByRole('button', { name: /Уведомления/ }))
    const feed = screen.getByRole('dialog', { name: 'Лента уведомлений' })
    expect(
      await within(feed).findByRole('region', { name: 'Уведомления по рискам' }),
    ).toBeInTheDocument()
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/risk/'))
    expect(calls.length).toBeGreaterThan(0)
    expect(new Set(calls.map(([, init]) => contourOf(init)))).toEqual(new Set(['developer']))
  })

  it('колокольчик: счётчик, прочтение одного и «Прочитать все»', async () => {
    let items = defaultFeed()
    const fetchMock = server({
      'GET /risk/notifications': () => json(feedFixture(items)),
      'GET /risk/my-tasks': () => json(myTasksFixture()),
      'POST /risk/notifications/1/read': () => {
        items = items.map((i) => (i.id === 1 ? { ...i, read: true } : i))
        return json(items[0])
      },
      'POST /risk/notifications/read-all': () => {
        items = items.map((i) => ({ ...i, read: true }))
        return json({ marked: 1 })
      },
    })
    renderAt('/mc/my-tasks')
    const bell = await screen.findByRole('button', { name: 'Уведомления: непрочитанных 2' })
    expect(bell).toHaveAttribute('aria-haspopup', 'dialog')
    await userEvent.click(bell)
    const feed = screen.getByRole('dialog', { name: 'Лента уведомлений' })
    await waitFor(() => expect(feed).toHaveFocus())
    expect(within(feed).getByText('Дайджест недели')).toBeInTheDocument()
    expect(within(feed).getByRole('link', { name: 'Открыть M-0002' })).toHaveAttribute(
      'href',
      '/mc/risk-actions/M-0002',
    )
    await userEvent.click(
      within(feed).getByRole('button', { name: 'Отметить прочитанным: Срок M-0001 через 7 дней' }),
    )
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/notifications/1/read')).toHaveLength(1),
    )
    expect(
      await screen.findByRole('button', { name: 'Уведомления: непрочитанных 1' }),
    ).toBeInTheDocument()
    await userEvent.click(within(feed).getByRole('button', { name: 'Прочитать все' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/notifications/read-all')).toHaveLength(1),
    )
    const readBell = await screen.findByRole('button', { name: 'Уведомления' })
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Лента уведомлений' })).not.toBeInTheDocument()
    expect(readBell).toHaveFocus()
  })

  it('настройки уведомлений и «Сформировать сейчас»', async () => {
    const fetchMock = server({
      'GET /risk/notifications/settings': () => json(settingsFixture()),
      'PUT /risk/notifications/settings': () =>
        json({ ...settingsFixture(), reminder_days: 10, updated_at: '2026-10-17T09:00:00Z' }),
      'POST /risk/notifications/run': () =>
        json({
          on: '2026-10-17',
          digest: {
            key: '2026-W42',
            created: true,
            overdue: 1,
            due_soon: 2,
            awaiting_confirmation: 1,
          },
          reminders_created: 3,
          reminders: ['M-0001', 'M-0002', 'M-0003'],
        }),
    })
    renderAt('/mc/risk-notifications')
    const days = await screen.findByLabelText('Напоминание за, дней до срока')
    await userEvent.clear(days)
    await userEvent.type(days, '61')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('От 1 до 60 дней')).toBeInTheDocument()
    await userEvent.clear(days)
    await userEvent.type(days, '10')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PUT', '/risk/notifications/settings')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'PUT', '/risk/notifications/settings')[0].body).toEqual({
      reminder_days: 10,
      digest_weekday: 1,
    })
    await userEvent.click(screen.getByRole('button', { name: 'Сформировать сейчас' }))
    expect(await screen.findByText(/напоминаний создано 3/)).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/notifications/run')[0].body).toEqual({
      digest: true,
    })
  })
})

describe('реестр исполнения', () => {
  it('показатели, фильтры — в адресе, поиск — только в запросе', async () => {
    const fetchMock = server({ 'GET /risk/actions': () => json(actionListFixture()) })
    renderAt('/mc/risk-actions')
    const metrics = await screen.findByRole('region', { name: 'Показатели исполнения' })
    expect(within(metrics).getByText('75 %')).toBeInTheDocument()
    expect(within(metrics).getByText('1,5')).toBeInTheDocument()

    const group = screen.getByRole('group', { name: 'Исполнение' })
    await userEvent.click(within(group).getByRole('button', { name: 'Просрочено' }))
    await waitFor(() => expect(location.current).toContain('overdue=true'))
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/actions').at(-1)?.url.searchParams.get('overdue'),
      ).toBe('true'),
    )
    const statuses = screen.getByRole('group', { name: 'Статус' })
    await userEvent.click(within(statuses).getByRole('button', { name: 'В работе' }))
    await waitFor(() => expect(location.current).toContain('status=in_progress'))

    await userEvent.type(screen.getByLabelText('Поиск по коду и названию'), 'регламент')
    await waitFor(() =>
      expect(requests(fetchMock, 'GET', '/risk/actions').at(-1)?.url.searchParams.get('q')).toBe(
        'регламент',
      ),
    )
    expect(location.current).not.toContain('q=')
    const last = requests(fetchMock, 'GET', '/risk/actions').at(-1)!
    expect(last.url.searchParams.getAll('status')).toEqual(['in_progress'])
    expect(last.url.searchParams.get('sort')).toBe('code')
    expect(last.url.searchParams.get('limit')).toBe('500')
    expect(last.url.searchParams.get('offset')).toBe('0')
    expect(location.current).not.toContain('limit=')
    expect(location.current).not.toContain('offset=')
  })

  it('постранично: limit=500&offset=0, «Вперёд» — offset=500 и page=2 в адресе', async () => {
    const fetchMock = server({
      'GET /risk/actions': () => json({ ...actionListFixture(), total: 1200 }),
    })
    renderAt('/mc/risk-actions')
    const pager = await screen.findByRole('navigation', { name: 'Страницы реестра исполнения' })
    const first = requests(fetchMock, 'GET', '/risk/actions')[0].url.searchParams
    expect(first.get('limit')).toBe('500')
    expect(first.get('offset')).toBe('0')
    expect(within(pager).getByText('Страница 1 из 3')).toBeInTheDocument()
    expect(screen.getByText('Найдено мероприятий: 1200')).toBeInTheDocument()
    expect(within(pager).getByRole('button', { name: 'Назад' })).toBeDisabled()

    await userEvent.click(within(pager).getByRole('button', { name: 'Вперёд' }))
    await waitFor(() => expect(location.current).toContain('page=2'))
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/actions').at(-1)?.url.searchParams.get('offset'),
      ).toBe('500'),
    )
    expect(await within(pager).findByText('Страница 2 из 3')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Список мероприятий' })).toHaveFocus()
  })

  it('смена фильтра и сортировки — с первой страницы', async () => {
    const fetchMock = server({
      'GET /risk/actions': () => json({ ...actionListFixture(), total: 1200 }),
    })
    renderAt('/mc/risk-actions?page=3')
    const pager = await screen.findByRole('navigation', { name: 'Страницы реестра исполнения' })
    expect(within(pager).getByText('Страница 3 из 3')).toBeInTheDocument()
    expect(requests(fetchMock, 'GET', '/risk/actions').at(-1)?.url.searchParams.get('offset')).toBe(
      '1000',
    )

    const group = screen.getByRole('group', { name: 'Исполнение' })
    await userEvent.click(within(group).getByRole('button', { name: 'Просрочено' }))
    await waitFor(() => expect(location.current).toContain('overdue=true'))
    expect(location.current).not.toContain('page=')
    await waitFor(() => {
      const last = requests(fetchMock, 'GET', '/risk/actions').at(-1)!.url.searchParams
      expect(last.get('overdue')).toBe('true')
      expect(last.get('offset')).toBe('0')
    })
    expect(await within(pager).findByText('Страница 1 из 3')).toBeInTheDocument()

    await userEvent.click(within(pager).getByRole('button', { name: 'Вперёд' }))
    await waitFor(() => expect(location.current).toContain('page=2'))
    await userEvent.click(screen.getByRole('button', { name: 'Переносы' }))
    await waitFor(() => expect(location.current).toContain('sort=transfers'))
    expect(location.current).not.toContain('page=')
  })

  it('страница за пределами набора — последняя', async () => {
    server({ 'GET /risk/actions': () => json({ ...actionListFixture(), total: 600 }) })
    renderAt('/mc/risk-actions?page=9')
    await waitFor(() => expect(location.current).toContain('page=2'))
    expect(
      await screen.findByRole('navigation', { name: 'Страницы реестра исполнения' }),
    ).toHaveTextContent('Страница 2 из 2')
  })

  it('одна страница — без навигации', async () => {
    server({ 'GET /risk/actions': () => json(actionListFixture()) })
    renderAt('/mc/risk-actions')
    expect(await screen.findByText('Найдено мероприятий: 3')).toBeInTheDocument()
    expect(
      screen.queryByRole('navigation', { name: 'Страницы реестра исполнения' }),
    ).not.toBeInTheDocument()
  })

  it('третий перенос подсвечивается, второй — нет', async () => {
    server({ 'GET /risk/actions': () => json(actionListFixture()) })
    renderAt('/mc/risk-actions')
    const third = await rowOf('M-0003')
    expect(within(third).getByLabelText('Частые переносы: 3')).toBeInTheDocument()
    expect(within(third).getByText('Просрочено: 12 дн.')).toBeInTheDocument()
    const second = await rowOf('M-0002')
    expect(within(second).queryByLabelText(/Частые переносы/)).not.toBeInTheDocument()
    expect(within(second).getByText('2')).toBeInTheDocument()
    expect(within(await rowOf('M-0001')).getByRole('link', { name: 'M-0001' })).toHaveAttribute(
      'href',
      '/mc/risk-actions/M-0001',
    )
  })

  it('сортировка по переносам — в адресе', async () => {
    server({ 'GET /risk/actions': () => json(actionListFixture()) })
    renderAt('/mc/risk-actions')
    await userEvent.click(await screen.findByRole('button', { name: 'Переносы' }))
    await waitFor(() => expect(location.current).toContain('sort=transfers'))
    await userEvent.click(screen.getByRole('button', { name: /Переносы/ }))
    await waitFor(() => expect(location.current).toContain('sort=-transfers'))
  })
})

describe('карточка мероприятия', () => {
  const cardServer = (card: RiskActionCard, extra: Record<string, Handler> = {}) => {
    let current = card
    return server({
      'GET /risk/actions/M-0001': () => json(current),
      'PATCH /risk/actions/M-0001': (_url, init) => {
        current = { ...current, ...JSON.parse(String(init?.body)) }
        return json(current)
      },
      ...extra,
    })
  }

  it('кнопки переходов — из allowed_transitions', async () => {
    cardServer(actionCardFixture())
    renderAt('/mc/risk-actions/M-0001')
    const group = await screen.findByRole('group', { name: 'Сменить статус' })
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['В работе', 'Отменено'])
  })

  it('«Подтверждено» при requires_confirmation без должности контроля не отправляется', async () => {
    const fetchMock = cardServer(
      actionCardFixture({
        status: 'done',
        status_label: 'Выполнено',
        allowed_transitions: ['confirmed', 'in_progress'],
      }),
      {
        'POST /risk/actions/M-0001/status': () =>
          json(
            actionCardFixture({
              status: 'confirmed',
              status_label: 'Подтверждено',
              allowed_transitions: ['in_progress'],
            }),
          ),
      },
    )
    renderAt('/mc/risk-actions/M-0001')
    const group = await screen.findByRole('group', { name: 'Сменить статус' })
    await userEvent.click(within(group).getByRole('button', { name: 'Подтверждено' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'M-0001: «Выполнено» → «Подтверждено»',
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перевести' }))
    expect(
      await within(dialog).findByText('Выберите должность контроля: подтверждение обязательно'),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/status')).toHaveLength(0)

    await userEvent.selectOptions(within(dialog).getByLabelText('Должность контроля'), GD.key)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перевести' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/status')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/status')[0].body).toEqual({
      status: 'confirmed',
      control_position_key: GD.key,
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('«Отменено» — с причиной; возврат — с комментарием', async () => {
    const fetchMock = cardServer(
      actionCardFixture({
        status: 'done',
        status_label: 'Выполнено',
        allowed_transitions: ['in_progress', 'cancelled'],
      }),
      { 'POST /risk/actions/M-0001/status': () => json(actionCardFixture()) },
    )
    renderAt('/mc/risk-actions/M-0001')
    const group = await screen.findByRole('group', { name: 'Сменить статус' })
    await userEvent.click(within(group).getByRole('button', { name: 'В работе' }))
    let dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перевести' }))
    expect(await within(dialog).findByText('Возврат — с комментарием')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))

    await userEvent.click(within(group).getByRole('button', { name: 'Отменено' }))
    dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перевести' }))
    expect(await within(dialog).findByText('Укажите причину отмены')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Причина отмены'), 'Дубль меры')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перевести' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/status')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/status')[0].body).toEqual({
      status: 'cancelled',
      reason: 'Дубль меры',
    })
  })

  it('422 перехода: текст сервера в окне', async () => {
    cardServer(
      actionCardFixture({
        status: 'in_progress',
        status_label: 'В работе',
        allowed_transitions: ['planned', 'done', 'cancelled'],
      }),
      {
        'POST /risk/actions/M-0001/status': () =>
          problem(422, 'Для статуса «Выполнено» приложите результат: файл, ссылку или комментарий'),
      },
    )
    renderAt('/mc/risk-actions/M-0001')
    const group = await screen.findByRole('group', { name: 'Сменить статус' })
    await userEvent.click(within(group).getByRole('button', { name: 'Выполнено' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перевести' }))
    expect(
      await within(dialog).findByText(
        'Для статуса «Выполнено» приложите результат: файл, ссылку или комментарий',
      ),
    ).toBeInTheDocument()
  })

  it('перенос срока — с причиной; история и подсветка третьего переноса', async () => {
    const moved = actionCardFixture({
      due_plan: '2026-12-15',
      transfers: 3,
      frequent_transfers: true,
      due_changes: [
        {
          number: 3,
          old_due: '2026-11-30',
          new_due: '2026-12-15',
          reason: 'Поставка оборудования',
          changed_at: '2026-10-17T09:00:00Z',
          changed_by: 'admin',
        },
      ],
    })
    const fetchMock = cardServer(actionCardFixture({ transfers: 2 }), {
      'POST /risk/actions/M-0001/reschedule': () => json(moved),
    })
    renderAt('/mc/risk-actions/M-0001')
    await userEvent.click(await screen.findByRole('button', { name: 'Перенести срок' }))
    const dialog = await screen.findByRole('dialog', { name: 'Перенос срока M-0001' })
    expect(
      within(dialog).getByText(/следующий перенос будет отмечен как частый/),
    ).toBeInTheDocument()
    const date = within(dialog).getByLabelText('Новый срок')
    await userEvent.clear(date)
    await userEvent.type(date, '2026-12-15')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перенести' }))
    expect(await within(dialog).findByText('Укажите причину')).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/reschedule')).toHaveLength(0)
    await userEvent.type(within(dialog).getByLabelText('Причина переноса'), 'Поставка оборудования')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Перенести' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/reschedule')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/reschedule')[0].body).toEqual({
      due_plan: '2026-12-15',
      reason: 'Поставка оборудования',
    })
    const due = await screen.findByRole('region', { name: 'Сроки и переносы' })
    expect(await within(due).findByText('Поставка оборудования')).toBeInTheDocument()
    expect(within(due).getByLabelText('Частые переносы: 3')).toBeInTheDocument()
  })

  it('правка полей: в PATCH — только изменённые; назначенный срок — только переносом', async () => {
    const fetchMock = cardServer(actionCardFixture())
    renderAt('/mc/risk-actions/M-0001')
    const form = await screen.findByRole('form', { name: 'Поля мероприятия' })
    expect(within(form).getByLabelText('Срок (план)')).toHaveAttribute('readonly')
    await userEvent.type(within(form).getByLabelText('Бюджет'), '1 250 000,50')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', '/risk/actions/M-0001')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'PATCH', '/risk/actions/M-0001')[0].body).toEqual({
      budget: '1250000.50',
    })
  })

  it('доказательства: загрузка файла и 413', async () => {
    let card = actionCardFixture()
    const evidence: RiskEvidence = {
      id: 9,
      kind: 'file',
      file_name: 'акт_приёмки.pdf',
      content_type: 'application/pdf',
      size_bytes: 120_000,
      url: null,
      title: null,
      uploaded_at: '2026-10-17T09:00:00Z',
      uploaded_by: 'admin',
    }
    server({ 'GET /risk/actions/M-0001': () => json(card) })
    const sent = stubUpload(201, evidence)
    renderAt('/mc/risk-actions/M-0001')
    const input = await screen.findByLabelText('Файл: Файл-доказательство')
    card = { ...card, evidence: [evidence] }
    await userEvent.upload(
      input,
      new File(['%PDF'], 'акт_приёмки.pdf', { type: 'application/pdf' }),
    )
    const section = screen.getByRole('region', { name: 'Доказательства' })
    expect(
      await within(section).findByRole('button', { name: 'акт_приёмки.pdf' }),
    ).toBeInTheDocument()
    expect(sent).toEqual(['/api/v1/risk/actions/M-0001/evidence'])

    stubUpload(413, { detail: 'Файл слишком большой' })
    await userEvent.upload(input, new File(['x'], 'скан.pdf', { type: 'application/pdf' }))
    expect(await within(section).findByText('Размер файла превышает 20 МБ')).toBeInTheDocument()
  })

  it('доказательства: 422 — текст сервера; больше 20 МБ — без отправки; журнал обновляется', async () => {
    const fetchMock = server({
      'GET /risk/actions/M-0001': () => json(actionCardFixture()),
      'GET /risk/actions/M-0001/journal': () => json([]),
    })
    stubUpload(422, { detail: 'Тип файла не совпадает с расширением' })
    renderAt('/mc/risk-actions/M-0001')
    const input = await screen.findByLabelText('Файл: Файл-доказательство')
    const section = screen.getByRole('region', { name: 'Доказательства' })
    await userEvent.upload(input, new File(['x'], 'скан.pdf', { type: 'application/pdf' }))
    expect(
      await within(section).findByText('Тип файла не совпадает с расширением'),
    ).toBeInTheDocument()

    const sent = stubUpload(201, {})
    const big = new File(['x'], 'большой.pdf', { type: 'application/pdf' })
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 })
    await userEvent.upload(input, big)
    expect(await within(section).findByText('Размер файла превышает 20 МБ')).toBeInTheDocument()
    expect(sent).toHaveLength(0)

    const journalCalls = requests(fetchMock, 'GET', '/risk/actions/M-0001/journal').length
    await userEvent.upload(input, new File(['%PDF'], 'акт.pdf', { type: 'application/pdf' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'GET', '/risk/actions/M-0001/journal').length).toBeGreaterThan(
        journalCalls,
      ),
    )
  })

  it('журнал: статус и должности — названиями', async () => {
    server({
      'GET /risk/actions/M-0001': () => json(actionCardFixture()),
      'GET /risk/actions/M-0001/journal': () =>
        json([
          {
            id: 1,
            ts: '2026-10-17T09:00:00Z',
            user: 'admin',
            entity: 'risk_action',
            entity_key: 'M-0001',
            field: 'status',
            old_value: 'confirmed',
            new_value: 'done',
            comment: 'риски мероприятия изменились',
          },
          {
            id: 2,
            ts: '2026-10-17T09:00:00Z',
            user: 'admin',
            entity: 'risk_action',
            entity_key: 'M-0001',
            field: 'confirmed_position',
            old_value: 'chief-engineer',
            new_value: null,
            comment: null,
          },
        ]),
    })
    renderAt('/mc/risk-actions/M-0001')
    const journal = await screen.findByRole('region', { name: 'Журнал мероприятия' })
    const status = (await within(journal).findByText('Статус')).closest('tr') as HTMLElement
    expect(within(status).getByText('Подтверждено')).toBeInTheDocument()
    expect(within(status).getByText('Выполнено')).toBeInTheDocument()
    const confirmed = within(journal)
      .getByText('Подтверждение контролем')
      .closest('tr') as HTMLElement
    expect(await within(confirmed).findByText(/^Главный инженер · /)).toBeInTheDocument()
  })

  it('подтверждённая мера вернулась в «Выполнено» после правки рисков — карточка из ответа PATCH', async () => {
    const confirmed = actionCardFixture({
      status: 'confirmed',
      status_label: 'Подтверждено',
      allowed_transitions: ['in_progress'],
    })
    const fetchMock = server({
      'GET /risk/actions/M-0001': () => json(confirmed),
      'PATCH /risk/actions/M-0001': () =>
        json(
          actionCardFixture({
            status: 'done',
            status_label: 'Выполнено',
            allowed_transitions: ['confirmed', 'in_progress'],
            risks: [
              { code: 'R-01', name: 'Риск 1', zone_code: 'orange', owner_position_key: GD.key },
              { code: 'R-05', name: 'Риск 5', zone_code: 'red', owner_position_key: GD.key },
            ],
          }),
        ),
    })
    renderAt('/mc/risk-actions/M-0001')
    const form = await screen.findByRole('form', { name: 'Поля мероприятия' })
    const risks = within(form).getByLabelText('Риски (коды через запятую)')
    await userEvent.clear(risks)
    await userEvent.type(risks, 'R-01, R-05')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', '/risk/actions/M-0001')[0]?.body).toEqual({
        risk_codes: ['R-01', 'R-05'],
      }),
    )
    const group = await screen.findByRole('group', { name: 'Сменить статус' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Подтверждено' })).toBeInTheDocument(),
    )
    expect(
      within(risks.closest('form') as HTMLElement).getByLabelText('Риски (коды через запятую)'),
    ).toHaveValue('R-01, R-05')
  })

  it('ссылка-доказательство: только http(s)', async () => {
    const fetchMock = cardServer(actionCardFixture(), {
      'POST /risk/actions/M-0001/evidence/link': () =>
        json({
          id: 3,
          kind: 'link',
          file_name: null,
          content_type: null,
          size_bytes: null,
          url: 'https://docs.example/123',
          title: 'Приказ',
          uploaded_at: '2026-10-17T09:00:00Z',
          uploaded_by: 'admin',
        }),
    })
    renderAt('/mc/risk-actions/M-0001')
    const form = await screen.findByRole('form', { name: 'Ссылка-доказательство' })
    await userEvent.type(within(form).getByLabelText('Ссылка на документ'), 'docs/123')
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить ссылку' }))
    expect(await within(form).findByText('Ссылка — с http:// или https://')).toBeInTheDocument()
    await userEvent.clear(within(form).getByLabelText('Ссылка на документ'))
    await userEvent.type(
      within(form).getByLabelText('Ссылка на документ'),
      'https://docs.example/123',
    )
    await userEvent.type(within(form).getByLabelText('Название ссылки'), 'Приказ')
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить ссылку' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/evidence/link')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'POST', '/risk/actions/M-0001/evidence/link')[0].body).toEqual({
      url: 'https://docs.example/123',
      title: 'Приказ',
    })
  })
})

describe('неназначенные', () => {
  it('массовое назначение: ответственный и срок для выбранных', async () => {
    const fetchMock = server({
      'GET /risk/actions/unassigned': () => json(unassignedFixture()),
      'POST /risk/actions/bulk-assign': () =>
        json({ actions: 2, changed: 2, planned: 2, journal_entries: 4 }),
    })
    renderAt('/mc/risk-unassigned')
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать M-0001' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать M-0002' }))
    await userEvent.click(screen.getByRole('button', { name: 'Назначить ответственного и срок' }))
    const dialog = await screen.findByRole('dialog', { name: 'Назначить: 2 мероприятий' })
    await userEvent.type(within(dialog).getByLabelText('Найти должность ответственного'), 'Главный')
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Выбрать: Главный инженер' }),
    )
    await userEvent.type(within(dialog).getByLabelText('Срок (план)'), '2026-12-01')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Назначить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/actions/bulk-assign')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'POST', '/risk/actions/bulk-assign')[0].body).toEqual({
      codes: ['M-0001', 'M-0002'],
      responsible_position_key: CHIEF_ENGINEER.key,
      due_plan: '2026-12-01',
    })
  })

  it('массовое назначение: 422 — ошибки по мерам, окно остаётся', async () => {
    server({
      'GET /risk/actions/unassigned': () => json(unassignedFixture()),
      'POST /risk/actions/bulk-assign': () =>
        new Response(
          JSON.stringify({
            status: 422,
            detail: 'Назначение не выполнено',
            errors: [{ code: 'M-0002', message: 'статус «Выполнено»' }],
          }),
          { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
        ),
    })
    renderAt('/mc/risk-unassigned')
    await userEvent.click(await screen.findByRole('button', { name: 'Выбрать все в группе' }))
    await userEvent.click(screen.getByRole('button', { name: 'Назначить ответственного и срок' }))
    const dialog = await screen.findByRole('dialog', { name: 'Назначить: 2 мероприятий' })
    await userEvent.type(within(dialog).getByLabelText('Срок (план)'), '2026-12-01')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Назначить' }))
    expect(await within(dialog).findByText('M-0002: статус «Выполнено»')).toBeInTheDocument()
    expect(within(dialog).getByText('Назначение не выполнено')).toBeInTheDocument()
  })

  it('слияние дублей: выбранная мера — приёмник, остальные — источники', async () => {
    const fetchMock = server({
      'GET /risk/actions/unassigned': () => json(unassignedFixture()),
      'POST /risk/actions/merge': () =>
        json(
          actionCardFixture({
            code: 'M-0002',
            risks: [
              { code: 'R-01', name: 'Риск 1', zone_code: 'orange', owner_position_key: GD.key },
              { code: 'R-02', name: 'Риск 2', zone_code: 'yellow', owner_position_key: GD.key },
            ],
            merged_from: ['M-0001'],
          }),
        ),
    })
    renderAt('/mc/risk-unassigned')
    await userEvent.click(await screen.findByRole('button', { name: 'Выбрать все в группе' }))
    await userEvent.click(screen.getByRole('button', { name: 'Объединить дубли' }))
    const dialog = await screen.findByRole('dialog', { name: 'Объединить дубли' })
    await userEvent.click(within(dialog).getByRole('radio', { name: /^M-0002/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Объединить' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/actions/merge')).toHaveLength(1))
    expect(requests(fetchMock, 'POST', '/risk/actions/merge')[0].body).toEqual({
      target_code: 'M-0002',
      source_codes: ['M-0001'],
    })
    expect(await screen.findByText('Мероприятия объединены в M-0002: рисков 2')).toBeInTheDocument()
  })
})

describe('мои задачи', () => {
  it('счётчики, переоценка → карточка риска, задача — выполнена', async () => {
    const fetchMock = server({
      'GET /risk/my-tasks': () => json(myTasksFixture()),
      'PATCH /risk/tasks/5': () => json(taskFixture({ status: 'done' })),
    })
    renderAt('/mc/my-tasks')
    const counts = await screen.findByRole('region', { name: 'Счётчики задач' })
    expect(within(counts).getByText('Переоценить риск')).toBeInTheDocument()
    expect(screen.getByText(/Назначений на должности нет/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Переоценить R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01?tab=assessment&reassess=1',
    )
    const risks = screen.getByRole('region', { name: 'Мои риски' })
    expect(within(risks).getByLabelText(/^Нет плана: нет бюджета/)).toBeInTheDocument()
    const pending = screen.getByRole('region', { name: 'Ждут действия' })
    expect(within(pending).getByRole('link', { name: 'M-0004' })).toHaveAttribute(
      'href',
      '/mc/risk-actions/M-0004',
    )
    await userEvent.click(within(pending).getByRole('button', { name: 'Выполнено' }))
    await waitFor(() => expect(requests(fetchMock, 'PATCH', '/risk/tasks/5')).toHaveLength(1))
    expect(requests(fetchMock, 'PATCH', '/risk/tasks/5')[0].body).toEqual({ status: 'done' })
  })
})

describe('«Нет плана» и мероприятия риска', () => {
  it('карточка риска: предупреждение с причинами, вкладка «Мероприятия», добавить меру', async () => {
    const fetchMock = server({
      'GET /risk/risks/R-01': () =>
        json(riskCardFixture({ no_plan: true, plan_gaps: ['no_plan', 'no_budget'] })),
      'POST /risk/actions': () => json(actionCardFixture({ code: 'M-0240' }), 201),
      'GET /risk/actions/M-0240': () => json(actionCardFixture({ code: 'M-0240' })),
      'GET /risk/actions/M-0240/journal': () => json([]),
    })
    renderAt('/mc/risks/R-01?tab=actions')
    const note = await screen.findByRole('note', { name: 'Нет плана' })
    expect(within(note).getByText('нет мероприятия с ответственным и сроком')).toBeInTheDocument()
    expect(within(note).getByText('нет бюджета (оранжевая зона)')).toBeInTheDocument()

    const actions = screen.getByRole('region', { name: 'Мероприятия' })
    expect(within(actions).getByText('Запланировано')).toBeInTheDocument()
    expect(within(actions).queryByText('planned')).not.toBeInTheDocument()
    expect(within(actions).getByRole('link', { name: 'M-0001' })).toHaveAttribute(
      'href',
      '/mc/risk-actions/M-0001',
    )
    await userEvent.click(within(actions).getByRole('button', { name: 'Добавить мероприятие' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новое мероприятие к риску R-01' })
    expect(within(dialog).getByLabelText('Риски (коды через запятую)')).toHaveValue('R-01')
    await userEvent.type(within(dialog).getByLabelText('Название'), 'Страхование ответственности')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    await waitFor(() => expect(location.current).toBe('/mc/risk-actions/M-0240'))
    expect(requests(fetchMock, 'POST', '/risk/actions')[0].body).toMatchObject({
      name: 'Страхование ответственности',
      risk_codes: ['R-01'],
      responsible_position_key: null,
    })
  })

  it('реестр рисков: чип «Нет плана» и фильтр no_plan в адресе', async () => {
    const list = riskListFixture(2)
    list.items[0] = riskRowFixture(1, 'B4', { no_plan: true, plan_gaps: ['no_plan'] })
    const fetchMock = server({ 'GET /risk/risks': () => json(list) })
    renderAt('/mc/risks')
    const row = await rowOf('R-01')
    expect(within(row).getByLabelText(/^Нет плана/)).toBeInTheDocument()
    expect(within(await rowOf('R-02')).queryByLabelText(/^Нет плана/)).not.toBeInTheDocument()
    const flags = screen.getByRole('group', { name: 'Флаги качества' })
    await userEvent.click(within(flags).getByRole('button', { name: 'Нет плана' }))
    await waitFor(() => expect(location.current).toContain('no_plan=true'))
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/risks').at(-1)?.url.searchParams.get('no_plan'),
      ).toBe('true'),
    )
  })
})

describe('комитет: черновик результата за месяц', () => {
  it('черновик подставляется в поле, списки выполненных и просроченных; сохраняет PATCH', async () => {
    const fetchMock = server({
      'GET /risk/committee/meetings/1': () => json(meetingDetailFixture()),
      'GET /risk/snapshots/1': () =>
        json({
          id: 1,
          snapshot_date: '2026-09-03',
          kind: 'committee',
          version_id: 1,
          version_number: '1.0',
          created_at: '2026-10-01T09:00:00Z',
          created_by: 'admin',
          meeting_id: 1,
          risks: 51,
          zones: { green: 2, yellow: 33, orange: 16, red: 0, none: 0 },
          items: [],
        }),
      'GET /risk/risks': () => json(riskListFixture(2)),
      'GET /risk/committee/records/K-001/monthly-result-draft': () => json(monthlyDraftFixture()),
      'PATCH /risk/committee/records/K-001': () =>
        json(recordFixture({ monthly_result: monthlyDraftFixture().draft })),
      'GET /risk/committee/meetings': () => json([]),
      'GET /risk/committee/records': () => json([]),
    })
    renderAt('/mc/committee/1')
    const records = await screen.findByRole('region', { name: 'Записи комитета' })
    const k001 = (await within(records).findByText('K-001')).closest('tr') as HTMLElement
    await userEvent.click(within(k001).getByRole('button', { name: 'Изменить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Запись K-001' })
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Черновик результата за месяц' }),
    )
    const field = within(dialog).getByLabelText('Результат за месяц')
    await waitFor(() => expect(field).toHaveValue(monthlyDraftFixture().draft))
    const lists = within(dialog).getByRole('status', { name: 'Мероприятия черновика' })
    expect(within(lists).getByText('Выполнено и подтверждено: 1')).toBeInTheDocument()
    expect(within(lists).getByText(/M-0003 · Реестр пломб/)).toBeInTheDocument()
    await userEvent.type(field, ' Проверено.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', '/risk/committee/records/K-001')).toHaveLength(1),
    )
    expect(requests(fetchMock, 'PATCH', '/risk/committee/records/K-001')[0].body).toEqual({
      monthly_result: `${monthlyDraftFixture().draft} Проверено.`,
    })
  })
})

describe('комитет: черновик поверх введённого текста', () => {
  it('замена — только после подтверждения', async () => {
    server({
      'GET /risk/committee/meetings/1': () =>
        json(meetingDetailFixture({ items: [recordFixture({ monthly_result: 'Свой текст' })] })),
      'GET /risk/snapshots/1': () =>
        json({ id: 1, snapshot_date: '2026-09-03', zones: {}, items: [] }),
      'GET /risk/risks': () => json(riskListFixture(2)),
      'GET /risk/committee/records/K-001/monthly-result-draft': () => json(monthlyDraftFixture()),
    })
    renderAt('/mc/committee/1')
    const records = await screen.findByRole('region', { name: 'Записи комитета' })
    const k001 = (await within(records).findByText('K-001')).closest('tr') as HTMLElement
    await userEvent.click(within(k001).getByRole('button', { name: 'Изменить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Запись K-001' })
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Черновик результата за месяц' }),
    )
    const field = within(dialog).getByLabelText('Результат за месяц')
    expect(
      await within(dialog).findByText('В поле уже есть текст. Заменить его черновиком?'),
    ).toBeInTheDocument()
    expect(field).toHaveValue('Свой текст')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Оставить текст' }))
    expect(field).toHaveValue('Свой текст')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Черновик результата за месяц' }),
    )
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Заменить' }))
    expect(field).toHaveValue(monthlyDraftFixture().draft)
  })
})
