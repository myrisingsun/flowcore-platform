import { expect, type Locator } from '@playwright/test'

/**
 * Выбор процесса в поле с поиском формы связи (спринт 41): ввести номер и нажать вариант
 * в списке «Процессы».
 */
export async function pickProcess(form: Locator, label: string, number: string) {
  const field = form.getByRole('combobox', { name: label })
  await field.fill(number)
  await form
    .getByRole('listbox', { name: 'Процессы' })
    .getByRole('option', { name: new RegExp(`^${number.replace(/\./g, '\\.')} `) })
    .click()
  await expect(field).toHaveValue(new RegExp(`^${number.replace(/\./g, '\\.')} `))
}
