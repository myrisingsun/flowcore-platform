import { useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Button } from '../../components'
import styles from './Imports.module.css'

export interface DropZoneProps {
  title: string
  hint: string
  progress: number | null
  disabled?: boolean
  error?: string | null
  /** Подсказка под заголовком и допустимые типы файлов (по умолчанию — Excel). */
  text?: string
  accept?: string
  /** Якорь зоны для ссылок из меню. */
  id?: string
  /** id заголовка — для подписи области и описания кнопок рядом с зоной. */
  titleId?: string
  onFile: (file: File) => void
  /** Пояснение между заголовком и подсказкой. */
  children?: ReactNode
}

const XLSX_ACCEPT = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Зона перетаскивания файла с индикатором прогресса. */
export function DropZone({
  title,
  hint,
  progress,
  disabled,
  error,
  text = 'Перетащите файл .xlsx сюда или выберите на компьютере.',
  accept = XLSX_ACCEPT,
  id,
  titleId,
  onFile,
  children,
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const busy = progress !== null

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setOver(false)
    const file = event.dataTransfer.files[0]
    if (file && !disabled && !busy) onFile(file)
  }

  return (
    <div
      id={id}
      className={`${styles.zone} ${over ? styles.over : ''}`}
      data-testid="dropzone"
      onDragOver={(event) => {
        event.preventDefault()
        if (!disabled) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <span className="label">{hint}</span>
      <h3 id={titleId} className={styles.zoneTitle}>
        {title}
      </h3>
      {children}
      <p className={styles.zoneText}>{text}</p>
      <input
        ref={inputRef}
        type="file"
        hidden
        aria-label={`Файл: ${title}`}
        accept={accept}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onFile(file)
          event.target.value = ''
        }}
      />
      <Button
        variant="secondary"
        disabled={disabled || busy}
        onClick={() => inputRef.current?.click()}
      >
        Выбрать файл
      </Button>
      {busy ? (
        <div
          className={styles.progress}
          role="progressbar"
          aria-label="Загрузка файла"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div className={styles.progressBar} style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
