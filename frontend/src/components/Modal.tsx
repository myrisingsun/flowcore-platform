import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from './cx'
import { escapeLayer, useModalLayer } from './ModalLayer'
import styles from './Modal.module.css'

export interface ModalProps {
  open: boolean
  title: string
  /** Приглушённая приставка перед названием в том же заголовке (индекс процесса «Ф.1») */
  titlePrefix?: string
  onClose: () => void
  children: ReactNode
  /** Кнопки действий внизу окна */
  actions?: ReactNode
  /** Широкое окно (предпросмотр таблиц); `xl` — ещё шире (карточка процесса: девять вкладок в ряд) */
  wide?: boolean | 'xl'
}

export function Modal({ open, title, titlePrefix, onClose, children, actions, wide }: ModalProps) {
  const titleId = useId()
  const dialog = useRef<HTMLDivElement>(null)
  // Фокус внутри окна по кругу, фон не прокручивается (в том числе в iOS Safari).
  useModalLayer(dialog, open)

  useEffect(() => {
    if (!open) return
    // Esc — только если окно верхний слой (панель «Столбцы» внутри закрывается первой).
    const onKeyDown = (event: KeyboardEvent) => escapeLayer(dialog.current, event, onClose)
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div className={styles.scrim} onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        data-modal=""
        tabIndex={-1}
        aria-labelledby={titleId}
        className={cx(styles.dialog, wide && styles.wide, wide === 'xl' && styles.extraWide)}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId} className={styles.title}>
          {titlePrefix ? (
            <>
              <span className={styles.titlePrefix}>{titlePrefix}</span>{' '}
            </>
          ) : null}
          {title}
        </h2>
        <div className={styles.body}>{children}</div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
    </div>,
    document.body,
  )
}
