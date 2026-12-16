import { expect, test, type Locator, type Page } from '@playwright/test'
import { processLinksFixture, processTreeFixture } from '../fixtures/processes'
import { mockApi as mockFullApi } from './support/mockApi'

const ADMIN = {
  login: 'hr',
  full_name: 'Тестовый специалист',
  role: 'admin',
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

/** API мокается целиком: реальный backend для e2e не нужен. */
async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (/^\/processes\/[^/]+\/links$/.test(path))
      return route.fulfill({ json: processLinksFixture() })
    if (/^\/processes\/[^/]+\/(history|maturity\/history)$/.test(path))
      return route.fulfill({ json: [] })
    if (path === '/auth/me') return route.fulfill({ json: ADMIN })
    if (path === '/processes/tree') return route.fulfill({ json: processTreeFixture() })
    return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
  })
}

async function top(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('элемент не показан')
  return box.y
}

/** Поле ввода или выбора — рамка под подписью (в ней живёт состояние ошибки). */
const control = (label: Locator) => label.locator('xpath=following-sibling::div[1]')

async function expectLevel(values: number[]) {
  for (const value of values) expect(Math.abs(value - values[0])).toBeLessThanOrEqual(1)
}

/** Форма ссылки «Документов» — в режиме правки карточки (ADR-40). */
async function linkForm(page: Page) {
  await mockApi(page)
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Документы' }).click()
  const form = card.getByRole('form', { name: 'Добавить ссылку' })
  return { form, button: form.getByRole('button', { name: 'Добавить ссылку' }) }
}

/** Верх подписей, верх полей и кнопки строки — на одном уровне. */
async function expectRowLevel(form: Locator, button: Locator) {
  const labels = form.locator('label')
  await expect(labels).toHaveCount(3)
  const tops = await Promise.all([0, 1, 2].map((i) => top(control(labels.nth(i)))))
  await expectLevel(tops)
  await expectLevel(await Promise.all([0, 1, 2].map((i) => top(labels.nth(i)))))
  await expectLevel([tops[0], await top(button)])
}

test.describe('form rows stay aligned with errors and hints', () => {
  test('форма ссылки: две ошибки не сдвигают поля и кнопку', async ({ page }) => {
    const { form, button } = await linkForm(page)
    await button.click()
    await expect(form.getByRole('alert')).toHaveCount(2)
    await expectRowLevel(form, button)
  })

  test('форма ссылки: длинная ошибка в две строки не сдвигает соседей', async ({ page }) => {
    const { form, button } = await linkForm(page)
    // адрес без схемы: ошибка длиннее поля и переносится; у названия — короткая ошибка
    await form.getByLabel('Адрес ссылки').fill('docs.example.ru')
    await button.click()
    const short = form.getByText('Укажите название')
    const long = form.getByText('Адрес должен начинаться с http:// или https://')
    await expect(long).toBeVisible()
    const [one, two] = await Promise.all([short.boundingBox(), long.boundingBox()])
    if (!one || !two) throw new Error('ошибки не показаны')
    // ошибка действительно в две строки и больше
    expect(two.height).toBeGreaterThan(one.height * 1.5)
    await expectRowLevel(form, button)
  })

  for (const width of [1440, 375]) {
    test(`строка фильтров перечня процессов на ширине ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockApi(page)
      await page.goto('/developer/processes')
      const search = page.getByLabel('Поиск процесса')
      await expect(search).toBeVisible()
      const searchControl = control(page.locator('label', { hasText: 'Поиск процесса' }))
      if (width === 375) {
        const filters = page.getByRole('button', { name: /^Фильтры/ })
        await expectLevel([await top(searchControl), await top(filters)])
        return // поля фильтров на узком экране переносятся на отдельные строки
      }
      const labels = [
        page.locator('label', { hasText: 'Поиск процесса' }),
        page.locator('label', { hasText: /^Тип$/ }),
        page.locator('label', { hasText: /^Бизнес-юнит$/ }),
      ]
      await expectLevel(await Promise.all(labels.map((l) => top(l))))
      await expectLevel(await Promise.all(labels.map((l) => top(control(l)))))
    })
  }
})

/** Токен отступа (`--sp-4` и т. п.) в пикселях. */
async function token(page: Page, name: string) {
  return page.evaluate(
    (n) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n)),
    name,
  )
}

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

/**
 * Отступ `field-row-action` — только рядом с подписанными полями (F1): элемент один в своей
 * линии или перенесённый под поля не оставляет пустой полосы под несуществующую подпись.
 */
test.describe('row action offset only next to labelled fields', () => {
  test('аналитика 1440: над вкладками «Режим среза» нет полосы', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockFullApi(page)
    await page.goto('/mc/risk-analytics?tab=pivot&mode=current')
    const group = page.getByRole('group', { name: 'Режим среза' })
    const tabs = group.getByRole('tablist', { name: 'Оценка' })
    await expect(tabs).toBeVisible()
    // вкладки — единственный элемент строки: верх вкладок = верх строки, высота строки = вкладок
    const [row, list] = await Promise.all([box(group), box(tabs)])
    expect(Math.abs(list.y - row.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(list.height - row.height)).toBeLessThanOrEqual(1)

    // режим «Снимок»: рядом поле с подписью — вкладки вровень с его рамкой
    await tabs.getByRole('tab', { name: 'Снимок' }).click()
    const label = group.locator('[id$="-label"]', { hasText: /^Снимки/ })
    await expect(label).toBeVisible()
    await expectLevel([await top(label.locator('xpath=following-sibling::*[1]')), await top(tabs)])
  })

  test('органиграмма 375: переключатели «Параметров» — с обычным зазором', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await mockFullApi(page)
    await page.goto('/developer/orgchart')
    await page.getByRole('button', { name: 'Параметры' }).click()
    const gap = await token(page, '--sp-4')
    const items = [
      page.getByRole('switch', { name: 'ФИО сотрудников' }),
      page.getByRole('switch', { name: 'Контакты' }),
      page.getByRole('switch', { name: 'Матричное подчинение' }),
      page.getByRole('button', { name: 'Свернуть департаменты' }),
      page.getByRole('button', { name: 'Развернуть всё' }),
    ]
    // переключатель — флажок внутри подписи: меряем всю подпись
    const boxes = await Promise.all(
      items.map((item, i) => box(i < 3 ? item.locator('xpath=ancestor::label[1]') : item)),
    )
    let lines = 0
    for (let i = 1; i < boxes.length; i += 1) {
      const prev = boxes[i - 1]
      const cur = boxes[i]
      if (Math.abs(cur.y - prev.y) <= 1) continue // та же линия
      lines += 1
      // следующая линия — не дальше обычного зазора строки
      expect(cur.y - (prev.y + prev.height)).toBeLessThanOrEqual(gap + 1)
    }
    expect(lines).toBeGreaterThan(0) // на 375 линии действительно переносятся
  })

  test('перечень процессов 1440: флажки фильтров — без отступа под подпись', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockApi(page)
    await page.goto('/developer/processes')
    const gap = await token(page, '--sp-4')
    const kind = control(page.locator('label', { hasText: /^Тип$/ }))
    const check = page.locator('label', { hasText: 'Требует уточнения (владелец / менеджер)' })
    await expect(check).toBeVisible()
    const [field, flag] = await Promise.all([box(kind), box(check)])
    // флажки — следующая линия: зазор до неё — обычный (без 26 px отступа под подпись)
    expect(flag.y).toBeGreaterThan(field.y + field.height)
    expect(flag.y - (field.y + field.height)).toBeLessThanOrEqual(gap + 1)
    const others = ['Не оценено', 'ИТ не оценено'].map((name) =>
      page.locator('label', { hasText: new RegExp(`^${name}$`) }),
    )
    await expectLevel([flag.y, ...(await Promise.all(others.map((o) => top(o))))])
  })
})
