import type { MouseEvent, ReactNode } from 'react'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import styles from './StageGrid.module.css'

/**
 * Обход большой области с клавиатуры (спринт 62, ADR-47): перед ней — «Пропустить …», после неё, у
 * того же родителя, — «К началу …». Видны только в фокусе. Кнопки, а не ссылки с якорем: адрес
 * страницы не меняется.
 */
const to = (side: 'over' | 'back') => (event: MouseEvent<HTMLElement>) =>
  event.currentTarget
    .parentElement!.querySelector<HTMLElement>(`:scope > [data-skip="${side}"]`)
    ?.focus()

const look = cx(buttonStyles.button, buttonStyles.secondary, styles.skip)

export const SkipOver = ({ children }: { children: ReactNode }) => (
  <button type="button" className={look} data-skip="over" onClick={to('back')}>
    {children}
  </button>
)

export const SkipBack = ({ children }: { children: ReactNode }) => (
  <button type="button" className={cx(look, styles.skipBack)} data-skip="back" onClick={to('over')}>
    {children}
  </button>
)
