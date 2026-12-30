import { expect, test, type Locator, type Page } from '@playwright/test'
import { ownerKey } from '../fixtures/stageGrid'
import { mockStageGrid } from './support/stageGridMock'

/**
 * Сетка «Этапы и гейты» по управленческой структуре (спринт 60, ADR-48): дерево, роли, паспорт
 * должности, линии к исполнителям, адрес и настройка. API мокается; данные — «Синт-…».
 */

const PATH = '/developer/process-model'
const AT = '?view=stages&cut=structure'
const board = (page: Page) => page.getByRole('group', { name: 'Процессы по этапам и структуре' })
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams)
const pos = (n: number) => `&pos=${encodeURIComponent(ownerKey(n))}`

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

async function open(page: Page, width: number, height = 900, search = AT) {
  await page.setViewportSize({ width, height })
  await page.goto(PATH + search)
  await expect(page.locator('[data-card]').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const noPageScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0)

/** Высоты строк и места карточек без прокрутки. */
const layoutOf = (page: Page) =>
  board(page).evaluate((root) => {
    const top = root.getBoundingClientRect().top - root.scrollTop
    return [...root.querySelectorAll<HTMLElement>('[data-owner-row], [data-card]')].map((el) => {
      const b = el.getBoundingClientRect()
      return [el.dataset.card ?? 'строка', Math.round(b.top - top), Math.round(b.height)]
    })
  })

test('смена разреза и уровня сохраняет сценарий и процесс; перезагрузка — тот же вид; в настройке только коды', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  const saved: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PUT') saved.push(r.postData() ?? '')
  })
  await open(page, 1440, 900, '?view=stages&sc=2&sel=4.1.2')
  await tab(page, 'По структуре').click()
  await expect(board(page)).toBeVisible()
  await tab(page, 'Должность').click()
  await expect
    .poll(() => query(page))
    .toEqual({ view: 'stages', sc: '2', sel: '4.1.2', cut: 'structure', level: 'position' })
  await expect(page.getByRole('complementary', { name: 'Процесс 4.1.2' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Сбросить: Сценарий: / })).toBeVisible()
  await expect.poll(() => saved.length).toBeGreaterThan(0)
  await expect
    .poll(() => (JSON.parse(saved[saved.length - 1]) as { hidden: string[] }).hidden)
    .toEqual(['structure', 'position'])

  // без разреза в адресе — из учётной записи
  await page.goto(`${PATH}?view=stages`)
  await expect(board(page)).toBeVisible()
  await expect(tab(page, 'Должность')).toHaveAttribute('aria-selected', 'true')
  await expect
    .poll(() => query(page))
    .toEqual({ view: 'stages', cut: 'structure', level: 'position' })

  await board(page)
    .getByRole('button', { name: /^Синт-Должность 1 / })
    .click()
  await expect(page.getByRole('complementary', { name: 'Паспорт должности' })).toBeVisible()
  await expect.poll(() => query(page).pos).toBe(ownerKey(1))
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  )
  expect(decodeURIComponent(page.url()) + stored + saved.join()).not.toMatch(/Иван|И\.И\./)
})

for (const width of [1024, 1440, 1920])
  for (const level of ['block', 'direction', 'position'])
    test(`${width}, ${level}: названия и ФИО — внутри своих строк, карточки не накладываются`, async ({
      page,
    }) => {
      await mockStageGrid(page, { structure: true })
      await open(page, width, 900, `${AT}&level=${level}`)
      const problems = await board(page).evaluate((root) => {
        const out: string[] = []
        const rows = [...root.querySelectorAll<HTMLElement>('[data-owner-row]')]
        for (const row of rows) {
          const name = row.getAttribute('aria-label')!
          const area = row.getBoundingClientRect()
          const cell = row.firstElementChild!.getBoundingClientRect()
          for (const el of row.firstElementChild!.querySelectorAll('span')) {
            const b = el.getBoundingClientRect()
            if (b.top < area.top - 1 || b.bottom > area.bottom + 1 || b.right > cell.right + 1)
              out.push(`подпись: ${name}`)
          }
        }
        const cards = [...root.querySelectorAll<HTMLElement>('[data-card]')]
        const rects = cards.map((el) => el.getBoundingClientRect())
        rects.forEach((a, i) => {
          const text = cards[i].firstElementChild!.getBoundingClientRect()
          if (text.top < a.top || text.bottom > a.bottom + 1) out.push(`текст ${i}`)
          for (const b of rects.slice(i + 1))
            if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
              out.push(`карточки ${i}`)
        })
        return out
      })
      expect(problems).toEqual([])
      expect((await box(page.locator('[data-corner]'))).width).toBe(300)
      await noPageScroll(page)
    })

test('1440: рядом с панелью столбец дерева — 220 px, видны три этапа; без панели — 300 px', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440, 900, `${AT}&level=position${pos(1)}`)
  const side = await box(page.getByRole('complementary', { name: 'Паспорт должности' }))
  const grid = await box(board(page))
  expect(grid.x + grid.width).toBeLessThanOrEqual(side.x)
  expect((await box(page.locator('[data-corner]'))).width).toBe(220)
  const third = await box(board(page).locator('[data-stage="3"]'))
  expect(third.x + third.width).toBeLessThanOrEqual(grid.x + grid.width + 1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary')).toHaveCount(0)
  expect((await box(page.locator('[data-corner]'))).width).toBe(300)
})

for (const width of [1440, 1920])
  test(`ширина ${width}: выбор, поиск и сценарий не меняют высоту строк и карточек`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    for (const level of ['block', 'position']) {
      await open(page, width, 1000, `${AT}&level=${level}`)
      const before = await layoutOf(page)
      const same = async () => {
        await page.waitForTimeout(150)
        expect(await layoutOf(page)).toEqual(before)
      }
      await board(page).locator('[data-card="1.1:1"]').first().click()
      await expect(page.getByRole('complementary', { name: 'Процесс 1.1' })).toBeVisible()
      await same()
      await page.keyboard.press('Escape')
      await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('7.1')
      await same()
      await open(page, width, 1000, `${AT}&level=${level}&sc=2`)
      await expect(board(page).locator('[class*="struck"]').first()).toBeAttached()
      await same()
      await open(page, width, 1000, `${AT}&level=${level}${pos(2)}`)
      await expect(page.getByRole('complementary', { name: 'Паспорт должности' })).toBeVisible()
      await same()
    }
  })

test('линии — только у выбранного процесса, к каждому исполнителю; карточка исполнителя на виду', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440, 900, `${AT}&level=position`)
  await expect(page.locator('[data-link]')).toHaveCount(0)
  await expect(page.locator('[data-explain]')).toContainText('Линии появятся, когда вы нажмёте')
  // 4.1.2 → 4.1.1: по два исполнителя у источника и приёмника; 4.2.1 → 4.1.2: один и два
  await open(page, 1440, 900, `${AT}&level=position&sel=4.1.2`)
  await expect(page.locator('[data-link="4.1.2>4.1.1"]')).toHaveCount(4)
  await expect(page.locator('[data-link="4.2.1>4.1.2"]')).toHaveCount(2)
  await expect(page.locator('[data-link]')).toHaveCount(6)
  const executor = board(page).locator('[data-card="4.1.2:1"][data-executes]').first()
  await expect(executor).toBeInViewport()
  const ends = await board(page).evaluate((root) => {
    const at = (selector: string) =>
      [...root.querySelectorAll<HTMLElement>(selector)].map((el) => el.getBoundingClientRect())
    const origin = root.querySelector('[data-links]')!.getBoundingClientRect()
    const targets = at('[data-card^="4.1.1:"][data-executes]')
    return [...root.querySelectorAll('[data-link="4.1.2>4.1.1"] path:first-of-type')].filter(
      (path) => {
        const [x, y] = path.getAttribute('d')!.split('L').pop()!.split(' ').map(Number)
        return targets.some(
          (t) =>
            x + origin.left >= t.left - 1 &&
            x + origin.left <= t.right + 1 &&
            Math.min(
              Math.abs(y + origin.top - t.top),
              Math.abs(y + origin.top - t.bottom),
              Math.abs(x + origin.left - t.left),
              Math.abs(x + origin.left - t.right),
            ) <= 1,
        )
      },
    ).length
  })
  expect(ends).toBe(4)
})

for (const width of [768, 1024, 1280, 1440, 1920])
  test(`ширина ${width}: второй ряд настроек ровный, внутри карточки, вкладки видны целиком`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, width, 900, `${AT}&level=position`)
    const bar = await box(page.getByRole('group', { name: 'Настройки схемы' }))
    const items = [
      page.getByRole('tablist', { name: 'Строки' }),
      page.getByRole('tablist', { name: 'Раскрыть до' }),
      page.getByRole('button', { name: 'Скрыто без ролей: 4' }),
    ]
    const boxes = await Promise.all(items.map(box))
    for (const b of boxes) {
      expect(Math.abs(b.height - 40)).toBeLessThanOrEqual(1)
      expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width + 1)
      expect(b.y).toBeGreaterThanOrEqual(bar.y + bar.height + 7)
    }
    boxes.slice(1).forEach((b, i) => {
      if (Math.abs(b.y - boxes[i].y) <= 1)
        expect(b.x).toBeGreaterThanOrEqual(boxes[i].x + boxes[i].width + 7)
      else expect(b.y).toBeGreaterThanOrEqual(boxes[i].y + boxes[i].height + 7)
    })
    for (const list of items.slice(0, 2))
      expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  })

test('контраст текста на карточках всех ролей — не ниже 4,5:1', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  const contrast = () =>
    board(page).evaluate((root) => {
      const light = (color: string) => {
        const [r, g, b] = color
          .match(/\d+/g)!
          .map((v) => Number(v) / 255)
          .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const back = (el: Element): string => {
        const own = getComputedStyle(el).backgroundColor
        return own === 'rgba(0, 0, 0, 0)' ? back(el.parentElement!) : own
      }
      const worst: Record<string, number> = {}
      for (const card of root.querySelectorAll<HTMLElement>('[data-card]'))
        for (const el of card.querySelectorAll('span')) {
          if (![...el.childNodes].some((n) => n.nodeType === 3)) continue
          // ромб гейта — графика
          if (el.textContent === '◆') continue
          const [a, b] = [light(getComputedStyle(el).color), light(back(el))].sort((x, y) => y - x)
          const key = card.dataset.role ?? 'без роли'
          worst[key] = Math.min(worst[key] ?? 21, (a + 0.05) / (b + 0.05))
        }
      return worst
    })
  for (const extra of ['', '&sel=4.1.2', '&sc=2']) {
    await open(page, 1440, 900, `${AT}&level=position${extra}`)
    await page.waitForTimeout(200)
    const worst = await contrast()
    expect(Object.keys(worst).sort()).toEqual([
      'executor',
      'informed',
      'owner',
      'participant',
      'без роли',
    ])
    for (const value of Object.values(worst)) expect(value).toBeGreaterThanOrEqual(4.5)
  }
})

test('подпись высокой строки видна при прокрутке; раскрытие — с клавиатуры', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440)
  await board(page).evaluate((el) => el.scrollTo(0, 500))
  const head = await box(page.locator('[data-grid-head]'))
  const label = board(page).locator('[data-node]').first()
  await expect(label).toBeInViewport()
  expect((await box(label)).y).toBeGreaterThanOrEqual(head.y + head.height - 1)
  await board(page).evaluate((el) => el.scrollTo(0, 0))
  await label.focus()
  await page.keyboard.press('Enter')
  await expect(label).toHaveAttribute('aria-expanded', 'true')
  await expect(label).toBeFocused()
  await expect(board(page).locator('[data-depth="1"]').first()).toBeVisible()
})

test('375, гость: список по этапам с группами структуры, без прокрутки вбок; паспорт', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true, role: 'viewer' })
  for (const level of ['block', 'direction', 'position']) {
    await open(page, 375, 667, `${AT}&level=${level}`)
    await noPageScroll(page)
    const list = page.getByRole('group', { name: 'Процессы по этапам' })
    await expect(list.locator('[data-stage]')).toHaveCount(8)
    const outside = await list
      .locator('button, [data-card]')
      .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().right > 375).length)
    expect(outside).toBe(0)
    const tabs = page.getByRole('tablist', { name: 'Раскрыть до' })
    expect(await tabs.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  // одноимённые должности двух направлений различает путь; число — по карточкам этапа
  const stage = page.locator('[data-stage="5"]')
  const paths = await stage
    .getByRole('group', { name: /Синт-Юрист — / })
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  expect(paths.length).toBeGreaterThan(0)
  expect(new Set(paths).size).toBe(paths.length)
  for (const path of paths) expect(path).toContain(' → ')
  const captions = await page.locator('[data-stage] [role="group"]').evaluateAll((els) =>
    els.map((el) => ({
      cards: el.querySelectorAll('[data-card]').length,
      sum: (
        [...el.querySelectorAll('[class*="nodeCaption"]')].pop()?.textContent?.match(/\d+/g) ?? []
      )
        .map(Number)
        .reduce((a, b) => a + b, 0),
      role: el.querySelector('[data-role]') !== null,
    })),
  )
  for (const c of captions.filter((x) => x.role)) expect(c.sum).toBe(c.cards)
  const orphans = await page.locator('[data-stage] [role="group"]').evaluateAll((els) =>
    els
      .map((el) => ({
        count: el
          .querySelector('[class*="ownerName"]')
          ?.textContent?.match(/^Без исполнителя · (\d+)/)?.[1],
        cards: el.querySelectorAll('[data-card]').length,
      }))
      .filter((x) => x.count),
  )
  expect(orphans.length).toBeGreaterThan(0)
  for (const o of orphans) expect(Number(o.count)).toBe(o.cards)
  // фокус возвращается на нажатую кнопку, а не на первую строку этой должности
  const person = page
    .locator('[data-stage="8"]')
    .getByRole('button', { name: /Синт-Должность 29 — Синт-Первый И\.И\./ })
  await person.click()
  const panel = page.getByRole('complementary', { name: 'Паспорт должности' })
  await expect(panel.getByRole('heading', { level: 3 })).toBeInViewport()
  await expect(panel).toContainText('Синт-Первый Иван Иванович')
  await noPageScroll(page)
  await panel.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(person).toBeFocused()
  await expect(person).toBeInViewport()
})

test('375: одноимённые направления различает путь', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 375, 667, `${AT}&level=direction`)
  const names = await page
    .locator('[data-stage="4"] [role="group"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  expect(names.filter((n) => /Синт-Право/.test(n!)).length).toBeGreaterThan(1)
  expect(new Set(names).size).toBe(names.length)
})

test('приглушённая карточка отличается от яркой у каждой роли', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  for (const level of ['block', 'position']) {
    await open(page, 1440, 900, `${AT}&level=${level}`)
    const look = () =>
      board(page).evaluate((root) => {
        const out: Record<string, Set<string>> = { dim: new Set() }
        const styles = (el: HTMLElement) => {
          const c = getComputedStyle(el)
          const mark = el.querySelector('[class*="role"]')
          return [
            c.backgroundColor,
            c.borderTopColor,
            c.boxShadow === 'none' ? 'без тени' : 'тень',
            mark ? getComputedStyle(mark).borderTopColor : '',
          ].join('|')
        }
        for (const el of root.querySelectorAll<HTMLElement>('[data-card][data-role]')) {
          const key = el.className.includes('dim') ? 'dim' : el.dataset.role!
          ;(out[key] ??= new Set()).add(styles(el))
        }
        return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]))
      })
    const calm = await look()
    expect(calm.dim).toEqual([])
    const roles = Object.keys(calm).filter((k) => k !== 'dim')
    expect(roles.sort()).toEqual(['executor', 'informed', 'owner', 'participant'])
    await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('нет такого')
    await expect(board(page).locator('[data-card]:not([class*="dim"])')).toHaveCount(0)
    await page.waitForTimeout(200)
    const muted = await look()
    // один вид на все роли, без тени и не похож ни на одну яркую: другой фон и другая рамка
    expect(muted.dim).toHaveLength(1)
    const [back, border, shadow] = muted.dim[0].split('|')
    expect(shadow).toBe('без тени')
    for (const role of roles)
      for (const bright of calm[role]) {
        expect(bright.split('|')[1]).not.toBe(border)
        expect(bright.split('|')[0]).not.toBe(back)
      }
  }
})

for (const width of [1440, 1920])
  test(`ширина ${width}: названия и отметки карточек в один этап помещаются целиком`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true, names: true })
    for (const extra of ['&level=block', '&level=position', '&level=position&sc=2']) {
      await open(page, width, 900, `${AT}${extra}`)
      const cut = await board(page)
        // 8.1 — нарочно в 11 слов, в демо-наборе таких нет: длиннее трёх строк — в подсказке
        .locator('[data-card]:not([data-process="8.1"])')
        .evaluateAll((els) =>
          els.flatMap((el) => {
            const text = el.firstElementChild as HTMLElement
            const [head, name] = [...text.children] as HTMLElement[]
            const out: string[] = []
            if (name.scrollHeight > name.clientHeight + 1) out.push(`название ${name.textContent}`)
            if (head.scrollWidth > head.clientWidth + 1) out.push(`отметки ${head.textContent}`)
            const codes = head.querySelector<HTMLElement>('[class*="givesCode"]')
            if (codes && codes.scrollWidth > codes.clientWidth + 1)
              out.push(`гейт ${head.textContent}`)
            if (!head.firstElementChild!.className.includes('role') && el.hasAttribute('data-role'))
              out.push(`метка ${el.getAttribute('data-card')}`)
            return out
          }),
        )
      expect([...new Set(cut)]).toEqual([])
    }
  })

test('нажатие мышью сетку не сдвигает; «К исполнителю» показывает карточки «И» по очереди', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440, 900, `${AT}&level=position`)
  // 4.1.1 у должности 14 — «владеет» и «исполняет», у остальных — другие роли
  const other = board(page).locator('[data-card="1.2:1"]:not([data-executes])').first()
  await other.scrollIntoViewIfNeeded()
  const before = await board(page).evaluate((el) => [el.scrollLeft, el.scrollTop])
  await other.click()
  await expect(page.getByRole('complementary', { name: 'Процесс 1.2' })).toBeVisible()
  await expect(page.locator('[data-explain]')).toContainText('Линии — между исполнителями')
  await page.waitForTimeout(200)
  expect(await board(page).evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual(before)
  const to = page.getByRole('button', { name: 'К исполнителю' })
  await to.click()
  const executor = board(page).locator('[data-card="1.2:1"][data-executes]').first()
  await expect(executor).toBeFocused()
  await expect(executor).toBeInViewport({ ratio: 1 })

  // два исполнителя — по очереди
  await open(page, 1440, 900, `${AT}&level=position&sel=4.1.2`)
  const both = board(page).locator('[data-card="4.1.2:1"][data-executes]')
  await expect(both).toHaveCount(2)
  await expect(both.first()).toBeInViewport({ ratio: 0.5 })
  await to.click()
  await expect(both.nth(0)).toBeFocused()
  await to.click()
  await expect(both.nth(1)).toBeFocused()
  await to.click()
  await expect(both.nth(0)).toBeFocused()
})

test('процесс из адреса и с клавиатуры: карточка исполнителя видна целиком по высоте', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  const tall = (el: Locator) =>
    el.evaluate((node) => {
      const root = node.closest('[role="group"][aria-label^="Процессы по этапам"]')!
      const [b, area] = [node.getBoundingClientRect(), root.getBoundingClientRect()]
      const head = root.querySelector('[data-corner]')!.getBoundingClientRect()
      return b.top >= head.bottom && b.bottom <= area.top + root.clientHeight
    })
  for (const width of [1440, 1920]) {
    await open(page, width, 900, `${AT}&level=position&sel=2.1`)
    await expect
      .poll(() => tall(board(page).locator('[data-card="2.1:1"][data-executes]').first()))
      .toBe(true)
  }
  // с клавиатуры: нажатая остаётся на виду, исполнитель — тоже, если помещаются обе
  await open(page, 1440, 900, `${AT}&level=position`)
  const pressed = board(page).locator('[data-card="7.1:1"]:not([data-executes])').first()
  await pressed.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: 'Процесс 7.1' })).toBeVisible()
  await expect.poll(() => tall(pressed)).toBe(true)
})

for (const level of ['block', 'direction', 'position'])
  test(`${level}: «Скрыто без ролей» — столько строк, сколько добавит флажок`, async ({ page }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, 1440, 900, `${AT}&level=${level}`)
    const count = () => board(page).locator('[data-owner-row]').count()
    const before = await count()
    const button = page.getByRole('button', { name: /^Скрыто без ролей: \d+$/ })
    const hidden = Number((await button.textContent())!.match(/\d+/)![0])
    const tabs = await box(page.getByRole('tablist', { name: 'Раскрыть до' }))
    await button.click()
    await page.getByRole('checkbox', { name: 'Показывать строки без ролей' }).check()
    await expect.poll(count).toBe(before + hidden)
    await page.keyboard.press('Escape')
    await expect(
      page.getByRole('button', { name: `Показано без ролей: ${hidden}`, exact: true }),
    ).toBeVisible()
    expect(await box(page.getByRole('tablist', { name: 'Раскрыть до' }))).toEqual(tabs)
  })

for (const touch of [false, true])
  test.describe(touch ? 'касание' : 'мышь', () => {
    test.use({ hasTouch: touch, isMobile: touch })
    for (const width of touch ? [375, 768, 1024] : [375, 768, 1024, 1440, 1920])
      test(`ширина ${width}: выбор процесса или должности не меняет высоту строки пояснения`, async ({
        page,
      }) => {
        await mockStageGrid(page, { structure: true, names: true })
        const heights: number[] = []
        for (const chosen of ['', '&sel=4.1.2', '&sel=5.3', pos(14)]) {
          await open(page, width, 900, `${AT}&level=position${chosen}`)
          const line = page.locator('[data-explain]').locator('..')
          heights.push(Math.round((await box(line)).height))
        }
        expect(new Set(heights).size, heights.join(', ')).toBe(1)
      })
  })

test('разрез дописывается в адрес без новой записи истории', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await page.addInitScript(() => {
    ;(window as unknown as { entries: number }).entries = history.length
  })
  await open(page, 1440, 900, '?view=stages')
  await expect.poll(() => query(page).cut).toBe('owners')
  const [before, now] = await page.evaluate(() => [
    (window as unknown as { entries: number }).entries,
    history.length,
  ])
  expect(now).toBe(before)
})

test('1440: столбец выбранного гейта — целиком и не под затуханием края', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  for (const gate of [3, 4, 5, 6]) {
    await open(page, 1440, 900, `${AT}&level=position&gate=${gate}`)
    await expect(page.getByRole('complementary', { name: /^Гейт / })).toBeVisible()
    const clear = () =>
      board(page).evaluate((root, id) => {
        const column = root.querySelector(`[data-gate="${id}"]`)!.closest('[data-stage]')!
        const fade = root.parentElement!.querySelector('[data-more="right"]')
        const edge = fade
          ? fade.getBoundingClientRect().left
          : root.getBoundingClientRect().left + root.clientWidth
        const b = column.getBoundingClientRect()
        const corner = root.querySelector('[data-corner]')!.getBoundingClientRect()
        return b.right <= edge + 1 && b.left >= corner.right - 1
      }, gate)
    await expect.poll(clear, { message: `гейт ${gate}` }).toBe(true)
  }
})
