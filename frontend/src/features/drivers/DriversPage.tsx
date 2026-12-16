import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { errorText, fetchDrivers, patchDriver, QK, type Driver } from '../../api/reference'
import { Button, Card, Input, Modal, useToast } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { parseNumber } from '../structure/schemas'
import { useCanEdit } from '../useCanEdit'
import { SettingsSection } from './SettingsSection'
import styles from './Drivers.module.css'

const schema = z.object({
  base_value: z
    .string()
    .refine(
      (raw) => raw.trim() !== '' && Number.isFinite(parseNumber(raw)) && parseNumber(raw) >= 0,
      {
        message: 'Введите число не меньше 0',
      },
    ),
})
type FormValues = z.infer<typeof schema>

function EditDriverModal({ driver, onClose }: { driver: Driver; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { base_value: driver.base_value === null ? '' : String(driver.base_value) },
  })
  const save = useMutation({
    mutationFn: (values: FormValues) => patchDriver(driver.code, parseNumber(values.base_value)),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QK.drivers }),
        queryClient.invalidateQueries({ queryKey: QK.audit }),
      ])
      toast.show(`Драйвер ${driver.code} сохранён`)
      onClose()
    },
  })
  return (
    <Modal
      open
      title={`${driver.code} — ${driver.name}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="driver-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form id="driver-form" onSubmit={handleSubmit((values) => save.mutate(values))} noValidate>
        <Input
          label="Базовое значение"
          unit={driver.unit}
          inputMode="decimal"
          error={errors.base_value?.message}
          {...register('base_value')}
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

export function DriversPage() {
  const canEdit = useCanEdit()
  const { data, isLoading, error } = useQuery({ queryKey: QK.drivers, queryFn: fetchDrivers })
  const [editing, setEditing] = useState<Driver | null>(null)

  return (
    <>
      <div className={styles.head}>
        <span className="label">Справочники</span>
        <h2 className={styles.title}>Драйверы</h2>
      </div>
      <Card>
        {error ? (
          <p role="alert" className={styles.error}>
            {errorText(error)}
          </p>
        ) : null}
        <ResponsiveTable
          id="drivers.list"
          card={{
            title: (row) => `${row.code} · ${row.name}`,
            omit: ['code', 'name'],
            summary: 'all',
          }}
          label="Драйверы"
          rowKey={(row) => row.code}
          rows={data ?? []}
          emptyText={isLoading ? 'Загрузка…' : 'Драйверов нет'}
          columns={[
            { key: 'code', header: 'Код', required: true, render: (row) => row.code },
            { key: 'name', header: 'Наименование', required: true, render: (row) => row.name },
            { key: 'unit', header: 'Ед.', render: (row) => row.unit ?? '—' },
            {
              key: 'logic',
              header: 'Логика',
              render: (row) =>
                row.logic ? <span className={styles.logic}>{row.logic}</span> : '—',
            },
            {
              key: 'value',
              header: 'Базовое значение',
              numeric: true,
              render: (row) => (row.base_value === null ? '—' : String(row.base_value)),
            },
            { key: 'source', header: 'Источник', render: (row) => row.base_value_source ?? '—' },
            {
              key: 'count',
              header: 'Должностей',
              numeric: true,
              render: (row) => row.positions_count,
            },
            ...(canEdit
              ? [
                  {
                    key: 'edit',
                    header: '',
                    render: (row: Driver) => (
                      <Button
                        variant="text"
                        aria-label={`Изменить ${row.code}`}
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
      <SettingsSection />
      {editing ? <EditDriverModal driver={editing} onClose={() => setEditing(null)} /> : null}
    </>
  )
}
