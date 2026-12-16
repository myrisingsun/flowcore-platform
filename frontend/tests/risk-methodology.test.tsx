import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RiskVersion, RiskVersionBrief } from '../src/api/risk'
import {
  briefFixture,
  dictionaryFixture,
  draftFixture,
  impactFixture,
  NON_MONOTONIC,
  versionFixture,
} from './fixtures/riskMethodology'
import { contourOf, json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const ADMIN_MC = testUser('admin', ['developer', 'mc'])
const PUBLISHED = briefFixture()
const DRAFT: RiskVersionBrief = briefFixture({
  id: 2,
  number: '1.1',
  status: 'draft',
  published_at: null,
  comment: null,
  based_on_id: 1,
})
const M = '/risk/methodology'

function handlers(
  { versions = [PUBLISHED], extra = {} }: { versions?: RiskVersionBrief[]; extra?: object } = {},
  user = ADMIN_MC,
) {
  return mockApi({
    'GET /auth/me': () => json(user),
    'GET /requests': () => json({ items: [], total: 0 }),
    [`GET ${M}/versions`]: () => json(versions),
    [`GET ${M}/versions/1`]: () => json(versionFixture()),
    [`GET ${M}/versions/2`]: () => json(draftFixture()),
    ...extra,
  })
}

const calls = (fetchMock: ReturnType<typeof mockApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === `/api/v1${path}` && (init?.method ?? 'GET') === method,
  )

const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body))

const map = () => screen.findByRole('group', { name: 'Карта зон 5×5' })

describe('меню и доступ', () => {
  it('пункт «Методология» есть в разделе «Риски» контура УК', async () => {
    handlers()
    renderApp('/mc/requests')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Методология' })).toHaveAttribute(
      'href',
      '/mc/methodology',
    )
  })

  it('в контуре Застройщика — пункт и раздел методологии, запросы с X-Contour: developer', async () => {
    const fetchMock = handlers()
    renderApp('/developer/methodology')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Методология' })).toHaveAttribute(
      'href',
      '/developer/methodology',
    )
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('/risk/methodology/versions')),
      ).toBe(true),
    )
    expect(screen.queryByText('Модуль рисков недоступен в этом контуре')).not.toBeInTheDocument()
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/risk/'))
    expect(new Set(calls.map(([, init]) => contourOf(init)))).toEqual(new Set(['developer']))
  })

  it('гость в контуре УК: пункты «Риски» в меню есть, методология — только просмотр (ADR-22)', async () => {
    const fetchMock = handlers(
      {
        versions: [DRAFT, PUBLISHED],
        extra: { [`GET /risk/dictionaries/sources`]: () => json(dictionaryFixture()) },
      },
      testUser({ developer: 'admin', mc: 'viewer' }),
    )
    renderApp('/mc/methodology')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Методология' })).toHaveAttribute(
      'href',
      '/mc/methodology',
    )
    expect(within(nav).getByRole('link', { name: 'Реестр рисков' })).toBeInTheDocument()

    // Черновик открывается для чтения: ячейки карты — не кнопки, действий с черновиком нет.
    const grid = await map()
    expect(grid.querySelectorAll('[data-zone]')).toHaveLength(25)
    expect(within(grid).queryByRole('button')).not.toBeInTheDocument()
    expect(
      screen.getByText('Только просмотр: методологию меняют администратор и пользователь.'),
    ).toBeInTheDocument()
    for (const name of ['Создать черновик', 'Анализ влияния', 'Опубликовать', 'Удалить черновик'])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить в Excel' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Справочники' }))
    const first = dictionaryFixture()[0].name
    expect(await screen.findByText(first)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Добавить значение' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: `Переименовать «${first}»` }),
    ).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })
})

describe('опубликованная версия', () => {
  it('карта 5×5: уровни по строкам, A→E по колонкам; код, балл, зона; X-Contour: mc', async () => {
    const fetchMock = handlers()
    renderApp('/mc/methodology')
    const grid = await map()
    const cells = grid.querySelectorAll('[data-zone]')
    expect(cells).toHaveLength(25)
    // как лист 2 книги: строки — уровни 1→5, колонки — A→E; E5 — правый нижний угол
    expect(Array.from(cells, (c) => c.querySelector('span')?.textContent).slice(0, 6)).toEqual([
      'A1',
      'B1',
      'C1',
      'D1',
      'E1',
      'A2',
    ])
    expect(cells[24]).toHaveTextContent('E5')
    expect(within(grid).getByText('Последствия ↓ / Вероятность →')).toBeInTheDocument()
    // A5: балл 5 — оранжевая; C2: балл 6 — жёлтая (зона только по карте)
    const a5 = within(grid).getByText('A5').parentElement as HTMLElement
    expect(a5).toHaveAttribute('data-zone', 'orange')
    expect(a5).toHaveTextContent('балл 5')
    expect(a5).toHaveTextContent('Оранжевая')
    const c2 = within(grid).getByText('C2').parentElement as HTMLElement
    expect(c2).toHaveAttribute('data-zone', 'yellow')
    expect(c2).toHaveTextContent('балл 6')
    expect(screen.getByText(/Предупреждений нет/)).toBeInTheDocument()
    const [, init] = calls(fetchMock, 'GET', `${M}/versions/1`)[0]
    expect(contourOf(init)).toBe('mc')
  })

  it('только чтение: ячейки не кнопки, нет «Сохранить», «Опубликовать», «Удалить черновик»', async () => {
    handlers()
    renderApp('/mc/methodology')
    await map()
    expect(screen.queryByRole('button', { name: /Сменить зону/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Активная версия — только/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Опубликовать' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Анализ влияния' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Удалить черновик' })).not.toBeInTheDocument()
    for (const tab of ['Шкалы', 'Зоны', 'Грейды и правила', 'Параметры рейтинга']) {
      await userEvent.click(screen.getByRole('tab', { name: tab }))
      expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    }
  })

  it('шкалы: критерии, пороги ФИН в ₽ по-русски, вероятность с рангом', async () => {
    handlers()
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Шкалы' }))
    expect(screen.getByText('Критерий ФИН-3')).toBeInTheDocument()
    const fin = screen.getByRole('region', { name: 'Пороги ФИН, ₽' })
    const level5 = within(fin).getByText('свыше 100 млн ₽').closest('tr') as HTMLElement
    expect(
      within(level5)
        .getAllByRole('cell')
        .map((c) => c.textContent?.replace(/\s/g, ' ')),
    ).toEqual(['5', '100 000 000 ₽', '—', 'свыше 100 млн ₽'])
    const probability = screen.getByRole('region', { name: 'Шкала вероятности' })
    const row = within(probability).getByText('Определение E').closest('tr') as HTMLElement
    expect(within(row).getAllByRole('cell')[1]).toHaveTextContent('5')
  })

  it('предупреждения карты показаны списком', async () => {
    handlers({
      extra: { [`GET ${M}/versions/1`]: () => json(versionFixture({ warnings: [NON_MONOTONIC] })) },
    })
    renderApp('/mc/methodology')
    const warnings = await screen.findByRole('region', { name: 'Предупреждения карты' })
    expect(warnings).toHaveTextContent('Зона понижается с ростом уровня последствий: B2 → B3')
  })

  it('«Создать черновик»: POST /drafts, затем открыт черновик', async () => {
    let versions = [PUBLISHED]
    const fetchMock = handlers({
      extra: {
        [`GET ${M}/versions`]: () => json(versions),
        [`POST ${M}/drafts`]: () => {
          versions = [DRAFT, PUBLISHED]
          return json(draftFixture(), 201)
        },
      },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
    expect(await screen.findByRole('button', { name: 'Опубликовать' })).toBeInTheDocument()
    expect(calls(fetchMock, 'POST', `${M}/drafts`)).toHaveLength(1)
    expect(screen.getByRole('combobox', { name: 'Версия методологии' })).toHaveValue('2')
    expect(screen.getByRole('button', { name: 'Создать черновик' })).toBeDisabled()
    expect(await screen.findByText('Создан черновик 1.1')).toBeInTheDocument()
  })

  it('409 при создании черновика — текст сервера', async () => {
    handlers({
      extra: { [`POST ${M}/drafts`]: () => problem(409, 'Черновик уже существует: 1.1') },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('button', { name: 'Создать черновик' }))
    expect(await screen.findByText('Черновик уже существует: 1.1')).toBeInTheDocument()
  })
})

describe('черновик', () => {
  const draftHandlers = (extra = {}) => handlers({ versions: [DRAFT, PUBLISHED], extra })

  it('открывается по умолчанию; клик по ячейке шлёт PUT zone-map со следующей зоной', async () => {
    let saved: RiskVersion = draftFixture()
    const fetchMock = draftHandlers({
      [`PUT ${M}/drafts/2/zone-map/C2`]: (init?: RequestInit) => {
        const { zone_code } = JSON.parse(String(init?.body))
        saved = draftFixture({
          zone_map: versionFixture({}, { C2: zone_code }).zone_map,
          warnings: [NON_MONOTONIC],
        })
        return json(saved)
      },
      [`GET ${M}/versions/2`]: () => json(saved),
    })
    renderApp('/mc/methodology')
    const grid = await map()
    expect(screen.getByRole('combobox', { name: 'Версия методологии' })).toHaveValue('2')
    await userEvent.click(
      within(grid).getByRole('button', { name: 'C2, балл 6, зона: Жёлтая. Сменить зону' }),
    )
    await waitFor(() =>
      expect(
        within(grid).getByRole('button', { name: 'C2, балл 6, зона: Оранжевая. Сменить зону' }),
      ).toHaveAttribute('data-zone', 'orange'),
    )
    const [put] = calls(fetchMock, 'PUT', `${M}/drafts/2/zone-map/C2`)
    expect(bodyOf(put)).toEqual({ zone_code: 'orange' })
    expect(contourOf(put[1] as RequestInit)).toBe('mc')
    expect(
      screen.getByText('Зона понижается с ростом уровня последствий: B2 → B3'),
    ).toBeInTheDocument()
  })

  it('красная ячейка по кругу становится зелёной', async () => {
    const fetchMock = draftHandlers({
      [`PUT ${M}/drafts/2/zone-map/E5`]: () => json(draftFixture()),
    })
    renderApp('/mc/methodology')
    const grid = await map()
    await userEvent.click(within(grid).getByRole('button', { name: /^E5, балл 25/ }))
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', `${M}/drafts/2/zone-map/E5`)).toHaveLength(1),
    )
    expect(bodyOf(calls(fetchMock, 'PUT', `${M}/drafts/2/zone-map/E5`)[0])).toEqual({
      zone_code: 'green',
    })
  })

  it('правка опубликованной (409) — текст ошибки под картой', async () => {
    draftHandlers({
      [`PUT ${M}/drafts/2/zone-map/A1`]: () =>
        problem(409, 'Версия опубликована: изменения только через черновик'),
    })
    renderApp('/mc/methodology')
    const grid = await map()
    await userEvent.click(within(grid).getByRole('button', { name: /^A1,/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Версия опубликована: изменения только через черновик',
    )
  })

  it('анализ влияния: счётчики и таблица «было / стало» с чипами зон', async () => {
    draftHandlers({ [`GET ${M}/drafts/2/impact`]: () => json(impactFixture()) })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('button', { name: 'Анализ влияния' }))
    const dialog = await screen.findByRole('dialog', { name: 'Анализ влияния: черновик 1.1' })
    const counters = await within(dialog).findByRole('group', { name: 'Итоги анализа влияния' })
    expect(within(counters).getByText('Оценок рисков').nextElementSibling).toHaveTextContent('51')
    expect(within(counters).getByText('Меняют зону').nextElementSibling).toHaveTextContent('1')
    const row = within(dialog).getByText('R-03').closest('tr') as HTMLElement
    expect(row).toHaveTextContent('C2 → C2')
    expect(row).toHaveTextContent('6 → 6')
    expect(within(row).getByText('Жёлтая')).toBeInTheDocument()
    expect(within(row).getByText('Оранжевая')).toBeInTheDocument()
  })

  it('публикация: комментарий обязателен; POST с комментарием и протоколом', async () => {
    let versions = [DRAFT, PUBLISHED]
    const published = draftFixture({
      status: 'published',
      published_at: '2026-10-17',
      comment: 'Пересмотр карты',
      protocol_ref: 'Протокол № 4',
    })
    const fetchMock = draftHandlers({
      [`GET ${M}/versions`]: () => json(versions),
      [`GET ${M}/drafts/2/impact`]: () => json(impactFixture()),
      [`GET ${M}/versions/2`]: () =>
        json(versions[0].status === 'draft' ? draftFixture() : published),
      [`POST ${M}/drafts/2/publish`]: () => {
        versions = [
          briefFixture({ ...DRAFT, status: 'published', comment: 'Пересмотр карты' }),
          briefFixture({ status: 'archived' }),
        ]
        return json(published)
      },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))
    const dialog = await screen.findByRole('dialog', { name: 'Публикация черновика 1.1' })
    expect(
      await within(dialog).findByText('Анализ влияния: оценок 51, меняются 1, меняют зону 1.'),
    ).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Опубликовать' }))
    expect(await within(dialog).findByText('Укажите комментарий к публикации')).toBeInTheDocument()
    expect(calls(fetchMock, 'POST', `${M}/drafts/2/publish`)).toHaveLength(0)

    await userEvent.type(within(dialog).getByLabelText('Комментарий'), 'Пересмотр карты')
    await userEvent.type(
      within(dialog).getByLabelText('Ссылка на протокол комитета'),
      'Протокол № 4',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Опубликовать' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Публикация черновика 1.1' })).toBeNull(),
    )
    expect(bodyOf(calls(fetchMock, 'POST', `${M}/drafts/2/publish`)[0])).toEqual({
      comment: 'Пересмотр карты',
      protocol_ref: 'Протокол № 4',
      number: null,
    })
    expect(await screen.findByText('Версия 1.1 опубликована')).toBeInTheDocument()
    expect(await screen.findByText(/Активная версия — только/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Сменить зону/ })).not.toBeInTheDocument()
  })

  it('лимиты API: комментарий длиннее 2000 символов не отправляется', async () => {
    const fetchMock = draftHandlers({ [`GET ${M}/drafts/2/impact`]: () => json(impactFixture()) })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))
    const dialog = await screen.findByRole('dialog', { name: 'Публикация черновика 1.1' })
    await userEvent.click(within(dialog).getByLabelText('Комментарий'))
    await userEvent.paste('а'.repeat(2001))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Опубликовать' }))
    expect(await within(dialog).findByText('Не длиннее 2 000 символов')).toBeInTheDocument()
    expect(calls(fetchMock, 'POST', `${M}/drafts/2/publish`)).toHaveLength(0)
  })

  it('лимиты API: нормо-срок грейда больше 100 000 не отправляется', async () => {
    const fetchMock = draftHandlers()
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Грейды и правила' }))
    const value = screen.getByLabelText('Нормо-срок грейда A')
    await userEvent.clear(value)
    await userEvent.type(value, '100001')
    const form = screen.getByRole('form', { name: 'Грейды' })
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(form).findByText('Нормо-срок — целое число от 1 до 100 000'),
    ).toBeInTheDocument()
    expect(calls(fetchMock, 'PUT', `${M}/drafts/2/grades`)).toHaveLength(0)
  })

  it('удаление черновика: DELETE и возврат к опубликованной версии', async () => {
    let versions = [DRAFT, PUBLISHED]
    const fetchMock = draftHandlers({
      [`GET ${M}/versions`]: () => json(versions),
      [`DELETE ${M}/drafts/2`]: () => {
        versions = [PUBLISHED]
        return new Response(null, { status: 204 })
      },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('button', { name: 'Удалить черновик' }))
    const dialog = await screen.findByRole('dialog', { name: 'Удалить черновик?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Версия методологии' })).toHaveValue('1'),
    )
    expect(calls(fetchMock, 'DELETE', `${M}/drafts/2`)).toHaveLength(1)
  })

  it('шкала вероятности: повтор ранга не отправляется; верная правка — PUT списком', async () => {
    const fetchMock = draftHandlers({
      [`PUT ${M}/drafts/2/probability`]: () => json(draftFixture()),
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Шкалы' }))
    const form = screen.getByRole('form', { name: 'Шкала вероятности' })
    const rank = within(form).getByLabelText('Ранг A')
    await userEvent.clear(rank)
    await userEvent.type(rank, '2')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    expect(await within(form).findByText('Ранги не должны повторяться')).toBeInTheDocument()
    expect(calls(fetchMock, 'PUT', `${M}/drafts/2/probability`)).toHaveLength(0)

    await userEvent.clear(rank)
    await userEvent.type(rank, '1')
    const rule = within(form).getByLabelText('Правило E')
    await userEvent.clear(rule)
    await userEvent.type(rule, 'Экспертная оценка')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', `${M}/drafts/2/probability`)).toHaveLength(1),
    )
    const body = bodyOf(calls(fetchMock, 'PUT', `${M}/drafts/2/probability`)[0])
    expect(body).toHaveLength(5)
    expect(body[4]).toEqual({
      code: 'E',
      rank: 5,
      definition: 'Определение E',
      application_rule: 'Экспертная оценка',
    })
  })

  it('параметры рейтинга: PUT с базой, делителем и коэффициентами строкой-Decimal', async () => {
    const fetchMock = draftHandlers({ [`PUT ${M}/drafts/2/rating`]: () => json(draftFixture()) })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Параметры рейтинга' }))
    const divisor = screen.getByLabelText('Делитель')
    await userEvent.clear(divisor)
    await userEvent.type(divisor, '2,5')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(calls(fetchMock, 'PUT', `${M}/drafts/2/rating`)).toHaveLength(1))
    expect(bodyOf(calls(fetchMock, 'PUT', `${M}/drafts/2/rating`)[0])).toEqual({
      rating_base: '10',
      rating_divisor: '2.5',
      object_coefficients: { 'Объект 1': '1.5' },
    })
  })
})

describe('подсказки без ФИО', () => {
  it('«Кто реагирует» и «Эскалация — кому» подсказывают: должность или орган, без ФИО', async () => {
    handlers({ versions: [DRAFT, PUBLISHED] })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Грейды и правила' }))
    expect(screen.getByLabelText('Кто реагирует, правило 1')).toHaveAttribute(
      'placeholder',
      'Должность или орган, без ФИО',
    )
    await userEvent.click(screen.getByRole('tab', { name: 'Зоны' }))
    for (const field of screen.getAllByLabelText('Эскалация — кому'))
      expect(field).toHaveAttribute('placeholder', 'Должность или орган, без ФИО')
  })
})

describe('справочники', () => {
  const D = '/risk/dictionaries'

  it('архивирование используемого значения — 409 и список рисков', async () => {
    const fetchMock = handlers({
      extra: {
        [`GET ${D}/sources`]: () => json(dictionaryFixture()),
        [`DELETE ${D}/sources/11`]: () =>
          new Response(
            JSON.stringify({
              status: 409,
              title: 'Конфликт',
              detail: 'Значение используется (2): R-03, R-21',
              used_by: ['R-03', 'R-21'],
            }),
            { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
          ),
      },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Справочники' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Архивировать «Подрядчики»' }))
    const dialog = await screen.findByRole('dialog', { name: 'Значение используется' })
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Значение используется (2): R-03, R-21',
    )
    const list = within(dialog).getByRole('list', { name: 'Использующие записи' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['R-03', 'R-21'])
    expect(calls(fetchMock, 'DELETE', `${D}/sources/11`)).toHaveLength(1)
  })

  it('архивные — по переключателю; восстановление — PUT is_active: true', async () => {
    const fetchMock = handlers({
      extra: {
        [`GET ${D}/sources`]: () => json(dictionaryFixture()),
        [`GET ${D}/sources?include_archived=true`]: () =>
          json([...dictionaryFixture(), { id: 13, name: 'Прочее', sort: 3, is_active: false }]),
        [`PUT ${D}/sources/13`]: () => json({ id: 13, name: 'Прочее', sort: 3, is_active: true }),
      },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Справочники' }))
    await screen.findByText('Подрядчики')
    expect(screen.queryByText('Прочее')).not.toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Показывать архивные'))
    await userEvent.click(await screen.findByRole('button', { name: 'Восстановить «Прочее»' }))
    await waitFor(() => expect(calls(fetchMock, 'PUT', `${D}/sources/13`)).toHaveLength(1))
    expect(bodyOf(calls(fetchMock, 'PUT', `${D}/sources/13`)[0])).toEqual({ is_active: true })
  })
})

describe('версии и сравнение', () => {
  it('дифф двух версий таблицей', async () => {
    handlers({
      versions: [DRAFT, PUBLISHED],
      extra: {
        [`GET ${M}/diff?a=1&b=2`]: () =>
          json({
            a: PUBLISHED,
            b: DRAFT,
            items: [
              {
                section: 'zone_map',
                key: 'C2',
                field: 'zone',
                change: 'changed',
                a: 'yellow',
                b: 'orange',
              },
            ],
          }),
      },
    })
    renderApp('/mc/methodology')
    await map()
    await userEvent.click(screen.getByRole('tab', { name: 'Версии и сравнение' }))
    const compare = screen.getByRole('region', { name: 'Сравнение версий' })
    await userEvent.selectOptions(within(compare).getByLabelText('Было'), '1')
    await userEvent.selectOptions(within(compare).getByLabelText('Стало'), '2')
    await userEvent.click(within(compare).getByRole('button', { name: 'Сравнить' }))
    const row = (await within(compare).findByText('C2')).closest('tr') as HTMLElement
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Карта зон', 'C2', 'zone', 'Изменено', 'Жёлтая', 'Оранжевая'])
  })
})
