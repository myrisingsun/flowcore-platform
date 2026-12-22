import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HomeSummary } from '../src/api/home'
import {
  developerSummary,
  mcAdminSummary,
  mcNotLoadedSummary,
  mcViewerSummary,
} from './fixtures/home'
import { contourOf, json, problem, renderApp, testUser } from './helpers'

const BOTH = testUser('admin', ['developer', 'mc'])

/** /auth/me и /home/summary; остальные запросы разделов — 404 (главной они не нужны). */
function api(summary: HomeSummary, user: ReturnType<typeof testUser> = BOTH) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return json(user)
    if (url.endsWith('/home/summary')) return json(summary)
    return problem(404, 'Не найдено')
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** matchMedia: ширина окна и предпочтение «меньше движения». */
function media(width: number, reduce = false) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    const max = /max-width:\s*(\d+)px/.exec(query)
    const matches = query.includes('prefers-reduced-motion')
      ? reduce
      : min
        ? width >= Number(min[1])
        : max
          ? width <= Number(max[1])
          : false
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
  })
}

const grid = () => document.querySelector('[data-columns]') as HTMLElement
const card = (name: string) => screen.getByRole('article', { name })

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('главная Застройщика', () => {
  it('шапка без ФИО, блок расчёта и последние запросы со ссылками на результат', async () => {
    const fetchMock = api(developerSummary())
    renderApp('/developer')
    expect(await screen.findByRole('heading', { name: 'Главная · Застройщик' })).toBeVisible()
    expect(screen.getByText(/Вы вошли как администратор/)).toBeInTheDocument()
    expect(await screen.findByText(/Данные на 20\.10\.2026/)).toBeInTheDocument()
    // ФИО текущего пользователя есть только в шапке приложения, не на главной
    const page = screen.getByRole('heading', { name: 'Главная · Застройщик' }).closest('header')
      ?.parentElement as HTMLElement
    expect(page).not.toHaveTextContent('Синт-Пользователь Один')

    const calc = card('Расчёт численности')
    expect(within(calc).getByText('Запросов за 2026 год')).toBeInTheDocument()
    expect(within(calc).getByText('15')).toBeInTheDocument()
    expect(within(calc).getByText('+71')).toBeInTheDocument()
    expect(within(calc).getByText('+73,40')).toBeInTheDocument()
    expect(
      within(calc).getByRole('link', { name: 'Расчёт численности: открыть реестр запросов' }),
    ).toHaveAttribute('href', '/developer/requests')
    expect(within(calc).getByRole('link', { name: /Запрос З-041/ })).toHaveAttribute(
      'href',
      '/developer/versions/905',
    )
    // Без версии — экран результата запроса
    expect(within(calc).getByRole('link', { name: /Запрос З-040/ })).toHaveAttribute(
      'href',
      '/developer/requests/40/result',
    )
    // Длинное название — обрезка с полным текстом в подсказке
    expect(within(calc).getByTitle(/очень длинное название объекта/)).toBeInTheDocument()

    expect(card('Оргструктура')).toHaveTextContent('1 284')
    expect(
      within(card('Процессы')).getByRole('link', { name: /Средняя зрелость процессов/ }),
    ).toHaveAttribute('href', '/developer/maturity')
    expect(within(card('Процессы')).getByRole('link', { name: /ИТ-зрелость/ })).toHaveAttribute(
      'href',
      '/developer/it-maturity',
    )
    expect(card('ИТ-системы')).toHaveTextContent('34')
    expect(card('Последние изменения')).toHaveTextContent('Должность P-0012')
    expect(screen.queryByRole('article', { name: 'Риски' })).toBeNull()

    const summary = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/home/summary'))
    expect(contourOf(summary?.[1])).toBe('developer')
  })

  it('клик по карточке ведёт в раздел', async () => {
    api(developerSummary())
    renderApp('/developer')
    await userEvent.click(
      await screen.findByRole('link', { name: 'ИТ-системы: открыть справочник' }),
    )
    expect(await screen.findByRole('heading', { name: 'ИТ-системы', level: 1 })).toBeVisible()
  })
})

describe('главная Застройщика · риски (ADR-39)', () => {
  const withRisks = (risks: HomeSummary['risks']): HomeSummary => ({
    ...developerSummary(),
    risks,
  })
  const sectionTitles = () =>
    Array.from(document.querySelectorAll('[data-section] > header h3')).map((h) => h.textContent)

  it('API отдаёт risks — блоки рисков и контроля со ссылками контура Застройщика', async () => {
    api(withRisks(mcAdminSummary().risks))
    renderApp('/developer')
    const risks = await screen.findByRole('article', { name: 'Риски' })
    expect(risks).toHaveTextContent('51')
    expect(within(risks).getByRole('link', { name: /^Оранжевая: 16 рисков/ })).toHaveAttribute(
      'href',
      '/developer/risks?zone=orange',
    )
    expect(
      within(card('Тепловая карта')).getByRole('link', { name: /^B4: 6 рисков/ }),
    ).toHaveAttribute('href', '/developer/risks?priority=B4')
    expect(
      within(card('Исполнение')).getByRole('link', { name: /^Просрочено мероприятий: 14/ }),
    ).toHaveAttribute('href', '/developer/risk-actions?overdue=true')
    expect(
      within(card('Досопоставление')).getByRole('link', { name: /^Владельцы: несопоставлено 4/ }),
    ).toHaveAttribute('href', '/developer/linking?group=owners')
    for (const name of ['Без плана', 'Флаги и вопросы', 'Мои задачи', 'Комитет', 'Уведомления'])
      expect(card(name)).toBeInTheDocument()
    // расчёт численности остаётся первым, затем риски
    expect(card('Расчёт численности')).toBeInTheDocument()
    expect(sectionTitles().slice(0, 3)).toEqual([
      'Расчёт численности',
      'Риски',
      'Исполнение и контроль',
    ])
  })

  it('книга рисков не загружена — пустое состояние со ссылкой на загрузки Застройщика', async () => {
    api(withRisks(mcNotLoadedSummary().risks))
    renderApp('/developer')
    const empty = await screen.findByRole('article', { name: 'Книга рисков не загружена' })
    expect(within(empty).getByRole('link')).toHaveAttribute(
      'href',
      '/developer/imports#risk-matrix',
    )
    expect(screen.queryByRole('article', { name: 'Тепловая карта' })).toBeNull()
  })

  it('сохранённое расположение без секций рисков — новые секции встают в конец', async () => {
    localStorage.setItem(
      'headcount.home.layout.developer',
      JSON.stringify({
        sections: ['processes', 'calc', 'org', 'changes'],
        blocks: { calc: ['requests'], org: ['structure'], processes: ['processes', 'it-systems'] },
      }),
    )
    api(withRisks(mcAdminSummary().risks))
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Риски' })
    expect(sectionTitles()).toEqual([
      'Процессы и ИТ',
      'Расчёт численности',
      'Организация',
      'Изменения',
      'Риски',
      'Исполнение и контроль',
    ])
  })
})

describe('главная УК', () => {
  it('admin: блоки рисков, зоны и ячейки тепловой карты ведут в реестр с фильтром', async () => {
    api(mcAdminSummary())
    renderApp('/mc')
    expect(
      await screen.findByRole('heading', { name: 'Главная · Управляющая компания' }),
    ).toBeVisible()

    const risks = await screen.findByRole('article', { name: 'Риски' })
    expect(risks).toHaveTextContent('51')
    expect(within(risks).getByRole('link', { name: /^Оранжевая: 16 рисков/ })).toHaveAttribute(
      'href',
      '/mc/risks?zone=orange',
    )
    const heat = card('Тепловая карта')
    expect(
      within(heat).getByRole('link', { name: /^B4: 6 рисков, зона: Оранжевая/ }),
    ).toHaveAttribute('href', '/mc/risks?priority=B4')
    // Пустая ячейка — не ссылка
    expect(within(heat).queryByRole('link', { name: /^C3:/ })).toBeNull()
    expect(within(card('Без плана')).getByRole('link')).toHaveAttribute(
      'href',
      '/mc/risks?no_plan=true',
    )
    const execution = card('Исполнение')
    expect(execution).toHaveTextContent('87')
    expect(
      within(execution).getByRole('link', { name: /^Просрочено мероприятий: 14/ }),
    ).toHaveAttribute('href', '/mc/risk-actions?overdue=true')
    expect(within(execution).getByRole('link', { name: /^Без ответственного: 5/ })).toHaveAttribute(
      'href',
      '/mc/risk-actions?has_responsible=false',
    )
    expect(card('Мои задачи')).toHaveTextContent('23')
    expect(
      within(card('Комитет')).getByRole('link', { name: /Ближайшее заседание 05\.11\.2026/ }),
    ).toHaveAttribute('href', '/mc/committee/12')
    expect(card('Уведомления')).toHaveTextContent('3')
    expect(
      within(card('Досопоставление')).getByRole('link', { name: /^Владельцы: несопоставлено 4/ }),
    ).toHaveAttribute('href', '/mc/linking?group=owners')
    const flags = card('Флаги и вопросы')
    expect(
      within(flags).getByRole('link', { name: /^Открытых вопросов калибровки: 3/ }),
    ).toHaveAttribute('href', '/mc/questions?status=open')
    // Общие блоки — как у Застройщика, блока расчёта нет
    expect(card('Оргструктура')).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Расчёт численности' })).toBeNull()
  })

  it('клик по зоне открывает реестр рисков с фильтром зоны', async () => {
    api(mcAdminSummary())
    renderApp('/mc')
    await userEvent.click(await screen.findByRole('link', { name: /^Оранжевая: 16 рисков/ }))
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    await waitFor(() =>
      expect(within(nav).getByRole('link', { name: 'Реестр рисков' })).toHaveAttribute(
        'aria-current',
        'page',
      ),
    )
  })

  it('не admin (risks = null): блоков рисков нет', async () => {
    api(mcViewerSummary(), testUser('viewer', ['mc']))
    renderApp('/mc')
    expect(await screen.findByRole('article', { name: 'Оргструктура' })).toBeInTheDocument()
    expect(screen.getByText(/Вы вошли как гость/)).toBeInTheDocument()
    for (const name of ['Риски', 'Тепловая карта', 'Исполнение', 'Книга рисков не загружена'])
      expect(screen.queryByRole('article', { name })).toBeNull()
  })

  it('книга рисков не загружена — пустое состояние со ссылкой на загрузки', async () => {
    api(mcNotLoadedSummary())
    renderApp('/mc')
    // available=false без error — пустое состояние, а не ошибка
    const empty = await screen.findByRole('article', { name: 'Книга рисков не загружена' })
    expect(within(empty).queryByRole('alert')).toBeNull()
    expect(within(empty).getByRole('link')).toHaveAttribute('href', '/mc/imports#risk-matrix')
    expect(screen.queryByRole('article', { name: 'Тепловая карта' })).toBeNull()
  })

  it('ошибка блока — сообщение в блоке, остальные блоки видны', async () => {
    const summary = mcAdminSummary()
    summary.structure = {
      ...summary.structure,
      available: false,
      error: 'Сервис структуры недоступен',
    }
    api(summary)
    renderApp('/mc')
    const structure = await screen.findByRole('article', { name: 'Оргструктура' })
    expect(within(structure).getByRole('alert')).toHaveTextContent('Сервис структуры недоступен')
    expect(card('Риски')).toHaveTextContent('51')
    expect(card('ИТ-системы')).toHaveTextContent('34')
  })
})

describe('плашка «Начало работы» (спринт 54)', () => {
  const step = (id: string, required: boolean, done: boolean) => ({
    id,
    required,
    done,
    count: done ? 1 : 0,
    updated_at: null,
    missing: [],
  })
  const steps = (settings: boolean, request: boolean) => [
    step('org', true, true),
    step('processes', true, true),
    step('fm', false, false),
    step('settings', true, settings),
    step('request', true, request),
  ]
  const setup = (body: () => Response, user = BOTH) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) return json(user)
        if (url.endsWith('/home/summary')) return json(developerSummary())
        if (url.endsWith('/home/readiness')) return body()
        return problem(404, 'Не найдено')
      }),
    )
  const banner = () => screen.queryByRole('region', { name: 'Начало работы' })
  const readiness = (settings: boolean, request: boolean) => () =>
    json({ contour: 'developer', steps: steps(settings, request) })

  it('считает обязательные шаги, называет следующий и ведёт на страницу', async () => {
    setup(readiness(false, false))
    renderApp('/developer')
    const region = await screen.findByRole('region', { name: 'Начало работы' })
    expect(region).toHaveTextContent(
      'Заполнено 2 из 4. Следующий шаг: Драйверы и параметры портфеля',
    )
    await userEvent.click(within(region).getByRole('link', { name: 'Открыть «Начало работы»' }))
    expect(await screen.findByRole('list', { name: 'Порядок заполнения' })).toBeInTheDocument()
  })

  it('гостю — «Как устроен сервис» без счёта шагов', async () => {
    setup(readiness(false, false), testUser('viewer'))
    renderApp('/developer')
    const region = await screen.findByRole('region', { name: 'Начало работы' })
    expect(within(region).getByRole('link', { name: 'Как устроен сервис' })).toHaveAttribute(
      'href',
      '/developer/guide',
    )
    expect(region).not.toHaveTextContent('Заполнено')
  })

  it('всё обязательное выполнено или состояние не загрузилось — плашки нет, Главная цела', async () => {
    for (const body of [readiness(true, true), () => problem(500, 'Сервис недоступен')]) {
      setup(body)
      const { unmount, queryClient } = renderApp('/developer')
      expect(await screen.findByRole('article', { name: 'Оргструктура' })).toBeInTheDocument()
      await waitFor(() =>
        expect(queryClient.getQueryState(['developer', 'home', 'readiness'])?.status).toMatch(
          /success|error/,
        ),
      )
      expect(banner()).toBeNull()
      unmount()
    }
  })
})

describe('движение и сетка', () => {
  it('reduced-motion: без анимации, числа сразу итоговые', async () => {
    media(1440, true)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    expect(grid()).toHaveAttribute('data-motion', 'off')
    expect(card('Риски')).toHaveTextContent('51')
  })

  it('без reduced-motion: анимации включены, count-up доходит до итогового числа', async () => {
    media(1440, false)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    expect(grid()).toHaveAttribute('data-motion', 'on')
    await waitFor(() => expect(within(card('Риски')).getAllByText('51').length).toBeGreaterThan(0))
  })

  it('дельты со знаком — без count-up: сразу итог, без промежуточных «+0»', async () => {
    media(1440, false)
    api(developerSummary())
    renderApp('/developer')
    const calc = await screen.findByRole('article', { name: 'Расчёт численности' })
    expect(grid()).toHaveAttribute('data-motion', 'on')
    expect(within(calc).getByText('+71')).toBeInTheDocument()
    expect(within(calc).getByText('+73,40')).toBeInTheDocument()
    expect(within(calc).queryByText(/^\+0/)).toBeNull()
  })

  it.each([
    [375, '1'],
    [600, '2'],
    [900, '2'],
    [1100, '3'],
    [1440, '4'],
  ])('ширина %i — колонок %s', async (width, columns) => {
    media(width, true)
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Оргструктура' })
    expect(grid()).toHaveAttribute('data-columns', columns)
  })

  it('ошибка сводки целиком — сообщение и повтор', async () => {
    let fail = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) return json(BOTH)
        if (url.endsWith('/home/summary'))
          return fail ? problem(500, 'Сводка временно недоступна') : json(developerSummary())
        return problem(404, 'Не найдено')
      }),
    )
    renderApp('/developer')
    expect(await screen.findByText('Сводка временно недоступна')).toBeInTheDocument()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('article', { name: 'Расчёт численности' })).toBeInTheDocument()
  })
})
