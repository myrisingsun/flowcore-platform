import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Condition,
  ConditionsReport,
  Flow,
  ProcessConditions,
  Scenario,
} from '../src/api/processModel'
import type { ProcessReport } from '../src/api/processes'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { ProcessImportReport } from '../src/features/imports/ProcessImportReport'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  pointsFixture,
  processPointsFixture,
} from './fixtures/processModel'
import {
  conditionsReport,
  rolesReport,
  stagesReport,
  flowsReport,
  pointsReport,
} from './fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import {
  json,
  mockApi,
  problem,
  processCard,
  testUser,
  type TestRole,
  openModelPanel,
} from './helpers'

/**
 * Условия и сценарии (спринт 39, ADR-29) на странице: панель «Сценарий», выбор и адрес, «Скрыть
 * неактивные», панель узла, справочник «Условия», раздел карточки процесса, поле «Условия» формы
 * связи, окно удаления процесса и блок отчёта загрузки. Названия — «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const PATH = '/developer/process-model'

type Handler = (init?: RequestInit) => Response | Promise<Response>

interface State {
  conditions: Condition[]
  processConditions: ProcessConditions[]
  scenarios: Scenario[]
  flows: Flow[]
}

/**
 * Модель: 2.3 — генподряд собственный (11), 2.8 — внешний (12); связь 1 (2.1 → 2.2) — паркинг
 * есть (21). Сценарий 1 — собственный, сценарий 2 — внешний и паркинг есть.
 */
function api({ role = 'admin' as TestRole, extra = {} as Record<string, Handler> } = {}) {
  const tree = analysisTreeFixture()
  const flat = (nodes: typeof tree): typeof tree => nodes.flatMap((p) => [p, ...flat(p.children)])
  const state: State = {
    conditions: conditionsFixture(),
    processConditions: [processConditionsRow('2.3', [11]), processConditionsRow('2.8', [12])],
    scenarios: scenariosFixture(),
    flows: analysisFlowsFixture().map((f) =>
      f.id === 1 ? { ...f, condition_value_ids: [21] } : f,
    ),
  }
  const calls = mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(tree),
    'GET /process-model': () =>
      json({
        flows: state.flows,
        control_points: [],
        process_points: [],
        conditions: state.conditions,
        process_conditions: state.processConditions,
        scenarios: state.scenarios,
      }),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
    'GET /processes/2.8': () => json(flat(tree).find((p) => p.number === '2.8')),
    'GET /processes/2.8/positions': () => json([]),
    ...extra,
  })
  return { calls, state }
}

const router = { location: '' }
function RouterProbe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    router.location = pathname + search
  }, [pathname, search])
  return null
}
const search = () => new URLSearchParams(router.location.split('?')[1] ?? '')

const FIRST = 'Процесс 2.1 «Поиск земельных участков»'

async function open(path = PATH) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <RouterProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: FIRST })
}

const node = (number: string) =>
  document.querySelector(`g[data-process="${number}"]`) as unknown as HTMLElement
const inactive = () =>
  [...document.querySelectorAll('g[data-process][data-inactive]')]
    .map((el) => el.getAttribute('data-process'))
    .sort()
const shown = () => document.querySelectorAll('g[data-process]').length
/** Узлы ветки 2.3 на схеме: 2.3 и его подпроцессы со связями — неактивны вместе с 2.3. */
const BRANCH_23 = ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.3.2']
const panel = (name: string) => screen.findByRole('complementary', { name })
const body = (init?: RequestInit) => JSON.parse(String(init?.body)) as unknown
const sent = (calls: ReturnType<typeof api>['calls'], method: string, path: string) =>
  calls.mock.calls
    .filter(([input, init]) => init?.method === method && String(input).endsWith(path))
    .map(([, init]) => body(init))

/** Карточка процесса в режиме правки (ADR-40): кнопки вкладок — только после «Редактировать». */
async function editCard(name: string) {
  const card = await processCard(name)
  await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
  return card
}

async function openScenario() {
  await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
  return panel('Сценарий')
}

describe('«Процессная модель» · сценарий', () => {
  it('сохранённые сценарии: применение — `sc`, разные неактивные ветви; правка выбора — `cond`', async () => {
    api()
    await open()
    expect(inactive()).toEqual([])
    const side = await openScenario()
    expect(side).toHaveTextContent('Условие не выбрано — показаны все ветви')
    const saved = within(side).getByRole('region', { name: 'Сохранённые сценарии' })
    await userEvent.click(within(saved).getByRole('button', { name: /^Синт-Сценарий собственный/ }))
    await waitFor(() => expect(inactive()).toEqual(['2.8']))
    expect(search().get('sc')).toBe('1')
    expect(search().get('cond')).toBeNull()
    expect(side).toHaveTextContent('Применён сценарий «Синт-Сценарий собственный»')
    expect(screen.getByText('Сценарий: Синт-Сценарий собственный')).toBeInTheDocument()

    await userEvent.click(within(saved).getByRole('button', { name: /^Синт-Сценарий внешний/ }))
    // подпроцессы 2.3 — свои узлы, неактивны по родителю
    await waitFor(() => expect(inactive()).toEqual(BRANCH_23))
    expect(search().get('sc')).toBe('2')
    // стрелка 2.3 → 2.4: все связи неактивны
    expect(document.querySelector('g[data-edge="2.3>2.4"]')).toHaveAttribute('data-inactive')

    // своё значение после сценария — выбор становится своим
    const choice = within(side).getByRole('region', { name: 'Выбор условий' })
    await userEvent.selectOptions(
      within(choice).getByRole('combobox', { name: 'Синт-Паркинг' }),
      'Синт-нет',
    )
    await waitFor(() => expect(search().get('cond')).toBe('12,22'))
    expect(search().get('sc')).toBeNull()
    // связь 1 (паркинг есть) неактивна; стрелка 2.1 → 2.2 из одной связи — неактивна
    expect(document.querySelector('g[data-edge="2.1>2.2"]')).toHaveAttribute('data-inactive')
    expect(side).toHaveTextContent('Свой выбор условий')

    // «Любое» по генподряду — 2.3 снова активен
    await userEvent.selectOptions(
      within(choice).getByRole('combobox', { name: 'Синт-Генподряд' }),
      'Любое',
    )
    await waitFor(() => expect(inactive()).toEqual([]))
    expect(search().get('cond')).toBe('22')
    await userEvent.click(within(side).getByRole('button', { name: 'Сбросить' }))
    await waitFor(() => expect(search().get('cond')).toBeNull())
    expect(document.querySelector('[data-inactive]')).toBeNull()
  })

  it('«Скрыть неактивные» убирает узлы и стрелки; без него узлы остаются на месте', async () => {
    api()
    await open(`${PATH}?sc=2`)
    await waitFor(() => expect(inactive()).toEqual(BRANCH_23))
    const total = shown()
    const before = node('2.4').querySelector('rect')?.getAttribute('x')
    // стиль сценария координаты не меняет: узел 2.4 там же, где без выбора
    const side = await openScenario()
    await userEvent.click(within(side).getByRole('checkbox', { name: 'Скрыть неактивные' }))
    await waitFor(() => expect(node('2.3')).toBeNull())
    expect(search().get('hide')).toBe('1')
    // скрыта только ветка 2.3: 2.1.2 и 2.17 активны и остаются узлами, хотя их единственные
    // связи — с веткой 2.3 — неактивны (ADR-29: скрываются неактивные узлы и стрелки)
    expect(shown()).toBe(total - BRANCH_23.length)
    expect(node('2.1.2')).not.toBeNull()
    expect(node('2.17')).not.toBeNull()
    expect(document.querySelector('g[data-edge="2.1.2>2.3.1"]')).toBeNull()
    expect(document.querySelector('g[data-edge="2.3>2.4"]')).toBeNull()
    expect(document.querySelector('[data-inactive]')).toBeNull()
    await userEvent.click(within(side).getByRole('checkbox', { name: 'Скрыть неактивные' }))
    await waitFor(() => expect(node('2.3')).not.toBeNull())
    expect(node('2.4').querySelector('rect')?.getAttribute('x')).toBe(before)
  })

  it('процесс, скрытый «Скрыть неактивные», из списка панели: флажок снимается, узел выбран, сообщение', async () => {
    api({
      extra: {
        'GET /process-model': () =>
          json({
            flows: analysisFlowsFixture(),
            control_points: pointsFixture(),
            process_points: processPointsFixture(),
            conditions: conditionsFixture(),
            process_conditions: [processConditionsRow('2.3', [11])],
            scenarios: scenariosFixture(),
          }),
      },
    })
    await open(`${PATH}?sc=2&hide=1`)
    await waitFor(() => expect(node('2.3')).toBeNull())
    const points = await openModelPanel('Контрольные точки')
    const list = within(points).getByRole('list', {
      name: 'Процессы точки Синт-Решение инвестиционного комитета',
    })
    // первая строка — 2.3: неактивен при сценарии 2 и скрыт
    await userEvent.click(within(list).getAllByRole('button')[0])
    await waitFor(() => expect(search().get('sel')).toBe('2.3'))
    expect(search().get('hide')).toBeNull()
    expect(search().get('sc')).toBe('2')
    expect(
      await screen.findByText(
        'Процесс неактивен в выбранном сценарии — «Скрыть неактивные» выключено',
      ),
    ).toBeVisible()
    await panel('Процесс 2.3')
    expect(node('2.3')).toHaveAttribute('data-inactive', '')
  })

  it('ссылка восстанавливает сценарий, свой выбор и «Скрыть неактивные»; неизвестные id убираются', async () => {
    api()
    await open(`${PATH}?cond=12,11,999&hide=1`)
    // два значения одного условия — первое; неизвестный id убран из адреса
    await waitFor(() => expect(search().get('cond')).toBe('12'))
    expect(search().get('hide')).toBe('1')
    await waitFor(() => expect(node('2.3')).toBeNull())
    expect(screen.getByText('Сценарий: свой выбор, условий: 1')).toBeInTheDocument()
  })

  it('`sc` сценария, которого нет, убирается из адреса', async () => {
    api()
    await open(`${PATH}?sc=99&sel=2.8`)
    await waitFor(() => expect(search().get('sc')).toBeNull())
    expect(search().get('sel')).toBe('2.8')
    expect(document.querySelector('[data-inactive]')).toBeNull()
  })

  it('гость применяет и меняет выбор, но не сохраняет сценарий', async () => {
    const { calls } = api({ role: 'viewer' })
    await open()
    const side = await openScenario()
    await userEvent.selectOptions(
      within(side).getByRole('combobox', { name: 'Синт-Генподряд' }),
      'Синт-внешний',
    )
    await waitFor(() => expect(inactive()).toEqual(BRANCH_23))
    expect(within(side).queryByRole('button', { name: 'Сохранить как сценарий' })).toBeNull()
    expect(within(side).queryByRole('button', { name: /^(Изменить|Удалить) сценарий/ })).toBeNull()
    await userEvent.click(within(side).getByRole('button', { name: /^Синт-Сценарий собственный/ }))
    await waitFor(() => expect(search().get('sc')).toBe('1'))
    expect(calls.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')).toEqual([])
  })

  it('сохранить как сценарий: тело — пары «условие — значение»; новый сценарий применён', async () => {
    const { calls, state } = api({
      extra: {
        'POST /process-model/scenarios': (init) => {
          const created = { id: 3, sort: 3, description: null, ...(body(init) as object) }
          state.scenarios = [...state.scenarios, created as Scenario]
          return json(created, 201)
        },
      },
    })
    await open(`${PATH}?cond=22,12`)
    const side = await openScenario()
    await userEvent.click(within(side).getByRole('button', { name: 'Сохранить как сценарий' }))
    const form = await screen.findByRole('dialog', { name: 'Новый сценарий' })
    expect(form).toHaveTextContent('Синт-Генподряд: Синт-внешний; Синт-Паркинг: Синт-нет')
    await userEvent.type(within(form).getByLabelText('Название'), 'Синт-Сценарий новый')
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(search().get('sc')).toBe('3'))
    expect(sent(calls, 'POST', '/process-model/scenarios')).toEqual([
      {
        name: 'Синт-Сценарий новый',
        description: null,
        values: [
          { condition_id: 1, value_id: 12 },
          { condition_id: 2, value_id: 22 },
        ],
      },
    ])
  })

  it('правка сценария: название и (по отметке) текущий выбор; удаление — с подтверждением', async () => {
    const { calls, state } = api({
      extra: {
        'PATCH /process-model/scenarios/1': (init) => {
          const patch = body(init) as Partial<Scenario>
          state.scenarios = state.scenarios.map((s) => (s.id === 1 ? { ...s, ...patch } : s))
          return json(state.scenarios[0])
        },
        'DELETE /process-model/scenarios/1': () => {
          state.scenarios = state.scenarios.filter((s) => s.id !== 1)
          return new Response(null, { status: 204 })
        },
      },
    })
    await open(`${PATH}?cond=12`)
    const side = await openScenario()
    await userEvent.click(
      within(side).getByRole('button', { name: 'Изменить сценарий «Синт-Сценарий собственный»' }),
    )
    const form = await screen.findByRole('dialog', { name: 'Сценарий' })
    const name = within(form).getByLabelText('Название')
    await userEvent.clear(name)
    await userEvent.type(name, 'Синт-Сценарий переименованный')
    await userEvent.click(
      within(form).getByRole('checkbox', { name: 'Записать текущий выбор условий' }),
    )
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(search().get('sc')).toBe('1'))
    expect(sent(calls, 'PATCH', '/process-model/scenarios/1')).toEqual([
      { name: 'Синт-Сценарий переименованный', values: [{ condition_id: 1, value_id: 12 }] },
    ])
    // удаление применённого: выбор остаётся своим
    await userEvent.click(
      within(side).getByRole('button', {
        name: 'Удалить сценарий «Синт-Сценарий переименованный»',
      }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить сценарий?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(search().get('cond')).toBe('12'), { timeout: 3000 })
    expect(search().get('sc')).toBeNull()
  })

  it('применённый сценарий пропал из списка (удалён другим пользователем) — выбор остаётся своим', async () => {
    const { state } = api({
      extra: {
        // удаляется сценарий 1, а в обновлённом списке нет и применённого сценария 2
        'DELETE /process-model/scenarios/1': () => {
          state.scenarios = []
          return new Response(null, { status: 204 })
        },
      },
    })
    await open(`${PATH}?sc=2`)
    const side = await openScenario()
    await userEvent.click(
      within(side).getByRole('button', { name: 'Удалить сценарий «Синт-Сценарий собственный»' }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить сценарий?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(search().get('cond')).toBe('12,21'))
    expect(search().get('sc')).toBeNull()
    expect(inactive()).toEqual(BRANCH_23)
  })

  it('панель узла: условия процесса и состояние при выборе', async () => {
    api()
    await open(`${PATH}?sc=2`)
    fireEvent.click(node('2.3'))
    const side = await panel('Процесс 2.3')
    const section = within(side).getByRole('region', { name: 'Условия применимости' })
    expect(section).toHaveTextContent('Синт-Генподряд: Синт-собственный')
    expect(section).toHaveTextContent('Неактивен: не выполнено условие «Синт-Генподряд»')
    fireEvent.click(node('2.4'))
    const other = await panel('Процесс 2.4')
    expect(within(other).getByRole('region', { name: 'Условия применимости' })).toHaveTextContent(
      'Действует всегдаАктивен при выбранных условиях',
    )
  })
})

describe('справочник «Условия»', () => {
  async function openDictionary() {
    const side = await openScenario()
    await userEvent.click(within(side).getByRole('button', { name: 'Условия' }))
    return screen.findByRole('dialog', { name: 'Условия' })
  }

  it('условия со значениями и где они используются; гость — без правки', async () => {
    api({ role: 'viewer' })
    await open()
    const dialog = await openDictionary()
    const region = within(dialog).getByRole('region', { name: 'Синт-Генподряд' })
    expect(region).toHaveTextContent('Синт-описание условия')
    expect(region).toHaveTextContent('Синт-собственныйпроцессов 0, связей 0, сценариев 0')
    expect(within(dialog).queryByRole('button', { name: 'Новое условие' })).toBeNull()
    expect(
      within(dialog).queryByRole('button', { name: /^(Удалить|Изменить|Переименовать)/ }),
    ).toBeNull()
  })

  it('новое условие: значения по строкам; разделители — ошибка под полем', async () => {
    const { calls } = api({
      extra: {
        'POST /process-model/conditions': () => json(conditionsFixture()[0], 201),
      },
    })
    await open()
    const dialog = await openDictionary()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Новое условие' }))
    const form = await screen.findByRole('dialog', { name: 'Новое условие' })
    await userEvent.type(within(form).getByLabelText('Название'), 'Синт-Отделка: да')
    await userEvent.type(
      within(form).getByLabelText('Значения — по одному в строке'),
      'Синт-чистовая{enter}Синт-без отделки{enter}{enter}',
    )
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    expect(
      await within(form).findByText('В названии нельзя использовать «:», «;» и «|»'),
    ).toBeVisible()
    const name = within(form).getByLabelText('Название')
    await userEvent.clear(name)
    await userEvent.type(name, 'Синт-Отделка')
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(sent(calls, 'POST', '/process-model/conditions')).toEqual([
        { name: 'Синт-Отделка', description: null, values: ['Синт-чистовая', 'Синт-без отделки'] },
      ]),
    )
  })

  it('используемое значение не удаляется — текст сервера', async () => {
    api({
      extra: {
        'DELETE /process-model/condition-values/11': () =>
          new Response(
            JSON.stringify({
              status: 409,
              detail: 'Значение используется: процессов 1, связей 0, сценариев 1',
              processes: 1,
              flows: 0,
              scenarios: 1,
            }),
            { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
          ),
      },
    })
    await open()
    const dialog = await openDictionary()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить значение «Синт-собственный»' }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить значение?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      'Значение используется: процессов 1, связей 0, сценариев 1',
    )
  })

  it('удаление условия: сводка трёх чисел → подтверждение → `?confirm=true`', async () => {
    let deleted: string[] = []
    let impacts = 0
    const { calls } = api({
      extra: {
        'GET /process-model/conditions/1/impact': () => {
          impacts += 1
          return json({ processes: 2, flows: 1, scenarios: 2 })
        },
        'DELETE /process-model/conditions/1?confirm=true': () => {
          deleted = [...deleted, 'confirm']
          return new Response(null, { status: 204 })
        },
      },
    })
    await open()
    const dialog = await openDictionary()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить условие «Синт-Генподряд»' }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить условие?' })
    expect(
      await within(confirm).findByText(
        /Условие используется: процессов 2, связей 1, сценариев 2\./,
      ),
    ).toBeVisible()
    await userEvent.click(
      within(confirm).getByRole('button', { name: 'Удалить вместе с условиями' }),
    )
    await waitFor(() => expect(deleted).toEqual(['confirm']))
    expect(await screen.findByText('Условие удалено')).toBeInTheDocument()
    // удалённого условия на сервере нет: его сводка не перечитывается
    expect(impacts).toBe(1)
    expect(
      calls.mock.calls.some(
        ([input, init]) =>
          init?.method === 'DELETE' && String(input).endsWith('/process-model/conditions/1'),
      ),
    ).toBe(false)
  })

  it('условие без использования удаляется без `confirm`; сводка изменилась (409) — числа обновлены', async () => {
    let attempt = 0
    api({
      extra: {
        'GET /process-model/conditions/3/impact': () =>
          json({ processes: 0, flows: 0, scenarios: 0 }),
        'DELETE /process-model/conditions/3': () => {
          attempt += 1
          return new Response(
            JSON.stringify({
              status: 409,
              detail: 'Условие используется: процессов 1, связей 0, сценариев 0',
              processes: 1,
              flows: 0,
              scenarios: 0,
            }),
            { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
          )
        },
        'DELETE /process-model/conditions/3?confirm=true': () =>
          new Response(null, { status: 204 }),
      },
    })
    await open()
    const dialog = await openDictionary()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить условие «Синт-Регион»' }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить условие?' })
    expect(
      await within(confirm).findByText(
        'Условие не используется у процессов, связей, артефактов гейтов и в сценариях.',
      ),
    ).toBeVisible()
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      'Условие используется: процессов 1, связей 0, сценариев 0.',
    )
    expect(attempt).toBe(1)
    await userEvent.click(
      within(confirm).getByRole('button', { name: 'Удалить вместе с условиями' }),
    )
    expect(await screen.findByText('Условие удалено')).toBeInTheDocument()
  })
})

describe('карточка процесса · условия применимости и поле «Условия» связи', () => {
  it('раздел: чтение — по условиям; правка — один `PUT` в порядке справочника', async () => {
    const { calls, state } = api({
      extra: {
        'PUT /process-model/processes/2.8/conditions': (init) => {
          const ids = (body(init) as { value_ids: number[] }).value_ids
          state.processConditions = [
            ...state.processConditions.filter((r) => r.process_number !== '2.8'),
            processConditionsRow('2.8', ids),
          ]
          return json(processConditionsRow('2.8', ids))
        },
      },
    })
    await open(`${PATH}?process=2.8`)
    const card = await editCard('Строительство')
    await userEvent.click(within(card).getByRole('tab', { name: 'Входы и выходы' }))
    const section = within(card).getByRole('region', { name: 'Условия применимости' })
    expect(section).toHaveTextContent('Синт-Генподряд: Синт-внешний')
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить условия' }))
    const parking = within(section).getByRole('group', { name: 'Синт-Паркинг' })
    await userEvent.click(within(parking).getByRole('checkbox', { name: 'Синт-нет' }))
    const contract = within(section).getByRole('group', { name: 'Синт-Генподряд' })
    await userEvent.click(within(contract).getByRole('checkbox', { name: 'Синт-собственный' }))
    await userEvent.click(within(section).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(sent(calls, 'PUT', '/process-model/processes/2.8/conditions')).toEqual([
        { value_ids: [11, 12, 22] },
      ]),
    )
    expect(
      await within(section).findByText('Синт-Генподряд: Синт-собственный, Синт-внешний'),
    ).toBeVisible()
    expect(section).toHaveTextContent('Синт-Паркинг: Синт-нет')
    // снять всё — пустой список: действует всегда
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить условия' }))
    for (const name of ['Синт-собственный', 'Синт-внешний', 'Синт-нет'])
      await userEvent.click(within(section).getByRole('checkbox', { name }))
    await userEvent.click(within(section).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(sent(calls, 'PUT', '/process-model/processes/2.8/conditions').at(-1)).toEqual({
        value_ids: [],
      }),
    )
    expect(await within(section).findByText('Действует всегда')).toBeVisible()
  })

  it('форма связи: условия в теле; снятие всех — `[]`, без изменений — ключа нет', async () => {
    const flow7 = analysisFlowsFixture().find((f) => f.id === 7) as Flow
    const { calls, state } = api({
      extra: {
        'PATCH /process-model/flows/7': (init) => {
          const patch = body(init) as Partial<Flow>
          state.flows = state.flows.map((f) => (f.id === 7 ? { ...f, ...patch } : f))
          return json({ ...flow7, ...patch })
        },
        'POST /process-model/flows': (init) =>
          json({ ...flow7, id: 90, ...(body(init) as object) }, 201),
      },
    })
    state.flows = state.flows.map((f) => (f.id === 7 ? { ...f, condition_value_ids: [21] } : f))
    await open(`${PATH}?process=2.8`)
    const card = await editCard('Строительство')
    await userEvent.click(within(card).getByRole('tab', { name: 'Входы и выходы' }))
    const outputs = within(card).getByRole('list', { name: 'Выходы' })
    expect(outputs).toHaveTextContent('Условия: Синт-Паркинг: Синт-есть')
    const edit = () =>
      within(card).getByRole('button', { name: /^Изменить передачу «Синт-выход 7» → / })

    // правка передачи 2.8 → 2.9: снять «есть» — condition_value_ids: []
    await userEvent.click(edit())
    let form = await screen.findByRole('dialog', { name: 'Последователь процесса · 2.8' })
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Синт-есть' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(sent(calls, 'PATCH', '/process-model/flows/7')).toEqual([{ condition_value_ids: [] }]),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /^Последователь процесса/ })).toBeNull(),
    )

    // правка другого поля — условий в теле нет
    await userEvent.click(edit())
    form = await screen.findByRole('dialog', { name: 'Последователь процесса · 2.8' })
    await userEvent.type(within(form).getByLabelText('Примечание'), 'Синт-примечание')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(sent(calls, 'PATCH', '/process-model/flows/7')).toHaveLength(2))
    expect(sent(calls, 'PATCH', '/process-model/flows/7')[1]).toEqual({ note: 'Синт-примечание' })

    // новый вход от внешней стороны с условиями — в порядке справочника
    await userEvent.click(within(card).getByRole('button', { name: '+ От внешней стороны' }))
    form = await screen.findByRole('dialog', { name: 'Новый вход от внешней стороны · 2.8' })
    await userEvent.type(within(form).getByLabelText('Внешняя сторона'), 'Синт-Банк')
    await userEvent.type(
      within(form).getByLabelText('Что передаётся (необязательно)'),
      'Синт-вход новый',
    )
    await userEvent.click(within(form).getByRole('button', { name: 'Ещё' }))
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Синт-нет' }))
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Синт-внешний' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(sent(calls, 'POST', '/process-model/flows')).toEqual([
        {
          name: 'Синт-вход новый',
          source_text: 'Синт-Банк',
          target_number: '2.8',
          condition_value_ids: [12, 22],
        },
      ]),
    )
  })

  it('форма связи: правка только примечания не отправляет условия, даже с id не из справочника', async () => {
    const flow7 = analysisFlowsFixture().find((f) => f.id === 7) as Flow
    const { calls, state } = api({
      extra: {
        'PATCH /process-model/flows/7': (init) => json({ ...flow7, ...(body(init) as object) }),
      },
    })
    // 999 — значение, которого в загруженном справочнике нет (справочник устарел)
    state.flows = state.flows.map((f) =>
      f.id === 7 ? { ...f, condition_value_ids: [21, 999] } : f,
    )
    await open(`${PATH}?process=2.8`)
    const card = await editCard('Строительство')
    await userEvent.click(within(card).getByRole('tab', { name: 'Входы и выходы' }))
    await userEvent.click(
      within(card).getByRole('button', { name: /^Изменить передачу «Синт-выход 7» → / }),
    )
    const form = await screen.findByRole('dialog', { name: 'Последователь процесса · 2.8' })
    await userEvent.type(within(form).getByLabelText('Примечание'), 'Синт-примечание')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(sent(calls, 'PATCH', '/process-model/flows/7')).toEqual([{ note: 'Синт-примечание' }]),
    )
  })
})

describe('окно удаления процесса · условия применимости', () => {
  it('число процессов ветки с условиями — отдельной строкой; «Связанных записей нет» не выводится', async () => {
    api({
      extra: {
        'GET /processes/2.8/impact': () =>
          json({
            number: '2.8',
            fingerprint: 'f',
            processes: 1,
            subprocesses: 0,
            maturity_assessments: 0,
            it_assessments: 0,
            it_systems: 0,
            documents: 0,
            edits: 0,
            fm_rows: 0,
            risks: 0,
            flows: 0,
            control_points: 0,
            conditions: 1,
          }),
      },
    })
    await open(`${PATH}?process=2.8`)
    const card = await processCard('Строительство')
    await userEvent.click(within(card).getByRole('button', { name: 'Удалить' }))
    const confirm = await screen.findByRole('dialog', { name: 'Удалить процесс?' })
    expect(
      await within(confirm).findByText('Условия применимости: 1 — останутся у номера «разрывом».'),
    ).toBeVisible()
    expect(confirm).not.toHaveTextContent('Связанных записей нет')
  })
})

describe('отчёт загрузки · блок «Условия»', () => {
  const base: ProcessReport = {
    new: [],
    removed: [],
    changed: [],
    unchanged: 0,
    errors: [],
    edits_kept: [],
    kept_columns: [],
    roles_text_only: [],
    warnings: [],
    orphans: [],
    risk_linking: null,
    flows: flowsReport(),
    control_points: pointsReport(),
    conditions: conditionsReport(),
    stages: stagesReport(),
    roles: rolesReport(),
  }
  const show = (report: Partial<ProcessReport>) => {
    render(
      <MemoryRouter>
        <ProcessImportReport report={{ ...base, ...report }} />
      </MemoryRouter>,
    )
    return screen.getByRole('region', { name: 'Условия' })
  }

  it('листа нет — справочник не изменён; условия процессов — счётчиком', () => {
    const region = show({ conditions: conditionsReport({ processes_changed: 2 }) })
    expect(region).toHaveTextContent('Лист «Условия» не найден — справочник не изменён.')
    expect(region).toHaveTextContent('Условия процессов изменены: 2.')
  })

  it('столбца «Условия» нет — условия процессов сохранены, а не «изменены: 0»', () => {
    const region = show({ kept_columns: ['conditions'] })
    expect(region).toHaveTextContent('Столбца «Условия» нет — условия процессов сохранены.')
    expect(region).not.toHaveTextContent('Условия процессов изменены')
  })

  it('счётчики, ошибки строк и предупреждения — русскими текстами по кодам', () => {
    const conditions: ConditionsReport = conditionsReport({
      sheet: true,
      conditions_added: 2,
      values_added: 5,
      descriptions_filled: 1,
      errors: [
        { row: 3, code: 'bad_name' },
        { row: 4, code: 'no_value' },
        { row: 5, code: 'too_many_conditions' },
        { row: 6, code: 'bad_header' },
        { row: 7, code: 'unknown_code' },
      ],
      warnings: [
        { row: 8, code: 'bad_conditions', number: '2.3' },
        { row: 9, code: 'type_conditions', number: '2' },
      ],
    })
    const region = show({
      conditions,
      kept_columns: ['conditions'],
      flows: flowsReport({
        sheet: true,
        applied: true,
        conditions_changed: 3,
        errors: [{ row: 12, code: 'bad_conditions' }],
      }),
    })
    expect(region).toHaveTextContent(
      'Справочник пополнен: условий добавлено — 2, значений — 5, описаний заполнено — 1.',
    )
    const errors = within(region).getByRole('list', { name: 'Ошибки листа «Условия»' })
    expect(errors).toHaveTextContent('Строка 3В названии нельзя использовать «:», «;» и «|»')
    expect(errors).toHaveTextContent('Строка 4Не указано значение')
    expect(errors).toHaveTextContent('Строка 5Не больше 100 условий в контуре — строка пропущена')
    expect(errors).toHaveTextContent('Строка 6Шапка листа не распознана')
    expect(errors).toHaveTextContent('Строка 7unknown_code')
    const warnings = within(region).getByRole('list', { name: 'Предупреждения столбца «Условия»' })
    expect(warnings).toHaveTextContent('Строка 8 · № 2.3Неизвестное условие или значение')
    expect(warnings).toHaveTextContent('Строка 9 · № 2Тип процессов не может иметь условий')
    expect(screen.getByText('Нет в файле — значения сохранены: Условия.')).toBeInTheDocument()
    const flows = screen.getByRole('region', { name: 'Входы и выходы' })
    expect(flows).toHaveTextContent('условия изменены: 3')
  })

  it('ошибка столбца «Условия» листа «Входы и выходы» — строкой ошибок', () => {
    show({
      flows: flowsReport({
        sheet: true,
        applied: false,
        errors: [{ row: 12, code: 'bad_conditions' }],
      }),
    })
    expect(screen.getByRole('list', { name: 'Ошибки листа «Входы и выходы»' })).toHaveTextContent(
      'Строка 12В столбце «Условия» — неизвестное условие или значение',
    )
  })
})

describe('сценарий · ошибки сервера', () => {
  it('сценарий с таким названием уже есть — текст под «Название»', async () => {
    api({
      extra: {
        'POST /process-model/scenarios': () => problem(409, 'Такой сценарий уже есть'),
      },
    })
    await open(`${PATH}?cond=11`)
    const side = await openScenario()
    await userEvent.click(within(side).getByRole('button', { name: 'Сохранить как сценарий' }))
    const form = await screen.findByRole('dialog', { name: 'Новый сценарий' })
    await userEvent.type(within(form).getByLabelText('Название'), 'Синт-Сценарий собственный')
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    expect(await within(form).findByText('Такой сценарий уже есть')).toBeVisible()
  })
})
