import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ProcessImportReport } from '../src/features/imports/ProcessImportReport'
import { ReconciliationReport } from '../src/features/imports/ReconciliationReport'
import { ToastProvider } from '../src/components'
import type { RiskCard } from '../src/api/riskMatrix'
import {
  aliasFixture,
  assignmentFixture,
  CHIEF_ENGINEER,
  GD,
  linkingReportFixture,
  MC_TREE,
  PROCESS_PROFILES,
  positionFixture,
  processPanelFixture,
  processProfileFixture,
  relinkFixture,
  slicesFixture,
  vndFixture,
} from './fixtures/riskLinking'
import {
  CATEGORIES,
  LEGAL_ENTITIES,
  ORIGINS,
  riskCardFixture,
  riskListFixture,
  SOURCES,
  STATUSES,
} from './fixtures/riskMatrix'
import {
  conditionsReport,
  rolesReport,
  stagesReport,
  flowsReport,
  pointsReport,
  processTreeFixture,
} from './fixtures/processes'
import { json, mockApi, problem, processCard, processTab, renderApp, testUser } from './helpers'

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
    'GET /risk/legal-entities': () => json(LEGAL_ENTITIES),
    'GET /risk/assessment-hints': () => json({ types: [] }),
    'GET /structure/tree': () => json(MC_TREE),
    'GET /risk/processes': () => json(PROCESS_PROFILES),
    'GET /risk/risks': () => json(riskListFixture(3)),
    'GET /risk/positions': (url) => {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      return json([GD, CHIEF_ENGINEER].filter((p) => p.name?.toLowerCase().includes(q)))
    },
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

/** Строки вида «Тестов Т.Т.» / «Т.Т. Тестов» — ФИО в тексте экрана. */
const FIO = /[А-ЯЁ][а-яё]+\s+[А-ЯЁ]\.\s?[А-ЯЁ]\.|[А-ЯЁ]\.\s?[А-ЯЁ]\.\s?[А-ЯЁ][а-яё]+/

const LINKING_MENU = [
  'Досопоставление',
  'Справочники',
  'Риски по процессам',
  'Срезы по подразделениям',
]

describe('меню увязки', () => {
  it('admin в контуре УК видит пункты увязки', async () => {
    server()
    renderAt('/mc/requests')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    for (const name of LINKING_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Досопоставление' })).toHaveAttribute(
      'href',
      '/mc/linking',
    )
  })

  it('гость в контуре УК: пункты есть; досопоставление и справочники без правки (ADR-22)', async () => {
    const fetchMock = server(
      {
        'GET /risk/linking/report': () => json(linkingReportFixture()),
        'GET /risk/linking/aliases': () => json([aliasFixture()]),
        'GET /risk/vnd': () => json([vndFixture()]),
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    const view = renderAt('/mc/linking')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    for (const name of LINKING_MENU)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    const group = (await screen.findByText('ГД')).closest('li') as HTMLElement
    expect(within(group).getByText('Рисков: 2')).toBeInTheDocument()
    expect(within(group).queryByRole('button', { name: /^Сопоставить/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Пересопоставить всё' })).not.toBeInTheDocument()
    const aliases = screen.getByRole('region', { name: 'Запомненные сопоставления' })
    expect(within(aliases).getByText('Генеральный директор')).toBeInTheDocument()
    expect(within(aliases).queryByRole('button', { name: /^Удалить/ })).not.toBeInTheDocument()
    view.unmount()

    renderAt('/mc/risk-references')
    expect(await screen.findByText('Регламент технической эксплуатации')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Добавить ВНД' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Удалить ВНД Р-2.1-01' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })
})

describe('досопоставление', () => {
  const linking = (extra: Record<string, Handler> = {}) =>
    server({
      'GET /risk/linking/report': () => json(linkingReportFixture()),
      'GET /risk/linking/aliases': () => json([aliasFixture()]),
      'POST /risk/linking/match': () => json(relinkFixture()),
      'POST /risk/linking/relink': () => json(relinkFixture({ owners: 5 })),
      'POST /risk/linking/match-legal-entity': () => json(relinkFixture({ legal_entities: 1 })),
      'DELETE /risk/linking/aliases/1': () => new Response(null, { status: 204 }),
      ...extra,
    })

  it('группы с числом рисков и кандидатами; подсказка «должность, а не ФИО»', async () => {
    linking()
    renderAt('/mc/linking')
    const tabs = await screen.findByRole('tablist', { name: 'Группы досопоставления' })
    expect(within(tabs).getByRole('tab', { name: 'Владельцы: 1' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(within(tabs).getByRole('tab', { name: 'Процессы: 1' })).toBeInTheDocument()
    const group = screen.getByText('ГД').closest('li') as HTMLElement
    expect(within(group).getByText('Рисков: 2')).toBeInTheDocument()
    expect(within(group).getByRole('link', { name: 'R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01',
    )
    expect(within(group).getByText(/Кандидаты: Генеральный директор/)).toBeInTheDocument()
    expect(screen.getByText(/Указывайте должность, а не ФИО/)).toBeInTheDocument()
  })

  it('сопоставление должностью из поиска → POST match с position_key', async () => {
    const fetchMock = linking()
    renderAt('/mc/linking')
    const group = (await screen.findByText('ГД')).closest('li') as HTMLElement
    await userEvent.click(within(group).getByRole('button', { name: 'Сопоставить «ГД»' }))
    const dialog = screen.getByRole('dialog', { name: 'Сопоставить «ГД»' })
    await userEvent.type(within(dialog).getByLabelText('Найти должность'), 'генеральный')
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Выбрать: Генеральный директор' }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сопоставить' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/linking/match')).toHaveLength(1))
    expect(requests(fetchMock, 'POST', '/risk/linking/match')[0].body).toEqual({
      group_id: 'a1b2c3d4e5f60718',
      position_key: 'gd',
      external: false,
    })
    // Текст поиска не попадает в адрес страницы.
    expect(location.current).not.toContain('генеральный')
    expect(await screen.findByText(/Сопоставлено: владельцев 2/)).toBeInTheDocument()
  })

  it('«Внешняя роль» → POST match с external=true без должности', async () => {
    const fetchMock = linking()
    renderAt('/mc/linking?group=controls')
    const group = (await screen.findByText('Служба контроля')).closest('li') as HTMLElement
    expect(within(group).getByText('Неоднозначно')).toBeInTheDocument()
    await userEvent.click(
      within(group).getByRole('button', { name: 'Сопоставить «Служба контроля»' }),
    )
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Внешняя роль' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/linking/match')).toHaveLength(1))
    expect(requests(fetchMock, 'POST', '/risk/linking/match')[0].body).toEqual({
      group_id: 'b2c3d4e5f6071829',
      position_key: null,
      external: true,
    })
  })

  it('«Пересопоставить всё» → POST relink и сводка результата', async () => {
    const fetchMock = linking()
    renderAt('/mc/linking')
    await userEvent.click(await screen.findByRole('button', { name: 'Пересопоставить всё' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/risk/linking/relink')).toHaveLength(1))
    expect(await screen.findByText(/Сопоставлено: владельцев 5/)).toBeInTheDocument()
    // Отчёт перезапрошен после пересопоставления.
    await waitFor(() =>
      expect(requests(fetchMock, 'GET', '/risk/linking/report').length).toBeGreaterThan(1),
    )
  })

  it('юрлицо записи комитета → POST match-legal-entity; запомненное удаляется', async () => {
    const fetchMock = linking()
    renderAt('/mc/linking?group=legal_entities')
    const select = await screen.findByLabelText('Юрлицо для «Объект-1»')
    await waitFor(() => expect(select).toHaveValue('5'))
    await userEvent.click(screen.getByRole('button', { name: 'Сопоставить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/linking/match-legal-entity')[0]?.body).toEqual({
        group_id: 'd4e5f60718293a4b',
        legal_entity_id: 5,
      }),
    )
    const aliases = screen.getByRole('region', { name: 'Запомненные сопоставления' })
    expect(within(aliases).getByText('Генеральный директор')).toBeInTheDocument()
    await userEvent.click(
      within(aliases).getByRole('button', {
        name: 'Удалить сопоставление «Генеральный директор УК»',
      }),
    )
    await waitFor(() =>
      expect(requests(fetchMock, 'DELETE', '/risk/linking/aliases/1')).toHaveLength(1),
    )
  })

  it('процессы-разрывы показаны со статусом «Разрыв»', async () => {
    linking()
    renderAt('/mc/linking?group=processes')
    const section = await screen.findByRole('region', { name: 'Процессы' })
    const table = within(section).getByRole('table')
    expect(within(table).getByText('2.2.4')).toBeInTheDocument()
    expect(within(table).getByText('Разрыв')).toBeInTheDocument()
    expect(within(table).getByRole('link', { name: 'R-07' })).toBeInTheDocument()
  })
})

describe('карточка риска: увязка', () => {
  /** Сервер карточки R-01: PATCH и PUT меняют карточку как сервер. */
  function cardServer(initial: Partial<RiskCard> = {}) {
    let card = riskCardFixture(initial)
    const fetchMock = server({
      'GET /risk/risks/R-01': () => json(card),
      'PATCH /risk/risks/R-01': (_url, init) => {
        const body = JSON.parse(String(init?.body))
        if ('owner_position_key' in body) {
          const owner = body.owner_position_key === 'chief-engineer' ? CHIEF_ENGINEER : GD
          card = {
            ...card,
            owner_position_key: owner.key,
            owner_position: owner,
            owner_vacant: !owner.assigned,
          }
        }
        return json(card)
      },
      'PUT /risk/risks/R-01/processes': (_url, init) => {
        const { numbers } = JSON.parse(String(init?.body)) as { numbers: string[] }
        card = {
          ...card,
          process_numbers: numbers,
          processes: numbers.map((number) => {
            const known = PROCESS_PROFILES.find((p) => p.number === number && p.in_list)
            return {
              number,
              name: known?.name ?? null,
              status: known ? 'linked' : 'gap',
              origin: 'manual',
            }
          }),
        }
        return json(card)
      },
      'PUT /risk/risks/R-01/legal-entities': (_url, init) => {
        const { legal_entity_ids } = JSON.parse(String(init?.body)) as {
          legal_entity_ids: number[]
        }
        card = {
          ...card,
          legal_entity_ids,
          legal_entities: LEGAL_ENTITIES.filter((e) => legal_entity_ids.includes(e.id)),
        }
        return json(card)
      },
      'GET /risk/risks/R-01/journal': () => json([]),
    })
    return fetchMock
  }

  it('смена должности владельца → PATCH owner_position_key; вакансия — «Владелец не назначен»', async () => {
    const fetchMock = cardServer({ owner_position_key: 'gd', owner_position: GD })
    renderAt('/mc/risks/R-01?tab=owner')
    const section = await screen.findByRole('region', { name: 'Должности в оргструктуре' })
    expect(within(section).getByText('Генеральный директор')).toBeInTheDocument()
    expect(within(section).getByText('Назначен')).toBeInTheDocument()
    expect(screen.queryByText('Владелец не назначен')).not.toBeInTheDocument()

    await userEvent.click(within(section).getByRole('button', { name: 'Должность владельца' }))
    const dialog = screen.getByRole('dialog', { name: 'Должность владельца R-01' })
    await userEvent.type(within(dialog).getByLabelText('Найти должность'), 'инженер')
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Выбрать: Главный инженер' }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')[0]?.body).toEqual({
        owner_position_key: 'chief-engineer',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findAllByText('Владелец не назначен')).not.toHaveLength(0)
    expect(within(section).getByText('Главный инженер')).toBeInTheDocument()
    expect(within(section).getByText('Вакансия')).toBeInTheDocument()
  })

  it('гость: должности и связи риска без кнопок правки', async () => {
    const card = riskCardFixture({ owner_position_key: 'gd', owner_position: GD })
    const fetchMock = server(
      {
        'GET /risk/risks/R-01': () => json(card),
        'GET /risk/risks/R-01/journal': () => json([]),
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    renderAt('/mc/risks/R-01?tab=owner')
    const section = await screen.findByRole('region', { name: 'Должности в оргструктуре' })
    expect(within(section).getByText('Генеральный директор')).toBeInTheDocument()
    expect(within(section).queryByRole('button')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('привязка процессов → PUT numbers; номер вне перечня — «Разрыв»', async () => {
    const fetchMock = cardServer({ processes: [], process_numbers: [] })
    renderAt('/mc/risks/R-01?tab=processes')
    const section = await screen.findByRole('region', { name: 'Процессы' })
    expect(within(section).getByText('Связанных процессов нет')).toBeInTheDocument()
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить процессы' }))
    const dialog = screen.getByRole('dialog', { name: 'Процессы R-01' })
    await userEvent.click(
      await within(dialog).findByLabelText('2.2.1 · Обслуживание инженерных систем'),
    )
    await userEvent.click(within(dialog).getByLabelText('2.2.4 · разрыв: нет в перечне'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PUT', '/risk/risks/R-01/processes')[0]?.body).toEqual({
        numbers: ['2.2.1', '2.2.4'],
      }),
    )
    const row = (await within(section).findByRole('link', { name: '2.2.4' })).closest(
      'tr',
    ) as HTMLElement
    expect(within(row).getByText('Разрыв')).toBeInTheDocument()
    const linked = within(section).getByRole('link', { name: '2.2.1' }).closest('tr') as HTMLElement
    expect(within(linked).getByText('В перечне')).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: '2.2.4' })).toHaveAttribute(
      'href',
      '/mc/risk-processes?process=2.2.4',
    )
  })

  it('применимость к юрлицам: снять все отметки = применим ко всем (PUT [])', async () => {
    const fetchMock = cardServer({
      legal_entity_ids: [5],
      legal_entities: [LEGAL_ENTITIES[1]],
    })
    renderAt('/mc/risks/R-01?tab=processes')
    const section = await screen.findByRole('region', { name: 'Юрлица' })
    expect(within(section).getByText('ООО «Синт-Объект-1»')).toBeInTheDocument()
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить' }))
    const dialog = screen.getByRole('dialog', { name: 'Применимость R-01 к юрлицам' })
    const checkbox = within(dialog).getByLabelText('ООО «Синт-Объект-1»')
    expect(checkbox).toBeChecked()
    await userEvent.click(checkbox)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PUT', '/risk/risks/R-01/legal-entities')[0]?.body).toEqual({
        legal_entity_ids: [],
      }),
    )
    expect(await within(section).findByText('Риск применим ко всем юрлицам.')).toBeInTheDocument()
  })
})

describe('реестр: колонки и фильтры увязки', () => {
  it('«Владелец не назначен» и процесс — в адресе и в запросе', async () => {
    const fetchMock = server({
      'GET /risk/risks': () =>
        json({
          total: 1,
          items: [
            {
              ...riskListFixture(1).items[0],
              owner_position_key: 'chief-engineer',
              owner_position: CHIEF_ENGINEER,
              owner_vacant: true,
              process_numbers: ['2.2.1', '2.2.4'],
            },
          ],
        }),
    })
    renderAt('/mc/risks?process=2.2')
    const table = await screen.findByRole('table', { name: 'Реестр рисков' })
    expect(within(table).getByText('Должность владельца')).toBeInTheDocument()
    expect(within(table).getByText('Не назначен')).toBeInTheDocument()
    expect(within(table).getByText('2.2.1, 2.2.4')).toBeInTheDocument()
    expect(requests(fetchMock, 'GET', '/risk/risks')[0].url.searchParams.get('process')).toBe('2.2')
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Владелец' })).getByRole('button', {
        name: 'Владелец не назначен',
      }),
    )
    await waitFor(() => expect(location.current).toContain('owner_vacant=true'))
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/risks').some(
          (r) => r.url.searchParams.get('owner_vacant') === 'true',
        ),
      ).toBe(true),
    )
  })
})

describe('правила грейдов: кто реагирует', () => {
  it('должности auto/manual, несопоставленное и правка списка → PUT positions', async () => {
    const rule = {
      rule_no: 3,
      version_id: 1,
      version_number: '1.0',
      source: 'Обход',
      trigger: 'Замечание',
      grade_code: 'B',
      norm_term: '1 р. д.',
      responders_text: 'Главный инженер; диспетчер',
      action: 'Устранить',
      recorded_in: 'Журнал',
      risk_codes: ['R-01'],
      responder_positions: [{ ...CHIEF_ENGINEER, origin: 'auto' as const }],
      responders_unmatched: ['диспетчер'],
    }
    const fetchMock = server({
      'GET /risk/grade-rules': () => json([rule]),
      'PUT /risk/grade-rules/3/positions': () =>
        json({ ...rule, responder_positions: [{ ...GD, origin: 'manual' }] }),
    })
    renderAt('/mc/grade-rules')
    expect(await screen.findByText('Не сопоставлено: диспетчер')).toBeInTheDocument()
    expect(screen.getByText('Авто')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Должности правила № 3' }))
    const dialog = screen.getByRole('dialog', { name: 'Правило № 3: кто реагирует' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Убрать: Главный инженер' }))
    await userEvent.type(within(dialog).getByLabelText('Найти должность'), 'генеральный')
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Выбрать: Генеральный директор' }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PUT', '/risk/grade-rules/3/positions')[0]?.body).toEqual({
        position_keys: ['gd'],
      }),
    )
  })
})

describe('риски по процессам', () => {
  it('профиль по зонам; клик → панель процесса; «с подпроцессами» меняет запрос', async () => {
    const fetchMock = server({
      'GET /risk/processes/2.2/risks': (url) =>
        json(processPanelFixture(url.searchParams.get('descendants') === 'true')),
    })
    renderAt('/mc/risk-processes')
    const list = await screen.findByRole('region', { name: 'Процессы' })
    const row = (await within(list).findByRole('button', { name: '2.2' })).closest(
      'tr',
    ) as HTMLElement
    expect(within(row).getByText('Оранжевая: 1')).toBeInTheDocument()
    expect(within(row).getByText('Жёлтая: 2')).toBeInTheDocument()
    const gap = within(list).getByRole('button', { name: '2.2.4' }).closest('tr') as HTMLElement
    expect(within(gap).getByText('Разрыв')).toBeInTheDocument()

    await userEvent.click(within(list).getByRole('button', { name: '2.2' }))
    expect(location.current).toBe('/mc/risk-processes?process=2.2')
    const panel = await screen.findByRole('region', { name: 'Риски процесса 2.2' })
    const top = await within(panel).findByRole('region', { name: 'Топ-5 рисков процесса' })
    expect(
      within(top)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['R-05', 'R-02', 'R-03'])
    expect(requests(fetchMock, 'GET', '/risk/processes/2.2/risks')[0].url.search).toBe(
      '?descendants=true',
    )
    await userEvent.click(within(panel).getByLabelText('С подпроцессами'))
    await waitFor(() =>
      expect(
        within(panel)
          .getAllByRole('region', { name: 'Все риски процесса' })[0]
          .querySelectorAll('tbody tr'),
      ).toHaveLength(1),
    )
    expect(requests(fetchMock, 'GET', '/risk/processes/2.2/risks').at(-1)?.url.search).toBe('')
    expect(within(panel).getByRole('link', { name: 'Открыть в реестре рисков' })).toHaveAttribute(
      'href',
      '/mc/risks?process=2.2',
    )
  })
})

describe('срезы по подразделениям', () => {
  it('свод: узел подразделения → реестр с owner_subdivision_id', async () => {
    const fetchMock = server({
      'GET /risk/slices/subdivisions': () => json(slicesFixture()),
    })
    renderAt('/mc/risk-slices?role=owner&tree=summary')
    await userEvent.click(
      await screen.findByRole('link', { name: 'Риски узла «Дирекция» в реестре' }),
    )
    await waitFor(() => expect(location.current).toBe('/mc/risks?owner_subdivision_id=20'))
    await waitFor(() =>
      expect(
        requests(fetchMock, 'GET', '/risk/risks').some(
          (r) => r.url.searchParams.get('owner_subdivision_id') === '20',
        ),
      ).toBe(true),
    )
    const slicesCall = requests(fetchMock, 'GET', '/risk/slices/subdivisions')[0]
    expect(slicesCall.url.searchParams.get('role')).toBe('owner')
    expect(slicesCall.url.searchParams.get('tree')).toBe('summary')
  })

  it('должность → реестр с owner_position_key; «Без должности» — список рисков', async () => {
    server({ 'GET /risk/slices/subdivisions': () => json(slicesFixture()) })
    renderAt('/mc/risk-slices?tree=summary')
    expect(
      await screen.findByRole('link', { name: 'Риски узла «Генеральный директор» в реестре' }),
    ).toHaveAttribute('href', '/mc/risks?owner_position_key=gd')
    const without = screen.getByText('Без должности').closest('tr') as HTMLElement
    expect(within(without).getByRole('link', { name: 'R-03' })).toBeInTheDocument()
  })
})

describe('справочники УК', () => {
  it('ВНД, используемый рисками: удаление → 409 с текстом сервера', async () => {
    server({
      'GET /risk/vnd': () => json([vndFixture()]),
      'DELETE /risk/vnd/1': () =>
        problem(409, 'ВНД связан с рисками R-01 — удалить нельзя, переведите в архив'),
    })
    renderAt('/mc/risk-references')
    await userEvent.click(await screen.findByRole('button', { name: 'Удалить ВНД Р-2.1-01' }))
    expect(
      await screen.findByText('ВНД связан с рисками R-01 — удалить нельзя, переведите в архив'),
    ).toBeInTheDocument()
    expect(screen.getByText('Регламент технической эксплуатации')).toBeInTheDocument()
  })

  it('новый ВНД → POST /risk/vnd', async () => {
    const fetchMock = server({
      'GET /risk/vnd': () => json([]),
      'POST /risk/vnd': () => json(vndFixture({ id: 2 }), 201),
    })
    renderAt('/mc/risk-references?tab=vnd')
    await userEvent.click(await screen.findByRole('button', { name: 'Добавить ВНД' }))
    const dialog = screen.getByRole('dialog', { name: 'Новый ВНД' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await within(dialog).findByText('Укажите название')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Код'), 'Р-3.1-01')
    await userEvent.type(within(dialog).getByLabelText('Название'), 'Регламент приёмки')
    await userEvent.selectOptions(within(dialog).getByLabelText('Процесс'), '2.2.1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/vnd')[0]?.body).toMatchObject({
        code: 'Р-3.1-01',
        name: 'Регламент приёмки',
        status: 'draft',
        process_number: '2.2.1',
      }),
    )
  })

  it('назначения: должность, даты, источник; сотрудник — код, без ФИО в DOM', async () => {
    const fetchMock = server({
      'GET /risk/assignments': () =>
        json([
          assignmentFixture(),
          assignmentFixture({
            id: 2,
            source: 'manual',
            position_key: 'chief-engineer',
            position_name: 'Главный инженер',
            department: 'Служба главного инженера',
            started_on: '2026-01-01',
            ended_on: '2026-06-30',
            active: false,
            employee_code: null,
            user_login: 'engineer01',
            org_import_id: null,
            org_row_id: null,
          }),
        ]),
    })
    const view = renderAt('/mc/risk-references?tab=assignments&position=gd&active=true')
    const section = await screen.findByRole('region', { name: 'Назначения' })
    const table = await within(section).findByRole('table')
    expect(within(table).getByText('Генеральный директор · Дирекция')).toBeInTheDocument()
    expect(within(table).getByText('код T-0017')).toBeInTheDocument()
    expect(within(table).getByText('учётная запись engineer01')).toBeInTheDocument()
    expect(within(table).getByText('Оргструктура')).toBeInTheDocument()
    expect(within(table).getByText('Вручную')).toBeInTheDocument()
    expect(within(table).getByText('Назначен')).toBeInTheDocument()
    expect(within(table).getByText('Закрыто')).toBeInTheDocument()
    // Назначение из оргструктуры — только закрыть датой, без удаления.
    expect(within(table).getByRole('button', { name: 'Закрыть датой' })).toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: 'Удалить назначение № 1' })).toBeNull()
    expect(within(table).getByRole('button', { name: 'Удалить назначение № 2' })).toBeVisible()
    // Отбор по должности и действующим — параметры запроса.
    const call = requests(fetchMock, 'GET', '/risk/assignments')[0]
    expect(call.url.searchParams.get('position_key')).toBe('gd')
    expect(call.url.searchParams.get('active')).toBe('true')
    // ФИО нет ни в одной строке экрана.
    expect(view.container.textContent).not.toMatch(FIO)
    expect(document.body.textContent).not.toMatch(FIO)
  })
})

describe('карточка процесса: блок «Риски процесса»', () => {
  const processHandlers = {
    'GET /processes/tree': () => json(processTreeFixture()),
    'GET /processes/2.2/positions': () => json([]),
    'GET /risk/processes/2.2/risks': (url: URL) =>
      json(processPanelFixture(url.searchParams.get('descendants') === 'true')),
  }

  it('admin в контуре УК видит риски процесса в карточке', async () => {
    server(processHandlers)
    renderAt('/mc/processes?process=2.2')
    const panel = await processTab(await processCard('Строительство'), 'Риски')
    const risks = await within(panel).findByRole('region', { name: 'Риски процесса 2.2' })
    expect(await within(risks).findByText('Средний балл')).toBeInTheDocument()
    expect(within(risks).getAllByRole('link', { name: 'R-05' })[0]).toHaveAttribute(
      'href',
      '/mc/risks/R-05',
    )
  })

  it('гость в контуре УК видит риски процесса для чтения (ADR-22)', async () => {
    server(processHandlers, testUser({ developer: 'admin', mc: 'viewer' }))
    renderAt('/mc/processes?process=2.2')
    const panel = await processTab(await processCard('Строительство'), 'Риски')
    const risks = await within(panel).findByRole('region', { name: 'Риски процесса 2.2' })
    expect(await within(risks).findByText('Средний балл')).toBeInTheDocument()
  })
})

describe('доработки контракта S19', () => {
  const linking = (extra: Record<string, Handler> = {}) =>
    server({
      'GET /risk/linking/report': () => json(linkingReportFixture()),
      'GET /risk/linking/aliases': () => json([]),
      ...extra,
    })

  it('группа с ФИО: пометка «исправьте текст»; сопоставление уходит по group_id', async () => {
    const report = linkingReportFixture()
    report.owners = [
      {
        ...report.owners[0],
        id: 'f60718293a4b5c6d',
        text: 'ГД [ФИО скрыто]',
        has_person_name: true,
      },
    ]
    report.legal_entities = [{ ...report.legal_entities[0], has_person_name: true }]
    const fetchMock = linking({
      'GET /risk/linking/report': () => json(report),
      'POST /risk/linking/match': () => json(relinkFixture()),
      'POST /risk/linking/match-legal-entity': () => json(relinkFixture({ legal_entities: 1 })),
    })
    renderAt('/mc/linking')
    const group = (await screen.findByText('ГД [ФИО скрыто]')).closest('li') as HTMLElement
    expect(
      within(group).getByText('В тексте есть ФИО — исправьте текст в книге или карточке.'),
    ).toBeInTheDocument()
    await userEvent.click(
      within(group).getByRole('button', { name: 'Сопоставить «ГД [ФИО скрыто]»' }),
    )
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: /Генеральный директор/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сопоставить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/linking/match')[0]?.body).toEqual({
        group_id: 'f60718293a4b5c6d',
        position_key: 'gd',
        external: false,
      }),
    )
    // Замаскированный текст в запрос не уходит.
    expect(
      JSON.stringify(requests(fetchMock, 'POST', '/risk/linking/match')[0].body),
    ).not.toContain('ФИО')

    await userEvent.click(screen.getByRole('tab', { name: 'Юрлица: 1' }))
    const entity = (await screen.findByText('Объект-1')).closest('li') as HTMLElement
    expect(within(entity).getByRole('note')).toHaveTextContent('В тексте есть ФИО')
    const select = within(entity).getByLabelText('Юрлицо для «Объект-1»')
    await waitFor(() => expect(select).toHaveValue('5'))
    await userEvent.click(within(entity).getByRole('button', { name: 'Сопоставить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'POST', '/risk/linking/match-legal-entity')[0]?.body).toEqual({
        group_id: 'd4e5f60718293a4b',
        legal_entity_id: 5,
      }),
    )
  })

  it.each([
    [422, 'Должности нет в последней оргструктуре контура'],
    [404, 'Группа досопоставления не найдена — обновите отчёт'],
  ])('ответ %i на сопоставление — текст сервера в окне', async (status, detail) => {
    linking({ 'POST /risk/linking/match': () => problem(status, detail) })
    renderAt('/mc/linking')
    const group = (await screen.findByText('ГД')).closest('li') as HTMLElement
    await userEvent.click(within(group).getByRole('button', { name: 'Сопоставить «ГД»' }))
    const dialog = screen.getByRole('dialog', { name: 'Сопоставить «ГД»' })
    await userEvent.click(within(dialog).getByRole('button', { name: /Генеральный директор/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сопоставить' }))
    expect(await within(dialog).findByText(detail)).toBeInTheDocument()
  })

  it('поиск должности: вне последней оргструктуры — чип «Нет в структуре»', async () => {
    linking({
      'GET /risk/positions': () =>
        json([positionFixture({ key: 'old', name: 'Старший диспетчер', in_structure: false })]),
    })
    renderAt('/mc/linking')
    const group = (await screen.findByText('ГД')).closest('li') as HTMLElement
    await userEvent.click(within(group).getByRole('button', { name: 'Сопоставить «ГД»' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Найти должность'), 'диспетчер')
    const result = await within(dialog).findByRole('button', {
      name: 'Выбрать: Старший диспетчер',
    })
    expect(within(result).getByText('Нет в структуре')).toBeInTheDocument()
  })

  function cardApi(card: RiskCard) {
    return server({
      'GET /risk/risks/R-01': () => json(card),
      'PATCH /risk/risks/R-01': () => json(card),
    })
  }

  it('карточка: «Авто»/«Вручную» у должностей; «Снято вручную» — вернуть', async () => {
    const fetchMock = cardApi(
      riskCardFixture({
        owner_position_key: 'gd',
        owner_position: GD,
        owner_position_origin: 'manual',
        control_position_keys: ['chief-engineer'],
        control_positions: [CHIEF_ENGINEER],
        control_positions_manual: [],
        control_positions_excluded: ['dispatcher'],
      }),
    )
    renderAt('/mc/risks/R-01?tab=owner')
    const section = await screen.findByRole('region', { name: 'Должности в оргструктуре' })
    const ownerRow = within(section).getByText('Генеральный директор').closest('dd') as HTMLElement
    expect(within(ownerRow).getByText('Вручную')).toBeInTheDocument()
    const control = within(section).getByText('Главный инженер').closest('li') as HTMLElement
    expect(within(control).getByText('Авто')).toBeInTheDocument()
    const removed = within(section).getByRole('list', { name: 'Снято вручную' })
    expect(within(removed).getByText('dispatcher')).toBeInTheDocument()
    await userEvent.click(
      within(removed).getByRole('button', { name: 'Вернуть должность контроля dispatcher' }),
    )
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')[0]?.body).toEqual({
        control_position_keys: ['chief-engineer', 'dispatcher'],
      }),
    )
  })

  it('форма текста владельца: в PATCH уходит только изменённое поле', async () => {
    const fetchMock = cardApi(
      riskCardFixture({
        owner_text: 'Генеральный директор',
        control_text: 'Руководитель службы контроля [ФИО скрыто]',
        oversight_text: null,
      }),
    )
    renderAt('/mc/risks/R-01?tab=owner')
    const form = await screen.findByRole('form', { name: 'Владелец и контроль (текст книги)' })
    await userEvent.type(within(form).getByLabelText('Внешний надзор'), 'Жилищная инспекция')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')).toHaveLength(1))
    expect(requests(fetchMock, 'PATCH', '/risk/risks/R-01')[0].body).toEqual({
      oversight_text: 'Жилищная инспекция',
    })
  })

  it('назначение: код сотрудника только латиницей; ФИО в комментарии — 422 с текстом', async () => {
    const fetchMock = server({
      'GET /risk/assignments': () => json([]),
      'POST /risk/assignments': () =>
        problem(422, 'Уберите ФИО из комментария — укажите должность или орган'),
    })
    renderAt('/mc/risk-references?tab=assignments')
    await userEvent.click(await screen.findByRole('button', { name: 'Добавить назначение' }))
    const dialog = screen.getByRole('dialog', { name: 'Новое назначение' })
    await userEvent.type(within(dialog).getByLabelText('Найти должность'), 'генеральный')
    await userEvent.click(
      await within(dialog).findByRole('button', { name: 'Выбрать: Генеральный директор' }),
    )
    await userEvent.type(within(dialog).getByLabelText('Табельный код сотрудника'), 'Т-17')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(dialog).findByText('Только латиница, цифры и знаки - . /'),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/assignments')).toHaveLength(0)

    await userEvent.clear(within(dialog).getByLabelText('Табельный код сотрудника'))
    await userEvent.type(within(dialog).getByLabelText('Табельный код сотрудника'), 'T-17')
    await userEvent.type(within(dialog).getByLabelText('Комментарий'), 'временно')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(dialog).findByText('Уберите ФИО из комментария — укажите должность или орган'),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/risk/assignments')[0].body).toEqual({
      position_key: 'gd',
      started_on: null,
      ended_on: null,
      employee_code: 'T-17',
      comment: 'временно',
    })
  })

  it('процесс без родителя (parent_number = null) — на верхнем уровне дерева', async () => {
    server({
      'GET /risk/processes': () =>
        json([
          processProfileFixture({
            number: '9.1',
            name: 'Вне дерева',
            parent_number: null,
            depth: 2,
          }),
          ...PROCESS_PROFILES,
        ]),
    })
    renderAt('/mc/risk-processes')
    const orphan = await screen.findByRole('button', { name: '9.1' })
    expect(orphan.closest('[data-level]')).toHaveAttribute('data-level', '0')
    expect(screen.getByRole('button', { name: '2.2.1' }).closest('[data-level]')).toHaveAttribute(
      'data-level',
      '2',
    )
  })
})

describe('отчёты загрузок: увязка рисков', () => {
  const orgReport = {
    new: [],
    missing: [],
    changed: [],
    unchanged: 10,
    invalid_emails: 0,
    matrix_links: 0,
    matrix_not_found: [],
    matrix_self: [],
    matrix_conflicts: [],
    matrix_ambiguous: [],
  }
  const processReport = {
    new: [],
    removed: [],
    changed: [],
    unchanged: 5,
    errors: [],
    edits_kept: [],
    kept_columns: [],
    roles_text_only: [],
    warnings: [],
    orphans: [],
    flows: flowsReport(),
    control_points: pointsReport(),
    conditions: conditionsReport(),
    stages: stagesReport(),
    roles: rolesReport(),
  }

  it('risk_linking = null (контур Застройщика) — отчёты без блока увязки', () => {
    render(
      <MemoryRouter>
        <ReconciliationReport
          report={{ ...orgReport, risk_linking: null }}
          canEdit={false}
          onAssign={vi.fn()}
        />
        <ProcessImportReport report={{ ...processReport, risk_linking: null }} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('region', { name: 'Отчёт сверки' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Отчёт сверки процессов' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Увязка рисков' })).not.toBeInTheDocument()
  })

  it('admin: сводка назначений и досопоставления', () => {
    render(
      <MemoryRouter>
        <ReconciliationReport
          report={{
            ...orgReport,
            risk_linking: {
              assignments: { opened: 3, closed: 1, kept: 5, vacancies: 2 },
              relink: relinkFixture(),
            },
          }}
          canEdit
          onAssign={vi.fn()}
        />
      </MemoryRouter>,
    )
    const block = screen.getByRole('region', { name: 'Увязка рисков' })
    expect(within(block).getByText(/новых 3, закрыто 1, сохранено 5, вакансий 2/)).toBeVisible()
    expect(within(block).getByText(/Сопоставлено: владельцев 2/)).toBeVisible()
    expect(within(block).getByText(/Процессы-разрывы: 2.2.4/)).toBeVisible()
  })

  it('гость (УК): отчёт из истории загрузок — со сводкой увязки рисков (ADR-22)', async () => {
    const report = {
      ...orgReport,
      risk_linking: {
        assignments: { opened: 3, closed: 1, kept: 5, vacancies: 2 },
        relink: relinkFixture(),
      },
    }
    mockApi({
      'GET /auth/me': () => json(testUser('viewer', ['mc'])),
      'GET /imports/org': () =>
        json([
          {
            id: 1,
            file_name: 'синт_оргструктура.xlsx',
            structure_date: null,
            rows_count: 10,
            report,
          },
        ]),
      'GET /imports/org/1/report': () => json(report),
      'GET /imports/processes': () => json([]),
      'GET /risk/imports': () => json([]),
    })
    renderApp('/mc/imports')
    await userEvent.click(await screen.findByRole('button', { name: 'Показать отчёт' }))
    const block = await screen.findByRole('region', { name: 'Увязка рисков' })
    expect(within(block).getByText(/новых 3, закрыто 1, сохранено 5, вакансий 2/)).toBeVisible()
    expect(within(block).getByText(/Сопоставлено: владельцев 2/)).toBeVisible()
  })
})
