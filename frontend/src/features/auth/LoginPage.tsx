import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { z } from 'zod'
import {
  fetchPublicSettings,
  publicImageUrl,
  SK,
  type ImageSlot,
  type PublicSettings,
} from '../../api/settings'
import logoPlaceholder from '../../assets/logo-placeholder.svg?no-inline'
import { Button, Input } from '../../components'
import { DEFAULT_SERVICE_NAME } from '../settings/useServiceNames'
import styles from './LoginPage.module.css'
import { useLogin, useMe } from './useAuth'

const DEFAULT_TAGLINE = 'HR-функция · внутренний инструмент'

const PHOTOS: Array<{ slot: ImageSlot; className: string }> = [
  { slot: 'login_photo_1', className: styles.photoTower },
  { slot: 'login_photo_2', className: styles.photoDetail },
  { slot: 'login_photo_3', className: styles.photoLobby },
]

const schema = z.object({
  login: z.string().trim().min(1, 'Введите логин'),
  password: z.string().min(1, 'Введите пароль'),
})

type FormValues = z.infer<typeof schema>

export function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from ?? '/'
  const { data: user } = useMe()
  const loginMutation = useLogin()
  const queryClient = useQueryClient()
  // Без сессии: названия и изображения читаются анонимно; ошибка — значения по умолчанию.
  const settings = useQuery({
    queryKey: SK.public,
    queryFn: fetchPublicSettings,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const pending = settings.isPending
  const loaded: Pick<PublicSettings, 'service_name' | 'tagline' | 'images'> | undefined =
    settings.data
  const serviceName = loaded?.service_name ?? DEFAULT_SERVICE_NAME
  const tagline = loaded ? loaded.tagline : DEFAULT_TAGLINE
  const images = loaded?.images ?? {}
  // Не загрузившееся изображение скрывается до смены адреса, настройка перечитывается.
  const [failed, setFailed] = useState<string[]>([])
  const imageSrc = (slot: ImageSlot) => {
    const version = images[slot] ?? 0
    const src = version > 0 ? publicImageUrl(slot, version) : null
    return src && !failed.includes(src) ? src : null
  }
  const onImageError = (src: string) => {
    setFailed((prev) => [...prev, src])
    void queryClient.invalidateQueries({ queryKey: SK.public })
  }
  const logoSrc = pending ? null : (imageSrc('login_logo') ?? logoPlaceholder)

  useEffect(() => {
    if (!pending) document.title = serviceName
  }, [pending, serviceName])

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema) })

  if (user) return <Navigate to={from} replace />

  const onSubmit = (values: FormValues) =>
    loginMutation.mutate(values, { onSuccess: () => navigate(from, { replace: true }) })

  return (
    <main className={styles.page}>
      <div className={styles.grid}>
        <div className={styles.left}>
          <div className={styles.intro}>
            {pending || !tagline ? null : <span className="label">{tagline}</span>}
            {pending ? null : <h1 className={styles.title}>{serviceName}</h1>}
          </div>
          <form className={styles.form} onSubmit={handleSubmit(onSubmit)} noValidate>
            <Input
              label="Логин"
              fieldSize="lg"
              autoComplete="username"
              autoFocus
              error={errors.login?.message}
              {...register('login')}
            />
            <Input
              label="Пароль"
              type="password"
              fieldSize="lg"
              autoComplete="current-password"
              error={errors.password?.message}
              {...register('password')}
            />
            {loginMutation.error ? (
              <p role="alert" className={styles.formError}>
                {loginMutation.error.message}
              </p>
            ) : null}
            <div className={styles.actions}>
              <Button type="submit" size="lg" disabled={loginMutation.isPending}>
                {loginMutation.isPending ? 'Входим…' : 'Войти'}
              </Button>
            </div>
          </form>
          <p className={styles.hint}>
            Доступ выдаёт администратор сервиса. Роли: администратор, пользователь, гость.
          </p>
        </div>
        <div className={styles.photos}>
          {PHOTOS.map(({ slot, className }) => {
            const src = pending ? null : imageSrc(slot)
            return src ? (
              <img
                key={slot}
                src={src}
                alt=""
                className={`${styles.photo} ${className}`}
                onError={() => onImageError(src)}
              />
            ) : (
              <div
                key={slot}
                data-testid="login-photo-placeholder"
                className={`${styles.photo} ${styles.photoPlaceholder} ${className}`}
              />
            )
          })}
        </div>
      </div>
      {logoSrc ? (
        <img
          src={logoSrc}
          alt="Логотип"
          className={
            logoSrc === logoPlaceholder ? styles.logo : `${styles.logo} ${styles.logoCustom}`
          }
          onError={() => onImageError(logoSrc)}
        />
      ) : null}
    </main>
  )
}
