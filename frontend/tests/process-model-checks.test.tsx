import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ControlPoint, Flow, Output, ProcessPoint } from '../src/api/processModel'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { CHECK_LABELS, modelChecks, type CheckItem } from '../src/features/process-model/checks'
import { buildModelGraph } from '../src/features/process-model/graph'
import { modelNode, syntheticModel } from './fixtures/processModel'
import { flow, output, toTree } from './fixtures/processes'
import { json, mockApi, testUser } from './helpers'

/**
 * «Проверка модели» (спринт 40, ADR-30): замечания и сведения по данным контура, панель и переход
 * к процессу. Данные синтетические — «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

/**
 * Модель с каждым видом замечаний: 1.2 — без связей и владельца, 2.3.2 — без связей (у 2.3 они
 * есть) и владельца, у 3.1 нет связей во всей ветке (3.1.1 и 3.1.2 отдельно не перечисляются),
 * у 3.2 — должность владельца без текста; неиспользуемые выходы у 1.2 (не связан), 2.1 (узел) и
 * удалённого 4.9 (`checksOutputs`), вход 3.2 без источника;
 * связь 2.2 → 4.7 и точка у 4.9 — «разрывы»; узлы схемы 2.1 → 2.2 → 2.3.1 → 2.3 → 2.1 и
 * 2.3.1 → 2.2 — один цикл, обратные рёбра ранжирования — 2.3 → 2.1 и 2.3.1 → 2.2.
 */
function checksTree() {
  return toTree([
    modelNode('1', 'Процессы управления и развития'),
    modelNode('1.1', 'Синт-Стратегия', { map_code: 'А.1' }),
    modelNode('1.2', 'Синт-Риски', { map_code: 'А.2', owner: null }),
    modelNode('2', 'Основные бизнес-процессы'),
    modelNode('2.1', 'Синт-Поиск участка', { map_code: 'Д.1' }),
    modelNode('2.2', 'Синт-Концепция', { map_code: 'Д.2' }),
    modelNode('2.3', 'Синт-Проектирование', { map_code: 'Д.3' }),
    modelNode('2.3.1', 'Синт-Эскиз', { map_code: 'Д.3.1' }),
    modelNode('2.3.2', 'Синт-Рабочая документация', { map_code: 'Д.3.2', owner: '  ' }),
    modelNode('3', 'Обеспечивающие бизнес-процессы'),
    modelNode('3.1', 'Синт-Персонал', { map_code: 'Ш.1' }),
    modelNode('3.1.1', 'Синт-Подбор', { map_code: 'Ш.1.1' }),
    modelNode('3.1.2', 'Синт-Обучение', { map_code: 'Ш.1.2' }),
    modelNode('3.2', 'Синт-ИТ', { map_code: 'Ш.2', owner: null, owner_key: 'Синт-деп||синт-ит' }),
  ])
}

function checksFlows(): Flow[] {
  const link = (
    id: number,
    source: string | null,
    target: string | null,
    extra: Partial<Flow> = {},
  ) => flow(id, `Синт-выход ${id}`, { source_number: source, target_number: target, ...extra })
  return [
    link(1, '2.1', '2.2'),
    link(2, '2.2', '2.3.1'),
    link(3, '2.3', '2.1'),
    link(4, '2.3.1', '2.2'),
    link(5, '1.1', null),
    link(6, null, '3.2'),
    link(7, '2.2', '4.7', { target_missing: true }),
    link(8, '2.3.1', '2.3'),
    link(9, '3.2', '1.1'),
    // выход 2.1 передан только внешней стороне — используется
    flow(10, 'Синт-выход 10', {
      source_number: '2.1',
      target_text: 'Синт-Заказчик',
      output_id: 43,
    }),
  ].map((f) => (f.id === 7 ? { ...f, output_id: 44 } : f))
}

/**
 * Выходы (спринт 43): без передач — у 1.2 (не связан), у 2.1 (узел) и у удалённого процесса 4.9;
 * выход 2.1, переданный только внешней стороне, и выход 2.2, переданный номеру вне перечня (4.7),
 * используются.
 */
function checksOutputs(): Output[] {
  return [
    output(41, '1.2', 'Синт-акт риска'),
    output(42, '2.1', 'Синт-акт участка'),
    output(43, '2.1', 'Синт-выход 10'),
    output(44, '2.2', 'Синт-выход 7'),
    output(45, '4.9', 'Синт-акт сироты'),
  ]
}

function checksPoints(): { points: ControlPoint[]; links: ProcessPoint[] } {
  const link = (id: number, number: string, missing = false): ProcessPoint => ({
    id,
    process_number: number,
    control_point_id: 1,
    responsible_key: null,
    responsible: null,
    responsible_text: null,
    note: null,
    sort: 0,
    process_missing: missing,
  })
  return {
    points: [{ id: 1, name: 'Синт-Веха', kind: 'milestone', description: null, sort: 1, uses: 2 }],
    links: [link(1, '2.1'), link(2, '4.9', true)],
  }
}

const rows = (items: CheckItem[]) => items.map((i) => [i.number ?? i.code, i.text])

describe('modelChecks', () => {
  it('связь без названия (ADR-31): в замечаниях — «Без названия»', () => {
    const noName = (id: number, extra: Partial<Flow>) => flow(id, '', extra)
    const checks = modelChecks({
      tree: checksTree(),
      flows: [
        noName(1, { source_number: '2.1', target_number: null }),
        noName(2, { source_number: null, target_number: '2.2' }),
        noName(3, { source_number: '2.1', target_number: '4.7', target_missing: true }),
      ],
      outputs: [],
      points: [],
      links: [],
    })
    const texts = [...checks.warnings, ...checks.info].flatMap((g) => g.items.map((i) => i.text))
    // «Выход без получателя» (`no-target`) заменён «Неиспользуемыми выходами» (спринт 43)
    expect(texts).not.toContain('Выход «Без названия» — получатель не указан')
    expect(texts).toContain('Вход «Без названия» — источник не указан')
    expect(texts).toContain('Связь «Без названия» у удалённого процесса 4.7')
  })

  it('каждый вид замечаний и сведений — на тестовой модели, без повторов', () => {
    const checks = modelChecks({
      tree: checksTree(),
      flows: checksFlows(),
      outputs: checksOutputs(),
      ...checksPoints(),
    })
    const group = (kind: keyof typeof CHECK_LABELS) =>
      [...checks.warnings, ...checks.info].find((g) => g.kind === kind)?.items ?? []
    expect(checks.warnings.map((g) => g.label)).toEqual([
      'Неиспользуемые выходы',
      'Вход без источника',
      'Процесс без связей',
      'Процесс без владельца',
      'Разрыв',
    ])
    expect(checks.info.map((g) => g.label)).toEqual(['Обратная связь', 'Цикл'])
    // одна строка на выход без передач; выход удалённого процесса — без перехода и вкладки;
    // переданные внешней стороне и номеру вне перечня — используются
    expect(group('unused-output').map((i) => [i.number, i.code, i.text, i.tab])).toEqual([
      ['1.2', 'А.2', 'Выход «Синт-акт риска» — не используется', 'flows'],
      ['2.1', 'Д.1', 'Выход «Синт-акт участка» — не используется', 'flows'],
      [null, '4.9', 'Выход «Синт-акт сироты» у удалённого процесса 4.9', undefined],
    ])
    expect(rows(group('no-source'))).toEqual([['3.2', 'Вход «Синт-выход 6» — источник не указан']])
    // верхний процесс ветки без связей; подпроцессы 3.1 отдельно не перечисляются
    expect(group('isolated').map((i) => i.number)).toEqual(['1.2', '2.3.2', '3.1'])
    expect(group('isolated').find((i) => i.number === '3.1')?.text).toBe(
      'Нет связей ни у процесса, ни у подпроцессов',
    )
    // без должности и без текста; должность без текста — владелец есть; типы не проверяются
    expect(group('no-owner').map((i) => i.number)).toEqual(['1.2', '2.3.2'])
    // «разрывы» — без перехода, с номером удалённого процесса
    expect(group('broken').map((i) => [i.number, i.code, i.text])).toEqual([
      [null, '4.7', 'Связь «Синт-выход 7» у удалённого процесса 4.7'],
      [null, '4.9', 'Контрольная точка «Синт-Веха» у удалённого процесса 4.9'],
    ])
    // обратные рёбра шага 1 раскладки — у источника, по номеру
    expect(rows(group('back-edge'))).toEqual([
      ['2.3', 'Обратная связь Д.3 → Д.1'],
      ['2.3.1', 'Обратная связь Д.3.1 → Д.2'],
    ])
    // узлы схемы без подъёма: подпроцесс 2.3.1 — свой узел цикла
    expect(rows(group('cycle'))).toEqual([
      ['2.1', 'Замкнутый путь по связям: Д.1, Д.2, Д.3, Д.3.1'],
    ])
    // строка с процессом — код и название для перехода
    expect(group('no-owner')[1]).toMatchObject({
      code: 'Д.3.2',
      title: 'Синт-Рабочая документация',
    })
    const keys = [...checks.warnings, ...checks.info].flatMap((g) => g.items.map((i) => i.key))
    expect(new Set(keys).size).toBe(keys.length)
    expect(checks.total).toBe(keys.length)
  })

  it('цепочка без обратных связей, связи у всех, владельцы указаны — замечаний нет', () => {
    const tree = toTree([
      modelNode('2', 'Основные бизнес-процессы'),
      modelNode('2.1', 'Синт-один'),
      modelNode('2.2', 'Синт-два'),
    ])
    const flows = [flow(1, 'Синт-выход', { source_number: '2.1', target_number: '2.2' })]
    expect(modelChecks({ tree, flows, outputs: [], points: [], links: [] })).toEqual({
      warnings: [],
      info: [],
      total: 0,
    })
  })

  it('цикл и обратная связь — по узлам схемы: подпроцесс — свой узел, без подъёма к родителю', () => {
    const tree = toTree([
      modelNode('2', 'Основные бизнес-процессы'),
      modelNode('2.1', 'Синт-один', { map_code: 'Д.1' }),
      modelNode('2.3', 'Синт-три', { map_code: 'Д.3' }),
      modelNode('2.3.1', 'Синт-три-один', { map_code: 'Д.3.1' }),
      modelNode('2.3.2', 'Синт-три-два', { map_code: 'Д.3.2' }),
    ])
    const at = (id: number, source: string, target: string) =>
      flow(id, `Синт-выход ${id}`, { source_number: source, target_number: target })
    const info = (flows: Flow[], kind: 'cycle' | 'back-edge') =>
      rows(
        modelChecks({ tree, flows, outputs: [], points: [], links: [] }).info.find(
          (g) => g.kind === kind,
        )?.items ?? [],
      )
    // 2.1 → 2.3 и 2.3.1 → 2.1: на схеме 2.3.1 и 2.3 — разные узлы, замкнутого пути нет
    expect(info([at(1, '2.1', '2.3'), at(2, '2.3.1', '2.1')], 'cycle')).toEqual([])
    expect(info([at(1, '2.1', '2.3'), at(2, '2.3.1', '2.1')], 'back-edge')).toEqual([])
    // путь между подпроцессами одного процесса (2.3.1 ⇄ 2.3.2) — цикл узлов схемы
    expect(
      info([at(1, '2.3.1', '2.3.2'), at(2, '2.3.2', '2.3.1'), at(3, '2.1', '2.3')], 'cycle'),
    ).toEqual([['2.3.1', 'Замкнутый путь по связям: Д.3.1, Д.3.2']])
    // обратная связь — ребро, которое ранжирование схемы считает обратным, независимо от номеров
    expect(
      info([at(1, '2.3.1', '2.3.2'), at(2, '2.3.2', '2.3.1'), at(3, '2.1', '2.3')], 'back-edge'),
    ).toEqual([['2.3.2', 'Обратная связь Д.3.2 → Д.3.1']])
    // «справа налево по номеру» без цикла — не обратная связь: 2.3 → 2.1 — обычная стрелка
    expect(info([at(1, '2.3', '2.1')], 'back-edge')).toEqual([])
  })

  it('обратная связь — рёбра `back` графа схемы; несколько связей пары — одной строкой со счётчиком', () => {
    const flows = [
      ...checksFlows(),
      flow(11, 'Синт-выход 11', { source_number: '2.3', target_number: '2.1' }),
    ]
    const tree = checksTree()
    const graph = buildModelGraph(tree, flows)
    const back = graph.edges.filter((e) => e.back)
    const checks = modelChecks({ tree, flows, outputs: [], points: [], links: [] })
    const items = checks.info.find((g) => g.kind === 'back-edge')?.items ?? []
    expect(items.map((i) => i.key)).toEqual(back.map((e) => `back-edge:${e.id}`))
    expect(rows(items)).toEqual([
      ['2.3', 'Обратная связь Д.3 → Д.1 · связей: 2'],
      ['2.3.1', 'Обратная связь Д.3.1 → Д.2'],
    ])
  })

  it('большая модель: компонента цикла — одной строкой, коды — не больше восьми', () => {
    const model = syntheticModel(300, 1000)
    const checks = modelChecks({
      tree: model.tree,
      flows: model.flows,
      outputs: [],
      points: [],
      links: [],
    })
    const cycles = checks.info.find((g) => g.kind === 'cycle')?.items ?? []
    expect(cycles.length).toBeGreaterThan(0)
    for (const item of cycles) {
      const codes = item.text.replace(/^Замкнутый путь по связям: /, '').split(' и ещё ')[0]
      expect(codes.split(', ').length).toBeLessThanOrEqual(8)
    }
    const keys = [...checks.warnings, ...checks.info].flatMap((g) => g.items.map((i) => i.key))
    expect(new Set(keys).size).toBe(keys.length)
  })
})

// ---------- панель и переход ----------

const PATH = '/developer/process-model'

function api() {
  const { points, links } = checksPoints()
  return mockApi({
    'GET /auth/me': () => json(testUser('viewer')),
    'GET /processes/tree': () => json(checksTree()),
    'GET /process-model': () =>
      json({
        flows: checksFlows(),
        outputs: checksOutputs(),
        control_points: points,
        process_points: links,
        conditions: [],
        process_conditions: [],
        scenarios: [],
      }),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
  })
}

/** Адрес страницы в MemoryRouter: запоминается после отрисовки. */
const where = { href: '' }
function Where() {
  const loc = useLocation()
  useEffect(() => {
    where.href = `${loc.pathname}${loc.search}`
  })
  return null
}

async function open(path = PATH) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <Where />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: /^Процесс 2\.1 «Синт-Поиск участка»/ })
}

/** Тексты процессов, связей и точек: в адрес и хранилища не попадают. */
const TEXTS = [
  'Синт-выход',
  'Синт-акт',
  'Синт-Веха',
  'Синт-Рабочая',
  'Синт-Риски',
  'Синт-Заказчик',
  'Синт-Эскиз',
]

function expectClean(logged: string[]) {
  const stores = [window.localStorage, window.sessionStorage]
    .map((s) =>
      Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) ?? '')}`),
    )
    .flat()
    .join('\n')
  for (const text of TEXTS) {
    expect(decodeURIComponent(where.href), text).not.toContain(text)
    expect(stores, text).not.toContain(text)
    for (const line of logged) expect(line, text).not.toContain(text)
  }
}

describe('панель «Проверка модели»', () => {
  it('гость: группы с числами, строка ведёт к узлу схемы или к строке списка «Не связаны»', async () => {
    const logged: string[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      })
    api()
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Проверка модели' }))
    const side = await screen.findByRole('complementary', { name: 'Проверка модели' })
    // фокус — на заголовке панели
    expect(within(side).getByRole('heading', { name: 'Проверка модели' })).toHaveFocus()
    const warnings = within(side).getByRole('region', { name: 'Замечания' })
    expect(warnings).toHaveTextContent('Замечания · 11')
    expect(within(side).getByRole('region', { name: 'Сведения' })).toHaveTextContent('Сведения · 3')
    const isolated = within(warnings).getByRole('region', { name: 'Процесс без связей' })
    expect(within(isolated).getByRole('heading', { name: 'Процесс без связей · 3' })).toBeVisible()
    // «разрыв» — без перехода
    const broken = within(warnings).getByRole('region', { name: 'Разрыв' })
    expect(within(broken).queryAllByRole('button')).toHaveLength(0)
    expect(broken).toHaveTextContent('Связь «Синт-выход 7» у удалённого процесса 4.7')
    expectClean(logged)

    // 2.3.2 — без связей: выбрана его строка в списке «Не связаны», открыта его панель
    const owner = within(warnings).getByRole('region', { name: 'Процесс без владельца' })
    await userEvent.click(within(owner).getByRole('button', { name: /Синт-Рабочая документация/ }))
    const node = await screen.findByRole('complementary', { name: 'Процесс 2.3.2' })
    expect(within(node).getByRole('heading', { name: 'Синт-Рабочая документация' })).toHaveFocus()
    expect(screen.queryByRole('navigation', { name: 'Уровень схемы' })).toBeNull()
    await waitFor(() => expect(where.href).toBe(`${PATH}?sel=2.3.2`))
    const list = screen.getByRole('region', { name: 'Не связаны' })
    expect(within(list).getByRole('button', { name: /Синт-Рабочая документация/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(document.querySelector('g[data-process="2.3.2"]')).toBeNull()

    // панель закрыта — снова «Проверка модели»; обратная связь из подпроцесса 2.3.1 — его узел
    await userEvent.click(within(node).getByRole('button', { name: 'Закрыть панель' }))
    const again = await screen.findByRole('complementary', { name: 'Проверка модели' })
    const back = within(again).getByRole('region', { name: 'Обратная связь' })
    await userEvent.click(within(back).getByRole('button', { name: /Д\.3\.1 → Д\.2/ }))
    await screen.findByRole('complementary', { name: 'Процесс 2.3.1' })
    await waitFor(() => expect(where.href).toBe(`${PATH}?sel=2.3.1`))
    expect(document.querySelector('g[data-process="2.3.1"][data-selected]')).not.toBeNull()
    expectClean(logged)
  })

  it('замечаний нет — «Замечаний нет»; закрытие возвращает фокус на кнопку', async () => {
    mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /processes/tree': () =>
        json(
          toTree([
            modelNode('2', 'Основные бизнес-процессы'),
            modelNode('2.1', 'Синт-Поиск участка'),
            modelNode('2.2', 'Синт-два'),
          ]),
        ),
      'GET /process-model': () =>
        json({
          flows: [flow(1, 'Синт-выход', { source_number: '2.1', target_number: '2.2' })],
          control_points: [],
          process_points: [],
          conditions: [],
          process_conditions: [],
          scenarios: [],
        }),
      'GET /me/ui-preferences?prefix=table:': () => json([]),
    })
    await open()
    const button = screen.getByRole('button', { name: 'Проверка модели' })
    await userEvent.click(button)
    const side = await screen.findByRole('complementary', { name: 'Проверка модели' })
    expect(within(side).getByRole('status')).toHaveTextContent('Замечаний нет')
    expect(within(side).queryByRole('region')).toBeNull()
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    expect(screen.queryByRole('complementary', { name: 'Проверка модели' })).toBeNull()
    expect(button).toHaveFocus()
  })

  it('панель точек и сценария закрывают проверку, и наоборот', async () => {
    api()
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Проверка модели' }))
    await screen.findByRole('complementary', { name: 'Проверка модели' })
    await userEvent.click(screen.getByRole('button', { name: 'Панель точек' }))
    await screen.findByRole('complementary', { name: 'Контрольные точки' })
    expect(screen.queryByRole('complementary', { name: 'Проверка модели' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Проверка модели' }))
    await screen.findByRole('complementary', { name: 'Проверка модели' })
    expect(screen.queryByRole('complementary', { name: 'Контрольные точки' })).toBeNull()
  })
})
