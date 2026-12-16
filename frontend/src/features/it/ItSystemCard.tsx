import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  fetchItSystem,
  IK,
  patchItSystem,
  putItFunctions,
  type ItFunctionIn,
  type ItSystem,
  type ItSystemPatch,
  type ItSystemProcess,
} from '../../api/it'
import { errorText } from '../../api/reference'
import { Button, Chip, Modal, ResponsiveTable, useToast } from '../../components'
import type { CardLayout, Column } from '../../components'
import { useContour } from '../contour/useContour'
import { useCanEdit } from '../useCanEdit'
import { FunctionsEditor } from './FunctionsEditor'
import { ItChip } from './ItChip'
import { ItSystemForm } from './ItSystemForm'
import styles from './It.module.css'

const FIELDS: Array<[keyof ItSystem, string]> = [
  ['vendor', 'Вендор'],
  ['kind', 'Тип'],
  ['owner', 'Владелец'],
  ['description', 'Описание'],
]

type Mode = 'view' | 'edit' | 'functions'

const SOURCE_LABELS: Record<ItSystemProcess['sources'][number], string> = {
  functions: 'Касание функционала',
  assessment: 'ИТ-оценка',
}

const PROCESS_CARD: CardLayout<ItSystemProcess> = { title: ['process'], summary: 'all' }

/** Процессы, где используется система: касание функционала и/или выбор в ИТ-оценке процесса. */
function SystemProcesses({ items }: { items: ItSystemProcess[] }) {
  const { path } = useContour()
  const columns: Column<ItSystemProcess>[] = [
    {
      key: 'process',
      header: 'Процесс',
      render: (p) => (
        <Link to={path(`/processes?process=${encodeURIComponent(p.number)}`)}>
          {`${p.number} ${p.name ?? ''}`.trim()}
        </Link>
      ),
    },
    {
      key: 'sources',
      header: 'Источник',
      render: (p) => (
        <span className={styles.chips}>
          {p.sources.map((source) => (
            <Chip key={source}>{SOURCE_LABELS[source]}</Chip>
          ))}
        </span>
      ),
    },
    {
      // оценка ИТ процесса (как во вкладке «ИТ»), а не текст «Уровень обеспечения ИТ» из файла
      key: 'it_automation',
      header: 'ИТ-уровень',
      render: (p) => (p.it_automation == null ? '—' : <ItChip level={p.it_automation} />),
    },
    { key: 'note', header: 'Примечание', render: (p) => p.note ?? '—' },
  ]
  return (
    <ResponsiveTable<ItSystemProcess>
      label="Используется в процессах"
      columns={columns}
      rows={items}
      rowKey={(p) => p.number}
      card={PROCESS_CARD}
      emptyText="Не указана ни в касании функционала, ни в ИТ-оценке процессов"
    />
  )
}

function View({ system }: { system: ItSystem }) {
  return (
    <>
      <dl className={styles.fields}>
        {FIELDS.map(([key, label]) => (
          <div key={key}>
            <dt className="label">{label}</dt>
            <dd>{(system[key] as string | null) || '—'}</dd>
          </div>
        ))}
        <div>
          <dt className="label">Статус</dt>
          <dd>
            <Chip tone={system.is_active ? 'input' : 'neutral'}>
              {system.is_active ? 'активна' : 'неактивна'}
            </Chip>
          </dd>
        </div>
      </dl>
      <section className={styles.section} aria-label="Используется в процессах">
        <h3 className={styles.sectionTitle}>Используется в процессах</h3>
        <SystemProcesses items={system.processes} />
      </section>
    </>
  )
}

/** Карточка ИТ-системы: поля, процессы, где используется; для admin — правка. */
export function ItSystemCard({ id, onClose }: { id: number; onClose: () => void }) {
  const canEdit = useCanEdit()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<Mode>('view')
  const system = useQuery({ queryKey: IK.system(id), queryFn: () => fetchItSystem(id) })

  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: IK.systems })
    setMode('view')
    toast.show(message)
  }
  const update = useMutation({
    mutationFn: (body: ItSystemPatch) => patchItSystem(id, body),
    onSuccess: () => done('ИТ-система сохранена'),
  })
  const functions = useMutation({
    mutationFn: (items: ItFunctionIn[]) => putItFunctions(id, items),
    onSuccess: () => done('Касание функционала сохранено'),
  })

  const data = system.data
  const title = data ? data.name : 'ИТ-система'
  const actions =
    canEdit && data && mode === 'view' ? (
      <>
        <Button variant="secondary" onClick={() => setMode('edit')}>
          Редактировать
        </Button>
        <Button variant="secondary" onClick={() => setMode('functions')}>
          Изменить касание функционала
        </Button>
        <Button
          variant="text"
          disabled={update.isPending}
          onClick={() => update.mutate({ is_active: !data.is_active })}
        >
          {data.is_active ? 'Деактивировать' : 'Активировать'}
        </Button>
        <Button variant="text" onClick={onClose}>
          Закрыть
        </Button>
      </>
    ) : mode === 'view' ? (
      <Button variant="text" onClick={onClose}>
        Закрыть
      </Button>
    ) : undefined

  return (
    <Modal open title={title} onClose={onClose} actions={actions} wide>
      {system.isLoading ? <p className={styles.muted}>Загрузка…</p> : null}
      {system.error ? (
        <p role="alert" className={styles.error}>
          {errorText(system.error)}
        </p>
      ) : null}
      {data && mode === 'view' ? (
        <>
          <View system={data} />
          {update.error ? (
            <p role="alert" className={styles.error}>
              {errorText(update.error)}
            </p>
          ) : null}
        </>
      ) : null}
      {data && mode === 'edit' ? (
        <ItSystemForm
          system={data}
          pending={update.isPending}
          error={update.error}
          onSubmit={(body) => update.mutate(body)}
          onCancel={() => setMode('view')}
        />
      ) : null}
      {data && mode === 'functions' ? (
        <FunctionsEditor
          system={data}
          pending={functions.isPending}
          error={functions.error}
          onSubmit={(items) => functions.mutate(items)}
          onCancel={() => setMode('view')}
        />
      ) : null}
    </Modal>
  )
}
