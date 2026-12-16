import { useMutation, useQueryClient } from '@tanstack/react-query'
import { memo, useMemo, useState, type ReactNode } from 'react'
import { errorText } from '../../../api/reference'
import {
  applyReimport,
  uploadReimport,
  type RiskReimport,
  type RiskReimportApply,
  type RiskReimportItem,
  type RiskReimportKind,
} from '../../../api/riskExport'
import { RMK } from '../../../api/riskMatrix'
import {
  Button,
  Card,
  Chip,
  ColGroup,
  ColumnResizer,
  TableToolbar,
  useColumnSizing,
  useTableColumns,
  type ColumnMeta,
} from '../../../components'
import type { ColumnSizing } from '../../../components/useColumnSizing'
import tableStyles from '../../../components/Table.module.css'
import { cx } from '../../../components/cx'
import { DropZone } from '../../imports/DropZone'
import { dash, dateTimeRu } from '../matrix/model'
import { ErrorLine, ZoneChip } from '../matrix/shared'
import styles from '../matrix/Risk.module.css'
import type { CardColumn } from '../../../components/cardLayout'
import { CardList } from '../../../components/ResponsiveTable'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'

const KIND_ORDER: RiskReimportKind[] = [
  'risk_new',
  'field',
  'assessment',
  'action_field',
  'action_new',
]

const kindLabel = (item: RiskReimportItem): string => {
  switch (item.kind) {
    case 'risk_new':
      return 'Новый риск'
    case 'field':
      return 'Поле риска'
    case 'assessment':
      return 'Оценка'
    case 'action_field':
      return `Мероприятие ${item.action_code ?? ''}`.trim()
    case 'action_new':
      return 'Новое мероприятие'
  }
}

/** Группа диффа — риск элемента; мероприятие нескольких рисков — по списку кодов. */
const groupOf = (item: RiskReimportItem): string => {
  const codes = item.risk_code ? [item.risk_code] : item.risk_codes
  return codes.length ? `Риск ${codes.join(', ')}` : 'Без привязки к риску'
}

function groups(items: RiskReimportItem[]): Array<[string, RiskReimportItem[]]> {
  const map = new Map<string, RiskReimportItem[]>()
  for (const item of items) {
    const key = groupOf(item)
    map.set(key, [...(map.get(key) ?? []), item])
  }
  return [...map.entries()].map(([key, list]) => [
    key,
    [...list].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)),
  ])
}

/** По умолчанию выбраны применимые элементы без конфликтов. */
const defaultSelection = (diff: RiskReimport) =>
  new Set(diff.items.filter((item) => item.applicable && !item.conflict).map((item) => item.id))

interface DiffColumn extends ColumnMeta {
  render: (item: RiskReimportItem) => ReactNode
  className?: string
}

/** Столбцы таблицы диффа; «select» — служебный (чекбокс применения строится в DiffRow). */
const COLUMNS: DiffColumn[] = [
  { key: 'select', header: '', render: () => null },
  { key: 'kind', header: 'Вид', className: styles.nowrap, render: (item) => kindLabel(item) },
  { key: 'label', header: 'Что', required: true, render: (item) => item.label },
  {
    key: 'exported',
    header: 'В выгрузке',
    render: (item) => <span className={styles.clamp}>{dash(item.exported_value)}</span>,
  },
  { key: 'file', header: 'В файле', render: (item) => <FileValue item={item} /> },
  {
    key: 'service',
    header: 'В сервисе',
    render: (item) => <span className={styles.clamp}>{dash(item.service_value)}</span>,
  },
  { key: 'marks', header: 'Отметки', render: (item) => <Marks item={item} /> },
]

/** Дифф на телефоне — карточками: что, вид, значение в файле и отметки; остальное — «Подробнее». */
const CARD_COLUMNS: CardColumn<RiskReimportItem>[] = [
  { key: 'label', header: 'Что', render: (item) => item.label },
  { key: 'kind', header: 'Вид', render: (item) => kindLabel(item) },
  { key: 'file', header: 'В файле', render: (item) => <FileValue item={item} /> },
  { key: 'marks', header: 'Отметки', render: (item) => <Marks item={item} /> },
  { key: 'exported', header: 'В выгрузке', render: (item) => dash(item.exported_value) },
  { key: 'service', header: 'В сервисе', render: (item) => dash(item.service_value) },
]
const CARD_LAYOUT = { title: ['label'], summary: ['kind', 'file', 'marks'] }

/**
 * Обратная загрузка выгрузки «v3+» (FR-E-05): дифф без применения, выбор элементов,
 * применение одной транзакцией. Значения диффа — только в состоянии экрана.
 */
export function ReimportBlock() {
  const queryClient = useQueryClient()
  const [progress, setProgress] = useState<number | null>(null)
  const [diff, setDiff] = useState<RiskReimport | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [result, setResult] = useState<RiskReimportApply | null>(null)

  const apply = useMutation({
    mutationFn: ({ id, items }: { id: number; items: number[] }) => applyReimport(id, items),
    onSuccess: async (data) => {
      setResult(data)
      // Реестр, карточки, журналы и снимки — под общим ключом матрицы.
      await queryClient.invalidateQueries({ queryKey: RMK.all })
    },
  })

  const upload = useMutation({
    mutationFn: (file: File) => uploadReimport(file, setProgress),
    onSuccess: (data) => {
      setDiff(data)
      setSelected(defaultSelection(data))
      setResult(null)
      apply.reset()
    },
    onSettled: () => setProgress(null),
  })

  const done = Boolean(result || diff?.applied_at)
  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <Card>
      <section className={styles.section} aria-label="Обратная загрузка">
        <h3 className={styles.sectionTitle}>Обратная загрузка</h3>
        <DropZone
          hint="Риски"
          title="Выгрузка v3+ с правками"
          text="Книга, выгруженная из сервиса (текущее состояние), с правками (.xlsx, до 10 МБ). Сначала — дифф, применяется только выбранное."
          progress={progress}
          error={upload.error ? errorText(upload.error) : null}
          onFile={(file) => {
            setProgress(0)
            upload.mutate(file)
          }}
        />
        {diff ? (
          <Diff
            diff={diff}
            selected={selected}
            onToggle={toggle}
            disabled={done || apply.isPending}
          />
        ) : null}
        {diff ? (
          <div className={styles.toolbar}>
            <Button
              variant="accent"
              disabled={done || apply.isPending || selected.size === 0}
              onClick={() =>
                apply.mutate({ id: diff.id, items: [...selected].sort((a, b) => a - b) })
              }
            >
              Применить выбранное
            </Button>
            <span className={styles.meta}>Выбрано: {selected.size}</span>
          </div>
        ) : null}
        <ErrorLine error={apply.error} />
        {result ? <ApplyResult result={result} /> : null}
      </section>
    </Card>
  )
}

function Diff({
  diff,
  selected,
  onToggle,
  disabled,
}: {
  diff: RiskReimport
  selected: Set<number>
  onToggle: (id: number) => void
  disabled: boolean
}) {
  const s = diff.summary
  const phone = usePhoneLayout()
  // Настройка столбцов (спринт 25): скрытые — и в карточках, ширины — только в таблице.
  const columnsState = useTableColumns('risk.reimport.diff', COLUMNS)
  const shown = columnsState.visible
  const cardColumns = useMemo(
    () => CARD_COLUMNS.filter((column) => !columnsState.hidden.has(column.key)),
    [columnsState.hidden],
  )
  const [tableRef, sizing] = useColumnSizing({
    columns: shown,
    widths: columnsState.widths,
    setWidth: columnsState.setWidth,
    enabled: !phone,
    contentKey: diff.items.length > 0,
  })
  return (
    <>
      <div className={styles.counters} role="status">
        <span>Файл: {diff.file_name}</span>
        <span>Выгрузка №{diff.export_id}</span>
        {diff.exported_at ? <span>от {dateTimeRu(diff.exported_at)}</span> : null}
      </div>
      <div className={styles.counters} aria-label="Сводка диффа">
        <span>Новых рисков: {s.risks_new}</span>
        <span>Полей: {s.fields}</span>
        <span>Оценок: {s.assessments}</span>
        <span>Новых мероприятий: {s.actions_new}</span>
        <span>Изменённых мероприятий: {s.actions_changed}</span>
        <span>Конфликтов: {s.conflicts}</span>
        <span>Не применяется: {s.not_applicable}</span>
      </div>
      {diff.warnings.length ? (
        <ul className={styles.errorList} aria-label="Предупреждения">
          {diff.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      {diff.applied_at ? (
        <p className={styles.meta}>Дифф уже применён {dateTimeRu(diff.applied_at)}.</p>
      ) : null}
      <TableToolbar state={columnsState} />
      {phone ? (
        <div className={styles.section} role="region" aria-label="Дифф обратной загрузки">
          {diff.items.length === 0 ? <p className={styles.meta}>Отличий от выгрузки нет</p> : null}
          {groups(diff.items).map(([group, items]) => (
            <section key={group} className={styles.section} aria-label={group}>
              <h4 className={styles.diffGroup}>{group}</h4>
              <CardList<RiskReimportItem>
                columns={cardColumns}
                rows={items}
                rowKey={(item) => String(item.id)}
                card={CARD_LAYOUT}
                rowClassName={(item) =>
                  cx(item.conflict && styles.conflictCard, !item.applicable && styles.deleted)
                }
                selection={{
                  isSelected: (item) => item.applicable && selected.has(item.id),
                  onToggle: (item) => onToggle(item.id),
                  isDisabled: (item) => disabled || !item.applicable,
                  label: (item) => `Применить: ${group} · ${item.label}`,
                }}
              />
            </section>
          ))}
        </div>
      ) : (
        <div className={styles.scroll}>
          <table
            ref={tableRef}
            className={cx(tableStyles.table, styles.diff, sizing.fixed && tableStyles.fixed)}
            style={sizing.tableStyle}
            aria-label="Дифф обратной загрузки"
          >
            <ColGroup columns={shown} sizing={sizing} />
            <thead>
              <tr>
                {shown.map((column) => (
                  <HeaderCell key={column.key} column={column} sizing={sizing} />
                ))}
              </tr>
            </thead>
            <tbody>
              {diff.items.length === 0 ? (
                <tr>
                  <td colSpan={shown.length} className={tableStyles.empty}>
                    Отличий от выгрузки нет
                  </td>
                </tr>
              ) : (
                groups(diff.items).map(([group, items]) => [
                  <tr key={group} className={styles.groupRow}>
                    <th colSpan={shown.length} scope="colgroup">
                      {group}
                    </th>
                  </tr>,
                  ...items.map((item) => (
                    <DiffRow
                      key={item.id}
                      item={item}
                      columns={shown}
                      group={group}
                      checked={selected.has(item.id)}
                      disabled={disabled || !item.applicable}
                      onToggle={onToggle}
                    />
                  )),
                ])
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function HeaderCell({ column, sizing }: { column: DiffColumn; sizing: ColumnSizing }) {
  return (
    <th
      className={tableStyles.th}
      data-col={column.key}
      title={sizing.fixed && column.header ? column.header : undefined}
      aria-label={sizing.resizable(column) ? column.header : undefined}
    >
      {column.header}
      <ColumnResizer column={column} sizing={sizing} />
    </th>
  )
}

/** Строка диффа: перетаскивание разделителя (состояние таблицы) её не перерисовывает. */
const DiffRow = memo(function DiffRow({
  item,
  columns,
  group,
  checked,
  disabled,
  onToggle,
}: {
  item: RiskReimportItem
  columns: DiffColumn[]
  group: string
  checked: boolean
  disabled: boolean
  onToggle: (id: number) => void
}) {
  const td = tableStyles.td
  return (
    <tr
      className={cx(item.conflict && styles.conflictRow, !item.applicable && styles.deleted)}
      data-conflict={item.conflict || undefined}
    >
      {columns.map((column) =>
        column.key === 'select' ? (
          <td key={column.key} className={td}>
            <input
              type="checkbox"
              className={styles.check}
              aria-label={`Применить: ${group} · ${item.label}`}
              checked={item.applicable && checked}
              disabled={disabled}
              onChange={() => onToggle(item.id)}
            />
          </td>
        ) : (
          <td key={column.key} className={cx(td, column.className)}>
            {column.render(item)}
          </td>
        ),
      )}
    </tr>
  )
})

function FileValue({ item }: { item: RiskReimportItem }) {
  return (
    <div className={styles.stack}>
      <span className={styles.clamp}>{dash(item.file_value)}</span>
      {item.assessment ? (
        <ZoneChip code={item.assessment.priority_code} zone={item.assessment.zone_code} />
      ) : null}
    </div>
  )
}

/** Конфликт, «не применяется», примечание; пусто — «—». */
function Marks({ item }: { item: RiskReimportItem }) {
  if (!item.conflict && item.applicable && !item.note) return <>—</>
  return (
    <div className={styles.stack}>
      {item.conflict ? <Chip tone="undefined">Конфликт</Chip> : null}
      {item.conflict && item.service_changed_at ? (
        <span className={styles.meta}>
          в сервисе изменено {dateTimeRu(item.service_changed_at)}
        </span>
      ) : null}
      {item.applicable ? null : <Chip tone="fixed">Не применяется</Chip>}
      {item.note ? <span className={styles.meta}>{item.note}</span> : null}
    </div>
  )
}

function ApplyResult({ result }: { result: RiskReimportApply }) {
  return (
    <div className={styles.bulkBar} role="status" aria-label="Итог применения">
      <span>Применено элементов: {result.applied}</span>
      <span>
        Новые риски: {result.risks_created.length ? result.risks_created.join(', ') : 'нет'}
      </span>
      <span>Полей: {result.fields}</span>
      <span>Оценок: {result.assessments}</span>
      <span>
        Новые мероприятия:{' '}
        {result.actions_created.length ? result.actions_created.join(', ') : 'нет'}
      </span>
      <span>Изменено мероприятий: {result.actions_changed}</span>
      <span>Записей журнала: {result.journal_entries}</span>
    </div>
  )
}
