import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { patchRisk, RMK, type RiskCard, type RiskPatch } from '../../../api/riskMatrix'
import { Button, Card, Input, Select, TextArea, useToast } from '../../../components'
import type { SelectOption } from '../../../components/Select'
import { useRiskReadOnly } from './readOnly'
import { ErrorLine } from './shared'
import styles from './Risk.module.css'

/** Поля риска, которые правятся формой карточки (PATCH /risks/{code}). */
export type EditableField =
  | 'name'
  | 'source_id'
  | 'category_id'
  | 'origin_id'
  | 'scenario'
  | 'legal_basis'
  | 'measures_text'
  | 'owner_text'
  | 'control_text'
  | 'oversight_text'
  | 'kri_text'
  | 'links_text'
  | 'links_comment'

export interface FieldDef {
  name: EditableField
  label: string
  kind: 'input' | 'textarea' | 'select'
  options?: SelectOption[]
  required?: string
  max?: number
  hint?: string
}

const DICT: Partial<Record<EditableField, 'source' | 'category' | 'origin'>> = {
  source_id: 'source',
  category_id: 'category',
  origin_id: 'origin',
}

/** Значение поля карточки строкой для формы. */
function valueOf(card: RiskCard, name: EditableField): string {
  const dict = DICT[name]
  if (dict) return card[dict] ? String(card[dict].id) : ''
  return (card[name as Exclude<EditableField, 'source_id' | 'category_id' | 'origin_id'>] ??
    '') as string
}

/**
 * Раздел карточки с правкой полей: уходят только изменённые поля (журнал — по факту правки),
 * пустое необязательное поле — null; пометки качества сервер пересчитывает по тексту.
 */
export function RiskFieldsForm({
  card,
  title,
  fields,
  hint,
}: {
  card: RiskCard
  title: string
  fields: FieldDef[]
  hint?: string
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const schema = useMemo(
    () =>
      z.object(
        Object.fromEntries(
          fields.map((field) => {
            const max = field.max ?? 5000
            const base = z.string().max(max, `Не длиннее ${max.toLocaleString('ru-RU')} символов`)
            return [field.name, field.required ? base.trim().min(1, field.required) : base]
          }),
        ),
      ),
    [fields],
  )
  const initial = useMemo(
    () => Object.fromEntries(fields.map((field) => [field.name, valueOf(card, field.name)])),
    [card, fields],
  )
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<Record<string, string>>({
    resolver: zodResolver(schema),
    defaultValues: initial,
    values: initial,
  })
  const save = useMutation({
    mutationFn: (values: Record<string, string>) => {
      const body: Record<string, unknown> = {}
      for (const field of fields) {
        const raw = (values[field.name] ?? '').trim()
        if (raw === initial[field.name].trim()) continue
        if (field.kind === 'select') body[field.name] = raw ? Number(raw) : null
        else body[field.name] = raw === '' ? null : raw
      }
      return patchRisk(card.code, body as RiskPatch)
    },
    onSuccess: async (updated) => {
      queryClient.setQueryData(RMK.card(card.code), updated)
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      reset()
      toast.show('Изменения сохранены')
    },
  })
  const disabled = useRiskReadOnly(card)

  return (
    <Card>
      <form
        className={styles.section}
        aria-label={title}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <h3 className={styles.sectionTitle}>{title}</h3>
        {hint ? <p className={styles.hint}>{hint}</p> : null}
        <div className={styles.form}>
          {fields.map((field) => {
            const error = errors[field.name]?.message
            const common = { ...register(field.name), disabled }
            if (field.kind === 'select')
              return (
                <Select
                  key={field.name}
                  label={field.label}
                  options={[{ value: '', label: 'Не указано' }, ...(field.options ?? [])]}
                  error={error}
                  {...common}
                />
              )
            if (field.kind === 'input')
              return (
                <Input
                  key={field.name}
                  label={field.label}
                  placeholder={field.hint}
                  error={error}
                  {...common}
                />
              )
            return (
              <TextArea
                key={field.name}
                label={field.label}
                hint={field.hint}
                error={error}
                {...common}
              />
            )
          })}
        </div>
        {disabled ? null : (
          <div className={styles.toolbar}>
            <Button type="submit" disabled={!isDirty || save.isPending}>
              {save.isPending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
          </div>
        )}
        <ErrorLine error={save.error} />
      </form>
    </Card>
  )
}
