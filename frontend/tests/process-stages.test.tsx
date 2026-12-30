import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ME_QUERY_KEY } from '../src/api/auth'
import type { Gate, ProcessModel, ProcessStages, Stage } from '../src/api/processModel'
import type { ProcessNode } from '../src/api/processes'
import { ToastProvider } from '../src/components'
import { ProcessImportReport } from '../src/features/imports/ProcessImportReport'
import { baseOf, rebase } from '../src/features/process-dictionaries/stageDraft'
import { StagesTab } from '../src/features/process-dictionaries/StagesTab'
import { artifactUsage } from '../src/features/process-dictionaries/usage'
import { modelChecks, type CheckKind, type ChecksInput } from '../src/features/process-model/checks'
import { conditionLookup } from '../src/features/process-model/conditions'
import {
  intervalErrors,
  intervalRows,
  sameIntervals,
  spanNote,
  spansOf,
  spanText,
  stageLookup,
} from '../src/features/process-model/stages'
import { modelNode } from './fixtures/processModel'
import {
  artifact,
  conditionsReport,
  flow,
  flowsReport,
  pointsReport,
  rolesReport,
  stagesReport,
  toTree,
} from './fixtures/processes'
import { condition } from './fixtures/scenario'
import { gate, gateArtifact, intervals, processStages, stage, STAGES } from './fixtures/stages'
import {
  json,
  mockApi,
  openModelPanel,
  problem,
  processCard,
  processTab,
  renderApp,
  testUser,
  type TestRole,
} from './helpers'

/** Этапы и гейты проекта (спринт 56, ADR-45). Данные синтетические: «Синт-…». */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const lookup = stageLookup(STAGES)
const UNKNOWN = 999

// ---------- интервалы ----------

describe('интервалы этапов', () => {
  it('«Проект — Стройка», «1 из 2»; порядок — по началу', () => {
    const spans = spansOf(
      intervals([
        [73, 74],
        [71, 71],
      ]),
      lookup,
    )
    expect(spans.map(spanText)).toEqual(['Синт-Участок', 'Синт-Стройка — Синт-Гарантия'])
    expect(spans.map(spanNote)).toEqual(['этап 1 · 1 из 2', 'этапы 3–4 · 2 из 2'])
    expect(spanNote(spansOf(intervals([[72, 73]]), lookup)[0])).toBe('этапы 2–3')
  })

  it('этап не из справочника пропускается, счёт повторов — по оставшимся', () => {
    const spans = spansOf(
      intervals([
        [UNKNOWN, 72],
        [73, 73],
      ]),
      lookup,
    )
    expect(spans.map(spanNote)).toEqual(['этап 3'])
  })

  const row = (from: number | '', to: number | '') => ({ from: String(from), to: String(to) })
  it('ошибки строк: конец раньше начала, пересечение, пустые списки — только при сохранении', () => {
    expect(intervalErrors([row(73, 71)], lookup)).toEqual([{ to: 'Конец раньше начала' }])
    // общий этап — уже пересечение; соседние интервалы — нет
    expect(intervalErrors([row(71, 72), row(72, 73)], lookup)).toEqual([
      {},
      { from: 'Пересекается с повтором 1' },
    ])
    expect(intervalErrors([row(73, 74), row(71, 72)], lookup)).toEqual([{}, {}])
    expect(intervalErrors([row('', '')], lookup)).toEqual([{}])
    expect(intervalErrors([row('', UNKNOWN)], lookup, true)).toEqual([
      { from: 'Выберите этап', to: 'Выберите этап' },
    ])
  })

  it('порядок строк — не изменение', () => {
    const rows = intervalRows(
      intervals([
        [71, 71],
        [73, 74],
      ]),
    )
    expect(sameIntervals(rows, [...rows].reverse())).toBe(true)
    expect(sameIntervals(rows, rows.slice(1))).toBe(false)
  })
})

// ---------- проверки модели ----------

const checksTree = () =>
  toTree([
    modelNode('2', 'Синт-Тип'),
    modelNode('2.1', 'Синт-Участки', { owner: 'Синт-Роль' }),
    modelNode('2.2', 'Синт-Проектирование', { owner: 'Синт-Роль' }),
    modelNode('2.3', 'Синт-Строительство', { owner: 'Синт-Роль' }),
  ])
const link = (id: number, source: string, target: string) =>
  flow(id, `Синт-выход ${id}`, { source_number: source, target_number: target })

/** Исправная модель: этапы идут вслед за связями, у артефактов — источники не позже гейта. */
const healthy = (): ChecksInput & { gates: Gate[]; processStages: ProcessStages[] } => ({
  tree: checksTree(),
  flows: [link(1, '2.1', '2.2'), link(2, '2.2', '2.3')],
  outputs: [],
  points: [],
  links: [],
  stages: STAGES,
  gates: [
    gate(1, 71, 'G1', [gateArtifact(1, 'Синт-Заключение', '2.1')]),
    gate(2, 72, 'G2', [gateArtifact(2, 'Синт-Документация', '2.2')]),
  ],
  processStages: [
    processStages('2.1', [[71, 71]]),
    processStages('2.2', [[71, 72]]),
    processStages('2.3', [[73, 74]]),
  ],
})
const itemsOf = (input: ChecksInput, kind: CheckKind) =>
  modelChecks(input).warnings.find((g) => g.kind === kind)?.items ?? []

describe('проверки модели: этапы и гейты', () => {
  it('исправные данные — замечаний нет', () => {
    expect(modelChecks(healthy())).toEqual({ warnings: [], info: [], total: 0 })
  })

  it('процесс без этапа: уровень 2 и глубже, тип не проверяется; строка ведёт на «Этапы и роли»', () => {
    const input = healthy()
    input.processStages = input.processStages.slice(0, 2)
    expect(itemsOf(input, 'no-stage')).toEqual([
      expect.objectContaining({ number: '2.3', text: 'Этапы не указаны', tab: 'stages' }),
    ])
    // интервал только с неизвестным этапом — этапов нет, без исключения
    input.processStages.push(processStages('2.3', [[UNKNOWN, UNKNOWN]]))
    expect(itemsOf(input, 'no-stage')).toHaveLength(1)
  })

  it('этапов в справочнике нет — «Процесс без этапа» не проверяется', () => {
    expect(
      modelChecks({ ...healthy(), stages: [], gates: [], processStages: [] }).warnings,
    ).toEqual([])
  })

  it('артефакт гейта без источника и с удалённым источником: строка ведёт на этап гейта', () => {
    const input = healthy()
    input.gates = [
      gate(1, 71, 'G1', [
        gateArtifact(1, 'Синт-Заключение', null),
        gateArtifact(2, 'Синт-Справка', '4.7', { source_missing: true }),
      ]),
    ]
    expect(itemsOf(input, 'no-gate-source')).toEqual([
      expect.objectContaining({
        code: 'G1',
        title: 'Синт-Заключение',
        text: 'Процесс-источник не указан',
        stage: 71,
      }),
      expect.objectContaining({ text: 'Процесса-источника 4.7 нет в перечне', stage: 71 }),
    ])
  })

  it('источник начинается позже гейта; ранний повтор источника снимает замечание', () => {
    const input = healthy()
    input.gates = [gate(1, 71, 'G1', [gateArtifact(1, 'Синт-Акт', '2.3')])]
    expect(itemsOf(input, 'late-source')).toEqual([
      expect.objectContaining({
        code: 'G1',
        text: 'Источник 2.3 начинается на этапе 3, гейт завершает этап 1',
        stage: 71,
      }),
    ])
    input.processStages[2] = processStages('2.3', [
      [71, 71],
      [73, 74],
    ])
    expect(itemsOf(input, 'late-source')).toEqual([])
  })

  it('связь на более ранний этап; поздний повтор получателя снимает замечание', () => {
    const input = healthy()
    input.flows = [link(1, '2.1', '2.2'), link(2, '2.3', '2.1')]
    expect(itemsOf(input, 'back-stage')).toEqual([
      expect.objectContaining({
        number: '2.3',
        text: '«Синт-выход 2» → 2.1: источник начинается на этапе 3, получатель заканчивается на этапе 1',
        tab: 'stages',
      }),
    ])
    input.processStages[0] = processStages('2.1', [
      [71, 71],
      [73, 73],
    ])
    expect(itemsOf(input, 'back-stage')).toEqual([])
  })

  it('гейт этапа, которого нет в справочнике, пропускается', () => {
    const input = healthy()
    input.gates = [gate(9, UNKNOWN, 'G9', [gateArtifact(1, 'Синт-Акт', null)])]
    expect(modelChecks(input).warnings).toEqual([])
  })

  it('панель: строка артефакта — ссылка на этап, строка процесса открывает карточку', async () => {
    const input = healthy()
    input.gates[0].artifacts[0].source_number = null
    mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /processes/tree': () => json(input.tree),
      'GET /process-model': () =>
        json({
          ...EMPTY,
          flows: input.flows,
          stages: input.stages,
          gates: input.gates,
          process_stages: input.processStages.slice(0, 2),
        }),
      'GET /me/ui-preferences?prefix=table:': () => json([]),
      'GET /processes/2.3/positions': () => json([]),
      'GET /risk/processes': () => json([]),
    })
    renderApp('/developer/process-model')
    await screen.findByRole('button', { name: /^Процесс 2\.1 / })
    const side = await openModelPanel('Проверка модели')
    expect(within(side).getByRole('link', { name: /G1.*Синт-Заключение/ })).toHaveAttribute(
      'href',
      '/developer/process-dictionaries?tab=stages&id=71',
    )
    const group = within(side).getByRole('region', { name: 'Процесс без этапа' })
    await userEvent.click(within(group).getByRole('button', { name: /Синт-Строительство/ }))
    const card = await processCard('Синт-Строительство')
    expect(within(card).getByRole('region', { name: 'Этапы' })).toHaveTextContent(
      'Этапы не указаны',
    )
  })
})

// ---------- вкладка справочника ----------

const EMPTY: ProcessModel = {
  artifacts: [],
  parties: [],
  outputs: [],
  flows: [],
  control_points: [],
  process_points: [],
  conditions: [],
  process_conditions: [],
  scenarios: [],
  stages: [],
  gates: [],
  process_stages: [],
  process_roles: [],
  owners_missing: [],
}

const filled = (): ProcessModel => ({
  ...EMPTY,
  artifacts: [artifact(1, 'Синт-Договор'), artifact(2, 'Синт-Акт')],
  conditions: [condition(1, 'Синт-Класс', ['Синт-Бизнес', 'Синт-Комфорт'])],
  stages: [...STAGES],
  gates: [
    gate(5, 71, 'G1', [
      gateArtifact(1, 'Синт-Договор', '2.1.1', { condition_value_ids: [11] }),
      gateArtifact(2, 'Синт-Акт', null),
    ]),
  ],
})

const DICT = '/process-model/dictionaries'
type Handlers = Parameters<typeof mockApi>[0]

/** Сервер вкладки: модель перечитывается из `model`; запросы на запись — в `calls`. */
function dictionaryApi(model: ProcessModel, role: TestRole = 'admin', extra: Handlers = {}) {
  const calls: { call: string; body: unknown }[] = []
  const write =
    (call: string, reply: (body: never) => Response) =>
    (init?: RequestInit): Response => {
      const body = (init?.body ? JSON.parse(String(init.body)) : undefined) as never
      calls.push({ call, body })
      return reply(body)
    }
  const handlers: Handlers = {
    'GET /auth/me': () => json(testUser(role)),
    'GET /process-model': () => json(model),
    'GET /processes/tree': () =>
      json(
        toTree([
          modelNode('2', 'Синт-Тип'),
          modelNode('2.1', 'Синт-П'),
          modelNode('2.1.1', 'Синт-Поиск'),
        ]),
      ),
    [`PUT ${DICT}/stages/order`]: write('order', ({ ids }: { ids: number[] }) => {
      model.stages = ids.map((id, i) => ({
        ...(model.stages as Stage[]).find((s) => s.id === id)!,
        number: i + 1,
      }))
      return json(model.stages)
    }),
    [`POST ${DICT}/stages`]: write('create stage', (body: { name: string }) => {
      const created = stage(80, (model.stages?.length ?? 0) + 1, body.name)
      model.stages = [...(model.stages ?? []), created]
      return json(created, 201)
    }),
    [`PATCH ${DICT}/stages/71`]: write('patch stage', () => json(STAGES[0])),
    [`PATCH ${DICT}/gates/5`]: write('patch gate', () => json(model.gates?.[0])),
    [`POST ${DICT}/gates`]: write('create gate', (body: Partial<Gate>) => {
      const created: Gate = { ...gate(6, 72, 'G2'), ...body }
      model.gates = [...(model.gates ?? []), created]
      return json(created, 201)
    }),
    [`PUT ${DICT}/gates/5/artifacts`]: write('artifacts 5', () => json(model.gates?.[0])),
    [`PUT ${DICT}/gates/6/artifacts`]: write('artifacts 6', () => json(model.gates?.[1])),
    [`DELETE ${DICT}/gates/5?confirm=true`]: write('delete gate', () => {
      model.gates = []
      return new Response(null, { status: 204 })
    }),
    [`GET ${DICT}/stages/71/impact`]: () => json({ processes: 3, gates: 1, artifacts: 2 }),
    [`DELETE ${DICT}/stages/71?confirm=true`]: write('delete stage', () => {
      model.stages = model.stages?.filter((s) => s.id !== 71)
      return new Response(null, { status: 204 })
    }),
    ...extra,
  }
  mockApi(handlers)
  return calls
}

const TAB = '/developer/process-dictionaries?tab=stages'
const stageList = () => screen.findByRole('list', { name: 'Этапы и гейты' })
const stageNames = (list: HTMLElement) =>
  [...list.querySelectorAll('[data-stage]')].map((li) => li.querySelector('button')?.textContent)

describe('вкладка «Этапы и гейты»', () => {
  it('этапы по порядку, гейт с артефактами, источником и условием', async () => {
    dictionaryApi(filled())
    renderApp(TAB)
    const list = await stageList()
    expect(stageNames(list)).toEqual(STAGES.map((s) => s.name))
    const first = list.querySelector<HTMLElement>('[data-stage="71"]')!
    expect(first).toHaveTextContent('G1 · Синт-Решение G1')
    expect(first).toHaveTextContent('Решает: Синт-Комитет')
    expect(first).toHaveTextContent(
      'Синт-Договор · источник 2.1.1 · при условии Синт-Класс: Синт-Бизнес',
    )
    expect(first).toHaveTextContent('Синт-Акт · источник не указан')
    expect(within(first).getByRole('link', { name: '2.1.1' })).toHaveAttribute(
      'href',
      '/developer/processes?process=2.1.1',
    )
    expect(list.querySelector('[data-stage="72"]')).toHaveTextContent('Гейта нет')
    expect(screen.getByText(/^Этапов — 4, гейтов — 1\./)).toBeVisible()
  })

  it('«Ниже» с клавиатуры: порядок целиком, фокус остаётся на кнопке сдвинутого этапа', async () => {
    const calls = dictionaryApi(filled())
    renderApp(TAB)
    const list = await stageList()
    expect(screen.getByRole('button', { name: 'Этап 1 «Синт-Участок»: выше' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Этап 4 «Синт-Гарантия»: ниже' })).toBeDisabled()
    screen.getByRole('button', { name: 'Этап 1 «Синт-Участок»: ниже' }).focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Этап 2 «Синт-Участок»: ниже' })).toHaveFocus(),
    )
    expect(calls).toEqual([{ call: 'order', body: { ids: [72, 71, 73, 74] } }])
    expect(stageNames(list).slice(0, 2)).toEqual(['Синт-Проект', 'Синт-Участок'])
    expect(screen.getByText('Этап теперь 2-й из 4')).toBeInTheDocument()
    // дошёл до края: «Ниже» недоступна — фокус на «Выше»
    await userEvent.click(screen.getByRole('button', { name: 'Этап 3 «Синт-Стройка»: ниже' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Этап 4 «Синт-Стройка»: выше' })).toHaveFocus(),
    )
  })

  it('порядок нарушит этапы процессов — отказ сервера его текстом, порядок прежний', async () => {
    const text = 'Порядок нарушит этапы процессов: 2.1, 2.2'
    dictionaryApi(filled(), 'admin', {
      [`PUT ${DICT}/stages/order`]: () => problem(409, text),
    })
    renderApp(TAB)
    const list = await stageList()
    await userEvent.click(screen.getByRole('button', { name: 'Этап 1 «Синт-Участок»: ниже' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(stageNames(list)).toEqual(STAGES.map((s) => s.name))
  })

  it('новый этап: пустое название не отправляется, занятое — ошибка поля', async () => {
    let taken = true
    const model = filled()
    const calls = dictionaryApi(model, 'admin', {
      [`POST ${DICT}/stages`]: (init) => {
        if (taken) return problem(409, 'Такой этап уже есть')
        const body = JSON.parse(String(init?.body)) as { name: string }
        model.stages = [...(model.stages ?? []), stage(80, 5, body.name)]
        return json(model.stages.at(-1), 201)
      },
    })
    renderApp(TAB)
    await stageList()
    await userEvent.click(screen.getByRole('button', { name: '+ Этап' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новый этап' })
    const name = within(dialog).getByLabelText('Название этапа')
    await userEvent.type(name, '  ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }))
    expect(await within(dialog).findByText('Укажите название')).toBeVisible()
    await userEvent.type(name, 'Синт-Ввод')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }))
    expect(await within(dialog).findByText('Такой этап уже есть')).toBeVisible()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    taken = false
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByRole('button', { name: 'Синт-Ввод' })).toBeVisible()
    expect(calls).toEqual([])
  })

  it('правка: отправляется только изменённое; условие артефакта — id значений', async () => {
    const calls = dictionaryApi(filled())
    renderApp(`${TAB}&id=71`)
    const dialog = await screen.findByRole('dialog', { name: 'Этап 1' })
    const code = within(dialog).getByLabelText('Код')
    await userEvent.clear(code)
    await userEvent.type(code, 'G1a')
    const row = within(dialog).getByRole('group', { name: 'Артефакт 2' })
    await userEvent.click(within(row).getByRole('button', { name: 'Изменить условия: артефакт 2' }))
    await userEvent.click(within(row).getByRole('checkbox', { name: 'Синт-Комфорт' }))
    expect(row).toHaveTextContent('Обязателен при: Синт-Класс: Синт-Комфорт')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toEqual([
      { call: 'patch gate', body: { code: 'G1a' } },
      {
        call: 'artifacts 5',
        body: {
          items: [
            { name: 'Синт-Договор', source_number: '2.1.1', condition_value_ids: [11] },
            { name: 'Синт-Акт', source_number: null, condition_value_ids: [12] },
          ],
        },
      },
    ])
  })

  it('гейт этапу без гейта: код и название обязательны, документ не повторяется', async () => {
    const calls = dictionaryApi(filled())
    renderApp(`${TAB}&id=72`)
    const dialog = await screen.findByRole('dialog', { name: 'Этап 2' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить гейт' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить артефакт' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить артефакт' }))
    const documents = within(dialog).getAllByRole('combobox', { name: 'Документ' })
    await userEvent.type(documents[0], 'Синт-Акт')
    await userEvent.type(documents[1], 'синт-акт ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await within(dialog).findByText('Укажите код')).toBeVisible()
    expect(within(dialog).getByText('Этот документ уже есть у гейта')).toBeVisible()
    expect(calls).toEqual([])
    await userEvent.type(within(dialog).getByLabelText('Код'), 'G2')
    await userEvent.type(within(dialog).getByLabelText('Название гейта'), 'Синт-Старт')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Убрать артефакт 2' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toEqual([
      {
        call: 'create gate',
        body: { stage_id: 72, code: 'G2', name: 'Синт-Старт', decided_by: null },
      },
      {
        call: 'artifacts 6',
        body: { items: [{ name: 'Синт-Акт', source_number: null, condition_value_ids: [] }] },
      },
    ])
  })

  it('удаление этапа: сводка затронутого, затем запрос с подтверждением', async () => {
    let impacts = 0
    const calls = dictionaryApi(filled(), 'admin', {
      [`GET ${DICT}/stages/71/impact`]: () => {
        impacts += 1
        return json({ processes: 3, gates: 1, artifacts: 2 })
      },
    })
    renderApp(`${TAB}&id=71`)
    const dialog = await screen.findByRole('dialog', { name: 'Этап 1' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить этап' }))
    const confirm = await screen.findByRole('dialog', { name: 'Удалить этап?' })
    expect(
      await within(confirm).findByText(
        'Будет затронуто: процессов — 3, гейтов — 1, артефактов гейта — 2.',
      ),
    ).toBeVisible()
    expect(calls).toEqual([])
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.map((c) => c.call)).toEqual(['delete stage'])
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Синт-Участок' })).toBeNull())
    // удалённого этапа на сервере нет: его сводка не перечитывается
    expect(impacts).toBe(1)
  })

  describe('адрес обновляется позже справочника', () => {
    /** Вкладка с адресом под управлением теста: `onOpen` его не меняет, пока не перерисуем. */
    async function lagging(extra: Handlers = {}) {
      const model = filled()
      const calls = dictionaryApi(model, 'admin', extra)
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      // роль известна сразу: окно этапа — с правкой с первой отрисовки
      queryClient.setQueryData(ME_QUERY_KEY, testUser())
      const onOpen = vi.fn()
      const page = (openId: number | null, stages = model.stages) => (
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <MemoryRouter initialEntries={[TAB]}>
              <StagesTab model={{ ...model, stages }} openId={openId} onOpen={onOpen} />
            </MemoryRouter>
          </ToastProvider>
        </QueryClientProvider>
      )
      const { rerender } = render(page(71))
      const dialog = await screen.findByRole('dialog', { name: 'Этап 1' })
      const show = (openId: number | null, stages?: Stage[]) => rerender(page(openId, stages))
      return { calls, onOpen, dialog, show, without: STAGES.filter((s) => s.id !== 71) }
    }
    const confirmDelete = async (dialog: HTMLElement) => {
      await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить этап' }))
      const confirm = await screen.findByRole('dialog', { name: 'Удалить этап?' })
      await within(confirm).findByText(/Будет затронуто/)
      await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    }
    const noDialog = () => {
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(/Этапа из ссылки нет/)).toBeNull()
    }

    it('свой удалённый этап не показывается удалённым другим', async () => {
      const { calls, onOpen, dialog, show, without } = await lagging()
      await confirmDelete(dialog)
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith(null))
      expect(calls.map((c) => c.call)).toEqual(['delete stage'])
      show(71, without)
      noDialog()
      show(null, without)
      noDialog()
    })

    it('«Закрыть» и сразу та же строка списка: окно открывается, хотя адрес ещё прежний', async () => {
      const { onOpen, dialog } = await lagging()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
      noDialog()
      await userEvent.click(screen.getByRole('button', { name: 'Синт-Участок' }))
      expect(onOpen).toHaveBeenLastCalledWith(71)
      expect(screen.getByRole('dialog', { name: 'Этап 1' })).toBeVisible()
    })

    it('«Закрыть», затем этап удалил другой: окно не возвращается; по адресу открывается снова', async () => {
      const { onOpen, dialog, show, without } = await lagging()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
      expect(onOpen).toHaveBeenCalledWith(null)
      show(71)
      noDialog()
      show(71, without)
      noDialog()
      show(null)
      show(71)
      expect(screen.getByRole('dialog', { name: 'Этап 1' })).toBeVisible()
    })

    it('удаление уже удалённого (404): сообщение остаётся до закрытия окна', async () => {
      let impacts = 0
      const { onOpen, dialog, show, without } = await lagging({
        [`GET ${DICT}/stages/71/impact`]: () => {
          impacts += 1
          return json({ processes: 3, gates: 1, artifacts: 2 })
        },
        [`DELETE ${DICT}/stages/71?confirm=true`]: () => problem(404, 'Этап не найден'),
      })
      await confirmDelete(dialog)
      expect(await screen.findByText('Этап не найден')).toBeVisible()
      expect(impacts).toBe(1)
      show(71, without)
      const gone = screen.getByRole('dialog', { name: 'Этап 1' })
      expect(within(gone).getByText(/Этап удалён, пока окно было открыто/)).toBeVisible()
      expect(onOpen).toHaveBeenCalledWith(null)
      await userEvent.click(within(gone).getByRole('button', { name: 'Закрыть' }))
      noDialog()
      show(null, without)
      noDialog()
    })
  })

  it('удаление гейта: окно этапа остаётся, поля гейта пусты, сохранять нечего', async () => {
    const calls = dictionaryApi(filled())
    renderApp(`${TAB}&id=71`)
    const dialog = await screen.findByRole('dialog', { name: 'Этап 1' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить гейт' }))
    const confirm = await screen.findByRole('dialog', { name: 'Удалить гейт?' })
    expect(confirm).toHaveTextContent('Вместе с гейтом удалятся его артефакты: 2')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Удалить гейт?' })).toBeNull())
    expect(calls.map((c) => c.call)).toEqual(['delete gate'])
    expect(within(dialog).getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить гейт' }))
    expect(within(dialog).getByLabelText('Код')).toHaveValue('')
    expect(within(dialog).queryByRole('group', { name: 'Артефакт 1' })).toBeNull()
  })

  it('гость: читает всё, править нечем', async () => {
    dictionaryApi(filled(), 'viewer')
    renderApp(TAB)
    await stageList()
    expect(screen.queryByRole('button', { name: '+ Этап' })).toBeNull()
    expect(screen.queryByRole('button', { name: /: (выше|ниже)$/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Синт-Участок' }))
    const dialog = await screen.findByRole('dialog', { name: 'Этап 1' })
    expect(within(dialog).getByRole('list', { name: 'Артефакты гейта G1' })).toBeVisible()
    expect(within(dialog).queryByRole('textbox')).toBeNull()
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Закрыть'])
  })

  it('этапов нет: пользователю — что сделать, гостю — кто их добавляет', async () => {
    dictionaryApi({ ...EMPTY })
    const view = renderApp(TAB)
    expect(await screen.findByText(/Добавьте первый кнопкой «\+ Этап»/)).toBeVisible()
    view.unmount()
    dictionaryApi({ ...EMPTY }, 'viewer')
    renderApp(TAB)
    expect(await screen.findByText(/Их добавляют администратор и пользователь/)).toBeVisible()
  })

  it('гейт удалённого этапа и неизвестный id в адресе не ломают вкладку; хранилища пусты', async () => {
    const model = filled()
    model.gates?.push(gate(8, UNKNOWN, 'G8'))
    dictionaryApi(model)
    renderApp(`${TAB}&id=${UNKNOWN}`)
    await stageList()
    expect(screen.queryByText(/G8/)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.localStorage).toHaveLength(0)
    expect(window.sessionStorage).toHaveLength(0)
  })

  it('документ, нужный на гейте, считается используемым', () => {
    const model = filled()
    expect(artifactUsage(model).get(1)?.gates).toHaveLength(1)
  })
})

// ---------- окно этапа: чужие правки, отказ на середине, фокус ----------

/** Сервер с памятью: запись меняет `model`, `fail` роняет один запрос. */
function liveApi(model: ProcessModel, extra: Handlers = {}) {
  const fail = new Set<string>()
  const calls: string[] = []
  const gateOf = (id: number) => (model.gates as Gate[]).find((g) => g.id === id)
  const write =
    <B,>(call: string, reply: (body: B) => Response) =>
    (init?: RequestInit) => {
      calls.push(call)
      if (fail.delete(call)) return problem(500, 'Синт-сбой')
      return reply((init?.body ? JSON.parse(String(init.body)) : {}) as B)
    }
  dictionaryApi(model, 'admin', {
    [`PATCH ${DICT}/stages/71`]: write('этап', (body: Partial<Stage>) => {
      model.stages = model.stages?.map((s) => (s.id === 71 ? { ...s, ...body } : s))
      return json(model.stages?.find((s) => s.id === 71))
    }),
    [`PATCH ${DICT}/gates/5`]: write('гейт', (body: Partial<Gate>) => {
      if (!gateOf(5)) return problem(404, 'Гейт не найден')
      model.gates = model.gates?.map((g) => (g.id === 5 ? { ...g, ...body } : g))
      return json(gateOf(5))
    }),
    [`POST ${DICT}/gates`]: write('новый гейт', (body: Partial<Gate> & { stage_id: number }) => {
      if (model.gates?.some((g) => g.stage_id === body.stage_id))
        return problem(409, 'У этапа уже есть гейт')
      const created: Gate = { ...gate(9, body.stage_id, 'G'), ...body }
      model.gates = [...(model.gates ?? []), created]
      return json(created, 201)
    }),
    [`PUT ${DICT}/gates/5/artifacts`]: write('артефакты', (body: { items: { name: string }[] }) => {
      model.gates = model.gates?.map((g) =>
        g.id === 5
          ? { ...g, artifacts: body.items.map((a, i) => gateArtifact(i + 1, a.name, null)) }
          : g,
      )
      return json(gateOf(5))
    }),
    ...extra,
  })
  return { calls, fail }
}
const openStage = async (id: number) => {
  const view = renderApp(`${TAB}&id=${id}`)
  return { view, dialog: await screen.findByRole('dialog', { name: /^Этап \d$/ }) }
}
const retype = async (dialog: HTMLElement, label: string, text: string) => {
  const field = within(dialog).getByLabelText(label)
  await userEvent.clear(field)
  await userEvent.type(field, text)
}
const press = (dialog: HTMLElement, name: string) =>
  userEvent.click(within(dialog).getByRole('button', { name }))

describe('окно этапа: чужие правки', () => {
  it('гейт и артефакты изменил другой: ничего не записано, введённое остаётся, чужое не затёрто', async () => {
    const model = filled()
    const { calls } = liveApi(model)
    const { dialog } = await openStage(71)
    await retype(dialog, 'Описание', 'Синт-моё описание')
    await retype(dialog, 'Название гейта', 'Синт-моё решение')
    model.gates = [
      gate(5, 71, 'G1', [
        gateArtifact(1, 'Синт-Договор', '2.1.1'),
        gateArtifact(3, 'Синт-Чужой', null),
      ]),
    ]
    model.gates[0].name = 'Синт-чужое решение'
    model.gates[0].decided_by = 'Синт-чужой комитет'

    await press(dialog, 'Сохранить')
    expect(await within(dialog).findByText(/изменил кто-то ещё/)).toBeVisible()
    // повторное «Сохранить» без обновления данных тоже ничего не пишет
    await press(dialog, 'Сохранить')
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Сохранить' })).toBeEnabled(),
    )
    expect(calls).toEqual([])

    await press(dialog, 'Обновить данные')
    expect(await within(dialog).findByText('Название гейта: Синт-чужое решение')).toBeVisible()
    expect(within(dialog).getByLabelText('Название гейта')).toHaveValue('Синт-моё решение')
    expect(within(dialog).getByLabelText('Описание')).toHaveValue('Синт-моё описание')
    // нетронутое — с сервера
    expect(within(dialog).getByLabelText('Кто принимает решение')).toHaveValue('Синт-чужой комитет')
    await press(dialog, 'Сохранить')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toEqual(['этап', 'гейт'])
    expect(model.gates[0].artifacts.map((a) => a.name)).toEqual(['Синт-Договор', 'Синт-Чужой'])
    expect(model.gates[0].decided_by).toBe('Синт-чужой комитет')
  })

  it('оба добавляют гейт: 409, повторное «Сохранить» чужой гейт не перезаписывает', async () => {
    const model = filled()
    const foreign = { ...gate(5, 72, 'G7'), name: 'Синт-чужой гейт' }
    const { calls } = liveApi(model, {
      // чужой гейт появляется между проверкой и записью
      [`POST ${DICT}/gates`]: () => {
        model.gates = [foreign]
        return problem(409, 'У этапа уже есть гейт')
      },
    })
    model.gates = []
    const { dialog } = await openStage(72)
    await press(dialog, 'Добавить гейт')
    expect(within(dialog).getByLabelText('Код')).toHaveFocus()
    await retype(dialog, 'Код', 'G2')
    await retype(dialog, 'Название гейта', 'Синт-мой гейт')
    await press(dialog, 'Сохранить')
    expect(await within(dialog).findByText('У этапа уже есть гейт')).toBeVisible()
    await press(dialog, 'Сохранить')
    expect(await within(dialog).findByText(/изменил кто-то ещё/)).toBeVisible()
    expect(calls).toEqual([])
    expect(model.gates).toEqual([foreign])
    await press(dialog, 'Обновить данные')
    expect(await within(dialog).findByText('Код гейта: G7')).toBeVisible()
    expect(within(dialog).getByLabelText('Код')).toHaveValue('G2')
  })

  it('гейт удалил другой: без моих правок гейта он не создаётся заново', async () => {
    const model = filled()
    const { calls } = liveApi(model)
    const { dialog } = await openStage(71)
    await retype(dialog, 'Название этапа', 'Синт-Площадка')
    model.gates = []
    await press(dialog, 'Сохранить')
    await press(dialog, 'Обновить данные')
    expect(await within(dialog).findByText(/^Данные обновлены\. Проверьте поля/)).toBeVisible()
    expect(within(dialog).queryByLabelText('Код')).toBeNull()
    await press(dialog, 'Сохранить')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toEqual(['этап'])
    expect(model.gates).toEqual([])
  })

  it('гейт удалил другой, а я его правил: поля остаются, о создании заново сказано', async () => {
    const model = filled()
    const { calls } = liveApi(model)
    const { dialog } = await openStage(71)
    await retype(dialog, 'Код', 'G1a')
    model.gates = []
    await press(dialog, 'Сохранить')
    await press(dialog, 'Обновить данные')
    expect(await within(dialog).findByText(/Гейт: удалён\. «Сохранить» создаст/)).toBeVisible()
    expect(within(dialog).getByLabelText('Код')).toHaveValue('G1a')
    expect(within(dialog).getByRole('group', { name: 'Артефакт 2' })).toBeVisible()
    expect(calls).toEqual([])
  })

  it('этап удалил другой: окно остаётся с введённым, id из адреса убран', async () => {
    const model = filled()
    const { calls } = liveApi(model)
    const { dialog } = await openStage(71)
    await retype(dialog, 'Описание', 'Синт-важное')
    model.stages = model.stages?.filter((s) => s.id !== 71)
    await press(dialog, 'Сохранить')
    expect(await within(dialog).findByText(/Этап удалён, пока окно было открыто/)).toBeVisible()
    expect(dialog).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Описание')).toHaveValue('Синт-важное')
    expect(within(dialog).getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(calls).toEqual([])
    // адрес без id: после закрытия окно не открывается снова, сообщения о ссылке нет
    await press(dialog, 'Закрыть')
    await press(
      await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' }),
      'Закрыть без сохранения',
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText(/Этапа из ссылки нет/)).toBeNull()
  })
})

describe('окно этапа: отказ на середине и закрытие', () => {
  it('сказано, что сохранено и что нет; повтор отправляет только остаток', async () => {
    const model = filled()
    const { calls, fail } = liveApi(model)
    const { dialog } = await openStage(71)
    await retype(dialog, 'Название этапа', 'Синт-Площадка')
    await retype(dialog, 'Код', 'G1a')
    await press(dialog, 'Убрать артефакт 2')
    fail.add('артефакты')
    await press(dialog, 'Сохранить')
    expect(
      await within(dialog).findByText(/Сохранено: этап, гейт\. Не сохранено: артефакты гейта\./),
    ).toBeVisible()
    await press(dialog, 'Закрыть')
    const confirm = await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    expect(confirm).toHaveTextContent(
      'Уже сохранено: этап, гейт. Не сохранено и будет потеряно: артефакты гейта.',
    )
    await press(confirm, 'Продолжить правку')
    await press(dialog, 'Сохранить')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toEqual(['этап', 'гейт', 'артефакты', 'артефакты'])
    expect(model.gates?.[0].artifacts.map((a) => a.name)).toEqual(['Синт-Договор'])
  })

  it('закрытие с несохранённым: вопрос; без изменений — сразу', async () => {
    const { calls } = liveApi(filled())
    const { dialog } = await openStage(71)
    await retype(dialog, 'Описание', 'Синт-другое')
    await userEvent.keyboard('{Escape}')
    const confirm = await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    expect(confirm).toHaveTextContent('Не сохранено и будет потеряно: этап.')
    await press(confirm, 'Продолжить правку')
    expect(within(dialog).getByLabelText('Описание')).toHaveValue('Синт-другое')
    await retype(dialog, 'Описание', 'Синт-описание участка')
    await press(dialog, 'Закрыть')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toEqual([])
  })
})

describe('окно этапа: пока идёт сохранение', () => {
  it('поля и «Удалить гейт» заблокированы, после отказа — снова доступны, фокус в поле', async () => {
    let answer: (response: Response) => void = () => {}
    liveApi(filled(), {
      [`PATCH ${DICT}/stages/71`]: () => new Promise<Response>((resolve) => (answer = resolve)),
    })
    const { dialog } = await openStage(71)
    await retype(dialog, 'Описание', 'Синт-другое')
    await press(dialog, 'Сохранить')
    await within(dialog).findByRole('button', { name: 'Сохраняем…' })
    for (const label of ['Название этапа', 'Описание', 'Код', 'Название гейта'])
      expect(within(dialog).getByLabelText(label)).toBeDisabled()
    for (const name of ['Удалить гейт', 'Удалить этап', 'Добавить артефакт', 'Убрать артефакт 1'])
      expect(within(dialog).getByRole('button', { name })).toBeDisabled()
    await waitFor(() => answer(problem(409, 'Такой этап уже есть')))
    expect(await within(dialog).findByText('Такой этап уже есть')).toBeVisible()
    await waitFor(() => expect(within(dialog).getByLabelText('Название этапа')).toHaveFocus())
    expect(within(dialog).getByLabelText('Описание')).toHaveValue('Синт-другое')
    expect(within(dialog).getByRole('button', { name: 'Удалить гейт' })).toBeEnabled()
  })
})

describe('чужая правка артефактов: условия', () => {
  const lookupOf = conditionLookup([condition(1, 'Синт-Класс', ['Синт-Бизнес', 'Синт-Комфорт'])])
  const draft = (conditions: number[], source = '2.1.1') =>
    baseOf(
      STAGES[0],
      gate(5, 71, 'G1', [gateArtifact(1, 'Синт-Акт', source, { condition_value_ids: conditions })]),
    ).draft

  it('отличаются только условия — они названы, их отсутствие тоже', () => {
    expect(rebase(draft([11]), draft([]), draft([12]), lookupOf).clashes).toEqual([
      'Артефакты гейта: Синт-Акт (источник 2.1.1, обязателен при Синт-Класс: Синт-Комфорт)',
    ])
    expect(rebase(draft([12]), draft([11]), draft([]), lookupOf).clashes).toEqual([
      'Артефакты гейта: Синт-Акт (источник 2.1.1, обязателен всегда)',
    ])
  })

  it('условий ни у кого нет — только документ и источник', () => {
    expect(rebase(draft([], '2.2'), draft([]), draft([], '2.3'), lookupOf).clashes).toEqual([
      'Артефакты гейта: Синт-Акт (источник 2.3)',
    ])
  })
})

describe('этапы и гейты: фокус и имена', () => {
  it('«Убрать»: фокус на соседней строке, после последней — на «Добавить артефакт»', async () => {
    liveApi(filled())
    const { dialog } = await openStage(71)
    await press(dialog, 'Убрать артефакт 1')
    expect(within(dialog).getByRole('button', { name: 'Убрать артефакт 1' })).toHaveFocus()
    await press(dialog, 'Убрать артефакт 1')
    expect(within(dialog).getByRole('button', { name: 'Добавить артефакт' })).toHaveFocus()
  })

  it('удалены гейт и этап: фокус на «Добавить гейт», затем на соседнем этапе', async () => {
    dictionaryApi(filled())
    const { dialog } = await openStage(71)
    await press(dialog, 'Удалить гейт')
    await press(await screen.findByRole('dialog', { name: 'Удалить гейт?' }), 'Удалить')
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Добавить гейт' })).toHaveFocus(),
    )
    await press(dialog, 'Удалить этап')
    const confirm = await screen.findByRole('dialog', { name: 'Удалить этап?' })
    await waitFor(() =>
      expect(within(confirm).getByRole('button', { name: 'Удалить' })).toBeEnabled(),
    )
    await press(confirm, 'Удалить')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Синт-Проект' })).toHaveFocus())
    expect(screen.queryByText(/Этапа из ссылки нет/)).toBeNull()
  })

  it('«ещё N» называет гейт', async () => {
    const model = filled()
    model.gates = [
      gate(
        5,
        71,
        'G1',
        Array.from({ length: 12 }, (_, i) => gateArtifact(i + 1, `Синт-Док ${i + 1}`, null)),
      ),
    ]
    dictionaryApi(model)
    renderApp(TAB)
    expect(
      await screen.findByRole('button', { name: /^ещё \d+ · артефакты гейта G1$/ }),
    ).toBeVisible()
  })
})

// ---------- карточка процесса ----------

function cardApi(
  stages: [number, number][],
  {
    role = 'admin',
    model = {},
    server = { stages },
    refuse = false,
  }: {
    role?: TestRole
    model?: Partial<ProcessModel>
    /** этапы процесса на сервере: тест меняет их за другого пользователя */
    server?: { stages: [number, number][] }
    /** сервер отказывает в сохранении */
    refuse?: boolean
  } = {},
) {
  const patches: unknown[] = []
  const tree = (): ProcessNode[] =>
    toTree([
      modelNode('2', 'Синт-Тип'),
      modelNode('2.1', 'Синт-Процесс', { stages: intervals(server.stages) }),
    ])
  mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(tree()),
    'GET /process-model': () => json({ ...EMPTY, stages: STAGES, ...model }),
    'GET /processes/2/positions': () => json([]),
    'GET /processes/2.1': () => json(tree()[0].children[0]),
    'GET /processes/2.1/positions': () => json([]),
    'GET /processes/2.1/history': () =>
      json([
        {
          id: 1,
          process_number: '2.1',
          field: 'stages',
          old_value: '1',
          new_value: '2–3',
          via_person: null,
          author: 'synt',
          created_at: '2026-12-27T09:00:00+03:00',
        },
      ]),
    'GET /risk/processes': () => json([]),
    'GET /structure/tree': () => json([]),
    'PATCH /processes/2.1': (init) => {
      patches.push(JSON.parse(String(init?.body)))
      return refuse ? problem(500, 'Синт-отказ') : json(tree()[0].children[0])
    },
  })
  return patches
}
/** Блок «Этапы» на своей вкладке карточки. */
const block = async (card: HTMLElement) =>
  within(await processTab(card, 'Этапы и роли')).findByRole('region', { name: 'Этапы' })
const edit = async (card: HTMLElement) => {
  await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
  const region = await block(card)
  await within(region).findByRole('button', { name: /Указать этапы|Добавить повтор/ })
  return region
}

describe('карточка процесса: блок «Этапы»', () => {
  it('гость: повторы «1 из 2», ссылка на справочник, без правки', async () => {
    cardApi(
      [
        [71, 71],
        [72, 73],
        [UNKNOWN, UNKNOWN],
      ],
      { role: 'viewer' },
    )
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    const list = await within(await block(card)).findByRole('list', { name: 'Этапы процесса' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Синт-Участок этап 1 · 1 из 2', 'Синт-Проект — Синт-Стройка этапы 2–3 · 2 из 2'])
    expect(within(card).getByRole('link', { name: 'Справочник этапов' })).toHaveAttribute(
      'href',
      TAB,
    )
    expect(within(card).queryByRole('button', { name: 'Редактировать' })).toBeNull()
  })

  it('у типа процессов вкладки нет', async () => {
    cardApi([])
    renderApp('/developer/processes?process=2')
    const card = await processCard('Синт-Тип')
    expect(within(card).getByRole('region', { name: 'Роли' })).toBeInTheDocument()
    expect(within(card).queryByRole('tab', { name: 'Этапы и роли' })).toBeNull()
  })

  it('правка: «По этап» подставляется, пересечение не сохраняется, затем — тело PATCH', async () => {
    const patches = cardApi([[72, 73]])
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    const region = await edit(card)
    await userEvent.click(within(region).getByRole('button', { name: 'Добавить повтор' }))
    const second = within(region).getByRole('group', { name: 'Повтор 2' })
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    // пустые списки — после попытки сохранить
    expect(within(second).queryByText('Выберите этап', { selector: 'p, span' })).toBeNull()
    await save()
    expect(
      await within(card).findByText('Не сохранено: проверьте этапы на вкладке «Этапы и роли».'),
    ).toBeVisible()
    const from = within(second).getByRole('combobox', { name: 'С этапа · повтор 2' })
    const to = within(second).getByRole('combobox', { name: 'По этап' })
    await userEvent.selectOptions(from, '73')
    expect(to).toHaveValue('73')
    expect(within(second).getByText('Пересекается с повтором 1')).toBeVisible()
    await userEvent.selectOptions(from, '74')
    expect(within(second).getByText('Конец раньше начала')).toBeVisible()
    await save()
    expect(patches).toEqual([])
    await userEvent.selectOptions(to, '74')
    await save()
    await waitFor(() =>
      expect(patches).toEqual([
        {
          stages: [
            { from_stage_id: 72, to_stage_id: 73 },
            { from_stage_id: 74, to_stage_id: 74 },
          ],
        },
      ]),
    )
  })

  it('удаление всех интервалов — пустой список', async () => {
    const patches = cardApi([[72, 73]])
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    const region = await edit(card)
    await userEvent.click(within(region).getByRole('button', { name: 'Удалить: интервал' }))
    expect(within(region).getByText('Этапы не указаны')).toBeVisible()
    expect(within(region).getByRole('button', { name: 'Указать этапы' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patches).toEqual([{ stages: [] }]))
  })

  it('этапы изменил другой: ничего не записано, введённое остаётся, после «Обновить данные» — сохранение', async () => {
    const server: { stages: [number, number][] } = { stages: [[72, 73]] }
    const patches = cardApi(server.stages, { server })
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    const region = await edit(card)
    const to = within(region).getByRole('combobox', { name: 'По этап' })
    await userEvent.selectOptions(to, '74')
    server.stages = [[71, 71]]
    const save = () => userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await save()
    const notice = await within(card).findByRole('alert')
    expect(notice).toHaveTextContent('этапы процесса изменил кто-то ещё')
    expect(notice).toHaveFocus()
    // без обновления повторное «Сохранить» тоже не затирает чужое
    await save()
    await waitFor(() =>
      expect(within(card).getByRole('button', { name: 'Сохранить' })).toBeEnabled(),
    )
    expect(patches).toEqual([])

    await userEvent.click(within(notice).getByRole('button', { name: 'Обновить данные' }))
    await waitFor(() => expect(notice).toHaveTextContent('Синт-Участок (этап 1)'))
    expect(to).toHaveValue('74')
    await save()
    await waitFor(() =>
      expect(patches).toEqual([{ stages: [{ from_stage_id: 72, to_stage_id: 74 }] }]),
    )
  })

  it('«Взять этапы с сервера»: чужие этапы — в полях, своё направление остаётся', async () => {
    const server: { stages: [number, number][] } = { stages: [[72, 73]] }
    const patches = cardApi(server.stages, { server })
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    const region = await edit(card)
    await userEvent.selectOptions(within(region).getByRole('combobox', { name: 'По этап' }), '74')
    await processTab(card, 'Основное')
    await userEvent.type(within(card).getByRole('textbox', { name: 'Направление' }), 'Синт')
    server.stages = [[71, 71]]
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await userEvent.click(await within(card).findByRole('button', { name: 'Обновить данные' }))
    await userEvent.click(
      await within(card).findByRole('button', { name: 'Взять этапы с сервера' }),
    )
    const notice = within(card).getByRole('alert')
    expect(notice).toHaveTextContent('В полях — этапы с сервера')
    expect(notice).toHaveFocus()
    expect(within(region).getByRole('combobox', { name: 'По этап' })).toHaveValue('71')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toMatchObject({ direction: expect.stringMatching(/Синт$/) as string })
    expect(patches[0]).not.toHaveProperty('stages')
  })

  it('этапы изменил другой, а я — нет: правка другого поля сохраняется, этапы не трогает', async () => {
    const server: { stages: [number, number][] } = { stages: [[72, 73]] }
    const patches = cardApi(server.stages, { server })
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    await edit(card)
    server.stages = [[71, 71]]
    await processTab(card, 'Основное')
    await userEvent.type(within(card).getByRole('textbox', { name: 'Направление' }), 'Синт')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).not.toHaveProperty('stages')
  })

  it('сервер отказал: фокус — на причине, а не потерян вместе с заблокированной кнопкой', async () => {
    cardApi([[72, 73]], { refuse: true })
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    await edit(card)
    await processTab(card, 'Основное')
    await userEvent.type(within(card).getByRole('textbox', { name: 'Направление' }), 'Синт')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    const alert = await within(card).findByRole('alert')
    expect(alert).toHaveTextContent('Синт-отказ')
    await waitFor(() => expect(alert).toHaveFocus())
  })

  it('этап удалили, пока карточка открыта: значение видно, сохранить его нельзя', async () => {
    const patches = cardApi([
      [71, 71],
      [UNKNOWN, UNKNOWN],
    ])
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    const region = await edit(card)
    expect(within(region).getAllByRole('option', { name: 'Этап удалён' })).toHaveLength(2)
    await userEvent.selectOptions(
      within(region).getByRole('combobox', { name: 'С этапа · повтор 1' }),
      '72',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(card).findByText('Не сохранено: проверьте этапы на вкладке «Этапы и роли».'),
    ).toBeVisible()
    expect(patches).toEqual([])
  })

  it('этапов в справочнике нет — об этом сказано в просмотре и в правке', async () => {
    cardApi([], { model: { stages: [] } })
    renderApp('/developer/processes?process=2.1')
    const card = await processCard('Синт-Процесс')
    await processTab(card, 'Этапы и роли')
    expect(await within(card).findByText('В справочнике пока нет этапов')).toBeVisible()
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    expect(await within(card).findByText(/добавьте их, чтобы указать/)).toBeVisible()
    expect(within(card).queryByRole('button', { name: 'Указать этапы' })).toBeNull()
  })

  it('история правок: поле «Этапы»', async () => {
    cardApi([[72, 73]])
    renderApp('/developer/processes?process=2.1')
    const history = await processTab(await processCard('Синт-Процесс'), 'История правок')
    expect(await within(history).findByText(/^Этапы · версия/)).toBeVisible()
    expect(history).toHaveTextContent('2–3')
  })
})

// ---------- предпросмотр загрузки карты ----------

const importReport = (stages: ReturnType<typeof stagesReport>, kept: string[] = []) =>
  render(
    <ProcessImportReport
      report={{
        new: [],
        removed: [],
        changed: [],
        unchanged: 0,
        errors: [],
        edits_kept: [],
        kept_columns: kept,
        roles_text_only: [],
        warnings: [],
        orphans: [],
        flows: flowsReport(),
        control_points: pointsReport(),
        conditions: conditionsReport(),
        stages,
        roles: rolesReport(),
      }}
    />,
  )
const changes = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ number: `2.${i + 1}`, old: '1', new: '2; 4–5' }))

describe('предпросмотр загрузки карты: этапы', () => {
  it('«процесс — было — стало»; предупреждение о номерах; снятые этапы — «не указаны»', () => {
    importReport(
      stagesReport({
        processes_changed: 2,
        changed: [...changes(1), { number: '2.10', old: '3', new: null }],
      }),
    )
    const table = screen.getByRole('table', { name: 'Изменённые этапы процессов' })
    const cells = within(table)
      .getAllByRole('row')
      .map((r) => [...r.children].map((c) => c.textContent))
    expect(cells).toEqual([
      ['Процесс', 'Было', 'Стало'],
      ['2.1', '1', '2; 4–5'],
      ['2.10', '3', 'не указаны'],
    ])
    expect(screen.getByText(/те же номера означают другие этапы/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /Показать все/ })).toBeNull()
  })

  it('длинный список свёрнут до 10 строк', async () => {
    importReport(stagesReport({ processes_changed: 12, changed: changes(12) }))
    const rows = () => screen.getAllByRole('row').length - 1
    expect(rows()).toBe(10)
    await userEvent.click(screen.getByRole('button', { name: 'Показать все: 12' }))
    expect(rows()).toBe(12)
    await userEvent.click(screen.getByRole('button', { name: 'Свернуть список' }))
    expect(rows()).toBe(10)
  })

  it('у каждого кода предупреждения есть текст', () => {
    const codes = ['bad_stages', 'unknown_stage', 'type_stages']
    importReport(
      stagesReport({ warnings: codes.map((code, i) => ({ row: i + 5, number: '2.3', code })) }),
    )
    const list = screen.getByRole('list', { name: 'Предупреждения столбца «Этапы»' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(codes.length)
    for (const code of codes) expect(list).not.toHaveTextContent(code)
  })

  it('столбца нет — этапы сохранены; предупреждения — строка, номер и причина', () => {
    const view = importReport(stagesReport(), ['stages'])
    expect(screen.getByText('Столбца «Этапы» нет — этапы процессов сохранены.')).toBeInTheDocument()
    view.unmount()
    importReport(stagesReport({ warnings: [{ row: 7, number: '2.3', code: 'unknown_stage' }] }))
    expect(screen.getByRole('list', { name: 'Предупреждения столбца «Этапы»' })).toHaveTextContent(
      'Строка 7 · № 2.3Этапа с таким номером нет',
    )
  })
})
