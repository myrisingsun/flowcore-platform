import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ME_QUERY_KEY } from '../../api/auth'
import { BK, brandingLogoUrl, type BrandingMode } from '../../api/branding'
import { ApiError } from '../../api/client'
import type { ContourCode } from '../../api/contour'
import {
  saveContourLogoMode,
  saveContourSettings,
  SK,
  uploadContourLogo,
  type AdminSettings,
} from '../../api/settings'
import logoPlaceholder from '../../assets/logo-placeholder.svg?no-inline'
import { Button, Card, Input, useToast } from '../../components'
import { DropZone } from '../imports/DropZone'
import { checkImage } from './checkImage'
import styles from './Settings.module.css'

type ContourSettings = AdminSettings['contours'][number]

const MODES = ['default', 'hidden', 'custom'] as const

const MODE_LABELS: Record<BrandingMode, string> = {
  default: 'Заглушка',
  hidden: 'Скрыт',
  custom: 'Своё изображение',
}

const FILE_HINT = 'PNG или JPEG, до 1 МБ, не больше 4000×4000 px'
const LOGO_LIMIT_MB = 1

/** Строки обрезаются по краям до проверки; длины — как на сервере. */
const schema = z.object({
  name: z.string().trim().min(1, 'Введите название контура').max(60, 'Не длиннее 60 символов'),
  short_name: z
    .string()
    .trim()
    .min(1, 'Введите короткое название')
    .max(20, 'Не длиннее 20 символов'),
  org_name: z.string().trim().max(120, 'Не длиннее 120 символов'),
})

type Values = z.infer<typeof schema>

const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Не удалось сохранить. Попробуйте ещё раз.'

const toValues = (item: ContourSettings): Values => ({
  name: item.name,
  short_name: item.short_name,
  org_name: item.org_name ?? '',
})

/** Карточка организации: названия контура и логотип (режимы, загрузка, предпросмотр). */
export function ContourCard({ item }: { item: ContourSettings }) {
  const code = item.code as ContourCode
  const queryClient = useQueryClient()
  const toast = useToast()
  const [progress, setProgress] = useState<number | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  // «Своё изображение» выбрано, но файл ещё не загружен: режим на сервере не меняется.
  const [wantCustom, setWantCustom] = useState(false)
  const mode = item.logo.mode as BrandingMode
  const selected: BrandingMode = wantCustom ? 'custom' : mode

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(item) })

  // Сохранённые значения приходят с сервера — форма начинается с них.
  const { name, short_name, org_name } = item
  useEffect(() => {
    reset({ name, short_name, org_name: org_name ?? '' })
  }, [name, short_name, org_name, reset])

  const applied = async (result: AdminSettings, message: string) => {
    queryClient.setQueryData(SK.admin, result)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SK.admin }),
      queryClient.invalidateQueries({ queryKey: BK.contour(code) }),
      // названия контуров и организации приходят в /auth/me
      queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY }),
    ])
    toast.show(message)
  }

  const saveTexts = useMutation({
    mutationFn: (values: Values) =>
      saveContourSettings(code, {
        name: values.name,
        short_name: values.short_name,
        org_name: values.org_name || null,
      }),
    onSuccess: (result) => applied(result, 'Организация сохранена'),
  })
  const saveMode = useMutation({
    mutationFn: (next: 'default' | 'hidden') => saveContourLogoMode(code, next),
    onSuccess: (result) => {
      setWantCustom(false)
      return applied(result, 'Логотип сохранён')
    },
  })
  const upload = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0)
      try {
        return await uploadContourLogo(code, file, setProgress)
      } finally {
        setProgress(null)
      }
    },
    onSuccess: (result) => {
      setWantCustom(false)
      return applied(result, 'Логотип сохранён')
    },
  })

  const busy = saveTexts.isPending || saveMode.isPending || upload.isPending
  const logoError =
    fileError ??
    (saveMode.error || upload.error ? errorMessage(saveMode.error ?? upload.error) : null)

  const chooseMode = (next: BrandingMode) => {
    setFileError(null)
    saveMode.reset()
    upload.reset()
    if (next === 'custom') {
      setWantCustom(true)
      return
    }
    setWantCustom(false)
    if (next !== mode) saveMode.mutate(next)
  }

  const onFile = (file: File) => {
    saveMode.reset()
    upload.reset()
    const problem = checkImage(file, LOGO_LIMIT_MB)
    setFileError(problem)
    if (!problem) upload.mutate(file)
  }

  const preview =
    selected === 'default'
      ? logoPlaceholder
      : selected === 'custom' && mode === 'custom'
        ? brandingLogoUrl(code, item.logo.version)
        : null
  const emptyText = selected === 'hidden' ? 'Логотип скрыт' : 'Выберите файл'

  return (
    <Card>
      <div className={styles.cardBody} data-testid={`settings-contour-${code}`}>
        <h3 className={styles.cardTitle}>{`Контур «${item.name}»`}</h3>
        <form
          className={styles.form}
          aria-label={`Названия: ${item.name}`}
          noValidate
          onSubmit={handleSubmit((values) => {
            saveTexts.reset()
            saveTexts.mutate(values)
          })}
        >
          <Input label="Название контура" error={errors.name?.message} {...register('name')} />
          <Input
            label="Коротко (переключатель)"
            error={errors.short_name?.message}
            {...register('short_name')}
          />
          <Input
            label="Организация"
            hint="Показывается в шапке вместо названия сервиса. Пусто — название сервиса."
            autoComplete="off"
            error={errors.org_name?.message}
            {...register('org_name')}
          />
          {saveTexts.error ? (
            <p role="alert" className={styles.error}>
              {errorMessage(saveTexts.error)}
            </p>
          ) : null}
          <div className={styles.actions}>
            <Button type="submit" disabled={busy || !isDirty}>
              {saveTexts.isPending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
          </div>
        </form>

        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Логотип</legend>
          <div className={styles.radios}>
            {MODES.map((value) => (
              <label key={value} className={styles.radio}>
                <input
                  type="radio"
                  name={`logo-mode-${code}`}
                  value={value}
                  checked={selected === value}
                  disabled={busy}
                  onChange={() => chooseMode(value)}
                />
                {MODE_LABELS[value]}
              </label>
            ))}
          </div>
        </fieldset>
        {selected === 'custom' ? (
          <DropZone
            title="Своё изображение"
            hint="Файл"
            text={FILE_HINT}
            accept="image/png,image/jpeg"
            progress={progress}
            disabled={busy}
            error={logoError}
            onFile={onFile}
          />
        ) : logoError ? (
          <p role="alert" className={styles.error}>
            {logoError}
          </p>
        ) : null}
        <div className={styles.surfaceLight} data-testid={`logo-preview-${code}`}>
          {preview ? (
            <img src={preview} alt="" className={styles.previewImg} />
          ) : (
            <span className={styles.empty}>{emptyText}</span>
          )}
        </div>
      </div>
    </Card>
  )
}
