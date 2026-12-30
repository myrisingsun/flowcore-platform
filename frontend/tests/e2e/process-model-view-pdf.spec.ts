import { copyFileSync, readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { mockLargeModel } from './support/largeModelMock'
import { pdfText } from './support/pdfText'
import { mockStageGrid } from './support/stageGridMock'

/**
 * PDF всех трёх видов «Процессной модели» (спринт 62, ADR-47, ADR-48): файл текущего вида, имя, тексты
 * всех процессов, чистые адрес, хранилища и консоль; телефон; целевой объём. API мокается; данные —
 * «Синт-…».
 */

const PATH = '/developer'

async function download(page: Page, name: string) {
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Выгрузить PDF' })
  const wait = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Выгрузить', exact: true }).click()
  const file = await wait
  const path = await file.path()
  // файлы для просмотра глазами: VIEW_PDF_OUT=<каталог>
  const out = process.env.VIEW_PDF_OUT
  if (out) copyFileSync(path, `${out}/${name}.pdf`)
  await expect(page.getByRole('status').filter({ hasText: 'Файл PDF готов' })).toBeAttached()
  await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeFocused()
  const bytes = readFileSync(path)
  const raw = bytes.toString('latin1')
  expect(raw).toContain('/BaseFont /Open#20Sans')
  return {
    file: file.suggestedFilename(),
    text: pdfText(bytes),
    pages: raw.match(/\/Type \/Page\b/g)?.length ?? 0,
  }
}

const stores = (page: Page) =>
  page.evaluate(() => {
    const dump = (s: Storage) => Object.entries({ ...s }).join('\n')
    return [decodeURIComponent(location.href), dump(localStorage), dump(sessionStorage)].join('\n')
  })

test('три вида: файл текущего вида, имя, все процессы; адрес, хранилища и консоль чистые', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  page.on('pageerror', (error) => logged.push(String(error)))
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockStageGrid(page, { structure: true })

  await page.goto(`${PATH}/process-model`)
  await expect(page.locator('g[data-process]').first()).toBeVisible()
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  // у графа состав файла выбирается, как прежде
  await expect(page.getByRole('checkbox', { name: 'Приложения' })).toBeChecked()
  await page.keyboard.press('Escape')
  const graph = await download(page, 'graph')
  expect(graph.file).toMatch(/^Процессная_модель-Застройщик-\d{8}\.pdf$/)

  await page.getByRole('tab', { name: 'Этапы и гейты' }).click()
  await page.getByRole('tab', { name: 'По владельцам' }).click()
  await expect(page.locator('[data-card]').first()).toBeVisible()
  const owners = await download(page, 'owners')
  expect(owners.file).toMatch(/^Этапы_и_гейты-Застройщик-\d{8}\.pdf$/)
  for (const part of [
    'Застройщик · Этапы и гейты',
    'Строки: по владельцам',
    'Сценарий не выбран',
    `Лист 1 из ${owners.pages}`,
    `Лист ${owners.pages} из ${owners.pages}`,
    'G1 · артефактов: 2',
    'Без владельца · 1',
    'Без этапа · 2',
    'Связи · ',
  ])
    expect(owners.text).toContain(part)

  await page.getByRole('tab', { name: 'По структуре' }).click()
  await page.getByRole('tab', { name: 'Должность' }).click()
  await expect(page.locator('[data-depth="2"] [data-card]').first()).toBeVisible()
  const structure = await download(page, 'structure')
  expect(structure.text).toContain('Строки: по структуре, раскрыто до: Должность')
  expect(structure.text).toContain('Без исполнителя · ')
  expect(structure.text).not.toContain('Связи · ')

  await page.getByRole('link', { name: 'Матрица RACI' }).click()
  await expect(page.locator('[data-letter]').first()).toBeVisible()
  // поиск отбирает строки на экране, но не в файле
  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('1.1.1')
  await expect(page.locator('[data-raci-board] tbody tr')).toHaveCount(1)
  const raci = await download(page, 'raci')
  expect(raci.file).toMatch(/^Матрица_RACI-Застройщик-\d{8}\.pdf$/)
  for (const part of ['Столбцы: Должность', 'владеет', 'исполняет', 'Итого · процессов: '])
    expect(raci.text).toContain(part)
  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('')

  const codes = ['1.1', '3.2.1', '4.1.1', '5.2.2', '6.2.1', '7.1']
  for (const { text } of [owners, structure, raci])
    for (const code of codes) expect(text).toContain(`Синт-Процесс ${code}`)

  expect(await stores(page)).not.toContain('Синт-')
  expect(logged.filter((line) => /Синт-|PDF|error/i.test(line))).toEqual([])
})

test('сценарий — в шапке, недействующее помечено; «Скрыть неактивные» убирает из файла', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockStageGrid(page, { structure: true })
  await page.goto(`${PATH}/process-model?view=stages&cut=owners&cond=12`)
  await expect(page.locator('[data-card]').first()).toBeVisible()
  const all = await download(page, 'scenario')
  expect(all.text).toContain('не действует')
  expect(all.text).toContain('Синт-Процесс 5.2')
  await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
  const hide = page.getByRole('checkbox', { name: 'Скрыть неактивные' })
  await hide.click()
  await expect(hide).toBeChecked()
  await page.getByRole('button', { name: 'Закрыть' }).first().click()
  const shown = await download(page, 'scenario-hidden')
  expect(shown.text).not.toContain('не действует')
  expect(shown.text).not.toMatch(/Синт-Процесс 5\.2(?!\.)/)
})

test('матрица по участникам: те же столбцы, отбор — в шапке, ФИО нет в имени файла', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockStageGrid(page, { structure: true, names: true })
  const who = ['p:Синт-Департамент||синт-должность 4', 'b:Синт-Блок проектирования и строительства']
    .map((id) => `&who=${encodeURIComponent(id)}`)
    .join('')
  await page.goto(`${PATH}/raci?level=direction${who}`)
  await expect(page.locator('[data-letter]').first()).toBeVisible()
  const { file, text } = await download(page, 'raci-participants')
  expect(file).toMatch(/^Матрица_RACI-Застройщик-\d{8}\.pdf$/)
  for (const part of ['Матрица RACI', 'Участники: 2', 'Скрыто процессов без участия: 14'])
    expect(text).toContain(part)
  for (const part of ['Синт-Должность 4', 'Синт-Проект', 'Синт-Стройка', 'Синт-Сдача'])
    expect(text).toContain(part)
  expect(text).not.toContain('Синт-Блок развития')
})

test('матрица по этапам и гейтам: заголовки групп, гейты и документы — в файле', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockStageGrid(page, { structure: true })
  await page.goto(`${PATH}/raci?level=block&rows=gates`)
  await expect(page.locator('[data-gate]')).toHaveCount(8)
  const { text } = await download(page, 'raci-gates')
  for (const part of ['Строки: этапы и гейты', '(продолжение)', 'Без этапа', 'Синт-Артефакт 7-1'])
    expect(text).toContain(part)
  for (let n = 1; n <= 8; n++) {
    expect(text).toContain(`Этап ${n} · Синт-Этап ${n}`)
    expect(text).toContain(`G${n} Синт-Решение G${n} — решает: Синт-Комитет`)
  }
})

test('телефон: та же полная выгрузка, хотя на экране список', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  const at = async (width: number, query: string, name: string) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(`${PATH}/${query}`)
    await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeEnabled()
    return download(page, name)
  }
  for (const query of ['process-model?view=stages&cut=owners', 'raci?level=direction']) {
    const wide = await at(1440, query, `wide-${query.slice(0, 4)}`)
    const phone = await at(375, query, `phone-${query.slice(0, 4)}`)
    expect(phone).toEqual(wide)
  }
})

/** Самое долгое замирание страницы, мс: от нажатия «Выгрузить» до готового файла. */
test('200 процессов × 100 должностей × 400 связей: файл строится, страница не замирает', async ({
  page,
}) => {
  test.setTimeout(240_000)
  await mockLargeModel(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    const w = window as unknown as { longest: number }
    w.longest = 0
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.longest = Math.max(w.longest, entry.duration)
    }).observe({ entryTypes: ['longtask'] })
  })
  for (const [name, query, ready] of [
    ['сетка, владельцы', 'process-model?view=stages&cut=owners', '[data-card]'],
    [
      'структура, должности',
      'process-model?view=stages&cut=structure&level=position',
      '[data-card]',
    ],
    ['матрица, должности', 'raci?level=position', '[data-letter]'],
  ]) {
    await page.goto(`${PATH}/${query}`)
    await expect(page.locator(ready).first()).toBeVisible()
    await page.evaluate(() => {
      ;(window as unknown as { longest: number }).longest = 0
    })
    const start = Date.now()
    const { pages } = await download(page, `large-${query.replace(/\W/g, '-')}`)
    const ms = Date.now() - start
    const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest)
    const line = `${name}: листов ${pages}, ${ms} мс, замирание до ${Math.round(longest)} мс`
    test.info().annotations.push({ type: 'PDF', description: line })
    if (process.env.SHOW_TIMES) console.log(line)
    expect(pages).toBeGreaterThan(5)
    expect(longest, name).toBeLessThan(2000)
  }
})
