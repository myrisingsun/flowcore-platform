import { zodResolver } from '@hookform/resolvers/zod'
import { useFieldArray, useForm } from 'react-hook-form'
import { z } from 'zod'
import { putRiskDraftSection, type RiskRatingIn, type RiskVersion } from '../../../api/risk'
import { Button, Input, Table } from '../../../components'
import { rowsOf, useDraftSave } from './draft'
import { fromNumber, isDecimal, toDecimal } from './model'
import { FieldErrors, SectionForm } from './shared'
import { MAX_ITEMS, NAME_MAX, required } from './limits'
import styles from './Methodology.module.css'

const decimal = (message: string) => z.string().refine((raw) => isDecimal(raw), message)

const schema = z.object({
  rating_base: decimal('База — число не меньше 0'),
  rating_divisor: decimal('Делитель — число больше 0').refine(
    (raw) => Number(toDecimal(raw)) > 0,
    'Делитель — число больше 0',
  ),
  coefficients: z
    .array(
      z.object({
        name: required('Укажите объект', NAME_MAX),
        value: decimal('Коэффициент — число не меньше 0'),
      }),
    )
    .max(MAX_ITEMS, `Не больше ${MAX_ITEMS} объектов`)
    .refine(
      (items) => new Set(items.map((c) => c.name.trim().toLowerCase())).size === items.length,
      'Объекты не должны повторяться',
    ),
})
type Values = z.infer<typeof schema>

const num = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 })

/** Параметры рейтинга объектов (FR-M-12): балл = база − нарушения × коэфф. / делитель. */
export function RatingTab({ version, editable }: { version: RiskVersion; editable: boolean }) {
  const { rating } = version
  const coefficients = Object.entries(rating.object_coefficients)
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    values: {
      rating_base: fromNumber(rating.rating_base),
      rating_divisor: fromNumber(rating.rating_divisor),
      coefficients: coefficients.map(([name, value]) => ({ name, value: fromNumber(value) })),
    },
  })
  const { fields, append, remove } = useFieldArray({ control, name: 'coefficients' })
  const save = useDraftSave<RiskRatingIn>(
    version,
    (id, body) => putRiskDraftSection(id, 'rating', body),
    'Параметры рейтинга сохранены',
  )
  const submit = handleSubmit((values) =>
    save.mutate({
      rating_base: toDecimal(values.rating_base.trim()),
      rating_divisor: toDecimal(values.rating_divisor.trim()),
      object_coefficients: Object.fromEntries(
        values.coefficients.map((c) => [c.name.trim(), toDecimal(c.value.trim())]),
      ),
    }),
  )
  const rowErrors = rowsOf(errors.coefficients)

  return (
    <SectionForm
      title="Параметры рейтинга объектов"
      hint="Балл объекта = база − (нарушения × коэффициент объекта / делитель). Расчёт рейтинга — в следующей очереди."
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
      actions={
        <Button variant="secondary" onClick={() => append({ name: '', value: '1' })}>
          Добавить объект
        </Button>
      }
    >
      {editable ? (
        <div className={styles.compare}>
          <Input
            label="База"
            inputMode="decimal"
            error={errors.rating_base?.message}
            {...register('rating_base')}
          />
          <Input
            label="Делитель"
            inputMode="decimal"
            error={errors.rating_divisor?.message}
            {...register('rating_divisor')}
          />
        </div>
      ) : (
        <dl className={styles.fields}>
          <dt>База</dt>
          <dd>{num.format(rating.rating_base)}</dd>
          <dt>Делитель</dt>
          <dd>{num.format(rating.rating_divisor)}</dd>
        </dl>
      )}
      <h4 className={styles.fieldLabel}>Коэффициенты объектов</h4>
      {editable ? (
        <Table
          scroll
          rowKey={(row) => row.id}
          rows={fields.map((field, index) => ({ id: field.id, index }))}
          emptyText="Коэффициентов нет"
          columns={[
            {
              key: 'name',
              header: 'Объект',
              render: (row) => (
                <input
                  className={styles.cellInput}
                  aria-label={`Объект ${row.index + 1}`}
                  aria-invalid={rowErrors[row.index]?.name ? true : undefined}
                  {...register(`coefficients.${row.index}.name`)}
                />
              ),
            },
            {
              key: 'value',
              header: 'Коэффициент',
              numeric: true,
              render: (row) => (
                <input
                  className={styles.cellInput}
                  inputMode="decimal"
                  aria-label={`Коэффициент объекта ${row.index + 1}`}
                  aria-invalid={rowErrors[row.index]?.value ? true : undefined}
                  {...register(`coefficients.${row.index}.value`)}
                />
              ),
            },
            {
              key: 'remove',
              header: '',
              render: (row) => (
                <Button
                  variant="text"
                  aria-label={`Удалить объект ${row.index + 1}`}
                  onClick={() => remove(row.index)}
                >
                  Удалить
                </Button>
              ),
            },
          ]}
        />
      ) : (
        <Table
          id="risk.methodology.rating"
          scroll
          rowKey={(row) => row[0]}
          rows={coefficients}
          emptyText="Коэффициентов нет"
          columns={[
            { key: 'name', header: 'Объект', required: true, render: (row) => row[0] },
            {
              key: 'value',
              header: 'Коэффициент',
              numeric: true,
              render: (row) => num.format(row[1]),
            },
          ]}
        />
      )}
      <FieldErrors
        messages={[
          ...rowErrors.flatMap((e) => [e?.name?.message, e?.value?.message]),
          errors.coefficients?.root?.message ?? errors.coefficients?.message,
        ]}
      />
    </SectionForm>
  )
}
