import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CRM,
  EDMS,
  ERP,
  IT_METHODOLOGY,
  itDevOverview,
  itHistoryFixture,
  itTopOverview,
  systemFixture,
  systemsFixture,
  withIt,
} from './fixtures/it'
import { LEVELS, topOverview } from './fixtures/maturity'
import { processTreeFixture } from './fixtures/processes'
import {
  contourOf,
  file,
  json,
  mockApi,
  processCard,
  processCardName,
  processTab,
  renderApp,
  stubDownloads,
  testUser,
  type TestRole,
} from './helpers'

const exportPdf = vi.hoisted(() => vi.fn().mockResolvedValue({ filename: 'x.pdf', pages: 1 }))
vi.mock('../src/features/it/pdf/exportItMaturityPdf', () => ({ exportItMaturityPdf: exportPdf }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  exportPdf.mockClear()
})

const tree = () =>
  withIt(processTreeFixture(), {
    '1.1': { it_automation: 2, it_systems: [ERP], it_comment: 'Бюджет в Excel' },
    '1.1.2': { it_automation: 3, it_systems: [ERP] },
    '2.2.1': { it_automation: 3, it_systems: [EDMS, ERP], it_comment: 'Предписания в СЭД' },
  })

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body))
/** Запросы доменных данных: без /auth и своих настроек интерфейса /me (не зависят от контура). */
const domainCalls = (fetchMock: ReturnType<typeof mockApi>) =>
  fetchMock.mock.calls.filter(
    ([url]) => !String(url).includes('/auth/') && !String(url).includes('/api/v1/me/'),
  )

function baseHandlers(role: TestRole) {
  return {
    'GET /auth/me': () => json(testUser(role, ['developer', 'mc'])),
    'GET /processes/tree': () => json(tree()),
    'GET /it-systems': () => json(systemsFixture()),
    'GET /it-systems/1': () => json(systemFixture()),
    'GET /maturity/it/levels': () => json(IT_METHODOLOGY),
  }
}

const systemsTable = async () => {
  await screen.findByText('1С:ERP')
  return screen.getByRole('table')
}

describe('«Справочники» → «ИТ-системы»', () => {
  it('таблица с поиском; меню; X-Contour во всех запросах', async () => {
    const fetchMock = mockApi(baseHandlers('viewer'))
    renderApp('/developer/it-systems')
    const table = await systemsTable()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(menu).getByRole('link', { name: 'ИТ-системы' })).toHaveAttribute(
      'href',
      '/developer/it-systems',
    )
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent)
    expect(headers).toEqual(['Название', 'Вендор', 'Тип', 'Владелец', 'Процессов', 'Активность'])
    const crm = within(table).getByText('CRM Продажи').closest('tr') as HTMLElement
    expect(within(crm).getByText('неактивна')).toBeInTheDocument()
    // «Процессов» — уникальные процессы по касанию функционала и ИТ-оценке
    const count = (name: string) => {
      const row = within(table).getByText(name).closest('tr') as HTMLElement
      return within(row).getAllByRole('cell')[4].textContent
    }
    expect([count('1С:ERP'), count('СЭД Дело'), count('CRM Продажи')]).toEqual(['2', '1', '0'])

    await userEvent.type(screen.getByLabelText('Поиск системы'), 'сэд')
    expect(within(table).queryByText('1С:ERP')).not.toBeInTheDocument()
    expect(within(table).getByText('СЭД Дело')).toBeInTheDocument()

    for (const [, init] of domainCalls(fetchMock)) expect(contourOf(init)).toBe('developer')
  })

  it('viewer: без создания, загрузки и правки; карточка только для чтения', async () => {
    mockApi(baseHandlers('viewer'))
    renderApp('/developer/it-systems')
    await systemsTable()
    expect(screen.queryByRole('button', { name: 'Добавить систему' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Скачать шаблон' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('dropzone')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Карточка системы 1С:ERP' }))
    const card = await screen.findByRole('dialog', { name: '1С:ERP' })
    expect(await within(card).findByText('Финансовая дирекция')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Редактировать' })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Деактивировать' })).not.toBeInTheDocument()
  })

  it('admin: создание, редактирование и деактивация', async () => {
    const sent: Array<{ method: string; body: unknown }> = []
    const created = systemFixture({
      id: 7,
      name: 'BIM-платформа',
      vendor: null,
      kind: 'BIM',
      description: null,
      owner: null,
      functions: [],
      used_in: [],
      processes_count: 0,
    })
    const fetchMock = mockApi({
      ...baseHandlers('admin'),
      'POST /it-systems': (init) => {
        sent.push({ method: 'POST', body: bodyOf(init) })
        return json(created, 201)
      },
      'GET /it-systems/7': () => json(created),
      'PATCH /it-systems/7': (init) => {
        sent.push({ method: 'PATCH', body: bodyOf(init) })
        return json({ ...created, ...bodyOf(init) })
      },
    })
    renderApp('/developer/it-systems')
    await systemsTable()

    await userEvent.click(screen.getByRole('button', { name: 'Добавить систему' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новая ИТ-система' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать систему' }))
    expect(await within(dialog).findByText('Укажите название')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Название'), 'BIM-платформа')
    await userEvent.type(within(dialog).getByLabelText('Тип'), 'BIM')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать систему' }))
    await waitFor(() =>
      expect(sent[0]).toEqual({
        method: 'POST',
        body: { name: 'BIM-платформа', vendor: null, kind: 'BIM', owner: null, description: null },
      }),
    )

    // после создания открывается карточка новой системы
    const card = await screen.findByRole('dialog', { name: 'BIM-платформа' })
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    await userEvent.type(within(card).getByLabelText('Вендор'), 'Нанософт')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(sent[1]?.body).toMatchObject({ vendor: 'Нанософт' }))

    await userEvent.click(await within(card).findByRole('button', { name: 'Деактивировать' }))
    await waitFor(() => expect(sent[2]).toEqual({ method: 'PATCH', body: { is_active: false } }))
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')
    for (const [, init] of writes) expect(contourOf(init)).toBe('developer')
  })

  it('карточка: «Используется в процессах» — источник, уровень, примечание; правка из дерева', async () => {
    const sent: unknown[] = []
    mockApi({
      ...baseHandlers('admin'),
      'PUT /it-systems/1/functions': (init) => {
        sent.push(bodyOf(init))
        return json(systemFixture())
      },
    })
    renderApp('/developer/it-systems?system=1')
    const card = await screen.findByRole('dialog', { name: '1С:ERP' })
    const used = await within(card).findByRole('region', { name: 'Используется в процессах' })
    // один раздел вместо «Касание функционала» / «Где используется»
    expect(within(card).queryByRole('region', { name: 'Где используется' })).toBeNull()
    const table = within(used).getByRole('table', { name: 'Используется в процессах' })
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Процесс', 'Источник', 'ИТ-уровень', 'Примечание'])
    const [budget, supervision] = within(table).getAllByRole('row').slice(1)
    expect(within(budget).getByRole('link', { name: '1.1.2 Бюджетирование' })).toHaveAttribute(
      'href',
      '/developer/processes?process=1.1.2',
    )
    expect(within(budget).getByText('Касание функционала')).toBeInTheDocument()
    expect(within(budget).getByText('ИТ-оценка')).toBeInTheDocument()
    // «ИТ-уровень» — оценка ИТ процесса подписью уровня, не текст из файла (спринт 51)
    expect(within(budget).getByText('3 · Средний')).toBeInTheDocument()
    expect(within(budget).queryByText('Частичная автоматизация')).toBeNull()
    expect(within(budget).getByText('Бюджеты БДДС')).toBeInTheDocument()
    expect(
      within(supervision).getByRole('link', { name: '2.2.1 Технический надзор' }),
    ).toHaveAttribute('href', '/developer/processes?process=2.2.1')
    expect(within(supervision).getByText('ИТ-оценка')).toBeInTheDocument()
    expect(within(supervision).queryByText('Касание функционала')).toBeNull()
    // без оценки — «—» (и в примечании)
    expect(within(supervision).getAllByText('—')).toHaveLength(2)

    await userEvent.click(
      within(card).getByRole('button', { name: 'Изменить касание функционала' }),
    )
    const form = within(card).getByRole('form', { name: 'Касание функционала' })
    expect(within(form).getByLabelText('1.1.2 Бюджетирование')).toBeChecked()
    await userEvent.type(within(form).getByLabelText('Поиск процесса'), 'надзор')
    expect(within(form).queryByLabelText('1.1.2 Бюджетирование')).not.toBeInTheDocument()
    await userEvent.click(within(form).getByLabelText('2.2.1 Технический надзор'))
    await userEvent.type(within(form).getByLabelText('Примечание к 2.2.1'), 'Реестр предписаний')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить касание' }))
    await waitFor(() =>
      expect(sent).toEqual([
        [
          { process_number: '1.1.2', note: 'Бюджеты БДДС' },
          { process_number: '2.2.1', note: 'Реестр предписаний' },
        ],
      ]),
    )
    expect(await screen.findByText('Касание функционала сохранено')).toBeInTheDocument()
  })

  it('admin: загрузка из xlsx — отчёт new/updated/errors; шаблон скачивается с X-Contour', async () => {
    const downloads = stubDownloads()
    const fetchMock = mockApi({
      ...baseHandlers('admin'),
      'GET /imports/it-systems/template': () => file('Шаблон_ИТ-системы.xlsx'),
    })
    const xhr: Array<{ url: string; headers: Record<string, string> }> = []
    class FakeXhr {
      status = 200
      responseText = JSON.stringify({
        new: [
          { id: 11, name: 'BIM-платформа' },
          { id: 12, name: 'Портал подрядчиков' },
        ],
        updated: [{ id: 1, name: '1С:ERP', fields: ['owner'] }],
        unchanged: 4,
        errors: [{ row: 5, name: null, error: 'Пустое название' }],
      })
      upload = { onprogress: null }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      headers: Record<string, string> = {}
      open(_method: string, url: string) {
        xhr.push({ url, headers: this.headers })
      }
      setRequestHeader(name: string, value: string) {
        this.headers[name] = value
      }
      send() {
        setTimeout(() => this.onload?.(), 0)
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    renderApp('/developer/it-systems')
    await systemsTable()

    await userEvent.click(screen.getByRole('button', { name: 'Скачать шаблон' }))
    await waitFor(() => expect(downloads).toEqual(['Шаблон_ИТ-системы.xlsx']))
    const tpl = fetchMock.mock.calls.find(([url]) => String(url).includes('/template'))
    expect(contourOf(tpl?.[1])).toBe('developer')

    const before = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/it-systems'))
    await userEvent.upload(
      screen.getByLabelText('Файл: Справочник ИТ-систем'),
      new File(['x'], 'системы.xlsx'),
    )
    expect(
      await screen.findByText(
        /Добавлено систем: 2 · обновлено: 1 · без\s+изменений: 4 · ошибок: 1/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Строка 5: Пустое название')).toBeInTheDocument()
    expect(xhr[0].url).toBe('/api/v1/imports/it-systems')
    expect(xhr[0].headers['X-Contour']).toBe('developer')
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/it-systems')).length,
      ).toBeGreaterThan(before.length),
    )
  })
})

describe('«Анализ» → «ИТ-зрелость»', () => {
  const handlers = (role: TestRole = 'viewer') => ({
    ...baseHandlers(role),
    'GET /maturity/it': () => json(itTopOverview()),
    'GET /maturity/it?parent=2.1': () => json(itDevOverview()),
    'GET /maturity/levels': () => json(LEVELS),
    'GET /maturity/processes': () => json(topOverview()),
  })
  const axesTable = () => screen.findByRole('table', { name: 'ИТ-зрелость по осям' })
  const crumbs = () => screen.getByRole('navigation', { name: 'Путь' })

  it('паутинка 1–5 с зонами, общий показатель, метрики зон и топ систем', async () => {
    mockApi(handlers())
    renderApp('/developer/it-maturity')
    const table = await axesTable()
    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(menu).getByRole('link', { name: 'ИТ-зрелость' })).toHaveAttribute(
      'href',
      '/developer/it-maturity',
    )

    const chart = screen.getByRole('img', { name: /^ИТ-зрелость:/ })
    expect(chart).toHaveAttribute('data-view', 'radar')
    expect(chart.getAttribute('aria-label')).toContain('1.1 Стратегическое управление — 2,5')
    expect(chart.getAttribute('aria-label')).toContain('2.1 Девелопмент — не оценено')
    // концентрические зоны и подписи делений 1..5
    expect(chart.querySelectorAll('polygon[data-zone]')).toHaveLength(3)
    expect([...chart.querySelectorAll('[data-tick]')].map((t) => t.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ])
    // на осях — только коды
    expect(chart.querySelector('[data-axis="2.2"]')?.textContent).toBe('2.2')

    expect(screen.getByText('3,2')).toBeInTheDocument()
    expect(screen.getByText('из 5')).toBeInTheDocument()
    const metric = (label: string) => screen.getByText(label, { selector: '.label' }).parentElement
    expect(metric('Недостаточно')).toHaveTextContent('1уровни 1–2')
    expect(metric('Эффективно')).toHaveTextContent('2уровни 3–4')
    expect(metric('Избыточно')).toHaveTextContent('1уровень 5')
    expect(metric('Не оценено')).toHaveTextContent('2из 6')
    const row = within(table).getByText('Строительство').closest('tr') as HTMLElement
    const chip = within(row).getByText('3 · Средний')
    expect(chip.className).toMatch(/zone_ok/)
    const hr = within(table).getByText('Управление персоналом').closest('tr') as HTMLElement
    expect(within(hr).getByText('5 · Высокий').className).toMatch(/zone_high/)
    expect(within(row).getByText('оценено 1 из 1')).toBeInTheDocument()
    const top = within(row).getByRole('list', { name: 'Топ систем 2.2' })
    expect(
      within(top)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['СЭД Дело (1)', '1С:ERP (1)'])
  })

  it('проваливание по оси: ?parent=, хлебные крошки, возврат', async () => {
    const fetchMock = mockApi(handlers())
    renderApp('/developer/it-maturity')
    await axesTable()
    fireEvent.click(
      screen
        .getByRole('img', { name: /^ИТ-зрелость:/ })
        .querySelector('[data-axis="2.1"] text') as Element,
    )
    await screen.findByText('Поиск земельных участков', { selector: 'td *, td' })
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith('/maturity/it?parent=2.1')),
    ).toBe(true)
    expect(within(crumbs()).getByText('2.1 Девелопмент')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('1 · Начальный').className).toMatch(/zone_low/)

    await userEvent.click(within(crumbs()).getByRole('link', { name: 'Все процессы' }))
    expect(await screen.findByText('Строительство', { selector: 'button' })).toBeInTheDocument()
  })

  it('наведение на ось подсвечивает строку таблицы и наоборот', async () => {
    mockApi(handlers())
    renderApp('/developer/it-maturity')
    const table = await axesTable()
    const chart = screen.getByRole('img', { name: /^ИТ-зрелость:/ })
    const row = within(table).getByText('Девелопмент').closest('tr') as HTMLElement
    fireEvent.mouseEnter(chart.querySelector('[data-axis="2.1"]') as Element)
    expect(row).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('tooltip')).toHaveTextContent('2.1 Девелопмент')
    expect(screen.getByRole('tooltip')).toHaveTextContent('оценено 0 из 2')
    fireEvent.mouseLeave(chart.querySelector('[data-axis="2.1"]') as Element)
    expect(row).not.toHaveAttribute('data-active')

    const hr = within(table).getByText('Управление персоналом').closest('tr') as HTMLElement
    fireEvent.mouseEnter(hr)
    expect(chart.querySelector('[data-axis="3.1"]')).toHaveAttribute('data-active', 'true')
  })

  it('методология: свёрнутая матрица на странице', async () => {
    mockApi(handlers())
    renderApp('/developer/it-maturity')
    await axesTable()
    const summary = await screen.findByText(/^Методология оценки: 1–2/)
    const details = summary.closest('details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    await userEvent.click(summary)
    expect(details.open).toBe(true)
    expect(
      within(details).getByRole('table', { name: 'Методология оценки ИТ-зрелости' }),
    ).toBeInTheDocument()
  })

  it('сравнение со зрелостью процессов: второй ряд без нормировки', async () => {
    const fetchMock = mockApi(handlers())
    renderApp('/developer/it-maturity')
    await axesTable()
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/maturity/processes'))).toBe(
      false,
    )
    await userEvent.click(screen.getByRole('checkbox', { name: 'Сравнить со зрелостью процессов' }))
    expect(screen.getByText('БП 0–5, ИТ 1–5')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.getByRole('img', { name: /^ИТ-зрелость:/ }).getAttribute('aria-label'),
      ).toContain(
        '1.1 Стратегическое управление — Средняя автоматизация 2,5, Зрелость процессов 2,5',
      ),
    )
    // 2.2: зрелость 4 — как есть, обе шкалы до 5
    expect(screen.getByRole('img', { name: /^ИТ-зрелость:/ }).getAttribute('aria-label')).toContain(
      '2.2 Строительство — Средняя автоматизация 3, Зрелость процессов 4',
    )
  })

  it('вкладка «Процессы»: оценка, системы, комментарий; фильтры «не оценено» и по системе', async () => {
    mockApi(handlers())
    renderApp('/developer/it-maturity')
    await axesTable()
    await userEvent.click(screen.getByRole('tab', { name: 'Процессы' }))
    const region = await screen.findByRole('region', { name: 'ИТ-оценки процессов' })
    const table = within(region).getByRole('table')
    expect(screen.getByText('Процессов: 10 из 10')).toBeInTheDocument()
    const row = within(table).getByText('Технический надзор').closest('tr') as HTMLElement
    expect(within(row).getByText('3 · Средний')).toBeInTheDocument()
    expect(within(row).getByText('СЭД Дело, 1С:ERP')).toBeInTheDocument()
    expect(within(row).getByText('Предписания в СЭД')).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: 'Технический надзор' })).toHaveAttribute(
      'href',
      '/developer/processes?process=2.2.1',
    )

    await userEvent.selectOptions(screen.getByLabelText('ИТ-система'), String(EDMS.id))
    expect(screen.getByText('Процессов: 1 из 10')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('ИТ-система'), '')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Не оценено' }))
    expect(screen.getByText('Процессов: 7 из 10')).toBeInTheDocument()
    expect(within(table).queryByText('Технический надзор')).not.toBeInTheDocument()
  })

  it('выгрузка: Excel по уровню с X-Contour, PDF с путём и именами оценок', async () => {
    const downloads = stubDownloads()
    const fetchMock = mockApi({
      ...handlers(),
      'GET /maturity/it/export/xlsx?parent=2.1': () => file('ИТ-зрелость_2.1.xlsx'),
    })
    renderApp('/developer/it-maturity?parent=2.1')
    await axesTable()
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(downloads).toEqual(['ИТ-зрелость_2.1.xlsx']))
    const xlsx = fetchMock.mock.calls.find(([url]) => String(url).includes('/export/xlsx'))
    expect(contourOf(xlsx?.[1])).toBe('developer')

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const [options] = exportPdf.mock.calls[0]
    expect(options).toMatchObject({
      parent: '2.1',
      caption: '2.1 Девелопмент',
      contourName: 'Застройщик',
      compare: null,
    })
    expect(options.levelNames.get(3)).toBe('Средний')
  })

  it('контур УК: запросы с X-Contour: mc', async () => {
    const fetchMock = mockApi(handlers())
    renderApp('/mc/it-maturity')
    await axesTable()
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/maturity/it'))
    expect(calls.length).toBeGreaterThan(0)
    for (const [, init] of calls) expect(contourOf(init)).toBe('mc')
  })
})

describe('ИТ-обеспечение в карточке процесса', () => {
  function panelHandlers(role: TestRole, onPut?: (body: unknown) => void) {
    return {
      ...baseHandlers(role),
      'GET /maturity/levels': () => json(LEVELS),
      'GET /processes/2.2.1/maturity/history': () => json([]),
      'GET /processes/2.2.1/it/history': () => json(itHistoryFixture()),
      'PUT /processes/2.2.1/it': (init?: RequestInit) => {
        const body = bodyOf(init)
        onPut?.(body)
        return json({
          number: '2.2.1',
          automation: body.automation,
          automation_name: 'Высокий',
          zone: 'high',
          comment: body.comment,
          systems: [],
          assessed_by: 'hr.specialist',
          assessed_at: '2026-09-29T12:00:00+03:00',
        })
      },
    }
  }
  /** Вкладка «ИТ»; admin и пользователь — в режиме правки карточки (форма ИТ-оценки, ADR-40). */
  const block = async () => {
    const card = await processCard('Технический надзор')
    const edit = within(card).queryByRole('button', { name: 'Редактировать' })
    if (edit) await userEvent.click(edit)
    const tab = await processTab(card, 'ИТ')
    return within(tab).getByRole('region', { name: 'ИТ-обеспечение' })
  }

  it('calc_user: текущая оценка, мультивыбор активных систем с поиском, история, сохранение', async () => {
    const sent: unknown[] = []
    const fetchMock = mockApi(panelHandlers('calc_user', (b) => sent.push(b)))
    renderApp('/developer/processes?process=2.2.1')
    const it = await block()

    expect(await within(it).findAllByText('hr.lead · 20.09.2026 15:30')).toHaveLength(2)
    const history = within(it).getByRole('region', { name: 'История ИТ-оценок' })
    const items = within(history).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('3 · Средний')
    // в истории наборов систем нет (API хранит только текущий набор) — и интерфейс их не выводит
    expect(within(history).queryByText(/СЭД Дело|Системы не указаны/)).not.toBeInTheDocument()
    // текущий набор систем — из процесса
    expect(within(it).getByText('СЭД Дело, 1С:ERP')).toBeInTheDocument()

    // выбор уровня 1–5 карточками: номер, название, описание, наличие систем, зона
    const level = within(it).getByRole('radiogroup', { name: 'Уровень автоматизации' })
    expect(within(level).getAllByRole('radio')).toHaveLength(5)
    expect(within(level).getByRole('radio', { name: '3 Средний' })).toBeChecked()
    const card = within(level).getByRole('radio', { name: '5 Высокий' }).closest('label')
    expect(card).toHaveTextContent('Избыточно')
    expect(card).toHaveTextContent('Передовые цифровые решения лидеров отрасли')
    expect(card).toHaveTextContent('Наличие систем: Полная интеграция людей')
    await userEvent.click(within(level).getByRole('radio', { name: '5 Высокий' }))
    expect(within(level).getByRole('radio', { name: '5 Высокий' })).toBeChecked()

    const systems = within(it).getByRole('group', { name: /ИТ-системы: выбрано/ })
    // неактивная CRM не предлагается
    expect(within(systems).queryByLabelText(CRM.name)).not.toBeInTheDocument()
    expect(within(systems).getByLabelText(EDMS.name)).toBeChecked()
    expect(within(systems).getByLabelText(ERP.name)).toBeChecked()
    await userEvent.type(within(it).getByLabelText('Поиск системы'), 'erp')
    expect(within(systems).queryByLabelText(EDMS.name)).not.toBeInTheDocument()
    await userEvent.click(within(systems).getByLabelText(ERP.name))
    expect(within(it).getByText('ИТ-системы: выбрано 1')).toBeInTheDocument()

    await userEvent.clear(within(it).getByLabelText('Комментарий к ИТ-оценке'))
    await userEvent.type(within(it).getByLabelText('Комментарий к ИТ-оценке'), 'Всё в ERP')
    const count = (p: string) => fetchMock.mock.calls.filter(([u]) => String(u).endsWith(p)).length
    const treeCalls = count('/processes/tree')
    await userEvent.click(within(it).getByRole('button', { name: 'Сохранить ИТ-оценку' }))
    await waitFor(() =>
      expect(sent).toEqual([{ automation: 5, comment: 'Всё в ERP', it_system_ids: [EDMS.id] }]),
    )
    await waitFor(() => expect(count('/processes/tree')).toBeGreaterThan(treeCalls))
    expect(await screen.findByText('ИТ-оценка сохранена')).toBeInTheDocument()
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(contourOf(put?.[1])).toBe('developer')
  })

  it('форма: кнопка «Методология» — модальное окно с матрицей 5 уровней × критерии и зонами', async () => {
    mockApi(panelHandlers('calc_user'))
    renderApp('/developer/processes?process=2.2.1')
    const it = await block()
    await userEvent.click(await within(it).findByRole('button', { name: 'Методология' }))
    const dialog = await screen.findByRole('dialog', { name: 'Методология оценки ИТ-зрелости' })
    expect(within(dialog).getByText(/Оценка уровня автоматизации и целевого состояния/))
    const matrix = within(dialog).getByRole('table', { name: 'Методология оценки ИТ-зрелости' })
    const heads = within(matrix)
      .getAllByRole('columnheader')
      .map((th) => th.textContent)
    expect(heads).toEqual([
      'Критерии / уровень',
      '1Начальный',
      '2Ограниченный',
      '3Средний',
      '4Расширенный',
      '5Высокий',
    ])
    expect(
      within(matrix)
        .getAllByRole('rowheader')
        .map((th) => th.textContent),
    ).toEqual([
      'Описание',
      'Наличие систем',
      'Соответствие потребностям бизнеса',
      'Соответствие бизнес-процессам',
      'Интеграция между приложениями',
      'Зона',
    ])
    const zone = (name: string) => within(matrix).getByText(name).closest('td') as HTMLElement
    expect(zone('Недостаточно')).toHaveAttribute('colspan', '2')
    expect(zone('Эффективно')).toHaveAttribute('colspan', '2')
    expect(zone('Эффективно')).toHaveTextContent('для производства и коммерции — 4')
    expect(zone('Избыточно')).toHaveAttribute('colspan', '1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
    expect(
      screen.queryByRole('dialog', { name: 'Методология оценки ИТ-зрелости' }),
    ).not.toBeInTheDocument()
    // карточка процесса под окном методологии остаётся открытой
    expect(
      screen.getByRole('dialog', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()
  })

  it('viewer: оценка и системы без формы и истории', async () => {
    mockApi(panelHandlers('viewer'))
    renderApp('/developer/processes?process=2.2.1')
    const it = await block()
    expect(await within(it).findByText('3 · Средний')).toBeInTheDocument()
    expect(within(it).getByText('СЭД Дело, 1С:ERP')).toBeInTheDocument()
    expect(within(it).getByText('Предписания в СЭД')).toBeInTheDocument()
    expect(within(it).queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(within(it).queryByRole('region', { name: 'История ИТ-оценок' })).not.toBeInTheDocument()
  })

  it('перечень: колонка «ИТ» и фильтр «ИТ не оценено»', async () => {
    mockApi(panelHandlers('viewer'))
    renderApp('/developer/processes')
    const table = await screen.findByRole('table', { name: 'Перечень бизнес-процессов' })
    expect(within(table).getByRole('columnheader', { name: 'ИТ' })).toBeInTheDocument()
    const row = within(table).getByText('Стратегическое управление').closest('tr') as HTMLElement
    const chip = within(row).getByRole('button', { name: 'ИТ 1.1: открыть карточку процесса' })
    expect(await within(chip).findByText('2 · Ограниченный')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: 'ИТ не оценено' }))
    expect(screen.getByText(/^Найдено процессов/)).toHaveTextContent('Найдено процессов: 7')
    expect(within(table).queryByText('Технический надзор')).not.toBeInTheDocument()
  })
})
