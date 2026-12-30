import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Панель настроек «Процессной модели» (спринт 55, ADR-44): каждая настройка — в своём окне. Окно
 * открывается, действие выполняется, окно закрывается клавишей Esc — как у пользователя: пока окно
 * открыто, схема под ним не нажимается.
 */

export type ModelWindow = 'Подсветка' | 'Вид' | 'Ещё'

export async function openWindow(page: Page, name: ModelWindow): Promise<Locator> {
  await page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog', { name, exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

export async function inWindow(
  page: Page,
  name: ModelWindow,
  action: (dialog: Locator) => Promise<void>,
) {
  const dialog = await openWindow(page, name)
  await action(dialog)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
}

type Option = Parameters<Locator['selectOption']>[0]
const combo = (dialog: Locator, name: string) => dialog.getByRole('combobox', { name, exact: true })

/** Подсветка: вид (`direction`, `unit`, `owner`, `point`) и, если задано, значение. */
export const highlight = (page: Page, mode: string, value?: { label: string; option: Option }) =>
  inWindow(page, 'Подсветка', async (dialog) => {
    await combo(dialog, 'Подсветить по').selectOption(mode)
    if (value) await combo(dialog, value.label).selectOption(value.option)
  })

/** Значение действующей подсветки: вид не меняется. */
export const highlightValue = (page: Page, label: string, option: Option) =>
  inWindow(page, 'Подсветка', async (dialog) => {
    await combo(dialog, label).selectOption(option)
  })

/** Действующая подсветка: вид и, если задано, текст выбранного значения. */
export const expectHighlight = (
  page: Page,
  mode: string,
  value?: { label: string; text: string },
) =>
  inWindow(page, 'Подсветка', async (dialog) => {
    await expect(combo(dialog, 'Подсветить по')).toHaveValue(mode)
    if (value)
      await expect(combo(dialog, value.label).locator('option:checked')).toHaveText(value.text)
  })

export const setView = (page: Page, name: 'Сжатый' | 'Расширенный') =>
  inWindow(page, 'Вид', (dialog) => dialog.getByRole('radio', { name }).check())

/** Галочки «Показывать на схеме». */
export const setFields = (page: Page, names: string[], on = true) =>
  inWindow(page, 'Вид', async (dialog) => {
    for (const name of names) await dialog.getByRole('checkbox', { name }).setChecked(on)
  })

/** Боковая панель из окна «Ещё»; окно закрывается само. */
export async function openPanel(
  page: Page,
  name: 'Контрольные точки' | 'Проверка модели',
): Promise<Locator> {
  const dialog = await openWindow(page, 'Ещё')
  // у «Проверки модели» в названии — число замечаний (спринт 62)
  await dialog.getByRole('button', { name: new RegExp(`^${name}( · \\d+)?$`) }).click()
  await expect(dialog).toHaveCount(0)
  const side = page.getByRole('complementary', { name, exact: true })
  await expect(side).toBeVisible()
  return side
}

/** Справочник точек — из панели «Контрольные точки». */
export async function openPointsDictionary(page: Page): Promise<Locator> {
  const side = await openPanel(page, 'Контрольные точки')
  await side.getByRole('button', { name: 'Справочник точек' }).click()
  return page.getByRole('dialog', { name: 'Справочник контрольных точек' })
}
