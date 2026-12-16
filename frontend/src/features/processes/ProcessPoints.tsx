import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import {
  fetchProcessModel,
  PMK,
  putProcessPoints,
  type ControlPoint,
  type ProcessPoint,
  type ProcessPointIn,
} from '../../api/processModel'
import { invalidateProcessData, type Process } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Select, TextArea, useToast } from '../../components'
import { ControlPointsDialog } from '../process-model/ControlPointsDialog'
import { KIND_LABELS, pointsById, responsibleText } from '../process-model/points'
import { PointMarkerIcon } from '../process-model/PointMarker'
import { PositionPickerModal } from './PositionPickerModal'
import styles from './Processes.module.css'

const FORM_ID = 'process-points-form'
const NOTE_MAX = 2000
/** Точек у процесса — не больше (API). */
const ITEMS_MAX = 50

const schema = z.object({
  items: z
    .array(
      z.object({
        /** id точки справочника; пусто — не выбрана */
        point: z.string().refine((v) => v !== '', 'Выберите точку'),
        /** ключ ответственной должности; null — владелец процесса */
        key: z.string().nullable(),
        /** подпись ответственного до сохранения (может содержать ФИО — только на экране) */
        label: z.string().nullable(),
        note: z
          .string()
          .refine((v) => v.trim().length <= NOTE_MAX, `Не более ${NOTE_MAX} символов`),
      }),
    )
    .max(ITEMS_MAX, `Не более ${ITEMS_MAX} точек у процесса`)
    .superRefine((items, ctx) => {
      const seen = new Set<string>()
      items.forEach((item, i) => {
        if (item.point === '') return
        if (seen.has(item.point))
          ctx.addIssue({ code: 'custom', path: [i, 'point'], message: 'Точка указана дважды' })
        seen.add(item.point)
      })
    }),
})
type Values = z.infer<typeof schema>
type Row = Values['items'][number]

const rowOf = (link: ProcessPoint): Row => ({
  point: String(link.control_point_id),
  key: link.responsible_key,
  label: link.responsible_text ?? link.responsible,
  note: link.note ?? '',
})

/** Тело `PUT`: точки по порядку строк; пустое примечание — null, пустой ответственный — null. */
const pointsBody = (items: readonly Row[]): ProcessPointIn[] =>
  items.map((item) => ({
    control_point_id: Number(item.point),
    responsible_key: item.key || null,
    note: item.note.trim() || null,
  }))

/** Точка процесса в просмотре: маркер, название, вид; ответственный; примечание. */
function PointRow({ link, point }: { link: ProcessPoint; point: ControlPoint | undefined }) {
  return (
    <li className={styles.flowItem}>
      <div className={styles.flowMain}>
        <span className={styles.flowTitle}>
          {point ? <PointMarkerIcon kind={point.kind} /> : null}
          <span className={styles.flowName}>
            {point?.name ?? `Точка №${link.control_point_id}`}
          </span>
          {point ? <span className={styles.muted}>{KIND_LABELS[point.kind]}</span> : null}
        </span>
        <span className={styles.flowSide}>{responsibleText(link)}</span>
        {link.note ? <span className={styles.roleNote}>{link.note}</span> : null}
      </div>
    </li>
  )
}

/**
 * Правка точек процесса: точка из справочника, ответственная должность (окно выбора должности;
 * не выбрана — отвечает владелец процесса), примечание; порядок — кнопками «Выше» и «Ниже».
 * Сохранение — один `PUT` со всеми строками по порядку.
 */
function PointsForm({
  process,
  links,
  points,
  onDone,
}: {
  process: Process
  links: readonly ProcessPoint[]
  points: readonly ControlPoint[]
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [picking, setPicking] = useState<number | null>(null)
  const {
    register,
    control,
    handleSubmit,
    setValue,
    formState: { errors, isDirty },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { items: links.map(rowOf) },
  })
  const { fields, append, remove, move } = useFieldArray({ control, name: 'items' })
  const items = useWatch({ control, name: 'items' })
  const options = [
    { value: '', label: 'Выберите точку' },
    ...points.map((p) => ({ value: String(p.id), label: `${p.name} · ${KIND_LABELS[p.kind]}` })),
  ]
  const save = useMutation({
    mutationFn: (v: Values) => putProcessPoints(process.number, pointsBody(v.items)),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show('Контрольные точки сохранены')
      onDone()
    },
  })
  const submit = handleSubmit((v) => (isDirty ? save.mutate(v) : onDone()))
  const picked = picking !== null ? items[picking] : undefined

  return (
    <form
      id={FORM_ID}
      className={styles.flowForm}
      aria-label="Правка контрольных точек"
      noValidate
      onSubmit={submit}
    >
      {fields.length === 0 ? (
        <p className={styles.muted}>Точек нет — добавьте точку из справочника.</p>
      ) : (
        <ol className={styles.linkList} aria-label="Контрольные точки процесса">
          {fields.map((field, i) => {
            const row = items[i] ?? field
            const n = i + 1
            return (
              <li key={field.id} className={styles.pointEdit}>
                <div className={styles.formGrid}>
                  <Select
                    label={`Точка ${n}`}
                    options={options}
                    error={errors.items?.[i]?.point?.message}
                    {...register(`items.${i}.point`)}
                  />
                  <div className={styles.roleEdit} role="group" aria-label={`Ответственный ${n}`}>
                    <div className={styles.roleHead}>
                      <span className={styles.roleLabel}>Ответственный</span>
                      <Button
                        variant="secondary"
                        className={styles.roleChoose}
                        aria-label={`Выбрать ответственного: точка ${n}`}
                        onClick={() => setPicking(i)}
                      >
                        Выбрать
                      </Button>
                    </div>
                    <p className={styles.roleValue}>
                      {row.key ? (
                        (row.label ?? 'Должности нет в оргструктуре')
                      ) : (
                        <span className={styles.muted}>Владелец процесса</span>
                      )}
                    </p>
                  </div>
                  <TextArea
                    label={`Примечание ${n}`}
                    rows={1}
                    maxLength={NOTE_MAX}
                    error={errors.items?.[i]?.note?.message}
                    {...register(`items.${i}.note`)}
                  />
                </div>
                <div className={styles.flowActions}>
                  <Button
                    variant="text"
                    className={styles.flowButton}
                    aria-label={`Точку ${n} выше`}
                    disabled={i === 0}
                    onClick={() => move(i, i - 1)}
                  >
                    Выше
                  </Button>
                  <Button
                    variant="text"
                    className={styles.flowButton}
                    aria-label={`Точку ${n} ниже`}
                    disabled={i === fields.length - 1}
                    onClick={() => move(i, i + 1)}
                  >
                    Ниже
                  </Button>
                  <Button
                    variant="text"
                    className={styles.flowButton}
                    aria-label={`Убрать точку ${n}`}
                    onClick={() => remove(i)}
                  >
                    Убрать
                  </Button>
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {errors.items?.root?.message || errors.items?.message ? (
        <p role="alert" className={styles.error}>
          {errors.items?.root?.message ?? errors.items?.message}
        </p>
      ) : null}
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      <div className={styles.pointActions}>
        <Button
          variant="secondary"
          disabled={fields.length >= ITEMS_MAX || points.length === 0}
          onClick={() => append({ point: '', key: null, label: null, note: '' })}
        >
          Добавить точку
        </Button>
        <span className={styles.pointSpacer} />
        <Button variant="text" onClick={onDone}>
          Отмена
        </Button>
        <Button type="submit" form={FORM_ID} disabled={save.isPending}>
          {save.isPending ? 'Сохраняем…' : 'Сохранить'}
        </Button>
      </div>
      {picking !== null && picked ? (
        <PositionPickerModal
          role="Ответственный"
          currentKey={picked.key}
          canClear={picked.key !== null}
          clearLabel="Отвечает владелец процесса"
          onPick={(pick) => {
            setValue(`items.${picking}.key`, pick?.key ?? null, { shouldDirty: true })
            setValue(`items.${picking}.label`, pick?.label ?? null, { shouldDirty: true })
          }}
          onClose={() => setPicking(null)}
        />
      ) : null}
    </form>
  )
}

/**
 * Раздел «Контрольные точки» вкладки «Входы и выходы» карточки процесса (спринт 38, ADR-28): точки
 * из справочника, ответственная должность (не указана — владелец процесса), примечание, порядок.
 * Admin и пользователь правят точки процесса и справочник, гость — только просмотр. Названия и
 * примечания — свободные тексты (могут содержать ФИО): только на экране.
 */
export function ProcessPoints({
  process,
  editable,
}: {
  process: Process
  /** режим правки карточки (ADR-40): «Изменить точки» */
  editable: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [dictionary, setDictionary] = useState(false)
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const points = useMemo(() => model.data?.control_points ?? [], [model.data])
  const byId = useMemo(() => pointsById(points), [points])
  const links = useMemo(
    () => (model.data?.process_points ?? []).filter((l) => l.process_number === process.number),
    [model.data, process.number],
  )

  return (
    <section className={styles.pointsSection} aria-label="Контрольные точки">
      <div className={styles.flowHead}>
        <h4 className={styles.panelSubtitle}>Контрольные точки · {links.length}</h4>
        <div className={styles.flowHeadActions}>
          <Button variant="text" className={styles.flowButton} onClick={() => setDictionary(true)}>
            Справочник точек
          </Button>
          {editable && !editing && model.data ? (
            <Button
              variant="secondary"
              className={styles.flowButton}
              onClick={() => setEditing(true)}
            >
              Изменить точки
            </Button>
          ) : null}
        </div>
      </div>
      {model.isLoading ? (
        <p className={styles.muted}>Загрузка контрольных точек…</p>
      ) : model.error ? (
        <p className={styles.error}>{errorText(model.error)}</p>
      ) : editable && editing ? (
        <PointsForm
          process={process}
          links={links}
          points={points}
          onDone={() => setEditing(false)}
        />
      ) : links.length === 0 ? (
        <p className={styles.muted}>Точек нет</p>
      ) : (
        <ul className={styles.linkList} aria-label="Контрольные точки процесса">
          {links.map((link) => (
            <PointRow key={link.id} link={link} point={byId.get(link.control_point_id)} />
          ))}
        </ul>
      )}
      {dictionary ? <ControlPointsDialog onClose={() => setDictionary(false)} /> : null}
    </section>
  )
}
