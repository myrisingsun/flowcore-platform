import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { usePhoneLayout } from '../hooks/usePhoneLayout'
import buttonStyles from './Button.module.css'
import { cx } from './cx'
import { IconClose } from './icons'
import { escapeLayer, useModalLayer } from './ModalLayer'
import { usePanelState } from './panelContext'
import styles from './Popover.module.css'

/** Край окна, который стоит вровень с краем кнопки. */
type Align = 'start' | 'end'

export interface PopoverProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'title' | 'children' | 'onClick'
> {
  /** Содержимое кнопки */
  label: ReactNode
  /** Заголовок окна */
  title: string
  /** Подпись кнопки «×» окна */
  closeLabel?: string
  /** Состояние справа от заголовка («Скрыто: 2») */
  meta?: ReactNode
  align?: Align
  /** Содержимое окна; `close` закрывает его и возвращает фокус на кнопку */
  children: (close: () => void) => ReactNode
}

/**
 * Контурная кнопка с окном настроек (спринт 55, ADR-44; выделено из «Столбцов»): окно под кнопкой,
 * на телефоне — лист снизу экрана. Esc, «×» и щелчок вне окна закрывают его, фокус возвращается на
 * кнопку.
 */
export function Popover({
  label,
  title,
  closeLabel = `Закрыть «${title}»`,
  meta,
  align = 'end',
  className,
  children,
  ...rest
}: PopoverProps) {
  const [open, setOpen] = useState(false)
  // окно открыто из панели: вместе с ней и закрывается (само окно — в конце body)
  const { hidden } = usePanelState()
  const [wasHidden, setWasHidden] = useState(hidden)
  if (hidden !== wasHidden) {
    setWasHidden(hidden)
    setOpen(false)
  }
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const close = () => setOpen(false)
  return (
    <>
      <button
        type="button"
        {...rest}
        ref={button}
        className={cx(buttonStyles.button, buttonStyles.secondary, styles.button, className)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(event) => {
          // Safari не ставит фокус на нажатую кнопку — без него возвращать его было бы некуда
          event.currentTarget.focus()
          setOpen((current) => !current)
        }}
      >
        {label}
      </button>
      {open ? (
        <PopoverPanel
          id={panelId}
          title={title}
          closeLabel={closeLabel}
          meta={meta}
          align={align}
          anchor={button}
          onClose={close}
        >
          {children(close)}
        </PopoverPanel>
      ) : null}
    </>
  )
}

/** Положение окна под кнопкой (над ней — если снизу мало места). */
function placement(anchor: HTMLElement | null, width: number, align: Align): CSSProperties {
  if (!anchor) return {}
  const rect = anchor.getBoundingClientRect()
  const vw = document.documentElement.clientWidth
  const vh = window.innerHeight
  const gap = 4
  const edge = 16
  const below = vh - rect.bottom - gap - edge
  const above = rect.top - gap - edge
  const side =
    align === 'end'
      ? { right: Math.max(edge, vw - rect.right) }
      : { left: Math.max(edge, Math.min(rect.left, vw - width - edge)) }
  return below >= 320 || below >= above
    ? { top: rect.bottom + gap, ...side, maxHeight: Math.max(below, 200) }
    : { bottom: vh - rect.top + gap, ...side, maxHeight: Math.max(above, 200) }
}

function PopoverPanel({
  id,
  title,
  closeLabel,
  meta,
  align,
  anchor,
  onClose,
  children,
}: {
  id: string
  title: string
  closeLabel: string
  meta: ReactNode
  align: Align
  anchor: RefObject<HTMLButtonElement | null>
  onClose: () => void
  children: ReactNode
}) {
  const phone = usePhoneLayout()
  const panel = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const [position, setPosition] = useState<CSSProperties>({})
  useModalLayer(panel)

  useLayoutEffect(() => {
    if (phone) return
    const update = () =>
      setPosition(placement(anchor.current, panel.current?.offsetWidth ?? 0, align))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [anchor, phone, align])

  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) =>
      escapeLayer(panel.current, event, () => closeRef.current())
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return createPortal(
    <div className={cx(styles.scrim, phone && styles.sheetScrim)} onClick={onClose}>
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(styles.panel, phone ? styles.sheet : styles.popover)}
        style={phone ? undefined : position}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          {meta ? (
            <span className={styles.meta} role="status">
              {meta}
            </span>
          ) : null}
          <button type="button" className={styles.close} aria-label={closeLabel} onClick={onClose}>
            <IconClose />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}
