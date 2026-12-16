import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Flow, Output } from '../src/api/processModel'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import type { ChartTheme } from '../src/features/orgchart/theme'
import { highlightText, legendSamples } from '../src/features/process-model/captions'
import { buildModelGraph, outputItems } from '../src/features/process-model/graph'
import {
  highlightOf,
  unlinkedHighlight,
  unusedNumbers,
} from '../src/features/process-model/highlight'
import { buildModelLayout, markerWidth, MODEL } from '../src/features/process-model/layout'
import { ModelContent } from '../src/features/process-model/ModelSvg'
import { flowsAppendix } from '../src/features/process-model/pdf/appendix'
import { conditionLookup } from '../src/features/process-model/conditions'
import { modelNode, pointsFixture } from './fixtures/processModel'
import { flow, output, toTree } from './fixtures/processes'
import { json, mockApi, processCardName, testUser, type TestRole } from './helpers'

/**
 * Выходы процесса на схеме процессной модели (спринт 43, ADR-33): `outputs` и `unusedOutputs`
 * узла, маркер «⚠ N», пометка «не используется» во «Входах и выходах» узла, подсветка
 * «Неиспользуемые выходы», раздел «Выходы» панели узла, список «Не связаны» и приложение PDF.
 * Данные синтетические — «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

/** 2.1 → 2.2 → 2.3 связаны; 2.4 и 3.1 — без связей. */
function tree() {
  return toTree([
    modelNode('2', 'Основные бизнес-процессы'),
    modelNode('2.1', 'Синт-Поиск участка', { map_code: 'Д.1' }),
    modelNode('2.2', 'Синт-Концепция', { map_code: 'Д.2' }),
    modelNode('2.3', 'Синт-Проектирование', { map_code: 'Д.3' }),
    modelNode('2.4', 'Синт-Смета', { map_code: 'Д.4' }),
    modelNode('3', 'Обеспечивающие бизнес-процессы'),
    modelNode('3.1', 'Синт-Персонал', { map_code: 'Ш.1' }),
  ])
}

/**
 * Передачи: выход 11 — процессу 2.2, выход 12 — только внешней стороне, выход 13 — номеру вне
 * перечня (4.7); связь 2.2 → 2.3 без названия (без выхода).
 */
function flows(): Flow[] {
  return [
    flow(1, 'Синт-план участка', { output_id: 11, source_number: '2.1', target_number: '2.2' }),
    flow(2, 'Синт-отчёт', { output_id: 12, source_number: '2.1', target_text: 'Синт-Заказчик' }),
    flow(3, 'Синт-журнал', {
      output_id: 13,
      source_number: '2.2',
      target_number: '4.7',
      target_missing: true,
    }),
    flow(4, '', { source_number: '2.2', target_number: '2.3' }),
  ]
}

/** Выходы: у 2.1 — два используемых и два без передач (порядок — `sort`), у 2.4 (не связан) и у удалённого 4.9 — без передач. */
function outputs(): Output[] {
  return [
    output(14, '2.1', 'Синт-акт сверки', 4),
    output(11, '2.1', 'Синт-план участка', 1),
    output(12, '2.1', 'Синт-отчёт', 2),
    output(15, '2.1', 'Синт-акт приёмки', 3),
    output(13, '2.2', 'Синт-журнал', 1),
    output(16, '2.4', 'Синт-смета объекта', 1),
    output(17, '4.9', 'Синт-акт сироты', 1),
  ]
}

const graphOf = (list: Output[] = outputs(), links: Flow[] = flows()) =>
  buildModelGraph(tree(), links, { outputs: list })

const nodeOf = (graph: ReturnType<typeof buildModelGraph>, number: string) => {
  const found = graph.nodes.find((n) => n.number === number)
  if (!found) throw new Error(`нет узла ${number}`)
  return found
}

describe('граф: выходы узла', () => {
  it('выходы — по `sort`, признак «используется»: передача внешней стороне и номеру вне перечня — используется', () => {
    const graph = graphOf()
    expect(nodeOf(graph, '2.1').outputs).toEqual([
      { id: 11, name: 'Синт-план участка', used: true },
      // передан только внешней стороне
      { id: 12, name: 'Синт-отчёт', used: true },
      { id: 15, name: 'Синт-акт приёмки', used: false },
      { id: 14, name: 'Синт-акт сверки', used: false },
    ])
    expect(nodeOf(graph, '2.1').unusedOutputs).toBe(2)
    // передан номеру вне перечня
    expect(nodeOf(graph, '2.2').outputs).toEqual([{ id: 13, name: 'Синт-журнал', used: true }])
    expect(nodeOf(graph, '2.2').unusedOutputs).toBe(0)
    // без выходов
    expect(nodeOf(graph, '2.3').outputs).toEqual([])
    expect(nodeOf(graph, '2.3').unusedOutputs).toBe(0)
    // исходящие связи — с id выхода
    expect(nodeOf(graph, '2.1').outgoing.map((f) => [f.flowId, f.outputId])).toEqual([
      [1, 11],
      [2, 12],
    ])
  })

  it('выходы процессов без связей в граф не входят — они у строк «Не связаны»; порядок данных не влияет', () => {
    const graph = graphOf()
    expect(graph.unlinked.map((p) => p.number)).toEqual(['2.4', '3.1'])
    const byNumber = outputItems(outputs(), flows())
    expect(byNumber.get('2.4')).toEqual([{ id: 16, name: 'Синт-смета объекта', used: false }])
    expect(byNumber.get('4.9')).toEqual([{ id: 17, name: 'Синт-акт сироты', used: false }])
    expect(
      buildModelGraph([...tree()].reverse(), [...flows()].reverse(), {
        outputs: [...outputs()].reverse(),
      }),
    ).toEqual(graph)
    // без выходов — пустые списки и 0
    for (const n of buildModelGraph(tree(), flows()).nodes) {
      expect(n.outputs).toEqual([])
      expect(n.unusedOutputs).toBe(0)
    }
  })
})

describe('раскладка: маркер «⚠ N» и «не используется»', () => {
  it('маркер — у правого края строки кода, точки — левее; координаты узлов и стрелок не меняет', () => {
    const graph = buildModelGraph(tree(), flows(), {
      outputs: outputs(),
      points: {
        dictionary: pointsFixture(),
        links: [
          {
            id: 1,
            process_number: '2.1',
            control_point_id: 1,
            responsible_key: null,
            responsible: null,
            responsible_text: null,
            note: null,
            sort: 0,
            process_missing: false,
          },
        ],
      },
    })
    const layout = buildModelLayout(graph, { fields: new Set(['points']) })
    const n = layout.nodes.find((x) => x.number === '2.1')
    if (!n?.unused) throw new Error('нет маркера')
    expect(n.unused.count).toBe(2)
    // у правого края строки кода: треугольник и число
    expect(n.unused.x + markerWidth(2, true)).toBeCloseTo(n.x + MODEL.colW - MODEL.padX)
    expect(n.markers).toHaveLength(1)
    expect(n.markers[0].x).toBeLessThan(n.unused.x)
    expect(n.markers[0].y).toBe(n.unused.y)
    expect(layout.nodes.find((x) => x.number === '2.2')?.unused).toBeNull()
    // маркер виден без переключателя «Контрольные точки»
    const plain = buildModelLayout(graph)
    expect(plain.nodes.find((x) => x.number === '2.1')?.unused?.count).toBe(2)
    // без выходов — те же узлы и стрелки
    const bare = buildModelLayout(buildModelGraph(tree(), flows()))
    const box = (l: typeof plain) =>
      l.nodes.map(({ number, x, y, w, h }) => ({ number, x, y, w, h }))
    expect(box(plain)).toEqual(box(bare))
    expect(plain.edges).toEqual(bare.edges)
  })

  it('«Входы и выходы» узла: выходы без передач — блоком «Не используется» после «Выходов»', () => {
    const lines = (layout: ReturnType<typeof buildModelLayout>, number: string) =>
      layout.nodes
        .find((n) => n.number === number)
        ?.lines.filter((l) => ['section', 'io', 'blank', 'unused', 'more'].includes(l.kind))
        .map((l) => `${l.kind}${l.bold ? '*' : ''}|${l.text}`)
    const layout = buildModelLayout(graphOf(), { fields: new Set(['expanded', 'io']) })
    expect(lines(layout, '2.1')).toEqual([
      'section*|Входы: —',
      'section*|ВЫХОДЫ · 1',
      // передача внешней стороне — только с переключателем «Внешние стороны»
      'io|→ Синт-план участка',
      'unused*|Не используются',
      'unused|Синт-акт приёмки',
      'unused|Синт-акт сверки',
    ])
    // все выходы 2.2 используются — блока нет
    expect(lines(layout, '2.2')).toEqual([
      'section*|ВХОДЫ · 1',
      'io|← Синт-план участка',
      'section*|ВЫХОДЫ · 1',
      'io|→ Синт-журнал',
      // передача без названия процессу — не строка «Без названия», а счётчик
      'blank|Связи без содержания: 1',
    ])
    // один выход — «Не используется»; больше трёх — «ещё K»
    const many = [1, 2, 3, 4, 5].map((i) => output(20 + i, '2.1', `Синт-акт ${i}`, 10 + i))
    const more = buildModelLayout(graphOf([...outputs(), ...many]), {
      fields: new Set(['expanded', 'io']),
    })
    expect(lines(more, '2.1')?.slice(-5)).toEqual([
      'unused*|Не используются',
      'unused|Синт-акт приёмки',
      'unused|Синт-акт сверки',
      'unused|Синт-акт 1',
      'more|ещё 4',
    ])
    const one = buildModelLayout(graphOf([output(15, '2.1', 'Синт-акт приёмки')]), {
      fields: new Set(['expanded', 'io']),
    })
    expect(lines(one, '2.1')?.slice(-2)).toEqual([
      'unused*|Не используется',
      'unused|Синт-акт приёмки',
    ])
    // без переключателя «Входы и выходы» названий выходов в узле нет
    const plain = buildModelLayout(graphOf())
    expect(plain.nodes.flatMap((n) => n.lines.map((l) => l.text)).join('\n')).not.toContain(
      'Синт-акт',
    )
  })

  it('«Выходы» узла — выходы справочника по одному: пересекающиеся наборы последователей дают «X, Y, Z»', () => {
    // 2.1 → 2.2 получает X и Y, 2.1 → 2.3 — Y и Z; порядок передач — не как у выходов
    const own = [
      output(31, '2.1', 'Синт-выход X', 1),
      output(32, '2.1', 'Синт-выход Y', 2),
      output(33, '2.1', 'Синт-выход Z', 3),
    ]
    const links = [
      flow(1, 'Синт-выход Y', { output_id: 32, source_number: '2.1', target_number: '2.2' }),
      flow(2, 'Синт-выход X', { output_id: 31, source_number: '2.1', target_number: '2.2' }),
      flow(3, 'Синт-выход Z', { output_id: 33, source_number: '2.1', target_number: '2.3' }),
      flow(4, 'Синт-выход Y', { output_id: 32, source_number: '2.1', target_number: '2.3' }),
      // связь без названия процессу — не строка, а счётчик «Связи без содержания»
      flow(5, '', { source_number: '2.1', target_number: '2.4' }),
    ]
    const layout = buildModelLayout(graphOf(own, links), { fields: new Set(['expanded', 'io']) })
    const lines = layout.nodes.find((n) => n.number === '2.1')?.lines ?? []
    expect(lines.filter((l) => l.kind === 'io').map((l) => l.text)).toEqual([
      '→ Синт-выход X',
      '→ Синт-выход Y',
      '→ Синт-выход Z',
    ])
    expect(lines.filter((l) => l.kind === 'blank').map((l) => l.text)).toEqual([
      'Связи без содержания: 1',
    ])
    // у получателя «Входы» — по передачам
    const inputs = layout.nodes
      .find((n) => n.number === '2.3')
      ?.lines.filter((l) => l.kind === 'io')
      .map((l) => l.text)
    expect(inputs).toEqual(['← Синт-выход Z', '← Синт-выход Y'])
  })

  it('легенда: образец маркера — только когда маркер есть на схеме', () => {
    const kinds = (list: Output[]) =>
      legendSamples(buildModelLayout(graphOf(list))).map((s) => s.kind)
    expect(kinds(outputs())).toContain('unused')
    expect(kinds([])).not.toContain('unused')
  })
})

describe('ModelContent: маркер «⚠ N»', () => {
  const theme: ChartTheme = {
    color: (token) => `token-${token}`,
    font: 'Open Sans',
    bold: 'bold',
  }

  it('у узла с неиспользуемыми выходами — маркер с числом, у остальных нет; названий в разметке нет', () => {
    const layout = buildModelLayout(graphOf())
    const svg = renderToStaticMarkup(
      <svg xmlns="http://www.w3.org/2000/svg">
        <ModelContent layout={layout} theme={theme} />
      </svg>,
    )
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const marker = doc.querySelector('g[data-process="2.1"] [data-unused]') as Element
    expect(marker.getAttribute('data-unused')).toBe('2')
    expect(marker.textContent).toBe('2')
    expect(marker.getAttribute('aria-label')).toBe('Неиспользуемых выходов: 2')
    expect(marker.querySelector('title')).toBeNull()
    // треугольник — путями цвета ошибки, без символа «⚠»
    expect(marker.querySelector('[data-marker="unused"] path')?.getAttribute('stroke')).toBe(
      'token-error-600',
    )
    expect(svg).not.toContain('⚠')
    expect(doc.querySelector('g[data-process="2.2"] [data-unused]')).toBeNull()
    expect(doc.querySelector('g[data-process="2.3"] [data-unused]')).toBeNull()
    // статично (PDF): без кнопок и области нажатия
    for (const part of ['role="button"', 'cursor', 'pointer-events'])
      expect(svg).not.toContain(part)
    for (const name of ['Синт-акт', 'Синт-план', 'Синт-отчёт', 'Синт-Заказчик'])
      expect(svg).not.toContain(name)
  })

  it('на экране: нажатие на маркер — обработчик маркера, а не выбор узла; подпись узла — с числом', () => {
    const layout = buildModelLayout(graphOf())
    const onSelect = vi.fn()
    const onUnused = vi.fn()
    render(
      <svg>
        <ModelContent layout={layout} theme={theme} onSelect={onSelect} onUnused={onUnused} />
      </svg>,
    )
    const node = document.querySelector('g[data-process="2.1"]') as Element
    expect(node.getAttribute('aria-label')).toBe(
      'Процесс 2.1 «Синт-Поиск участка» — неиспользуемых выходов: 2',
    )
    fireEvent.click(node.querySelector('[data-unused]') as Element)
    expect(onUnused).toHaveBeenCalledTimes(1)
    expect(onUnused.mock.calls[0][0].number).toBe('2.1')
    expect(onSelect).not.toHaveBeenCalled()
  })
})

describe('подсветка «Неиспользуемые выходы»', () => {
  it('узлы и строки «Не связаны» с выходами без передач; остальное приглушено', () => {
    const graph = graphOf()
    const numbers = unusedNumbers(outputItems(outputs(), flows()))
    expect([...numbers].sort()).toEqual(['2.1', '2.4', '4.9'])
    const active = highlightOf(graph, { kind: 'unused', numbers })
    expect([...(active?.nodes ?? [])]).toEqual(['2.1'])
    expect([...(active?.edges ?? [])]).toEqual([])
    expect([...(unlinkedHighlight(graph.unlinked, { kind: 'unused', numbers }) ?? [])]).toEqual([
      '2.4',
    ])
    expect(highlightText({ kind: 'unused' })).toBe('Подсветка: неиспользуемые выходы')
  })
})

describe('приложение PDF «Входы и выходы»', () => {
  it('выход без передач — строкой с получателем «не используется»', () => {
    const processes = new Map(
      [...tree().flatMap((t) => [t, ...t.children])].map((p) => [p.number, p]),
    )
    const table = flowsAppendix({
      processes,
      flows: flows(),
      outputs: outputs(),
      points: [],
      links: [],
      conditions: conditionLookup([]),
      activity: null,
      hide: false,
    })
    expect(table.rows).toHaveLength(flows().length + 4)
    expect(table.rows.slice(flows().length).map((r) => r.cells)).toEqual([
      ['Д.1 — Синт-Поиск участка', 'Синт-акт приёмки', 'не используется', '—', '—', '—'],
      ['Д.1 — Синт-Поиск участка', 'Синт-акт сверки', 'не используется', '—', '—', '—'],
      ['Д.4 — Синт-Смета', 'Синт-смета объекта', 'не используется', '—', '—', '—'],
      ['Процесс 4.9 удалён', 'Синт-акт сироты', 'не используется', '—', '—', '—'],
    ])
    // используемые выходы — только строками своих передач
    expect(table.rows.filter((r) => r.cells[1] === 'Синт-отчёт')).toHaveLength(1)
  })
})

// ---------- страница ----------

const PATH = '/developer/process-model'

function api(
  role: TestRole = 'calc_user',
  model: { flows: Flow[]; outputs: Output[] } = { flows: flows(), outputs: outputs() },
  extra: Parameters<typeof mockApi>[0] = {},
) {
  return mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(tree()),
    'GET /process-model': () =>
      json({
        flows: model.flows,
        outputs: model.outputs,
        control_points: [],
        process_points: [],
        conditions: [],
        process_conditions: [],
        scenarios: [],
      }),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
    // карточка 2.4 на вкладке «Основное»
    'GET /processes/2.4': () => json(tree()[0].children[3]),
    'GET /processes/2.4/positions': () => json([]),
    ...extra,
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

async function open() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[PATH]}>
          <App />
          <Where />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: /^Процесс 2\.1 «Синт-Поиск участка»/ })
}

const node = (number: string) =>
  document.querySelector(`g[data-process="${number}"]`) as unknown as HTMLElement
const lit = () =>
  [...document.querySelectorAll('g[data-process]:not([data-dim])')]
    .map((el) => el.getAttribute('data-process'))
    .sort()

/** Названия выходов, связей и внешние стороны: не в адрес и хранилища. */
function expectClean() {
  const stores = [window.localStorage, window.sessionStorage]
    .map((s) =>
      Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) ?? '')}`),
    )
    .join('\n')
  for (const text of ['Синт-акт', 'Синт-план', 'Синт-отчёт', 'Синт-смета', 'Синт-Заказчик']) {
    expect(decodeURIComponent(where.href), text).not.toContain(text)
    expect(stores, text).not.toContain(text)
  }
}

describe('«Процессная модель» · выходы', () => {
  it('пользователь: маркеры на схеме и в «Не связаны»; панель узла — раздел «Выходы» и «Передать…»', async () => {
    api('calc_user')
    await open()
    expect(node('2.1').querySelector('[data-unused]')?.textContent).toBe('2')
    expect(node('2.2').querySelector('[data-unused]')).toBeNull()
    const list = screen.getByRole('region', { name: 'Не связаны' })
    const row = within(list).getByRole('button', { name: /Синт-Смета/ })
    expect(row.querySelector('[data-unused]')?.textContent).toBe('1')
    expect(within(row).getByRole('img', { name: 'Неиспользуемых выходов: 1' })).toBeInTheDocument()
    expect(
      within(list)
        .getByRole('button', { name: /Синт-Персонал/ })
        .querySelector('[data-unused]'),
    ).toBeNull()

    fireEvent.click(node('2.1'))
    const side = await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    const section = within(side).getByRole('region', { name: 'Выходы' })
    expect(section).toHaveTextContent('Выходы · 4')
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Синт-план участкакому: Д.2 Синт-КонцепцияПередать…',
      'Синт-отчёткому: Синт-Заказчик · внешняя сторонаПередать…',
      'Синт-акт приёмкиНе используетсяПередать…',
      'Синт-акт сверкиНе используетсяПередать…',
    ])
    await userEvent.click(
      within(section).getByRole('button', { name: 'Передать выход «Синт-акт приёмки»' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Передать выход · 2.1' })
    expect(within(dialog).getByText('Синт-акт приёмки')).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: 'Д.2 — Синт-Концепция' })).not.toBeChecked()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    expectClean()
  })

  it('гость: раздел «Выходы» только для чтения; маркеры те же', async () => {
    api('viewer')
    await open()
    expect(node('2.1').querySelector('[data-unused]')?.textContent).toBe('2')
    fireEvent.click(node('2.1'))
    const side = await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    const section = within(side).getByRole('region', { name: 'Выходы' })
    expect(within(section).getAllByText('Не используется')).toHaveLength(2)
    expect(within(section).queryByRole('button', { name: /Передать/ })).toBeNull()
    // процесс из «Не связаны»: выходы без передач — в его панели
    await userEvent.click(document.querySelector('[data-unlinked="2.4"]') as HTMLButtonElement)
    const free = await screen.findByRole('complementary', { name: 'Процесс 2.4' })
    expect(within(free).getByRole('region', { name: 'Выходы' })).toHaveTextContent(
      'Синт-смета объектаНе используется',
    )
  })

  it('нажатие на маркер — подсветка «Неиспользуемые выходы» и выбор узла; в адресе — только номер', async () => {
    api('viewer')
    await open()
    fireEvent.click(node('2.1').querySelector('[data-unused]') as Element)
    await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    await waitFor(() => expect(where.href).toBe(`${PATH}?sel=2.1`))
    expect(lit()).toEqual(['2.1'])
    expect(screen.getByRole('combobox', { name: 'Подсветка' })).toHaveValue('unused')
    // строки «Не связаны»: с выходами без передач — подсвечены, остальные приглушены
    const list = screen.getByRole('region', { name: 'Не связаны' })
    expect(within(list).getByRole('button', { name: /Синт-Смета/ }).className).not.toMatch(
      /unlinkedDim/,
    )
    expect(within(list).getByRole('button', { name: /Синт-Персонал/ }).className).toMatch(
      /unlinkedDim/,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
    expect(lit()).toHaveLength(3)
    expectClean()
  })

  it('«Передать…» последнего неиспользуемого выхода — подсветка снимается сама, схема не приглушена', async () => {
    // неиспользуемый выход один — «Синт-акт приёмки» у 2.1
    const model = {
      flows: flows(),
      outputs: outputs().filter((o) => [11, 12, 13, 15].includes(o.id)),
    }
    const sent: unknown[] = []
    api('calc_user', model, {
      'PUT /process-model/processes/2.1/distribution': (init) => {
        sent.push(JSON.parse(String(init?.body)))
        model.flows = [
          ...model.flows,
          flow(9, 'Синт-акт приёмки', {
            output_id: 15,
            source_number: '2.1',
            target_number: '2.2',
          }),
        ]
        return json(model.flows.filter((f) => f.source_number === '2.1'))
      },
    })
    await open()
    fireEvent.click(node('2.1').querySelector('[data-unused]') as Element)
    const side = await screen.findByRole('complementary', { name: 'Процесс 2.1' })
    await waitFor(() => expect(lit()).toEqual(['2.1']))
    const mode = screen.getByRole('combobox', { name: 'Подсветка' })
    expect(mode).toHaveValue('unused')

    const section = within(side).getByRole('region', { name: 'Выходы' })
    await userEvent.click(
      within(section).getByRole('button', { name: 'Передать выход «Синт-акт приёмки»' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Передать выход · 2.1' })
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Д.2 — Синт-Концепция' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(node('2.1').querySelector('[data-unused]')).toBeNull())
    expect(sent).toEqual([{ links: [{ target: '2.2', output_ids: [11, 15] }] }])
    // неиспользуемых выходов не осталось: подсветки нет, ни один узел не приглушён
    await waitFor(() => expect(mode).toHaveValue('none'))
    expect(lit()).toEqual(['2.1', '2.2', '2.3'])
    expect(within(mode).queryByRole('option', { name: 'Неиспользуемые выходы' })).toBeNull()
    expect(screen.getByRole('complementary', { name: 'Процесс 2.1' })).toBeInTheDocument()
    expectClean()
  })

  it('«Проверка модели»: «Подсветить» и строка — узел или строка «Не связаны» и карточка на «Входы и выходы»', async () => {
    api('calc_user')
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Проверка модели' }))
    const side = await screen.findByRole('complementary', { name: 'Проверка модели' })
    const group = within(side).getByRole('region', { name: 'Неиспользуемые выходы' })
    expect(
      within(group).getByRole('heading', { name: 'Неиспользуемые выходы · 4' }),
    ).toBeInTheDocument()
    expect(within(side).queryByText(/Выход без получателя/)).toBeNull()
    // выход удалённого процесса — без перехода
    expect(group).toHaveTextContent('Выход «Синт-акт сироты» у удалённого процесса 4.9')

    const toggle = within(group).getByRole('button', { name: 'Подсветить' })
    await userEvent.click(toggle)
    await waitFor(() => expect(lit()).toEqual(['2.1']))
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(where.href).toBe(PATH)
    await userEvent.click(within(group).getByRole('button', { name: 'Снять подсветку' }))
    await waitFor(() => expect(lit()).toHaveLength(3))

    // 2.4 — без связей: строка списка «Не связаны» и карточка на вкладке «Входы и выходы»
    await userEvent.click(within(group).getByRole('button', { name: /Синт-смета объекта/ }))
    const card = await screen.findByRole('dialog', { name: processCardName('Синт-Смета') })
    expect(within(card).getByRole('tab', { name: 'Входы и выходы' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await waitFor(() => expect(where.href).toBe(`${PATH}?process=2.4&sel=2.4`))
    expect(await within(card).findByRole('list', { name: 'Выходы' })).toHaveTextContent(
      'Синт-смета объектаНе используется',
    )
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(where.href).toBe(`${PATH}?sel=2.4`)
    expect(await screen.findByRole('complementary', { name: 'Процесс 2.4' })).toBeInTheDocument()

    // карточка, открытая кнопкой панели, — снова на «Основное»
    const panel = screen.getByRole('complementary', { name: 'Процесс 2.4' })
    await userEvent.click(within(panel).getByRole('button', { name: 'Открыть карточку' }))
    const again = await screen.findByRole('dialog', { name: processCardName('Синт-Смета') })
    expect(within(again).getByRole('tab', { name: 'Основное' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expectClean()
  })
})
