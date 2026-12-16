import type { AnchorHTMLAttributes } from 'react'
import styles from './Button.module.css'
import { cx } from './cx'

export interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: 'primary' | 'secondary' | 'accent' | 'text'
}

/** Ссылка в облике кнопки (например, выгрузка файла обычным GET). */
export function ButtonLink({ variant = 'secondary', className, ...rest }: ButtonLinkProps) {
  return <a className={cx(styles.button, styles[variant], className)} {...rest} />
}
