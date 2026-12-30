import { useState } from 'react'
import type { ControlPoint, ProcessModel } from '../../api/processModel'
import { Button, Card, ControlPanel, Input } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { KIND_LABELS } from '../process-model/points'
import { nameKey } from '../processes/nameKey'
import { NumberLinks } from './EntryDialog'
import styles from './ProcessDictionaries.module.css'
import { pointUsage } from './usage'

/** Вкладка «Контрольные точки»: только чтение, правка — в окне процессной модели. */
export function PointsTab({
  model,
  onOpenModel,
}: {
  model: ProcessModel
  onOpenModel: () => void
}) {
  const [query, setQuery] = useState('')
  const narrow = usePhoneLayout()
  const usage = pointUsage(model)
  const q = nameKey(query)
  const rows = model.control_points.filter((p) => q === '' || nameKey(p.name).includes(q))
  return (
    <>
      <ControlPanel active={Number(q !== '')}>
        <Card className={styles.toolbar}>
          <Input
            className={styles.grow}
            label="Поиск"
            type="search"
            autoComplete="off"
            placeholder="Название точки"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            className={narrow ? undefined : 'field-row-action'}
            variant="secondary"
            onClick={onOpenModel}
          >
            Открыть в процессной модели
          </Button>
        </Card>
      </ControlPanel>
      <Card className={styles.tableWrap}>
        <ResponsiveTable<ControlPoint>
          card={{ summary: 'all' }}
          label="Контрольные точки"
          rowKey={(p) => String(p.id)}
          rows={rows}
          emptyText={q ? 'Ничего не найдено' : 'Справочник пуст'}
          columns={[
            { key: 'name', header: 'Название', required: true, render: (p) => p.name },
            { key: 'kind', header: 'Вид', render: (p) => KIND_LABELS[p.kind] },
            {
              key: 'processes',
              header: 'Процессы',
              render: (p) => <NumberLinks numbers={usage.get(p.id) ?? []} />,
            },
          ]}
        />
      </Card>
    </>
  )
}
