import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { errorText, fetchAudit, QK } from '../../api/reference'
import { Button, Card, ControlPanel, Input, Select } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import styles from '../drivers/Drivers.module.css'

const PAGE_SIZE = 50

const ENTITY_OPTIONS = [
  { value: '', label: 'Все сущности' },
  { value: 'position', label: 'Должности' },
  { value: 'driver', label: 'Драйверы' },
  { value: 'setting', label: 'Параметры' },
]

const ENTITY_LABELS: Record<string, string> = {
  position: 'Должность',
  driver: 'Драйвер',
  setting: 'Параметр',
  process_artifact: 'Документ / информация',
  external_party: 'Внешняя сторона',
  project_stage: 'Этап проекта',
  project_gate: 'Гейт',
}

const dash = (value: string | null) => (value === null || value === '' ? '—' : value)

const formatTs = (ts: string) => {
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString('ru-RU')
}

export function AuditPage() {
  const [entity, setEntity] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [offset, setOffset] = useState(0)
  const filters = { entity, from, to, limit: PAGE_SIZE, offset }
  const { data, isLoading, error } = useQuery({
    queryKey: [...QK.audit, filters],
    queryFn: () => fetchAudit(filters),
  })

  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <>
      <div className={styles.head}>
        <span className="label">Контроль</span>
        <h2 className={styles.title}>Журнал изменений</h2>
      </div>
      <Card className={styles.log}>
        <ControlPanel active={[entity, from, to].filter(Boolean).length}>
          <div className={styles.filters} role="group" aria-label="Фильтры журнала">
            <Select
              label="Сущность"
              options={ENTITY_OPTIONS}
              value={entity}
              onChange={(event) => {
                setEntity(event.target.value)
                setOffset(0)
              }}
            />
            <Input
              label="С даты"
              type="date"
              value={from}
              onChange={(event) => {
                setFrom(event.target.value)
                setOffset(0)
              }}
            />
            <Input
              label="По дату"
              type="date"
              value={to}
              onChange={(event) => {
                setTo(event.target.value)
                setOffset(0)
              }}
            />
          </div>
        </ControlPanel>
        {error ? (
          <p role="alert" className={styles.error}>
            {errorText(error)}
          </p>
        ) : null}
        <ResponsiveTable
          id="audit.log"
          card={{
            title: (row) =>
              `${ENTITY_LABELS[row.entity] ?? row.entity} ${row.entity_key} · ${row.field}`,
            omit: ['entity', 'key', 'field'],
            summary: 'all',
          }}
          label="Записи журнала"
          rowKey={(row) => `${row.ts}-${row.entity}-${row.entity_key}-${row.field}`}
          rows={data?.items ?? []}
          emptyText={isLoading ? 'Загрузка…' : 'Записей не найдено'}
          columns={[
            { key: 'ts', header: 'Время', required: true, render: (row) => formatTs(row.ts) },
            { key: 'user', header: 'Пользователь', render: (row) => row.user_login },
            {
              key: 'entity',
              header: 'Сущность',
              render: (row) => ENTITY_LABELS[row.entity] ?? row.entity,
            },
            { key: 'key', header: 'Ключ', required: true, render: (row) => row.entity_key },
            { key: 'field', header: 'Поле', render: (row) => row.field },
            { key: 'old', header: 'Было', render: (row) => dash(row.old_value) },
            { key: 'new', header: 'Стало', render: (row) => dash(row.new_value) },
            { key: 'comment', header: 'Комментарий', render: (row) => dash(row.comment) },
          ]}
        />
        <nav className={styles.pager} aria-label="Страницы журнала">
          <Button
            variant="secondary"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            Назад
          </Button>
          <span className={styles.empty}>
            Страница {page} из {pages} · записей: {total}
          </span>
          <Button
            variant="secondary"
            disabled={offset + PAGE_SIZE >= total}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            Вперёд
          </Button>
        </nav>
      </Card>
    </>
  )
}
