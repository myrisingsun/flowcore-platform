import type { HTMLAttributes } from 'react'
import styles from './Card.module.css'
import { cx } from './cx'

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** white — на сером фоне; light — светлая на белом; dark — только акцентный блок */
  tone?: 'white' | 'light' | 'dark'
}

export function Card({ tone = 'white', className, ...rest }: CardProps) {
  return <div className={cx(styles.card, styles[tone], className)} {...rest} />
}
