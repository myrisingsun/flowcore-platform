import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  putRiskDraftSection,
  type RiskConsequenceLevelIn,
  type RiskCriterionIn,
  type RiskFinThresholdIn,
  type RiskProbabilityIn,
  type RiskConsequenceTypeIn,
  type RiskVersion,
} from '../../../api/risk'
import { Chip, Select, Table } from '../../../components'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import { rowsOf, show, useDraftSave } from './draft'
import { formatRub, fromNumber, isDecimal, orNull, toDecimal } from './model'
import { FieldErrors, SectionForm } from './shared'
import { list, MAX_ITEMS, NAME_MAX, required, sortField, text } from './limits'
import styles from './Methodology.module.css'

interface TabProps {
  version: RiskVersion
  editable: boolean
}

const filled = (max: number) => required('Заполните пустые поля', max)

/* ---------- Типы последствий ---------- */

const typesSchema = z.object({
  items: list(
    z.object({ code: z.string(), name: filled(200), sort: sortField(), is_active: z.boolean() }),
  ),
})
type TypesValues = z.infer<typeof typesSchema>

function TypesSection({ version, editable }: TabProps) {
  const types = [...version.consequence_types].sort((a, b) => a.sort - b.sort)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<TypesValues>({
    resolver: zodResolver(typesSchema),
    values: { items: types.map((t) => ({ ...t, sort: String(t.sort) })) },
  })
  const save = useDraftSave<RiskConsequenceTypeIn[]>(
    version,
    (id, body) => putRiskDraftSection(id, 'consequence-types', body),
    'Типы последствий сохранены',
  )
  const submit = handleSubmit((values) =>
    save.mutate(
      values.items.map((t) => ({
        code: t.code,
        name: t.name.trim(),
        sort: Number(t.sort),
        is_active: t.is_active,
      })),
    ),
  )
  const rows = types.map((t, index) => ({ ...t, index }))
  return (
    <SectionForm
      title="Типы последствий"
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      <Table
        id="risk.methodology.types"
        scroll
        rowKey={(row) => row.code}
        rows={rows}
        columns={[
          { key: 'code', header: 'Код', required: true, render: (row) => row.code },
          {
            key: 'name',
            header: 'Название',
            required: true,
            render: (row) =>
              editable ? (
                <input
                  className={styles.cellInput}
                  aria-label={`Название типа ${row.code}`}
                  aria-invalid={errors.items?.[row.index]?.name ? true : undefined}
                  {...register(`items.${row.index}.name`)}
                />
              ) : (
                row.name
              ),
          },
          {
            key: 'sort',
            header: 'Порядок',
            required: editable,
            numeric: true,
            render: (row) =>
              editable ? (
                <input
                  className={styles.cellInput}
                  inputMode="numeric"
                  aria-label={`Порядок типа ${row.code}`}
                  aria-invalid={errors.items?.[row.index]?.sort ? true : undefined}
                  {...register(`items.${row.index}.sort`)}
                />
              ) : (
                row.sort
              ),
          },
          {
            key: 'active',
            header: 'Активен',
            required: editable,
            render: (row) =>
              editable ? (
                <label className={styles.switch}>
                  <input type="checkbox" {...register(`items.${row.index}.is_active`)} />
                  Активен
                </label>
              ) : row.is_active ? (
                'Да'
              ) : (
                <Chip>Не активен</Chip>
              ),
          },
        ]}
      />
      <FieldErrors
        messages={rowsOf(errors.items).flatMap((e) => [e?.name?.message, e?.sort?.message])}
      />
    </SectionForm>
  )
}

/* ---------- Уровни и критерии ---------- */

const criteriaSchema = z.object({
  levels: list(z.object({ level: z.number(), name: filled(NAME_MAX) })),
  criteria: list(z.object({ level: z.number(), type_code: z.string(), text: text() })),
})
type CriteriaValues = z.infer<typeof criteriaSchema>

function CriteriaSection({ version, editable }: TabProps) {
  const types = [...version.consequence_types].sort((a, b) => a.sort - b.sort)
  const levels = [...version.consequence_levels].sort((a, b) => a.level - b.level)
  const text = new Map(version.criteria.map((c) => [`${c.level}:${c.type_code}`, c.text]))
  // Сетка «уровень × тип»: индекс критерия в форме = строка × число типов + колонка.
  const grid = levels.flatMap((lv) =>
    types.map((t) => ({
      level: lv.level,
      type_code: t.code,
      text: text.get(`${lv.level}:${t.code}`) ?? '',
    })),
  )
  const {
    register,
    handleSubmit,
    formState: { errors, dirtyFields },
  } = useForm<CriteriaValues>({
    resolver: zodResolver(criteriaSchema),
    values: { levels: levels.map((lv) => ({ ...lv })), criteria: grid },
  })
  const save = useDraftSave<{ levels?: RiskConsequenceLevelIn[]; criteria?: RiskCriterionIn[] }>(
    version,
    async (id, body) => {
      let result: RiskVersion | undefined
      if (body.levels) result = await putRiskDraftSection(id, 'consequence-levels', body.levels)
      if (body.criteria) result = await putRiskDraftSection(id, 'criteria', body.criteria)
      return result ?? version
    },
    'Шкала последствий сохранена',
  )
  const submit = handleSubmit((values) =>
    save.mutate({
      levels: dirtyFields.levels
        ? values.levels.map((lv) => ({ level: lv.level, name: lv.name.trim() }))
        : undefined,
      criteria:
        dirtyFields.criteria || !dirtyFields.levels
          ? values.criteria.map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text !== '')
          : undefined,
    }),
  )
  const rows = levels.map((lv, index) => ({ ...lv, index }))
  // телефон: сетка «уровень × тип» — по одному типу последствий (выбор над таблицей);
  // значения остальных типов остаются в форме и сохраняются вместе с видимым
  const narrow = usePhoneLayout()
  const [typeChoice, setTypeChoice] = useState('')
  const typeCode = types.some((t) => t.code === typeChoice) ? typeChoice : (types[0]?.code ?? '')
  const shown = narrow ? types.filter((t) => t.code === typeCode) : types
  return (
    <SectionForm
      title="Шкала последствий"
      hint="Уровни 1–5 и критерий в каждой ячейке «уровень × тип». Пустой критерий не сохраняется."
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      {narrow && types.length > 1 ? (
        <Select
          label="Тип последствий"
          value={typeCode}
          options={types.map((t) => ({ value: t.code, label: `${t.code} · ${t.name}` }))}
          onChange={(event) => setTypeChoice(event.target.value)}
        />
      ) : null}
      <div className={styles.scroll}>
        <Table
          id="risk.methodology.criteria"
          rowKey={(row) => String(row.level)}
          rows={rows}
          columns={[
            {
              key: 'level',
              header: 'Уровень',
              required: true,
              render: (row) =>
                editable ? (
                  <div className={styles.field}>
                    <span className={styles.cellScore}>{row.level}</span>
                    <input
                      className={styles.cellInput}
                      aria-label={`Название уровня ${row.level}`}
                      aria-invalid={errors.levels?.[row.index]?.name ? true : undefined}
                      {...register(`levels.${row.index}.name`)}
                    />
                  </div>
                ) : (
                  `${row.level} · ${row.name}`
                ),
            },
            ...shown.map((t) => ({
              key: t.code,
              header: `${t.code} · ${t.name}`,
              // в правке поля критериев не скрываются (ошибки ввода видны)
              required: editable,
              render: (row: (typeof rows)[number]) => {
                const index = row.index * types.length + types.indexOf(t)
                return editable ? (
                  <textarea
                    className={styles.textarea}
                    aria-label={`Критерий: уровень ${row.level}, ${t.code}`}
                    {...register(`criteria.${index}.text`)}
                  />
                ) : (
                  <span className={styles.text}>{show(grid[index].text)}</span>
                )
              },
            })),
          ]}
        />
      </div>
      <FieldErrors messages={rowsOf(errors.levels).map((e) => e?.name?.message)} />
    </SectionForm>
  )
}

/* ---------- Пороги ФИН ---------- */

const rubField = z
  .string()
  .refine((raw) => raw.trim() === '' || isDecimal(raw), 'Сумма — число не меньше 0, до 2 знаков')
const finSchema = z.object({
  items: list(z.object({ level: z.number(), min_rub: rubField, max_rub: rubField, text: text() })),
})
type FinValues = z.infer<typeof finSchema>

function FinSection({ version, editable }: TabProps) {
  const fin = [...version.fin_thresholds].sort((a, b) => a.level - b.level)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FinValues>({
    resolver: zodResolver(finSchema),
    values: {
      items: fin.map((f) => ({
        level: f.level,
        min_rub: fromNumber(f.min_rub),
        max_rub: fromNumber(f.max_rub),
        text: f.text ?? '',
      })),
    },
  })
  const save = useDraftSave<RiskFinThresholdIn[]>(
    version,
    (id, body) => putRiskDraftSection(id, 'fin-thresholds', body),
    'Пороги ФИН сохранены',
  )
  const rub = (raw: string) => (raw.trim() === '' ? null : toDecimal(raw.trim()))
  const submit = handleSubmit((values) =>
    save.mutate(
      values.items.map((f) => ({
        level: f.level,
        min_rub: rub(f.min_rub),
        max_rub: rub(f.max_rub),
        text: orNull(f.text),
      })),
    ),
  )
  const rows = fin.map((f, index) => ({ ...f, index }))
  const money = (row: (typeof rows)[number], field: 'min_rub' | 'max_rub', label: string) =>
    editable ? (
      <input
        className={styles.cellInput}
        inputMode="decimal"
        aria-label={`${label}, уровень ${row.level}`}
        aria-invalid={errors.items?.[row.index]?.[field] ? true : undefined}
        {...register(`items.${row.index}.${field}`)}
      />
    ) : (
      formatRub(row[field])
    )
  return (
    <SectionForm
      title="Пороги ФИН, ₽"
      hint="Уровень ФИН: от суммы (не включая) до суммы; пусто — без границы."
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      <Table
        id="risk.methodology.financial"
        scroll
        rowKey={(row) => String(row.level)}
        rows={rows}
        emptyText="Пороги не заданы"
        columns={[
          { key: 'level', header: 'Уровень', required: true, render: (row) => row.level },
          {
            key: 'min',
            header: 'От, ₽',
            required: editable,
            numeric: true,
            render: (row) => money(row, 'min_rub', 'От'),
          },
          {
            key: 'max',
            header: 'До, ₽',
            required: editable,
            numeric: true,
            render: (row) => money(row, 'max_rub', 'До'),
          },
          {
            key: 'text',
            header: 'Формулировка',
            required: editable,
            render: (row) =>
              editable ? (
                <input
                  className={styles.cellInput}
                  aria-label={`Формулировка, уровень ${row.level}`}
                  {...register(`items.${row.index}.text`)}
                />
              ) : (
                show(row.text)
              ),
          },
        ]}
      />
      <FieldErrors
        messages={rowsOf(errors.items).flatMap((e) => [e?.min_rub?.message, e?.max_rub?.message])}
      />
    </SectionForm>
  )
}

/* ---------- Вероятность A–E ---------- */

const probabilitySchema = z.object({
  items: z
    .array(
      z.object({
        code: z.string(),
        rank: z.string().regex(/^\s*[1-5]\s*$/, 'Ранг — целое число от 1 до 5'),
        definition: text(),
        application_rule: text(),
      }),
    )
    .max(MAX_ITEMS)
    .refine(
      (items) => new Set(items.map((p) => p.rank.trim())).size === items.length,
      'Ранги не должны повторяться',
    ),
})
type ProbabilityValues = z.infer<typeof probabilitySchema>

function ProbabilitySection({ version, editable }: TabProps) {
  const scale = [...version.probability].sort((a, b) => a.code.localeCompare(b.code))
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ProbabilityValues>({
    resolver: zodResolver(probabilitySchema),
    values: {
      items: scale.map((p) => ({
        code: p.code,
        rank: String(p.rank),
        definition: p.definition ?? '',
        application_rule: p.application_rule ?? '',
      })),
    },
  })
  const save = useDraftSave<RiskProbabilityIn[]>(
    version,
    (id, body) => putRiskDraftSection(id, 'probability', body),
    'Шкала вероятности сохранена',
  )
  const submit = handleSubmit((values) =>
    save.mutate(
      values.items.map((p) => ({
        code: p.code,
        rank: Number(p.rank),
        definition: orNull(p.definition),
        application_rule: orNull(p.application_rule),
      })),
    ),
  )
  const rows = scale.map((p, index) => ({ ...p, index }))
  const area = (
    row: (typeof rows)[number],
    field: 'definition' | 'application_rule',
    label: string,
  ) =>
    editable ? (
      <textarea
        className={styles.textarea}
        aria-label={`${label} ${row.code}`}
        {...register(`items.${row.index}.${field}`)}
      />
    ) : (
      <span className={styles.text}>{show(row[field])}</span>
    )
  const rowErrors = rowsOf(errors.items)
  return (
    <SectionForm
      title="Шкала вероятности"
      hint="Ранг 1–5 — множитель балла (A = 1 … E = 5 в книге v3). Размер шкалы фиксирован."
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      <Table
        id="risk.methodology.probability"
        scroll
        rowKey={(row) => row.code}
        rows={rows}
        columns={[
          { key: 'code', header: 'Код', required: true, render: (row) => row.code },
          {
            key: 'rank',
            header: 'Ранг',
            required: editable,
            numeric: true,
            render: (row) =>
              editable ? (
                <input
                  className={styles.cellInput}
                  inputMode="numeric"
                  aria-label={`Ранг ${row.code}`}
                  aria-invalid={rowErrors[row.index]?.rank ? true : undefined}
                  {...register(`items.${row.index}.rank`)}
                />
              ) : (
                row.rank
              ),
          },
          {
            key: 'definition',
            header: 'Определение',
            required: editable,
            render: (row) => area(row, 'definition', 'Определение'),
          },
          {
            key: 'rule',
            header: 'Правило без статистики',
            required: editable,
            render: (row) => area(row, 'application_rule', 'Правило'),
          },
        ]}
      />
      <FieldErrors
        messages={[
          ...rowErrors.map((e) => e?.rank?.message),
          errors.items?.root?.message ?? errors.items?.message,
        ]}
      />
    </SectionForm>
  )
}

export function ScalesTab(props: TabProps) {
  return (
    <div className={styles.stack}>
      <TypesSection {...props} />
      <CriteriaSection {...props} />
      <FinSection {...props} />
      <ProbabilitySection {...props} />
    </div>
  )
}
