import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  putRiskDraftSection,
  type RiskGradeIn,
  type RiskGradeRuleIn,
  type RiskVersion,
} from '../../../api/risk'
import { Table } from '../../../components'
import { rowsOf, show, useDraftSave } from './draft'
import { NORM_UNITS, normUnitLabel, orNull, ROLE_HINT } from './model'
import { FieldErrors, SectionForm } from './shared'
import { list, NORM_MAX, text } from './limits'
import styles from './Methodology.module.css'

interface TabProps {
  version: RiskVersion
  editable: boolean
}

/* ---------- Грейды ---------- */

const gradesSchema = z.object({
  items: list(
    z
      .object({
        norm_value: z
          .string()
          .refine(
            (raw) =>
              raw.trim() === '' ||
              (/^\s*\d+\s*$/.test(raw) && Number(raw) >= 1 && Number(raw) <= NORM_MAX),
            `Нормо-срок — целое число от 1 до ${NORM_MAX.toLocaleString('ru-RU')}`,
          ),
        norm_unit: z.string(),
        norm_term: text(),
        description: text(),
      })
      .refine((g) => (g.norm_value.trim() === '') === (g.norm_unit === ''), {
        message: 'Нормо-срок: укажите и число, и единицу',
        path: ['norm_unit'],
      }),
  ),
})
type GradesValues = z.infer<typeof gradesSchema>

const UNIT_OPTIONS = [{ value: '', label: '—' }, ...NORM_UNITS]

function GradesSection({ version, editable }: TabProps) {
  const grades = [...version.grades].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<GradesValues>({
    resolver: zodResolver(gradesSchema),
    values: {
      items: grades.map((g) => ({
        norm_value: g.norm_value ? String(g.norm_value) : '',
        norm_unit: g.norm_unit ?? '',
        norm_term: g.norm_term ?? '',
        description: g.description ?? '',
      })),
    },
  })
  const save = useDraftSave<RiskGradeIn[]>(
    version,
    (id, body) => putRiskDraftSection(id, 'grades', body),
    'Грейды сохранены',
  )
  const submit = handleSubmit((values) =>
    save.mutate(
      grades.map((g, i) => {
        const v = values.items[i]
        return {
          code: g.code,
          sort: g.sort ?? i,
          norm_value: v.norm_value.trim() === '' ? null : Number(v.norm_value),
          norm_unit: v.norm_unit === '' ? null : (v.norm_unit as RiskGradeIn['norm_unit']),
          norm_term: orNull(v.norm_term),
          description: orNull(v.description),
        }
      }),
    ),
  )
  const rowErrors = rowsOf(errors.items)
  const rows = grades.map((g, index) => ({ ...g, index }))
  return (
    <SectionForm
      title="Грейды"
      hint="Нормо-срок реагирования: число и единица (минуты, часы, рабочие дни, месяцы)."
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      <Table
        id="risk.methodology.grades"
        scroll
        rowKey={(row) => row.code}
        rows={rows}
        emptyText="Грейды не заданы"
        columns={[
          { key: 'code', header: 'Грейд', required: true, render: (row) => row.code },
          {
            key: 'norm',
            header: 'Нормо-срок',
            required: editable,
            render: (row) =>
              editable ? (
                <div className={styles.inline}>
                  <input
                    className={styles.cellInput}
                    inputMode="numeric"
                    aria-label={`Нормо-срок грейда ${row.code}`}
                    aria-invalid={rowErrors[row.index]?.norm_value ? true : undefined}
                    {...register(`items.${row.index}.norm_value`)}
                  />
                  <select
                    className={styles.cellInput}
                    aria-label={`Единица нормо-срока грейда ${row.code}`}
                    aria-invalid={rowErrors[row.index]?.norm_unit ? true : undefined}
                    {...register(`items.${row.index}.norm_unit`)}
                  >
                    {UNIT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : row.norm_value ? (
                `${row.norm_value} ${normUnitLabel(row.norm_unit)}`
              ) : (
                '—'
              ),
          },
          {
            key: 'term',
            header: 'Нормо-срок текстом',
            required: editable,
            render: (row) =>
              editable ? (
                <input
                  className={styles.cellInput}
                  aria-label={`Нормо-срок текстом, грейд ${row.code}`}
                  {...register(`items.${row.index}.norm_term`)}
                />
              ) : (
                show(row.norm_term)
              ),
          },
          {
            key: 'description',
            header: 'Описание',
            required: editable,
            render: (row) =>
              editable ? (
                <textarea
                  className={styles.textarea}
                  aria-label={`Описание грейда ${row.code}`}
                  {...register(`items.${row.index}.description`)}
                />
              ) : (
                <span className={styles.text}>{show(row.description)}</span>
              ),
          },
        ]}
      />
      <FieldErrors
        messages={rowErrors.flatMap((e) => [e?.norm_value?.message, e?.norm_unit?.message])}
      />
    </SectionForm>
  )
}

/* ---------- Правила реагирования ---------- */

const RULE_FIELDS = [
  ['source', 'Источник'],
  ['trigger', 'Триггер'],
  ['norm_term', 'Нормо-срок'],
  ['responders_text', 'Кто реагирует'],
  ['action', 'Действие'],
  ['recorded_in', 'Куда фиксируется'],
] as const
type RuleField = (typeof RULE_FIELDS)[number][0]

const rulesSchema = z.object({
  items: list(
    z.object({
      source: text(),
      trigger: text(),
      grade_code: z.string(),
      norm_term: text(),
      responders_text: text(),
      action: text(),
      recorded_in: text(),
    }),
  ),
})
type RulesValues = z.infer<typeof rulesSchema>

function RulesSection({ version, editable }: TabProps) {
  const rules = [...version.rules].sort((a, b) => a.sort - b.sort)
  const { register, handleSubmit } = useForm<RulesValues>({
    resolver: zodResolver(rulesSchema),
    values: {
      items: rules.map((r) => ({
        source: r.source ?? '',
        trigger: r.trigger ?? '',
        grade_code: r.grade_code ?? '',
        norm_term: r.norm_term ?? '',
        responders_text: r.responders_text ?? '',
        action: r.action ?? '',
        recorded_in: r.recorded_in ?? '',
      })),
    },
  })
  const save = useDraftSave<RiskGradeRuleIn[]>(
    version,
    (id, body) => putRiskDraftSection(id, 'rules', body),
    'Правила реагирования сохранены',
  )
  const submit = handleSubmit((values) =>
    save.mutate(
      values.items.map((r) => ({
        source: orNull(r.source),
        trigger: orNull(r.trigger),
        grade_code: orNull(r.grade_code),
        norm_term: orNull(r.norm_term),
        responders_text: orNull(r.responders_text),
        action: orNull(r.action),
        recorded_in: orNull(r.recorded_in),
      })),
    ),
  )
  const gradeOptions = [
    { value: '', label: '—' },
    // грейд правила, которого нет в списке грейдов, не теряется при сохранении
    ...[...new Set([...version.grades.map((g) => g.code), ...rules.map((r) => r.grade_code ?? '')])]
      .filter(Boolean)
      .map((code) => ({ value: code, label: code })),
  ]
  const rows = rules.map((r, index) => ({ ...r, index }))
  const text = (row: (typeof rows)[number], field: RuleField, label: string) =>
    editable ? (
      <textarea
        className={styles.textarea}
        aria-label={`${label}, правило ${row.index + 1}`}
        placeholder={field === 'responders_text' ? ROLE_HINT : undefined}
        title={field === 'responders_text' ? ROLE_HINT : undefined}
        {...register(`items.${row.index}.${field}`)}
      />
    ) : (
      <span className={styles.text}>{show(row[field])}</span>
    )
  return (
    <SectionForm
      title={`Правила реагирования (${rules.length})`}
      hint={`Кто реагирует — текстом, как в листе 5 книги: ${ROLE_HINT.toLowerCase()}. Сопоставление с должностями — позже.`}
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      <div className={styles.scroll}>
        <Table
          id="risk.methodology.rules"
          rowKey={(row) => String(row.sort)}
          rows={rows}
          emptyText="Правил нет"
          columns={[
            {
              key: 'n',
              header: '№',
              required: true,
              numeric: true,
              render: (row) => row.index + 1,
            },
            ...RULE_FIELDS.slice(0, 2).map(([field, label]) => ({
              key: field,
              header: label,
              required: editable,
              render: (row: (typeof rows)[number]) => text(row, field, label),
            })),
            {
              key: 'grade',
              header: 'Грейд',
              required: editable,
              render: (row) =>
                editable ? (
                  <select
                    className={styles.cellInput}
                    aria-label={`Грейд, правило ${row.index + 1}`}
                    {...register(`items.${row.index}.grade_code`)}
                  >
                    {gradeOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  show(row.grade_code)
                ),
            },
            ...RULE_FIELDS.slice(2).map(([field, label]) => ({
              key: field,
              header: label,
              required: editable,
              render: (row: (typeof rows)[number]) => text(row, field, label),
            })),
          ]}
        />
      </div>
    </SectionForm>
  )
}

export function GradesTab(props: TabProps) {
  return (
    <div className={styles.stack}>
      <GradesSection {...props} />
      <RulesSection {...props} />
    </div>
  )
}
