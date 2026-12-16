import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../../api/client'
import { errorText } from '../../../api/reference'
import {
  archiveRiskDictionaryItem,
  createRiskDictionaryItem,
  fetchRiskDictionary,
  RK,
  updateRiskDictionaryItem,
  type RiskDictionaryItem,
  type RiskDictionaryKind,
} from '../../../api/risk'
import { Button, Card, Chip, Input, Modal, Select, Table, useToast } from '../../../components'
import { cx } from '../../../components/cx'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import { useCanEdit } from '../../useCanEdit'
import { DICTIONARY_KINDS } from './model'
import { NAME_MAX, required, sortField } from './limits'
import styles from './Methodology.module.css'

const schema = z.object({
  name: required('Укажите наименование', NAME_MAX),
  sort: sortField(true),
})
type Values = z.infer<typeof schema>

function ItemModal({
  kind,
  item,
  onClose,
}: {
  kind: RiskDictionaryKind
  item: RiskDictionaryItem | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: item?.name ?? '', sort: item ? String(item.sort) : '' },
  })
  const save = useMutation({
    mutationFn: (values: Values) => {
      const body = {
        name: values.name.trim(),
        sort: values.sort.trim() === '' ? null : Number(values.sort),
      }
      return item
        ? updateRiskDictionaryItem(kind, item.id, body)
        : createRiskDictionaryItem(kind, body)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RK.dictionaries })
      toast.show(item ? 'Значение переименовано' : 'Значение добавлено')
      onClose()
    },
  })
  return (
    <Modal
      open
      title={item ? 'Переименовать значение' : 'Новое значение'}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-dictionary-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-dictionary-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <Input label="Наименование" error={errors.name?.message} {...register('name')} />
        <Input
          label="Порядок"
          inputMode="numeric"
          error={errors.sort?.message}
          {...register('sort')}
        />
        {save.error ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

/** Справочники модуля рисков (FR-M-08): используемое значение не удаляется. */
export function DictionariesTab() {
  const canEdit = useCanEdit()
  const narrow = usePhoneLayout()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [kind, setKind] = useState<RiskDictionaryKind>('sources')
  const [archived, setArchived] = useState(false)
  const [editing, setEditing] = useState<RiskDictionaryItem | 'new' | null>(null)
  const [blocked, setBlocked] = useState<{ name: string; error: ApiError } | null>(null)
  const list = useQuery({
    queryKey: RK.dictionary(kind, archived),
    queryFn: () => fetchRiskDictionary(kind, archived),
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey: RK.dictionaries })
  const archive = useMutation({
    mutationFn: (item: RiskDictionaryItem) => archiveRiskDictionaryItem(kind, item.id),
    onSuccess: async (item) => {
      await refresh()
      toast.show(`«${item.name}» в архиве`)
    },
    onError: (error, item) => {
      if (error instanceof ApiError && error.status === 409 && error.usedBy.length > 0)
        setBlocked({ name: item.name, error })
      else toast.show(errorText(error))
    },
  })
  const restore = useMutation({
    mutationFn: (item: RiskDictionaryItem) =>
      updateRiskDictionaryItem(kind, item.id, { is_active: true }),
    onSuccess: async (item) => {
      await refresh()
      toast.show(`«${item.name}» восстановлено`)
    },
    onError: (error) => toast.show(errorText(error)),
  })

  return (
    <Card>
      <section className={styles.section} aria-label="Справочники">
        <div className={styles.sectionHead}>
          <h3 className={styles.sectionTitle}>Справочники</h3>
          {canEdit ? (
            <Button variant="secondary" onClick={() => setEditing('new')}>
              Добавить значение
            </Button>
          ) : null}
        </div>
        <p className={styles.hint}>
          Справочники общие для всех версий методологии. Используемое значение нельзя удалить —
          только архивировать, когда записи перестанут на него ссылаться.
        </p>
        <div className={styles.compare}>
          <Select
            label="Справочник"
            options={DICTIONARY_KINDS}
            value={kind}
            onChange={(event) => setKind(event.target.value as RiskDictionaryKind)}
          />
          <label className={cx(styles.switch, !narrow && 'field-row-action')}>
            <input
              type="checkbox"
              checked={archived}
              onChange={(event) => setArchived(event.target.checked)}
            />
            Показывать архивные
          </label>
        </div>
        {list.error ? (
          <p role="alert" className={styles.error}>
            {errorText(list.error)}
          </p>
        ) : null}
        <Table
          id="risk.methodology.dictionary"
          scroll
          rowKey={(row) => String(row.id)}
          rows={list.data ?? []}
          emptyText={list.isLoading ? 'Загрузка…' : 'Значений нет'}
          columns={[
            { key: 'name', header: 'Наименование', required: true, render: (row) => row.name },
            { key: 'sort', header: 'Порядок', numeric: true, render: (row) => row.sort },
            {
              key: 'status',
              header: 'Статус',
              render: (row) =>
                row.is_active ? <Chip>Действует</Chip> : <Chip tone="fixed">Архив</Chip>,
            },
            ...(canEdit
              ? [
                  {
                    key: 'actions',
                    header: '',
                    render: (row: RiskDictionaryItem) => (
                      <div className={styles.inline}>
                        <Button
                          variant="text"
                          aria-label={`Переименовать «${row.name}»`}
                          onClick={() => setEditing(row)}
                        >
                          Переименовать
                        </Button>
                        {row.is_active ? (
                          <Button
                            variant="text"
                            aria-label={`Архивировать «${row.name}»`}
                            disabled={archive.isPending}
                            onClick={() => archive.mutate(row)}
                          >
                            Архивировать
                          </Button>
                        ) : (
                          <Button
                            variant="text"
                            aria-label={`Восстановить «${row.name}»`}
                            disabled={restore.isPending}
                            onClick={() => restore.mutate(row)}
                          >
                            Восстановить
                          </Button>
                        )}
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </section>
      {editing ? (
        <ItemModal
          kind={kind}
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <Modal
        open={blocked !== null}
        title="Значение используется"
        onClose={() => setBlocked(null)}
        actions={<Button onClick={() => setBlocked(null)}>Понятно</Button>}
      >
        {blocked ? (
          <div className={styles.section}>
            <p role="alert" className={styles.text}>
              {blocked.error.message}
            </p>
            <p className={styles.hint}>
              «{blocked.name}» используется в записях ({blocked.error.usedBy.length}):
            </p>
            <ul className={styles.list} aria-label="Использующие записи">
              {blocked.error.usedBy.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>
    </Card>
  )
}
