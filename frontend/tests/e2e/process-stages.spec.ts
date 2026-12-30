import { expect, test, type Locator, type Page } from '@playwright/test'
import type { ProcessNode, ProcessRoleRow } from '../../src/api/processes'
import { flatten } from '../../src/features/processes/model'
import { artifact, processTreeFixture } from '../fixtures/processes'
import { condition } from '../fixtures/scenario'
import { gate, gateArtifact, intervals, STAGES } from '../fixtures/stages'
import { inspectLayout } from './support/collisions'
import { mockApi } from './support/mockApi'

/**
 * Спринт 56 (ADR-45): вкладка «Этапы и гейты» и вкладка «Этапы и роли» карточки процесса — без
 * горизонтальной прокрутки и наложений, поля и кнопки строки вровень. Спринт 57 (ADR-46): блок
 * «Роли процесса» с длинными должностями; действия карты с «Роли из матрицы». Данные — «Синт-…».
 */

const LONG = 'Синт-Заключение о возможности строительства на участке с длинным названием'

const LONG_POSITION =
  'Синт-Руководитель отдела по работе со строительными площадками, заселением и гарантийными обращениями'
const role = (
  code: ProcessRoleRow['role'],
  n: number,
  position: string,
  extra: Partial<ProcessRoleRow> = {},
): ProcessRoleRow => ({
  role: code,
  position_key: `synt-${n}`,
  keys: [`synt-${n}`],
  position,
  label: `${position} — Синт-Отдел по работе со строительными площадками — Синт-Департамент`,
  text: `${position} — Синт-Иванов И.И.`,
  in_orgchart: true,
  vacant: false,
  ...extra,
})
/** Длинные должности, вакансия и должность вне оргструктуры (спринт 57, ADR-46). */
const ROLES = [
  role('executor', 1, LONG_POSITION),
  role('executor', 2, `${LONG_POSITION} (вакансия)`, { vacant: true }),
  role('participant', 3, 'Синт-Юрист'),
  role('informed', 4, LONG_POSITION, { in_orgchart: false }),
]

async function mockStages(page: Page, roles: ProcessRoleRow[] = []) {
  await mockApi(page)
  const model = {
    flows: [],
    outputs: [],
    artifacts: [artifact(1, LONG), artifact(2, 'Синт-Акт')],
    parties: [],
    control_points: [],
    process_points: [],
    conditions: [condition(1, 'Синт-Класс', ['Синт-Бизнес', 'Синт-Комфорт'])],
    process_conditions: [],
    scenarios: [],
    stages: STAGES,
    gates: [
      gate(5, 71, 'G1', [
        gateArtifact(1, LONG, '2.2.1', { condition_value_ids: [11] }),
        gateArtifact(2, 'Синт-Акт', null),
      ]),
    ],
    process_stages: [],
    process_roles: [],
    owners_missing: [],
  }
  const withStages = (nodes: ProcessNode[]): ProcessNode[] =>
    nodes.map((p) => ({
      ...p,
      stages:
        p.number === '2.2.1'
          ? intervals([
              [71, 71],
              [73, 74],
            ])
          : [],
      roles: p.number === '2.2.1' ? roles : [],
      children: withStages(p.children),
    }))
  await page.route('**/api/v1/process-model', (route) => route.fulfill({ json: model }))
  await page.route('**/api/v1/processes/tree', (route) =>
    route.fulfill({ json: withStages(processTreeFixture()) }),
  )
}

async function expectClean(page: Page) {
  const report = await inspectLayout(page)
  expect(report.docOverflow, report.wide.join('\n')).toBeLessThanOrEqual(0)
  expect(report.overlaps).toEqual([])
  expect(report.offscreen).toEqual([])
  expect(report.clipped).toEqual([])
}

const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

/**
 * Элементы строки — на одном уровне и одной высоты. Замер — одним кадром: пока догружается шрифт,
 * окно по центру экрана сдвигается, и отдельные замеры попали бы в разные кадры.
 */
async function expectLevel(items: Locator[]) {
  const handles = await Promise.all(items.map((item) => item.elementHandle()))
  const boxes = await handles[0]!.evaluate(
    (_, all) =>
      all.map((el) => {
        const r = (el as Element).getBoundingClientRect()
        return { y: r.y, height: r.height }
      }),
    handles,
  )
  for (const b of boxes) {
    expect(Math.abs(b.y - boxes[0].y)).toBeLessThanOrEqual(1)
    expect(Math.abs(b.height - boxes[0].height)).toBeLessThanOrEqual(1)
  }
}

/** Содержимое окна помещается без прокрутки (критерий спринта 34). */
async function fits(dialog: Locator, what: string) {
  const over = await dialog.evaluate((el) =>
    [el, ...el.querySelectorAll('*')]
      .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY))
      .map((e) => e.scrollHeight - e.clientHeight),
  )
  expect(Math.max(0, ...over), what).toBeLessThanOrEqual(1)
}

/** Строки не налезают друг на друга и на кнопку, ничего не выходит за окно. Замер — одним кадром. */
async function expectRows(region: Locator) {
  const bad = await region.evaluate((el) => {
    const problems: string[] = []
    const rect = (e: Element) => e.getBoundingClientRect()
    const own = rect(el)
    const rows = [...el.querySelectorAll('li')]
    rows.forEach((row, i) => {
      const r = rect(row)
      const next = rows[i + 1]
      if (next && rect(next).top < r.bottom - 1) problems.push(`строки ${i + 1} и ${i + 2}`)
      for (const part of row.querySelectorAll('*')) {
        const p = rect(part)
        if (p.right > own.right + 1 || p.bottom > r.bottom + 1)
          problems.push(`строка ${i + 1}: содержимое за краем`)
      }
      const remove = row.querySelector('[data-remove]')
      if (remove && rect(row.firstElementChild!).right > rect(remove).left + 1)
        problems.push(`строка ${i + 1}: текст под кнопкой`)
    })
    return problems
  })
  expect(bad).toEqual([])
}

/** Рамка поля под подписью. */
const control = (row: Locator, label: string | RegExp) =>
  row.locator('label', { hasText: label }).locator('xpath=following-sibling::div[1]')

for (const width of [375, 1024, 1440]) {
  test.describe(`ширина ${width}`, () => {
    // без анимации окна: измеряется установившаяся раскладка
    test.use({
      viewport: { width, height: width === 375 ? 667 : 900 },
      contextOptions: { reducedMotion: 'reduce' },
    })

    test('вкладка «Этапы и гейты» и окно этапа', async ({ page }) => {
      await mockStages(page)
      await page.goto('/developer/process-dictionaries?tab=stages')
      const list = page.getByRole('list', { name: 'Этапы и гейты' })
      await expect(list.locator('[data-stage]')).toHaveCount(4)
      await expectClean(page)
      await expectLevel([
        page.getByRole('button', { name: 'Этап 2 «Синт-Проект»: выше' }),
        page.getByRole('button', { name: 'Этап 2 «Синт-Проект»: ниже' }),
      ])
      // активная вкладка видна целиком
      const tabs = await box(page.getByRole('tablist', { name: 'Справочники процессов' }))
      const tab = await box(page.getByRole('tab', { name: 'Этапы и гейты' }))
      expect(tab.x).toBeGreaterThanOrEqual(tabs.x)
      await expect
        .poll(async () => {
          const t = await box(page.getByRole('tab', { name: 'Этапы и гейты' }))
          return t.x + t.width - (tabs.x + tabs.width)
        })
        .toBeLessThanOrEqual(1)

      await page.getByRole('button', { name: 'Синт-Участок', exact: true }).click()
      await expect(page).toHaveURL(/\?tab=stages&id=71$/)
      const dialog = page.getByRole('dialog', { name: 'Этап 1' })
      const row = dialog.getByRole('group', { name: 'Артефакт 2' })
      await expect(row).toBeVisible()
      await expectClean(page)
      if (width === 375) return
      await expectLevel([
        control(row, 'Документ'),
        control(row, 'Процесс-источник'),
        row.getByRole('button', { name: 'Убрать артефакт 2' }),
      ])
      await expectLevel([
        control(dialog, /^Код$/),
        control(dialog, 'Название гейта'),
        control(dialog, 'Кто принимает решение'),
      ])
    })

    test('вкладка «Этапы и роли» карточки: просмотр и правка с ошибкой', async ({ page }) => {
      await mockStages(page)
      await page.goto('/developer/processes?process=2.2.1')
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      const tab = card.getByRole('tab', { name: 'Этапы и роли' })
      await tab.click()
      await expect(card.getByRole('list', { name: 'Этапы процесса' })).toContainText(
        'Синт-Стройка — Синт-Гарантия этапы 3–4 · 2 из 2',
      )
      await expectClean(page)
      if (width === 1440) {
        await fits(card, 'просмотр')
        // все вкладки видны без прокрутки переключателя
        const tabs = card.getByRole('tablist')
        await expect(tabs.getByRole('tab')).toHaveCount(9)
        await page.evaluate(() => document.fonts.ready)
        const { scroll, client } = await tabs.evaluate((el) => ({
          scroll: el.scrollWidth,
          client: el.clientWidth,
        }))
        expect(scroll).toBeLessThanOrEqual(client)
      }

      await card.getByRole('button', { name: 'Редактировать' }).click()
      await tab.click()
      const row = card.getByRole('group', { name: 'Повтор 2' })
      await row.getByRole('combobox', { name: 'С этапа · повтор 2' }).selectOption('71')
      await expect(row.getByText('Пересекается с повтором 1')).toBeVisible()
      await row.scrollIntoViewIfNeeded()
      await expectClean(page)
      if (width === 1440) await fits(card, 'правка')
      if (width === 375) return
      // ошибка под полем не сдвигает соседей
      await expectLevel([
        control(row, 'С этапа'),
        control(row, 'По этап'),
        row.getByRole('button', { name: 'Удалить: повтор 2' }),
      ])
    })

    test('блок «Роли процесса»: длинные должности — без наложений', async ({ page }) => {
      await mockStages(page, ROLES)
      await page.goto('/developer/processes?process=2.2.1')
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      const tab = card.getByRole('tab', { name: 'Этапы и роли' })
      await tab.click()
      const roles = card.getByRole('region', { name: 'Роли процесса' })
      await expect(roles.getByRole('listitem')).toHaveCount(4)
      await expect(roles.getByText('Нет в оргструктуре')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await expectRows(roles)
      await expectClean(page)

      await card.getByRole('button', { name: 'Редактировать' }).click()
      await tab.click()
      const add = roles.getByRole('button', { name: 'Добавить должность: Информируется' })
      await add.scrollIntoViewIfNeeded()
      await expectRows(roles)
      await expectClean(page)

      // «Сохранить» и «Готово» достижимы, хотя вкладка прокручивается
      await roles.getByRole('button', { name: /^Удалить: Участвует — Синт-Юрист/ }).click()
      await expect(roles.getByRole('listitem')).toHaveCount(3)
      await expect(
        roles.getByRole('button', { name: 'Добавить должность: Участвует' }),
      ).toBeFocused()
      for (const name of ['Сохранить', 'Готово']) {
        const button = card.getByRole('button', { name, exact: true })
        await button.scrollIntoViewIfNeeded()
        await expect(button).toBeInViewport({ ratio: 1 })
      }

      // уведомление о сохранении не закрывает кнопки окна
      const saved = {
        ...flatten(processTreeFixture()).find((p) => p.number === '2.2.1')!,
        roles: ROLES.filter((r) => r.role !== 'participant'),
      }
      let written = false
      await page.route('**/api/v1/processes/2.2.1', (route) => {
        written ||= route.request().method() === 'PATCH'
        return route.fulfill({ json: written ? saved : { ...saved, roles: ROLES } })
      })
      await card.getByRole('button', { name: 'Сохранить', exact: true }).click()
      const toast = await box(page.getByText('Процесс сохранён', { exact: true }))
      const done = await box(card.getByRole('button', { name: 'Готово', exact: true }))
      expect(
        toast.y + toast.height <= done.y ||
          toast.y >= done.y + done.height ||
          toast.x >= done.x + done.width ||
          toast.x + toast.width <= done.x,
      ).toBe(true)
      // сверху оно не мешает нажать вкладку
      await card.getByRole('tab', { name: 'Основное' }).click()
      await expect(card.getByRole('tab', { name: 'Основное' })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(page.getByText('Процесс сохранён', { exact: true })).toBeVisible()
    })
  })
}

for (const width of [768, 1024, 1440]) {
  test(`действия карты процессов на ${width}: лишних строк нет, «Развернуть всё» и «Свернуть всё» рядом`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockStages(page)
    await page.goto('/developer/processes')
    const fill = page.getByRole('button', { name: 'Роли из матрицы' })
    await expect(fill).toBeEnabled()
    for (const view of ['Перечень', 'Карта']) {
      await page.getByRole('tab', { name: view }).click()
      if (view === 'Карта')
        await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      // строка действий — по нижнему краю: у «Формата» над полем подпись
      const lines = await fill.evaluate((el) => {
        const bottoms = [...el.parentElement!.children].map((c) =>
          Math.round(c.getBoundingClientRect().bottom),
        )
        return [...new Set(bottoms)].length
      })
      // «Карта» на 768 — три строки и без «Роли из матрицы»: подписи шире двух строк
      expect(lines, view).toBeLessThanOrEqual(view === 'Карта' && width === 768 ? 3 : 2)
      await expectLevel([
        page.getByRole('button', { name: 'Развернуть всё' }),
        page.getByRole('button', { name: 'Свернуть всё' }),
      ])
      await expectClean(page)
    }
  })
}
