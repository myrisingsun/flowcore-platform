import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PositionDialog,
  PositionLink,
  type PositionTarget,
} from '../src/features/structure/PositionDialog'
import { json, mockApi, problem, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

/** Две строки оргструктуры, слитые в одну строку органиграммы (ключи — обезличенные). */
const KEY_A = 'Департамент проектирования|Проектирование|инженер'
const KEY_B = 'Департамент проектирования||инженер'

const position = (key: string, processes: unknown[]) => ({
  key,
  name: 'Инженер',
  department: 'Департамент проектирования',
  block: key === KEY_A ? 'Проектирование' : null,
  processes,
})

const PROCESSES_A = [
  {
    number: '2.10',
    name: 'Проектирование объектов',
    map_code: 'Д.4',
    role: 'owner',
    roles: ['owner'],
  },
  {
    number: '2.2.1',
    name: 'Технический надзор',
    map_code: 'Д.9*',
    role: 'process_owner',
    roles: ['process_owner'],
  },
]
const PROCESSES_B = [
  {
    number: '2.2.1',
    name: 'Технический надзор',
    map_code: 'Д.9*',
    role: 'participant',
    roles: ['participant'],
  },
  {
    number: '2.9',
    name: 'Сметное нормирование',
    map_code: null,
    role: 'process_manager',
    roles: ['process_manager'],
  },
]

const risk = (id: number, code: string, zone: string, roles: string[], open: number) => ({
  risk_id: id,
  code,
  name: `Риск ${code}`,
  zone,
  zone_name: null,
  score: 10,
  roles,
  actions_open: open,
})

const enc = encodeURIComponent

/** Ссылка на должность в подчинении (ADR-19): ключи, подпись, без ФИО. */
const ref = (position: string, department: string, block: string) => ({
  key: `${department}|${block}|${position}`,
  keys: [`${department}|${block}|${position}`],
  position,
  department,
  block,
})

const SUBORDINATION = {
  admin: ref('Синт-Руководитель направления', 'Синт-Департамент', 'Синт-Блок'),
  admin_rule: 'level',
  matrix: [ref('Синт-Функциональный руководитель', 'Синт-Департамент 2', '')],
  matrix_subordinates: [
    ref('Синт-Аналитик', 'Синт-Департамент', 'Синт-Блок'),
    ref('Синт-Помощник', 'Синт-Департамент 3', 'Синт-Блок 3'),
  ],
}

/** Адрес запроса подчинения: `key` повторяется по числу ключей слитой должности. */
const subUrl = (keys: string[]) =>
  `/orgchart/subordination?${new URLSearchParams(keys.map((key) => ['key', key])).toString()}`
const legalUrl = (keys: string[]) =>
  `/legal/positions?${new URLSearchParams(keys.map((key) => ['management_key', key])).toString()}`

const LEGAL = [
  {
    id: 1,
    legal_entity: 'ООО Синт-Юрлицо',
    subdivision: 'Синт-Подразделение',
    name: 'Синт-Юрист',
    rate: 1.5,
  },
  { id: 2, legal_entity: 'ООО Синт-Юрлицо 2', subdivision: '', name: 'Синт-Юрист 2', rate: null },
]

function api(
  user: ReturnType<typeof testUser>,
  extra: Record<string, () => Response> = {},
  keys: string[] = [KEY_A, KEY_B],
) {
  return mockApi({
    'GET /auth/me': () => json(user),
    [`GET ${subUrl(keys)}`]: () => json(SUBORDINATION),
    [`GET /positions/${enc(KEY_A)}`]: () => json(position(KEY_A, PROCESSES_A)),
    [`GET /positions/${enc(KEY_B)}`]: () => json(position(KEY_B, PROCESSES_B)),
    [`GET /risk/positions/${enc(KEY_A)}/risks`]: () =>
      json([risk(1, 'Р-7', 'red', ['owner'], 2), risk(2, 'Р-12', 'yellow', ['control'], 0)]),
    [`GET /risk/positions/${enc(KEY_B)}/risks`]: () =>
      json([risk(1, 'Р-7', 'red', ['action'], 2), risk(3, 'Р-3', 'green', ['owner'], 1)]),
    ...extra,
  })
}

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}

/** Окно должности на любом экране контура: PositionLink и текущий адрес. */
function renderLink(contour: 'developer' | 'mc', keys: string[] = [KEY_A, KEY_B]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/${contour}/orgchart`]}>
        <Routes>
          <Route
            path="/:contour/*"
            element={
              <>
                {keys.length === 1 ? (
                  <PositionLink positionKey={keys[0]}>Инженер</PositionLink>
                ) : (
                  <MergedLink keys={keys} />
                )}
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Строка органиграммы с несколькими ключами — через PositionDialog. */
function MergedLink({ keys }: { keys: string[] }) {
  const [target, setTarget] = useState<PositionTarget | null>(null)
  return (
    <>
      <button type="button" onClick={() => setTarget({ keys, name: 'Инженер' })}>
        Открыть должность
      </button>
      <PositionDialog target={target} onClose={() => setTarget(null)} />
    </>
  )
}

const MC_ADMIN = testUser('admin', ['developer', 'mc'])
const where = () => screen.getByTestId('where').textContent

async function openMerged() {
  await userEvent.click(screen.getByRole('button', { name: 'Открыть должность' }))
  return screen.findByRole('dialog', { name: 'Инженер' })
}

describe('окно должности (PositionDialog)', () => {
  it('несколько ключей: процессы объединены без дублей, каждый — под старшей ролью, все роли — подписью строки', async () => {
    api(MC_ADMIN)
    renderLink('mc')
    const dialog = await openMerged()

    const group = async (name: string) => {
      const region = await within(dialog).findByRole('region', { name })
      return within(region)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
    }
    // 2.2.1: владелец (ключ A) и участник по матрице (ключ B) — одна строка
    expect(await group('Отвечает за результат')).toEqual([
      '2.2.1Д.9*Технический надзорВладелец, участник по матрице',
      '2.10Д.4Проектирование объектовВладеет по матрице',
    ])
    expect(await group('Менеджер и методолог')).toEqual(['2.9—Сметное нормированиеМенеджер'])
    expect(
      within(dialog)
        .getAllByRole('region')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual(['Подчинение', 'Отвечает за результат', 'Менеджер и методолог'])
    expect(within(dialog).getByText('Департамент проектирования · Проектирование')).toBeVisible()
  })

  it('роли карточки процесса: у слитой должности — роли обоих ключей, процесс один раз', async () => {
    const item = (number: string, roles: string[]) => ({
      number,
      name: `Синт-Процесс ${number}`,
      map_code: null,
      role: roles[0],
      roles,
    })
    api(MC_ADMIN, {
      [`GET /positions/${enc(KEY_A)}`]: () =>
        json(
          position(KEY_A, [item('2.1', ['process_executor']), item('2.2', ['process_informed'])]),
        ),
      [`GET /positions/${enc(KEY_B)}`]: () =>
        json(position(KEY_B, [item('2.1', ['process_participant'])])),
    })
    renderLink('mc')
    const dialog = await openMerged()
    const rows = async (name: string) =>
      within(await within(dialog).findByRole('region', { name }))
        .getAllByRole('listitem')
        .map((li) => li.textContent)
    expect(await rows('Исполняет')).toEqual(['2.1—Синт-Процесс 2.1Исполнитель, участник'])
    expect(within(dialog).queryByRole('region', { name: 'Участвует' })).toBeNull()
    expect(await rows('Информируется')).toEqual(['2.2—Синт-Процесс 2.2Получает информацию'])
  })

  it('«Показать на модели» — на схему процессной модели с подсветкой по должности; окно закрывается', async () => {
    api(MC_ADMIN)
    renderLink('mc')
    const dialog = await openMerged()
    // кнопка появляется с загруженными процессами: должность — владелец процесса перечня
    const show = await within(dialog).findByRole('link', { name: 'Показать на модели' })
    // в адресе — только ключи должности: все ключи слитой строки (процессы могут быть у любого)
    const href = `/mc/process-model?owner=${enc(KEY_A)}&owner=${enc(KEY_B)}`
    expect(show).toHaveAttribute('href', href)
    await userEvent.click(show)

    expect(where()).toBe(href)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('должность не владелец процессов перечня, но процессы у неё есть — «Показать на модели» есть', async () => {
    // ключ B: менеджер и участник по матрице — на схеме подсвечиваются её процессы
    api(MC_ADMIN, {}, [KEY_B])
    renderLink('mc', [KEY_B])
    await userEvent.click(screen.getByRole('button', { name: 'Инженер' }))
    const dialog = await screen.findByRole('dialog', { name: 'Инженер' })
    await within(dialog).findByRole('region', { name: 'Участвует' })
    expect(within(dialog).queryByRole('region', { name: 'Отвечает за результат' })).toBeNull()
    await userEvent.click(within(dialog).getByRole('link', { name: 'Показать на модели' }))
    expect(where()).toBe(`/mc/process-model?owner=${enc(KEY_B)}`)
  })

  it('у должности нет процессов — «Показать на модели» нет', async () => {
    api(MC_ADMIN, { [`GET /positions/${enc(KEY_B)}`]: () => json(position(KEY_B, [])) }, [KEY_B])
    renderLink('mc', [KEY_B])
    await userEvent.click(screen.getByRole('button', { name: 'Инженер' }))
    const dialog = await screen.findByRole('dialog', { name: 'Инженер' })
    expect(
      await within(dialog).findByRole('link', { name: 'Открыть карточку должности' }),
    ).toBeVisible()
    await waitFor(() => expect(within(dialog).queryByText('Загрузка…')).toBeNull())
    expect(within(dialog).queryByRole('link', { name: 'Показать на модели' })).toBeNull()
  })

  it('«Риски» (УК, admin): один риск — одна строка с ролями обоих ключей, сортировка по зоне', async () => {
    api(MC_ADMIN)
    renderLink('mc')
    const dialog = await openMerged()
    await userEvent.click(within(dialog).getByRole('tab', { name: 'Риски' }))

    const table = await within(dialog).findByRole('table', { name: 'Риски должности' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getAllByRole('cell')[0].textContent)).toEqual([
      'Р-7',
      'Р-12',
      'Р-3',
    ])
    expect(within(rows[0]).getByText('Владелец риска')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Ответственный за мероприятие')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Красная')).toBeInTheDocument()

    await userEvent.click(within(rows[0]).getByRole('link', { name: 'Риск Р-7: карточка' }))
    expect(where()).toBe('/mc/risks/Р-7')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('переход к процессу закрывает окно и открывает карточку процесса', async () => {
    api(MC_ADMIN)
    renderLink('mc')
    const dialog = await openMerged()
    const owner = await within(dialog).findByRole('region', { name: 'Отвечает за результат' })
    await userEvent.click(within(owner).getByRole('link', { name: 'Технический надзор' }))

    expect(where()).toBe('/mc/processes?process=2.2.1')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('«Открыть карточку должности» — в справочник «Структура» по первому ключу', async () => {
    api(MC_ADMIN)
    renderLink('mc')
    const dialog = await openMerged()
    await userEvent.click(within(dialog).getByRole('link', { name: 'Открыть карточку должности' }))

    expect(where()).toBe(`/mc/structure?position=${enc(KEY_A)}`)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('Застройщик: вкладка «Риски» своего контура (ADR-39)', async () => {
    const fetchMock = api(MC_ADMIN)
    renderLink('developer')
    const dialog = await openMerged()
    await userEvent.click(within(dialog).getByRole('tab', { name: 'Риски' }))
    const table = await within(dialog).findByRole('table', { name: 'Риски должности' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/risk/positions/'))).toBe(
      true,
    )
    await userEvent.click(within(table).getByRole('link', { name: 'Риск Р-7: карточка' }))
    expect(where()).toBe('/developer/risks/Р-7')
  })

  it('PositionLink открывает окно по одному ключу', async () => {
    const fetchMock = api(testUser({ developer: 'admin', mc: 'viewer' }), {}, [KEY_B])
    renderLink('mc', [KEY_B])
    await userEvent.click(screen.getByRole('button', { name: 'Инженер' }))

    const dialog = await screen.findByRole('dialog', { name: 'Инженер' })
    expect(await within(dialog).findByRole('region', { name: 'Участвует' })).toBeVisible()
    // гость в УК видит риски должности для чтения (ADR-22)
    expect(within(dialog).getByRole('tab', { name: 'Риски' })).toBeVisible()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(enc(KEY_A)))).toBe(false)
  })
  describe('раздел «Подчинение»', () => {
    const subRegion = (dialog: HTMLElement) =>
      within(dialog).findByRole('region', { name: 'Подчинение' })
    /** Значение строки раздела по её подписи («Административное:» и т. п.). */
    const valueOf = (region: HTMLElement, label: string) =>
      within(region).getByText(label).closest('div')?.querySelector('dd') as HTMLElement

    it('три вида подчинения над вкладками: должность (департамент · блок), без блока — только департамент', async () => {
      api(MC_ADMIN)
      renderLink('mc')
      const dialog = await openMerged()
      const region = await subRegion(dialog)

      expect(valueOf(region, 'Административное:')).toHaveTextContent(
        'Синт-Руководитель направления (Синт-Департамент · Синт-Блок)',
      )
      expect(valueOf(region, 'Матричное:')).toHaveTextContent(
        'Синт-Функциональный руководитель (Синт-Департамент 2)',
      )
      const subordinates = within(valueOf(region, 'Матрично подчинены:'))
        .getAllByRole('listitem')
        .map((li) => li.textContent)
      expect(subordinates).toEqual([
        'Синт-Аналитик (Синт-Департамент · Синт-Блок)',
        'Синт-Помощник (Синт-Департамент 3 · Синт-Блок 3)',
      ])
      // раздел — над вкладками, должности текстом: без ссылок и кнопок внутри
      expect(
        region.compareDocumentPosition(within(dialog).getByRole('tab', { name: 'Процессы' })) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
      expect(within(region).queryAllByRole('link')).toHaveLength(0)
      expect(within(region).queryAllByRole('button')).toHaveLength(0)
    })

    it('один запрос на все ключи слитой должности', async () => {
      const fetchMock = api(MC_ADMIN)
      renderLink('mc')
      const dialog = await openMerged()
      await subRegion(dialog)
      await within(dialog).findByRole('region', { name: 'Отвечает за результат' })

      const calls = fetchMock.mock.calls.filter(([url]) =>
        String(url).includes('/orgchart/subordination'),
      )
      expect(calls.map(([url]) => String(url))).toEqual([`/api/v1${subUrl([KEY_A, KEY_B])}`])
    })

    it('правило «по структуре» — пометка рядом с административным руководителем', async () => {
      api(MC_ADMIN, {
        [`GET ${subUrl([KEY_A, KEY_B])}`]: () =>
          json({ ...SUBORDINATION, admin_rule: 'structure' }),
      })
      renderLink('mc')
      const region = await subRegion(await openMerged())

      expect(valueOf(region, 'Административное:')).toHaveTextContent(
        'Синт-Руководитель направления (Синт-Департамент · Синт-Блок) — по структуре',
      )
    })

    it('корень: «Акционер / руководство»; нет матричных связей — «нет»', async () => {
      api(MC_ADMIN, {
        [`GET ${subUrl([KEY_A, KEY_B])}`]: () =>
          json({ admin: null, admin_rule: 'root', matrix: [], matrix_subordinates: [] }),
      })
      renderLink('mc')
      const region = await subRegion(await openMerged())

      expect(valueOf(region, 'Административное:')).toHaveTextContent('Акционер / руководство')
      expect(valueOf(region, 'Матричное:')).toHaveTextContent('нет')
      expect(valueOf(region, 'Матрично подчинены:')).toHaveTextContent('нет')
    })

    it('404: «Должности нет в текущей оргструктуре» вместо видов подчинения', async () => {
      api(MC_ADMIN, {
        [`GET ${subUrl([KEY_A, KEY_B])}`]: () =>
          problem(404, 'Должность не найдена в текущей оргструктуре'),
      })
      renderLink('mc')
      const dialog = await openMerged()
      const region = await subRegion(dialog)

      expect(within(region).getByText('Должности нет в текущей оргструктуре')).toBeVisible()
      expect(within(region).queryByText('Административное:')).toBeNull()
      // процессы при этом остаются
      expect(
        await within(dialog).findByRole('region', { name: 'Отвечает за результат' }),
      ).toBeVisible()
    })

    it('«Юридическое:» у admin: должности со ставками отбираются по всем ключам', async () => {
      const fetchMock = api(MC_ADMIN, {
        [`GET ${legalUrl([KEY_A, KEY_B])}`]: () => json(LEGAL),
      })
      renderLink('mc')
      const region = await subRegion(await openMerged())

      const legal = await waitFor(() => {
        const value = valueOf(region, 'Юридическое:')
        expect(value).toBeTruthy()
        return value
      })
      await waitFor(() =>
        expect(
          within(legal)
            .getAllByRole('listitem')
            .map((li) => li.textContent),
        ).toEqual([
          'ООО Синт-Юрлицо · Синт-Подразделение · Синт-Юрист · ставки: 1,5',
          'ООО Синт-Юрлицо 2 · Синт-Юрист 2 · ставки: —',
        ]),
      )
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
        `/api/v1${legalUrl([KEY_A, KEY_B])}`,
      )
    })

    it('admin: нет связанных юридических должностей — «Нет юридических должностей»', async () => {
      api(MC_ADMIN, { [`GET ${legalUrl([KEY_A, KEY_B])}`]: () => json([]) })
      renderLink('mc')
      const region = await subRegion(await openMerged())

      await waitFor(() =>
        expect(valueOf(region, 'Юридическое:')).toHaveTextContent('Нет юридических должностей'),
      )
    })

    it('гость: «Юридическое:» для чтения (ADR-22)', async () => {
      api(testUser({ developer: 'admin', mc: 'viewer' }), {
        [`GET ${legalUrl([KEY_A, KEY_B])}`]: () => json(LEGAL),
      })
      renderLink('mc')
      const region = await subRegion(await openMerged())

      expect(within(region).getByText('Административное:')).toBeVisible()
      await waitFor(() =>
        expect(valueOf(region, 'Юридическое:')).toHaveTextContent('Синт-Юрист 2 · ставки: —'),
      )
    })
  })
})
