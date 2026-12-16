import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import type { ContourAccess } from '../../api/auth'
import {
  deactivateUser,
  fetchUsers,
  patchUser,
  resetUserPassword,
  UK,
  type ServiceUser,
} from '../../api/users'
import { Button, Card, Chip, Input, Modal, useToast } from '../../components'
import type { CardLayout, Column } from '../../components'
import type { ChipProps } from '../../components/Chip'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { useMe } from '../auth/useAuth'
import {
  MIN_PASSWORD,
  PASSWORD_HINT,
  rolesText,
  serverError,
  STATUS_LABELS,
  statusOf,
  type UserStatus,
} from './model'
import { UserDialog } from './UserDialog'
import styles from './Users.module.css'

/**
 * Статусные тона дизайн-кода: действующая запись — `input`, как у юридических должностей и
 * ИТ-систем; отключённая — нейтральный чип; заблокированная — `undefined`, как «Просрочено».
 */
const STATUS_TONES: Record<UserStatus, ChipProps['tone']> = {
  active: 'input',
  inactive: 'neutral',
  locked: 'undefined',
}

const CARD: CardLayout<ServiceUser> = {
  title: ['login'],
  summary: ['roles', 'status'],
}

type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; user: ServiceUser }
  | { kind: 'password'; user: ServiceUser }
  | { kind: 'toggle'; user: ServiceUser }

function columns(
  contours: ContourAccess[],
  open: (dialog: Dialog) => void,
  /**
   * Id текущего администратора: свой пароль — «Сменить пароль» в профиле, сброс — 409;
   * отключить себя нельзя (409) — кнопки нет.
   */
  selfId: string | undefined,
): Column<ServiceUser>[] {
  return [
    { key: 'login', header: 'Логин', required: true, render: (user) => user.login },
    { key: 'full_name', header: 'ФИО', render: (user) => user.full_name || '—' },
    { key: 'roles', header: 'Роли', render: (user) => rolesText(user, contours) },
    {
      key: 'status',
      header: 'Статус',
      render: (user) => {
        const status = statusOf(user)
        return <Chip tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Chip>
      },
    },
    {
      key: 'actions',
      header: '',
      render: (user) => (
        <div className={styles.actions}>
          {user.is_active ? (
            <>
              <Button
                variant="text"
                aria-label={`Изменить: ${user.login}`}
                onClick={() => open({ kind: 'edit', user })}
              >
                Изменить
              </Button>
              {user.id === selfId ? null : (
                <Button
                  variant="text"
                  aria-label={`Сбросить пароль: ${user.login}`}
                  onClick={() => open({ kind: 'password', user })}
                >
                  Сбросить пароль
                </Button>
              )}
            </>
          ) : null}
          {user.id === selfId ? null : (
            <Button
              variant="text"
              aria-label={`${user.is_active ? 'Отключить' : 'Включить'}: ${user.login}`}
              onClick={() => open({ kind: 'toggle', user })}
            >
              {user.is_active ? 'Отключить' : 'Включить'}
            </Button>
          )}
        </div>
      ),
    },
  ]
}

/**
 * «Администрирование → Пользователи» (спринт 32, ADR-22, только администратор сервиса):
 * учётные записи, роли в контурах, сброс пароля, отключение и включение. ФИО — только в
 * таблице и форме: не в адресе страницы, localStorage и консоли.
 */
export function UsersPage() {
  const { data: me } = useMe()
  const contours = me?.contours ?? []
  const [includeInactive, setIncludeInactive] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const list = useQuery({
    queryKey: UK.list(includeInactive),
    queryFn: () => fetchUsers(includeInactive),
  })
  const close = () => setDialog(null)

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className="label">Администрирование</span>
          <h2 className={styles.title}>Пользователи</h2>
        </div>
        <Button onClick={() => setDialog({ kind: 'create' })}>Добавить пользователя</Button>
      </div>
      <p className={styles.hint}>
        Администратор — все контуры и управление пользователями; пользователь — полные права в своих
        контурах; гость — только просмотр. Отключённый пользователь не может войти, его история
        сохраняется.
      </p>
      <div className={styles.toolbar}>
        <label className={styles.switch}>
          <input
            type="checkbox"
            role="switch"
            checked={includeInactive}
            onChange={(event) => setIncludeInactive(event.target.checked)}
          />
          Показать отключённых
        </label>
      </div>
      {list.data ? (
        <Card className={styles.tableWrap}>
          <ResponsiveTable<ServiceUser>
            id="admin.users"
            label="Пользователи"
            card={CARD}
            rowKey={(user) => user.id}
            rows={list.data}
            emptyText="Пользователей нет"
            columns={columns(contours, setDialog, me?.id)}
          />
        </Card>
      ) : list.isLoading ? (
        <p className={styles.meta} role="status">
          Загрузка…
        </p>
      ) : (
        <p role="alert" className={styles.error}>
          {serverError(list.error)}
        </p>
      )}
      {dialog?.kind === 'create' ? <UserDialog contours={contours} onClose={close} /> : null}
      {dialog?.kind === 'edit' ? (
        <UserDialog
          user={dialog.user}
          self={dialog.user.id === me?.id}
          contours={contours}
          onClose={close}
        />
      ) : null}
      {dialog?.kind === 'password' ? (
        <ResetPasswordDialog user={dialog.user} onClose={close} />
      ) : null}
      {dialog?.kind === 'toggle' ? <ToggleDialog user={dialog.user} onClose={close} /> : null}
    </div>
  )
}

const resetSchema = z.object({
  password: z.string().min(MIN_PASSWORD, `Пароль — ${PASSWORD_HINT.toLowerCase()}`),
})
type ResetValues = z.infer<typeof resetSchema>

const RESET_FORM_ID = 'user-reset-password'

/** Сброс пароля: блокировка входа снимается, прежние сеансы пользователя завершаются. */
function ResetPasswordDialog({ user, onClose }: { user: ServiceUser; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ResetValues>({ resolver: zodResolver(resetSchema), defaultValues: { password: '' } })
  const reset = useMutation({
    mutationFn: (values: ResetValues) => resetUserPassword(user.id, values.password),
    onSuccess: async () => {
      onClose()
      toast.show(`Пароль ${user.login} сброшен`)
      await queryClient.invalidateQueries({ queryKey: UK.all })
    },
  })
  return (
    <Modal
      open
      title={`Сброс пароля: ${user.login}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={RESET_FORM_ID} disabled={reset.isPending}>
            {reset.isPending ? 'Сохраняем…' : 'Сбросить пароль'}
          </Button>
        </>
      }
    >
      <form
        id={RESET_FORM_ID}
        className={styles.form}
        aria-label="Сброс пароля"
        noValidate
        onSubmit={handleSubmit((values) => reset.mutate(values))}
      >
        <Input
          label="Новый пароль"
          type="password"
          autoComplete="new-password"
          autoFocus
          error={errors.password?.message}
          {...register('password')}
        />
        <p className={styles.hint}>
          {PASSWORD_HINT}. Блокировка входа снимется, текущие сеансы пользователя завершатся.
        </p>
        {reset.error ? (
          <p role="alert" className={styles.error}>
            {serverError(reset.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

/** Отключение (DELETE) и включение (PATCH `is_active: true`) с подтверждением. */
function ToggleDialog({ user, onClose }: { user: ServiceUser; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const disable = user.is_active
  const toggle = useMutation({
    mutationFn: async () => {
      if (disable) await deactivateUser(user.id)
      else await patchUser(user.id, { is_active: true })
    },
    onSuccess: async () => {
      onClose()
      toast.show(
        disable ? `Пользователь ${user.login} отключён` : `Пользователь ${user.login} включён`,
      )
      await queryClient.invalidateQueries({ queryKey: UK.all })
    },
  })
  return (
    <Modal
      open
      title={disable ? 'Отключить пользователя?' : 'Включить пользователя?'}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={toggle.isPending} onClick={() => toggle.mutate()}>
            {disable ? 'Отключить' : 'Включить'}
          </Button>
        </>
      }
    >
      <p>
        {disable
          ? `${user.login} не сможет войти, текущие сеансы завершатся сразу. История и авторство сохранятся, включить можно в любой момент.`
          : `${user.login} снова сможет войти.`}
      </p>
      {toggle.error ? (
        <p role="alert" className={styles.error}>
          {serverError(toggle.error)}
        </p>
      ) : null}
    </Modal>
  )
}
