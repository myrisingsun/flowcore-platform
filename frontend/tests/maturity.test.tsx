import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { devOverview, historyFixture, LEVELS, topOverview, withLevels } from './fixtures/maturity'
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
vi.mock('../src/features/maturity/pdf/exportMaturityPdf', () => ({ exportMaturityPdf: exportPdf }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  exportPdf.mockClear()
})

const tree = () => withLevels(processTreeFixture(), { '1.1': 3, '2.2': 4, '2.2.1': 3 })

function pageHandlers(role: TestRole = 'viewer') {
  return {
    'GET /auth/me': () => json(testUser(role, ['developer', 'mc'])),
    'GET /processes/tree': () => json(tree()),
    'GET /maturity/levels': () => json(LEVELS),
    'GET /maturity/processes': () => json(topOverview()),
    'GET /maturity/processes?parent=2.1': () => json(devOverview()),
  }
}

const axesTable = () => screen.findByRole('table', { name: 'Зрелость по осям' })
const crumbs = () => screen.getByRole('navigation', { name: 'Путь' })

describe('«Анализ» → «Зрелость процессов»', () => {
  it('меню, паутинка по процессам 1-го уровня, общий показатель и покрытие', async () => {
    const fetchMock = mockApi(pageHandlers())
    renderApp('/developer/maturity')
    const table = await axesTable()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(menu).getByRole('button', { name: 'Процессы' })).toBeInTheDocument()
    expect(within(menu).getByRole('link', { name: 'Зрелость процессов' })).toHaveAttribute(
      'href',
      '/developer/maturity',
    )

    const chart = screen.getByRole('img', { name: /^Зрелость процессов:/ })
    expect(chart).toHaveAttribute('data-view', 'radar')
    expect(chart.getAttribute('aria-label')).toContain('2.1 Девелопмент — не оценено')
    expect(chart.getAttribute('aria-label')).toContain('1.1 Стратегическое управление — 2,5')

    expect(screen.getByText('2,75')).toBeInTheDocument()
    expect(screen.getByText('4 из 6')).toBeInTheDocument()
    const row = within(table).getByText('Стратегическое управление').closest('tr') as HTMLElement
    expect(within(row).getByText('2,5')).toBeInTheDocument()
    expect(within(row).getByText('3 · Определённый')).toBeInTheDocument()
    expect(within(row).getByText('оценено 2 из 2')).toBeInTheDocument()
    const dev = within(table).getByText('Девелопмент').closest('tr') as HTMLElement
    expect(within(dev).getByText('не оценено')).toBeInTheDocument()
    expect(within(dev).getByText('оценено 0 из 2')).toBeInTheDocument()

    expect(within(crumbs()).getByText('Все процессы')).toHaveAttribute('aria-current', 'page')
    for (const [url, init] of fetchMock.mock.calls)
      if (!String(url).includes('/auth/') && !String(url).includes('/api/v1/me/'))
        expect(contourOf(init)).toBe('developer')
  })

  it('клик по оси — паутинка подпроцессов, ?parent= и хлебные крошки; «Все процессы» — назад', async () => {
    const fetchMock = mockApi(pageHandlers())
    renderApp('/developer/maturity')
    await axesTable()

    fireEvent.click(
      screen
        .getByRole('img', { name: /^Зрелость процессов:/ })
        .querySelector('[data-axis="2.1"] text') as Element,
    )
    await screen.findByText('Поиск земельных участков', { selector: 'td *, td' })
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith('/maturity/processes?parent=2.1')),
    ).toBe(true)
    // одна ось — столбчатый вид
    expect(screen.getByRole('img', { name: /^Зрелость процессов:/ })).toHaveAttribute(
      'data-view',
      'bars',
    )
    expect(within(crumbs()).getByText('2.1 Девелопмент')).toHaveAttribute('aria-current', 'page')
    // лист (у 2.1.1 есть 2.1.1.1 — можно глубже), покрытие по оси
    expect(screen.getByText('оценено 0 из 1')).toBeInTheDocument()

    await userEvent.click(within(crumbs()).getByRole('link', { name: 'Все процессы' }))
    expect(
      await screen.findByText('Стратегическое управление', { selector: 'button' }),
    ).toBeInTheDocument()
  })

  it('прямая ссылка ?parent=2.1 открывает подпроцессы; кнопка в таблице проваливает глубже', async () => {
    mockApi({
      ...pageHandlers(),
      'GET /maturity/processes?parent=2.1.1': () =>
        json({
          parent: { number: '2.1.1', name: 'Поиск земельных участков' },
          axes: [
            {
              number: '2.1.1.1',
              name: 'Экспертиза участка',
              map_code: 'Д.1.1.1',
              own_level: 2,
              avg: 2,
              assessed: 1,
              total: 1,
            },
          ],
          overall: { avg: 2, assessed: 1, total: 1 },
        }),
    })
    renderApp('/developer/maturity?parent=2.1')
    await axesTable()
    expect(within(crumbs()).getByText('2.1 Девелопмент')).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: 'Подпроцессы: 2.1.1 Поиск земельных участков' }),
    )
    await screen.findByText('Экспертиза участка', { selector: 'td' })
    const nav = crumbs()
    expect(within(nav).getByRole('link', { name: '2.1 Девелопмент' })).toHaveAttribute(
      'href',
      '/developer/maturity?parent=2.1',
    )
    expect(within(nav).getByText('2.1.1 Поиск земельных участков')).toHaveAttribute(
      'aria-current',
      'page',
    )
    // у листа нет подпроцессов — проваливаться некуда
    expect(
      screen.queryByRole('button', { name: /^Подпроцессы: 2\.1\.1\.1/ }),
    ).not.toBeInTheDocument()
  })

  it('выгрузка: Excel по текущему уровню (X-Contour), PDF с путём в колонтитуле', async () => {
    const downloads = stubDownloads()
    const fetchMock = mockApi({
      ...pageHandlers(),
      'GET /maturity/processes/export/xlsx?parent=2.1': () => file('Зрелость_2.1.xlsx'),
    })
    renderApp('/developer/maturity?parent=2.1')
    await axesTable()

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(downloads).toEqual(['Зрелость_2.1.xlsx']))
    const xlsx = fetchMock.mock.calls.find(([url]) => String(url).includes('/export/xlsx'))
    expect(contourOf(xlsx?.[1])).toBe('developer')

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const [options] = exportPdf.mock.calls[0]
    expect(options).toMatchObject({
      parent: '2.1',
      caption: '2.1 Девелопмент',
      contourName: 'Застройщик',
    })
    expect(options.overview.axes).toHaveLength(1)
    expect(options.levelNames.get(3)).toBe('Определённый')
  })

  it('контур УК: те же запросы с X-Contour: mc', async () => {
    const fetchMock = mockApi(pageHandlers())
    renderApp('/mc/maturity')
    await axesTable()
    const calls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/maturity/processes'),
    )
    expect(calls.length).toBeGreaterThan(0)
    for (const [, init] of calls) expect(contourOf(init)).toBe('mc')
  })
})

describe('оценка процесса в карточке', () => {
  function panelHandlers(role: TestRole, onPut?: (body: unknown) => void) {
    return {
      ...pageHandlers(role),
      'GET /processes/2.2.1/maturity/history': () => json(historyFixture()),
      'PUT /processes/2.2.1/maturity': (init?: RequestInit) => {
        const body = JSON.parse(String(init?.body))
        onPut?.(body)
        return json({
          number: '2.2.1',
          level: body.level,
          level_name: 'Управляемый',
          comment: body.comment,
          assessed_by: 'hr.specialist',
          assessed_at: '2026-09-29T12:00:00+03:00',
        })
      },
    }
  }
  /** Вкладка «Зрелость»; admin и пользователь — в режиме правки карточки (форма оценки, ADR-40). */
  const panel = async () => {
    const card = await processCard('Технический надзор')
    const edit = within(card).queryByRole('button', { name: 'Редактировать' })
    if (edit) await userEvent.click(edit)
    return processTab(card, 'Зрелость')
  }

  it('calc_user: текущая оценка, форма с подсказкой, история; после сохранения — инвалидация', async () => {
    const sent: unknown[] = []
    const fetchMock = mockApi(panelHandlers('calc_user', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const card = await panel()
    const block = within(card).getByRole('region', { name: 'Зрелость' })

    // текущая — последняя по времени
    expect(await within(block).findAllByText('hr.lead · 20.09.2026 15:30')).toHaveLength(2)
    expect(within(block).getAllByText('Регламент утверждён').length).toBeGreaterThan(0)
    const history = within(block).getByRole('region', { name: 'История оценок' })
    const items = within(history).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('3 · Определённый')
    expect(items[1]).toHaveTextContent('1 · Начальный')

    const level = within(block).getByLabelText('Уровень зрелости')
    expect(level).toHaveValue('3')
    expect(within(block).getByText(/описан и регламентирован/)).toBeInTheDocument()
    await userEvent.selectOptions(level, '4')
    expect(within(block).getByText(/измеряется метриками/)).toBeInTheDocument()
    await userEvent.clear(within(block).getByLabelText('Комментарий'))
    await userEvent.type(within(block).getByLabelText('Комментарий'), 'Введены KPI')

    const before = (path: string) =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path)).length
    const treeCalls = before('/processes/tree')
    const historyCalls = before('/maturity/history')
    await userEvent.click(within(block).getByRole('button', { name: 'Сохранить оценку' }))

    await waitFor(() => expect(sent).toEqual([{ level: 4, comment: 'Введены KPI' }]))
    await waitFor(() => expect(before('/processes/tree')).toBeGreaterThan(treeCalls))
    await waitFor(() => expect(before('/maturity/history')).toBeGreaterThan(historyCalls))
    expect(await screen.findByText('Оценка сохранена')).toBeInTheDocument()
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(contourOf(put?.[1])).toBe('developer')
  })

  it('без выбора уровня форма не отправляется', async () => {
    const sent: unknown[] = []
    mockApi({
      ...panelHandlers('admin', (body) => sent.push(body)),
      'GET /processes/2.2.1/maturity/history': () => json([]),
    })
    renderApp('/developer/processes?process=2.2.1')
    const card = await panel()
    const block = within(card).getByRole('region', { name: 'Зрелость' })
    expect(await within(block).findByText('Оценок ещё не было')).toBeInTheDocument()
    await userEvent.type(within(block).getByLabelText('Комментарий'), 'Без уровня')
    await userEvent.click(within(block).getByRole('button', { name: 'Сохранить оценку' }))
    expect(await within(block).findByRole('alert')).toHaveTextContent('Выберите уровень')
    expect(sent).toEqual([])
  })

  it('viewer: только текущая оценка — без формы и истории', async () => {
    mockApi(panelHandlers('viewer'))
    renderApp('/developer/processes?process=2.2.1')
    const card = await panel()
    const block = within(card).getByRole('region', { name: 'Зрелость' })
    expect(await within(block).findByText('3 · Определённый')).toBeInTheDocument()
    expect(within(block).getByText('Регламент утверждён')).toBeInTheDocument()
    expect(within(block).queryByLabelText('Уровень зрелости')).not.toBeInTheDocument()
    expect(within(block).queryByRole('region', { name: 'История оценок' })).not.toBeInTheDocument()
  })
})

describe('зрелость в перечне процессов', () => {
  it('колонка «Зрелость» с чипом уровня и фильтр «Не оценено»; чип открывает карточку', async () => {
    mockApi({
      ...pageHandlers('viewer'),
      'GET /processes/1.1/maturity/history': () => json([]),
    })
    renderApp('/developer/processes')
    const table = await screen.findByRole('table', { name: 'Перечень бизнес-процессов' })
    expect(within(table).getByRole('columnheader', { name: 'Зрелость' })).toBeInTheDocument()
    const row = within(table).getByText('Стратегическое управление').closest('tr') as HTMLElement
    expect(await within(row).findByText('3 · Определённый')).toBeInTheDocument()
    const dev = within(table).getByText('Девелопмент').closest('tr') as HTMLElement
    const devLevel = within(dev).getByRole('button', { name: /^Зрелость 2\.1:/ })
    expect(within(devLevel).getByText('не оценено')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: 'Не оценено' }))
    expect(screen.getByText(/^Найдено процессов/)).toHaveTextContent('Найдено процессов: 7')
    // оценённые без неоценённых потомков скрыты; предок неоценённого (1.1) остаётся как путь
    expect(within(table).queryByText('Строительство')).not.toBeInTheDocument()
    expect(within(table).getByText('Девелопмент')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Не оценено' }))

    await userEvent.click(
      within(row).getByRole('button', { name: 'Зрелость 1.1: открыть карточку процесса' }),
    )
    const card = await processCard('Стратегическое управление')
    expect(
      within(card).getByRole('heading', { name: processCardName('Стратегическое управление') }),
    ).toBeInTheDocument()
  })
})
