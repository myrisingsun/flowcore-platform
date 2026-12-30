import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ControlPanel, ControlPanelProvider, Popover, usePanelState } from '../src/components'
import { MultiFilter } from '../src/features/risk/matrix/MultiFilter'
import { itTopOverview, systemsFixture } from './fixtures/it'
import { processTreeFixture } from './fixtures/processes'
import { json, mockApi, renderApp, testUser } from './helpers'

/** «Скрыть панель» (спринт 66, ADR-50): компонент, хранение, счётчик, страницы. Данные — «Синт-…». */

const KEY = 'headcount.panel.hidden'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

const hideButton = () => screen.getByRole('button', { name: 'Скрыть панель' })
/** Кнопка верхней полосы: в строке о фильтрах — такая же по подписи. */
const topToggle = () => document.querySelector<HTMLElement>('header [data-panel-toggle]')!
const line = () => document.querySelector<HTMLElement>('[data-panel-line]')

function Toggle() {
  const { hidden, present, setHidden } = usePanelState()
  return present ? (
    <button type="button" data-panel-toggle="" onClick={() => setHidden(!hidden)}>
      переключить
    </button>
  ) : null
}
const toggle = () => screen.queryByRole('button', { name: 'переключить' })

function Search({ hint, onReset }: { hint?: string; onReset?: () => void }) {
  const [query, setQuery] = useState('')
  return (
    <ControlPanel active={Number(query !== '')} hint={hint} onReset={onReset}>
      <input aria-label="Синт-поиск" value={query} onChange={(e) => setQuery(e.target.value)} />
      <input aria-label="Синт-черновик" defaultValue="" />
      <Popover label="Синт-окно" title="Синт-окно">
        {() => 'содержимое'}
      </Popover>
      <MultiFilter
        label="Синт-список"
        options={[{ value: '1', label: 'Синт-пункт' }]}
        value={[]}
        onChange={() => {}}
      />
    </ControlPanel>
  )
}

describe('ControlPanel', () => {
  it('скрытая панель смонтирована: введённое сохраняется, поля недоступны', async () => {
    render(
      <ControlPanelProvider>
        <Toggle />
        <Search />
      </ControlPanelProvider>,
    )
    const field = screen.getByLabelText('Синт-поиск')
    await userEvent.type(field, 'синт')
    await userEvent.type(screen.getByLabelText('Синт-черновик'), 'черновик')
    await userEvent.click(toggle()!)
    expect(field).toBeInTheDocument()
    expect(field).not.toBeVisible()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await userEvent.tab()
    expect(field).not.toHaveFocus()

    await userEvent.click(toggle()!)
    expect(screen.getByLabelText('Синт-поиск')).toBe(field)
    expect(field).toBeVisible()
    expect(field).toHaveValue('синт')
    expect(screen.getByLabelText('Синт-черновик')).toHaveValue('черновик')
  })

  it('строка — только у скрытой панели и только когда что-то включено', async () => {
    render(
      <ControlPanelProvider>
        <Toggle />
        <Search />
      </ControlPanelProvider>,
    )
    await userEvent.type(screen.getByLabelText('Синт-поиск'), 'с')
    expect(line()).toBeNull()
    await userEvent.click(toggle()!)
    expect(within(line()!).getByRole('status')).toHaveTextContent(/^Включено фильтров: 1$/)
    await userEvent.click(within(line()!).getByRole('button', { name: 'Показать панель' }))
    expect(line()).toBeNull()
    // строка исчезла вместе с кнопкой — фокус на такой же кнопке, а не в никуда
    expect(toggle()).toHaveFocus()

    await userEvent.clear(screen.getByLabelText('Синт-поиск'))
    await userEvent.click(toggle()!)
    expect(line()).toBeNull()
  })

  it('«Сбросить фильтры» — если у страницы есть сброс; подсказка — если без панели пусто', async () => {
    const reset = vi.fn()
    localStorage.setItem(KEY, '1')
    const { rerender } = render(
      <ControlPanelProvider>
        <Toggle />
        <ControlPanel active={2} onReset={reset} hint="Синт-подсказка" />
      </ControlPanelProvider>,
    )
    expect(within(line()!).getByRole('status')).toHaveTextContent('Включено фильтров: 2')
    await userEvent.click(within(line()!).getByRole('button', { name: 'Сбросить фильтры' }))
    expect(reset).toHaveBeenCalledOnce()
    expect(toggle()).toHaveFocus()

    rerender(
      <ControlPanelProvider>
        <Toggle />
        <ControlPanel active={0} onReset={reset} hint="Синт-подсказка" />
      </ControlPanelProvider>,
    )
    expect(within(line()!).getByRole('status')).toHaveTextContent('Синт-подсказка')
    expect(screen.queryByRole('button', { name: 'Сбросить фильтры' })).not.toBeInTheDocument()
  })

  it('несколько панелей скрываются вместе; кнопка есть, пока осталась хоть одна', () => {
    localStorage.setItem(KEY, '1')
    const view = (first: boolean, second: boolean, absent = false) => (
      <ControlPanelProvider>
        <Toggle />
        {first ? <ControlPanel active={1}>первая</ControlPanel> : null}
        {second ? (
          <ControlPanel active={3} absent={absent}>
            вторая
          </ControlPanel>
        ) : null}
      </ControlPanelProvider>
    )
    const { rerender } = render(view(true, true))
    expect(screen.getByText('первая')).not.toBeVisible()
    expect(screen.getByText('вторая')).not.toBeVisible()
    expect(document.querySelectorAll('[data-panel-line]')).toHaveLength(2)
    rerender(view(false, true))
    expect(toggle()).toBeInTheDocument()
    rerender(view(false, true, true))
    expect(toggle()).toBeNull()
    rerender(view(false, false))
    expect(toggle()).toBeNull()
  })

  it('окно, открытое из панели, закрывается вместе с ней', async () => {
    let state: ReturnType<typeof usePanelState> | undefined
    function Probe() {
      const current = usePanelState()
      return <span ref={() => void (state = current)} />
    }
    render(
      <ControlPanelProvider>
        <Probe />
        <Search />
      </ControlPanelProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Синт-окно' }))
    expect(screen.getByRole('dialog', { name: 'Синт-окно' })).toBeInTheDocument()
    act(() => state!.setHidden(true))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => state!.setHidden(false))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // список фильтра риск-модуля — не `Popover`, но закрывается так же
    await userEvent.click(screen.getByRole('button', { name: /Синт-список/ }))
    expect(screen.getByLabelText('Синт-пункт')).toBeInTheDocument()
    act(() => state!.setHidden(true))
    act(() => state!.setHidden(false))
    expect(screen.queryByLabelText('Синт-пункт')).not.toBeInTheDocument()
  })

  it('положение: в хранилище только 0 и 1, читается при открытии', async () => {
    const first = render(
      <ControlPanelProvider>
        <Toggle />
        <Search />
      </ControlPanelProvider>,
    )
    await userEvent.click(toggle()!)
    expect({ ...localStorage }).toEqual({ [KEY]: '1' })
    first.unmount()
    render(
      <ControlPanelProvider>
        <Toggle />
        <Search />
      </ControlPanelProvider>,
    )
    expect(screen.getByLabelText('Синт-поиск')).not.toBeVisible()
    await userEvent.click(toggle()!)
    expect({ ...localStorage }).toEqual({ [KEY]: '0' })
  })

  it('хранилище недоступно: панель скрывается и возвращается', async () => {
    const denied = () => {
      throw new Error('Синт-запрет')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
    render(
      <ControlPanelProvider>
        <Toggle />
        <Search />
      </ControlPanelProvider>,
    )
    const field = screen.getByLabelText('Синт-поиск')
    expect(field).toBeVisible()
    await userEvent.click(toggle()!)
    expect(field).not.toBeVisible()
    await userEvent.click(toggle()!)
    expect(field).toBeVisible()
  })

  it('вне каркаса сервиса панель показана', () => {
    localStorage.setItem(KEY, '1')
    render(<Search />)
    expect(screen.getByLabelText('Синт-поиск')).toBeVisible()
  })
})

function api(extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    'GET /auth/me': () => json(testUser('admin', ['developer', 'mc'])),
    'GET /processes/tree': () => json(processTreeFixture()),
    'GET /it-systems': () => json(systemsFixture()),
    'GET /maturity/it/overview': () => json(itTopOverview()),
    ...extra,
  })
}

describe('«Скрыть панель» на страницах', () => {
  it('фильтр → скрыть → строка с числом → показать: введённое на месте, фокус на кнопке', async () => {
    api()
    renderApp('/developer/it-systems')
    await screen.findByText('1С:ERP')
    const field = screen.getByLabelText('Поиск системы')
    await userEvent.type(field, 'сэд')
    expect(topToggle()).toBe(hideButton())
    expect(topToggle()).toHaveAttribute('title', 'Скрыть панель')

    await userEvent.click(topToggle())
    expect(topToggle()).toHaveAccessibleName('Показать панель')
    expect(topToggle()).toHaveFocus()
    expect(field).not.toBeVisible()
    expect(screen.getByText('Включено фильтров: 1')).toBeInTheDocument()
    // содержимое по-прежнему отобрано
    expect(screen.queryByText('1С:ERP')).not.toBeInTheDocument()

    await userEvent.keyboard('{Enter}')
    expect(field).toBeVisible()
    expect(field).toHaveValue('сэд')
    expect(screen.queryByText(/^Включено фильтров/)).not.toBeInTheDocument()
  })

  it('положение переходит в другой раздел и контур; на странице без панели кнопки нет', async () => {
    api()
    renderApp('/developer/it-systems')
    await screen.findByText('1С:ERP')
    await userEvent.click(topToggle())
    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    await screen.findByText('1С:ERP')
    expect(screen.getByLabelText('Поиск системы')).not.toBeVisible()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    await userEvent.click(within(menu).getByRole('link', { name: 'Карта процессов' }))
    expect(await screen.findByLabelText('Поиск процесса')).not.toBeVisible()
    expect(topToggle()).toHaveAccessibleName('Показать панель')

    await userEvent.click(within(menu).getByRole('link', { name: 'Начало работы' }))
    expect(await screen.findByRole('heading', { name: 'Начало работы', level: 1 })).toBeVisible()
    await waitFor(() => expect(topToggle()).toBeNull())
  })

  it('пока данные загружаются, место кнопки уже занято', async () => {
    let reply: (response: Response) => void = () => {}
    api({
      'GET /processes/owners': () => new Promise<Response>((resolve) => (reply = resolve)),
    })
    renderApp('/developer/process-owners')
    await screen.findByText('Загрузка…')
    expect(hideButton()).toBeInTheDocument()
    await act(async () => reply(json({ import: null, rows: [], unmatched: [] })))
    expect(await screen.findByLabelText(/^Поиск по ФИО/)).toBeVisible()
    expect(hideButton()).toBeInTheDocument()
  })

  it('карта процессов: поиск и каждый фильтр — по одному', async () => {
    api()
    renderApp('/developer/processes')
    await userEvent.type(await screen.findByLabelText('Поиск процесса'), 'а')
    await userEvent.click(screen.getByLabelText('Не оценено'))
    await userEvent.click(screen.getByLabelText('ИТ не оценено'))
    await userEvent.click(topToggle())
    expect(
      screen.getByText(/^Включено фильтров: 3 · (Найдено процессов: \d+|Ничего не найдено)$/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Карта' })).not.toBeInTheDocument()
  })

  it('сравнение: запросы не выбраны — строка подсказывает, где их выбирают', async () => {
    localStorage.setItem(KEY, '1')
    api({ 'GET /requests?limit=200': () => json({ items: [], total: 0 }) })
    renderApp('/developer/compare')
    expect(await screen.findByText('Запросы и версии выбирают на панели')).toBeInTheDocument()
  })
})
