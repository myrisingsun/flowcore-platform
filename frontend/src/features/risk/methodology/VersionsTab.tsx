import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { errorText } from '../../../api/reference'
import { fetchRiskDiff, RK, type RiskDiffItem, type RiskVersionBrief } from '../../../api/risk'
import { Button, Card, Chip, Select, Table } from '../../../components'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import {
  dateRu,
  DIFF_CHANGES,
  DIFF_SECTIONS,
  STATUS_LABELS,
  STATUS_TONES,
  versionLabel,
  zoneLabel,
} from './model'
import styles from './Methodology.module.css'

/** Значение диффа: в карте зон — название зоны вместо кода. */
const diffValue = (item: RiskDiffItem, value: string | null) =>
  item.section === 'zone_map' ? zoneLabel(value) : (value ?? '—')

export function VersionsTab({
  versions,
  onOpen,
}: {
  versions: RiskVersionBrief[]
  onOpen: (id: number) => void
}) {
  const narrow = usePhoneLayout()
  const options = versions.map((v) => ({ value: String(v.id), label: versionLabel(v) }))
  const [a, setA] = useState(String(versions[1]?.id ?? versions[0]?.id ?? ''))
  const [b, setB] = useState(String(versions[0]?.id ?? ''))
  const [pair, setPair] = useState<[number, number] | null>(null)
  const diff = useQuery({
    queryKey: RK.diff(pair?.[0] ?? 0, pair?.[1] ?? 0),
    queryFn: () => fetchRiskDiff(pair?.[0] ?? 0, pair?.[1] ?? 0),
    enabled: pair !== null,
  })

  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Версии методологии">
          <h3 className={styles.sectionTitle}>Версии</h3>
          <Table
            id="risk.methodology.versions"
            scroll
            rowKey={(row) => String(row.id)}
            rows={versions}
            emptyText="Версий нет: загрузите книгу v3 в разделе «Загрузки»"
            columns={[
              { key: 'number', header: 'Номер', required: true, render: (row) => row.number },
              {
                key: 'status',
                header: 'Статус',
                render: (row) => (
                  <Chip tone={STATUS_TONES[row.status]}>{STATUS_LABELS[row.status]}</Chip>
                ),
              },
              {
                key: 'published',
                header: 'Опубликована',
                render: (row) => dateRu(row.published_at),
              },
              { key: 'comment', header: 'Комментарий', render: (row) => row.comment ?? '—' },
              { key: 'protocol', header: 'Протокол', render: (row) => row.protocol_ref ?? '—' },
              { key: 'author', header: 'Автор', render: (row) => row.author ?? '—' },
              {
                key: 'open',
                header: '',
                render: (row) => (
                  <Button
                    variant="text"
                    aria-label={`Открыть версию ${row.number}`}
                    onClick={() => onOpen(row.id)}
                  >
                    Открыть
                  </Button>
                ),
              },
            ]}
          />
        </section>
      </Card>

      <Card>
        <section className={styles.section} aria-label="Сравнение версий">
          <h3 className={styles.sectionTitle}>Сравнение версий</h3>
          <div className={styles.compare}>
            <Select
              label="Было"
              options={options}
              value={a}
              onChange={(event) => setA(event.target.value)}
            />
            <Select
              label="Стало"
              options={options}
              value={b}
              onChange={(event) => setB(event.target.value)}
            />
            <Button
              className={narrow ? undefined : 'field-row-action'}
              variant="secondary"
              disabled={!a || !b || a === b}
              onClick={() => setPair([Number(a), Number(b)])}
            >
              Сравнить
            </Button>
          </div>
          {a && a === b ? <p className={styles.hint}>Выберите две разные версии.</p> : null}
          {diff.error ? (
            <p role="alert" className={styles.error}>
              {errorText(diff.error)}
            </p>
          ) : null}
          {diff.data ? (
            <>
              <p className={styles.meta}>
                Версия {diff.data.a.number} → версия {diff.data.b.number}: различий{' '}
                {diff.data.items.length}
              </p>
              <Table
                id="risk.methodology.diff"
                scroll
                rowKey={(row) => `${row.section}-${row.key}-${row.field}`}
                rows={diff.data.items}
                emptyText="Версии совпадают"
                columns={[
                  {
                    key: 'section',
                    header: 'Раздел',
                    required: true,
                    render: (row) => DIFF_SECTIONS[row.section] ?? row.section,
                  },
                  { key: 'key', header: 'Запись', required: true, render: (row) => row.key },
                  { key: 'field', header: 'Поле', render: (row) => row.field || '—' },
                  {
                    key: 'change',
                    header: 'Изменение',
                    render: (row) => DIFF_CHANGES[row.change] ?? row.change,
                  },
                  { key: 'a', header: 'Было', render: (row) => diffValue(row, row.a) },
                  { key: 'b', header: 'Стало', render: (row) => diffValue(row, row.b) },
                ]}
              />
            </>
          ) : diff.isFetching ? (
            <p className={styles.meta}>Сравниваем…</p>
          ) : null}
        </section>
      </Card>
    </div>
  )
}
