import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  createItSystem,
  fetchItSystems,
  IK,
  uploadItSystems,
  type ItImportResult,
  type ItSystem,
  type ItSystemIn,
} from '../../api/it'
import { errorText } from '../../api/reference'
import { Button, Card, Chip, ControlPanel, Input, Modal, useToast } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { DropZone } from '../imports/DropZone'
import { TemplateButtons } from '../imports/TemplateButtons'
import mStyles from '../maturity/Maturity.module.css'
import { useCanEdit } from '../useCanEdit'
import { ItSystemCard } from './ItSystemCard'
import { ItSystemForm } from './ItSystemForm'
import styles from './It.module.css'

const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/ё/g, 'е')

function matches(system: ItSystem, query: string) {
  const q = norm(query.trim())
  if (!q) return true
  return [system.name, system.vendor, system.kind, system.owner].some((f) => norm(f).includes(q))
}

function ImportResult({ result }: { result: ItImportResult }) {
  return (
    <div className={styles.importResult} role="status">
      <span>
        Добавлено систем: {result.new.length} · обновлено: {result.updated.length} · без изменений:{' '}
        {result.unchanged} · ошибок: {result.errors.length}
      </span>
      {result.errors.length > 0 ? (
        <ul className={styles.list} aria-label="Ошибки загрузки">
          {result.errors.map((e) => (
            <li key={`${e.row}-${e.error}`} className={styles.error}>
              Строка {e.row}
              {e.name ? ` (${e.name})` : ''}: {e.error}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** «Справочники» → «ИТ-системы»: таблица с поиском, карточка, создание и загрузка (admin). */
export function ItSystemsPage() {
  const canEdit = useCanEdit()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [result, setResult] = useState<ItImportResult | null>(null)
  const openId = Number(params.get('system')) || null
  const open = (id: number | null) => setParams(id ? { system: String(id) } : {}, { replace: true })

  const systems = useQuery({ queryKey: IK.systems, queryFn: fetchItSystems })
  const rows = (systems.data ?? []).filter((s) => matches(s, query))

  const create = useMutation({
    mutationFn: (body: ItSystemIn) => createItSystem(body),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: IK.systems })
      setCreating(false)
      toast.show('ИТ-система создана')
      open(created.id)
    },
  })
  const upload = useMutation({
    mutationFn: (file: File) => uploadItSystems(file, setProgress),
    onSuccess: async (data) => {
      setResult(data)
      await queryClient.invalidateQueries({ queryKey: IK.systems })
    },
    onSettled: () => setProgress(null),
  })

  return (
    <>
      <div className={mStyles.head}>
        <div className={mStyles.headText}>
          <span className="label">Справочники</span>
          <h2 className={mStyles.title}>ИТ-системы</h2>
        </div>
        {canEdit ? (
          <div className={mStyles.actions}>
            <Button
              onClick={() => {
                create.reset()
                setCreating(true)
              }}
            >
              Добавить систему
            </Button>
          </div>
        ) : null}
      </div>

      <Card className={styles.importCard}>
        {canEdit ? (
          <DropZone
            title="Справочник ИТ-систем"
            hint="Загрузка из Excel"
            progress={progress}
            error={upload.error ? errorText(upload.error) : null}
            onFile={(file) => {
              setResult(null)
              upload.mutate(file)
            }}
          />
        ) : (
          <p className={styles.muted}>
            Справочник загружают из Excel администратор и пользователь.
          </p>
        )}
        <TemplateButtons template="it-systems" example="it-systems" />
        {result ? <ImportResult result={result} /> : null}
      </Card>

      <ControlPanel active={Number(query.trim() !== '')}>
        <Card className={styles.toolbar}>
          <Input
            className={styles.grow}
            label="Поиск системы"
            type="search"
            placeholder="Название, вендор, тип или владелец"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </Card>
      </ControlPanel>

      {systems.error ? (
        <p className={styles.error} role="alert">
          {errorText(systems.error)}
        </p>
      ) : null}

      <Card className={styles.tableWrap}>
        {systems.isLoading ? (
          <p className={mStyles.state}>Загрузка…</p>
        ) : (
          <ResponsiveTable<ItSystem>
            id="it.systems"
            card={{ summary: 'all' }}
            label="ИТ-системы"
            rowKey={(s) => String(s.id)}
            rows={rows}
            emptyText={query.trim() ? 'Ничего не найдено' : 'Справочник пуст'}
            columns={[
              {
                key: 'name',
                header: 'Название',
                required: true,
                render: (s) => (
                  <button
                    type="button"
                    className={styles.linkButton}
                    aria-label={`Карточка системы ${s.name}`}
                    onClick={() => open(s.id)}
                  >
                    {s.name}
                  </button>
                ),
              },
              { key: 'vendor', header: 'Вендор', render: (s) => s.vendor ?? '—' },
              { key: 'kind', header: 'Тип', render: (s) => s.kind ?? '—' },
              { key: 'owner', header: 'Владелец', render: (s) => s.owner ?? '—' },
              {
                key: 'processes',
                header: 'Процессов',
                numeric: true,
                // уникальные процессы: касание функционала и ИТ-оценка (S27)
                render: (s) => s.processes_total,
              },
              {
                key: 'active',
                header: 'Активность',
                render: (s) => (
                  <Chip tone={s.is_active ? 'input' : 'neutral'}>
                    {s.is_active ? 'активна' : 'неактивна'}
                  </Chip>
                ),
              },
            ]}
          />
        )}
      </Card>

      {openId ? <ItSystemCard key={openId} id={openId} onClose={() => open(null)} /> : null}
      <Modal open={creating} title="Новая ИТ-система" onClose={() => setCreating(false)}>
        <ItSystemForm
          pending={create.isPending}
          error={create.error}
          onSubmit={(body) => create.mutate(body)}
          onCancel={() => setCreating(false)}
        />
      </Modal>
    </>
  )
}
