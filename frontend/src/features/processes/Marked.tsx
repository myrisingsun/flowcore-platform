import { segments } from './model'
import styles from './Processes.module.css'

/** Текст с выделением пометок заказчика и совпадений с поиском. */
export function Marked({ text, query = '' }: { text: string | null; query?: string }) {
  if (!text) return <span className={styles.muted}>—</span>
  return (
    <>
      {segments(text, query).map((s, i) => {
        const cls = [s.flag ? styles.flag : '', s.hit ? styles.hit : ''].join(' ').trim()
        if (s.hit)
          return (
            <mark key={i} className={cls}>
              {s.text}
            </mark>
          )
        return s.flag ? (
          <span key={i} className={cls} data-flag="">
            {s.text}
          </span>
        ) : (
          s.text
        )
      })}
    </>
  )
}
