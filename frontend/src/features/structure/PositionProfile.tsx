import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router-dom'
import {
  errorText,
  patchPosition,
  QK,
  type Position,
  type PositionControlPoint,
  type PositionProcess,
} from '../../api/reference'
import { Button, useToast } from '../../components'
import { useContourPath } from '../contour/useContour'
import { PointMarkerIcon } from '../process-model/PointMarker'
import { Marked } from '../processes/Marked'
import { OWNER_GROUPS, positionProcessGroups, type OwnerProcessItem } from './positionProcesses'
import { requirementsNoteSchema, type RequirementsNoteValues } from './schemas'
import styles from './Structure.module.css'

const NOT_IN_FM = 'В функциональной матрице не указано'
const NO_FM = 'Функциональная матрица для должности не загружена'

/** Многострочный текст ФМ: переносы и нумерация сохраняются, пометки [уточнить] выделены. */
function FmText({ text }: { text: string | null | undefined }) {
  if (!text?.trim()) return <p className={styles.empty}>{NOT_IN_FM}</p>
  return (
    <p className={styles.text}>
      <Marked text={text} />
    </p>
  )
}

export function FunctionsTab({ position }: { position: Position }) {
  if (!position.fm) return <p className={styles.empty}>{NO_FM}</p>
  return (
    <div>
      <span className="label">Функционал</span>
      <FmText text={position.fm.functions} />
    </div>
  )
}

function NoteForm({ position }: { position: Position }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const id = useId()
  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<RequirementsNoteValues>({
    resolver: zodResolver(requirementsNoteSchema),
    defaultValues: { requirements_note: position.requirements_note ?? '' },
  })

  const save = useMutation({
    mutationFn: (values: RequirementsNoteValues) =>
      patchPosition(position.key, {
        requirements_note: values.requirements_note.trim() || null,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QK.position(position.key) }),
        queryClient.invalidateQueries({ queryKey: QK.audit }),
      ])
      toast.show('Уточнение сохранено')
    },
  })

  return (
    <form onSubmit={handleSubmit((values) => save.mutate(values))} noValidate>
      <div className={styles.field}>
        <label htmlFor={id} className={styles.fieldLabel}>
          Ручное уточнение
        </label>
        <textarea
          id={id}
          rows={5}
          className={styles.textarea}
          placeholder="Дополнение к требованиям из функциональной матрицы"
          aria-invalid={errors.requirements_note ? true : undefined}
          {...register('requirements_note')}
        />
        {errors.requirements_note ? (
          <span role="alert" className={styles.error}>
            {errors.requirements_note.message}
          </span>
        ) : null}
      </div>
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" disabled={!isDirty || save.isPending}>
          {save.isPending ? 'Сохраняем…' : 'Сохранить уточнение'}
        </Button>
      </div>
    </form>
  )
}

export function RequirementsTab({ position, canEdit }: { position: Position; canEdit: boolean }) {
  return (
    <div className={styles.cardStack}>
      <div>
        <span className="label">Требования из функциональной матрицы</span>
        {position.fm ? (
          <FmText text={position.fm.requirements} />
        ) : (
          <p className={styles.empty}>{NO_FM}</p>
        )}
      </div>
      {canEdit ? (
        // key: после сохранения форма подхватывает свежее значение
        <NoteForm key={position.requirements_note ?? ''} position={position} />
      ) : (
        <div>
          <span className="label">Ручное уточнение</span>
          {position.requirements_note?.trim() ? (
            <p className={styles.text}>
              <Marked text={position.requirements_note} />
            </p>
          ) : (
            <p className={styles.empty}>Уточнений нет</p>
          )}
        </div>
      )}
    </div>
  )
}

const processLink = (number: string) => `/processes?process=${encodeURIComponent(number)}`

function ProcessGroup({
  title,
  items,
  onNavigate,
}: {
  title: string
  items: OwnerProcessItem[]
  onNavigate?: () => void
}) {
  const path = useContourPath()
  return (
    <section aria-label={title}>
      <span className="label">{title}</span>
      <ul className={styles.links}>
        {items.map((p) => (
          <li key={p.number} className={styles.linkRow}>
            <span className={styles.num}>{p.number}</span>
            <span className={styles.code}>{p.map_code ?? '—'}</span>
            <span className={styles.linkText}>
              {p.name ? (
                <Link className={styles.link} to={path(processLink(p.number))} onClick={onNavigate}>
                  <Marked text={p.name} />
                </Link>
              ) : (
                <span className={styles.empty}>нет в перечне процессов</span>
              )}
              <span className={styles.roleCaption}>{p.caption}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Процессы должности по ролям (спринты 37, 57): «Отвечает за результат» — владелец процесса и
 * владение по матрице, «Исполняет», «Участвует» — участник и участие по матрице, «Информируется»,
 * отдельно — «Менеджер и методолог». Процесс — один раз, под старшей ролью; все роли — подписью
 * строки; пустой блок не показывается. `onNavigate` — переход к процессу (закрыть окно должности).
 */
export function ProcessRoleGroups({
  processes,
  onNavigate,
}: {
  processes: PositionProcess[]
  onNavigate?: () => void
}) {
  const groups = positionProcessGroups(processes)
  return (
    <div className={styles.cardStack}>
      {OWNER_GROUPS.map(({ key, title }) =>
        groups[key].length > 0 ? (
          <ProcessGroup key={key} title={title} items={groups[key]} onNavigate={onNavigate} />
        ) : null,
      )}
    </div>
  )
}

/**
 * Блок «Отвечает за контрольные точки» (спринт 38, ADR-28): точки, где должность указана
 * ответственной, и точки без ответственного у процессов, которыми она владеет («как владелец
 * процесса»). Процесс удалён — только номер. Нет точек — блока нет.
 */
export function PositionControlPoints({
  items,
  onNavigate,
}: {
  items: readonly PositionControlPoint[]
  onNavigate?: () => void
}) {
  const path = useContourPath()
  if (items.length === 0) return null
  const title = 'Отвечает за контрольные точки'
  return (
    <section aria-label={title}>
      <span className="label">{title}</span>
      <ul className={styles.links}>
        {items.map((item) => (
          <li key={`${item.process_number}-${item.control_point_id}`} className={styles.linkRow}>
            <span className={styles.num}>{item.process_number}</span>
            <span className={styles.code}>{item.map_code ?? '—'}</span>
            <span className={styles.linkText}>
              <span className={styles.pointName}>
                <PointMarkerIcon kind={item.kind} />
                <span>{item.name}</span>
              </span>
              <span className={styles.roleCaption}>
                {item.process_name ? (
                  <Link
                    className={styles.link}
                    to={path(processLink(item.process_number))}
                    onClick={onNavigate}
                  >
                    <Marked text={item.process_name} />
                  </Link>
                ) : (
                  `процесс ${item.process_number} удалён`
                )}
                {item.via === 'owner' ? ' · как владелец процесса' : ''}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ProcessesTab({ position }: { position: Position }) {
  const { processes } = position
  const points = <PositionControlPoints items={position.control_points ?? []} />
  if (processes.length === 0) {
    return (
      <div className={styles.cardStack}>
        <p className={styles.empty}>{position.fm ? NOT_IN_FM : NO_FM}</p>
        {position.fm?.processes ? (
          <p className={styles.meta}>Текст ФМ: {position.fm.processes}</p>
        ) : null}
        {points}
      </div>
    )
  }
  return (
    <div className={styles.cardStack}>
      <ProcessRoleGroups processes={processes} />
      {points}
    </div>
  )
}
