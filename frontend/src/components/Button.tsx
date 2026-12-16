import { forwardRef, type ButtonHTMLAttributes } from 'react'
import styles from './Button.module.css'
import { cx } from './cx'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary — графит; secondary — контур; accent — «Рассчитать»; text — текстовая */
  variant?: 'primary' | 'secondary' | 'accent' | 'text'
  size?: 'md' | 'lg'
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', type = 'button', className, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(styles.button, styles[variant], size === 'lg' && styles.lg, className)}
      {...rest}
    />
  )
})
