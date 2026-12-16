import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { changePassword } from '../../api/auth'
import { ApiError } from '../../api/client'
import { Button, Input, Modal, useToast } from '../../components'
import { MIN_PASSWORD, PASSWORD_HINT, serverError } from '../users/model'
import styles from '../users/Users.module.css'

const schema = z
  .object({
    current: z.string().min(1, 'Введите текущий пароль'),
    next: z.string().min(MIN_PASSWORD, `Новый пароль — ${PASSWORD_HINT.toLowerCase()}`),
    repeat: z.string().min(1, 'Повторите новый пароль'),
  })
  .refine((values) => values.next === values.repeat, {
    path: ['repeat'],
    message: 'Пароли не совпадают',
  })

type Values = z.infer<typeof schema>

const FORM_ID = 'change-password'

/**
 * «Сменить пароль» из меню профиля (ADR-22): текущий пароль и новый дважды. Сервер выдаёт новую
 * cookie — сессия продолжается; неверный текущий пароль (400) — у поля, блокировка (423) — общим
 * текстом. Пароли не сохраняются нигде, кроме формы.
 */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast()
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(schema) })
  const change = useMutation({
    mutationFn: (values: Values) =>
      changePassword({ current_password: values.current, new_password: values.next }),
    onSuccess: () => {
      onClose()
      toast.show('Пароль изменён')
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 400)
        setError('current', { message: error.message })
    },
  })
  const commonError =
    change.error && !(change.error instanceof ApiError && change.error.status === 400)
      ? serverError(change.error)
      : null
  return (
    <Modal
      open
      title="Смена пароля"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={change.isPending}>
            {change.isPending ? 'Сохраняем…' : 'Сменить пароль'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.form}
        aria-label="Смена пароля"
        noValidate
        onSubmit={handleSubmit((values) => change.mutate(values))}
      >
        <Input
          label="Текущий пароль"
          type="password"
          autoComplete="current-password"
          autoFocus
          error={errors.current?.message}
          {...register('current')}
        />
        <Input
          label="Новый пароль"
          type="password"
          autoComplete="new-password"
          error={errors.next?.message}
          {...register('next')}
        />
        <Input
          label="Повторите новый пароль"
          type="password"
          autoComplete="new-password"
          error={errors.repeat?.message}
          {...register('repeat')}
        />
        <p className={styles.hint}>{PASSWORD_HINT}. Остальные сеансы входа будут завершены.</p>
        {commonError ? (
          <p role="alert" className={styles.error}>
            {commonError}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
