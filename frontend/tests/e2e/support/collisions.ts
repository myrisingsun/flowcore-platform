import type { Page } from '@playwright/test'

/**
 * Проверки «нет коллизий» на текущей странице:
 *  (а) документ не прокручивается по горизонтали;
 *  (б) видимые интерактивные элементы не перекрываются попарно (пересечение > 2 px по обеим
 *      осям, без вложенных) и не выходят за правый край окна; видимая часть элемента —
 *      с учётом обрезки предками (прокрутка внутри таблиц и вкладок допустима);
 *  (в) текст не обрезан молча: overflow hidden/clip, scrollWidth > clientWidth и нет
 *      text-overflow: ellipsis и title.
 * При открытом модальном слое (aria-modal) проверяется только его содержимое. Страница
 * проверяется в верхнем положении; пары из разных слоёв (fixed/sticky: шапка, нижний лист)
 * не сравниваются — слой лежит поверх прокручиваемого содержимого по замыслу; исключение —
 * пары двух плавающих слоёв (`data-floating`, плавающая панель): они проверяются. Области
 * нажатия стрелок схемы процессной модели (`data-edge-hit`, спринт 37) попарно не сравниваются:
 * это ломаные линии (`pointer-events: stroke`), их прямоугольник — не область касания; выход за
 * край окна проверяется и для них.
 */
export interface LayoutReport {
  docOverflow: number
  overlaps: string[]
  offscreen: string[]
  clipped: string[]
  /** Элементы, выступающие за правый край окна (причина прокрутки документа). */
  wide: string[]
}

export async function inspectLayout(page: Page): Promise<LayoutReport> {
  await page.evaluate(() => window.scrollTo(0, 0))
  return page.evaluate(() => {
    const TOL = 2
    const vw = document.documentElement.clientWidth
    const scroller = document.scrollingElement ?? document.documentElement
    const docOverflow = scroller.scrollWidth - scroller.clientWidth

    type Box = { left: number; top: number; right: number; bottom: number }
    const intersect = (a: Box, b: Box): Box => ({
      left: Math.max(a.left, b.left),
      top: Math.max(a.top, b.top),
      right: Math.min(a.right, b.right),
      bottom: Math.min(a.bottom, b.bottom),
    })
    const empty = (b: Box) => b.right - b.left <= 1 || b.bottom - b.top <= 1

    const describe = (el: Element) => {
      const label =
        el.getAttribute('aria-label') ??
        (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
      const cls = (el.getAttribute('class') ?? '').split(/\s+/)[0] ?? ''
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}«${label}»`
    }

    const hidden = (el: Element) => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        const s = getComputedStyle(n)
        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0)
          return true
        if (n.getAttribute('aria-hidden') === 'true' && n !== el) return true
      }
      return false
    }

    /** Видимая часть элемента: пересечение с обрезающими предками. */
    const visibleBox = (el: Element): Box | null => {
      const r = el.getBoundingClientRect()
      let box: Box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
      if (empty(box)) return null
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n)
        const clipsX = s.overflowX !== 'visible'
        const clipsY = s.overflowY !== 'visible'
        if (!clipsX && !clipsY) continue
        const p = n.getBoundingClientRect()
        box = intersect(box, {
          left: clipsX ? p.left : -Infinity,
          right: clipsX ? p.right : Infinity,
          top: clipsY ? p.top : -Infinity,
          bottom: clipsY ? p.bottom : Infinity,
        })
        if (empty(box)) return null
      }
      return box
    }

    /**
     * Слой элемента: предок fixed/sticky; плавающая панель поверх холста (absolute aside или
     * role=dialog — карточка процесса) или явно помеченный плавающий элемент `data-floating`
     * (кнопки масштаба схемы). Иначе — поток документа (null).
     */
    const layerOf = (el: Element): Element | null => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        if (n.hasAttribute('data-floating')) return n
        const p = getComputedStyle(n).position
        if (p === 'fixed' || p === 'sticky') return n
        if (p === 'absolute' && (n.tagName === 'ASIDE' || n.getAttribute('role') === 'dialog'))
          return n
      }
      return null
    }
    /** Плавающий слой поверх холста (не шапка и не закреплённая панель). */
    const floating = (layer: Element | null) => {
      if (!layer) return false
      if (layer.hasAttribute('data-floating')) return true
      const p = getComputedStyle(layer).position
      return p === 'absolute'
    }

    const modal = Array.from(document.querySelectorAll('[aria-modal="true"]')).filter(
      (m) => !hidden(m),
    )
    const root: ParentNode = modal.at(-1) ?? document
    const selector =
      'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]'
    const items: Array<{ el: Element; box: Box; layer: Element | null }> = []
    for (const el of Array.from(root.querySelectorAll(selector))) {
      if (hidden(el)) continue
      const box = visibleBox(el)
      if (!box) continue
      // визуально скрытые (1×1, clip) элементы — не цели касания
      if (box.right - box.left < 3 || box.bottom - box.top < 3) continue
      items.push({ el, box, layer: layerOf(el) })
    }

    const offscreen = items
      .filter(({ box }) => box.right > vw + 1 || box.left < -1)
      .map(({ el, box }) => `${describe(el)} [${Math.round(box.left)}..${Math.round(box.right)}]`)

    const overlaps: string[] = []
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]
        const b = items[j]
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue
        if (a.el.hasAttribute('data-edge-hit') || b.el.hasAttribute('data-edge-hit')) continue
        // разные слои не сравниваются, кроме пары «плавающий × плавающий» (панель и кнопки
        // масштаба поверх одного холста не должны перекрывать друг друга)
        const bothFloating = a.layer !== b.layer && floating(a.layer) && floating(b.layer)
        if (a.layer !== b.layer && !bothFloating) continue
        const x = intersect(a.box, b.box)
        const area = (r: Box) => (r.right - r.left) * (r.bottom - r.top)
        // составной элемент: маленькая кнопка (шеврон) поверх угла своей карточки — соседи
        // в одной группе, карточка в 4+ раза больше; касание попадает в верхний элемент
        const [big, small] = area(a.box) >= area(b.box) ? [a, b] : [b, a]
        const composite =
          a.el.parentElement === b.el.parentElement && area(big.box) >= 4 * area(small.box)
        if (!empty(x)) {
          const hit = document.elementFromPoint((x.left + x.right) / 2, (x.top + x.bottom) / 2)
          // пересечение закрыто плавающим слоем (панель, шапка) — касание до пары не доходит
          const hitLayer = hit ? layerOf(hit) : null
          if (hit && hitLayer !== a.layer && hitLayer !== b.layer) continue
          // вне окна elementFromPoint недоступен: сверху — последний сосед (порядок отрисовки)
          if (composite && (!hit || small.el.contains(hit))) continue
        }
        if (x.right - x.left > TOL && x.bottom - x.top > TOL)
          overlaps.push(
            `${describe(a.el)} × ${describe(b.el)} (${Math.round(x.right - x.left)}×${Math.round(
              x.bottom - x.top,
            )})`,
          )
      }
    }

    const clipped: string[] = []
    const scope = (modal.at(-1) ?? document.body) as Element
    for (const el of Array.from(scope.querySelectorAll('*'))) {
      if (el instanceof SVGElement) continue
      const hasText = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
      )
      if (!hasText) continue
      const s = getComputedStyle(el)
      if (s.overflowX !== 'hidden' && s.overflowX !== 'clip') continue
      if (el.scrollWidth <= el.clientWidth + 1) continue
      if (s.textOverflow === 'ellipsis' || el.hasAttribute('title')) continue
      if (hidden(el) || !visibleBox(el)) continue
      // визуально скрытый текст (.visually-hidden) — для экранного диктора
      const r = el.getBoundingClientRect()
      if (r.width <= 1 || r.height <= 1) continue
      clipped.push(`${describe(el)} (${el.scrollWidth}>${el.clientWidth})`)
    }

    const wide: string[] = []
    if (docOverflow > 0)
      for (const el of Array.from(document.body.querySelectorAll('*'))) {
        const r = el.getBoundingClientRect()
        if (r.right <= vw + 1 || r.width === 0) continue
        const parent = el.parentElement?.getBoundingClientRect()
        // только «корень» выступа: родитель сам в пределах окна
        if (parent && parent.right > vw + 1) continue
        wide.push(`${describe(el)} right=${Math.round(r.right)}`)
        if (wide.length >= 8) break
      }

    return { docOverflow, overlaps, offscreen, clipped, wide }
  })
}

/** Текст строки перечня: столбец, элемент (тег и класс модуля без хеша) и размер шрифта. */
export interface ListText {
  column: string
  element: string
  size: string
}

/**
 * Перечень процессов (спринт 50): по каждой строке — уровень, расхождение центров кнопок «№»
 * (разворот, «+») и первой строки названия, px, и размеры шрифта каждого текста строки по
 * столбцам. Без текстов — только номера, заголовки столбцов и классы.
 */
export async function listRowAlignment(
  page: Page,
): Promise<{ number: string; level: number; offsets: number[]; texts: ListText[] }[]> {
  return page.evaluate(() => {
    const table = document.querySelector('table[aria-label="Перечень бизнес-процессов"]')
    const headers = Array.from(table?.querySelectorAll('thead th') ?? []).map(
      (th) => th.textContent?.trim() ?? '',
    )
    const rows = Array.from(table?.querySelectorAll('tbody tr[data-level]') ?? [])
    // класс CSS-модуля в разработке — «_имя_хеш…»: берётся имя
    const element = (el: Element) => {
      const cls = (el.getAttribute('class') ?? '').split(/\s+/)[0] ?? ''
      return `${el.tagName.toLowerCase()}.${cls.split('_')[1] ?? cls}`
    }
    return rows.map((tr) => {
      const cells = Array.from(tr.querySelectorAll('td'))
      const [numTd, nameTd] = cells
      const name = nameTd.querySelector('button') as HTMLElement
      const range = document.createRange()
      range.selectNodeContents(name)
      const line = range.getClientRects()[0] ?? name.getBoundingClientRect()
      const lineCenter = (line.top + line.bottom) / 2
      const offsets = Array.from(numTd.querySelectorAll('button')).map((b) => {
        const r = b.getBoundingClientRect()
        return Math.round(Math.abs((r.top + r.bottom) / 2 - lineCenter))
      })
      const level = Number(tr.getAttribute('data-level'))
      const texts: { column: string; element: string; size: string }[] = []
      cells.forEach((td, i) => {
        // строка типа: название — одна ячейка на остальные столбцы
        const column = level === 0 && i === 1 ? 'тип' : (headers[i] ?? '')
        for (const el of [td, ...Array.from(td.querySelectorAll('*'))])
          if (Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()))
            texts.push({ column, element: element(el), size: getComputedStyle(el).fontSize })
      })
      return { number: numTd.textContent?.trim() ?? '', level, offsets, texts }
    })
  })
}
