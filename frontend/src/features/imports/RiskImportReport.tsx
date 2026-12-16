import type { RiskGroupSummary, RiskImportReport as Report, RiskZone } from '../../api/risk'
import { Card, Chip } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import styles from './Imports.module.css'

type Counter = Exclude<keyof Report['summary'], 'zones' | 'by_category' | 'by_source'>

const SUMMARY: Array<[Counter, string]> = [
  ['risks', 'Риски'],
  ['actions', 'Мероприятия'],
  ['kri', 'KRI'],
  ['checklist', 'Чек-лист'],
  ['rules', 'Правила'],
  ['committee', 'Комитет'],
  ['dev_plan', 'План'],
  ['questions', 'Вопросы'],
]

const ZONES: Array<[RiskZone, string, `risk_${RiskZone}`]> = [
  ['green', 'Зелёная', 'risk_green'],
  ['yellow', 'Жёлтая', 'risk_yellow'],
  ['orange', 'Оранжевая', 'risk_orange'],
  ['red', 'Красная', 'risk_red'],
]

const FLAG_LABELS: Record<string, string> = {
  clarify: '[уточнить]',
  gap: '[разрыв]',
  mismatch: '[расхождение]',
}

const OBJECT_LABELS: Record<string, string> = {
  methodology: 'Методика',
  consequence_types: 'Виды последствий',
  consequence_levels: 'Уровни последствий',
  consequence_criteria: 'Критерии последствий',
  fin_thresholds: 'Финансовые пороги',
  probability_scale: 'Шкала вероятности',
  zone_map: 'Карта зон',
  zones: 'Зоны',
  risks: 'Риски',
  vnd: 'ВНД',
  kri: 'KRI',
  actions: 'Мероприятия',
  grades: 'Грейды',
  grade_rules: 'Правила грейдов',
  checklist_items: 'Пункты чек-листа',
  legal_entities: 'Юрлица',
  violation_groups: 'Группы нарушений',
  committee_records: 'Записи комитета',
  calibration_questions: 'Вопросы калибровки',
}

const score = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })

/** «R-07 · текст», «правило № 3 · текст»: риск и/или правило реагирования, к которому относится. */
const unmatchedText = (u: { risk: string | null; text: string; rule?: number | null }) =>
  [u.risk, u.rule != null ? `правило № ${u.rule}` : null, u.text].filter(Boolean).join(' · ')

interface Unmatched {
  id: string
  title: string
  items: string[]
}

/** Раскрывающийся список несопоставленных записей одного вида. */
function UnmatchedList({ title, items }: Unmatched) {
  return (
    <details className={styles.details}>
      <summary className={styles.summary}>
        {title}: {items.length}
      </summary>
      {items.length === 0 ? (
        <p className={styles.empty}>Все записи сопоставлены</p>
      ) : (
        <ul className={styles.list}>
          {items.map((text, i) => (
            <li key={`${text}-${i}`} className={styles.item}>
              {text}
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}

/** Сводка по группам рисков — как лист 4 книги. */
function GroupTable({ title, rows }: { title: string; rows: RiskGroupSummary[] }) {
  return (
    <Card>
      <h3 className={styles.cardTitle}>{title}</h3>
      <ResponsiveTable
        id="imports.risk.groups"
        scroll
        rowKey={(row) => row.name}
        rows={rows}
        emptyText="Нет данных"
        columns={[
          { key: 'name', header: 'Группа', required: true, render: (row) => row.name },
          { key: 'risks', header: 'Рисков', numeric: true, render: (row) => row.risks },
          {
            key: 'avg',
            header: 'Средний балл',
            numeric: true,
            render: (row) => score(row.avg_score),
          },
          { key: 'max', header: 'Макс. балл', numeric: true, render: (row) => row.max_score },
          { key: 'orange', header: 'Оранжевых', numeric: true, render: (row) => row.orange },
          { key: 'red', header: 'Красных', numeric: true, render: (row) => row.red },
        ]}
      />
    </Card>
  )
}

/** Отчёт импорта матрицы рисков v3: сводка, листы, несопоставленное, флаги, расхождения N/O/P. */
export function RiskImportReport({ report }: { report: Report }) {
  const { sheets } = report
  const same =
    report.errors.length === 0 && sheets.every((row) => row.new === 0 && row.changed === 0)
  const { unmatched } = report
  const unmatchedLists: Unmatched[] = [
    {
      id: 'owners',
      title: 'Владельцы',
      items: unmatched.owners.map(unmatchedText),
    },
    {
      id: 'controls',
      title: 'Контроль',
      items: unmatched.controls.map(unmatchedText),
    },
    {
      id: 'responders',
      title: 'Кто реагирует',
      items: (unmatched.responders ?? []).map(unmatchedText),
    },
    {
      id: 'processes',
      title: 'Процессы',
      items: unmatched.processes.map(unmatchedText),
    },
    {
      id: 'legal_entities',
      title: 'Юрлица',
      items: unmatched.legal_entities.map(unmatchedText),
    },
  ]
  const unmatchedTotal = unmatchedLists.reduce((sum, list) => sum + list.items.length, 0)
  const flagTypes = Object.entries(report.flags.by_type)

  return (
    <section aria-label="Отчёт импорта матрицы рисков" className={styles.report}>
      {report.errors.length > 0 ? (
        <div className={styles.error} role="alert">
          <p>Книга загружена с ошибками:</p>
          <ul className={styles.list}>
            {report.errors.map((text, i) => (
              <li key={`${text}-${i}`} className={styles.item}>
                {text}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {report.warnings && report.warnings.length > 0 ? (
        <Card tone="light">
          <section aria-label="Предупреждения импорта">
            <h3 className={styles.cardTitle}>Предупреждения</h3>
            <ul className={styles.list}>
              {report.warnings.map((text, i) => (
                <li key={`${text}-${i}`} className={styles.item}>
                  {text}
                </li>
              ))}
            </ul>
          </section>
        </Card>
      ) : null}

      {same ? (
        <p className={styles.meta} role="status">
          Без изменений: книга совпадает с загруженной ранее.
        </p>
      ) : null}

      <div className={styles.summaryGrid}>
        {SUMMARY.map(([key, label]) => (
          <Card key={key} tone="light">
            <div className={styles.summaryCard}>
              <span className="label">{label}</span>
              <span className={styles.count}>{report.summary[key]}</span>
            </div>
          </Card>
        ))}
      </div>

      <div className={styles.zoneChips} role="group" aria-label="Зоны риска">
        {ZONES.map(([zone, label, tone]) => (
          <Chip key={zone} tone={tone}>
            {label}: {report.summary.zones[zone]}
          </Chip>
        ))}
      </div>

      <Card>
        <h3 className={styles.cardTitle}>По листам</h3>
        <ResponsiveTable
          id="imports.risk.sheets"
          scroll
          rowKey={(row) => `${row.sheet}-${row.object}`}
          rows={sheets}
          emptyText="Листы не загружены"
          columns={[
            { key: 'sheet', header: 'Лист', required: true, render: (row) => row.title },
            {
              key: 'object',
              header: 'Объект',
              render: (row) => OBJECT_LABELS[row.object] ?? row.object,
            },
            { key: 'loaded', header: 'Загружено', numeric: true, render: (row) => row.loaded },
            { key: 'new', header: 'Новых', numeric: true, render: (row) => row.new },
            { key: 'changed', header: 'Изменено', numeric: true, render: (row) => row.changed },
            {
              key: 'unchanged',
              header: 'Без изменений',
              numeric: true,
              render: (row) => row.unchanged,
            },
            {
              key: 'missing',
              header: 'Отсутствуют в файле',
              numeric: true,
              render: (row) => row.missing,
            },
          ]}
        />
      </Card>

      <GroupTable title="По категориям" rows={report.summary.by_category} />
      <GroupTable title="По источникам" rows={report.summary.by_source} />

      <Card>
        <div className={styles.cardHead}>
          <h3 className={styles.cardTitle}>Не сопоставлено</h3>
          <span className={styles.count}>{unmatchedTotal}</span>
        </div>
        <p className={styles.cardHint}>
          Текст книги, для которого не нашлось должности, процесса или юрлица контура. Сопоставить
          его можно в разделе «Риски → Досопоставление».
        </p>
        {unmatchedLists.map((list) => (
          <UnmatchedList key={list.id} {...list} />
        ))}
      </Card>

      <Card>
        <div className={styles.cardHead}>
          <h3 className={styles.cardTitle}>Флаги качества</h3>
          <span className={styles.count}>{report.flags.total}</span>
        </div>
        {flagTypes.length === 0 ? (
          <p className={styles.empty}>Флагов нет</p>
        ) : (
          <ul className={styles.list}>
            {flagTypes.map(([type, count]) => (
              <li key={type} className={styles.item}>
                <span>{FLAG_LABELS[type] ?? type}</span>
                <span className={styles.meta}>{count}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {report.mismatches.length > 0 ? (
        <Card>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>Расхождения с книгой</h3>
            <span className={styles.count}>{report.mismatches.length}</span>
          </div>
          <p className={styles.cardHint}>
            Код, балл и зона пересчитаны; значения из колонок N/O/P книги отличаются.
          </p>
          <ResponsiveTable
            id="imports.risk.mismatches"
            scroll
            rowKey={(row) => `${row.risk}-${row.field}`}
            rows={report.mismatches}
            columns={[
              { key: 'risk', header: 'Риск', required: true, render: (row) => row.risk },
              { key: 'field', header: 'Поле', render: (row) => row.field },
              { key: 'file', header: 'В книге', render: (row) => row.file },
              { key: 'computed', header: 'Рассчитано', render: (row) => row.computed },
            ]}
          />
        </Card>
      ) : null}
    </section>
  )
}
