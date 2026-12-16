import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type {
  ControlPoint,
  ControlPointIn,
  ProcessPoint,
  ProcessPointIn,
} from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  KEY_BUILD,
  KEY_BUILD_2,
  positionFixture,
} from '../fixtures/processModel'

/**
 * Контрольные точки (спринт 38, ADR-28) — демо спринта целиком: точка «Решение» в справочнике →
 * у процесса с ответственным → маркер на схеме → панель точек → подсветка → окно должности;
 * удаление точки с привязками — с подтверждением числа. API мокается, справочник и привязки —
 * в памяти; данные синтетические («Синт-…»).
 */

const USER = {
  login: 'hr',
  full_name: 'Синт-Пользователь Один',
  role: 'admin',
  is_admin: true,
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'admin',
    },
  ],
}
const GUEST = {
  ...USER,
  login: 'guest',
  role: 'viewer',
  is_admin: false,
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'viewer',
    },
  ],
}

const POINT = 'Синт-Решение инвестиционного комитета'
const DESCRIPTION = 'Синт-описание: решение по бюджету'
const NOTE = 'Синт-примечание: согласовать с Синт-Ивановым'
/** Подпись должности по оргструктуре (`responsible`) — без ФИО. */
const BUILD_LABEL = 'синт-директор по строительству — Синт-блок — Синт-департамент строительства'
const BUILD_TEXT = 'синт-директор по строительству — Синт-Сидоров С.С.'
/** Свободные тексты и ФИО: только на экране — не в адресе, хранилищах, запросах и консоли. */
const PRIVATE = [POINT, DESCRIPTION, NOTE, 'Синт-Иванов', 'Синт-Петров']

const flatten = (nodes: ProcessNode[]): ProcessNode[] =>
  nodes.flatMap((p) => [p, ...flatten(p.children)])

/** Дерево должностей окна выбора: директор по строительству (ключ `KEY_BUILD`). */
const POSITIONS_TREE = {
  import: { id: 1, file_name: 'оргструктура.xlsx', structure_date: '2026-12-01' },
  departments: [
    {
      name: 'Синт-департамент строительства',
      blocks: [
        {
          id: 'b1',
          name: 'Синт-блок',
          positions: [
            {
              key: KEY_BUILD,
              keys: [KEY_BUILD, KEY_BUILD_2],
              name: 'Синт-Директор по строительству',
              employees: [{ fio: 'Синт-Иванов Иван Иванович' }],
            },
          ],
        },
      ],
    },
  ],
}

interface State {
  points: ControlPoint[]
  links: ProcessPoint[]
  /** запросы на изменение: метод и путь (с query) */
  calls: string[]
  /** все запросы: путь с query и тело */
  sent: string[]
}

async function mockApi(page: Page, user: unknown = USER): Promise<State> {
  const tree = analysisTreeFixture()
  const all = flatten(tree)
  const state: State = { points: [], links: [], calls: [], sent: [] }
  const prefs = new Map<string, unknown>()
  const uses = (id: number) => state.links.filter((l) => l.control_point_id === id).length
  const pointsOut = () => state.points.map((p) => ({ ...p, uses: uses(p.id) }))
  /** Точки должности: ответственная или владелец процесса без ответственного. */
  const positionPoints = (key: string) =>
    state.links.flatMap((link) => {
      const process = all.find((p) => p.number === link.process_number)
      const point = state.points.find((p) => p.id === link.control_point_id)
      const via =
        link.responsible_key === key
          ? 'responsible'
          : !link.responsible_key && process?.owner_key === key
            ? 'owner'
            : null
      if (!point || !via) return []
      return [
        {
          process_number: link.process_number,
          process_name: process?.name ?? null,
          map_code: process?.map_code ?? null,
          control_point_id: point.id,
          name: point.name,
          kind: point.kind,
          via,
        },
      ]
    })
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = decodeURIComponent(url.pathname.replace('/api/v1', ''))
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    state.sent.push(`${method} ${url.pathname}${url.search} ${request.postData() ?? ''}`)
    if (method !== 'GET') state.calls.push(`${method} ${path}${url.search}`)
    if (path === '/auth/me') return json(user)
    if (path === '/maturity/levels') return json([])
    if (path === '/me/ui-preferences')
      return json([...prefs].map(([key, value]) => ({ key, value, updated_at: '2026-12-06' })))
    if (path.startsWith('/me/ui-preferences/') && method === 'PUT') {
      const key = path.slice('/me/ui-preferences/'.length)
      prefs.set(key, request.postDataJSON())
      return json({ key, value: prefs.get(key), updated_at: '2026-12-06' })
    }
    if (path === '/processes/tree') return json(tree)
    if (path === '/process-model')
      return json({
        flows: analysisFlowsFixture(),
        control_points: pointsOut(),
        process_points: state.links,
      })
    if (path === '/process-model/control-points' && method === 'POST') {
      const body = request.postDataJSON() as ControlPointIn
      const point: ControlPoint = {
        id: state.points.length + 1,
        name: body.name,
        kind: body.kind,
        description: body.description ?? null,
        sort: state.points.length + 1,
        uses: 0,
      }
      state.points.push(point)
      return json(point, 201)
    }
    const removePoint = /^\/process-model\/control-points\/(\d+)$/.exec(path)
    if (removePoint && method === 'DELETE') {
      const id = Number(removePoint[1])
      const n = uses(id)
      if (n > 0 && url.searchParams.get('confirm') !== 'true')
        return json({ status: 409, detail: `Точка привязана к процессам: ${n}`, uses: n }, 409)
      state.points = state.points.filter((p) => p.id !== id)
      state.links = state.links.filter((l) => l.control_point_id !== id)
      return route.fulfill({ status: 204 })
    }
    const own = /^\/process-model\/processes\/([^/]+)\/control-points$/.exec(path)
    if (own && method === 'PUT') {
      const number = own[1]
      const items = (request.postDataJSON() as { items: ProcessPointIn[] }).items
      const next = items.map((item, sort): ProcessPoint => ({
        id: 100 + state.links.length + sort,
        process_number: number,
        control_point_id: item.control_point_id,
        responsible_key: item.responsible_key ?? null,
        responsible: item.responsible_key === KEY_BUILD ? BUILD_LABEL : null,
        responsible_text: item.responsible_key === KEY_BUILD ? BUILD_TEXT : null,
        note: item.note ?? null,
        sort,
        process_missing: false,
      }))
      state.links = [...state.links.filter((l) => l.process_number !== number), ...next]
      return json(next)
    }
    if (path === '/orgchart/positions-tree') return json(POSITIONS_TREE)
    if (path.startsWith('/orgchart/subordination')) return json({ detail: 'Нет' }, 404)
    const position = /^\/positions\/(.+)$/.exec(path)
    if (position)
      return json({ ...positionFixture(position[1]), control_points: positionPoints(position[1]) })
    if (/^\/processes\/[^/]+\/(positions|history|links|maturity\/history)$/.test(path))
      return json([])
    const one = /^\/processes\/([^/]+)$/.exec(path)
    const found = one ? all.find((p) => p.number === one[1]) : undefined
    return found ? json(found) : json({ detail: 'Не найдено' }, 404)
  })
  return state
}

const node = (page: Page, number: string) => page.locator(`g[data-process="${number}"]`)
const lit = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('g[data-process]:not([data-dim])')]
      .map((el) => el.getAttribute('data-process') as string)
      .sort(),
  )
const side = (page: Page, name: string) => page.getByRole('complementary', { name })
/** Адрес (параметры раскодированы) и содержимое localStorage и sessionStorage. */
const stores = (page: Page) =>
  page.evaluate(() => {
    const dump = (storage: Storage) =>
      Array.from({ length: storage.length }, (_, i) => storage.key(i) as string)
        .map((key) => `${key}=${storage.getItem(key)}`)
        .join('\n')
    const url = new URL(location.href)
    return [
      url.pathname,
      ...[...url.searchParams].map(([k, v]) => `${k}=${v}`),
      JSON.stringify(history.state),
      dump(localStorage),
      dump(sessionStorage),
    ].join('\n')
  })

async function pick(page: Page, number: string) {
  await node(page, number).focus()
  await page.keyboard.press('Enter')
}

test('демо спринта 38: точка «Решение» → у процесса с ответственным → маркер → панель → подсветка → окно должности; удаление с подтверждением', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await mockApi(page)
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(29)
  const clean = async (step: string) => {
    const text = await stores(page)
    for (const value of PRIVATE) expect(text, `${step}: ${value}`).not.toContain(value)
  }
  // переключатель «Контрольные точки» включён по умолчанию (галочки — в расширенном виде)
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  await expect(page.getByRole('checkbox', { name: 'Контрольные точки' })).toBeChecked()

  // 1. справочник: новая точка «Решение»
  await page.getByRole('button', { name: 'Справочник точек' }).click()
  const dictionary = page.getByRole('dialog', { name: 'Справочник контрольных точек' })
  await expect(dictionary).toContainText('Точек пока нет')
  await dictionary.getByRole('button', { name: 'Новая точка' }).click()
  const form = page.getByRole('dialog', { name: 'Новая контрольная точка' })
  await form.getByLabel('Название').fill(POINT)
  await form.getByLabel('Вид').selectOption({ label: 'Решение' })
  await form.getByLabel('Описание').fill(DESCRIPTION)
  await form.getByRole('button', { name: 'Добавить' }).click()
  await expect(form).toHaveCount(0)
  await expect(dictionary).toContainText(POINT)
  await expect(dictionary).toContainText('Не привязана')
  await dictionary.getByRole('button', { name: 'Закрыть' }).click()
  await clean('справочник')

  // 2. карточка процесса 2.8, вкладка «Связи»: точка с ответственной должностью и примечанием
  await pick(page, '2.8')
  await side(page, 'Процесс 2.8').getByRole('button', { name: 'Открыть карточку' }).click()
  const card = page.getByRole('dialog', { name: 'Строительство' })
  // правка точек — в режиме правки карточки (ADR-40)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const section = card.getByRole('region', { name: 'Контрольные точки' })
  await expect(section).toContainText('Точек нет')
  await section.getByRole('button', { name: 'Изменить точки' }).click()
  await section.getByRole('button', { name: 'Добавить точку' }).click()
  await section.getByLabel('Точка 1', { exact: true }).selectOption({ label: `${POINT} · Решение` })
  await section.getByRole('button', { name: 'Выбрать ответственного: точка 1' }).click()
  const picker = page.getByRole('dialog', { name: 'Ответственный: выбор должности' })
  await picker.getByLabel('Поиск по должности или ФИО').fill('Директор')
  await picker.getByRole('treeitem', { name: /^Синт-Директор по строительству/ }).click()
  await picker.getByRole('button', { name: 'Выбрать' }).click()
  await section.getByLabel('Примечание 1', { exact: true }).fill(NOTE)
  await section.getByRole('button', { name: 'Сохранить' }).click()
  await expect(section).toContainText(`Ответственный: ${BUILD_TEXT}`)
  await expect(section).toContainText(NOTE)
  expect(state.calls).toContain('PUT /process-model/processes/2.8/control-points')
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await clean('карточка')

  // 3. маркер на схеме: ромб у узла 2.8
  await expect(node(page, '2.8').locator('[data-points="decision"]')).toHaveCount(1)
  await expect(page.getByRole('list', { name: 'Легенда схемы' })).toContainText('Решение')

  // 4. панель точек: точка → процесс → ответственный и владелец
  await page.getByRole('button', { name: 'Панель точек' }).click()
  const points = side(page, 'Контрольные точки')
  const region = points.getByRole('region', { name: POINT })
  await expect(region).toContainText('Д.8')
  await expect(region).toContainText(`Ответственный: ${BUILD_TEXT}`)
  await expect(region).toContainText(
    'Владелец процесса: Синт-Директор по строительству — Синт-Иванов И.И.',
  )

  // 5. подсветка по точке — из панели; в адресе только id
  await region.getByRole('button', { name: 'Подсветить' }).click()
  await expect.poll(() => lit(page)).toEqual(['2.8'])
  expect(new URL(page.url()).searchParams.get('cp')).toBe('1')
  await clean('подсветка')
  // ссылка с подсветкой восстанавливает её
  await page.reload()
  await expect.poll(() => lit(page)).toEqual(['2.8'])
  await expect(page.getByRole('combobox', { name: 'Подсветка' })).toHaveValue('point')

  // 6. окно должности: блок «Отвечает за контрольные точки»
  await pick(page, '2.8')
  const build = side(page, 'Процесс 2.8')
  await expect(build.getByRole('region', { name: 'Контрольные точки' })).toContainText(POINT)
  await build.getByRole('button', { name: /Синт-Директор по строительству/ }).click()
  const position = page.getByRole('dialog', { name: 'Синт-Директор по строительству' })
  const block = position.getByRole('region', { name: 'Отвечает за контрольные точки' })
  await expect(block).toContainText(POINT)
  await expect(block).toContainText('Строительство')
  await position.getByRole('button', { name: 'Закрыть' }).last().click()
  await clean('окно должности')

  // 7. удаление точки с привязками — окно называет число привязок
  await page.getByRole('button', { name: 'Справочник точек' }).click()
  await dictionary.getByRole('button', { name: `Удалить точку «${POINT}»` }).click()
  const confirm = page.getByRole('dialog', { name: 'Удалить контрольную точку?' })
  await expect(confirm).toContainText(
    'Точка привязана к процессам: 1. Удалить точку вместе с привязками?',
  )
  await confirm.getByRole('button', { name: 'Удалить с привязками' }).click()
  await expect(confirm).toHaveCount(0)
  expect(state.calls).toContain('DELETE /process-model/control-points/1?confirm=true')
  await dictionary.getByRole('button', { name: 'Закрыть' }).click()
  await expect(node(page, '2.8').locator('[data-points]')).toHaveCount(0)
  // точки больше нет — подсветка снята и `cp` убран из адреса
  await expect.poll(() => new URL(page.url()).searchParams.get('cp')).toBeNull()
  await clean('удаление')

  // запросы и консоль — без названий, описаний и примечаний (тела PUT/POST — к API, кроме них)
  const paths = state.sent.map((line) => decodeURIComponent(line.split(' ')[1]))
  for (const value of PRIVATE) for (const p of paths) expect(p).not.toContain(value)
  for (const line of logged) for (const value of PRIVATE) expect(line).not.toContain(value)
})

test('PDF схемы с подсветкой по точке: маркеры, имя файла — контур и дата', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await mockApi(page)
  state.points.push({
    id: 1,
    name: POINT,
    kind: 'decision',
    description: null,
    sort: 1,
    uses: 0,
  })
  state.links.push({
    id: 1,
    process_number: '2.9.1',
    control_point_id: 1,
    responsible_key: null,
    responsible: null,
    responsible_text: null,
    note: null,
    sort: 0,
    process_missing: false,
  })
  // та же точка у процесса без связей 2.10 — маркер у строки списка «Не связаны»
  state.links.push({
    id: 2,
    process_number: '2.10',
    control_point_id: 1,
    responsible_key: null,
    responsible: null,
    responsible_text: null,
    note: null,
    sort: 0,
    process_missing: false,
  })
  await page.goto('/developer/process-model?cp=1')
  // точка подпроцесса 2.9.1 — у его собственного узла, без подъёма к 2.9 (ADR-31)
  await expect.poll(() => lit(page)).toEqual(['2.9.1'])
  await expect(node(page, '2.9.1').locator('[data-points="decision"]')).toHaveCount(1)
  await expect(node(page, '2.9').locator('[data-points]')).toHaveCount(0)
  const row = page.getByRole('region', { name: 'Не связаны' }).locator('[data-unlinked="2.10"]')
  await expect(row.locator('[data-points="decision"]')).toHaveCount(1)
  // строка процесса точки не приглушена, строка другого процесса — приглушена
  const color = (number: string) =>
    page
      .locator(`[data-unlinked="${number}"]`)
      .evaluate((el) => getComputedStyle(el.querySelector('span:last-child') as Element).color)
  expect(await color('2.10')).not.toBe(await color('2.11'))
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  // окно «Выгрузить PDF» (спринт 40): A3, весь состав
  await page
    .getByRole('dialog', { name: 'Выгрузить PDF' })
    .getByRole('button', { name: 'Выгрузить' })
    .click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^Процессная_модель-Застройщик-\d{8}\.pdf$/)
  const bytes = readFileSync(await download.path())
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')
})

test('гость: справочник, панель точек и подсветка — для чтения; правки нет', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await mockApi(page, GUEST)
  state.points.push({ id: 1, name: POINT, kind: 'milestone', description: null, sort: 1, uses: 0 })
  state.links.push({
    id: 1,
    process_number: '2.3',
    control_point_id: 1,
    responsible_key: null,
    responsible: null,
    responsible_text: null,
    note: null,
    sort: 0,
    process_missing: false,
  })
  await page.goto('/developer/process-model')
  await expect(node(page, '2.3').locator('[data-points="milestone"]')).toHaveCount(1)
  await page.getByRole('button', { name: 'Справочник точек' }).click()
  const dictionary = page.getByRole('dialog', { name: 'Справочник контрольных точек' })
  await expect(dictionary).toContainText(POINT)
  await expect(dictionary.getByRole('button', { name: 'Новая точка' })).toHaveCount(0)
  await expect(dictionary.getByRole('button', { name: /^(Изменить|Удалить) точку/ })).toHaveCount(0)
  await dictionary.getByRole('button', { name: 'Закрыть' }).click()
  await page.getByRole('button', { name: 'Панель точек' }).click()
  await side(page, 'Контрольные точки').getByRole('button', { name: 'Подсветить' }).click()
  await expect.poll(() => lit(page)).toEqual(['2.3'])
  await pick(page, '2.3')
  await side(page, 'Процесс 2.3').getByRole('button', { name: 'Открыть карточку' }).click()
  const card = page.getByRole('dialog', { name: 'Проектирование' })
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const section = card.getByRole('region', { name: 'Контрольные точки' })
  await expect(section).toContainText(POINT)
  await expect(section).toContainText('Ответственный — владелец процесса')
  await expect(section.getByRole('button', { name: 'Изменить точки' })).toHaveCount(0)
  // изменения — только своя настройка вида (если была)
  expect(state.calls.filter((c) => !c.startsWith('PUT /me/ui-preferences/'))).toEqual([])
})
