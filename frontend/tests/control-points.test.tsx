import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ControlPoint, ControlPointsReport } from '../src/api/processModel'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { ProcessImportReport } from '../src/features/imports/ProcessImportReport'
import { PointsPanel } from '../src/features/process-model/ModelPanel'
import { invalidateProcessData } from '../src/api/processes'
import { QK } from '../src/api/reference'
import { mergeControlPoints } from '../src/features/structure/positionModel'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  BUILD_TEXT,
  KEY_BUILD,
  KEY_BUILD_2,
  POSITION_PROCESSES,
  pointsFixture,
  positionFixture,
  positionPointsFixture,
  processPointsFixture,
} from './fixtures/processModel'
import {
  conditionsReport,
  flowsReport,
  pointsReport,
  positionsTreeFixture,
} from './fixtures/processes'
import { json, mockApi, processCard, testUser, type TestRole } from './helpers'

/**
 * Контрольные точки (спринт 38, ADR-28): схема (маркеры, переключатель, панель точек, подсветка,
 * адрес), справочник, раздел карточки процесса, окно должности и блок отчёта загрузки. Названия,
 * описания и примечания точек — «Синт-…»: по ним проверяется, что тексты не покидают страницу.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const enc = encodeURIComponent
const PATH = '/developer/process-model'
const PREFS_ID = 'table:process-model.view'
const DECISION = 'Синт-Решение инвестиционного комитета'

type Handler = (init?: RequestInit) => Response | Promise<Response>

interface ApiOptions {
  role?: TestRole
  shown?: string[]
  puts?: unknown[]
  points?: ControlPoint[]
  extra?: Record<string, Handler>
}

function api({ role = 'admin', shown, puts = [], points, extra = {} }: ApiOptions = {}) {
  const tree = analysisTreeFixture()
  const flat = (nodes: typeof tree): typeof tree => nodes.flatMap((p) => [p, ...flat(p.children)])
  const one = (number: string) => () => json(flat(tree).find((p) => p.number === number))
  return mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(tree),
    'GET /process-model': () =>
      json({
        flows: analysisFlowsFixture(),
        control_points: points ?? pointsFixture(),
        process_points: processPointsFixture(),
      }),
    'GET /me/ui-preferences?prefix=table:': () =>
      json(
        shown
          ? [{ key: PREFS_ID, value: { hidden: shown, widths: {} }, updated_at: '2026-12-06' }]
          : [],
      ),
    [`PUT /me/ui-preferences/${PREFS_ID}`]: (init) => {
      const body = JSON.parse(String(init?.body)) as unknown
      puts.push(body)
      return json({ key: PREFS_ID, value: body, updated_at: '2026-12-06T10:00:00Z' })
    },
    ...Object.fromEntries(
      Object.keys(POSITION_PROCESSES).map((key) => [
        `GET /positions/${enc(key)}`,
        () => json({ ...positionFixture(key), control_points: positionPointsFixture(key) }),
      ]),
    ),
    'GET /processes/2.3': one('2.3'),
    'GET /processes/2.3/positions': () => json([]),
    'GET /processes/2.8': one('2.8'),
    'GET /processes/2.8/positions': () => json([]),
    ...extra,
  })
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
const markers = (number: string) =>
  [...node(number).querySelectorAll('[data-points]')].map(
    (el) => `${el.getAttribute('data-points')}:${el.getAttribute('data-count')}`,
  )
const lit = () =>
  [...document.querySelectorAll('g[data-process]:not([data-dim])')]
    .map((el) => el.getAttribute('data-process') as string)
    .sort()
const panel = (name: string | RegExp) => screen.findByRole('complementary', { name })
const field = (name: string) => screen.getByRole('checkbox', { name })
const combo = (name: string) => screen.getByRole('combobox', { name })

describe('контрольные точки · схема', () => {
  it('маркеры включены по умолчанию и при настройке, сохранённой до спринта 38; переключатель их убирает', async () => {
    const puts: unknown[] = []
    // настройка спринта 37: включён только «Владелец» — `points` в ней нет
    api({ shown: ['owner'], puts })
    await open()
    await userEvent.click(screen.getByRole('radio', { name: 'Расширенный' }))
    await waitFor(() => expect(field('Владелец')).toBeChecked())
    expect(field('Контрольные точки')).toBeChecked()
    // маркер — только у своего процесса: у 2.3 — его решение, веха 2.3.1 и решение 2.3.1.1 — на
    // их узлах
    expect(markers('2.3')).toEqual(['decision:1'])
    expect(markers('2.3.1')).toEqual(['milestone:1'])
    expect(markers('2.3.1.1')).toEqual(['decision:1'])
    expect(markers('2.8')).toEqual(['control:1', 'decision:1'])
    expect(markers('2.1')).toEqual([])
    const legend = screen.getByRole('list', { name: 'Легенда схемы' })
    for (const label of ['Веха', 'Контроль', 'Решение'])
      expect(within(legend).getByText(label)).toBeInTheDocument()
    // названия точек на схему не попадают
    const svg = document.querySelector('svg')?.outerHTML ?? ''
    expect(svg).not.toContain('Синт-Решение')

    const before = node('2.3').querySelector('rect')?.outerHTML
    await userEvent.click(field('Контрольные точки'))
    expect(markers('2.3')).toEqual([])
    expect(within(legend).queryByText('Веха')).toBeNull()
    // координаты узла от переключателя не зависят
    expect(node('2.3').querySelector('rect')?.outerHTML).toBe(before)
    await waitFor(
      () => {
        const saved = puts[puts.length - 1] as { hidden: string[] }
        expect([...saved.hidden].sort()).toEqual(['expanded', 'owner', 'points'])
      },
      { timeout: 3000 },
    )
  })

  it('панель точек: точка → процессы → ответственный и владелец; «разрыв» без нажатия; процесс выбирается', async () => {
    api()
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Панель точек' }))
    const side = await panel('Контрольные точки')
    const decision = within(side).getByRole('region', { name: DECISION })
    const rows = within(
      within(decision).getByRole('list', { name: `Процессы точки ${DECISION}` }),
    ).getAllByRole('button')
    expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual(['Д.3', '2.3.1.1', 'Д.8'])
    expect(rows[0]).toHaveTextContent(`Ответственный: ${BUILD_TEXT}`)
    expect(rows[0]).toHaveTextContent('Владелец процесса: Синт-Главный инженер')
    expect(rows[0]).toHaveTextContent('Синт-примечание к точке')
    expect(rows[2]).toHaveTextContent(
      'Владелец процесса: Синт-Директор по строительству — Синт-Иванов И.И.',
    )
    // веха: у подпроцесса 2.3.1 и у удалённого процесса 4.7 — строка без нажатия
    const milestone = within(side).getByRole('region', { name: 'Синт-Веха проекта' })
    expect(within(milestone).getByText('Процесс 4.7 удалён')).toBeInTheDocument()
    expect(
      within(
        within(milestone).getByRole('list', { name: 'Процессы точки Синт-Веха проекта' }),
      ).getAllByRole('button'),
    ).toHaveLength(1)
    // точка без привязок — без подсветки
    const empty = within(side).getByRole('region', { name: 'Синт-Точка без привязок' })
    expect(within(empty).getByText('Не привязана к процессам')).toBeInTheDocument()
    expect(within(empty).queryByRole('button', { name: 'Подсветить' })).toBeNull()

    // строка процесса выбирает его узел: панель узла с его точками
    await userEvent.click(rows[2])
    const build = await panel('Процесс 2.8')
    const own = within(build).getByRole('region', { name: 'Контрольные точки' })
    expect(own).toHaveTextContent('Контрольные точки · 2')
    expect(own).toHaveTextContent(`${DECISION}Ответственный: ${BUILD_TEXT}`)
    expect(own).toHaveTextContent('Синт-Контроль качестваОтветственный — владелец процесса')
    expect(search().get('sel')).toBe('2.8')
    // панель точек возвращается кнопкой
    await userEvent.click(within(build).getByRole('button', { name: 'Закрыть панель' }))
    expect(await panel('Контрольные точки')).toBeInTheDocument()
  })

  it('панель узла: только точки своего процесса, без точек подпроцессов', async () => {
    api()
    await open(`${PATH}?sel=2.3`)
    const side = await panel('Процесс 2.3')
    const own = within(side).getByRole('region', { name: 'Контрольные точки' })
    expect(own).toHaveTextContent('Контрольные точки · 1')
    const items = within(own).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent(DECISION)
    expect(own).not.toHaveTextContent('подпроцесс')
    expect(own).not.toHaveTextContent('Синт-Веха проекта')
  })

  it('точки процессов без связей — маркеры у строк списка «Не связаны»; подсветка по точке — строки', async () => {
    // контроль качества — ещё и у 2.10 (без связей)
    api({
      extra: {
        'GET /process-model': () =>
          json({
            flows: analysisFlowsFixture(),
            control_points: pointsFixture(),
            process_points: [
              ...processPointsFixture(),
              { ...processPointsFixture()[1], id: 17, process_number: '2.10', control_point_id: 3 },
            ],
          }),
      },
    })
    await open()
    const list = screen.getByRole('region', { name: 'Не связаны' })
    const row = (number: string) =>
      list.querySelector(`[data-unlinked="${number}"]`) as HTMLButtonElement
    const rowMarkers = (number: string) =>
      [...row(number).querySelectorAll('[data-points]')].map(
        (el) => `${el.getAttribute('data-points')}:${el.getAttribute('data-count')}`,
      )
    expect(rowMarkers('2.10')).toEqual(['control:1'])
    expect(within(row('2.10')).getByRole('img', { name: 'Контроль' })).toBeInTheDocument()
    expect(rowMarkers('2.11')).toEqual([])
    // подсветка по точке: узел 2.8 и строка 2.10; остальные строки приглушены
    await userEvent.selectOptions(combo('Подсветка'), 'point')
    await userEvent.selectOptions(combo('Контрольная точка'), '3')
    await waitFor(() => expect(lit()).toEqual(['2.8']))
    const dimmed = (number: string) => row(number).className.includes('unlinkedDim')
    expect(dimmed('2.10')).toBe(false)
    expect(dimmed('2.11')).toBe(true)
    // переключатель «Контрольные точки» убирает и маркеры строк
    await userEvent.click(screen.getByRole('radio', { name: 'Расширенный' }))
    await userEvent.click(field('Контрольные точки'))
    expect(rowMarkers('2.10')).toEqual([])
  })

  it('подсветка по точке: из панели и из списка; в адресе — только id; «Сбросить» снимает', async () => {
    api()
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Панель точек' }))
    const side = await panel('Контрольные точки')
    const decision = within(side).getByRole('region', { name: DECISION })
    await userEvent.click(within(decision).getByRole('button', { name: 'Подсветить' }))
    // узлы процессов с точкой — без подъёма: 2.3, 2.3.1.1 и 2.8
    await waitFor(() => expect(lit()).toEqual(['2.3', '2.3.1.1', '2.8']))
    expect(search().get('cp')).toBe('1')
    expect(combo('Подсветка')).toHaveValue('point')
    expect(combo('Контрольная точка')).toHaveValue('1')
    // в списке — точки с привязками к процессам перечня, в скобках — их число без «разрывов»;
    // точки без привязок нет
    expect(
      [...(combo('Контрольная точка') as HTMLSelectElement).options].map((o) => o.textContent),
    ).toEqual([
      'Не выбрано',
      'Синт-Решение инвестиционного комитета · решение (3)',
      'Синт-Веха проекта · веха (1)',
      'Синт-Контроль качества · контроль (1)',
    ])
    expect(within(decision).getByRole('button', { name: 'Снять подсветку' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // список: другая точка — подсвечен узел её процесса (веха 2.3.1), а не предок
    await userEvent.selectOptions(combo('Контрольная точка'), '2')
    await waitFor(() => expect(lit()).toEqual(['2.3.1']))
    expect(search().get('cp')).toBe('2')
    // подсветка одна: владелец заменяет точку
    await userEvent.selectOptions(combo('Подсветка'), 'owner')
    expect(search().get('cp')).toBeNull()
    await userEvent.selectOptions(combo('Подсветка'), 'point')
    await userEvent.selectOptions(combo('Контрольная точка'), '3')
    await waitFor(() => expect(lit()).toEqual(['2.8']))
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
    await waitFor(() => expect(document.querySelector('g[data-dim]')).toBeNull())
    expect(search().get('cp')).toBeNull()
  })

  it('`cp` из адреса: подсветка при открытии; `focus` прежних версий убирается', async () => {
    api()
    await open(`${PATH}?cp=2&focus=2.3`)
    await waitFor(() => expect(lit()).toEqual(['2.3.1']))
    await waitFor(() => expect(search().get('focus')).toBeNull())
    expect(search().get('cp')).toBe('2')
  })

  it('`cp` точки, которой нет в справочнике, убирается из адреса', async () => {
    api()
    await open(`${PATH}?cp=99&sel=2.8`)
    await waitFor(() => expect(search().get('cp')).toBeNull())
    expect(search().get('sel')).toBe('2.8')
    expect(document.querySelector('g[data-dim]')).toBeNull()
  })

  it('свободные тексты точек не попадают в адрес, хранилища, запросы и консоль', async () => {
    const log = (['log', 'info', 'debug', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(console, m),
    )
    const calls = api()
    await open()
    const PRIVATE = [
      ...pointsFixture().map((p) => p.name),
      'Синт-описание решения',
      'Синт-примечание к точке',
    ]
    const stores = () =>
      [
        router.location,
        decodeURIComponent(router.location),
        JSON.stringify(window.history.state),
        JSON.stringify({ ...window.localStorage }),
        JSON.stringify({ ...window.sessionStorage }),
      ].join('\n')
    const clean = () => {
      for (const text of PRIVATE) expect(stores()).not.toContain(text)
    }
    await userEvent.click(screen.getByRole('button', { name: 'Панель точек' }))
    const side = await panel('Контрольные точки')
    await userEvent.click(
      within(within(side).getByRole('region', { name: DECISION })).getByRole('button', {
        name: 'Подсветить',
      }),
    )
    await waitFor(() => expect(search().get('cp')).toBe('1'))
    clean()
    fireEvent.click(node('2.3'))
    await panel('Процесс 2.3')
    clean()
    await userEvent.click(screen.getByRole('radio', { name: 'Расширенный' }))
    await userEvent.click(field('Контрольные точки'))
    await userEvent.click(screen.getByRole('button', { name: 'Справочник точек' }))
    expect(
      await screen.findByRole('dialog', { name: 'Справочник контрольных точек' }),
    ).toHaveTextContent('Синт-описание решения')
    clean()
    await waitFor(() => expect(calls.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(true), {
      timeout: 3000,
    })
    const sent = calls.mock.calls
      .map(([input, init]) => `${decodeURIComponent(String(input))} ${String(init?.body ?? '')}`)
      .join('\n')
    for (const text of PRIVATE) expect(sent).not.toContain(text)
    const printed = log.flatMap((spy) => spy.mock.calls.map((args) => args.join(' '))).join('\n')
    for (const text of PRIVATE) expect(printed).not.toContain(text)
  })
})

describe('контрольные точки · панель точек без перечня', () => {
  it('«удалён» — только у «разрыва»; процесс, которого ещё нет в индексе, — номер без перехода', () => {
    const onSelect = vi.fn()
    render(
      <PointsPanel
        points={pointsFixture().filter((p) => p.id === 2)}
        links={processPointsFixture()}
        index={new Map()}
        active={null}
        onHighlight={() => {}}
        onSelect={onSelect}
        onDictionary={() => {}}
        onClose={() => {}}
      />,
    )
    const rows = within(screen.getByRole('list', { name: 'Процессы точки Синт-Веха проекта' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(rows).toEqual(['2.3.1Ответственный — владелец процесса', '4.7Процесс 4.7 удалён'])
    expect(screen.queryByText('Процесс 2.3.1 удалён')).toBeNull()
    // строк-кнопок перехода нет
    expect(screen.getAllByRole('button').some((b) => b.textContent?.includes('2.3.1'))).toBe(false)
  })
})

describe('контрольные точки · обновление данных', () => {
  it('правки процессов, связей и точек и загрузка перечня обновляют и карточки должностей', async () => {
    const client = new QueryClient()
    const spy = vi.spyOn(client, 'invalidateQueries')
    await invalidateProcessData(client)
    expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toContainEqual(QK.positions)
  })
})

describe('контрольные точки · справочник', () => {
  it('новая точка: POST с видом и описанием; занятое название — текст сервера под полем', async () => {
    const posted: unknown[] = []
    let duplicate = true
    api({
      extra: {
        'POST /process-model/control-points': (init) => {
          posted.push(JSON.parse(String(init?.body)))
          if (duplicate) {
            duplicate = false
            return json({ status: 409, detail: 'Такая контрольная точка уже есть' }, 409)
          }
          return json(
            { id: 9, name: 'Синт-Новая', kind: 'control', description: null, sort: 9, uses: 0 },
            201,
          )
        },
      },
    })
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Справочник точек' }))
    const dialog = await screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
    expect(within(dialog).getByText('Привязана к процессам: 3')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Новая точка' }))
    const form = await screen.findByRole('dialog', { name: 'Новая контрольная точка' })
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    expect(await within(form).findByText('Укажите название')).toBeInTheDocument()
    expect(posted).toHaveLength(0)
    await userEvent.type(within(form).getByLabelText('Название'), '  Синт-Новая ')
    await userEvent.selectOptions(within(form).getByLabelText('Вид'), 'control')
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    expect(await within(form).findByText('Такая контрольная точка уже есть')).toBeInTheDocument()
    await userEvent.click(within(form).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Новая контрольная точка' })).toBeNull(),
    )
    expect(posted[1]).toEqual({ name: 'Синт-Новая', kind: 'control', description: null })
  })

  it('удаление точки с привязками — подтверждение с числом, затем ?confirm=true', async () => {
    const deleted: string[] = []
    api({
      extra: {
        'DELETE /process-model/control-points/1?confirm=true': () => {
          deleted.push('1?confirm=true')
          return new Response(null, { status: 204 })
        },
      },
    })
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Справочник точек' }))
    const dialog = await screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
    await userEvent.click(
      within(dialog).getByRole('button', { name: `Удалить точку «${DECISION}»` }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить контрольную точку?' })
    expect(confirm).toHaveTextContent(
      'Точка привязана к процессам: 3. Удалить точку вместе с привязками?',
    )
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить с привязками' }))
    await waitFor(() => expect(deleted).toEqual(['1?confirm=true']))
  })

  it('привязки появились после открытия окна: 409 — число из ответа, повторное подтверждение', async () => {
    const urls: string[] = []
    api({
      extra: {
        'DELETE /process-model/control-points/4': () => {
          urls.push('4')
          return json({ status: 409, detail: 'Точка привязана к процессам: 2', uses: 2 }, 409)
        },
        'DELETE /process-model/control-points/4?confirm=true': () => {
          urls.push('4?confirm=true')
          return new Response(null, { status: 204 })
        },
      },
    })
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Справочник точек' }))
    const dialog = await screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить точку «Синт-Точка без привязок»' }),
    )
    const confirm = await screen.findByRole('dialog', { name: 'Удалить контрольную точку?' })
    expect(confirm).toHaveTextContent('Точка не привязана к процессам.')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      'Точка привязана к процессам: 2. Удалить точку вместе с привязками?',
    )
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить с привязками' }))
    await waitFor(() => expect(urls).toEqual(['4', '4?confirm=true']))
  })

  it('гость видит справочник без кнопок правки', async () => {
    api({ role: 'viewer' })
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Справочник точек' }))
    const dialog = await screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
    expect(within(dialog).getByText(DECISION)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Новая точка' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /^(Изменить|Удалить) точку/ })).toBeNull()
  })
})

describe('контрольные точки · карточка процесса', () => {
  async function pointsSection(role: TestRole = 'admin', extra: Record<string, Handler> = {}) {
    api({
      role,
      extra: { 'GET /orgchart/positions-tree': () => json(positionsTreeFixture()), ...extra },
    })
    await open(`${PATH}?process=2.3`)
    const card = await processCard('Проектирование')
    // правка точек — в режиме правки карточки (ADR-40); у гостя кнопки нет
    const edit = within(card).queryByRole('button', { name: 'Редактировать' })
    if (edit) await userEvent.click(edit)
    await userEvent.click(within(card).getByRole('tab', { name: 'Входы и выходы' }))
    return within(card).findByRole('region', { name: 'Контрольные точки' })
  }

  it('просмотр: точка, вид, ответственный и примечание; гость — без правки', async () => {
    const section = await pointsSection('viewer')
    expect(section).toHaveTextContent('Контрольные точки · 1')
    const items = within(section).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent(
      `${DECISION}Решение` + `Ответственный: ${BUILD_TEXT}Синт-примечание к точке`,
    )
    expect(within(section).queryByRole('button', { name: 'Изменить точки' })).toBeNull()
    expect(within(section).getByRole('button', { name: 'Справочник точек' })).toBeInTheDocument()
  })

  it('правка: точка из справочника, ответственный из структуры, порядок; сохранение — один PUT', async () => {
    const bodies: unknown[] = []
    const section = await pointsSection('admin', {
      'PUT /process-model/processes/2.3/control-points': (init) => {
        bodies.push(JSON.parse(String(init?.body)))
        return json([])
      },
    })
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить точки' }))
    await userEvent.click(within(section).getByRole('button', { name: 'Добавить точку' }))
    // та же точка дважды — ошибка формы, запроса нет
    await userEvent.selectOptions(within(section).getByLabelText('Точка 2'), '1')
    await userEvent.click(within(section).getByRole('button', { name: 'Сохранить' }))
    expect(await within(section).findByText('Точка указана дважды')).toBeInTheDocument()
    expect(bodies).toHaveLength(0)
    await userEvent.selectOptions(within(section).getByLabelText('Точка 2'), '3')
    // ответственный — должность из структуры
    await userEvent.click(
      within(section).getByRole('button', { name: 'Выбрать ответственного: точка 2' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Ответственный: выбор должности' })
    await userEvent.type(within(picker).getByLabelText('Поиск по должности или ФИО'), 'Главный')
    await userEvent.click(within(picker).getByRole('treeitem', { name: /^Главный инженер/ }))
    await userEvent.click(within(picker).getByRole('button', { name: 'Выбрать' }))
    expect(within(section).getByRole('group', { name: 'Ответственный 2' })).toHaveTextContent(
      'Главный инженер',
    )
    await userEvent.type(within(section).getByLabelText('Примечание 2'), '  Синт-новое примечание ')
    // новая точка — первой
    await userEvent.click(within(section).getByRole('button', { name: 'Точку 2 выше' }))
    await userEvent.click(within(section).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({
      items: [
        { control_point_id: 3, responsible_key: 'tn-chief', note: 'Синт-новое примечание' },
        { control_point_id: 1, responsible_key: KEY_BUILD, note: 'Синт-примечание к точке' },
      ],
    })
  })

  it('ответственного можно снять — отвечает владелец процесса (null); точку — убрать', async () => {
    const bodies: unknown[] = []
    const section = await pointsSection('admin', {
      'PUT /process-model/processes/2.3/control-points': (init) => {
        bodies.push(JSON.parse(String(init?.body)))
        return json([])
      },
    })
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить точки' }))
    await userEvent.click(
      within(section).getByRole('button', { name: 'Выбрать ответственного: точка 1' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Ответственный: выбор должности' })
    await userEvent.click(
      within(picker).getByRole('button', { name: 'Отвечает владелец процесса' }),
    )
    expect(within(section).getByRole('group', { name: 'Ответственный 1' })).toHaveTextContent(
      'Владелец процесса',
    )
    await userEvent.click(within(section).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({
      items: [{ control_point_id: 1, responsible_key: null, note: 'Синт-примечание к точке' }],
    })
    await waitFor(() =>
      expect(within(section).getByRole('button', { name: 'Изменить точки' })).toBeInTheDocument(),
    )
    await userEvent.click(within(section).getByRole('button', { name: 'Изменить точки' }))
    await userEvent.click(within(section).getByRole('button', { name: 'Убрать точку 1' }))
    await userEvent.click(within(section).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({ items: [] })
  })
})

describe('контрольные точки · окно должности', () => {
  it('слитая должность: точки ключей объединены без повторов; «как владелец процесса»; удалённый процесс — номером', async () => {
    api()
    await open(`${PATH}?sel=2.8`)
    const side = await panel('Процесс 2.8')
    await userEvent.click(
      within(side).getByRole('button', { name: /Синт-Директор по строительству/ }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Синт-Директор по строительству' })
    const block = await within(dialog).findByRole('region', {
      name: 'Отвечает за контрольные точки',
    })
    expect(
      within(block)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      `2.3Д.3${DECISION}Проектирование`,
      `2.8Д.8${DECISION}Строительство`,
      '2.8Д.8Синт-Контроль качестваСтроительство · как владелец процесса',
      '4.7—Синт-Веха проектапроцесс 4.7 удалён',
    ])
    expect(within(block).getAllByRole('link', { name: 'Строительство' })).toHaveLength(2)
  })

  it('объединение: одна строка на привязку, «ответственный» сильнее «владельца»', () => {
    const [a] = positionPointsFixture(KEY_BUILD)
    expect(
      mergeControlPoints([
        [{ ...a, via: 'owner' }],
        [
          { ...a, via: 'responsible' },
          { ...a, process_number: '2.10', process_name: 'Инженерные сети' },
          { ...a, process_number: '2.9', process_name: null },
        ],
      ]).map((p) => `${p.process_number}:${p.via}`),
    ).toEqual(['2.3:responsible', '2.9:responsible', '2.10:responsible'])
    expect(mergeControlPoints([[], []])).toEqual([])
    expect(positionPointsFixture(KEY_BUILD_2)).toHaveLength(2)
  })
})

describe('контрольные точки · отчёт загрузки карты', () => {
  const base = {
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
    conditions: conditionsReport(),
  }
  const show = (control_points: ControlPointsReport) => {
    render(
      <MemoryRouter>
        <ProcessImportReport report={{ ...base, control_points }} />
      </MemoryRouter>,
    )
    return screen.getByRole('region', { name: 'Контрольные точки' })
  }

  it('листа нет — привязки сохранены', () => {
    expect(show(pointsReport())).toHaveTextContent('Лист не найден — привязки сохранены.')
  })

  it('ошибки строк — привязки не применены; тексты по кодам, неизвестный код — как есть', () => {
    const block = show(
      pointsReport({
        sheet: true,
        applied: false,
        errors: [
          { row: 1, code: 'bad_header' },
          { row: 3, code: 'no_kind' },
          { row: 4, code: 'unknown_position' },
          { row: 5, code: 'description_too_long' },
          { row: 6, code: 'point_conflict' },
          { row: 7, code: 'future_code' },
        ],
      }),
    )
    expect(block).toHaveTextContent('Привязки не применены')
    const rows = within(
      screen.getByRole('list', { name: 'Ошибки листа «Контрольные точки»' }),
    ).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Строка 1Шапка листа не распознана — проверьте названия столбцов; привязки не изменены',
      'Строка 3Новая точка: укажите «Вид» — веха, контроль или решение',
      'Строка 4Ответственная должность не найдена в оргструктуре или неоднозначна',
      'Строка 5Описание точки длиннее 2000 символов',
      'Строка 6У точки в разных строках разные «Вид» или «Описание точки»',
      'Строка 7future_code',
    ])
  })

  it('применено: счётчики, удаляемые привязки по процессам без названий, «разрывы»', () => {
    const block = show(
      pointsReport({
        sheet: true,
        applied: true,
        added: 2,
        updated: 1,
        unchanged: 4,
        removed: 3,
        breaks: 1,
        points_created: 1,
        points_updated: 2,
        removed_items: [
          { process_number: '2.10', control_point_id: 5 },
          { process_number: '2.3', control_point_id: 1 },
          { process_number: '2.3', control_point_id: 2 },
        ],
        warnings: [{ row: 8, code: 'point_break', number: '4.7' }],
      }),
    )
    expect(block).toHaveTextContent(
      'Добавлено: 2 · обновлено: 1 · удалено: 3 · разрывов: 1 · без изменений: 4 · новых точек в справочнике: 1. Точек справочника обновлено: 2.',
    )
    expect(
      within(screen.getByRole('list', { name: 'Удаляемые привязки точек' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['процесс 2.3 — 2', 'процесс 2.10 — 1'])
    expect(block).toHaveTextContent(
      'Строка 8Процесса 4.7 нет в перечне — привязка сохранена с пометкой «процесс удалён»',
    )
  })
})
