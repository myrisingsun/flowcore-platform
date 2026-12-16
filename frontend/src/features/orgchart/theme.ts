/** Токены дизайн-кода для SVG: на экране — var(), в PDF — разрешённые значения. */
export interface ChartTheme {
  color: (token: string) => string
  font: string
  bold: string | number
}

export const screenTheme: ChartTheme = {
  color: (token) => `var(--${token})`,
  font: 'var(--font-sans)',
  bold: 'var(--fw-semibold)',
}

/** Тема для PDF: svg2pdf не понимает var(), значения берутся из :root. */
export function resolvedTheme(): ChartTheme {
  const style = getComputedStyle(document.documentElement)
  return {
    color: (token) => style.getPropertyValue(`--${token}`).trim(),
    font: 'Open Sans',
    bold: 'bold',
  }
}
