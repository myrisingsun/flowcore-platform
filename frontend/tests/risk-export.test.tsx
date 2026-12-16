import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { applyFixture, reimportFixture, snapshotBriefFixture, TREE } from './fixtures/riskExport'
import {
  CATEGORIES,
  hintsFixture,
  journalFixture,
  LEGAL_ENTITIES,
  meetingFixture,
  ORIGINS,
  recordFixture,
  riskCardFixture,
  riskListFixture,
  SOURCES,
  STATUSES,
} from './fixtures/riskMatrix'
import { briefFixture } from './fixtures/riskMethodology'
import { contourOf, file, json, problem, stubDownloads, testUser } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const ADMIN_MC = testUser('admin', ['developer', 'mc'])
const OWNER = 'Главный инженер'
const SNAPSHOTS = [
  snapshotBriefFixture(),
  snapshotBriefFixture({ id: 2, snapshot_date: '2026-10-15', kind: 'committee', meeting_id: 1 }),
]

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>

/** Сервер API в памяти: ключ — «МЕТОД /путь» без /api/v1 и без строки запроса. */
function server(extra: Record<string, Handler> = {}, user = ADMIN_MC) {
  const routes: Record<string, Handler> = {
    'GET /auth/me': () => json(user),
    'GET /requests': () => json({ items: [], total: 0 }),
    'GET /structure/tree': () => json(TREE),
    'GET /risk/dictionaries/sources': () => json(SOURCES),
    'GET /risk/dictionaries/categories': () => json(CATEGORIES),
    'GET /risk/dictionaries/origins': () => json(ORIGINS),
    'GET /risk/dictionaries/risk_statuses': () => json(STATUSES),
    'GET /risk/committee/records': () => json([recordFixture()]),
    'GET /risk/committee/meetings': () => json([meetingFixture()]),
    'GET /risk/legal-entities': () => json(LEGAL_ENTITIES),
    'GET /risk/snapshots': () => json(SNAPSHOTS),
    'GET /risk/methodology/versions': () =>
      json([
        briefFixture({ id: 2, number: '1.1' }),
        briefFixture({ id: 1, number: '1.0', status: 'archived' }),
        briefFixture({ id: 3, number: '1.2', status: 'draft', published_at: null }),
      ]),
    'GET /risk/assessment-hints': () => json(hintsFixture()),
    'GET /risk/risks': () => json(riskListFixture(6)),
    'GET /risk/exports/v3.xlsx': () => file('матрица_рисков_v3+.xlsx'),
    'GET /risk/exports/registry.xlsx': () => file('реестр_рисков.xlsx'),
    'GET /risk/exports/actions.xlsx': () => file('мероприятия.xlsx'),
    'GET /risk/exports/snapshots-compare.xlsx': () => file('сравнение_снимков.xlsx'),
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
      init,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }))

/** Минимальный XHR: uploadMultipart шлёт файл через XMLHttpRequest. */
function stubUpload(status: number, body: unknown) {
  const sent: Array<{ url: string; headers: Record<string, string> }> = []
  class FakeXhr {
    status = status
    responseText = JSON.stringify(body)
    upload = { onprogress: null }
    withCredentials = false
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private headers: Record<string, string> = {}
    open(_method: string, url: string) {
      sent.push({ url, headers: this.headers })
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value
    }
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
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { ...view, queryClient }
}

/** Отметить значение мультифильтра (панель с чекбоксами) и закрыть панель. */
async function pick(label: string, option: string) {
  await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}`) }))
  await userEvent.click(
    within(screen.getByRole('group', { name: label })).getByRole('checkbox', { name: option }),
  )
  await userEvent.keyboard('{Escape}')
}

describe('пункт меню «Выгрузка и загрузка»', () => {
  it('admin контура УК: пункт ведёт на /mc/risk-exports', async () => {
    server()
    renderAt('/mc/risk-exports')
    expect(await screen.findByRole('region', { name: 'Книга v3+' })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Выгрузка и загрузка' })).toHaveAttribute(
      'href',
      '/mc/risk-exports',
    )
  })

  it('гость: пункт есть, выгрузки доступны, обратной загрузки нет (ADR-22)', async () => {
    server({}, testUser({ developer: 'admin', mc: 'viewer' }))
    renderAt('/mc/risk-exports')
    expect(await screen.findByRole('region', { name: 'Книга v3+' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Мероприятия' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Обратная загрузка' })).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Выгрузка и загрузка' })).toHaveAttribute(
      'href',
      '/mc/risk-exports',
    )
  })
})

describe('книга v3+', () => {
  it('параметры → GET /risk/exports/v3.xlsx с query; текст владельца не в адресе страницы', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risk-exports')
    await screen.findByRole('option', { name: 'Снимок на 15.10.2026 · заседание' })
    await userEvent.selectOptions(
      screen.getByLabelText('Состояние'),
      'Снимок на 30.09.2026 · вручную',
    )
    // Черновики методологии в список не попадают.
    const version = screen.getByLabelText('Версия методологии')
    expect(within(version).queryByRole('option', { name: /1\.2/ })).not.toBeInTheDocument()
    await userEvent.selectOptions(version, '1.0 · архив')
    await pick('Юрлицо', 'ООО «Синт-Объект-1»')
    await pick('Должность владельца', 'Главный инженер · Служба главного инженера')
    await userEvent.type(screen.getByLabelText('Владелец содержит'), OWNER)
    const zones = screen.getByRole('group', { name: 'Зона' })
    await userEvent.click(within(zones).getByRole('button', { name: 'Красная' }))
    await userEvent.click(within(zones).getByRole('button', { name: 'Оранжевая' }))

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить' }))
    await waitFor(() => expect(names).toEqual(['матрица_рисков_v3+.xlsx']))
    const [sent] = requests(fetchMock, 'GET', '/risk/exports/v3.xlsx')
    const q = sent.url.searchParams
    expect(q.get('snapshot_id')).toBe('1')
    expect(q.get('version_id')).toBe('1')
    expect(q.getAll('legal_entity_id')).toEqual(['5'])
    expect(q.getAll('zone')).toEqual(['red', 'orange'])
    expect(q.get('owner')).toBe(OWNER)
    expect(q.getAll('owner_position_key')).toEqual(['chief-engineer'])
    expect(contourOf(sent.init)).toBe('mc')
    expect(location.current).toBe('/mc/risk-exports')
    expect(decodeURIComponent(location.current)).not.toContain('инженер')
  })

  it('по умолчанию — текущее состояние без параметров; ошибка сервера — текстом', async () => {
    const fetchMock = server({
      'GET /risk/exports/v3.xlsx': () => problem(409, 'Нет опубликованной версии методологии'),
    })
    stubDownloads()
    renderAt('/mc/risk-exports')
    await userEvent.click(await screen.findByRole('button', { name: 'Выгрузить' }))
    expect(await screen.findByText('Нет опубликованной версии методологии')).toBeInTheDocument()
    const [sent] = requests(fetchMock, 'GET', '/risk/exports/v3.xlsx')
    expect(sent.url.search).toBe('')
  })
})

describe('обратная загрузка', () => {
  const upload = async () =>
    userEvent.upload(
      await screen.findByLabelText('Файл: Выгрузка v3+ с правками'),
      new File(['x'], 'матрица_v3+_правки.xlsx'),
    )
  const diffTable = () => screen.findByRole('table', { name: 'Дифф обратной загрузки' })
  const box = (name: string) => screen.getByRole('checkbox', { name })

  it('дифф по рискам: конфликт выделен, неприменимое неактивно; применение — выбранные id', async () => {
    const sent = stubUpload(201, reimportFixture())
    const fetchMock = server({
      'POST /risk/exports/reimport/7/apply': () => json(applyFixture()),
    })
    const { queryClient } = renderAt('/mc/risk-exports')
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await upload()
    const table = await diffTable()
    expect(sent).toEqual([
      expect.objectContaining({
        url: '/api/v1/risk/exports/reimport',
        headers: expect.objectContaining({ 'X-Contour': 'mc' }),
      }),
    ])

    // Группы — по риску; мероприятие R-08 — в группе R-08.
    const groups = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent)
      .filter((text) => text?.startsWith('Риск '))
    expect(groups).toEqual(['Риск R-08', 'Риск R-02', 'Риск R-03', 'Риск R-52'])
    expect(screen.getByText('Конфликтов: 1')).toBeInTheDocument()
    expect(
      screen.getByText('Лист «История оценок» не читается при обратной загрузке'),
    ).toBeInTheDocument()

    // Конфликт: чип, отметка строки, значения «в выгрузке / в файле / в сервисе», не выбран.
    const conflict = box('Применить: Риск R-02 · Сценарий').closest('tr')!
    expect(conflict).toHaveAttribute('data-conflict', 'true')
    expect(within(conflict).getByText('Конфликт')).toBeInTheDocument()
    expect(within(conflict).getByText('Сценарий на момент выгрузки')).toBeInTheDocument()
    expect(within(conflict).getByText('Сценарий из файла')).toBeInTheDocument()
    expect(within(conflict).getByText('Сценарий, исправленный в сервисе')).toBeInTheDocument()
    expect(box('Применить: Риск R-02 · Сценарий')).not.toBeChecked()

    // Неприменимое — неактивно, с причиной.
    const status = box('Применить: Риск R-03 · Статус')
    expect(status).toBeDisabled()
    expect(status).not.toBeChecked()
    expect(
      within(status.closest('tr')!).getByText('Статус риска меняется в карточке'),
    ).toBeInTheDocument()

    // Оценка из файла — с приоритетом и зоной; применимые выбраны по умолчанию.
    const assessment = box('Применить: Риск R-08 · Оценка')
    expect(assessment).toBeChecked()
    expect(within(assessment.closest('tr')!).getByText('C4 · Оранжевая')).toBeInTheDocument()
    expect(box('Применить: Риск R-52 · Отказ насосной станции')).toBeChecked()

    // Снять новое мероприятие, взять конфликт — и применить.
    await userEvent.click(box('Применить: Риск R-08 · Проверить пломбы счётчиков'))
    await userEvent.click(box('Применить: Риск R-02 · Сценарий'))
    await userEvent.click(screen.getByRole('button', { name: 'Применить выбранное' }))

    const result = await screen.findByRole('status', { name: 'Итог применения' })
    expect(within(result).getByText('Применено элементов: 4')).toBeInTheDocument()
    expect(within(result).getByText('Новые риски: R-52')).toBeInTheDocument()
    const [apply] = requests(fetchMock, 'POST', '/risk/exports/reimport/7/apply')
    expect(apply.body).toEqual({ items: [11, 12, 14, 15] })
    expect(contourOf(apply.init)).toBe('mc')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mc', 'risk', 'matrix'] })
    // Повторно применить нельзя.
    expect(screen.getByRole('button', { name: 'Применить выбранное' })).toBeDisabled()
    expect(box('Применить: Риск R-08 · Оценка')).toBeDisabled()
  })

  it('телефон: дифф карточками по группам; у конфликта — текстовая метка «Конфликт»', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: /min-width:\s*(\d+)px/.exec(query)
        ? 375 >= Number(/(\d+)px/.exec(query)![1])
        : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
    stubUpload(201, reimportFixture())
    server()
    renderAt('/mc/risk-exports')
    await upload()
    const diff = await screen.findByRole('region', { name: 'Дифф обратной загрузки' })
    expect(screen.queryByRole('table', { name: 'Дифф обратной загрузки' })).not.toBeInTheDocument()
    const conflict = within(diff)
      .getByRole('checkbox', { name: 'Применить: Риск R-02 · Сценарий' })
      .closest('li')!
    expect(within(conflict).getByText('Конфликт')).toBeInTheDocument()
    expect(within(conflict).getByRole('checkbox')).not.toBeChecked()
  })

  it('409 при применении — текст detail', async () => {
    stubUpload(201, reimportFixture())
    server({
      'POST /risk/exports/reimport/7/apply': () =>
        problem(409, 'Значение в сервисе изменилось после проверки файла: R-08'),
    })
    renderAt('/mc/risk-exports')
    await upload()
    await diffTable()
    await userEvent.click(screen.getByRole('button', { name: 'Применить выбранное' }))
    expect(
      await screen.findByText('Значение в сервисе изменилось после проверки файла: R-08'),
    ).toBeInTheDocument()
  })

  it('422 при загрузке — текст detail, диффа нет', async () => {
    stubUpload(422, { detail: 'Файл не является выгрузкой этого контура' })
    server()
    renderAt('/mc/risk-exports')
    await upload()
    expect(await screen.findByText('Файл не является выгрузкой этого контура')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Дифф обратной загрузки' })).not.toBeInTheDocument()
  })
})

describe('плоские выгрузки и паспорт', () => {
  it('реестр: «Выгрузить в Excel» и «Книга v3+ по фильтрам» — с фильтрами экрана и текстом из состояния', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risks?zone=red&legal_entity_id=5')
    await screen.findByRole('table', { name: 'Реестр рисков' })
    await userEvent.type(screen.getByLabelText('Владелец содержит'), OWNER)
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/risks').some(
          (r) => r.url.searchParams.get('owner') === OWNER,
        ),
      ).toBe(true),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(names).toEqual(['реестр_рисков.xlsx']))
    const [registry] = requests(fetchMock, 'GET', '/risk/exports/registry.xlsx')
    const last = requests(fetchMock, 'GET', '/risk/risks').at(-1)!
    // Те же параметры, что у запроса реестра на экране.
    expect(registry.url.search).toBe(last.url.search)
    expect(registry.url.searchParams.getAll('zone')).toEqual(['red'])
    expect(registry.url.searchParams.get('owner')).toBe(OWNER)

    const bookButton = screen.getByRole('button', { name: 'Книга v3+ по фильтрам' })
    expect(bookButton).toHaveAttribute(
      'title',
      'В книгу попадают фильтры: юрлицо, зона, владелец; остальные фильтры реестра не применяются',
    )
    await userEvent.click(bookButton)
    await waitFor(() => expect(names).toHaveLength(2))
    const [book] = requests(fetchMock, 'GET', '/risk/exports/v3.xlsx')
    expect(book.url.searchParams.getAll('zone')).toEqual(['red'])
    expect(book.url.searchParams.getAll('legal_entity_id')).toEqual(['5'])
    expect(book.url.searchParams.get('owner')).toBe(OWNER)
    expect(decodeURIComponent(location.current)).not.toContain('инженер')
  })

  it('карточка: «Паспорт (DOCX)» → GET /risk/risks/R-01/passport.docx', async () => {
    const fetchMock = server({
      'GET /risk/risks/R-01': () => json(riskCardFixture()),
      'GET /risk/risks/R-01/journal': () => json(journalFixture()),
      'GET /risk/risks/R-01/passport.docx': () => file('паспорт_R-01.docx'),
    })
    const names = stubDownloads()
    renderAt('/mc/risks/R-01')
    await userEvent.click(await screen.findByRole('button', { name: 'Паспорт (DOCX)' }))
    await waitFor(() => expect(names).toEqual(['паспорт_R-01.docx']))
    const [sent] = requests(fetchMock, 'GET', '/risk/risks/R-01/passport.docx')
    expect(contourOf(sent.init)).toBe('mc')
  })

  it('комитет: «Сравнить снимки» → snapshots-compare.xlsx?a=&b=', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/committee')
    const compare = await screen.findByRole('button', { name: 'Сравнить снимки' })
    await waitFor(() => expect(compare).toBeEnabled())
    await userEvent.click(compare)
    const dialog = screen.getByRole('dialog', { name: 'Сравнить снимки' })
    const go = within(dialog).getByRole('button', { name: 'Скачать сравнение' })
    await userEvent.selectOptions(within(dialog).getByLabelText('Было'), 'на 30.09.2026 · вручную')
    await userEvent.selectOptions(within(dialog).getByLabelText('Стало'), 'на 30.09.2026 · вручную')
    expect(within(dialog).getByText('Выберите два разных снимка')).toBeInTheDocument()
    expect(go).toBeDisabled()
    await userEvent.selectOptions(
      within(dialog).getByLabelText('Стало'),
      'на 15.10.2026 · заседание',
    )
    await userEvent.click(go)
    await waitFor(() => expect(names).toEqual(['сравнение_снимков.xlsx']))
    const [sent] = requests(fetchMock, 'GET', '/risk/exports/snapshots-compare.xlsx')
    expect(sent.url.search).toBe('?a=1&b=2')
  })

  it('«Мероприятия в Excel» — фильтры статуса, происхождения и рисков', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risk-exports')
    await screen.findByRole('region', { name: 'Мероприятия' })
    await pick('Статус', 'В работе')
    await pick('Происхождение', 'Комитет')
    await userEvent.type(screen.getByLabelText('Риски'), 'R-01, r-8')
    await userEvent.click(screen.getByRole('button', { name: 'Мероприятия в Excel' }))
    await waitFor(() => expect(names).toEqual(['мероприятия.xlsx']))
    const [sent] = requests(fetchMock, 'GET', '/risk/exports/actions.xlsx')
    expect(sent.url.searchParams.getAll('status')).toEqual(['in_progress'])
    expect(sent.url.searchParams.getAll('origin')).toEqual(['committee'])
    expect(sent.url.searchParams.getAll('risk')).toEqual(['R-01', 'r-8'])
  })
})
