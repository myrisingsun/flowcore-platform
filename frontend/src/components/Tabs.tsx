import { useEffect, useRef, useState } from 'react'
import styles from './Tabs.module.css'
import { cx } from './cx'

export interface TabItem {
  id: string
  label: string
  /** вкладку нельзя выбрать (например, для неё нет данных) */
  disabled?: boolean
}

export interface TabsProps {
  items: TabItem[]
  value: string
  onChange: (id: string) => void
  label?: string
}

type Overflow = { start: boolean; end: boolean }

/**
 * Сегментированный переключатель («срезы») из дизайн-кода. Не помещается по ширине —
 * прокручивается по горизонтали, у обрезанного края — затухание.
 */
export function Tabs({ items, value, onChange, label }: TabsProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState<Overflow>({ start: false, end: false })
  // Набор вкладок — строкой: новый массив с теми же вкладками эффект не пересоздаёт.
  const itemsKey = items.map((item) => `${item.id}\u0000${item.label}`).join('\u0001')

  useEffect(() => {
    const element = ref.current
    if (!element) return
    const update = () => {
      const max = element.scrollWidth - element.clientWidth
      const next = { start: element.scrollLeft > 1, end: element.scrollLeft < max - 1 }
      setOverflow((current) =>
        current.start === next.start && current.end === next.end ? current : next,
      )
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    observer?.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [itemsKey])

  // Активная вкладка не прячется за краем прокрутки; с загрузкой шрифта ширина вкладок меняется.
  useEffect(() => {
    const show = () => {
      const element = ref.current
      if (!element || element.scrollWidth <= element.clientWidth) return
      const active = element.querySelector<HTMLElement>('[aria-selected="true"]')
      if (!active) return
      // Только горизонтальная прокрутка самого переключателя, страница не сдвигается.
      const left = active.offsetLeft
      const right = left + active.offsetWidth
      if (left < element.scrollLeft) element.scrollLeft = left
      else if (right > element.scrollLeft + element.clientWidth)
        element.scrollLeft = right - element.clientWidth
    }
    show()
    let current = true
    // в jsdom `document.fonts` нет
    void (document.fonts as FontFaceSet | undefined)?.ready.then(() => {
      if (current) show()
    })
    return () => {
      current = false
    }
  }, [value])

  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={label}
      className={cx(
        styles.tabs,
        overflow.start && styles.fadeStart,
        overflow.end && styles.fadeEnd,
      )}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === value}
          disabled={item.disabled}
          className={cx(styles.tab, item.id === value && styles.active)}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
