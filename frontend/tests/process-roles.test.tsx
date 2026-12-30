import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessModel, RolesFill } from '../src/api/processModel'
import type { ProcessNode, ProcessRoleRow } from '../src/api/processes'
import { ProcessImportReport } from '../src/features/imports/ProcessImportReport'
import { modelChecks, type CheckKind, type ChecksInput } from '../src/features/process-model/checks'
import {
  mergeRoles,
  repeatedRole,
  rolesEditText,
  roleRow,
  roleRowName,
  sameRoles,
} from '../src/features/processes/roles'
import { modelNode } from './fixtures/processModel'
import {
  conditionsReport,
  flowsReport,
  pointsReport,
  positionsTreeFixture,
  rolesReport,
  stagesReport,
  toTree,
} from './fixtures/processes'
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

/** Роли процесса (спринт 57, ADR-46). Данные синтетические: «Синт-…». */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const role = (
  code: ProcessRoleRow['role'],
  key: string,
  position: string,
  extra: Partial<ProcessRoleRow> = {},
): ProcessRoleRow => ({
  role: code,
  position_key: key,
  keys: [key],
  position,
  label: `${position} — Синт-Блок — Синт-Департамент`,
  text: `${position} — Синт-Иванов И.И.`,
  in_orgchart: true,
  vacant: false,
  ...extra,
})

const GONE = role('informed', 'gone', 'Синт-Архивариус', {
  text: 'Синт-Архивариус',
  in_orgchart: false,
})
const ROLES = [
  role('executor', 'tn-chief', 'Главный инженер'),
  role('participant', 'synt-1', 'Синт-Аналитик', {
    text: 'Синт-Аналитик — вакансия',
    vacant: true,
  }),
  role('participant', 'synt-2', 'Синт-Юрист'),
  GONE,
]

// ---------- набор ролей ----------

describe('набор ролей', () => {
  it('место — из подписи должности; у подписи без места — пусто', () => {
    expect(roleRow(ROLES[0]).place).toBe('Синт-Блок — Синт-Департамент')
    expect(roleRowName(roleRow({ ...ROLES[0], label: 'Главный инженер' }))).toBe('Главный инженер')
  })

  it('повтор — та же роль и любой из ключей слитой должности; другая роль — не повтор', () => {
    const rows = [roleRow({ ...ROLES[0], keys: ['tn-chief', 'tn-chief-2'] })]
    expect(repeatedRole(rows, 'executor', ['tn-chief-2'])).toMatch(/уже есть в роли «Исполняет»/)
    expect(repeatedRole(rows, 'informed', ['tn-chief'])).toBeNull()
    expect(repeatedRole(rows, 'executor', ['other'])).toBeNull()
  })

  it('порядок строк — не изменение, другая роль той же должности — изменение', () => {
    const rows = ROLES.map(roleRow)
    expect(sameRoles(rows, [...rows].reverse())).toBe(true)
    expect(sameRoles(rows, rows.slice(1))).toBe(false)
    expect(sameRoles(rows, [{ ...rows[0], role: 'informed' }, ...rows.slice(1)])).toBe(false)
  })

  it('слияние: свои добавления и удаления — поверх свежего набора; ключ слитой должности — та же', () => {
    const [chief, analyst, lawyer] = ROLES.map(roleRow)
    const added = roleRow(role('informed', 'mine', 'Синт-Моя'))
    const foreign = roleRow(role('executor', 'foreign', 'Синт-Чужая'))
    const names = (rows: ReturnType<typeof mergeRoles>) => rows.map((r) => `${r.role}:${r.key}`)
    // я снял analyst и добавил mine; другой снял lawyer и добавил foreign
    expect(
      names(
        mergeRoles([chief, analyst, lawyer], [chief, lawyer, added], [chief, analyst, foreign]),
      ),
    ).toEqual(['executor:tn-chief', 'executor:foreign', 'informed:mine'])
    // другой добавил ту же должность другим ключом слитой — второй строки нет
    const twin = { ...added, key: 'mine-2', keys: ['mine', 'mine-2'] }
    expect(names(mergeRoles([chief], [chief, added], [chief, twin]))).toEqual([
      'executor:tn-chief',
      'informed:mine-2',
    ])
    expect(sameRoles([added], [twin])).toBe(true)
  })

  it('история: коды ролей — подписями только в начале строк', () => {
    expect(rolesEditText('executor: Синт-А — Б\ninformed: Синт executor: В')).toBe(
      'Исполняет: Синт-А — Б\nИнформируется: Синт executor: В',
    )
    expect(rolesEditText(null)).toBeNull()
  })
})

// ---------- карточка ----------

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
const FILL: RolesFill = {
  roles: 0,
  processes: 0,
  rows_unlinked: 0,
  positions_missing: 0,
  processes_missing: 0,
  type_links: 0,
  items: [],
}
type Handlers = Parameters<typeof mockApi>[0]

function api({
  roles = ROLES,
  user = 'admin',
  contour = 'developer',
  extra = {},
}: {
  roles?: ProcessRoleRow[]
  user?: TestRole
  contour?: 'developer' | 'mc'
  extra?: Handlers
} = {}) {
  const patches: unknown[] = []
  /** роли на сервере: тест меняет их за другого пользователя */
  const server = { roles }
  const tree = (): ProcessNode[] =>
    toTree([
      modelNode('2', 'Синт-Тип'),
      modelNode('2.1', 'Синт-Процесс', {
        owner: 'Синт-Директор — Синт-Петров П.П.',
        roles: server.roles,
      }),
    ])
  const fetchMock = mockApi({
    'GET /auth/me': () => json(testUser({ [contour]: user })),
    'GET /processes/tree': () => json(tree()),
    'GET /process-model': () => json(EMPTY),
    'GET /processes/2.1/positions': () => json([]),
    'GET /processes/2.1': () => json(tree()[0].children[0]),
    'GET /processes/2.1/history': () =>
      json([
        {
          id: 1,
          process_number: '2.1',
          field: 'roles',
          version: 2,
          old_value: null,
          new_value: 'executor: Синт-Инженер — Синт-Блок\ninformed: Синт-Юрист',
          via_person: null,
          author: 'synt',
          created_at: '2026-12-28T09:00:00+03:00',
        },
      ]),
    'GET /risk/processes': () => json([]),
    'GET /structure/tree': () => json([]),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
    'GET /orgchart/positions-tree': () => json(positionsTreeFixture()),
    'PATCH /processes/2.1': (init) => {
      patches.push(JSON.parse(String(init?.body)))
      return json(tree()[0].children[0])
    },
    ...extra,
  })
  return { patches, fetchMock, server }
}

const CARD = '/developer/processes?process=2.1'
const block = async (card: HTMLElement) =>
  within(await processTab(card, 'Этапы и роли')).getByRole('region', { name: 'Роли процесса' })
const openEdit = async () => {
  renderApp(CARD)
  const card = await processCard('Синт-Процесс')
  await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
  return { card, region: await block(card) }
}
const group = (region: HTMLElement, name: string) => within(region).getByRole('group', { name })
/** Открыть окно выбора и раскрыть дерево до должностей. */
async function openPicker(region: HTMLElement, label: string) {
  await userEvent.click(
    within(region).getByRole('button', { name: `Добавить должность: ${label}` }),
  )
  const picker = await screen.findByRole('dialog', { name: `${label}: выбор должности` })
  await userEvent.type(
    await within(picker).findByRole('searchbox', { name: 'Поиск по должности или ФИО' }),
    'техн',
  )
  return picker
}
const choose = async (region: HTMLElement, label: string, position: RegExp) => {
  const picker = await openPicker(region, label)
  await userEvent.click(within(picker).getByRole('treeitem', { name: position }))
  await userEvent.click(within(picker).getByRole('button', { name: 'Выбрать' }))
}

describe('карточка процесса: роли', () => {
  it('гость: владелец и три группы с ФИО и пометками, без правки', async () => {
    api({ user: 'viewer' })
    renderApp(CARD)
    const card = await processCard('Синт-Процесс')
    const region = await block(card)
    expect(
      within(region)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['Владеет', 'Исполняет', 'Участвует', 'Информируется'])
    expect(group(region, 'Владеет')).toHaveTextContent('Синт-Директор — Синт-Петров П.П.')
    expect(group(region, 'Исполняет')).toHaveTextContent('Главный инженер — Синт-Иванов И.И.')
    const participants = within(group(region, 'Участвует')).getAllByRole('listitem')
    expect(participants).toHaveLength(2)
    // вакансия — один раз, меткой
    expect(participants[0]).toHaveTextContent(/^Синт-Аналитик ВакансияСинт-Блок/)
    expect(group(region, 'Информируется')).toHaveTextContent('Нет в оргструктуре')
    expect(within(region).queryByRole('button', { name: /Добавить|Удалить/ })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Редактировать' })).toBeNull()
  })

  it('два исполнителя и информируемый: тело PATCH — весь набор, пропавшая должность остаётся', async () => {
    const { patches } = api({ roles: [GONE] })
    const { card, region } = await openEdit()
    expect(group(region, 'Владеет')).toHaveTextContent('Владелец меняется на вкладке «Основное»')
    expect(within(card).getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    await choose(region, 'Исполняет', /Главный инженер/)
    await choose(region, 'Исполняет', /Инспектор/)
    await choose(region, 'Информируется', /Руководитель направления/)
    const executors = within(group(region, 'Исполняет')).getAllByRole('listitem')
    expect(executors.map((li) => li.textContent)).toEqual([
      expect.stringContaining('Главный инженер — Синт-Петрова А.С.'),
      expect.stringMatching(/^Инспектор Вакансия/),
    ])
    expect(executors[1]).toHaveTextContent('Блок А — Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(patches).toEqual([
        {
          roles: [
            { role: 'informed', position_key: 'gone' },
            { role: 'executor', position_key: 'tn-chief' },
            { role: 'executor', position_key: 'tn-inspector' },
            { role: 'informed', position_key: 'tn-lead' },
          ],
        },
      ]),
    )
    // ФИО — только на экране
    expect(window.localStorage).toHaveLength(0)
    expect(window.sessionStorage).toHaveLength(0)
  })

  it('повтор должности в роли: окно не закрывается и объясняет; в другой роли — можно', async () => {
    api()
    const { region } = await openEdit()
    const picker = await openPicker(region, 'Исполняет')
    const chief = within(picker).getByRole('treeitem', { name: /Главный инженер/ })
    await userEvent.dblClick(chief)
    expect(within(picker).getByRole('alert')).toHaveTextContent(
      'Эта должность уже есть в роли «Исполняет» — выберите другую',
    )
    expect(within(picker).getByRole('button', { name: 'Выбрать' })).toBeDisabled()
    await userEvent.keyboard('{Enter}')
    expect(picker).toBeInTheDocument()
    await userEvent.click(within(picker).getByRole('treeitem', { name: /Инспектор/ }))
    expect(within(picker).queryByRole('alert')).toBeNull()
    await userEvent.click(within(picker).getByRole('button', { name: 'Отмена' }))
    expect(within(group(region, 'Исполняет')).getAllByRole('listitem')).toHaveLength(1)

    await choose(region, 'Информируется', /Главный инженер/)
    expect(within(group(region, 'Информируется')).getAllByRole('listitem')).toHaveLength(2)
  })

  it('удаление: фокус на соседней строке, после последней — на «Добавить должность»', async () => {
    const { patches } = api()
    const { card, region } = await openEdit()
    const remove = (name: string) =>
      userEvent.click(within(region).getByRole('button', { name: `Удалить: Участвует — ${name}` }))
    await remove('Синт-Аналитик — Синт-Блок — Синт-Департамент')
    expect(
      within(region).getByRole('button', {
        name: 'Удалить: Участвует — Синт-Юрист — Синт-Блок — Синт-Департамент',
      }),
    ).toHaveFocus()
    await remove('Синт-Юрист — Синт-Блок — Синт-Департамент')
    expect(
      within(region).getByRole('button', { name: 'Добавить должность: Участвует' }),
    ).toHaveFocus()
    expect(group(region, 'Участвует')).toHaveTextContent('Не указано')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(patches).toEqual([
        {
          roles: [
            { role: 'executor', position_key: 'tn-chief' },
            { role: 'informed', position_key: 'gone' },
          ],
        },
      ]),
    )
  })

  it('чужая роль появилась после входа в правку: сохраняются обе, об этом сказано', async () => {
    const { patches, server } = api({ roles: [ROLES[0]] })
    const { card, region } = await openEdit()
    await choose(region, 'Участвует', /Инспектор/)
    server.roles = [ROLES[0], ROLES[2]]
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(patches).toEqual([
        {
          roles: [
            { role: 'executor', position_key: 'tn-chief' },
            { role: 'participant', position_key: 'synt-2' },
            { role: 'participant', position_key: 'tn-inspector' },
          ],
        },
      ]),
    )
    // одно уведомление, а не два
    const note = await screen.findByText(/^Процесс сохранён\. Роли изменил кто-то ещё/)
    expect(note.parentElement!.children).toHaveLength(1)
  })

  it('чужое удаление не отменяется; без чужих правок об объединении не сказано', async () => {
    const { patches, server } = api()
    const { card, region } = await openEdit()
    await choose(region, 'Информируется', /Инспектор/)
    server.roles = ROLES.filter((r) => r.position_key !== 'synt-2')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    const keys = (patches[0] as { roles: { position_key: string }[] }).roles
    expect(keys.map((r) => r.position_key)).toEqual(['tn-chief', 'synt-1', 'gone', 'tn-inspector'])
    expect(await screen.findByText(/ваша и чужая правки объединены/)).toBeVisible()
  })

  it('то же самое уже сделал другой: записи нет, карточка показывает сервер', async () => {
    const { patches, server } = api()
    const { card, region } = await openEdit()
    await userEvent.click(
      within(region).getByRole('button', { name: /^Удалить: Участвует — Синт-Юрист/ }),
    )
    server.roles = ROLES.filter((r) => r.position_key !== 'synt-2')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText(/^Процесс сохранён/)).toBeVisible()
    expect(patches).toEqual([])
    await waitFor(() =>
      expect(within(card).getByRole('button', { name: 'Сохранить' })).toBeDisabled(),
    )
  })

  it('перечитать процесс не удалось: ничего не записано, введённое остаётся', async () => {
    let broken = false
    const { patches, server } = api({
      roles: [],
      extra: {
        'GET /processes/2.1': () =>
          broken ? problem(500, 'Синт-ошибка') : json(modelNode('2.1', 'Синт-Процесс')),
      },
    })
    const { card, region } = await openEdit()
    await choose(region, 'Участвует', /Инспектор/)
    broken = true
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    expect(await within(card).findByText('Синт-ошибка')).toBeVisible()
    expect(patches).toEqual([])
    expect(within(group(region, 'Участвует')).getAllByRole('listitem')).toHaveLength(1)
    // повтор после отказа проходит
    broken = false
    server.roles = []
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patches).toHaveLength(1))
  })

  it('двойное «Сохранить» — одна запись; на время запроса поля и кнопки ролей заблокированы', async () => {
    const patches: unknown[] = []
    let answer = () => {}
    api({
      extra: {
        'PATCH /processes/2.1': async (init) => {
          patches.push(init?.body)
          await new Promise<void>((resolve) => (answer = resolve))
          return json(modelNode('2.1', 'Синт-Процесс'))
        },
      },
    })
    const { card, region } = await openEdit()
    await choose(region, 'Участвует', /Инспектор/)
    await userEvent.dblClick(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(
      within(region).getByRole('button', { name: 'Добавить должность: Участвует' }),
    ).toBeDisabled()
    expect(within(region).getAllByRole('button', { name: /^Удалить: / })[0]).toBeDisabled()
    expect(within(card).getByLabelText('Название')).toBeDisabled()
    answer()
    expect(await screen.findByText('Процесс сохранён')).toBeVisible()
    expect(patches).toHaveLength(1)
  })

  it('черновик ролей не теряется при переходе между вкладками', async () => {
    const { patches } = api({ roles: [] })
    const { card, region } = await openEdit()
    await choose(region, 'Исполняет', /Инспектор/)
    for (const name of ['Основное', 'Документы', 'Схема']) {
      await userEvent.click(within(card).getByRole('tab', { name }))
      expect(within(card).getByRole('button', { name: 'Сохранить' })).toBeEnabled()
    }
    expect(group(await block(card), 'Исполняет')).toHaveTextContent('Инспектор')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(patches).toEqual([{ roles: [{ role: 'executor', position_key: 'tn-inspector' }] }]),
    )
  })

  it('повтор слитой должности через сотрудника: отказ в окне, другой ключ распознан по дереву', async () => {
    const tree = positionsTreeFixture()
    const chief = tree.departments[0].blocks[0].positions[0]
    chief.keys = ['tn-chief', 'tn-chief-2']
    api({
      extra: {
        'GET /orgchart/positions-tree': () => json(tree),
        [`GET /orgchart/people?q=${encodeURIComponent('Синт')}&limit=20`]: () =>
          json([
            {
              id: 5,
              fio: 'Синт-Петрова Анна Сергеевна',
              key: 'tn-chief-2',
              position: 'Главный инженер',
              department: 'Технический надзор',
              block: 'Руководство департамента',
            },
          ]),
      },
    })
    const { region } = await openEdit()
    await userEvent.click(
      within(region).getByRole('button', { name: 'Добавить должность: Исполняет' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Исполняет: выбор должности' })
    await userEvent.click(within(picker).getByRole('tab', { name: 'Поиск по сотруднику' }))
    await userEvent.type(within(picker).getByRole('combobox', { name: 'Сотрудник' }), 'Синт')
    await userEvent.click(await within(picker).findByRole('option', { name: /Синт-Петрова/ }))
    expect(await within(picker).findByRole('alert')).toHaveTextContent(
      'Эта должность уже есть в роли «Исполняет»',
    )
    expect(within(picker).getByRole('button', { name: 'Выбрать' })).toBeDisabled()
  })

  it('отказ сервера виден на вкладке, введённое остаётся', async () => {
    api({
      roles: [],
      extra: {
        'PATCH /processes/2.1': () =>
          problem(422, 'Должность не найдена в текущей оргструктуре контура'),
      },
    })
    const { card, region } = await openEdit()
    await choose(region, 'Участвует', /Инспектор/)
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    expect(
      await within(card).findByText('Должность не найдена в текущей оргструктуре контура'),
    ).toBeVisible()
    expect(within(group(region, 'Участвует')).getAllByRole('listitem')).toHaveLength(1)
  })

  it('новый владелец виден в «Владеет» до сохранения', async () => {
    api()
    const { card, region } = await openEdit()
    const main = await processTab(card, 'Основное')
    await userEvent.click(
      within(main).getByRole('button', { name: 'Выбрать из структуры: Владелец' }),
    )
    const picker = await screen.findByRole('dialog', { name: 'Владелец: выбор должности' })
    await userEvent.type(await within(picker).findByRole('searchbox'), 'инспектор')
    await userEvent.dblClick(within(picker).getByRole('treeitem', { name: /Инспектор/ }))
    await processTab(card, 'Этапы и роли')
    expect(group(region, 'Владеет')).toHaveTextContent('Инспектор — вакансия')
  })

  it('история правок: коды ролей — подписями', async () => {
    api()
    renderApp(CARD)
    const history = await processTab(await processCard('Синт-Процесс'), 'История правок')
    expect(await within(history).findByText('Роли процесса · версия 2')).toBeVisible()
    expect(history).toHaveTextContent('Исполняет: Синт-Инженер — Синт-Блок')
    expect(history).toHaveTextContent('Информируется: Синт-Юрист')
    expect(history).not.toHaveTextContent(/executor|informed/)
  })
})

// ---------- заполнение из функциональной матрицы ----------

const BUTTON = 'Роли из матрицы'
const TITLE = 'Заполнить роли из функциональной матрицы'
const PREVIEW = 'POST /process-model/roles/fill-from-matrix?dry_run=true'
const APPLY = 'POST /process-model/roles/fill-from-matrix?dry_run=false'

describe('заполнение ролей из функциональной матрицы', () => {
  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      process_number: `2.${i + 1}`,
      process_name: `Синт-Процесс ${i + 1}`,
      position_key: `k${i}`,
      label: `Синт-Должность ${i + 1}`,
    }))

  it.each(['admin', 'calc_user'] as const)('кнопка есть у роли %s', async (user) => {
    api({ user })
    renderApp('/developer/processes')
    const button = await screen.findByRole('button', { name: BUTTON })
    await waitFor(() => expect(button).toBeEnabled())
  })

  it.each([
    ['viewer', 'developer'],
    ['admin', 'mc'],
    ['calc_user', 'mc'],
  ] as const)('кнопки нет: %s, контур %s', async (user, contour) => {
    api({ user, contour })
    renderApp(`/${contour}/processes`)
    expect(await screen.findByRole('button', { name: 'Выгрузить Excel' })).toBeVisible()
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull()
  })

  it('предпросмотр, счётчики, сворачивание; после применения — число из ответа', async () => {
    const applied = vi.fn(() => json({ ...FILL, roles: 11, processes: 11 }))
    api({
      extra: {
        [PREVIEW]: () =>
          json({
            ...FILL,
            roles: 12,
            processes: 12,
            rows_unlinked: 3,
            positions_missing: 2,
            processes_missing: 1,
            type_links: 4,
            items: items(12),
          }),
        [APPLY]: applied,
      },
    })
    renderApp('/developer/processes')
    await userEvent.click(await screen.findByRole('button', { name: BUTTON }))
    const dialog = await screen.findByRole('dialog', { name: TITLE })
    expect(
      await within(dialog).findByText(/Добавится 12 ролей «Участвует» в 12 процессах/),
    ).toBeVisible()
    expect(dialog).toHaveTextContent('роль получит каждая')
    const skipped = within(dialog).getByRole('list', { name: 'Не войдут в заполнение' })
    expect(
      within(skipped)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Строки матрицы, у которых нет должности в справочнике: 3',
      'Должности матрицы, которых нет в текущей оргструктуре: 2',
      'Номера процессов из матрицы, которых нет в карте: 1',
      'Записи матрицы о типах процессов — у типа ролей нет: 4',
    ])
    const list = within(dialog).getByRole('list', { name: 'Добавляемые роли' })
    expect(list.children).toHaveLength(10)
    const toggle = within(dialog).getByRole('button', { name: 'Показать все процессы: 12' })
    await userEvent.click(toggle)
    expect(list.children).toHaveLength(12)
    expect(list).toHaveTextContent('2.12 Синт-Процесс 12Синт-Должность 12')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Свернуть список' }))
    expect(list.children).toHaveLength(10)

    expect(applied).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить роли' }))
    expect(
      await within(dialog).findByText('Добавлено: 11 ролей «Участвует» в 11 процессах.'),
    ).toBeVisible()
    expect(applied).toHaveBeenCalledTimes(1)
    expect(within(dialog).queryByRole('button', { name: 'Добавить роли' })).toBeNull()
  })

  const openFill = async () => {
    renderApp('/developer/processes')
    await userEvent.click(await screen.findByRole('button', { name: BUTTON }))
    return screen.findByRole('dialog', { name: TITLE })
  }
  const ONE = { ...FILL, roles: 1, processes: 1, items: items(1) }

  it('во время записи окно не закрыть; итог — сразу, с фокусом на «Закрыть», без второго предпросмотра', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const preview = vi.fn(() => json(ONE))
    let reading = false
    api({
      extra: {
        [PREVIEW]: preview,
        [APPLY]: async () => {
          await gate
          reading = true
          return json({ ...ONE, items: [] })
        },
        // перечитывание карты после записи не отвечает: итог его не ждёт
        'GET /risk/processes': () => (reading ? new Promise<Response>(() => undefined) : json([])),
      },
    })
    const dialog = await openFill()
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Добавить роли' }))
    expect(within(dialog).getByRole('button', { name: 'Добавляем…' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(dialog.parentElement as HTMLElement)
    expect(dialog).toBeInTheDocument()
    release()
    expect(await within(dialog).findByText(/^Добавлено: 1 роль/)).toBeVisible()
    const close = within(dialog).getByRole('button', { name: 'Закрыть' })
    await waitFor(() => expect(close).toHaveFocus())
    expect(preview).toHaveBeenCalledTimes(1)
    await userEvent.click(close)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ошибка предпросмотра и ошибка записи — в окне; повторить можно', async () => {
    let failing = true
    api({
      extra: {
        [PREVIEW]: () => (failing ? problem(500, 'Синт-сбой предпросмотра') : json(ONE)),
        [APPLY]: () => problem(500, 'Синт-сбой записи'),
      },
    })
    let dialog = await openFill()
    expect(await within(dialog).findByText('Синт-сбой предпросмотра')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Добавить роли' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    failing = false
    await userEvent.click(screen.getByRole('button', { name: BUTTON }))
    dialog = await screen.findByRole('dialog', { name: TITLE })
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Добавить роли' }))
    expect(await within(dialog).findByText('Синт-сбой записи')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Добавить роли' })).toBeEnabled()
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeEnabled()
  })

  it('после применения карточка процесса показывает новые роли', async () => {
    const { server } = api({
      roles: [],
      extra: {
        [PREVIEW]: () => json(ONE),
        [APPLY]: () => {
          server.roles = [ROLES[2]]
          return json({ ...ONE, items: [] })
        },
      },
    })
    const dialog = await openFill()
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Добавить роли' }))
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Закрыть' }))
    await userEvent.click(
      await screen.findByRole('button', { name: /Открыть карточку процесса 2\.1 / }),
    )
    const region = await block(await processCard('Синт-Процесс'))
    await waitFor(() => expect(group(region, 'Участвует')).toHaveTextContent('Синт-Юрист'))
  })

  it('добавлять нечего: сообщение и недоступная кнопка', async () => {
    api({ extra: { [PREVIEW]: () => json(FILL) } })
    renderApp('/developer/processes')
    await userEvent.click(await screen.findByRole('button', { name: BUTTON }))
    const dialog = await screen.findByRole('dialog', { name: TITLE })
    expect(await within(dialog).findByText(/^Добавлять нечего/)).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Добавить роли' })).toBeDisabled()
  })
})

// ---------- проверки модели ----------

describe('проверки модели: роли', () => {
  const input = (
    roles: ProcessModel['process_roles'],
    owners: ProcessModel['owners_missing'] = [],
  ): ChecksInput => ({
    tree: toTree([
      modelNode('2', 'Синт-Тип'),
      modelNode('2.1', 'Синт-А'),
      modelNode('2.1.1', 'Синт-Б'),
    ]),
    flows: [],
    outputs: [],
    points: [],
    links: [],
    processRoles: roles,
    ownersMissing: owners,
  })
  const row = (number: string, roles: ProcessRoleRow[], missing = false) => ({
    process_number: number,
    roles,
    process_missing: missing,
  })
  const found = (data: ChecksInput, kind: CheckKind) =>
    modelChecks(data)
      .warnings.filter((g) => g.kind === kind)
      .flatMap((g) => g.items.map((i) => [i.number, i.text, i.tab]))
  const FULL = [row('2.1', [ROLES[0]]), row('2.1.1', [ROLES[0]])]

  it('исправные данные — ни одной из трёх проверок', () => {
    for (const kind of ['no-executor', 'role-missing', 'owner-missing'] as const)
      expect(found(input(FULL), kind)).toEqual([])
  })

  it('процесс без исполнителя: другая роль не заменяет, тип не проверяется', () => {
    expect(found(input([FULL[0], row('2.1.1', [ROLES[2]])]), 'no-executor')).toEqual([
      ['2.1.1', 'Исполнитель не указан', 'stages'],
    ])
    expect(found(input([]), 'no-executor').map(([number]) => number)).toEqual(['2.1', '2.1.1'])
  })

  it('должности роли нет в оргструктуре: с ролью; удалённый процесс не в счёт', () => {
    const data = input([row('2.1', [ROLES[0], GONE]), FULL[1], row('9.9', [GONE], true)])
    expect(found(data, 'role-missing')).toEqual([
      ['2.1', 'Информируется: Синт-Архивариус — Синт-Блок — Синт-Департамент', 'stages'],
    ])
  })

  it('владельца нет в оргструктуре: должность и текст, тип тоже; ведёт на «Основное»', () => {
    const data = input(FULL, [
      { process_number: '2', position_key: 'x', label: 'Синт-Глава' },
      { process_number: '2.1', position_key: null, label: null },
    ])
    expect(found(data, 'owner-missing')).toEqual([
      ['2', 'Владелец: Синт-Глава', 'main'],
      ['2.1', 'Владелец записан текстом, должность не выбрана', 'main'],
    ])
  })

  it('панель: строки открывают карточку на своей вкладке, в том числе карточку типа', async () => {
    api({
      extra: {
        'GET /process-model': () =>
          json({
            ...EMPTY,
            owners_missing: [{ process_number: '2', position_key: 'x', label: 'Синт-Глава' }],
          }),
        'GET /processes/2/positions': () => json([]),
        'GET /processes/2': () => json(modelNode('2', 'Синт-Тип')),
      },
    })
    renderApp('/developer/process-model')
    await screen.findByRole('region', { name: 'Не связаны' })
    const side = await openModelPanel('Проверка модели')
    const press = (name: string, title: RegExp) =>
      userEvent.click(
        within(within(side).getByRole('region', { name })).getByRole('button', { name: title }),
      )
    await press('Владельца нет в оргструктуре', /Синт-Тип/)
    const type = await processCard('Синт-Тип')
    expect(within(type).getByRole('tab', { name: 'Основное' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await userEvent.click(within(type).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await press('Процесс без исполнителя', /Синт-Процесс/)
    const card = await processCard('Синт-Процесс')
    expect(within(card).getByRole('region', { name: 'Роли процесса' })).toBeInTheDocument()
  })
})

// ---------- загрузка карты ----------

describe('отчёт загрузки карты: роли', () => {
  const show = (roles: ReturnType<typeof rolesReport>) =>
    render(
      <ProcessImportReport
        report={{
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
          roles,
        }}
      />,
    )
  const card = () => screen.getByRole('region', { name: 'Роли' })

  it('листа нет — роли сохранены', () => {
    show(rolesReport())
    expect(card()).toHaveTextContent('Лист «Роли» не найден — роли процессов сохранены.')
  })

  it('снимаемые роли — предупреждением, их процессы первыми; длинный список свёрнут', async () => {
    const changed = Array.from({ length: 12 }, (_, i) => ({
      number: `2.${i + 1}`,
      added: 1,
      removed: i === 11 ? 3 : 0,
    }))
    show(
      rolesReport({
        sheet: true,
        applied: true,
        added: 12,
        removed: 3,
        processes_changed: 12,
        changed,
      }),
    )
    expect(card()).toHaveTextContent('Добавлено ролей: 12 · снято: 3 · процессов изменено: 12.')
    expect(card()).toHaveTextContent('Снимаются роли, которых нет на листе: 3.')
    const rows = () => within(card()).getAllByRole('row').slice(1)
    expect(rows()).toHaveLength(10)
    expect(rows()[0]).toHaveTextContent('2.1213')
    await userEvent.click(within(card()).getByRole('button', { name: 'Показать все: 12' }))
    expect(rows()).toHaveLength(12)
    expect(screen.queryByText(/совпадают с текущей картой/)).toBeNull()
  })

  it('у каждого кода ошибки есть текст', () => {
    const codes = [
      'bad_header',
      'number_not_text',
      'bad_number',
      'type_role',
      'no_process',
      'no_position',
      'unknown_position',
      'ambiguous_position',
      'no_role',
      'role_not_text',
      'bad_role',
      'owner_role',
      'duplicate',
      'too_many',
    ]
    show(rolesReport({ sheet: true, errors: codes.map((code, i) => ({ row: i + 2, code })) }))
    expect(card()).toHaveTextContent('В листе ошибки — роли процессов не изменены.')
    const list = within(card()).getByRole('list', { name: 'Ошибки листа «Роли»' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(codes.length)
    for (const code of codes) expect(list).not.toHaveTextContent(code)
  })
})
