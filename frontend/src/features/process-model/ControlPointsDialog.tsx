import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../api/client'
import {
  createControlPoint,
  deleteControlPoint,
  fetchProcessModel,
  patchControlPoint,
  PMK,
  type ControlPoint,
  type ControlPointPatch,
} from '../../api/processModel'
import { invalidateProcessData } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../components'
import styles from '../processes/Processes.module.css'
import { useCanEdit } from '../useCanEdit'
import { KIND_LABELS, KIND_OPTIONS } from './points'
import { PointMarkerIcon } from './PointMarker'

const FORM_ID = 'control-point-form'
const NAME_MAX = 200
const DESCRIPTION_MAX = 2000

const schema = z.object({
  name: z
    .string()
    .refine((v) => v.trim() !== '', 'Укажите название')
    .refine((v) => v.trim().length <= NAME_MAX, `Не более ${NAME_MAX} символов`),
  kind: z.enum(['milestone', 'control', 'decision']),
  description: z
    .string()
    .refine((v) => v.trim().length <= DESCRIPTION_MAX, `Не более ${DESCRIPTION_MAX} символов`),
})
type Values = z.infer<typeof schema>

const valuesOf = (point: ControlPoint | undefined): Values => ({
  name: point?.name ?? '',
  kind: point?.kind ?? 'milestone',
  description: point?.description ?? '',
})

/** Правка: только изменённые поля. */
function patchOf(point: ControlPoint, v: Values): ControlPointPatch {
  const body: ControlPointPatch = {}
  const name = v.name.trim()
  const description = v.description.trim() || null
  if (name !== point.name) body.name = name
  if (v.kind !== point.kind) body.kind = v.kind
  if (description !== (point.description?.trim() || null)) body.description = description
  return body
}

const isDuplicate = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409

/** Окно точки справочника: название, вид, описание. 409 (название занято) — под «Название». */
function PointForm({ point, onClose }: { point?: ControlPoint; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: valuesOf(point) })
  const save = useMutation({
    mutationFn: (v: Values) =>
      point
        ? patchControlPoint(point.id, patchOf(point, v))
        : createControlPoint({
            name: v.name.trim(),
            kind: v.kind,
            description: v.description.trim() || null,
          }),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(point ? 'Точка сохранена' : 'Точка добавлена')
      onClose()
    },
    onError: (error) => {
      if (isDuplicate(error))
        setError('name', { type: 'server', message: error.message }, { shouldFocus: true })
    },
  })
  const submit = handleSubmit((v) => {
    if (point && Object.keys(patchOf(point, v)).length === 0) onClose()
    else save.mutate(v)
  })
  return (
    <Modal
      open
      title={point ? 'Контрольная точка' : 'Новая контрольная точка'}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : point ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.flowForm}
        aria-label={point ? 'Правка точки' : 'Новая точка'}
        noValidate
        onSubmit={submit}
      >
        <Input
          label="Название"
          maxLength={NAME_MAX}
          placeholder="Например, решение инвестиционного комитета"
          error={errors.name?.message}
          {...register('name')}
        />
        <Select label="Вид" options={KIND_OPTIONS} {...register('kind')} />
        <TextArea
          label="Описание"
          rows={3}
          maxLength={DESCRIPTION_MAX}
          error={errors.description?.message}
          {...register('description')}
        />
        {save.error && !isDuplicate(save.error) ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

/**
 * Удаление точки: точка привязана к процессам — окно называет число привязок, и они удаляются
 * вместе с точкой (`?confirm=true`). Привязки появились после открытия окна (409) — число
 * обновляется, удаление подтверждают снова.
 */
function DeletePointModal({ point, onClose }: { point: ControlPoint; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [uses, setUses] = useState(point.uses)
  const remove = useMutation({
    mutationFn: () => deleteControlPoint(point.id, uses > 0),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show('Точка удалена')
      onClose()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409 && error.uses !== null)
        setUses(error.uses)
    },
  })
  const stale = remove.error instanceof ApiError && remove.error.uses !== null
  return (
    <Modal
      open
      title="Удалить контрольную точку?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? 'Удаляем…' : uses > 0 ? 'Удалить с привязками' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={styles.roleValue}>«{point.name}»</p>
      {uses > 0 ? (
        <p role={stale ? 'alert' : undefined}>
          Точка привязана к процессам: {uses}. Удалить точку вместе с привязками?
        </p>
      ) : (
        <p className={styles.muted}>Точка не привязана к процессам.</p>
      )}
      {remove.error && !stale ? (
        <p role="alert" className={styles.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

/**
 * Окно «Справочник контрольных точек» (спринт 38, ADR-28): точки контура с видом и числом
 * привязок. Admin и пользователь добавляют, правят и удаляют точки, гость — только просмотр.
 * Названия и описания — свободные тексты (могут содержать ФИО): только в окне.
 */
export function ControlPointsDialog({ onClose }: { onClose: () => void }) {
  const canEdit = useCanEdit()
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const [form, setForm] = useState<{ point?: ControlPoint } | null>(null)
  const [deleting, setDeleting] = useState<ControlPoint | null>(null)
  const points = model.data?.control_points ?? []
  return (
    <>
      <Modal
        open
        wide
        title="Справочник контрольных точек"
        onClose={onClose}
        actions={
          <>
            {canEdit ? (
              <Button variant="secondary" onClick={() => setForm({})}>
                Новая точка
              </Button>
            ) : null}
            <Button variant="text" onClick={onClose}>
              Закрыть
            </Button>
          </>
        }
      >
        {model.isLoading ? (
          <p className={styles.muted}>Загрузка справочника…</p>
        ) : model.error ? (
          <p role="alert" className={styles.error}>
            {errorText(model.error)}
          </p>
        ) : points.length === 0 ? (
          <p className={styles.muted}>
            Точек пока нет.{canEdit ? ' Добавьте первую — кнопкой «Новая точка».' : ''}
          </p>
        ) : (
          <ul className={styles.linkList} aria-label="Контрольные точки">
            {points.map((point) => (
              <li key={point.id} className={styles.flowItem}>
                <div className={styles.flowMain}>
                  <span className={styles.flowTitle}>
                    <PointMarkerIcon kind={point.kind} />
                    <span className={styles.flowName}>{point.name}</span>
                    <span className={styles.muted}>{KIND_LABELS[point.kind]}</span>
                  </span>
                  {point.description ? (
                    <span className={styles.roleNote}>{point.description}</span>
                  ) : null}
                  <span className={styles.muted}>
                    {point.uses > 0 ? `Привязана к процессам: ${point.uses}` : 'Не привязана'}
                  </span>
                </div>
                {canEdit ? (
                  <div className={styles.flowActions}>
                    <Button
                      variant="text"
                      className={styles.flowButton}
                      aria-label={`Изменить точку «${point.name}»`}
                      onClick={() => setForm({ point })}
                    >
                      Изменить
                    </Button>
                    <Button
                      variant="text"
                      className={styles.flowButton}
                      aria-label={`Удалить точку «${point.name}»`}
                      onClick={() => setDeleting(point)}
                    >
                      Удалить
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Modal>
      {form ? <PointForm point={form.point} onClose={() => setForm(null)} /> : null}
      {deleting ? <DeletePointModal point={deleting} onClose={() => setDeleting(null)} /> : null}
    </>
  )
}
