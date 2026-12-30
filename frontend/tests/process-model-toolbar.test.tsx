import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { Chip, Popover, ToastProvider } from '../src/components'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  KEY_SALES,
  pointsFixture,
  POSITION_PROCESSES,
  positionFixture,
  processPointsFixture,
} from './fixtures/processModel'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import {
  closeModelWindow,
  json,
  mockApi,
  modelChips,
  modelCombo,
  modelField,
  modelRadio,
  openModelPanel,
  openModelWindow,
  testUser,
  type TestRole,
} from './helpers'

/**
 * Панель настроек «Процессной модели» (спринт 55, ADR-44): четыре кнопки с окнами, метки
 * включённых настроек, «×» и «Сбросить всё», старые ссылки, гость. Данные — «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const PATH = '/developer/process-model'
const FIRST = /^Процесс 2\.1 «/
const SCENARIO = 'Синт-Сценарий внешний'
const POINT = 'Синт-Решение инвестиционного комитета'

let location = ''
function Probe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    location = pathname + search
  }, [pathname, search])
  return null
}
const params = () => Object.fromEntries(new URLSearchParams(location.split('?')[1] ?? ''))

async function open(query = '', role: TestRole = 'admin') {
  mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(analysisTreeFixture()),
    'GET /process-model': () =>
      json({
        flows: analysisFlowsFixture(),
        control_points: pointsFixture(),
        process_points: processPointsFixture(),
        conditions: conditionsFixture(),
        process_conditions: [processConditionsRow('2.3', [11])],
        scenarios: scenariosFixture(),
      }),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
    'PUT /me/ui-preferences/table:process-model.view': (init) =>
      json({ key: 'table:process-model.view', value: JSON.parse(String(init?.body)) }),
    ...Object.fromEntries(
      Object.keys(POSITION_PROCESSES).map((key) => [
        `GET /positions/${encodeURIComponent(key)}`,
        () => json(positionFixture(key)),
      ]),
    ),
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[PATH + query]}>
          <App />
          <Probe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: FIRST })
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const remove = (text: string) => userEvent.click(button(`Сбросить: ${text}`))
const search = () => screen.getByRole('searchbox', { name: 'Поиск процесса' })
const TRACE = 'Трассировка: Д.8 — к процессу, соседи'

describe('Popover', () => {
  const show = () =>
    render(
      <>
        <Popover label="Настройки" title="Окно настроек">
          {(close) => (
            <button type="button" onClick={close}>
              Готово
            </button>
          )}
        </Popover>
        <button type="button">Рядом</button>
      </>,
    )
  const trigger = () => screen.getByRole('button', { name: 'Настройки' })
  const dialog = () => screen.queryByRole('dialog', { name: 'Окно настроек' })

  it('Esc, щелчок вне окна, «×» и `close` закрывают окно; фокус возвращается на кнопку', async () => {
    show()
    const ways: Array<() => unknown> = [
      () => fireEvent.keyDown(document, { key: 'Escape' }),
      () => fireEvent.click(dialog()?.parentElement as HTMLElement),
      () => userEvent.click(screen.getByRole('button', { name: 'Закрыть «Окно настроек»' })),
      () => userEvent.click(screen.getByRole('button', { name: 'Готово' })),
    ]
    for (const way of ways) {
      await userEvent.click(trigger())
      expect(trigger()).toHaveAttribute('aria-expanded', 'true')
      expect(dialog()).toContainElement(document.activeElement as HTMLElement)
      await way()
      expect(dialog()).not.toBeInTheDocument()
      expect(trigger()).toHaveAttribute('aria-expanded', 'false')
      expect(trigger()).toHaveFocus()
    }
  })

  it('щелчок внутри окна его не закрывает', async () => {
    show()
    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('heading', { name: 'Окно настроек' }))
    expect(dialog()).toBeInTheDocument()
  })
})

describe('Chip', () => {
  it('без `onRemove` кнопки нет; с ним «×» подписан для экранного диктора', async () => {
    const onRemove = vi.fn()
    const { rerender } = render(<Chip>Синт-метка</Chip>)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    rerender(
      <Chip onRemove={onRemove} removeLabel="Сбросить: Синт-метка">
        Синт-метка
      </Chip>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить: Синт-метка' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})

describe('панель настроек', () => {
  it('поиск и четыре кнопки; повторяющих кнопок и строки состояния нет', async () => {
    await open()
    const bar = screen.getByRole('group', { name: 'Настройки схемы' })
    expect(
      within(bar)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Подсветка', 'Сценарий', 'Вид', 'Ещё'])
    // подписи над полем нет — имя поля задано для экранного диктора
    expect(search()).toBeInTheDocument()
    expect(within(bar).queryByText('Поиск процесса')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Сейчас включено' })).not.toBeInTheDocument()
    for (const name of ['Панель точек', 'Справочник точек', 'Условия', 'Сбросить'])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it('«Ещё»: две панели и ссылка на справочники', async () => {
    await open()
    const more = openModelWindow('Ещё')
    expect(within(more).getByRole('link', { name: 'Справочники процессов' })).toHaveAttribute(
      'href',
      '/developer/process-dictionaries',
    )
    const side = await openModelPanel('Контрольные точки')
    expect(screen.queryByRole('dialog', { name: 'Ещё' })).not.toBeInTheDocument()
    expect(within(side).getByRole('heading', { name: 'Контрольные точки' })).toHaveFocus()
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    expect(button('Ещё')).toHaveFocus()
  })

  it('«Вид»: «Контрольные точки» — и в сжатом, и в расширенном; у «Внешних сторон» — пояснение', async () => {
    await open()
    const boxes = () =>
      within(openModelWindow('Вид'))
        .getAllByRole('checkbox')
        .map((el) => el.getAttribute('aria-label'))
    expect(boxes()).toEqual(['Контрольные точки'])
    await userEvent.click(modelField('Контрольные точки'))
    expect(document.querySelector('g[data-process] [data-points]')).toBeNull()
    await userEvent.click(modelRadio('Расширенный'))
    expect(boxes()).toEqual(['Владелец', 'Входы и выходы', 'Внешние стороны', 'Контрольные точки'])
    expect(modelField('Контрольные точки')).not.toBeChecked()
    expect(modelField('Внешние стороны')).toHaveAccessibleDescription('Вместе с «Входы и выходы»')
    // вид — не «включённая настройка»: метки нет
    expect(modelChips()).toEqual([])
  })

  it('трассировка из окна «Подсветка»: без выбранного процесса недоступна, затем действует сразу', async () => {
    await open()
    expect(modelCombo('Подсветить по')).toHaveValue('none')
    const direction = () =>
      within(openModelWindow('Подсветка')).getByRole('combobox', { name: 'Трассировка' })
    const depth = () =>
      within(openModelWindow('Подсветка')).getByRole('combobox', { name: 'Глубина' })
    expect(direction()).toBeDisabled()
    expect(openModelWindow('Подсветка')).toHaveTextContent('сначала нажмите процесс на схеме')
    closeModelWindow()

    fireEvent.click(document.querySelector('g[data-process="2.8"]') as Element)
    openModelWindow('Подсветка')
    expect(depth()).toBeDisabled()
    await userEvent.selectOptions(direction(), 'К процессу')
    await userEvent.selectOptions(depth(), 'Соседи')
    await waitFor(() => expect(params()).toEqual({ sel: '2.8', trace: 'to', depth: '1' }))
    expect(modelChips()).toEqual([TRACE])
    await userEvent.selectOptions(direction(), 'Нет')
    await waitFor(() => expect(params()).toEqual({ sel: '2.8' }))
    expect(modelChips()).toEqual([])
  })
})

describe('строка состояния', () => {
  it('на каждую настройку — метка; «×» снимает только её', async () => {
    await open('?sel=2.8&trace=to&depth=1&sc=2&hide=1')
    const scenario = `Сценарий: ${SCENARIO}`
    await waitFor(() => expect(modelChips()).toEqual([TRACE, scenario, 'Неактивные скрыты']))

    await remove(TRACE)
    await waitFor(() => expect(params()).toEqual({ sel: '2.8', sc: '2', hide: '1' }))
    expect(modelChips()).toEqual([scenario, 'Неактивные скрыты'])
    // метка исчезла вместе с «×» — фокус на кнопке её настройки
    expect(button('Подсветка')).toHaveFocus()

    await remove('Неактивные скрыты')
    await waitFor(() => expect(params()).toEqual({ sel: '2.8', sc: '2' }))
    expect(modelChips()).toEqual([scenario])
    expect(button('Сценарий')).toHaveFocus()

    await remove(scenario)
    await waitFor(() => expect(params()).toEqual({ sel: '2.8' }))
    expect(screen.queryByRole('group', { name: 'Сейчас включено' })).not.toBeInTheDocument()
  })

  it('«Неактивные скрыты» — только при выбранных условиях: без них ничего не скрыто', async () => {
    await open('?hide=1')
    expect(modelChips()).toEqual([])
    cleanup()
    await open('?hide=1&sc=2')
    await waitFor(() =>
      expect(modelChips()).toEqual([`Сценарий: ${SCENARIO}`, 'Неактивные скрыты']),
    )
  })

  it('метки: направление, владелец, контрольная точка, свой выбор условий', async () => {
    await open('?cond=12,21')
    const own = 'Сценарий: свой выбор, условий: 2'
    await waitFor(() => expect(modelChips()).toEqual([own]))
    await userEvent.selectOptions(modelCombo('Подсветить по'), 'direction')
    // вид подсветки выбран, значение — нет: ничего не включено
    expect(modelChips()).toEqual([own])
    await userEvent.selectOptions(modelCombo('Направление'), 'Синт-Продажи (3)')
    expect(modelChips()).toEqual(['Подсветка: направление — Синт-Продажи', own])
    await userEvent.selectOptions(modelCombo('Подсветить по'), 'point')
    await userEvent.selectOptions(modelCombo('Контрольная точка'), '1')
    await waitFor(() =>
      expect(modelChips()).toEqual([`Подсветка: контрольная точка — ${POINT}`, own]),
    )
    await userEvent.selectOptions(modelCombo('Подсветить по'), 'owner')
    await userEvent.selectOptions(modelCombo('Владелец'), 'Синт-Директор по продажам (2)')
    const owner = 'Владелец: Синт-Директор по продажам'
    await waitFor(() => expect(modelChips()).toEqual([owner, own]))
    closeModelWindow()
    await remove(owner)
    await waitFor(() => expect(params()).toEqual({ cond: '12,21' }))
    expect(modelChips()).toEqual([own])
  })

  it('«Сбросить всё» снимает подсветку и сценарий; выбранный процесс, поиск и вид остаются', async () => {
    await open('?sel=2.8&trace=to&depth=1&sc=2&hide=1')
    await userEvent.click(modelRadio('Расширенный'))
    closeModelWindow()
    await userEvent.type(search(), 'строит')
    await userEvent.click(button('Сбросить всё'))
    await waitFor(() => expect(params()).toEqual({ sel: '2.8' }))
    expect(modelChips()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Сбросить всё' })).not.toBeInTheDocument()
    expect(document.querySelector('[data-inactive], g[data-dim]')).toBeNull()
    expect(search()).toHaveValue('строит')
    expect(screen.getByText('Найдено на схеме: 1')).toHaveAttribute('role', 'status')
    expect(document.querySelector('g[data-process="2.8"]')).toHaveAttribute('aria-pressed', 'true')
    expect(modelRadio('Расширенный')).toBeChecked()
  })

  it('быстрые изменения подряд, пока адрес не обновился: снятое не возвращается', async () => {
    await open('?sel=2.8&trace=to&depth=1&sc=2&hide=1')
    await waitFor(() => expect(modelChips()).toHaveLength(3))
    const marks = [
      button(`Сбросить: ${TRACE}`),
      button(`Сбросить: Сценарий: ${SCENARIO}`),
      button('Сбросить: Неактивные скрыты'),
    ]
    marks.forEach((mark) => mark.click())
    await waitFor(() => expect(params()).toEqual({ sel: '2.8' }))
  })

  it('старые ссылки с `trace`, `owner`, `cp`, `sc`, `cond` открывают тот же вид', async () => {
    const cases: Array<[string, string[]]> = [
      ['?sel=2.8&trace=to&depth=1', [TRACE]],
      [`?owner=${encodeURIComponent(KEY_SALES)}`, ['Владелец: Синт-Директор по продажам']],
      ['?cp=1', [`Подсветка: контрольная точка — ${POINT}`]],
      ['?sc=2', [`Сценарий: ${SCENARIO}`]],
      ['?cond=12', ['Сценарий: свой выбор, условий: 1']],
    ]
    for (const [query, expected] of cases) {
      await open(query)
      await waitFor(() => expect(modelChips()).toEqual(expected))
      expect(new URLSearchParams(location.split('?')[1]).toString()).toBe(
        new URLSearchParams(query).toString(),
      )
      // подсвечена или неактивна часть схемы — как до переезда настроек
      expect(document.querySelector('g[data-dim], g[data-inactive]')).not.toBeNull()
      cleanup()
    }
  })
})

describe('боковая панель поверх панели узла', () => {
  const side = (name: string) => screen.findByRole('complementary', { name })
  const node = () => document.querySelector('g[data-process="2.8"]') as Element
  const TRACED = { sel: '2.8', trace: 'to', depth: '1' }
  const openers: Array<[string, () => Promise<unknown>]> = [
    ['Сценарий', () => userEvent.click(button('Сценарий'))],
    ['Контрольные точки', () => openModelPanel('Контрольные точки')],
    ['Проверка модели', () => openModelPanel('Проверка модели')],
  ]

  it.each(openers)(
    '«%s»: выбор и трассировка остаются, закрытие возвращает узел',
    async (name, show) => {
      await open('?sel=2.8&trace=to&depth=1')
      await side('Процесс 2.8')
      await show()
      const panel = await side(name)
      expect(screen.queryByRole('complementary', { name: 'Процесс 2.8' })).not.toBeInTheDocument()
      expect(within(panel).getByRole('heading', { name })).toHaveFocus()
      expect(params()).toEqual(TRACED)
      expect(modelChips()).toEqual([TRACE])
      expect(node()).toHaveAttribute('aria-pressed', 'true')

      fireEvent.keyDown(document, { key: 'Escape' })
      await side('Процесс 2.8')
      expect(params()).toEqual(TRACED)
      expect(button(name === 'Сценарий' ? 'Сценарий' : 'Ещё')).toHaveFocus()
    },
  )

  it('уступает место, когда выбран узел или стрелка; после их закрытия возвращается', async () => {
    await open('?sel=2.8')
    await userEvent.click(button('Сценарий'))
    await side('Сценарий')
    // тот же узел — тоже выбор
    fireEvent.click(node())
    const panel = await side('Процесс 2.8')
    expect(screen.queryByRole('complementary', { name: 'Сценарий' })).not.toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    await side('Сценарий')
    fireEvent.click(document.querySelector('[data-edge-hit]') as Element)
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Сценарий' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('complementary')).toBeInTheDocument()
  })

  it('трассировка и сценарий вместе: обе метки', async () => {
    await open('?sel=2.8&trace=to&depth=1')
    await userEvent.click(button('Сценарий'))
    await userEvent.click(within(await side('Сценарий')).getByRole('button', { name: SCENARIO }))
    await waitFor(() => expect(params()).toEqual({ ...TRACED, sc: '2' }))
    expect(modelChips()).toEqual([TRACE, `Сценарий: ${SCENARIO}`])
  })
})

describe('очистка поиска', () => {
  const clear = () => screen.queryByRole('button', { name: 'Очистить поиск' })

  it('крестик — только у заполненного поля; очищает и оставляет фокус в поле', async () => {
    await open()
    expect(clear()).not.toBeInTheDocument()
    await userEvent.type(search(), 'строит')
    await userEvent.click(clear() as HTMLElement)
    expect(search()).toHaveValue('')
    expect(search()).toHaveFocus()
    expect(clear()).not.toBeInTheDocument()
  })

  it('Esc в заполненном поле: сначала очистка, затем панель, затем выход из полного экрана', async () => {
    await open()
    await userEvent.click(button('Во весь экран'))
    await userEvent.click(button('Сценарий'))
    await screen.findByRole('complementary', { name: 'Сценарий' })
    await userEvent.type(search(), 'строит')
    await userEvent.keyboard('{Escape}')
    expect(search()).toHaveValue('')
    expect(screen.getByRole('complementary', { name: 'Сценарий' })).toBeInTheDocument()
    await userEvent.click(search())
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    await userEvent.type(search(), 'строит{Escape}')
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Схема во весь экран' })).not.toBeInTheDocument()
  })
})

describe('гость', () => {
  it('в панелях «Сценарий» и «Контрольные точки» кнопок правки нет', async () => {
    await open('', 'viewer')
    await userEvent.click(button('Сценарий'))
    const scenario = await screen.findByRole('complementary', { name: 'Сценарий' })
    expect(
      within(scenario)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ).toEqual([
      'Закрыть панель',
      'Условия',
      'Сбросить',
      'Синт-Сценарий собственныйСинт-описание сценария',
      SCENARIO,
    ])
    const points = await openModelPanel('Контрольные точки')
    expect(
      within(points).queryByRole('button', { name: /Изменить|Удалить|Добавить|Новая/ }),
    ).toBeNull()
    // справочник открывается, но без правки
    await userEvent.click(within(points).getByRole('button', { name: 'Справочник точек' }))
    const dictionary = await screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
    expect(
      within(dictionary).queryByRole('button', { name: /Изменить|Удалить|Добавить|Новая/ }),
    ).toBeNull()
  })
})
