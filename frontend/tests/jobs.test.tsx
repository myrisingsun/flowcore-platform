import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Job } from '../src/api/jobs'
import {
  canceledJob,
  doneJob,
  failedJob,
  JOB_DONE,
  JOB_QUEUED,
  JOB_RUNNING,
  jobFeedFixture,
  jobFixture,
  jobNotificationFixture,
  runningJob,
} from './fixtures/jobs'
import {
  ENTITY_1,
  ENTITY_2,
  legalDetailFixture,
  legalPositionsFixture,
  unlinkedFixture,
} from './fixtures/legal'
import { feedFixture } from './fixtures/riskActions'
import {
  contourOf,
  file,
  json,
  mockApi,
  problem,
  renderApp,
  stubDownloads,
  testUser,
  type TestRole,
} from './helpers'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Handlers = Parameters<typeof mockApi>[0]
type FetchMock = ReturnType<typeof mockApi>

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>

/** admin обоих контуров: юридические должности, пустая очередь, нет уведомлений. */
function handlers(extra: Handlers = {}, role: TestRole = 'admin'): Handlers {
  return {
    'GET /auth/me': () => json(testUser(role, ['developer', 'mc'])),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
    'GET /legal/positions': () => json(legalPositionsFixture()),
    'GET /legal/unlinked': () => json(unlinkedFixture()),
    'GET /legal/positions/2': () => json(legalDetailFixture(2)),
    'GET /jobs?active=true': () => json([]),
    'GET /jobs': () => json([]),
    'GET /notifications': () => json(jobFeedFixture()),
    'GET /risk/notifications?limit=50': () => json(feedFixture([])),
    ...extra,
  }
}

/** Запросы GET к пути (с параметрами) без префикса /api/v1. */
const calls = (fetchMock: FetchMock, path: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === `/api/v1${path}` && (init?.method ?? 'GET') === 'GET',
  ).length

/**
 * Ожидание условия на настоящих таймерах: в тестах опроса подменены только setInterval /
 * clearInterval (интервалы TanStack Query), остальное время идёт как обычно.
 */
async function until(check: () => boolean, message = 'условие не выполнилось') {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(message)
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

const fakeIntervals = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })

const positionsTable = async () => {
  await screen.findByText('Синт-Инженер-конструктор')
  return screen.getByRole('table', { name: 'Юридические должности' })
}

/** Окно формирования: формат и «Сформировать»; возвращает тело POST /jobs. */
async function generate(posts: Array<Record<string, unknown>>, format: 'DOCX' | 'PDF' = 'DOCX') {
  const dialog = await screen.findByRole('dialog', { name: 'Сформировать ДИ' })
  await userEvent.click(within(dialog).getByRole('radio', { name: format }))
  const before = posts.length
  await userEvent.click(within(dialog).getByRole('button', { name: 'Сформировать' }))
  await waitFor(() => expect(posts).toHaveLength(before + 1))
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Сформировать ДИ' })).not.toBeInTheDocument(),
  )
  return posts[posts.length - 1]
}

function recordJobs(extra: Handlers = {}) {
  const posts: Array<Record<string, unknown>> = []
  const contours: Array<string | undefined> = []
  const fetchMock = mockApi(
    handlers({
      'POST /jobs': (init) => {
        posts.push(bodyOf(init))
        contours.push(contourOf(init))
        return json(jobFixture(), 201)
      },
      ...extra,
    }),
  )
  return { posts, contours, fetchMock }
}

const openBell = async (name: string | RegExp = /^Уведомления/) => {
  await userEvent.click(await screen.findByRole('button', { name }))
  return screen.getByRole('dialog', { name: 'Лента уведомлений' })
}

describe('Формирование ДИ со страницы юридических должностей', () => {
  it('строка должности: окно с областью, PDF → POST /jobs {kind, scope, format}; уведомление со ссылкой на «Задания»', async () => {
    const { posts, contours, fetchMock } = recordJobs()
    renderApp('/developer/legal')
    const table = await positionsTable()
    const activeBefore = calls(fetchMock, '/jobs?active=true')

    await userEvent.click(
      within(table).getByRole('button', { name: 'Сформировать ДИ: Синт-Экономист' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Сформировать ДИ' })
    expect(
      within(dialog).getByText(`${ENTITY_1} · Синт-отдел снабжения · Синт-Экономист`),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Должностей: 1')).toBeInTheDocument()
    // по умолчанию — DOCX
    expect(within(dialog).getByRole('radio', { name: 'DOCX' })).toBeChecked()

    const body = await generate(posts, 'PDF')
    expect(body).toEqual({ kind: 'jd', scope: { kind: 'single', id: 2 }, format: 'pdf' })
    expect(contours).toEqual(['developer'])

    // очередь в колокольчике перечитывается сразу
    await waitFor(() => expect(calls(fetchMock, '/jobs?active=true')).toBeGreaterThan(activeBefore))
    const toast = await screen.findByText('Задание поставлено в очередь')
    const link = within(toast).getByRole('link', { name: 'Задания' })
    expect(link).toHaveAttribute('href', '/developer/jobs')
    await userEvent.click(link)
    expect(await screen.findByRole('heading', { name: 'Задания', level: 2 })).toBeInTheDocument()
  })

  it('отбор: «ДИ юрлица», «ДИ подразделения» (без подразделения — пустая строка), «Все ДИ»', async () => {
    const { posts } = recordJobs()
    renderApp('/developer/legal')
    await positionsTable()
    // без отбора — только «Все ДИ»
    expect(screen.queryByRole('button', { name: 'ДИ юрлица' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'ДИ подразделения' })).toBeNull()

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Юридическое лицо' }),
      ENTITY_2,
    )
    await userEvent.click(screen.getByRole('button', { name: 'ДИ юрлица' }))
    expect(
      within(await screen.findByRole('dialog', { name: 'Сформировать ДИ' })).getByText(
        'Должностей: 1',
      ),
    ).toBeInTheDocument()
    expect(await generate(posts)).toEqual({
      kind: 'jd',
      scope: { kind: 'legal_entity', legal_entity: ENTITY_2 },
      format: 'docx',
    })

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Подразделение' }),
      'Без подразделения',
    )
    await userEvent.click(screen.getByRole('button', { name: 'ДИ подразделения' }))
    expect(
      within(await screen.findByRole('dialog', { name: 'Сформировать ДИ' })).getByText(
        `${ENTITY_2} · Без подразделения`,
      ),
    ).toBeInTheDocument()
    expect(await generate(posts)).toEqual({
      kind: 'jd',
      scope: { kind: 'subdivision', legal_entity: ENTITY_2, subdivision: '' },
      format: 'docx',
    })

    await userEvent.click(screen.getByRole('button', { name: 'Все ДИ' }))
    const all = await screen.findByRole('dialog', { name: 'Сформировать ДИ' })
    expect(within(all).getByText('Все юридические должности')).toBeInTheDocument()
    // неактивные должности не формируются
    expect(within(all).getByText('Должностей: 3')).toBeInTheDocument()
    expect(await generate(posts, 'PDF')).toEqual({
      kind: 'jd',
      scope: { kind: 'all' },
      format: 'pdf',
    })
  })

  it('карточка должности: «Сформировать ДИ» — одна должность', async () => {
    const { posts } = recordJobs()
    renderApp('/developer/legal')
    await positionsTable()
    await userEvent.click(screen.getByRole('button', { name: 'Карточка должности Синт-Экономист' }))
    const card = await screen.findByRole('dialog', { name: 'Синт-Экономист' })
    await userEvent.click(within(card).getByRole('button', { name: 'Сформировать ДИ' }))
    expect(await generate(posts)).toEqual({
      kind: 'jd',
      scope: { kind: 'single', id: 2 },
      format: 'docx',
    })
    // карточка остаётся открытой
    expect(screen.getByRole('dialog', { name: 'Синт-Экономист' })).toBeInTheDocument()
  })

  it('409 — текст сервера в окне, окно не закрывается, уведомления об очереди нет', async () => {
    mockApi(handlers({ 'POST /jobs': () => problem(409, 'Не больше 3 заданий в очереди') }))
    renderApp('/developer/legal')
    const table = await positionsTable()
    await userEvent.click(
      within(table).getByRole('button', { name: 'Сформировать ДИ: Синт-Инженер-конструктор' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Сформировать ДИ' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сформировать' }))
    expect(await within(dialog).findByText('Не больше 3 заданий в очереди')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Сформировать ДИ' })).toBeInTheDocument()
    expect(screen.queryByText('Задание поставлено в очередь')).toBeNull()
  })

  it('неактивная должность — без кнопки формирования', async () => {
    mockApi(handlers())
    renderApp('/developer/legal')
    const table = await positionsTable()
    expect(
      within(table).queryByRole('button', { name: 'Сформировать ДИ: Синт-Специалист' }),
    ).toBeNull()
    expect(
      within(table).getByRole('button', { name: 'Сформировать ДИ: Синт-Юрист' }),
    ).toBeInTheDocument()
  })
})

describe('Колокольчик в шапке: задания и уведомления', () => {
  it('опрос /jobs?active=true: при активном задании — раз в 3 с, без активных — раз в 60 с', async () => {
    fakeIntervals()
    let active: Job[] = [runningJob()]
    const fetchMock = mockApi(handlers({ 'GET /jobs?active=true': () => json(active) }))
    renderApp('/developer/jobs')
    const activeCalls = () => calls(fetchMock, '/jobs?active=true')
    const feedCalls = () => calls(fetchMock, '/notifications')
    await until(() => activeCalls() === 1 && feedCalls() === 1)

    await advance(2_900)
    expect(activeCalls()).toBe(1)
    await advance(100)
    await until(() => activeCalls() === 2)
    await advance(3_000)
    await until(() => activeCalls() === 3)

    // задание завершилось: следующий ответ без активных
    active = []
    await advance(3_000)
    await until(() => activeCalls() === 4)
    // уведомления перечитываются сразу, не дожидаясь своего опроса
    await until(() => feedCalls() === 2, 'уведомления не перечитаны после завершения')

    await advance(3_000)
    await advance(3_000)
    expect(activeCalls()).toBe(4)
    await advance(54_000)
    await until(() => activeCalls() === 5)
  })

  it('уведомления опрашиваются раз в 60 с и без активных заданий', async () => {
    fakeIntervals()
    const fetchMock = mockApi(handlers())
    renderApp('/developer/jobs')
    const feedCalls = () => calls(fetchMock, '/notifications')
    await until(() => feedCalls() === 1)
    await advance(59_000)
    expect(feedCalls()).toBe(1)
    await advance(1_000)
    await until(() => feedCalls() === 2)
  })

  it('место в очереди «В очереди: 2-е» и полоса прогресса «1 из 3»', async () => {
    mockApi(
      handlers({
        'GET /jobs?active=true': () => json([runningJob(), jobFixture({ queue_position: 2 })]),
      }),
    )
    renderApp('/developer/jobs')
    const panel = await openBell('Уведомления')
    const list = await within(panel).findByRole('list', { name: 'Задания в работе' })
    const queued = within(list).getByText('ООО «Синт-1» · Синт-отдел проектирования').closest('li')
    expect(queued).toHaveTextContent('В очереди: 2-е')
    expect(within(queued as HTMLElement).queryByRole('progressbar')).toBeNull()

    const bar = within(list).getByRole('progressbar', {
      name: 'Сформировано ДИ: ООО «Синт-1» · Синт-отдел снабжения',
    })
    expect(bar).toHaveAttribute('aria-valuenow', '1')
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', '3')
    expect(within(list).getByText('1 из 3')).toBeInTheDocument()
    expect(within(list).getByText(/PDF · Формируется/)).toBeInTheDocument()
  })

  it('по завершении — уведомление и бейдж непрочитанных; «Скачать» и «Прочитано»', async () => {
    fakeIntervals()
    const downloads = stubDownloads()
    let active: Job[] = [runningJob()]
    let feed = jobFeedFixture()
    const reads: number[] = []
    const fetchMock = mockApi(
      handlers({
        'GET /jobs?active=true': () => json(active),
        'GET /notifications': () => json(feed),
        [`GET /jobs/${JOB_RUNNING}/result`]: () => file('ДИ_пакет_2026-11-02.zip'),
        'POST /notifications/7/read': () => {
          reads.push(7)
          feed = jobFeedFixture(feed.items.map((i) => ({ ...i, read: true })))
          return json(feed.items[0])
        },
      }),
    )
    renderApp('/developer/jobs')
    const panel = await openBell('Уведомления')
    await waitFor(() => expect(panel).toHaveFocus())
    expect(await within(panel).findByText('1 из 3')).toBeInTheDocument()
    expect(within(panel).getByText('Уведомлений о заданиях нет')).toBeInTheDocument()

    active = []
    feed = jobFeedFixture([
      jobNotificationFixture({
        id: 7,
        job_id: JOB_RUNNING,
        title: 'ДИ сформированы: 3',
        body: 'ООО «Синт-1» · Синт-отдел снабжения, PDF',
      }),
    ])
    await advance(3_000)
    expect(
      await screen.findByRole('button', { name: 'Уведомления: непрочитанных 1' }),
    ).toBeInTheDocument()
    const notes = within(panel).getByRole('list', { name: 'Уведомления о заданиях' })
    expect(within(notes).getByText('ДИ сформированы: 3')).toBeInTheDocument()
    expect(within(notes).getByText('ООО «Синт-1» · Синт-отдел снабжения, PDF')).toBeInTheDocument()
    expect(within(panel).queryByRole('list', { name: 'Задания в работе' })).toBeNull()

    await userEvent.click(
      within(notes).getByRole('button', { name: 'Скачать: ДИ сформированы: 3' }),
    )
    await until(() => downloads.length === 1)
    expect(downloads).toEqual(['ДИ_пакет_2026-11-02.zip'])
    const result = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith(`/jobs/${JOB_RUNNING}/result`),
    )
    expect(contourOf(result?.[1])).toBe('developer')

    await userEvent.click(
      within(notes).getByRole('button', { name: 'Отметить прочитанным: ДИ сформированы: 3' }),
    )
    await until(() => reads.length === 1)
    expect(await screen.findByRole('button', { name: 'Уведомления' })).toBeInTheDocument()

    // Esc закрывает ленту, фокус — на колокольчик
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Лента уведомлений' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Уведомления' })).toHaveFocus()
  })

  it('уведомление о готовом задании: срок истёк или 410 — «Результат удалён» без «Скачать»', async () => {
    stubDownloads()
    mockApi(
      handlers({
        'GET /notifications': () =>
          json(
            jobFeedFixture([
              jobNotificationFixture({
                id: 1,
                job_id: JOB_DONE,
                title: 'ДИ сформированы: 3',
                expires_at: '2026-01-01T00:00:00Z',
              }),
              jobNotificationFixture({
                id: 2,
                job_id: JOB_RUNNING,
                title: 'ДИ сформированы: 2',
              }),
            ]),
          ),
        [`GET /jobs/${JOB_RUNNING}/result`]: () => problem(410, 'Результат удалён'),
      }),
    )
    renderApp('/developer/jobs')
    const panel = await openBell(/^Уведомления/)
    const notes = await within(panel).findByRole('list', { name: 'Уведомления о заданиях' })
    const expired = within(notes).getByText('ДИ сформированы: 3').closest('li') as HTMLElement
    expect(expired).toHaveTextContent('Результат удалён')
    expect(within(expired).queryByRole('button', { name: /^Скачать/ })).toBeNull()

    const gone = within(notes).getByText('ДИ сформированы: 2').closest('li') as HTMLElement
    expect(gone).not.toHaveTextContent('Результат удалён')
    await userEvent.click(within(gone).getByRole('button', { name: 'Скачать: ДИ сформированы: 2' }))
    await waitFor(() => expect(gone).toHaveTextContent('Результат удалён'))
    expect(within(gone).queryByRole('button', { name: /^Скачать/ })).toBeNull()
  })

  it('УК, admin: задания и лента рисков в одной ленте, бейдж — сумма непрочитанных', async () => {
    mockApi(
      handlers({
        'GET /notifications': () => json(jobFeedFixture([jobNotificationFixture()])),
        'GET /risk/notifications?limit=50': () => json(feedFixture()),
      }),
    )
    renderApp('/mc/jobs')
    const panel = await openBell('Уведомления: непрочитанных 3')
    const jobsPart = within(panel).getByRole('region', { name: 'Задания' })
    expect(within(jobsPart).getByText('ДИ сформированы: 3')).toBeInTheDocument()
    const riskPart = within(panel).getByRole('region', { name: 'Уведомления по рискам' })
    expect(within(riskPart).getByText('Дайджест недели')).toBeInTheDocument()
    expect(within(riskPart).getByRole('button', { name: 'Прочитать все' })).toBeInTheDocument()
    expect(
      within(jobsPart).getByRole('button', { name: 'Прочитать все уведомления о заданиях' }),
    ).toBeInTheDocument()
  })

  it('Застройщик, admin: задания и лента рисков своего контура (ADR-39)', async () => {
    const fetchMock = mockApi(handlers())
    renderApp('/developer/jobs')
    const panel = await openBell('Уведомления')
    expect(within(panel).getByRole('region', { name: 'Задания' })).toBeInTheDocument()
    expect(within(panel).getByRole('region', { name: 'Уведомления по рискам' })).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Все задания' })).toHaveAttribute(
      'href',
      '/developer/jobs',
    )
    for (const [url, init] of fetchMock.mock.calls)
      if (/\/(jobs|notifications)/.test(String(url))) expect(contourOf(init)).toBe('developer')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/risk/'))).toBe(true)
  })

  it('гость (УК): ленты видны, отметки «прочитано» — только у заданий, не у рисков (ADR-22)', async () => {
    const fetchMock = mockApi(
      handlers(
        {
          'GET /notifications': () => json(jobFeedFixture([jobNotificationFixture()])),
          'GET /risk/notifications?limit=50': () => json(feedFixture()),
          'POST /notifications/1/read': () => json(jobNotificationFixture({ read: true })),
        },
        'viewer',
      ),
    )
    renderApp('/mc/jobs')
    const panel = await openBell('Уведомления: непрочитанных 3')
    const jobsPart = within(panel).getByRole('region', { name: 'Задания' })
    expect(within(jobsPart).getByText('ДИ сформированы: 3')).toBeInTheDocument()
    expect(
      within(jobsPart).getByRole('button', { name: 'Скачать: ДИ сформированы: 3' }),
    ).toBeInTheDocument()
    const riskPart = within(panel).getByRole('region', { name: 'Уведомления по рискам' })
    expect(within(riskPart).getByText('Дайджест недели')).toBeInTheDocument()
    expect(
      within(jobsPart).getByRole('button', { name: 'Прочитать все уведомления о заданиях' }),
    ).toBeInTheDocument()
    await userEvent.click(
      within(jobsPart).getByRole('button', { name: 'Отметить прочитанным: ДИ сформированы: 3' }),
    )
    // Уведомления рисков: состояние прочтения общее на контур — гость его не меняет
    expect(within(riskPart).queryByRole('button', { name: 'Прочитать все' })).toBeNull()
    expect(within(riskPart).queryByRole('button', { name: /^Отметить прочитанным/ })).toBeNull()
    const posts = () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === 'POST')
        .map(([url]) => String(url).replace('/api/v1', ''))
    await waitFor(() => expect(posts()).toEqual(['/notifications/1/read']))
    // Кроме отметки своих уведомлений о заданиях гость ничего не меняет
    expect(
      fetchMock.mock.calls.every(([, init]) => ['GET', 'POST'].includes(init?.method ?? 'GET')),
    ).toBe(true)
  })

  it('смена контура: задания и уведомления только текущего контура', async () => {
    const MC_JOB = '00000000-0000-4000-8000-0000000000a1'
    const byContour = (init?: RequestInit) =>
      contourOf(init) === 'mc'
        ? [jobFixture({ id: MC_JOB, scope_label: 'ООО «Синт-УК» · Синт-служба' })]
        : [runningJob()]
    mockApi(
      handlers({
        'GET /jobs?active=true': (init) => json(byContour(init)),
        'GET /jobs': (init) => json(byContour(init)),
      }),
    )
    renderApp('/developer/jobs')
    let panel = await openBell('Уведомления')
    expect(
      await within(panel).findByText('ООО «Синт-1» · Синт-отдел снабжения'),
    ).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    const table = await screen.findByRole('table', { name: 'Задания' })
    expect(await within(table).findByText('ООО «Синт-УК» · Синт-служба')).toBeInTheDocument()
    expect(within(table).queryByText('ООО «Синт-1» · Синт-отдел снабжения')).toBeNull()
    panel = await openBell('Уведомления')
    expect(await within(panel).findByText('ООО «Синт-УК» · Синт-служба')).toBeInTheDocument()
    expect(within(panel).queryByText('ООО «Синт-1» · Синт-отдел снабжения')).toBeNull()
  })
})

describe('Страница «Задания»', () => {
  const allJobs = () => [jobFixture(), runningJob(), doneJob(), failedJob(), canceledJob()]

  const jobsTable = async () => {
    await screen.findByText('Все юридические должности')
    return screen.getByRole('table', { name: 'Задания' })
  }
  const rowOf = (table: HTMLElement, label: string) =>
    within(table).getByText(label).closest('tr') as HTMLElement

  it('гость: пункт меню и страница для чтения — «Скачать» есть, «Отменить» нет (ADR-22)', async () => {
    const fetchMock = mockApi(handlers({ 'GET /jobs': () => json(allJobs()) }, 'viewer'))
    renderApp('/developer/jobs')
    const table = await jobsTable()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(menu).getByRole('link', { name: 'Задания' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(screen.getByRole('button', { name: /^Уведомления/ })).toBeInTheDocument()
    const queued = rowOf(table, 'ООО «Синт-1» · Синт-отдел проектирования')
    expect(queued).toHaveTextContent('В очереди: 1-е')
    expect(within(queued).queryByRole('button')).toBeNull()
    const done = rowOf(table, 'ООО «Синт-2»')
    expect(within(done).getByRole('button', { name: 'Скачать: ООО «Синт-2»' })).toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: /^Отменить/ })).toBeNull()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('пункт меню рядом с «Загрузки»; статусы, прогресс, ошибка; «Отменить» — в очереди, «Скачать» — готовое', async () => {
    mockApi(handlers({ 'GET /jobs': () => json(allJobs()) }))
    renderApp('/developer/jobs')
    const table = await jobsTable()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    const links = within(menu)
      .getAllByRole('link')
      .map((l) => l.textContent)
    expect(links.indexOf('Задания')).toBe(links.indexOf('Загрузки') + 1)
    expect(within(menu).getByRole('link', { name: 'Задания' })).toHaveAttribute(
      'href',
      '/developer/jobs',
    )
    expect(screen.getByRole('heading', { name: 'Задания', level: 2 })).toBeVisible()
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(
      expect.arrayContaining(['Область', 'Формат', 'Статус', 'Прогресс', 'Создано', 'Завершено']),
    )

    const queued = rowOf(table, 'ООО «Синт-1» · Синт-отдел проектирования')
    expect(queued).toHaveTextContent('В очереди: 1-е')
    expect(
      within(queued).getByRole('button', {
        name: 'Отменить: ООО «Синт-1» · Синт-отдел проектирования',
      }),
    ).toBeInTheDocument()
    expect(within(queued).queryByRole('button', { name: /^Скачать/ })).toBeNull()

    const running = rowOf(table, 'ООО «Синт-1» · Синт-отдел снабжения')
    expect(running).toHaveTextContent('Формируется')
    expect(within(running).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1')
    expect(within(running).getByText('1 из 3')).toBeInTheDocument()
    expect(within(running).queryByRole('button')).toBeNull()

    const done = rowOf(table, 'ООО «Синт-2»')
    expect(done).toHaveTextContent('Готово')
    expect(done).toHaveTextContent('3 из 3')
    expect(done).toHaveTextContent('Без связи: 1')
    expect(within(done).getByRole('button', { name: 'Скачать: ООО «Синт-2»' })).toBeInTheDocument()
    expect(within(done).queryByRole('button', { name: /^Отменить/ })).toBeNull()

    const failed = rowOf(table, 'Все юридические должности')
    expect(failed).toHaveTextContent('Ошибка')
    expect(failed).toHaveTextContent('Не удалось сформировать PDF')
    expect(within(failed).queryByRole('button')).toBeNull()

    const canceled = rowOf(table, 'ООО «Синт-2» · Без подразделения')
    expect(canceled).toHaveTextContent('Отменено')
    expect(within(canceled).queryByRole('button')).toBeNull()
  })

  it('«Отменить» — POST /jobs/{id}/cancel, список перечитывается; 409 — текст сервера', async () => {
    let jobs: Job[] = [jobFixture(), jobFixture({ id: JOB_DONE, scope_label: 'ООО «Синт-2»' })]
    const cancels: Array<string | undefined> = []
    mockApi(
      handlers({
        'GET /jobs': () => json(jobs),
        [`POST /jobs/${JOB_QUEUED}/cancel`]: (init) => {
          cancels.push(contourOf(init))
          jobs = [canceledJob({ id: JOB_QUEUED, scope_label: jobs[0].scope_label }), jobs[1]]
          return json(jobs[0])
        },
        [`POST /jobs/${JOB_DONE}/cancel`]: () =>
          problem(409, 'Отменить можно только задание в очереди'),
      }),
    )
    renderApp('/developer/jobs')
    await screen.findByText('ООО «Синт-2»')
    const table = screen.getByRole('table', { name: 'Задания' })
    await userEvent.click(
      within(table).getByRole('button', {
        name: 'Отменить: ООО «Синт-1» · Синт-отдел проектирования',
      }),
    )
    expect(await screen.findByText('Задание отменено')).toBeInTheDocument()
    expect(cancels).toEqual(['developer'])
    await waitFor(() =>
      expect(rowOf(table, 'ООО «Синт-1» · Синт-отдел проектирования')).toHaveTextContent(
        'Отменено',
      ),
    )

    // задание успели взять в работу — сервер отвечает 409
    await userEvent.click(within(table).getByRole('button', { name: 'Отменить: ООО «Синт-2»' }))
    expect(await screen.findByText('Отменить можно только задание в очереди')).toBeInTheDocument()
  })

  it('«Скачать»: файл результата; после 410 — «Результат удалён» без «Скачать»', async () => {
    const downloads = stubDownloads()
    let gone = false
    mockApi(
      handlers({
        'GET /jobs': () =>
          json([
            doneJob(),
            doneJob({ id: JOB_RUNNING, scope_label: 'ООО «Синт-3»', result_name: null }),
          ]),
        [`GET /jobs/${JOB_DONE}/result`]: () =>
          gone ? problem(410, 'Результат удалён') : file('ДИ_пакет_2026-11-02.zip'),
      }),
    )
    renderApp('/developer/jobs')
    await screen.findByText('ООО «Синт-2»')
    const table = screen.getByRole('table', { name: 'Задания' })

    // результат уже удалён сервером (срок хранения истёк)
    const expired = rowOf(table, 'ООО «Синт-3»')
    expect(expired).toHaveTextContent('Результат удалён')
    expect(within(expired).queryByRole('button', { name: /^Скачать/ })).toBeNull()

    await userEvent.click(within(table).getByRole('button', { name: 'Скачать: ООО «Синт-2»' }))
    await waitFor(() => expect(downloads).toEqual(['ДИ_пакет_2026-11-02.zip']))

    gone = true
    await userEvent.click(within(table).getByRole('button', { name: 'Скачать: ООО «Синт-2»' }))
    await waitFor(() =>
      expect(
        within(rowOf(table, 'ООО «Синт-2»')).getByText('Результат удалён'),
      ).toBeInTheDocument(),
    )
    expect(
      within(rowOf(table, 'ООО «Синт-2»')).queryByRole('button', { name: /^Скачать/ }),
    ).toBeNull()
    expect(downloads).toHaveLength(1)
  })

  it('срок хранения истёк (expires_at в прошлом) — «Результат удалён» без «Скачать» и без запроса', async () => {
    const fetchMock = mockApi(
      handlers({
        'GET /jobs': () =>
          json([
            doneJob({ expires_at: '2026-01-01T00:00:00Z' }),
            doneJob({ id: JOB_RUNNING, scope_label: 'ООО «Синт-3»' }),
          ]),
      }),
    )
    renderApp('/developer/jobs')
    await screen.findByText('ООО «Синт-2»')
    const table = screen.getByRole('table', { name: 'Задания' })
    const expired = rowOf(table, 'ООО «Синт-2»')
    expect(expired).toHaveTextContent('Результат удалён')
    expect(expired).not.toHaveTextContent('Хранится до')
    expect(within(expired).queryByRole('button', { name: /^Скачать/ })).toBeNull()
    const fresh = rowOf(table, 'ООО «Синт-3»')
    expect(within(fresh).getByRole('button', { name: 'Скачать: ООО «Синт-3»' })).toBeInTheDocument()
    expect(fresh).toHaveTextContent('Хранится до')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/result'))).toBe(false)
  })

  it('409 при скачивании (задание не выполнено) — текст сервера', async () => {
    stubDownloads()
    mockApi(
      handlers({
        'GET /jobs': () => json([doneJob()]),
        [`GET /jobs/${JOB_DONE}/result`]: () =>
          problem(409, 'Задание не выполнено: результата нет'),
      }),
    )
    renderApp('/developer/jobs')
    await screen.findByText('ООО «Синт-2»')
    await userEvent.click(screen.getByRole('button', { name: 'Скачать: ООО «Синт-2»' }))
    expect(await screen.findByText('Задание не выполнено: результата нет')).toBeInTheDocument()
  })

  it('пустой список', async () => {
    mockApi(handlers())
    renderApp('/developer/jobs')
    expect(await screen.findByText(/Заданий пока нет/)).toBeInTheDocument()
  })

  it('список не загрузился — текст ошибки', async () => {
    mockApi(handlers({ 'GET /jobs': () => problem(500, 'Сервис временно недоступен') }))
    renderApp('/developer/jobs')
    expect(await screen.findByText('Сервис временно недоступен')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Задания' })).toBeNull()
  })
})
