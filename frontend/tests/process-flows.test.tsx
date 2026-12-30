import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Artifact, Flow, Output, Party, TriggerInput } from '../src/api/processModel'
import type { ProcessNode } from '../src/api/processes'
import { buildMapLayout } from '../src/features/processes/layout'
import { flatten, triggerText } from '../src/features/processes/model'
import {
  defaultTargets,
  distributionLinks,
  lostTriggers,
  recipientsWord,
  removedBy,
} from '../src/features/processes/outputs'
import { planMapPages } from '../src/features/processes/pdf/pages'
import {
  artifact,
  flow,
  output,
  party,
  processFlowsFixture,
  processOutputsFixture,
  processTreeFixture,
  withDetails,
} from './fixtures/processes'
import {
  json,
  mockApi,
  problem,
  processCard,
  processCardName,
  processTab,
  renderApp,
  testUser,
} from './helpers'

/**
 * Связи процессов (спринт 35, ADR-25; спринт 43, ADR-33): вкладка «Входы и выходы» — выходы,
 * наборы связей, распределение выходов; формы выхода, связи и передачи; триггер из входа.
 */

afterEach(() => {
  vi.unstubAllGlobals()
})

type Handlers = Parameters<typeof mockApi>[0]
type Handler = Handlers[string]
type Call = [string, unknown]

const TN = '/developer/processes?process=2.2.1'
const TRIGGER: TriggerInput = {
  flow_id: 1,
  name: 'Градостроительный план участка',
  source_number: '2.1.1',
  source_name: 'Поиск земельных участков',
  source_map_code: 'Д.1.1',
  source_text: null,
}
const TRIGGER_TEXT =
  'Получение «Градостроительный план участка» от Д.1.1 · Поиск земельных участков'

/** Дерево с запускающим входом у 2.2.1 (как отдаёт сервер после отметки триггера). */
function treeWithTrigger(input: TriggerInput | null = TRIGGER): ProcessNode[] {
  const tree = withDetails(processTreeFixture())
  Object.assign(flatten(tree).find((p) => p.number === '2.2.1') ?? {}, { trigger_input: input })
  return tree
}

const processOf = (number: string) =>
  flatten(withDetails(processTreeFixture())).find((p) => p.number === number)

const keyOf = (name: string) => name.trim().toLowerCase()

/**
 * Процессная модель в памяти — как сервер (ADR-33): передачи и выходы; набор связи сводит
 * передачи пары (лишние удаляются, безымянная остаётся при пустом наборе или становится
 * передачей первого нового выхода); удаление выхода оставляет связь без названия. Запросы на
 * запись — в `calls` («МЕТОД путь», тело).
 */
function modelServer(
  flows: Flow[],
  outputs: Output[],
  calls: Call[],
  dictionaries: { artifacts?: Artifact[]; parties?: Party[] } = {},
) {
  const state = { flows, outputs }
  let nextId = 100
  const body = (init?: RequestInit) =>
    init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
  const outputByName = (number: string, name: string) =>
    state.outputs.find((o) => o.process_number === number && keyOf(o.name) === keyOf(name))
  const applySet = (source: string, target: string, ids: number[]) => {
    const pair = state.flows.filter((f) => f.source_number === source && f.target_number === target)
    const keep = new Set(ids)
    const have = new Set(pair.flatMap((f) => (f.output_id !== null ? [f.output_id] : [])))
    const add = ids.filter((id) => !have.has(id))
    const unnamed = pair.find((f) => f.output_id === null && f.name === '')
    const gone = new Set(
      pair
        .filter((f) => (f.output_id !== null ? !keep.has(f.output_id) : f !== unnamed))
        .map((f) => f.id),
    )
    if (keep.size > 0 && unnamed && add.length === 0) gone.add(unnamed.id)
    state.flows = state.flows.filter((f) => !gone.has(f.id))
    const named = (id: number) => state.outputs.find((o) => o.id === id)?.name ?? ''
    const [first, ...rest] = add
    if (keep.size > 0 && unnamed && first !== undefined) {
      state.flows = state.flows.map((f) =>
        f.id === unnamed.id ? { ...f, output_id: first, name: named(first) } : f,
      )
    } else if (first !== undefined) rest.unshift(first)
    for (const id of rest)
      state.flows.push(
        flow(nextId++, named(id), { output_id: id, source_number: source, target_number: target }),
      )
    if (keep.size === 0 && !unnamed)
      state.flows.push(flow(nextId++, '', { source_number: source, target_number: target }))
  }
  const pairOut = (source: string, target: string) =>
    state.flows.filter((f) => f.source_number === source && f.target_number === target)

  const route = (key: string): Handler | undefined => {
    const [method, path] = key.split(' ') as [string, string]
    const record = (init?: RequestInit) => {
      if (method !== 'GET') calls.push([`${method} ${path}`, body(init)])
    }
    if (key === 'GET /process-model')
      return () =>
        json({
          flows: state.flows,
          outputs: state.outputs,
          artifacts: dictionaries.artifacts ?? [],
          parties: dictionaries.parties ?? [],
        })
    if (key === 'POST /process-model/flows')
      return (init) => {
        record(init)
        const data = body(init) as Partial<Flow>
        const own =
          data.source_number && data.name ? outputByName(data.source_number, data.name) : undefined
        const created = flow(nextId++, data.name ?? '', { ...data, output_id: own?.id ?? null })
        state.flows = [...state.flows, created]
        return json(created, 201)
      }
    const oneFlow = /^\/process-model\/flows\/(\d+)$/.exec(path)
    if (oneFlow)
      return (init) => {
        record(init)
        const id = Number(oneFlow[1])
        if (method === 'DELETE') {
          state.flows = state.flows.filter((f) => f.id !== id)
          return new Response(null, { status: 204 })
        }
        state.flows = state.flows.map((f) => (f.id === id ? { ...f, ...body(init) } : f))
        return json(state.flows.find((f) => f.id === id))
      }
    if (key === 'POST /process-model/outputs')
      return (init) => {
        record(init)
        const data = body(init) as {
          process_number: string
          name: string
          targets?: string[]
          external?: string[]
        }
        if (outputByName(data.process_number, data.name))
          return problem(409, 'Такой выход уже есть')
        const created = output(nextId++, data.process_number, data.name.trim(), 50)
        state.outputs = [...state.outputs, created]
        for (const target of data.targets ?? [])
          applySet(data.process_number, target, [
            ...pairOut(data.process_number, target).flatMap((f) =>
              f.output_id !== null ? [f.output_id] : [],
            ),
            created.id,
          ])
        for (const text of data.external ?? [])
          state.flows.push(
            flow(nextId++, created.name, {
              output_id: created.id,
              source_number: data.process_number,
              target_text: text,
            }),
          )
        return json(created, 201)
      }
    const oneOutput = /^\/process-model\/outputs\/(\d+)$/.exec(path)
    if (oneOutput)
      return (init) => {
        record(init)
        const id = Number(oneOutput[1])
        const found = state.outputs.find((o) => o.id === id) as Output
        if (method === 'DELETE') {
          const targets = state.flows
            .filter((f) => f.output_id === id && f.target_number)
            .map((f) => f.target_number as string)
          state.outputs = state.outputs.filter((o) => o.id !== id)
          state.flows = state.flows.filter((f) => f.output_id !== id)
          for (const target of targets)
            if (pairOut(found.process_number, target).length === 0)
              applySet(found.process_number, target, [])
          return new Response(null, { status: 204 })
        }
        const name = String(body(init)?.name).trim()
        const twin = outputByName(found.process_number, name)
        if (twin && twin.id !== id) return problem(409, 'Такой выход уже есть')
        state.outputs = state.outputs.map((o) => (o.id === id ? { ...o, name } : o))
        state.flows = state.flows.map((f) => (f.output_id === id ? { ...f, name } : f))
        return json({ ...found, name })
      }
    const link = /^\/process-model\/links\/([^/]+)\/([^/]+)$/.exec(path)
    if (link)
      return (init) => {
        record(init)
        const [, source, target] = link
        if (method === 'DELETE') {
          state.flows = state.flows.filter(
            (f) => !(f.source_number === source && f.target_number === target),
          )
          return new Response(null, { status: 204 })
        }
        applySet(source, target, (body(init) as { output_ids: number[] }).output_ids)
        return json(pairOut(source, target))
      }
    const distribution = /^\/process-model\/processes\/([^/]+)\/distribution$/.exec(path)
    if (distribution)
      return (init) => {
        record(init)
        const links = (body(init) as { links: Array<{ target: string; output_ids: number[] }> })
          .links
        for (const l of links) applySet(distribution[1], l.target, l.output_ids)
        return json(state.flows.filter((f) => f.source_number === distribution[1]))
      }
    return undefined
  }
  return { state, route }
}

/**
 * Связи в памяти (`modelServer`) и карточки процессов фикстуры: запросы процессной модели
 * обслуживает сервер в памяти, остальные — по точным ключам.
 */
function flowHandlers(
  role: 'admin' | 'calc_user' | 'viewer' = 'admin',
  {
    flows = processFlowsFixture(),
    outputs = processOutputsFixture(),
    calls = [] as Call[],
    extra = {} as Handlers,
    artifacts = [] as Artifact[],
    parties = [] as Party[],
  } = {},
): Handlers {
  const server = modelServer(flows, outputs, calls, { artifacts, parties })
  const exact: Handlers = {
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(withDetails(processTreeFixture())),
    // карточка: «Основное» перечитывает процесс (подпись «выбрано через»)
    ...Object.fromEntries(
      ['2.2.1', '2.1.1', '3.1.1', '1.1.1'].flatMap((n) => [
        [`GET /processes/${n}`, () => json(processOf(n))],
        [`GET /processes/${n}/positions`, () => json([])],
      ]),
    ),
    ...extra,
  }
  // ключи процессной модели — по шаблонам путей, как на сервере
  return new Proxy(exact, {
    get: (target, key) =>
      typeof key === 'string' ? (target[key] ?? server.route(key)) : undefined,
  })
}

/**
 * Карточка на «Входах и выходах»; admin и пользователь — в режиме правки (кнопки вкладки —
 * только после «Редактировать», ADR-40), гость — в просмотре.
 */
async function openFlows(path = TN, name = 'Технический надзор') {
  renderApp(path)
  const card = await processCard(name)
  const edit = within(card).queryByRole('button', { name: 'Редактировать' })
  if (edit) await userEvent.click(edit)
  const panel = await processTab(card, 'Входы и выходы')
  await within(panel).findByRole('region', { name: 'Входы и выходы' })
  return { card, panel }
}
/** Строки колонки: выходы процесса или группы входов по источникам. */
const items = (panel: HTMLElement, list: 'Выходы' | 'Входы') =>
  within(within(panel).getByRole('list', { name: list }))
    .getAllByRole('listitem')
    .filter((li) => li.parentElement?.getAttribute('aria-label') === list)
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name })
/** Раскрыть «Ещё» формы связи: примечание, запуск, условия. */
async function openMore(form: HTMLElement) {
  const more = within(form).getByRole('button', { name: 'Ещё' })
  if (more.getAttribute('aria-expanded') !== 'true') await userEvent.click(more)
}
const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((o) => o.textContent?.trim())
/** Список поля выбора процесса с поиском (`ProcessPicker`). */
const pickerList = (scope: HTMLElement) =>
  within(within(scope).getByRole('listbox', { name: 'Процессы' })).getAllByRole('option')
/** Выбрать процесс в поле с поиском: ввести номер и нажать вариант «номер название». */
async function pickProcess(scope: HTMLElement, label: string, number: string) {
  const input = within(scope).getByLabelText(label)
  await userEvent.clear(input)
  await userEvent.type(input, number)
  const option = pickerList(scope).find((o) =>
    o.getAttribute('aria-label')?.startsWith(`${number} `),
  )
  if (!option) throw new Error(`нет процесса ${number} в списке`)
  await userEvent.click(option)
}
/** Все варианты поля с поиском: стрелка вниз открывает список, Esc закрывает. */
async function processOptions(scope: HTMLElement, label: string) {
  await userEvent.click(within(scope).getByLabelText(label))
  await userEvent.keyboard('{ArrowDown}')
  const names = pickerList(scope).map((o) => o.getAttribute('aria-label'))
  await userEvent.keyboard('{Escape}')
  return names
}
/** Отмеченные галочки окна по подписям. */
const checkedOf = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole('checkbox')
    .filter((c) => (c as HTMLInputElement).checked)
    .map((c) => (c as HTMLInputElement).labels?.[0]?.textContent?.trim())

describe('триггер процесса: текст', () => {
  it('вход — «Получение «…» от …», текст — уточнением через тире; без входа — только текст', () => {
    expect(triggerText({ trigger: null })).toBeNull()
    expect(triggerText({ trigger: '  ', trigger_input: null })).toBeNull()
    expect(triggerText({ trigger: 'Заявка заказчика' })).toBe('Заявка заказчика')
    expect(triggerText({ trigger: null, trigger_input: TRIGGER })).toBe(TRIGGER_TEXT)
    expect(triggerText({ trigger: ' по графику ', trigger_input: TRIGGER })).toBe(
      `${TRIGGER_TEXT} — по графику`,
    )
    // внешняя сторона, источник не указан, источника нет в перечне
    const external = { ...TRIGGER, source_number: null, source_name: null, source_map_code: null }
    expect(
      triggerText({ trigger: null, trigger_input: { ...external, source_text: 'Синт-Банк' } }),
    ).toBe('Получение «Градостроительный план участка» от Синт-Банк')
    expect(triggerText({ trigger: null, trigger_input: external })).toBe(
      'Получение «Градостроительный план участка»',
    )
    expect(
      triggerText({
        trigger: null,
        trigger_input: {
          ...TRIGGER,
          source_number: '4.7',
          source_name: null,
          source_map_code: null,
        },
      }),
    ).toBe('Получение «Градостроительный план участка» от 4.7 (нет в перечне)')
    // вход без названия (ADR-31): «Получение результата от <код> «<название>»»
    const unnamed = { ...TRIGGER, name: '' }
    expect(triggerText({ trigger: null, trigger_input: unnamed })).toBe(
      'Получение результата от Д.1.1 «Поиск земельных участков»',
    )
    expect(
      triggerText({
        trigger: null,
        trigger_input: { ...external, name: '', source_text: 'Синт-Банк' },
      }),
    ).toBe('Получение результата от Синт-Банк')
    expect(triggerText({ trigger: null, trigger_input: { ...external, name: ' ' } })).toBe(
      'Получение результата',
    )
  })

  it('карта и PDF карты: поле «Триггер» — текст запускающего входа', () => {
    const tree = treeWithTrigger()
    const options = { details: { all: true, except: new Set<string>() }, risks: new Map() }
    const triggerOf = (layout: ReturnType<typeof buildMapLayout>) =>
      layout.bands
        .flatMap((b) => b.columns.flatMap((c) => c.cards))
        .find((c) => c.process.number === '2.2.1')
        ?.details?.flatMap((r) => (r.kind === 'field' && r.label === 'Триггер' ? r.lines : []))
        .join(' ')
    expect(triggerOf(buildMapLayout(tree, options))).toMatch(/^Триггер: Получение «Градостроит/)
    expect(triggerOf(planMapPages(tree, 'a3', options)[0].layout)).toMatch(
      /^Триггер: Получение «Градостроит/,
    )
  })

  it('карточка и перечень: «Получение …» с уточнением', async () => {
    mockApi(
      flowHandlers('viewer', {
        extra: {
          'GET /processes/tree': () => json(treeWithTrigger()),
          'GET /me/ui-preferences?prefix=table:': () =>
            json([
              {
                key: 'table:processes.list',
                value: { hidden: ['trigger'], widths: {} },
                updated_at: '2026-12-06T10:00:00Z',
              },
            ]),
        },
      }),
    )
    renderApp(TN)
    const card = await processCard('Технический надзор')
    const full = `${TRIGGER_TEXT} — Поступление заявки в работу по регламенту процесса`
    expect(within(card).getByRole('tabpanel', { name: 'Основное' })).toHaveTextContent(full)

    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await userEvent.click(screen.getByRole('tab', { name: 'Перечень' }))
    const table = await screen.findByRole('table', { name: 'Перечень бизнес-процессов' })
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть 2.2' }))
    await waitFor(() =>
      expect(within(table).getByRole('columnheader', { name: 'Триггер' })).toBeInTheDocument(),
    )
    expect(within(table).getByText(full)).toBeInTheDocument()
  })
})

describe('выходы и наборы связей: правила (спринт 43, ADR-33)', () => {
  const o = (id: number) => output(id, '2.2.1', `Синт-выход ${id}`, id)
  it('получатели нового выхода: один последователь — отмечен, несколько — никто', () => {
    expect(defaultTargets([])).toEqual([])
    expect(defaultTargets(['3.1.1'])).toEqual(['3.1.1'])
    expect(defaultTargets(['3.1.1', '1.1.1'])).toEqual([])
  })

  it('распределение: только изменённые последователи, весь набор пары в порядке выходов', () => {
    const initial = new Map([
      ['3.1.1', new Set([12])],
      ['1.1.1', new Set<number>()],
      ['1.1.2', new Set([13])],
    ])
    const draft = new Map([
      ['3.1.1', new Set([16, 12])],
      ['1.1.1', new Set([13, 12])],
      ['1.1.2', new Set([13])],
    ])
    expect(distributionLinks(initial, draft, [o(12), o(13), o(16)])).toEqual([
      { target: '3.1.1', output_ids: [12, 16] },
      { target: '1.1.1', output_ids: [12, 13] },
    ])
  })

  it('снимаемые передачи пары: выходы вне набора и названия без выхода; безымянная — нет', () => {
    const pair = [
      flow(1, 'Синт-выход 12', { output_id: 12, is_trigger: true }),
      flow(2, 'Синт-выход 13', { output_id: 13 }),
      flow(3, 'Синт-старое название'),
      flow(4, ''),
    ]
    expect(removedBy(pair, new Set([13])).map((f) => f.id)).toEqual([1, 3])
    expect(removedBy(pair, new Set([12, 13])).map((f) => f.id)).toEqual([3])
  })

  it('снимаемые триггеры распределения: передачи-триггеры, которые снимут новые наборы пар', () => {
    const flows = [
      flow(1, 'Синт-выход 12', {
        output_id: 12,
        source_number: '2.2.1',
        target_number: '3.1.1',
        is_trigger: true,
      }),
      flow(2, 'Синт-выход 13', { output_id: 13, source_number: '2.2.1', target_number: '3.1.1' }),
      flow(3, 'Синт-старое', { source_number: '2.2.1', target_number: '1.1.1', is_trigger: true }),
      flow(4, '', { source_number: '2.2.1', target_number: '1.1.2', is_trigger: true }),
    ]
    expect(lostTriggers(flows, '2.2.1', [{ target: '3.1.1', output_ids: [12] }])).toEqual([])
    expect(
      lostTriggers(flows, '2.2.1', [
        { target: '3.1.1', output_ids: [13] },
        { target: '1.1.1', output_ids: [12] },
        { target: '1.1.2', output_ids: [12] },
      ]).map((f) => f.id),
    ).toEqual([1, 3])
  })

  it('«получателю» / «получателям» после числа', () => {
    expect([1, 2, 5, 11, 21, 22, 101, 111].map((n) => `${n} ${recipientsWord(n)}`)).toEqual([
      '1 получателю',
      '2 получателям',
      '5 получателям',
      '11 получателям',
      '21 получателю',
      '22 получателям',
      '101 получателю',
      '111 получателям',
    ])
  })
})

describe('карточка процесса: вкладка «Входы и выходы»', () => {
  it('выходы с получателями чипами, входы по источникам; процесс — кнопкой; гость — без кнопок', async () => {
    mockApi(flowHandlers('viewer'))
    const { card, panel } = await openFlows()
    expect(
      within(card)
        .getAllByRole('tab')
        .map((t) => t.textContent)
        .slice(0, 3),
    ).toEqual(['Основное', 'Этапы и роли', 'Входы и выходы'])
    expect(within(panel).getByRole('heading', { name: 'Выходы · 2' })).toBeInTheDocument()
    expect(within(panel).getByRole('heading', { name: 'Входы · 4' })).toBeInTheDocument()

    // выходы: название и получатели «→ …»
    const [order, report] = items(panel, 'Выходы')
    expect(order).toHaveTextContent(/^Предписание об устранении→ Ш\.1 — Подбор персонала$/)
    expect(within(order).getByRole('button', { name: 'Ш.1 — Подбор персонала' })).toBeVisible()
    expect(report).toHaveTextContent(/^Отчёт технического надзора→ Синт-Заказчик$/)
    expect(within(panel).queryByText('Не используется')).toBeNull()

    // входы: предшественник, внешняя сторона, без источника, разрыв
    const [plan, journal, act, request] = items(panel, 'Входы')
    expect(plan).toHaveTextContent(
      /^Д\.1\.1 — Поиск земельных участковГрадостроительный план участкаЗапускает процессПередаётся/,
    )
    expect(within(plan).getByText('Запускает процесс')).toBeInTheDocument()
    expect(journal).toHaveTextContent(/^4\.7нет в перечнеЖурнал работ$/)
    expect(within(journal).queryByRole('button')).toBeNull()
    expect(act).toHaveTextContent(/^Синт-Подрядчик внешняя сторонаАкт скрытых работ$/)
    expect(request).toHaveTextContent(/^не указанЗаявка на проверку$/)
    // чужая связь 1.1.1 → 1.1.2 в карточке 2.2.1 не видна
    expect(panel).not.toHaveTextContent('Проект бюджета')

    // гость: кнопок ввода и правки нет, распределение — только чтение
    for (const name of [/^\+ /, /^Изменить/, /^Удалить/, /^Передать/, /^Переименовать/])
      expect(within(panel).queryByRole('button', { name })).toBeNull()
    const matrix = within(card).getByRole('region', { name: 'Распределение выходов' })
    for (const box of within(matrix).getAllByRole('checkbox')) expect(box).toBeDisabled()
    expect(within(matrix).queryByRole('button')).toBeNull()

    // процесс на другой стороне открывает свою карточку: там это выход и последователь
    await userEvent.click(
      within(plan).getByRole('button', { name: 'Д.1.1 — Поиск земельных участков' }),
    )
    const source = await processCard('Поиск земельных участков')
    const outputs = await processTab(source, 'Входы и выходы')
    await within(outputs).findByRole('heading', { name: 'Выходы · 1' })
    const [sent] = items(outputs, 'Выходы')
    expect(sent).toHaveTextContent('Градостроительный план участка')
    expect(within(sent).getByText('Запускает получателя')).toBeInTheDocument()
    expect(within(sent).getByRole('button', { name: 'Д.9* — Технический надзор' })).toBeVisible()
    expect(within(outputs).getByText('Входов нет')).toBeInTheDocument()
  })

  it('в правке шапки колонок: «Входы · N» — «+ Предшественник» и «+ От внешней стороны», «Выходы · N» — «+ Выход» и «+ Последователь»', async () => {
    mockApi(flowHandlers('calc_user'))
    const { panel } = await openFlows()
    const head = (name: string) =>
      within(within(panel).getByRole('heading', { name }).parentElement as HTMLElement)
        .getAllByRole('button')
        .map((b) => b.textContent)
    expect(head('Входы · 4')).toEqual(['+ Предшественник', '+ От внешней стороны'])
    expect(head('Выходы · 2')).toEqual(['+ Выход', '+ Последователь'])
  })

  it('элемент связи: процесс или внешняя сторона, затем выход приглушённо или «Без названия»; действия одной строкой — только в правке', async () => {
    const flows = [
      ...processFlowsFixture(),
      flow(8, '', { source_number: '3.1.1', target_number: '2.2.1' }),
    ]
    mockApi(flowHandlers('admin', { flows }))
    const { card, panel } = await openFlows()
    const buttons = (el: HTMLElement) =>
      within(el)
        .getAllByRole('button')
        .map((b) => b.textContent)
    /** Последняя строка элемента — строка действий: все кнопки правки элемента в ней. */
    const actionRow = (el: HTMLElement) => buttons(el.lastElementChild as HTMLElement)

    const [plan, , unnamed, act] = items(panel, 'Входы')
    expect(plan).toHaveTextContent(
      /^Д\.1\.1 — Поиск земельных участковГрадостроительный план участкаЗапускает процессПередаётся после экспертизы участкаИзменитьИзменить наборУдалить связь$/,
    )
    expect(within(plan).getByText('Градостроительный план участка').className).toMatch(/muted/)
    expect(actionRow(plan)).toEqual(['Изменить', 'Изменить набор', 'Удалить связь'])
    expect(unnamed).toHaveTextContent(
      /^Ш\.1 — Подбор персоналаБез названияИзменитьИзменить наборУдалить связь$/,
    )
    expect(within(unnamed).getByText('Без названия').className).toMatch(/muted/)
    expect(act).toHaveTextContent(
      /^Синт-Подрядчик внешняя сторонаАкт скрытых работИзменитьУдалить$/,
    )
    expect(actionRow(act)).toEqual(['Изменить', 'Удалить'])

    // выход: название, получатель, затем строка действий выхода и его передачи
    const [order] = items(panel, 'Выходы')
    expect(actionRow(order)).toEqual(['Изменить', 'Передать…', 'Переименовать', 'Удалить'])

    // просмотр: в элементах — только переходы к процессам
    await userEvent.click(within(card).getByRole('button', { name: 'Готово' }))
    const view = await processTab(card, 'Входы и выходы')
    const [planView, , unnamedView] = items(view, 'Входы')
    expect(buttons(planView)).toEqual(['Д.1.1 — Поиск земельных участков'])
    expect(buttons(unnamedView)).toEqual(['Ш.1 — Подбор персонала'])
    expect(within(items(view, 'Входы')[3]).queryByRole('button')).toBeNull()
  })

  it('у типа (полосы карты) вкладки «Входы и выходы» нет', async () => {
    mockApi(
      flowHandlers('admin', {
        extra: {
          'GET /processes/2': () => json(processOf('2')),
          'GET /processes/2/positions': () => json([]),
        },
      }),
    )
    renderApp('/developer/processes?process=2')
    const card = await processCard('Основные бизнес-процессы')
    expect(
      within(card)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['Основное', 'Зрелость', 'ИТ', 'Документы', 'Схема', 'Риски', 'История правок'])
  })

  it('у выхода с видом записи в строке подпись вида; без вида — без подписи', async () => {
    mockApi(
      flowHandlers('admin', {
        artifacts: [
          artifact(12, 'Предписание об устранении', 'document'),
          artifact(13, 'Отчёт технического надзора'),
        ],
      }),
    )
    const { panel } = await openFlows()
    const rows = items(panel, 'Выходы')
    expect(within(rows[0]).getByText('Документ')).toBeInTheDocument()
    expect(within(rows[1]).queryByText('Документ')).toBeNull()
  })

  it('выход: название из справочника уходит в запрос текстом', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        calls,
        artifacts: [artifact(21, 'Синт-Акт приёмки', 'document')],
        parties: [party(31, 'Синт-Банк')],
      }),
    )
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ Выход' }))
    const modal = await dialog('Новый выход · 2.2.1')
    await userEvent.type(within(modal).getByLabelText('Название'), 'акт')
    await userEvent.click(await within(modal).findByRole('option', { name: /Синт-Акт приёмки/ }))
    await userEvent.type(within(modal).getByLabelText('Внешняя сторона (необязательно)'), 'банк')
    await userEvent.click(await within(modal).findByRole('option', { name: 'Синт-Банк' }))
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(calls.length).toBeGreaterThan(0))
    expect(calls[0]).toEqual([
      'POST /process-model/outputs',
      expect.objectContaining({ name: 'Синт-Акт приёмки', external: ['Синт-Банк'] }),
    ])
  })

  it('выход без передач — «Не используется»; удаление используемого — число получателей', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('calc_user', {
        outputs: [...processOutputsFixture(), output(16, '2.2.1', 'Синт-акт приёмки')],
        calls,
      }),
    )
    const { panel } = await openFlows()
    expect(within(panel).getByRole('heading', { name: 'Выходы · 3' })).toBeInTheDocument()
    const rows = items(panel, 'Выходы')
    expect(rows[2]).toHaveTextContent(/^Синт-акт приёмкиНе используется/)
    expect(within(rows[0]).queryByText('Не используется')).toBeNull()
    // пользователь видит кнопки выходов
    for (const name of ['+ Выход', '+ Последователь', '+ Предшественник', '+ От внешней стороны'])
      expect(within(panel).getByRole('button', { name })).toBeEnabled()

    // удаление используемого выхода: подтверждение с числом получателей
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Удалить выход «Предписание об устранении»' }),
    )
    let confirm = await dialog('Удалить выход?')
    expect(confirm).toHaveTextContent('«Предписание об устранении»')
    expect(confirm).toHaveTextContent('Выход передаётся 1 получателю — передачи будут удалены')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
    expect(calls).toEqual([])

    // неиспользуемый — без передач
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Удалить выход «Синт-акт приёмки»' }),
    )
    confirm = await dialog('Удалить выход?')
    expect(confirm).toHaveTextContent('Выход не используется — передач нет')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await screen.findByText('Выход удалён')).toBeInTheDocument()
    expect(calls).toEqual([['DELETE /process-model/outputs/16', null]])
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'Выходы · 2' })).toBeInTheDocument(),
    )
  })

  it('удаление выхода: связь с последователем остаётся строкой «Без названия»', async () => {
    mockApi(flowHandlers('admin'))
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Удалить выход «Предписание об устранении»' }),
    )
    await userEvent.click(
      within(await dialog('Удалить выход?')).getByRole('button', { name: 'Удалить' }),
    )
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'Выходы · 1' })).toBeInTheDocument(),
    )
    const rows = items(panel, 'Выходы')
    expect(rows[1]).toHaveTextContent(/^Без названия→ Ш\.1 — Подбор персонала/)
    // передачу без выхода можно удалить — это удаление связи
    await userEvent.click(
      within(rows[1]).getByRole('button', {
        name: 'Удалить передачу «Без названия» → Ш.1 — Подбор персонала',
      }),
    )
    const confirm = await dialog('Удалить связь?')
    expect(confirm).toHaveTextContent('«Ш.1 — Подбор персонала»')
  })

  it('«Изменить» в строках: доступные имена — вход, передача; у каждой передачи свои', async () => {
    mockApi(flowHandlers('admin'))
    const { panel } = await openFlows()
    const names = (el: HTMLElement) =>
      within(el)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label') ?? b.textContent)
        .filter((n) => n?.startsWith('Изменить'))
    const [plan] = items(panel, 'Входы')
    expect(names(plan)).toEqual([
      'Изменить вход «Градостроительный план участка» от Д.1.1 — Поиск земельных участков',
      'Изменить набор связи с Д.1.1 — Поиск земельных участков',
    ])
    const [order] = items(panel, 'Выходы')
    expect(names(order)).toEqual([
      'Изменить передачу «Предписание об устранении» → Ш.1 — Подбор персонала',
    ])
    // видимая подпись короткая, имя — однозначное
    expect(
      within(order).getByRole('button', {
        name: 'Изменить передачу «Предписание об устранении» → Ш.1 — Подбор персонала',
      }),
    ).toHaveTextContent(/^Изменить$/)
  })

  it('выход с несколькими передачами: у каждой свои действия; удаление одной оставляет другую', async () => {
    const flows = [
      ...processFlowsFixture().filter((f) => f.id !== 5),
      flow(8, '', { source_number: '2.2.1', target_number: '3.1.1' }),
      flow(9, '', { source_number: '2.2.1', target_number: '1.1.1' }),
      flow(10, 'Отчёт технического надзора', {
        output_id: 13,
        source_number: '2.2.1',
        target_number: '1.1.1',
      }),
    ]
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { flows, calls }))
    const { panel } = await openFlows()
    const rows = () => within(panel).getByRole('list', { name: 'Выходы' })
    const transfers = (title: string) =>
      within(within(rows()).getByRole('list', { name: `Получатели «${title}»` })).getAllByRole(
        'listitem',
      )

    // выход справочника: две передачи, у каждой — «Изменить»; у выхода — свой ряд действий
    const reports = transfers('Отчёт технического надзора')
    expect(reports).toHaveLength(2)
    for (const t of reports)
      expect(within(t).getByRole('button', { name: /^Изменить передачу «Отчёт/ })).toBeVisible()
    const report = reports[0].closest('li[class*="ioItem"]') as HTMLElement
    expect(
      within(report.lastElementChild as HTMLElement)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Передать…', 'Переименовать', 'Удалить'])

    // передачи без выхода: «Изменить» и «Удалить» у каждой; удаляется только выбранная
    const loose = transfers('Без названия')
    expect(loose).toHaveLength(2)
    for (const t of loose)
      expect(
        within(t)
          .getAllByRole('button')
          .map((b) => b.textContent),
      ).toEqual(expect.arrayContaining(['Изменить', 'Удалить']))
    await userEvent.click(
      within(loose[0]).getByRole('button', { name: /^Удалить передачу «Без названия»/ }),
    )
    await userEvent.click(
      within(await dialog('Удалить связь?')).getByRole('button', { name: 'Удалить' }),
    )
    await waitFor(() => expect(transfers('Без названия')).toHaveLength(1))
    expect(calls.filter(([key]) => key.startsWith('DELETE'))).toHaveLength(1)
    // осталась вторая передача (А.1.1): одна — её «Изменить» уходит в общую строку действий
    const rest = transfers('Без названия')[0]
    expect(within(rest).getByRole('button', { name: 'А.1.1 — Разработка стратегии' })).toBeVisible()
    const row = rest.closest('li[class*="ioItem"]') as HTMLElement
    expect(
      within(row.lastElementChild as HTMLElement).getByRole('button', {
        name: /^Изменить передачу «Без названия» → .*Разработка стратегии$/,
      }),
    ).toBeVisible()
    expect(transfers('Отчёт технического надзора')).toHaveLength(2)
  })

  it('пусто — «Выходов нет» и «Входов нет»; блока распределения нет', async () => {
    mockApi(flowHandlers('calc_user', { flows: [], outputs: [] }))
    const { card, panel } = await openFlows()
    expect(within(panel).getByText('Выходов нет')).toBeInTheDocument()
    expect(within(panel).getByText('Входов нет')).toBeInTheDocument()
    expect(within(panel).getByRole('heading', { name: 'Входы · 0' })).toBeInTheDocument()
    expect(within(card).queryByRole('region', { name: 'Распределение выходов' })).toBeNull()
  })

  it('черновик основных полей: переход к другому процессу — после подтверждения', async () => {
    mockApi(flowHandlers('admin'))
    const { card } = await openFlows()
    const main = await processTab(card, 'Основное')
    const note = within(main).getByLabelText('Примечание')
    await userEvent.clear(note)
    await userEvent.type(note, 'Синт-черновик')
    const link = async () => {
      const panel = await processTab(card, 'Входы и выходы')
      await within(panel).findByRole('region', { name: 'Входы и выходы' })
      const [plan] = items(panel, 'Входы')
      await userEvent.click(
        within(plan).getByRole('button', { name: 'Д.1.1 — Поиск земельных участков' }),
      )
      return screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    }

    // «Продолжить правку»: карточка и черновик на месте
    await userEvent.click(within(await link()).getByRole('button', { name: 'Продолжить правку' }))
    expect(screen.queryByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeNull()
    const back = await processTab(card, 'Основное')
    expect(within(back).getByLabelText('Примечание')).toHaveValue('Синт-черновик')

    // отказ от черновика открывает процесс на другой стороне связи
    await userEvent.click(
      within(await link()).getByRole('button', { name: 'Закрыть без сохранения' }),
    )
    expect(await processCard('Поиск земельных участков')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: processCardName('Технический надзор') })).toBeNull()
  })
})

describe('окно выхода (`OutputForm`)', () => {
  it('один последователь — отмечен; без получателей — «Не используется»; POST только заполненного', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { calls }))
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ Выход' }))
    const modal = await dialog('Новый выход · 2.2.1')
    // единственный последователь 3.1.1 отмечен
    expect(checkedOf(modal)).toEqual(['Ш.1 — Подбор персонала'])
    expect(within(modal).queryByText('Без получателей выход будет «Не используется»')).toBeNull()

    // пустое название — ошибка, запроса нет
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(within(modal).getByLabelText('Название')).toHaveAccessibleDescription(
        'Укажите название выхода',
      ),
    )
    expect(calls).toEqual([])

    await userEvent.type(within(modal).getByLabelText('Название'), ' Синт-акт приёмки ')
    await userEvent.click(within(modal).getByRole('checkbox', { name: 'Ш.1 — Подбор персонала' }))
    expect(within(modal).getByRole('status')).toHaveTextContent(
      'Без получателей выход будет «Не используется»',
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByText('Выход добавлен')).toBeInTheDocument()
    expect(calls).toEqual([
      ['POST /process-model/outputs', { process_number: '2.2.1', name: 'Синт-акт приёмки' }],
    ])
    await waitFor(() =>
      expect(items(panel, 'Выходы')[2]).toHaveTextContent(/^Синт-акт приёмкиНе используется/),
    )
  })

  it('несколько последователей — ни одного не отмечено; другой процесс и внешняя сторона — в теле', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        flows: [
          ...processFlowsFixture(),
          flow(20, '', { source_number: '2.2.1', target_number: '1.1.1' }),
        ],
        calls,
      }),
    )
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ Выход' }))
    const modal = await dialog('Новый выход · 2.2.1')
    const successors = within(modal).getByRole('group', { name: 'Последователи' })
    expect(
      within(successors)
        .getAllByRole('checkbox')
        .map((c) => (c as HTMLInputElement).checked),
    ).toEqual([false, false])
    // другой процесс: без типов, себя, предков, потомков и уже последователей
    const choices = await processOptions(modal, 'Другой процесс (необязательно)')
    expect(choices).not.toContain('3.1.1 Подбор персонала · Ш.1')
    expect(choices).not.toContain('2.2 Строительство · Д.2–Д.6')
    expect(choices).toContain('2.1.1 Поиск земельных участков · Д.1.1')

    await userEvent.type(within(modal).getByLabelText('Название'), 'Синт-акт приёмки')
    await userEvent.click(
      within(modal).getByRole('checkbox', { name: 'А.1.1 — Разработка стратегии' }),
    )
    await pickProcess(modal, 'Другой процесс (необязательно)', '2.1.1')
    await userEvent.type(
      within(modal).getByLabelText('Внешняя сторона (необязательно)'),
      'Синт-Покупатель',
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(calls).toEqual([
        [
          'POST /process-model/outputs',
          {
            process_number: '2.2.1',
            name: 'Синт-акт приёмки',
            targets: ['1.1.1', '2.1.1'],
            external: ['Синт-Покупатель'],
          },
        ],
      ]),
    )
    // безымянная связь с 1.1.1 стала передачей нового выхода
    const row = await within(panel).findByRole('list', { name: 'Получатели «Синт-акт приёмки»' })
    expect(row).toHaveTextContent('→ А.1.1 — Разработка стратегии')
    expect(row).toHaveTextContent('→ Синт-Покупатель')
  })

  it('«Передать…»: последователь — одним PUT распределения; внешняя сторона — снять и добавить', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        outputs: [...processOutputsFixture(), output(16, '2.2.1', 'Синт-акт приёмки')],
        calls,
      }),
    )
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Передать выход «Синт-акт приёмки»' }),
    )
    let modal = await dialog('Передать выход · 2.2.1')
    expect(modal).toHaveTextContent('Синт-акт приёмки')
    expect(checkedOf(modal)).toEqual([])
    await userEvent.click(within(modal).getByRole('checkbox', { name: 'Ш.1 — Подбор персонала' }))
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Передачи выхода сохранены')).toBeInTheDocument()
    expect(calls).toEqual([
      [
        'PUT /process-model/processes/2.2.1/distribution',
        { links: [{ target: '3.1.1', output_ids: [12, 16] }] },
      ],
    ])
    // метка «Не используется» ушла
    await waitFor(() => expect(within(panel).queryByText('Не используется')).toBeNull())

    // выход внешней стороне: снять Синт-Заказчика и передать Синт-Банку
    calls.length = 0
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Передать выход «Отчёт технического надзора»' }),
    )
    modal = await dialog('Передать выход · 2.2.1')
    expect(checkedOf(modal)).toEqual(['Синт-Заказчик'])
    await userEvent.click(within(modal).getByRole('checkbox', { name: 'Синт-Заказчик' }))
    await userEvent.type(
      within(modal).getByLabelText('Внешняя сторона (необязательно)'),
      'Синт-Банк',
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(calls).toEqual([
        ['DELETE /process-model/flows/6', null],
        [
          'POST /process-model/flows',
          { source_number: '2.2.1', target_text: 'Синт-Банк', name: 'Отчёт технического надзора' },
        ],
      ]),
    )
    // без изменений — окно закрывается без запросов
    calls.length = 0
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Передать выход «Синт-акт приёмки»' }),
    )
    modal = await dialog('Передать выход · 2.2.1')
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /^Передать выход/ })).toBeNull(),
    )
    expect(calls).toEqual([])
  })

  it('переименование: PATCH названия; повтор — 409 под полем', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { calls }))
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', {
        name: 'Переименовать выход «Предписание об устранении»',
      }),
    )
    const modal = await dialog('Переименовать выход · 2.2.1')
    const name = within(modal).getByLabelText('Название')
    expect(name).toHaveValue('Предписание об устранении')
    await userEvent.clear(name)
    await userEvent.type(name, 'отчёт ТЕХНИЧЕСКОГО надзора')
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(name).toHaveAccessibleDescription('Такой выход уже есть'))
    await userEvent.clear(name)
    await userEvent.type(name, 'Синт-предписание')
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Выход переименован')).toBeInTheDocument()
    expect(calls.map(([call]) => call)).toEqual([
      'PATCH /process-model/outputs/12',
      'PATCH /process-model/outputs/12',
    ])
    expect(calls[1][1]).toEqual({ name: 'Синт-предписание' })
    await waitFor(() => expect(items(panel, 'Выходы')[0]).toHaveTextContent(/^Синт-предписание/))
  })
})

describe('окно связи (`LinkForm`)', () => {
  it('новый последователь: выбор процесса; при создании отмечены все выходы; один PUT набора', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        outputs: [...processOutputsFixture(), output(16, '2.2.1', 'Синт-акт приёмки')],
        calls,
      }),
    )
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ Последователь' }))
    const modal = await dialog('Новый последователь · 2.2.1')
    const form = within(modal).getByRole('form', { name: 'Связь процессов' })
    // без типов, себя, предков и потомков
    expect(await processOptions(form, 'Процесс-получатель')).toEqual([
      '1.1 Стратегическое управление · А.1',
      '1.1.1 Разработка стратегии · А.1.1',
      '1.1.2 Бюджетирование · А.1.2',
      '2.1 Девелопмент · Д.1',
      '2.1.1 Поиск земельных участков · Д.1.1',
      '2.1.1.1 Экспертиза участка · Д.1.1.1',
      '3.1 Управление персоналом · Ш / Щ',
      '3.1.1 Подбор персонала · Ш.1',
    ])
    // процесс обязателен
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(within(form).getByLabelText('Процесс-получатель')).toHaveAccessibleDescription(
        'Выберите процесс',
      ),
    )
    await pickProcess(form, 'Процесс-получатель', '1.1.1')
    expect(checkedOf(form)).toEqual([
      'Предписание об устранении',
      'Отчёт технического надзора',
      'Синт-акт приёмки',
    ])
    await userEvent.click(
      within(form).getByRole('checkbox', { name: 'Отчёт технического надзора' }),
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByText('Последователь добавлен')).toBeInTheDocument()
    expect(calls).toEqual([['PUT /process-model/links/2.2.1/1.1.1', { output_ids: [12, 16] }]])

    // уже связанный процесс: отмечен его набор, «Сохранить»
    await userEvent.click(within(panel).getByRole('button', { name: '+ Последователь' }))
    const again = await dialog('Новый последователь · 2.2.1')
    await pickProcess(again, 'Процесс-получатель', '3.1.1')
    expect(within(again).getByText('Связь уже есть — отмечен её набор')).toBeInTheDocument()
    expect(checkedOf(again)).toEqual(['Предписание об устранении'])
    expect(within(again).getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })

  it('выходов у источника нет — «Добавьте выходы»; «Новый выход» сразу добавляет и отмечает выход', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { flows: [], outputs: [], calls }))
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ Предшественник' }))
    const modal = await dialog('Новый предшественник · 2.2.1')
    // до выбора источника выходов нет
    expect(within(modal).queryByLabelText('Новый выход предшественника')).toBeNull()
    await pickProcess(modal, 'Процесс-источник', '2.1.1')
    expect(within(modal).getByRole('status')).toHaveTextContent(/^Добавьте выходы/)

    const field = within(modal).getByLabelText('Новый выход предшественника')
    await userEvent.click(within(modal).getByRole('button', { name: 'Создать выход' }))
    expect(field).toHaveAccessibleDescription('Укажите название выхода')
    await userEvent.type(field, 'Синт-заключение{Enter}')
    await waitFor(() =>
      expect(within(modal).getByRole('checkbox', { name: 'Синт-заключение' })).toBeChecked(),
    )
    expect(field).toHaveValue('')
    // окно не закрылось: Enter добавил выход, а не сохранил связь
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByText('Предшественник добавлен')).toBeInTheDocument()
    expect(calls).toEqual([
      ['POST /process-model/outputs', { process_number: '2.1.1', name: 'Синт-заключение' }],
      ['PUT /process-model/links/2.1.1/2.2.1', { output_ids: [100] }],
    ])
    await waitFor(() =>
      expect(items(panel, 'Входы')[0]).toHaveTextContent(
        /^Д\.1\.1 — Поиск земельных участковСинт-заключениеИзменить/,
      ),
    )
  })

  it('«Изменить набор»: снятие запускающего выхода — предупреждение о триггере; без изменений — без запроса', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        outputs: [...processOutputsFixture(), output(17, '2.1.1', 'Синт-план участка')],
        calls,
      }),
    )
    const { panel } = await openFlows()
    const WARNING = 'Этот вход запускает процесс Д.9* «Технический надзор» — триггер будет снят'
    const edit = () =>
      userEvent.click(
        within(panel).getByRole('button', {
          name: 'Изменить набор связи с Д.1.1 — Поиск земельных участков',
        }),
      )
    await edit()
    let modal = await dialog('Набор связи · 2.1.1 → 2.2.1')
    expect(within(modal).queryByRole('combobox')).toBeNull()
    expect(checkedOf(modal)).toEqual(['Градостроительный план участка'])
    expect(within(modal).queryByText(WARNING)).toBeNull()
    const plan = within(modal).getByRole('checkbox', { name: 'Градостроительный план участка' })
    await userEvent.click(plan)
    expect(within(modal).getByText(WARNING)).toBeInTheDocument()
    await userEvent.click(plan)
    expect(within(modal).queryByText(WARNING)).toBeNull()
    // без изменений — окно закрывается без запроса
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Набор связи/ })).toBeNull())
    expect(calls).toEqual([])

    await edit()
    modal = await dialog('Набор связи · 2.1.1 → 2.2.1')
    await userEvent.click(within(modal).getByRole('checkbox', { name: 'Синт-план участка' }))
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Набор связи сохранён')).toBeInTheDocument()
    expect(calls).toEqual([['PUT /process-model/links/2.1.1/2.2.1', { output_ids: [11, 17] }]])
  })

  it('удаление связи у предшественника — с подтверждением, DELETE пары', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { calls }))
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', {
        name: 'Удалить связь с Д.1.1 — Поиск земельных участков',
      }),
    )
    const confirm = await dialog('Удалить связь?')
    expect(confirm).toHaveTextContent('«Д.1.1 — Поиск земельных участков»')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await screen.findByText('Связь удалена')).toBeInTheDocument()
    expect(calls).toEqual([['DELETE /process-model/links/2.1.1/2.2.1', null]])
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'Входы · 3' })).toBeInTheDocument(),
    )
    // у разрыва — только удаление: набор процесса, которого нет в перечне, не правится
    const journal = items(panel, 'Входы')[0]
    expect(within(journal).queryByRole('button', { name: /^Изменить набор/ })).toBeNull()
    expect(within(journal).getByRole('button', { name: 'Удалить связь с 4.7' })).toBeVisible()
  })

  it('ошибка о процессе-конце — под выбором процесса; прочие — под формой', async () => {
    const errors = [
      problem(422, 'Процесс 3.1 не найден в перечне'),
      problem(422, 'В контуре уже 5000 связей'),
    ]
    mockApi(
      flowHandlers('admin', {
        extra: { 'PUT /process-model/links/2.2.1/3.1': () => errors.shift() as Response },
      }),
    )
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ Последователь' }))
    const modal = await dialog('Новый последователь · 2.2.1')
    const picker = within(modal).getByLabelText('Процесс-получатель')
    await pickProcess(modal, 'Процесс-получатель', '3.1')
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(picker).toHaveAccessibleDescription('Процесс 3.1 не найден в перечне'),
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    const alert = await within(modal).findByText('В контуре уже 5000 связей')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(picker).not.toBeInvalid()
  })

  it('выбор процесса с поиском: ввод сужает список по номеру, коду и названию; Enter выбирает', async () => {
    mockApi(flowHandlers('admin', { flows: [], outputs: [] }))
    const { panel } = await openFlows(
      '/developer/processes?process=2.1.1',
      'Поиск земельных участков',
    )
    await userEvent.click(within(panel).getByRole('button', { name: '+ Последователь' }))
    const modal = await dialog('Новый последователь · 2.1.1')
    const form = within(modal).getByRole('form', { name: 'Связь процессов' })
    const input = within(form).getByRole('combobox', { name: 'Процесс-получатель' })
    const names = () => pickerList(form).map((o) => o.getAttribute('aria-label'))

    // код по карте, без учёта регистра
    await userEvent.type(input, 'ш.1')
    expect(names()).toEqual(['3.1.1 Подбор персонала · Ш.1'])
    // номер
    await userEvent.clear(input)
    await userEvent.type(input, '1.1.')
    expect(names()).toEqual(['1.1.1 Разработка стратегии · А.1.1', '1.1.2 Бюджетирование · А.1.2'])
    // название, «ё» = «е»
    await userEvent.clear(input)
    await userEvent.type(input, 'БЮДЖЁТ')
    expect(names()).toEqual(['1.1.2 Бюджетирование · А.1.2'])
    await userEvent.clear(input)
    await userEvent.type(input, 'нет такого')
    expect(within(form).getByText('Процесс не найден')).toBeInTheDocument()

    // стрелки и Enter: выбор без отправки формы
    await userEvent.clear(input)
    await userEvent.type(input, 'надзор')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(input).toHaveValue('2.2.1 Технический надзор')
    expect(within(form).queryByRole('listbox')).toBeNull()

    // уход из поля без выбора — в поле снова выбранный процесс
    await userEvent.type(input, ' и ещё')
    await userEvent.tab()
    expect(input).toHaveValue('2.2.1 Технический надзор')
    // щелчок по полю — весь список; мышь по списку фокус не отнимает
    await userEvent.clear(input)
    await userEvent.click(input)
    expect(pickerList(form).length).toBeGreaterThan(5)
    const list = within(form).getByRole('listbox', { name: 'Процессы' })
    expect(fireEvent.mouseDown(list)).toBe(false)
    expect(input).toHaveFocus()
  })
})

describe('распределение выходов (`OutputsMatrix`)', () => {
  /** 2.2.1: предшественник 2.1.1; последователи 3.1.1 (набор 12) и 1.1.1 (без названия). */
  const twoSuccessors = () => ({
    flows: [
      ...processFlowsFixture(),
      flow(20, '', { source_number: '2.2.1', target_number: '1.1.1' }),
    ],
    outputs: [...processOutputsFixture(), output(16, '2.2.1', 'Синт-акт приёмки')],
  })

  it('1 предшественник → 2 последователя с пересечением наборов: ровно одно тело распределения', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { ...twoSuccessors(), calls }))
    const { card } = await openFlows()
    const matrix = within(card).getByRole('region', { name: 'Распределение выходов' })
    const table = within(matrix).getByRole('table', { name: 'Выходы и последователи' })
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Выход', 'Ш.1', 'А.1.1', 'Внешние'])
    const box = (name: string) => within(table).getByRole('checkbox', { name })
    expect(box('Предписание об устранении → Ш.1')).toBeChecked()
    expect(box('Предписание об устранении → А.1.1')).not.toBeChecked()
    // внешние — только чтение; строка без передач — «Не используется»
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[1]).toHaveTextContent('Синт-Заказчик')
    expect(rows[2]).toHaveTextContent('Не используется')
    const save = within(matrix).getByRole('button', { name: 'Сохранить' })
    const cancel = within(matrix).getByRole('button', { name: 'Отменить' })
    expect(save).toBeDisabled()
    expect(cancel).toBeDisabled()

    // Ш.1 получает 12 и 16, А.1.1 — 12 и 13: наборы пересекаются по 12
    await userEvent.click(box('Синт-акт приёмки → Ш.1'))
    expect(rows[2]).not.toHaveTextContent('Не используется')
    await userEvent.click(box('Предписание об устранении → А.1.1'))
    await userEvent.click(box('Отчёт технического надзора → А.1.1'))
    // «Отменить» возвращает сохранённое
    await userEvent.click(cancel)
    expect(box('Синт-акт приёмки → Ш.1')).not.toBeChecked()
    expect(calls).toEqual([])
    await userEvent.click(box('Синт-акт приёмки → Ш.1'))
    await userEvent.click(box('Предписание об устранении → А.1.1'))
    await userEvent.click(box('Отчёт технического надзора → А.1.1'))
    await userEvent.click(save)
    expect(await screen.findByText('Распределение сохранено')).toBeInTheDocument()
    expect(calls).toEqual([
      [
        'PUT /process-model/processes/2.2.1/distribution',
        {
          links: [
            { target: '3.1.1', output_ids: [12, 16] },
            { target: '1.1.1', output_ids: [12, 13] },
          ],
        },
      ],
    ])
    // после сохранения — данные сервера, правок нет
    await waitFor(() =>
      expect(within(matrix).getByRole('button', { name: 'Сохранить' })).toBeDisabled(),
    )
    expect(box('Отчёт технического надзора → А.1.1')).toBeChecked()
    const sent = within(within(card).getByRole('list', { name: 'Выходы' })).getByRole('list', {
      name: 'Получатели «Предписание об устранении»',
    })
    expect(sent).toHaveTextContent('→ А.1.1 — Разработка стратегии')
  })

  it('нет последователей-процессов — блока нет', async () => {
    mockApi(
      flowHandlers('admin', {
        flows: processFlowsFixture().filter((f) => f.id !== 5),
      }),
    )
    const { card } = await openFlows()
    expect(within(card).queryByRole('region', { name: 'Распределение выходов' })).toBeNull()
  })
})

describe('снятие триггера выхода: предупреждение (спринт 43)', () => {
  /** Передача «Предписание об устранении» 2.2.1 → 3.1.1 запускает Ш.1. */
  const withTrigger = () =>
    processFlowsFixture().map((f) => (f.id === 5 ? { ...f, is_trigger: true } : f))
  const WARNING = 'Этот вход запускает процесс Ш.1 «Подбор персонала» — триггер будет снят'

  it('распределение: снятие передачи-триггера — подтверждение перед сохранением', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { flows: withTrigger(), calls }))
    const { card } = await openFlows()
    const matrix = within(card).getByRole('region', { name: 'Распределение выходов' })
    const box = within(matrix).getByRole('checkbox', { name: 'Предписание об устранении → Ш.1' })
    const save = within(matrix).getByRole('button', { name: 'Сохранить' })
    await userEvent.click(box)
    await userEvent.click(save)
    let confirm = await dialog('Снять триггер?')
    expect(confirm).toHaveTextContent(WARNING)
    // «Отмена» — без запроса, правка в таблице остаётся
    await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Снять триггер?' })).toBeNull())
    expect(calls).toEqual([])
    expect(box).not.toBeChecked()

    await userEvent.click(save)
    confirm = await dialog('Снять триггер?')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Распределение сохранено')).toBeInTheDocument()
    expect(calls).toEqual([
      [
        'PUT /process-model/processes/2.2.1/distribution',
        { links: [{ target: '3.1.1', output_ids: [] }] },
      ],
    ])
  })

  it('распределение: триггер не снимается — сохранение без подтверждения', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        flows: withTrigger(),
        outputs: [...processOutputsFixture(), output(16, '2.2.1', 'Синт-акт приёмки')],
        calls,
      }),
    )
    const { card } = await openFlows()
    const matrix = within(card).getByRole('region', { name: 'Распределение выходов' })
    await userEvent.click(within(matrix).getByRole('checkbox', { name: 'Синт-акт приёмки → Ш.1' }))
    await userEvent.click(within(matrix).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Распределение сохранено')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Снять триггер?' })).toBeNull()
    expect(calls).toEqual([
      [
        'PUT /process-model/processes/2.2.1/distribution',
        { links: [{ target: '3.1.1', output_ids: [12, 16] }] },
      ],
    ])
  })

  it('«Передать…»: снятый последователь, которого выход запускает, — строка предупреждения', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { flows: withTrigger(), calls }))
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Передать выход «Предписание об устранении»' }),
    )
    const modal = await dialog('Передать выход · 2.2.1')
    expect(within(modal).queryByText(WARNING)).toBeNull()
    const successor = within(modal).getByRole('checkbox', { name: 'Ш.1 — Подбор персонала' })
    await userEvent.click(successor)
    expect(within(modal).getByText(WARNING)).toHaveAttribute('role', 'status')
    await userEvent.click(successor)
    expect(within(modal).queryByText(WARNING)).toBeNull()
    await userEvent.click(successor)
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Передачи выхода сохранены')).toBeInTheDocument()
    expect(calls).toEqual([
      [
        'PUT /process-model/processes/2.2.1/distribution',
        { links: [{ target: '3.1.1', output_ids: [] }] },
      ],
    ])
  })

  it('удаление выхода, который запускает последователя, — фраза о триггере в подтверждении', async () => {
    mockApi(flowHandlers('admin', { flows: withTrigger() }))
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Удалить выход «Предписание об устранении»' }),
    )
    let confirm = await dialog('Удалить выход?')
    expect(confirm).toHaveTextContent(
      'Выход передаётся 1 получателю — передачи будут удалены. Выход запускает процесс Ш.1 «Подбор персонала» — триггер будет снят',
    )
    await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
    // выход внешней стороне триггером не бывает — фразы нет
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Удалить выход «Отчёт технического надзора»' }),
    )
    confirm = await dialog('Удалить выход?')
    expect(confirm).toHaveTextContent('Выход передаётся 1 получателю — передачи будут удалены')
    expect(confirm).not.toHaveTextContent('триггер')
  })
})

describe('окно передачи (`FlowForm`)', () => {
  it('external party inputs disable browser autocomplete', async () => {
    mockApi(flowHandlers('admin', { flows: [], outputs: [], calls: [] }))
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ От внешней стороны' }))
    const flow = await dialog('Новый вход от внешней стороны · 2.2.1')
    expect(within(flow).getByLabelText('Внешняя сторона')).toHaveAttribute('autocomplete', 'off')
    await userEvent.click(within(flow).getByRole('button', { name: 'Отмена' }))
    await userEvent.click(within(panel).getByRole('button', { name: '+ Выход' }))
    const output = await dialog('Новый выход · 2.2.1')
    expect(within(output).getByLabelText('Внешняя сторона (необязательно)')).toHaveAttribute(
      'autocomplete',
      'off',
    )
  })

  it('новый вход от внешней стороны: «Внешняя сторона» / «Не указан», без выбора процесса', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { flows: [], outputs: [], calls }))
    const { panel } = await openFlows()
    await userEvent.click(within(panel).getByRole('button', { name: '+ От внешней стороны' }))
    let modal = await dialog('Новый вход от внешней стороны · 2.2.1')
    let form = within(modal).getByRole('form', { name: 'Новая связь' })
    expect(within(form).queryByRole('combobox', { name: /^Процесс/ })).toBeNull()
    expect(optionsOf(within(form).getByLabelText('Источник'))).toEqual([
      'Внешняя сторона',
      'Не указан',
    ])
    await userEvent.type(
      within(form).getByLabelText('Что передаётся (необязательно)'),
      'Акт скрытых работ',
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    expect(await within(form).findByText('Укажите внешнюю сторону')).toBeInTheDocument()
    await userEvent.type(within(form).getByLabelText('Внешняя сторона'), 'Синт-Подрядчик')
    await openMore(form)
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Запускает процесс' }))
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByText('Вход добавлен')).toBeInTheDocument()

    await userEvent.click(within(panel).getByRole('button', { name: '+ От внешней стороны' }))
    modal = await dialog('Новый вход от внешней стороны · 2.2.1')
    form = within(modal).getByRole('form', { name: 'Новая связь' })
    await userEvent.selectOptions(within(form).getByLabelText('Источник'), 'none')
    expect(within(form).queryByLabelText('Внешняя сторона')).toBeNull()
    await userEvent.type(
      within(form).getByLabelText('Что передаётся (необязательно)'),
      'Заявка на проверку',
    )
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(calls).toEqual([
        [
          'POST /process-model/flows',
          {
            name: 'Акт скрытых работ',
            source_text: 'Синт-Подрядчик',
            target_number: '2.2.1',
            is_trigger: true,
          },
        ],
        ['POST /process-model/flows', { name: 'Заявка на проверку', target_number: '2.2.1' }],
      ]),
    )
  })

  it('передача между процессами: только примечание, запуск и условия; разрыв — PATCH только примечания', async () => {
    const calls: Call[] = []
    mockApi(flowHandlers('admin', { calls }))
    const { panel } = await openFlows()
    await userEvent.click(
      within(panel).getByRole('button', {
        name: 'Изменить вход «Градостроительный план участка» от Д.1.1 — Поиск земельных участков',
      }),
    )
    let modal = await dialog('Предшественник процесса · 2.2.1')
    let form = within(modal).getByRole('form', { name: 'Правка связи' })
    expect(form).toHaveTextContent('ИсточникД.1.1 — Поиск земельных участков')
    expect(form).toHaveTextContent('Что передаётсяГрадостроительный план участка')
    expect(within(form).queryByRole('combobox')).toBeNull()
    expect(within(form).queryByLabelText('Что передаётся (необязательно)')).toBeNull()
    expect(within(form).queryByRole('button', { name: 'Ещё' })).toBeNull()
    expect(within(form).getByLabelText('Примечание')).toHaveValue(
      'Передаётся после экспертизы участка',
    )
    expect(within(form).getByRole('checkbox', { name: 'Запускает процесс' })).toBeChecked()
    // без изменений — запроса нет
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /^Предшественник процесса/ })).toBeNull(),
    )

    // разрыв: процесса 4.7 нет в перечне — в запрос уходит только примечание
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Изменить вход «Журнал работ» от 4.7' }),
    )
    modal = await dialog('Предшественник процесса · 2.2.1')
    form = within(modal).getByRole('form', { name: 'Правка связи' })
    expect(form).toHaveTextContent('Источник4.7')
    await userEvent.type(within(form).getByLabelText('Примечание'), 'Сверить номер')
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Связь сохранена')).toBeInTheDocument()

    // передача выхода внешней стороне: получатель текстом, название — у выхода
    await userEvent.click(
      within(panel).getByRole('button', {
        name: 'Изменить передачу «Отчёт технического надзора» → Синт-Заказчик',
      }),
    )
    modal = await dialog('Последователь процесса · 2.2.1')
    form = within(modal).getByRole('form', { name: 'Правка связи' })
    expect(form).toHaveTextContent('ВыходОтчёт технического надзора')
    expect(within(form).queryByLabelText('Что передаётся (необязательно)')).toBeNull()
    const recipient = within(form).getByLabelText('Внешний получатель')
    await userEvent.clear(recipient)
    await userEvent.type(recipient, 'Синт-Инвестор')
    await userEvent.click(within(modal).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(calls).toEqual([
        ['PATCH /process-model/flows/4', { note: 'Сверить номер' }],
        ['PATCH /process-model/flows/6', { target_text: 'Синт-Инвестор' }],
      ]),
    )
  })

  it('отметка запуска: у процесса уже есть запускающий вход — подсказка о замене', async () => {
    mockApi(flowHandlers('admin'))
    const HINT = 'У процесса уже есть запускающий вход — он будет заменён'
    const { panel } = await openFlows()
    // вход от внешней стороны: у 2.2.1 запускающий вход уже есть (связь 1)
    await userEvent.click(
      within(panel).getByRole('button', {
        name: 'Изменить вход «Акт скрытых работ» от Синт-Подрядчик',
      }),
    )
    const modal = await dialog('Предшественник процесса · 2.2.1')
    expect(within(modal).getByLabelText('Внешняя сторона')).toHaveValue('Синт-Подрядчик')
    await openMore(modal)
    const mark = within(modal).getByRole('checkbox', { name: 'Запускает процесс' })
    expect(within(modal).queryByText(HINT)).toBeNull()
    await userEvent.click(mark)
    expect(within(modal).getByRole('status')).toHaveTextContent(HINT)
    await userEvent.click(within(modal).getByRole('button', { name: 'Отмена' }))

    // правка самого запускающего входа — подсказки нет
    await userEvent.click(
      within(panel).getByRole('button', {
        name: 'Изменить вход «Градостроительный план участка» от Д.1.1 — Поиск земельных участков',
      }),
    )
    const own = await dialog('Предшественник процесса · 2.2.1')
    expect(within(own).getByRole('checkbox', { name: 'Запускает процесс' })).toBeChecked()
    expect(within(own).queryByText(HINT)).toBeNull()
  })

  it('удаление входа от внешней стороны — с подтверждением; 409 при создании — под названием', async () => {
    const calls: Call[] = []
    mockApi(
      flowHandlers('admin', {
        calls,
        extra: {
          'POST /process-model/flows': () => problem(409, 'Такая связь уже есть'),
        },
      }),
    )
    const { panel } = await openFlows()
    const remove = () =>
      userEvent.click(
        within(panel).getByRole('button', {
          name: 'Удалить вход «Акт скрытых работ» от Синт-Подрядчик',
        }),
      )
    await remove()
    let confirm = await dialog('Удалить связь?')
    expect(confirm).toHaveTextContent('«Акт скрытых работ от Синт-Подрядчик»')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
    expect(calls).toEqual([])
    await remove()
    confirm = await dialog('Удалить связь?')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await screen.findByText('Связь удалена')).toBeInTheDocument()
    expect(calls).toEqual([['DELETE /process-model/flows/2', null]])
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'Входы · 3' })).toBeInTheDocument(),
    )

    await userEvent.click(within(panel).getByRole('button', { name: '+ От внешней стороны' }))
    const modal = await dialog('Новый вход от внешней стороны · 2.2.1')
    const name = within(modal).getByLabelText('Что передаётся (необязательно)')
    await userEvent.type(within(modal).getByLabelText('Внешняя сторона'), 'Синт-Банк')
    await userEvent.type(name, 'Заявка на проверку')
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(name).toHaveAccessibleDescription('Такая связь уже есть'))
  })

  it('поле «Запуск процесса»: вход без названия подписан кодом и названием источника', async () => {
    mockApi(
      flowHandlers('admin', {
        flows: [
          ...processFlowsFixture(),
          flow(8, '', { source_number: '3.1.1', target_number: '2.2.1' }),
        ],
        extra: { 'GET /processes/tree': () => json(treeWithTrigger(null)) },
      }),
    )
    renderApp(TN)
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    const select = within(card).getByLabelText('Запуск процесса')
    await waitFor(() => expect(optionsOf(select)).toContain('Ш.1 — Подбор персонала'))
  })
})

describe('форма правки процесса: «Запуск процесса»', () => {
  const RECEIPTS = [
    TRIGGER_TEXT,
    'Получение «Акт скрытых работ» от Синт-Подрядчик',
    'Получение «Заявка на проверку»',
    'Получение «Журнал работ» от 4.7 (нет в перечне)',
  ]

  async function openEdit(tree: ProcessNode[], sent: unknown[]) {
    mockApi(
      flowHandlers('admin', {
        extra: {
          'GET /processes/tree': () => json(tree),
          'PATCH /processes/2.2.1': (init?: RequestInit) => {
            sent.push(JSON.parse(String(init?.body)))
            return json(flatten(tree).find((p) => p.number === '2.2.1'))
          },
        },
      }),
    )
    renderApp(TN)
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    const form = within(card).getByRole('form', { name: 'Правка процесса' })
    const select = within(form).getByLabelText('Запуск процесса')
    // входы процесса подгружаются: событие и четыре входа 2.2.1 (выходы и чужие связи — нет)
    await waitFor(() => expect(optionsOf(select)).toEqual(['Событие (текст)', ...RECEIPTS]))
    return { card, form, select }
  }

  it('выбор входа: текст становится уточнением, в PATCH — trigger_flow_id; без смены ключа нет', async () => {
    const sent: unknown[] = []
    const { form, select } = await openEdit(treeWithTrigger(null), sent)
    expect(select).toHaveValue('')
    expect(within(form).getByLabelText('Триггер')).toBeInTheDocument()
    // «Сохранить» — в подвале карточки (ADR-40)
    const saveButton = screen.getByRole('button', { name: 'Сохранить' })
    expect(saveButton).toBeDisabled()

    await userEvent.selectOptions(select, RECEIPTS[1])
    expect(within(form).queryByLabelText('Триггер')).toBeNull()
    const clarification = within(form).getByLabelText('Уточнение триггера')
    expect(clarification).toHaveValue('Поступление заявки в работу по регламенту процесса')
    await userEvent.click(saveButton)
    await waitFor(() => expect(sent).toEqual([{ trigger_flow_id: 2 }]))
  })

  it('смена входа и очистка: другой id и null; правка только текста — без trigger_flow_id', async () => {
    const sent: unknown[] = []
    const { card, select } = await openEdit(treeWithTrigger(), sent)
    const edit = () => within(card).getByRole('form', { name: 'Правка процесса' })
    const saveButton = () => within(card).getByRole('button', { name: 'Сохранить' })
    const save = () => userEvent.click(saveButton())
    // после сохранения режим правки остаётся (ADR-40): форма — от ответа сервера, без изменений
    const reopen = async () => {
      await waitFor(() => expect(saveButton()).toBeDisabled())
      return within(edit()).getByLabelText('Запуск процесса')
    }
    // текущий запускающий вход выбран
    expect(select).toHaveValue('1')
    expect(within(edit()).getByLabelText('Уточнение триггера')).toBeInTheDocument()

    await userEvent.selectOptions(select, RECEIPTS[2])
    await save()
    await waitFor(() => expect(sent).toEqual([{ trigger_flow_id: 3 }]))

    await userEvent.selectOptions(await reopen(), 'Событие (текст)')
    expect(within(edit()).getByLabelText('Триггер')).toBeInTheDocument()
    await save()
    await waitFor(() => expect(sent).toEqual([{ trigger_flow_id: 3 }, { trigger_flow_id: null }]))

    await reopen()
    await userEvent.clear(within(edit()).getByLabelText('Уточнение триггера'))
    await userEvent.type(within(edit()).getByLabelText('Уточнение триггера'), 'по графику')
    await save()
    await waitFor(() => expect(sent.at(-1)).toEqual({ trigger: 'по графику' }))
  })
})
