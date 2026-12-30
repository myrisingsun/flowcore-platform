import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router-dom'
import { z } from 'zod'
import {
  createArtifact,
  createParty,
  deleteArtifact,
  deleteParty,
  mergeArtifact,
  mergeParty,
  patchArtifact,
  patchParty,
  PMK,
  type Artifact,
  type ArtifactKind,
  type Party,
} from '../../api/processModel'
import { errorText } from '../../api/reference'
import { scoped } from '../../api/contour'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../components'
import { useContour } from '../contour/useContour'
import { ARTIFACT_KIND_LABELS } from '../processes/dictionaryOptions'
import { DictionaryPicker } from '../processes/DictionaryPicker'
import { nameKey } from '../processes/nameKey'
import { useCanEdit } from '../useCanEdit'
import styles from './ProcessDictionaries.module.css'
import { impact, type ArtifactUsage, type PartyUsage, type Receiver } from './usage'

export type DictionaryKind = 'artifacts' | 'parties'

/** Номера процессов ссылками на карточку процесса. */
export function NumberLinks({ numbers }: { numbers: readonly string[] }) {
  const { path } = useContour()
  if (numbers.length === 0) return <span className={styles.muted}>—</span>
  return (
    <ul className={styles.items}>
      {numbers.map((n) => (
        <li key={n}>
          <Link className={styles.link} to={`${path('/processes')}?process=${n}`}>
            {n}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Получатели передач: процесс, «от Стороны → процесс», «→ Сторона». */
export function ReceiverLinks({ receivers }: { receivers: readonly Receiver[] }) {
  const { path } = useContour()
  if (receivers.length === 0) return <span className={styles.muted}>—</span>
  return (
    <ul className={styles.items}>
      {receivers.map((r) => {
        if ('party' in r) return <li key={`p\u0000${r.party}`}>→ {r.party}</li>
        const link = (
          <Link className={styles.link} to={`${path('/processes')}?process=${r.number}`}>
            {r.number}
          </Link>
        )
        return (
          <li key={`n\u0000${r.number}\u0000${r.fromParty ?? ''}`}>
            {r.fromParty === undefined ? null : `от ${r.fromParty} → `}
            {link}
          </li>
        )
      })}
    </ul>
  )
}

const NAME_MAX: Record<DictionaryKind, number> = { artifacts: 500, parties: 300 }
const KINDS = Object.keys(ARTIFACT_KIND_LABELS) as ArtifactKind[]
const KIND_OPTIONS = [
  { value: '', label: 'Вид не указан' },
  ...KINDS.map((value) => ({ value, label: ARTIFACT_KIND_LABELS[value] })),
]

const schema = (kind: DictionaryKind) =>
  z.object({
    name: z
      .string()
      .trim()
      .min(1, 'Укажите название')
      .max(NAME_MAX[kind], `Не более ${NAME_MAX[kind]} символов`),
    kind: z.string(),
    description: z.string().max(2000, 'Не более 2000 символов'),
  })
type Values = z.infer<ReturnType<typeof schema>>

const NO_USAGE: ArtifactUsage = {
  creators: [],
  receivers: [],
  flows: 0,
  processes: [],
  gates: [],
}
const NO_PARTY_USAGE: PartyUsage = { sendTo: [], receiveFrom: [], flows: 0, processes: [] }

const isArtifactUsage = (u: ArtifactUsage | PartyUsage): u is ArtifactUsage => 'creators' in u

export interface EntryDialogProps {
  kind: DictionaryKind
  /** запись; без неё — создание */
  entry?: Artifact | Party
  usage?: ArtifactUsage | PartyUsage
  /** все записи справочника: цели объединения */
  entries: readonly (Artifact | Party)[]
  onClose: () => void
}

/**
 * Окно записи справочника «Документы и информация» или «Внешние стороны»: правка названия, вида
 * и описания, связи записи, объединение (с предпросмотром) и удаление неиспользуемой. Гость видит
 * поля только для чтения. Названия и описания — свободные тексты: не в адрес, не в хранилища.
 */
export function EntryDialog({ kind, entry, usage, entries, onClose }: EntryDialogProps) {
  const canEdit = useCanEdit()
  const toast = useToast()
  const queryClient = useQueryClient()
  const artifacts = kind === 'artifacts'
  const used = usage ?? (artifacts ? NO_USAGE : NO_PARTY_USAGE)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isDirty },
  } = useForm<Values>({
    resolver: zodResolver(schema(kind)),
    defaultValues: {
      name: entry?.name ?? '',
      kind: (entry && 'kind' in entry ? entry.kind : null) ?? '',
      description: entry?.description ?? '',
    },
  })
  const name = useWatch({ control, name: 'name' })
  const [mergeText, setMergeText] = useState('')

  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: PMK.model })
    toast.show(message)
    onClose()
  }

  const save = useMutation({
    mutationFn: (v: Values) => {
      const text = v.description.trim() || null
      const entryKind = v.kind === '' ? null : (v.kind as ArtifactKind)
      if (!entry) {
        return artifacts
          ? createArtifact({ name: v.name.trim(), kind: entryKind, description: text })
          : createParty({ name: v.name.trim(), description: text })
      }
      const changed = {
        ...(v.name.trim() !== entry.name ? { name: v.name.trim() } : {}),
        ...(text !== entry.description ? { description: text } : {}),
      }
      if (!artifacts) return patchParty(entry.id, changed)
      const was = 'kind' in entry ? entry.kind : null
      return patchArtifact(entry.id, {
        ...changed,
        ...(entryKind !== was ? { kind: entryKind } : {}),
      })
    },
    onSuccess: () => done(entry ? 'Запись сохранена' : 'Запись добавлена'),
  })

  const remove = useMutation({
    mutationFn: () => (artifacts ? deleteArtifact(entry!.id) : deleteParty(entry!.id)),
    onSuccess: () => done('Запись удалена'),
  })

  const target = entry
    ? entries.find((e) => e.id !== entry.id && nameKey(e.name) === nameKey(mergeText))
    : undefined
  const preview = useQuery({
    queryKey: scoped(
      'process-dictionaries',
      'merge-preview',
      kind,
      entry?.id ?? 0,
      target?.id ?? 0,
    ),
    queryFn: () =>
      artifacts
        ? mergeArtifact(entry!.id, target!.id, true)
        : mergeParty(entry!.id, target!.id, true),
    enabled: Boolean(entry && target),
  })
  const merge = useMutation({
    mutationFn: () =>
      artifacts
        ? mergeArtifact(entry!.id, target!.id, false)
        : mergeParty(entry!.id, target!.id, false),
    onSuccess: () => done('Записи объединены'),
  })

  const busy = save.isPending || remove.isPending || merge.isPending
  const { processes, flows } = impact(used)
  const inUse = flows > 0 || (isArtifactUsage(used) && used.creators.length + used.gates.length > 0)
  const renaming = Boolean(entry) && name.trim() !== entry?.name
  const title = entry ? (artifacts ? 'Документ или информация' : 'Внешняя сторона') : 'Новая запись'
  const error = save.error ?? remove.error ?? merge.error

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      actions={
        <>
          {canEdit ? (
            <Button
              type="submit"
              form="process-dictionary-entry"
              disabled={save.isPending || (Boolean(entry) && !isDirty)}
            >
              Сохранить
            </Button>
          ) : null}
          <Button variant="text" onClick={onClose}>
            Закрыть
          </Button>
        </>
      }
    >
      <form
        id="process-dictionary-entry"
        className={styles.form}
        noValidate
        onSubmit={handleSubmit((v) => save.mutate(v))}
      >
        <Input
          label="Название"
          autoComplete="off"
          readOnly={!canEdit}
          error={errors.name?.message}
          {...register('name')}
        />
        {renaming ? (
          <p className={styles.impact}>
            Переименование затронет процессов {processes}, связей {flows}
          </p>
        ) : null}
        {artifacts ? (
          <Select label="Вид" disabled={!canEdit} options={KIND_OPTIONS} {...register('kind')} />
        ) : null}
        <TextArea
          label="Описание"
          rows={3}
          autoComplete="off"
          readOnly={!canEdit}
          error={errors.description?.message}
          {...register('description')}
        />
      </form>

      {entry ? (
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>Связи записи</h3>
          {isArtifactUsage(used) ? (
            <>
              <span className={styles.usageTitle}>Создают</span>
              <NumberLinks numbers={used.creators} />
              <span className={styles.usageTitle}>Получают</span>
              <ReceiverLinks receivers={used.receivers} />
              {used.gates.length > 0 ? (
                <>
                  <span className={styles.usageTitle}>Нужны на гейтах</span>
                  <span>{used.gates.join(', ')}</span>
                </>
              ) : null}
            </>
          ) : (
            <>
              <span className={styles.usageTitle}>Передают ей</span>
              <NumberLinks numbers={used.sendTo} />
              <span className={styles.usageTitle}>Получают от неё</span>
              <NumberLinks numbers={used.receiveFrom} />
            </>
          )}
        </div>
      ) : null}

      {entry && canEdit ? (
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>Объединение и удаление</h3>
          <DictionaryPicker
            label="Объединить в…"
            value={mergeText}
            onChange={setMergeText}
            allowAdd={false}
            options={entries
              .filter((e) => e.id !== entry.id)
              .map((e) => ({
                id: e.id,
                name: e.name,
                hint: 'kind' in e && e.kind ? ARTIFACT_KIND_LABELS[e.kind] : undefined,
              }))}
          />
          {target && preview.data ? (
            <>
              <p className={styles.impact}>
                Будут затронуты процессов {preview.data.processes},{' '}
                {artifacts
                  ? `склеится выходов ${preview.data.outputs_merged} и передач ${preview.data.flows_merged}`
                  : `склеится передач ${preview.data.flows_merged}`}
              </p>
              {preview.data.gate_artifacts_merged > 0 ? (
                <p className={styles.impact}>
                  Обе записи стоят в одних и тех же гейтах: таких гейтов{' '}
                  {preview.data.gate_artifacts_merged}. В каждом останется один артефакт вместо
                  двух.
                </p>
              ) : null}
              {preview.data.gate_sources_dropped > 0 ? (
                <p className={styles.impact}>
                  Процессы-источники у них разные в гейтах: {preview.data.gate_sources_dropped}. Там
                  останется источник записи «{target.name}», второй будет снят.
                </p>
              ) : null}
              <p className={styles.impact}>
                Эта запись будет удалена, её выходы и передачи перейдут к «{target.name}»
              </p>
            </>
          ) : null}
          {target && preview.error ? (
            <p role="alert" className={styles.error}>
              {errorText(preview.error)}
            </p>
          ) : null}
          <div className={styles.actions}>
            <Button
              variant="secondary"
              disabled={!target || !preview.data || preview.isFetching || busy}
              onClick={() => merge.mutate()}
            >
              Объединить
            </Button>
            <Button variant="secondary" disabled={inUse || busy} onClick={() => remove.mutate()}>
              Удалить
            </Button>
          </div>
          {inUse ? (
            <span className={styles.muted}>
              Запись используется — удалить можно только неиспользуемую.
            </span>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className={styles.error}>
          {errorText(error)}
        </p>
      ) : null}
    </Modal>
  )
}
