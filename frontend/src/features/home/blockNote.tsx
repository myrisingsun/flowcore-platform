import type { ReactNode } from 'react'
import { cx } from '../../components/cx'
import styles from './Home.module.css'

interface BlockState {
  available: boolean
  error: string | null
}

/** Ошибка или пустое состояние блока; null — блок с данными. */
export function blockNote(block: BlockState | null | undefined, empty: string): ReactNode {
  if (block?.error)
    return (
      <p className={cx(styles.note, styles.noteError)} role="alert">
        {`Не удалось загрузить блок: ${block.error}`}
      </p>
    )
  if (!block?.available) return <p className={styles.note}>{empty}</p>
  return null
}
