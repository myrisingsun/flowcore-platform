import { useState } from 'react'
import type { Condition, ProcessModel } from '../../api/processModel'
import { Button, Card, ControlPanel, Input } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { nameKey } from '../processes/nameKey'
import { NumberLinks } from './EntryDialog'
import styles from './ProcessDictionaries.module.css'
import { conditionUsage } from './usage'

/** Вкладка «Условия»: только чтение, правка — в окне процессной модели. */
export function ConditionsTab({
  model,
  onOpenModel,
}: {
  model: ProcessModel
  onOpenModel: () => void
}) {
  const [query, setQuery] = useState('')
  const narrow = usePhoneLayout()
  const usage = conditionUsage(model)
  const q = nameKey(query)
  const rows = model.conditions.filter((c) => q === '' || nameKey(c.name).includes(q))
  return (
    <>
      <ControlPanel active={Number(q !== '')}>
        <Card className={styles.toolbar}>
          <Input
            className={styles.grow}
            label="Поиск"
            type="search"
            autoComplete="off"
            placeholder="Название условия"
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
        <ResponsiveTable<Condition>
          card={{ summary: 'all' }}
          label="Условия"
          rowKey={(c) => String(c.id)}
          rows={rows}
          emptyText={q ? 'Ничего не найдено' : 'Справочник пуст'}
          columns={[
            { key: 'name', header: 'Условие', required: true, render: (c) => c.name },
            {
              key: 'values',
              header: 'Значения',
              render: (c) => (
                <ul className={styles.valueList}>
                  {c.values.map((v) => (
                    <li key={v.id}>
                      {v.name}: процессов {v.uses.processes}, связей {v.uses.flows}
                      {v.uses.gate_artifacts ? `, артефактов гейтов ${v.uses.gate_artifacts}` : ''}
                    </li>
                  ))}
                </ul>
              ),
            },
            {
              key: 'processes',
              header: 'Процессы',
              render: (c) => <NumberLinks numbers={usage.get(c.id)?.processes ?? []} />,
            },
          ]}
        />
      </Card>
    </>
  )
}
