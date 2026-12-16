import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import { z } from 'zod'
import type { ItFunctionIn, ItSystem } from '../../api/it'
import { fetchProcessTree, PK } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input } from '../../components'
import { flatten, levelOf, matchesQuery } from '../processes/model'
import styles from './It.module.css'

const functionsSchema = z.object({
  items: z.array(
    z.object({
      process_number: z.string(),
      note: z.string().max(500, 'Не более 500 символов'),
    }),
  ),
})
type FunctionsValues = z.infer<typeof functionsSchema>

export interface FunctionsEditorProps {
  system: ItSystem
  pending: boolean
  error: unknown
  onSubmit: (items: ItFunctionIn[]) => void
  onCancel: () => void
}

/** «Касание функционала»: выбор процессов из дерева с поиском и примечание к каждому. */
export function FunctionsEditor({
  system,
  pending,
  error,
  onSubmit,
  onCancel,
}: FunctionsEditorProps) {
  const [query, setQuery] = useState('')
  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  // типы процессов (уровень 0) — заголовки карты, а не процессы
  const processes = useMemo(
    () => flatten(tree.data ?? []).filter((p) => levelOf(p) > 0),
    [tree.data],
  )
  const names = useMemo(() => new Map(processes.map((p) => [p.number, p.name])), [processes])

  const {
    control,
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FunctionsValues>({
    resolver: zodResolver(functionsSchema),
    defaultValues: {
      items: system.functions.map((f) => ({
        process_number: f.process_number,
        note: f.note ?? '',
      })),
    },
  })
  const { fields, append, remove } = useFieldArray({ control, name: 'items' })
  const chosen = new Map(fields.map((f, i) => [f.process_number, i]))
  const toggle = (number: string) => {
    const index = chosen.get(number)
    if (index === undefined) append({ process_number: number, note: '' })
    else remove(index)
  }
  const shown = query.trim() ? processes.filter((p) => matchesQuery(p, query)) : processes

  return (
    <form
      className={styles.form}
      aria-label="Касание функционала"
      noValidate
      onSubmit={handleSubmit((v) =>
        onSubmit(
          v.items.map((item) => ({
            process_number: item.process_number,
            note: item.note.trim() || null,
          })),
        ),
      )}
    >
      <div className={styles.picker}>
        <Input
          label="Поиск процесса"
          type="search"
          placeholder="Номер, код карты или название"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ul className={styles.pickerList} aria-label="Процессы">
          {tree.isLoading ? <li className={styles.muted}>Загрузка процессов…</li> : null}
          {!tree.isLoading && shown.length === 0 ? (
            <li className={styles.muted}>Ничего не найдено</li>
          ) : null}
          {shown.map((p) => (
            <li
              key={p.number}
              className={styles.treeItem}
              style={{ paddingLeft: `calc(var(--sp-4) * ${levelOf(p) - 1})` }}
            >
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={chosen.has(p.number)}
                  onChange={() => toggle(p.number)}
                />
                {p.number} {p.name}
              </label>
            </li>
          ))}
        </ul>
      </div>

      <span className="label">Выбрано процессов: {fields.length}</span>
      {fields.map((field, index) => (
        <div key={field.id} className={styles.fnRow}>
          <span className={`${styles.fnName} field-row-action`}>
            {field.process_number} {names.get(field.process_number) ?? ''}
          </span>
          <Input
            label={`Примечание к ${field.process_number}`}
            placeholder="Какие функции закрывает система"
            error={errors.items?.[index]?.note?.message}
            {...register(`items.${index}.note`)}
          />
          <Button
            className="field-row-action"
            variant="text"
            aria-label={`Убрать ${field.process_number}`}
            onClick={() => remove(index)}
          >
            Убрать
          </Button>
        </div>
      ))}

      {error ? (
        <p role="alert" className={styles.error}>
          {errorText(error)}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Сохраняем…' : 'Сохранить касание'}
        </Button>
        <Button variant="text" onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </form>
  )
}
