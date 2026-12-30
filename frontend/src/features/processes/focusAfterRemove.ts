/**
 * Строку убрали вместе с кнопкой, на которой был фокус: фокус — на такую же кнопку соседней строки
 * (`data-remove`), строк не осталось — на кнопку добавления (`data-add`). Вызывать, когда список
 * уже перерисован.
 */
export function focusAfterRemove(root: HTMLElement | null, index: number): void {
  const rows = root?.querySelectorAll<HTMLElement>('[data-remove]')
  const next = rows?.[index] ?? rows?.[index - 1] ?? root?.querySelector<HTMLElement>('[data-add]')
  next?.focus()
}
