import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchItSystems, IK, itLevelOf, itSystemsOf, type ProcessIt } from '../../api/it'
import type { ProcessNode } from '../../api/processes'
import { Card, ControlPanel, Select, Table } from '../../components'
import { cx } from '../../components/cx'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useContour } from '../contour/useContour'
import { flatten, levelOf } from '../processes/model'
import { SystemNames } from './ItBlock'
import { ItChip } from './ItChip'
import styles from './It.module.css'

type Row = ProcessNode & ProcessIt

/** Процессы раздела: внутри `parent` (его подпроцессы всех уровней) или все, кроме типов. */
function scope(tree: readonly ProcessNode[], parent: string | null): Row[] {
  const all = flatten(tree).filter((p) => levelOf(p) > 0)
  return parent ? all.filter((p) => p.number.startsWith(`${parent}.`)) : all
}

/** Вкладка «Процессы»: процесс — оценка — системы — комментарий, с фильтрами. */
export function ItProcessesTable({
  tree,
  parent,
}: {
  tree: readonly ProcessNode[]
  parent: string | null
}) {
  const { path } = useContour()
  const narrow = usePhoneLayout()
  const [onlyUnassessed, setOnlyUnassessed] = useState(false)
  const [system, setSystem] = useState('')
  const systems = useQuery({ queryKey: IK.systems, queryFn: fetchItSystems })
  const all = useMemo(() => scope(tree, parent), [tree, parent])
  const rows = all.filter(
    (p) =>
      (!onlyUnassessed || itLevelOf(p) === null) &&
      (!system || itSystemsOf(p).some((s) => String(s.id) === system)),
  )
  const found = `Процессов: ${rows.length} из ${all.length}`

  return (
    <>
      <ControlPanel active={Number(onlyUnassessed) + Number(system !== '')} found={found}>
        <Card className={styles.toolbar}>
          <label className={cx(styles.compare, !narrow && 'field-row-action')}>
            <input
              type="checkbox"
              checked={onlyUnassessed}
              onChange={(event) => setOnlyUnassessed(event.target.checked)}
            />
            Не оценено
          </label>
          <Select
            className={styles.select}
            label="ИТ-система"
            value={system}
            options={[
              { value: '', label: 'Все системы' },
              ...(systems.data ?? []).map((s) => ({ value: String(s.id), label: s.name })),
            ]}
            onChange={(event) => setSystem(event.target.value)}
          />
          <span className={cx(styles.muted, !narrow && 'field-row-action')} role="status">
            {found}
          </span>
        </Card>
      </ControlPanel>
      <Card className={styles.tableWrap}>
        <div aria-label="ИТ-оценки процессов" role="region">
          <Table<Row>
            id="it.processes"
            rowKey={(p) => p.number}
            rows={rows}
            emptyText="Нет процессов"
            columns={[
              { key: 'number', header: '№', required: true, render: (p) => p.number },
              {
                key: 'name',
                header: 'Наименование',
                required: true,
                render: (p) => (
                  <Link to={path(`/processes?process=${encodeURIComponent(p.number)}`)}>
                    {p.name}
                  </Link>
                ),
              },
              { key: 'level', header: 'Оценка', render: (p) => <ItChip level={itLevelOf(p)} /> },
              {
                key: 'systems',
                header: 'Системы',
                render: (p) => <SystemNames systems={itSystemsOf(p)} />,
              },
              {
                key: 'comment',
                header: 'Комментарий',
                render: (p) => <span className={styles.comment}>{p.it_comment || '—'}</span>,
              },
            ]}
          />
        </div>
      </Card>
    </>
  )
}
