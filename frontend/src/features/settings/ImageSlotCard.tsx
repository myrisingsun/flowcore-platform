import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import {
  deleteServiceImage,
  publicImageUrl,
  SK,
  uploadServiceImage,
  type ImageSlot,
} from '../../api/settings'
import { Button, useToast } from '../../components'
import { checkImage } from './checkImage'
import styles from './Settings.module.css'

/** Предел размера в браузере; размеры в пикселях и содержимое проверяет сервер. */
const SLOT_LIMITS: Record<ImageSlot, number> = {
  login_logo: 1,
  login_photo_1: 10,
  login_photo_2: 10,
  login_photo_3: 10,
}

const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Не удалось выполнить действие. Попробуйте ещё раз.'

export interface ImageSlotCardProps {
  slot: ImageSlot
  title: string
  /** Версия изображения: `updated_at` в мс, `0` — слот пуст */
  version: number
}

/** Изображение страницы входа: превью или заглушка, «Загрузить», «Удалить». */
export function ImageSlotCard({ slot, title, version }: ImageSlotCardProps) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const inputRef = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const limit = SLOT_LIMITS[slot]

  const applied = async (message: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SK.admin }),
      queryClient.invalidateQueries({ queryKey: SK.public }),
    ])
    toast.show(message)
  }

  const upload = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0)
      try {
        return await uploadServiceImage(slot, file, setProgress)
      } finally {
        setProgress(null)
      }
    },
    onSuccess: () => applied('Изображение загружено'),
  })
  const remove = useMutation({
    mutationFn: () => deleteServiceImage(slot),
    onSuccess: () => applied('Изображение удалено'),
  })

  const busy = upload.isPending || remove.isPending
  const error =
    fileError ?? (upload.error || remove.error ? errorMessage(upload.error ?? remove.error) : null)

  const onFile = (file: File) => {
    upload.reset()
    remove.reset()
    const problem = checkImage(file, limit)
    setFileError(problem)
    if (!problem) upload.mutate(file)
  }

  return (
    <div role="group" aria-label={title} className={styles.slot}>
      <span className={styles.slotTitle}>{title}</span>
      <div className={slot === 'login_logo' ? styles.slotPreviewWide : styles.slotPreview}>
        {version > 0 ? (
          <img
            src={publicImageUrl(slot, version)}
            alt={`Превью: ${title}`}
            className={styles.slotImg}
          />
        ) : (
          <span className={styles.empty}>Не загружено</span>
        )}
      </div>
      <p className={styles.meta}>{`PNG или JPEG, до ${limit} МБ`}</p>
      <input
        ref={inputRef}
        type="file"
        hidden
        aria-label={`Файл: ${title}`}
        accept="image/png,image/jpeg"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onFile(file)
          event.target.value = ''
        }}
      />
      {progress !== null ? (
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
      <div className={styles.actions}>
        <Button variant="secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
          Загрузить
        </Button>
        <Button
          variant="secondary"
          disabled={busy || version === 0}
          onClick={() => {
            upload.reset()
            setFileError(null)
            remove.mutate()
          }}
        >
          Удалить
        </Button>
      </div>
    </div>
  )
}
