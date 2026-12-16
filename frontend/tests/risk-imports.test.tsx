import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RiskImportReport } from '../src/api/risk'
import { riskImportFixture, riskReportFixture, riskUnchangedReport } from './fixtures/risk'
import { contourOf, json, mockApi, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const BOTH = testUser('admin', ['developer', 'mc'])
const ZONE = 'Матрица рисков v3'
const FILE_INPUT = `Файл: ${ZONE}`

function handlers(user = BOTH, extra = {}) {
  return mockApi({
    'GET /auth/me': () => json(user),
    'GET /imports/org': () => json([]),
    'GET /imports/processes': () => json([]),
    'GET /risk/imports': () => json([]),
    ...extra,
  })
}

/** Минимальный XHR: uploadMultipart шлёт файл через XMLHttpRequest. */
function stubUpload(status: number, body: unknown) {
  const sent: Array<{ url: string; headers: Record<string, string> }> = []
  class FakeXhr {
    status = status
    responseText = JSON.stringify(body)
    upload = { onprogress: null }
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

const upload = async () =>
  userEvent.upload(await screen.findByLabelText(FILE_INPUT), new File(['x'], 'матрица_v3.xlsx'))
const report = () => screen.findByRole('region', { name: 'Отчёт импорта матрицы рисков' })

describe('зона «Матрица рисков v3»', () => {
  it('видна в контуре УК вместе с пунктом меню «Матрица рисков v3»', async () => {
    const fetchMock = handlers()
    renderApp('/mc/imports')
    expect(await screen.findByLabelText(FILE_INPUT)).toBeInTheDocument()
    expect(screen.getByText('История загрузок матрицы рисков')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByText('Риски')).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Матрица рисков v3' })).toHaveAttribute(
      'href',
      '/mc/imports#risk-matrix',
    )
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls).toContain('/api/v1/risk/imports')
  })

  it('в контуре Застройщика — своя зона и история, запросы с X-Contour: developer', async () => {
    const fetchMock = handlers()
    renderApp('/developer/imports')
    expect(await screen.findByLabelText(FILE_INPUT)).toBeInTheDocument()
    expect(screen.getByText('История загрузок матрицы рисков')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Матрица рисков v3' })).toHaveAttribute(
      'href',
      '/developer/imports#risk-matrix',
    )
    const history = fetchMock.mock.calls.find(([url]) => String(url) === '/api/v1/risk/imports')
    expect(contourOf(history?.[1])).toBe('developer')
  })

  it('пункт меню ведёт к зоне по якорю', async () => {
    handlers()
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    renderApp('/mc/requests')
    await userEvent.click(await screen.findByRole('link', { name: 'Матрица рисков v3' }))
    expect(await screen.findByLabelText(FILE_INPUT)).toBeInTheDocument()
    expect(document.getElementById('risk-matrix')).toHaveTextContent(ZONE)
    expect(scroll).toHaveBeenCalled()
    expect(screen.getByRole('link', { name: 'Матрица рисков v3' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('наблюдатель видит зону без возможности загрузки', async () => {
    handlers(testUser('viewer', ['mc']))
    renderApp('/mc/imports')
    await screen.findByLabelText(FILE_INPUT)
    expect(screen.getByLabelText(FILE_INPUT)).toBeInTheDocument()
    const zone = document.getElementById('risk-matrix') as HTMLElement
    expect(within(zone).getByRole('button', { name: 'Выбрать файл' })).toBeDisabled()
  })
})

describe('загрузка матрицы рисков', () => {
  it('отчёт: сводка, зоны, листы, несопоставленное, флаги; расхождений нет', async () => {
    handlers()
    const sent = stubUpload(201, riskImportFixture())
    renderApp('/mc/imports')
    await upload()

    const region = await report()
    expect(sent).toEqual([
      { url: '/api/v1/risk/imports/v3', headers: expect.objectContaining({ 'X-Contour': 'mc' }) },
    ])
    expect(screen.getByText('Отчёт импорта матрицы: матрица_v3.xlsx')).toBeInTheDocument()

    // сводка
    for (const [label, count] of [
      ['Риски', '51'],
      ['Мероприятия', '212'],
      ['KRI', '113'],
      ['Чек-лист', '175'],
      ['Правила', '17'],
      ['Комитет', '7'],
      ['План', '20'],
      ['Вопросы', '12'],
    ])
      expect(
        within(region).getByText(label, { selector: '.label' }).nextElementSibling,
      ).toHaveTextContent(count)

    // зоны — четыре чипа
    const zones = within(region).getByRole('group', { name: 'Зоны риска' })
    expect(within(zones).getByText('Зелёная: 2')).toBeInTheDocument()
    expect(within(zones).getByText('Жёлтая: 33')).toBeInTheDocument()
    expect(within(zones).getByText('Оранжевая: 16')).toBeInTheDocument()
    expect(within(zones).getByText('Красная: 0')).toBeInTheDocument()

    // листы — строка на объект листа, колонка «Отсутствуют в файле»
    expect(within(region).getByRole('columnheader', { name: 'Отсутствуют в файле' })).toBeVisible()
    const row = within(region).getByText('Риски', { selector: 'td' }).closest('tr') as HTMLElement
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['3. Реестр рисков', 'Риски', '51', '49', '2', '0', '0'])
    expect(within(region).getAllByText('3. Реестр рисков')).toHaveLength(3)
    expect(within(region).getByText('10. Вопросы')).toBeInTheDocument()

    // сводка по категориям и источникам — как лист 4
    const category = within(region).getByText('Правовые').closest('tr') as HTMLElement
    expect(
      within(category)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Правовые', '21', '8,2', '15', '7', '0'])
    expect(within(region).getByText('По источникам')).toBeInTheDocument()
    expect(within(region).getByText('Подрядчики')).toBeInTheDocument()
    expect(within(region).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(region).queryByText(/Без изменений: книга/)).not.toBeInTheDocument()

    // не сопоставлено — раскрывающиеся списки
    expect(within(region).getByText('Не сопоставлено').nextElementSibling).toHaveTextContent('6')
    expect(within(region).getByText('Владельцы: 1')).toBeInTheDocument()
    expect(within(region).getByText('Контроль: 1')).toBeInTheDocument()
    expect(within(region).getByText('Процессы: 2')).toBeInTheDocument()
    expect(within(region).getByText('Юрлица: 1')).toBeInTheDocument()
    // «кто реагирует» правил грейдов — с номером правила
    expect(within(region).getByText('Кто реагирует: 1')).toBeInTheDocument()
    expect(within(region).getByText('правило № 3 · Диспетчер объекта')).toBeInTheDocument()
    expect(within(region).getByText('R-07 · Руководитель сервиса объектов')).toBeInTheDocument()
    expect(within(region).getByText('R-21 · УК 9.9.2')).toBeInTheDocument()
    expect(within(region).getByText('ООО «Тестовое юрлицо»')).toBeInTheDocument()
    expect(within(region).getByText('Владельцы: 1').closest('details')).not.toHaveAttribute('open')

    // флаги качества
    expect(within(region).getByText('Флаги качества').nextElementSibling).toHaveTextContent('24')
    expect(within(region).getByText('[уточнить]').nextElementSibling).toHaveTextContent('20')
    expect(within(region).getByText('[разрыв]').nextElementSibling).toHaveTextContent('2')

    expect(within(region).queryByText('Расхождения с книгой')).not.toBeInTheDocument()
  })

  it('расхождения N/O/P показаны таблицей, повтор — «без изменений»', async () => {
    handlers()
    stubUpload(
      201,
      riskImportFixture({
        report: {
          ...riskUnchangedReport(),
          mismatches: [{ risk: 'R-05', field: 'zone', file: 'yellow', computed: 'orange' }],
        },
      }),
    )
    renderApp('/mc/imports')
    await upload()
    const region = await report()
    expect(
      within(region).getByText('Без изменений: книга совпадает с загруженной ранее.'),
    ).toBeInTheDocument()
    expect(within(region).getByText('Расхождения с книгой')).toBeInTheDocument()
    const row = within(region).getByText('R-05').closest('tr') as HTMLElement
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['R-05', 'zone', 'yellow', 'orange'])
  })

  it('ошибки разбора книги — блок с перечнем, без «без изменений»', async () => {
    handlers()
    stubUpload(
      201,
      riskImportFixture({
        report: { ...riskUnchangedReport(), errors: ['Лист 7: строка 12 без кода юрлица'] },
      }),
    )
    renderApp('/mc/imports')
    await upload()
    const region = await report()
    const alert = within(region).getByRole('alert')
    expect(alert).toHaveTextContent('Книга загружена с ошибками:')
    expect(alert).toHaveTextContent('Лист 7: строка 12 без кода юрлица')
    expect(within(region).queryByText(/Без изменений: книга/)).not.toBeInTheDocument()
  })

  it('предупреждения импорта — отдельный блок; без предупреждений блока нет', async () => {
    handlers()
    const warning = 'Методология ведётся в сервисе: листы 0–2, 5 пропущены'
    stubUpload(201, riskImportFixture({ report: riskReportFixture({ warnings: [warning] }) }))
    renderApp('/mc/imports')
    await upload()
    const region = await report()
    const block = within(region).getByRole('region', { name: 'Предупреждения импорта' })
    expect(block).toHaveTextContent(warning)
    expect(within(region).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('отчёт без поля warnings (загрузка до спринта 16) — без блока предупреждений', async () => {
    // В истории лежат отчёты до спринта 16 — без поля warnings.
    const legacy: Partial<RiskImportReport> = riskReportFixture()
    delete legacy.warnings
    handlers(BOTH, {
      'GET /risk/imports': () => json([riskImportFixture({ report: legacy as RiskImportReport })]),
    })
    renderApp('/mc/imports')
    await userEvent.click(await screen.findByRole('button', { name: 'Показать отчёт' }))
    const region = await report()
    expect(
      within(region).queryByRole('region', { name: 'Предупреждения импорта' }),
    ).not.toBeInTheDocument()
  })

  it.each([
    [404, 'Модуль рисков недоступен в этом контуре'],
    [422, 'Лист «3. Реестр рисков» не найден'],
  ])('ошибка %s — текст сервера в зоне', async (status, detail) => {
    handlers()
    stubUpload(status, { status, detail })
    renderApp('/mc/imports')
    await upload()
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    expect(screen.queryByRole('region', { name: 'Отчёт импорта матрицы рисков' })).toBeNull()
  })

  it('история загрузок: файл, дата, рисков, «Показать отчёт»', async () => {
    handlers(BOTH, {
      'GET /risk/imports': () =>
        json([
          riskImportFixture({ id: 2, file_name: 'v3_повтор.xlsx', created_at: '2026-10-02' }),
          riskImportFixture({
            id: 1,
            report: riskReportFixture({ flags: { total: 3, by_type: { clarify: 3 } } }),
          }),
        ]),
    })
    renderApp('/mc/imports')
    const row = (await screen.findByText('v3_повтор.xlsx')).closest('tr') as HTMLElement
    expect(within(row).getByText('02.10.2026')).toBeInTheDocument()
    expect(within(row).getByText('51')).toBeInTheDocument()

    const first = screen.getByText('матрица_v3.xlsx').closest('tr') as HTMLElement
    await userEvent.click(within(first).getByRole('button', { name: 'Показать отчёт' }))
    const region = await report()
    expect(within(region).getByText('Флаги качества').nextElementSibling).toHaveTextContent('3')
  })
})
