import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import type { ContourAccess } from '../../api/auth'
import { ApiError } from '../../api/client'
import {
  createUser,
  patchUser,
  UK,
  type ContourRole,
  type ServiceUser,
  type UserCreate,
  type UserPatch,
} from '../../api/users'
import { Button, Input, Modal, Select, useToast } from '../../components'
import {
  LOGIN_HINT,
  LOGIN_MAX,
  LOGIN_PATTERN,
  MIN_PASSWORD,
  PASSWORD_HINT,
  ROLE_OPTIONS,
  serverError,
} from './model'
import styles from './Users.module.css'

const roleChoice = z.enum(['', 'calc_user', 'viewer'])

/** Логин и пароль — только при создании; правка меняет ФИО, флаг администратора и роли. */
function schemaFor(create: boolean) {
  return z.object({
    login: create
      ? z
          .string()
          .trim()
          .min(1, 'Введите логин')
          .max(LOGIN_MAX, `Логин — не длиннее ${LOGIN_MAX} символов`)
          .regex(LOGIN_PATTERN, `Логин: ${LOGIN_HINT.toLowerCase()}`)
      : z.string(),
    full_name: z.string().trim().max(200, 'ФИО — не длиннее 200 символов'),
    is_admin: z.boolean(),
    roles: z.record(z.string(), roleChoice),
    password: create
      ? z.string().min(MIN_PASSWORD, `Пароль — ${PASSWORD_HINT.toLowerCase()}`)
      : z.string(),
  })
}

type Values = z.infer<ReturnType<typeof schemaFor>>

const FORM_ID = 'user-form'
const SELF_ADMIN_HINT_ID = 'user-form-self-admin'

/**
 * Создание и правка пользователя (ADR-22). Контуры — из `/auth/me` администратора (все контуры);
 * у администратора сервиса ролей в контурах нет — выбор скрыт. Ошибка сервера (занятый логин,
 * защита последнего администратора — 409) — текстом `detail` в окне.
 */
export function UserDialog({
  user,
  self = false,
  contours,
  onClose,
}: {
  /** Не передан — создание */
  user?: ServiceUser
  /** Своя запись администратора: флаг «Администратор сервиса» не снимается (сервер — 409) */
  self?: boolean
  contours: ContourAccess[]
  onClose: () => void
}) {
  const create = !user
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schemaFor(create)),
    defaultValues: {
      login: user?.login ?? '',
      full_name: user?.full_name ?? '',
      is_admin: user?.is_admin ?? false,
      roles: Object.fromEntries(contours.map((c) => [c.code, user?.roles[c.code] ?? ''])),
      password: '',
    },
  })
  const isAdmin = useWatch({ control, name: 'is_admin' })

  const save = useMutation({
    mutationFn: (values: Values) => {
      if (create) {
        const roles: UserCreate['roles'] = {}
        if (!values.is_admin)
          for (const c of contours) {
            const role = values.roles[c.code]
            if (role) roles[c.code] = role
          }
        return createUser({
          login: values.login,
          full_name: values.full_name || null,
          password: values.password,
          is_admin: values.is_admin,
          roles,
        })
      }
      const body: UserPatch = { full_name: values.full_name, is_admin: values.is_admin }
      // null снимает доступ к контуру; администратору сервиса роли не нужны.
      if (!values.is_admin)
        body.roles = Object.fromEntries(
          contours.map((c) => [c.code, (values.roles[c.code] || null) as ContourRole | null]),
        )
      return patchUser(user.id, body)
    },
    onSuccess: async (saved) => {
      onClose()
      toast.show(create ? `Пользователь ${saved.login} создан` : 'Изменения сохранены')
      await queryClient.invalidateQueries({ queryKey: UK.all })
    },
    onError: (error) => {
      if (create && error instanceof ApiError && error.status === 409)
        setError('login', { message: error.message })
    },
  })
  const loginTaken = create && save.error instanceof ApiError && save.error.status === 409
  const commonError = save.error && !loginTaken ? serverError(save.error) : null

  return (
    <Modal
      open
      title={create ? 'Новый пользователь' : `Пользователь ${user.login}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : create ? 'Создать' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.form}
        aria-label={create ? 'Новый пользователь' : 'Правка пользователя'}
        noValidate
        onSubmit={handleSubmit((values) => save.mutate(values))}
      >
        {create ? (
          <div className={styles.field}>
            <Input
              label="Логин"
              autoComplete="off"
              autoFocus
              maxLength={LOGIN_MAX}
              error={errors.login?.message}
              {...register('login')}
            />
            <p className={styles.hint}>{`${LOGIN_HINT}. Регистр букв не различается.`}</p>
          </div>
        ) : null}
        <Input
          label="ФИО"
          autoComplete="off"
          error={errors.full_name?.message}
          {...register('full_name')}
        />
        <div className={styles.field}>
          <label className={styles.switch}>
            <input
              type="checkbox"
              role="switch"
              {...register('is_admin')}
              disabled={self}
              aria-describedby={self ? SELF_ADMIN_HINT_ID : undefined}
            />
            Администратор сервиса
          </label>
          {self ? (
            <p id={SELF_ADMIN_HINT_ID} className={styles.hint}>
              Свои права администратора снять нельзя
            </p>
          ) : null}
        </div>
        {isAdmin ? (
          <p className={styles.hint}>Все контуры, полные права и управление пользователями.</p>
        ) : (
          <fieldset className={styles.fieldset}>
            <legend className={`label ${styles.legend}`}>Роли в контурах</legend>
            {contours.map((c) => (
              <Select
                key={c.code}
                label={c.name}
                options={ROLE_OPTIONS}
                {...register(`roles.${c.code}`)}
              />
            ))}
            <p className={styles.hint}>
              Пользователь — полные права в контуре, гость — только просмотр.
            </p>
          </fieldset>
        )}
        {create ? (
          <Input
            label="Пароль"
            type="password"
            autoComplete="new-password"
            error={errors.password?.message}
            {...register('password')}
          />
        ) : null}
        {commonError ? (
          <p role="alert" className={styles.error}>
            {commonError}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
