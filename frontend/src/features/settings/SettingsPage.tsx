import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ME_QUERY_KEY } from '../../api/auth'
import { ApiError } from '../../api/client'
import {
  fetchAdminSettings,
  saveServiceTexts,
  SK,
  type AdminSettings,
  type ImageSlot,
} from '../../api/settings'
import { Button, Card, Input, useToast } from '../../components'
import { ContourCard } from './ContourCard'
import { ImageSlotCard } from './ImageSlotCard'
import { ServiceDataSection } from './ServiceDataSection'
import styles from './Settings.module.css'

const SLOT_TITLES: Array<[ImageSlot, string]> = [
  ['login_logo', 'Логотип'],
  ['login_photo_1', 'Фото 1'],
  ['login_photo_2', 'Фото 2'],
  ['login_photo_3', 'Фото 3'],
]

/** Строки обрезаются по краям до проверки; длины — как на сервере. */
const schema = z.object({
  service_name: z
    .string()
    .trim()
    .min(1, 'Введите название сервиса')
    .max(80, 'Не длиннее 80 символов'),
  tagline: z.string().trim().max(120, 'Не длиннее 120 символов'),
})

type Values = z.infer<typeof schema>

const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Не удалось сохранить. Попробуйте ещё раз.'

/**
 * «Настройки сервиса» (спринт 47): название и подпись, изображения страницы входа, названия и
 * логотипы организаций. Только администратор сервиса (`ServiceAdminOnly`).
 */
export function SettingsPage() {
  const settings = useQuery({ queryKey: SK.admin, queryFn: fetchAdminSettings })

  return (
    <div className={styles.page}>
      <div className={styles.headText}>
        <span className="label">Администрирование</span>
        <h2 className={styles.title}>Настройки сервиса</h2>
      </div>
      <p className={styles.hint}>
        Название, подпись и изображения страницы входа, названия организаций и их логотипы.
      </p>
      {settings.isLoading ? (
        <p className={styles.hint} role="status">
          Загружаем настройки…
        </p>
      ) : settings.data ? (
        <>
          <ServiceTexts data={settings.data} />
          <section className={styles.section} data-testid="settings-login">
            <h3 className={styles.sectionTitle}>Страница входа</h3>
            <div className={styles.slots}>
              {SLOT_TITLES.map(([slot, title]) => (
                <ImageSlotCard
                  key={slot}
                  slot={slot}
                  title={title}
                  version={settings.data.images[slot] ?? 0}
                />
              ))}
            </div>
          </section>
          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>Организации</h3>
            <div className={styles.contours}>
              {settings.data.contours.map((item) => (
                <ContourCard key={item.code} item={item} />
              ))}
            </div>
          </section>
          <ServiceDataSection />
        </>
      ) : (
        <p role="alert" className={styles.error}>
          {errorMessage(settings.error)}
        </p>
      )}
    </div>
  )
}

function ServiceTexts({ data }: { data: AdminSettings }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { service_name: data.service_name, tagline: data.tagline },
  })
  const { service_name, tagline } = data
  useEffect(() => {
    reset({ service_name, tagline })
  }, [service_name, tagline, reset])

  const save = useMutation({
    mutationFn: saveServiceTexts,
    onSuccess: async (result) => {
      queryClient.setQueryData(SK.admin, result)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: SK.admin }),
        queryClient.invalidateQueries({ queryKey: SK.public }),
        // название сервиса — в /auth/me (шапка, меню, заголовок вкладки)
        queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY }),
      ])
      toast.show('Настройки сохранены')
    },
  })

  return (
    <section className={styles.section} data-testid="settings-service">
      <h3 className={styles.sectionTitle}>Сервис</h3>
      <Card>
        <form
          className={styles.form}
          aria-label="Сервис"
          noValidate
          onSubmit={handleSubmit((values) => {
            save.reset()
            save.mutate(values)
          })}
        >
          <Input
            label="Название сервиса"
            autoComplete="off"
            error={errors.service_name?.message}
            {...register('service_name')}
          />
          <Input
            label="Подпись на странице входа"
            hint="Пусто — подписи на странице входа нет."
            autoComplete="off"
            error={errors.tagline?.message}
            {...register('tagline')}
          />
          {save.error ? (
            <p role="alert" className={styles.error}>
              {errorMessage(save.error)}
            </p>
          ) : null}
          <div className={styles.actions}>
            <Button type="submit" disabled={save.isPending || !isDirty}>
              {save.isPending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
          </div>
        </form>
      </Card>
    </section>
  )
}
