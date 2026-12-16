import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { errorText, fetchSettings, patchSetting, QK, type Setting } from '../../api/reference'
import { Button, Card, Chip, Input, Modal, useToast } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { parseNumber } from '../structure/schemas'
import { settingSchema } from './settingSchema'
import { useCanEdit } from '../useCanEdit'
import styles from './Drivers.module.css'

type FormValues = { value: string }

function EditSettingModal({ setting, onClose }: { setting: Setting; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(settingSchema(setting.code)),
    defaultValues: { value: setting.value === null ? '' : String(setting.value) },
  })
  const save = useMutation({
    mutationFn: (values: FormValues) => patchSetting(setting.code, parseNumber(values.value)),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QK.settings }),
        queryClient.invalidateQueries({ queryKey: QK.audit }),
      ])
      toast.show(`Параметр ${setting.code} сохранён`)
      onClose()
    },
  })
  return (
    <Modal
      open
      title={`${setting.code} — ${setting.name ?? ''}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="setting-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form id="setting-form" onSubmit={handleSubmit((values) => save.mutate(values))} noValidate>
        <Input
          label="Значение"
          unit={setting.unit ?? undefined}
          inputMode="decimal"
          error={errors.value?.message}
          {...register('value')}
        />
        {setting.comment ? <p className={styles.comment}>{setting.comment}</p> : null}
        {save.error ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

export function SettingsSection() {
  const canEdit = useCanEdit()
  const { data, isLoading, error } = useQuery({ queryKey: QK.settings, queryFn: fetchSettings })
  const [editing, setEditing] = useState<Setting | null>(null)

  return (
    <section className={styles.section} aria-labelledby="settings-title">
      <div className={styles.head}>
        <span className="label">Справочники</span>
        <h3 id="settings-title" className={styles.sectionTitle}>
          Параметры портфеля (G01–G09)
        </h3>
      </div>
      <Card>
        {error ? (
          <p role="alert" className={styles.error}>
            {errorText(error)}
          </p>
        ) : null}
        <ResponsiveTable
          id="drivers.settings"
          card={{
            title: (row) => `${row.code} · ${row.name ?? '—'}`,
            omit: ['code', 'name'],
            summary: 'all',
          }}
          label="Параметры портфеля"
          rowKey={(row) => row.code}
          rows={data ?? []}
          emptyText={isLoading ? 'Загрузка…' : 'Параметров нет'}
          columns={[
            { key: 'code', header: 'Код', required: true, render: (row) => row.code },
            {
              key: 'name',
              header: 'Наименование',
              required: true,
              render: (row) => row.name ?? '—',
            },
            {
              key: 'value',
              header: 'Значение',
              numeric: true,
              render: (row) =>
                row.value === null ? <Chip tone="from_fact">Не задано</Chip> : String(row.value),
            },
            { key: 'unit', header: 'Ед.', render: (row) => row.unit ?? '—' },
            {
              key: 'comment',
              header: 'Комментарий',
              render: (row) =>
                row.comment ? <span className={styles.comment}>{row.comment}</span> : '—',
            },
            ...(canEdit
              ? [
                  {
                    key: 'edit',
                    header: '',
                    render: (row: Setting) => (
                      <Button
                        variant="text"
                        aria-label={`Изменить параметр ${row.code}`}
                        onClick={() => setEditing(row)}
                      >
                        Изменить
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Card>
      {editing ? <EditSettingModal setting={editing} onClose={() => setEditing(null)} /> : null}
    </section>
  )
}
