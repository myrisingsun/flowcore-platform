import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  downloadSliceRisksXlsx,
  fetchSliceRisks,
  RAK,
  type RiskSliceItem,
} from '../../../api/riskAnalytics'
import { Button, Modal, Table } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { dash, dateRu } from '../matrix/model'
import { ErrorLine, Loading, ZoneChip } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { drillSearch, type DrillTarget } from './model'
import { CurrentFields } from './CurrentFields'
import styles from './Analytics.module.css'

export const DRILL_PAGE = 50

/**
 * Список рисков ячейки среза (GET /risk/analytics/risks): ячейка, не выражаемая фильтром
 * реестра (режим «снимок», текст владельца, «без значения»…). Выгрузка — весь список ячейки.
 */
export function DrillModal({
  slice,
  target,
  onClose,
}: {
  slice: string
  target: DrillTarget
  onClose: () => void
}) {
  const path = useContourPath()
  const download = useDownload()
  const [offset, setOffset] = useState(0)
  const search = drillSearch(slice, target.cell, DRILL_PAGE, offset)
  const list = useQuery({
    queryKey: RAK.list(search),
    queryFn: () => fetchSliceRisks(search),
    placeholderData: keepPreviousData,
  })
  const total = list.data?.total ?? 0
  const snapshotMode = list.data?.mode === 'snapshot'
  return (
    <Modal
      open
      wide
      title={target.title}
      onClose={onClose}
      actions={
        <>
          <Button
            variant="secondary"
            disabled={download.pending || !list.data}
            onClick={() =>
              void download.run(() => downloadSliceRisksXlsx(drillSearch(slice, target.cell)))
            }
          >
            Выгрузить весь список в Excel
          </Button>
          <Button variant="text" onClick={onClose}>
            Закрыть
          </Button>
        </>
      }
    >
      <ErrorLine error={list.error} />
      {list.isLoading ? <Loading text="Загружаем риски…" /> : null}
      {list.data ? (
        <div className={matrixStyles.stack}>
          <CurrentFields fields={list.data.current_fields} />
          <div className={matrixStyles.scroll}>
            <Table<RiskSliceItem>
              id="risk.analytics.drill"
              rows={list.data.items}
              rowKey={(row) => row.id}
              emptyText="Рисков в ячейке нет"
              columns={[
                ...(snapshotMode
                  ? [
                      {
                        key: 'snapshot',
                        header: 'Снимок',
                        render: (row: RiskSliceItem) => dateRu(row.snapshot_date),
                      },
                    ]
                  : []),
                {
                  key: 'code',
                  header: 'Код',
                  required: true,
                  render: (row) => <Link to={path(`/risks/${row.code}`)}>{row.code}</Link>,
                },
                {
                  key: 'name',
                  header: 'Название',
                  required: true,
                  render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
                },
                { key: 'category', header: 'Категория', render: (row) => dash(row.category) },
                {
                  key: 'owner',
                  header: 'Владелец',
                  render: (row) => <span className={matrixStyles.clamp}>{dash(row.owner)}</span>,
                },
                {
                  key: 'priority',
                  header: 'Приоритет',
                  render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
                },
                { key: 'score', header: 'Балл', numeric: true, render: (row) => dash(row.score) },
                {
                  key: 'overdue',
                  header: 'Просрочено мер',
                  numeric: true,
                  render: (row) => row.overdue_actions,
                },
              ]}
            />
          </div>
          <div className={styles.pager} role="status">
            <span>
              {total === 0
                ? 'Рисков: 0'
                : `Показаны ${offset + 1}–${Math.min(offset + DRILL_PAGE, total)} из ${total}`}
            </span>
            {total > DRILL_PAGE ? (
              <span>
                <Button
                  variant="text"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - DRILL_PAGE))}
                >
                  Назад
                </Button>
                <Button
                  variant="text"
                  disabled={offset + DRILL_PAGE >= total}
                  onClick={() => setOffset(offset + DRILL_PAGE)}
                >
                  Далее
                </Button>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </Modal>
  )
}
