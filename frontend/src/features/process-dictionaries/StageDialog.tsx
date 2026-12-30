import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router-dom'
import { z } from 'zod'
import { ApiError } from '../../api/client'
import {
  createGate,
  createStage,
  deleteGate,
  deleteStage,
  fetchProcessModel,
  fetchStageImpact,
  patchGate,
  patchStage,
  PMK,
  putGateArtifacts,
  type Gate,
  type GateArtifact,
  type GateArtifactIn,
  type ProcessModel,
  type Stage,
} from '../../api/processModel'
import { fetchProcessTree, invalidateProcessData, PK } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, TextArea, useToast } from '../../components'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useContour } from '../contour/useContour'
import {
  conditionsText,
  orderValueIds,
  sortedConditions,
  type ConditionLookup,
} from '../process-model/conditions'
import { ConditionsField } from '../processes/ConditionsField'
import { useDictionaryOptions } from '../processes/dictionaryOptions'
import { DictionaryPicker } from '../processes/DictionaryPicker'
import { focusAfterRemove } from '../processes/focusAfterRemove'
import { flatten, levelOf, processChoice, type ProcessChoice } from '../processes/model'
import { nameKey } from '../processes/nameKey'
import { ConfirmDiscard } from '../processes/ProcessForm'
import { ProcessPicker } from '../processes/ProcessPicker'
import { useCanEdit } from '../useCanEdit'
import {
  baseOf,
  gateDraft,
  rebase,
  sameBase,
  sameField,
  unsavedParts,
  type StageBase,
  type StageDraft,
  type StagePart,
} from './stageDraft'
import styles from './ProcessDictionaries.module.css'

const NAME_MAX = 200
const CODE_MAX = 20
const DECIDED_MAX = 300
const DESCRIPTION_MAX = 2000
const ARTIFACT_MAX = 500
const ARTIFACTS_MAX = 100

/* ---------- просмотр гейта: строка вкладки и окно гостя ---------- */

function ArtifactLine({ artifact, lookup }: { artifact: GateArtifact; lookup: ConditionLookup }) {
  const { path } = useContour()
  const when = conditionsText(artifact.condition_value_ids, lookup)
  return (
    <li>
      {artifact.name}{' '}
      <span className={styles.muted}>
        {'· '}
        <span className={styles.artifactSource}>
          {artifact.source_number === null ? (
            'источник не указан'
          ) : artifact.source_missing ? (
            `источник ${artifact.source_number} — нет в перечне`
          ) : (
            <>
              источник{' '}
              <Link
                className={styles.link}
                to={path(`/processes?process=${encodeURIComponent(artifact.source_number)}`)}
              >
                {artifact.source_number}
              </Link>
            </>
          )}
        </span>
        {when ? ` · при условии ${when}` : ''}
      </span>
    </li>
  )
}

/** Гейт: код и название, кто решает, артефакты; больше `limit` + 1 — остальные за «ещё N». */
export function GateSummary({
  gate,
  lookup,
  limit = Infinity,
  onMore,
}: {
  gate: Gate
  lookup: ConditionLookup
  limit?: number
  onMore?: () => void
}) {
  const shown = gate.artifacts.length > limit + 1 ? gate.artifacts.slice(0, limit) : gate.artifacts
  const more = gate.artifacts.length - shown.length
  return (
    <div className={styles.gate}>
      <span className={styles.gateName}>
        {gate.code} · {gate.name}
      </span>
      {gate.decided_by ? <p className={styles.stageText}>Решает: {gate.decided_by}</p> : null}
      {shown.length > 0 ? (
        <ul className={styles.gateArtifacts} aria-label={`Артефакты гейта ${gate.code}`}>
          {shown.map((a) => (
            <ArtifactLine key={a.id} artifact={a} lookup={lookup} />
          ))}
        </ul>
      ) : (
        <p className={styles.muted}>Артефактов нет</p>
      )}
      {more > 0 ? (
        <button
          type="button"
          className={styles.linkButton}
          aria-label={`ещё ${more} · артефакты гейта ${gate.code}`}
          onClick={onMore}
        >
          ещё {more}
        </button>
      ) : null}
    </div>
  )
}

/* ---------- форма ---------- */

const text = (max: number) =>
  z.string().refine((v) => v.trim().length <= max, `Не более ${max} символов`)

const schema = z
  .object({
    name: text(NAME_MAX).refine((v) => v.trim() !== '', 'Укажите название'),
    description: text(DESCRIPTION_MAX),
    /** у этапа есть гейт (или его добавляют) */
    gate: z.boolean(),
    code: text(CODE_MAX),
    gateName: text(NAME_MAX),
    decidedBy: text(DECIDED_MAX),
    artifacts: z
      .array(
        z.object({ name: text(ARTIFACT_MAX), source: z.string(), conditions: z.array(z.number()) }),
      )
      .max(ARTIFACTS_MAX, `Не более ${ARTIFACTS_MAX} артефактов у гейта`),
  })
  .superRefine((v, ctx) => {
    if (!v.gate) return
    const fail = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message })
    if (v.code.trim() === '') fail(['code'], 'Укажите код')
    if (v.gateName.trim() === '') fail(['gateName'], 'Укажите название')
    const seen = new Set<string>()
    v.artifacts.forEach((a, i) => {
      const key = nameKey(a.name)
      if (key === '') fail(['artifacts', i, 'name'], 'Укажите документ')
      else if (seen.has(key)) fail(['artifacts', i, 'name'], 'Этот документ уже есть у гейта')
      seen.add(key)
    })
  })

/** Изменённые поля: пусто — запрос не нужен. */
function changes<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => value !== before[key as keyof T]),
  ) as Partial<T>
}
const isEmpty = (o: object) => Object.keys(o).length === 0

const stageBody = (d: StageDraft) => ({
  name: d.name.trim(),
  description: d.description.trim() || null,
})
const gateBody = (d: StageDraft) => ({
  code: d.code.trim(),
  name: d.gateName.trim(),
  decided_by: d.decidedBy.trim() || null,
})

/**
 * Сохранение окна: этап, гейт, артефакты — только отличия от `base`, по очереди. После каждого
 * успешного запроса `commit` получает новое состояние сервера из его ответа: отказ на середине —
 * сохранённое остаётся, повтор отправит только остаток.
 */
async function saveAll(
  v: StageDraft,
  stageId: number,
  base: StageBase,
  lookup: ConditionLookup,
  commit: (base: StageBase, part: StagePart) => void,
): Promise<void> {
  let { draft, gateId } = base
  const done = (part: StagePart) => commit({ draft, gateId }, part)
  const patch = changes(stageBody(draft), stageBody(v))
  if (!isEmpty(patch)) {
    const saved = await patchStage(stageId, patch)
    draft = { ...draft, name: saved.name, description: saved.description ?? '' }
    done('этап')
  }
  if (!v.gate) return
  const body = gateBody(v)
  if (gateId === null) {
    const saved = await createGate({ stage_id: stageId, ...body })
    gateId = saved.id
    draft = { ...draft, ...gateDraft(saved), artifacts: draft.artifacts }
    done('гейт')
  } else {
    const gatePatch = changes(gateBody(draft), body)
    if (!isEmpty(gatePatch)) {
      const saved = await patchGate(gateId, gatePatch)
      draft = { ...draft, ...gateDraft(saved), artifacts: draft.artifacts }
      done('гейт')
    }
  }
  if (sameField(v, draft, 'artifacts')) return
  const items: GateArtifactIn[] = v.artifacts.map((a) => ({
    name: a.name.trim(),
    source_number: a.source || null,
    condition_value_ids: orderValueIds(a.conditions, lookup),
  }))
  draft = { ...draft, ...gateDraft(await putGateArtifacts(gateId, items)) }
  done('артефакты гейта')
}

/** 409 о занятом названии этапа или коде гейта — ошибка поля, а не всей формы. */
const conflictField = (error: unknown): 'name' | 'code' | null => {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  if (error.message.startsWith('Такой этап')) return 'name'
  return error.message.startsWith('Гейт с таким кодом') ? 'code' : null
}

/**
 * Окно этапа (спринт 56, ADR-45): название и описание, гейт, который завершает этап, и артефакты
 * гейта — документ из справочника, процесс-источник, условия. Новый этап — только название и
 * описание. Гость видит то же без полей. Тексты — свободные (могут содержать ФИО): только в окне.
 */
export function StageDialog({
  stage,
  gate,
  model,
  lookup,
  gone = false,
  onClose,
  onDeleted,
}: {
  /** этап; без него — создание */
  stage?: Stage
  gate?: Gate
  model: ProcessModel
  lookup: ConditionLookup
  /** этапа больше нет на сервере: окно остаётся, чтобы введённое не пропало */
  gone?: boolean
  onClose: () => void
  /** этап удалён в этом окне */
  onDeleted?: () => void
}) {
  const canEdit = useCanEdit()
  if (!canEdit && stage)
    return (
      <Modal
        open
        title={`Этап ${stage.number}`}
        onClose={onClose}
        actions={
          <Button variant="text" onClick={onClose}>
            Закрыть
          </Button>
        }
      >
        {gone ? (
          <p role="alert" className={styles.error}>
            Этап удалён, пока окно было открыто.
          </p>
        ) : null}
        <p className={styles.stageName}>{stage.name}</p>
        {stage.description ? <p className={styles.stageText}>{stage.description}</p> : null}
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>Гейт</h3>
          {gate ? (
            <GateSummary gate={gate} lookup={lookup} />
          ) : (
            <p className={styles.muted}>Гейта нет</p>
          )}
        </div>
      </Modal>
    )
  return (
    <StageForm
      stage={stage}
      gate={gate}
      model={model}
      lookup={lookup}
      gone={gone}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  )
}

function StageForm({
  stage,
  gate,
  model,
  lookup,
  gone,
  onClose,
  onDeleted,
}: {
  stage?: Stage
  gate?: Gate
  model: ProcessModel
  lookup: ConditionLookup
  gone: boolean
  onClose: () => void
  onDeleted?: () => void
}) {
  const formId = useId()
  const phone = usePhoneLayout()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [deleting, setDeleting] = useState<'stage' | 'gate' | null>(null)
  /** части, которые пропадут при закрытии: вопрос перед закрытием */
  const [confirming, setConfirming] = useState<StagePart[] | null>(null)
  /** состояние сервера, с которого начата правка; фоновое перечитывание его не меняет */
  const [base, setBase] = useState<StageBase>(() => baseOf(stage, gate))
  /** сохранено запросами этого окна */
  const [saved, setSaved] = useState<StagePart[]>([])
  /** данные на сервере изменились после открытия окна: сохранение остановлено */
  const [stale, setStale] = useState(false)
  /** после «Обновить данные»: что на сервере расходится с введённым */
  const [clashes, setClashes] = useState<string[] | null>(null)
  const notice = useRef<HTMLDivElement>(null)
  const artifactList = useRef<HTMLDivElement>(null)
  const addGate = useRef<HTMLButtonElement>(null)
  /** строка артефакта с раскрытыми условиями */
  const [conditionsOf, setConditionsOf] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    control,
    setValue,
    setError,
    setFocus,
    getValues,
    reset,
    resetField,
    formState: { errors, isDirty },
  } = useForm<StageDraft>({ resolver: zodResolver(schema), defaultValues: base.draft })
  const { fields, append, remove } = useFieldArray({ control, name: 'artifacts' })
  // поля ввода у признака нет: без регистрации `resetField` его пропускает
  register('gate')
  const hasGate = useWatch({ control, name: 'gate' })
  const rows = useWatch({ control, name: 'artifacts' })

  const documents = useDictionaryOptions().artifacts
  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, enabled: Boolean(stage) })
  const conditions = useMemo(() => sortedConditions(model.conditions ?? []), [model.conditions])
  const processes = useMemo(
    () =>
      flatten(tree.data ?? [])
        .filter((p) => levelOf(p) > 0)
        .map(processChoice),
    [tree.data],
  )
  /** источник, которого нет в перечне, виден в поле, пока его не заменят */
  const sources = (value: string): ProcessChoice[] =>
    value === '' || !tree.data || processes.some((p) => p.value === value)
      ? processes
      : [{ value, label: `${value} — нет в перечне`, code: null, indent: 0 }, ...processes]

  /** Состояние сервера сейчас; null — этапа больше нет. */
  const fetchBase = async (id: number): Promise<StageBase | null> => {
    const fresh = await queryClient.fetchQuery({
      queryKey: PMK.model,
      queryFn: fetchProcessModel,
      staleTime: 0,
    })
    const current = fresh.stages?.find((s) => s.id === id)
    return current
      ? baseOf(
          current,
          fresh.gates?.find((g) => g.stage_id === id),
        )
      : null
  }
  /** Часть сохранена: снимок — из ответа сервера, её поля больше не «изменены». */
  const commit = (next: StageBase, part: StagePart) => {
    setBase(next)
    setSaved((parts) => [...parts.filter((p) => p !== part), part])
    const fields = {
      этап: ['name', 'description'],
      гейт: ['gate', 'code', 'gateName', 'decidedBy'],
      'артефакты гейта': ['artifacts'],
    } as const
    for (const field of fields[part]) resetField(field, { defaultValue: next.draft[field] })
  }
  const save = useMutation({
    mutationFn: async (v: StageDraft): Promise<'saved' | 'stopped'> => {
      setClashes(null)
      if (!stage) {
        await createStage(stageBody(v))
        return 'saved'
      }
      // чужая правка не затирается: до первой записи сервер сверяется со снимком
      const server = await fetchBase(stage.id)
      if (!server) return 'stopped'
      if (!sameBase(server, base)) {
        setStale(true)
        return 'stopped'
      }
      await saveAll(v, stage.id, base, lookup, commit)
      return 'saved'
    },
    onSuccess: async (result) => {
      if (result === 'stopped') return
      await invalidateProcessData(queryClient)
      toast.show(stage ? 'Этап сохранён' : 'Этап добавлен')
      onClose()
    },
    onError: async (error) => {
      const field = conflictField(error)
      if (field) setError(field, { type: 'server', message: error.message })
      await invalidateProcessData(queryClient)
    },
  })
  /** «Обновить данные»: нетронутые поля — с сервера, введённое остаётся с пояснением. */
  const refresh = useMutation({
    mutationFn: () => fetchBase((stage as Stage).id),
    onSuccess: (server) => {
      if (!server) return
      const next = rebase(getValues(), base.draft, server.draft, lookup)
      setBase(server)
      reset(server.draft)
      reset(next.draft, { keepDefaultValues: true })
      setConditionsOf(null)
      setSaved([])
      save.reset()
      setStale(false)
      setClashes(next.clashes)
    },
  })
  // сообщение — у кнопок, а окно может быть прокручено; «Обновить данные» после нажатия исчезает
  const noticeShown = gone || stale || clashes !== null
  useEffect(() => {
    if (noticeShown) notice.current?.focus()
  }, [noticeShown, stale, gone])

  /** откуда отправили: на время сохранения поля заблокированы и теряют фокус */
  const sentFrom = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (save.isPending || !sentFrom.current) return
    const field = conflictField(save.error)
    if (field) setFocus(field)
    else if (document.activeElement === document.body) sentFrom.current.focus()
    sentFrom.current = null
  }, [save.isPending, save.error, setFocus])

  const unsaved = () => unsavedParts(getValues(), base.draft)
  const requestClose = () => {
    const parts = unsaved()
    if (parts.length > 0) setConfirming(parts)
    else onClose()
  }
  /** гейта больше нет (удалён или не сохраняли): его поля — пустые, поля этапа не трогаем */
  const clearGate = () => {
    const blank = gateDraft(undefined)
    flushSync(() => {
      setDeleting(null)
      setBase((current) => ({ draft: { ...current.draft, ...blank }, gateId: null }))
      for (const key of Object.keys(blank) as (keyof typeof blank)[])
        resetField(key, { defaultValue: blank[key] })
    })
    addGate.current?.focus()
  }
  /** гейт снимка на сервере; нет — его удалили или заменили после открытия окна */
  const savedGate = gate?.id === base.gateId ? gate : undefined
  const failed = save.error && !gone ? unsaved() : []

  return (
    <>
      <Modal
        open
        wide={Boolean(stage)}
        title={stage ? `Этап ${stage.number}` : 'Новый этап'}
        onClose={requestClose}
        actions={
          <>
            {stage && !gone ? (
              <Button variant="text" disabled={save.isPending} onClick={() => setDeleting('stage')}>
                Удалить этап
              </Button>
            ) : null}
            <Button variant="text" onClick={requestClose}>
              Закрыть
            </Button>
            <Button type="submit" form={formId} disabled={save.isPending || !isDirty || gone}>
              {save.isPending ? 'Сохраняем…' : stage ? 'Сохранить' : 'Добавить'}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className={styles.form}
          aria-label={stage ? 'Правка этапа' : 'Новый этап'}
          noValidate
          onSubmit={(event) => {
            sentFrom.current = document.activeElement as HTMLElement | null
            void handleSubmit((v) => {
              if (!save.isPending && !gone) save.mutate(v)
            })(event)
          }}
        >
          {/* запрос в пути: ответ сервера обновляет поля и не должен затирать набираемое */}
          <fieldset className={styles.fields} disabled={save.isPending}>
            <Input
              label="Название этапа"
              autoComplete="off"
              maxLength={NAME_MAX}
              error={errors.name?.message}
              {...register('name')}
            />
            <TextArea
              label="Описание"
              rows={2}
              autoComplete="off"
              maxLength={DESCRIPTION_MAX}
              error={errors.description?.message}
              {...register('description')}
            />
            {stage ? (
              <section className={styles.section} aria-label="Гейт">
                <div className={styles.sectionHead}>
                  <h3 className={styles.sectionTitle}>Гейт</h3>
                  {hasGate ? (
                    <Button
                      variant="text"
                      onClick={() => {
                        if (base.gateId === null) clearGate()
                        else if (savedGate) setDeleting('gate')
                        else setStale(true)
                      }}
                    >
                      {base.gateId === null ? 'Не добавлять гейт' : 'Удалить гейт'}
                    </Button>
                  ) : (
                    <Button
                      ref={addGate}
                      variant="secondary"
                      onClick={() => {
                        flushSync(() => setValue('gate', true, { shouldDirty: true }))
                        setFocus('code')
                      }}
                    >
                      Добавить гейт
                    </Button>
                  )}
                </div>
                {hasGate ? (
                  <>
                    <div className={styles.gateFields}>
                      <Input
                        label="Код"
                        autoComplete="off"
                        maxLength={CODE_MAX}
                        placeholder="Например, G3"
                        error={errors.code?.message}
                        {...register('code')}
                      />
                      <Input
                        label="Название гейта"
                        autoComplete="off"
                        maxLength={NAME_MAX}
                        error={errors.gateName?.message}
                        {...register('gateName')}
                      />
                      <Input
                        label="Кто принимает решение"
                        autoComplete="off"
                        maxLength={DECIDED_MAX}
                        error={errors.decidedBy?.message}
                        {...register('decidedBy')}
                      />
                    </div>
                    <h4 className={styles.sectionTitle}>Артефакты гейта</h4>
                    <div ref={artifactList} className={styles.artifacts}>
                      {fields.length === 0 ? (
                        <p className={styles.muted}>
                          Артефактов нет. Добавьте документы, без которых решение не принимают.
                        </p>
                      ) : null}
                      {fields.map((row, i) => {
                        const ids = rows[i]?.conditions ?? row.conditions
                        const when = conditionsText(ids, lookup)
                        const open = conditionsOf === row.id
                        return (
                          <div
                            key={row.id}
                            role="group"
                            aria-label={`Артефакт ${i + 1}`}
                            className={styles.artifact}
                          >
                            <div className={styles.artifactRow}>
                              <Controller
                                control={control}
                                name={`artifacts.${i}.name`}
                                render={({ field, fieldState }) => (
                                  <DictionaryPicker
                                    ref={field.ref}
                                    label="Документ"
                                    value={field.value}
                                    onChange={field.onChange}
                                    onBlur={field.onBlur}
                                    options={documents}
                                    maxLength={ARTIFACT_MAX}
                                    error={fieldState.error?.message}
                                  />
                                )}
                              />
                              <Controller
                                control={control}
                                name={`artifacts.${i}.source`}
                                render={({ field }) => (
                                  <ProcessPicker
                                    ref={field.ref}
                                    label="Процесс-источник"
                                    options={sources(field.value)}
                                    value={field.value}
                                    onChange={field.onChange}
                                    onBlur={field.onBlur}
                                  />
                                )}
                              />
                              <Button
                                variant="text"
                                className={phone ? undefined : 'field-row-action'}
                                aria-label={`Убрать артефакт ${i + 1}`}
                                data-remove
                                onClick={() => {
                                  flushSync(() => remove(i))
                                  focusAfterRemove(artifactList.current, i)
                                }}
                              >
                                Убрать
                              </Button>
                            </div>
                            <div className={styles.artifactConditions}>
                              <span>{when ? `Обязателен при: ${when}` : 'Обязателен всегда'}</span>
                              <button
                                type="button"
                                className={styles.linkButton}
                                aria-expanded={open}
                                aria-label={`${open ? 'Свернуть' : 'Изменить'} условия: артефакт ${i + 1}`}
                                onClick={() => setConditionsOf(open ? null : row.id)}
                              >
                                {open ? 'Свернуть условия' : 'Изменить условия'}
                              </button>
                            </div>
                            {open ? (
                              <Controller
                                control={control}
                                name={`artifacts.${i}.conditions`}
                                render={({ field }) => (
                                  <ConditionsField
                                    label="Обязателен при"
                                    hint="Отметьте значения, при которых артефакт обязателен; ничего не отмечено — обязателен всегда."
                                    conditions={conditions}
                                    value={field.value}
                                    onChange={field.onChange}
                                  />
                                )}
                              />
                            ) : null}
                          </div>
                        )
                      })}
                      {errors.artifacts?.root?.message ? (
                        <p role="alert" className={styles.error}>
                          {errors.artifacts.root.message}
                        </p>
                      ) : null}
                      <div className={styles.actions}>
                        <Button
                          variant="secondary"
                          data-add
                          disabled={fields.length >= ARTIFACTS_MAX}
                          onClick={() => append({ name: '', source: '', conditions: [] })}
                        >
                          Добавить артефакт
                        </Button>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className={styles.muted}>
                    Гейта нет. Гейт — решение, без которого проект не переходит на следующий этап.
                  </p>
                )}
              </section>
            ) : (
              <p className={styles.muted}>
                Этап встанет последним. Гейт добавляют после создания — в окне этапа.
              </p>
            )}
          </fieldset>
          {save.error && !gone && !stale && clashes === null ? (
            <div role="alert" className={styles.error}>
              {conflictField(save.error) ? null : <p>{errorText(save.error)}</p>}
              {saved.length > 0 && failed.length > 0 ? (
                <p>
                  Сохранено: {saved.filter((p) => !failed.includes(p)).join(', ') || 'ничего'}. Не
                  сохранено: {failed.join(', ')}. «Сохранить» отправит только остаток.
                </p>
              ) : null}
            </div>
          ) : null}
          {noticeShown ? (
            <div ref={notice} role="alert" tabIndex={-1} className={styles.notice}>
              {gone ? (
                <p>
                  Этап удалён, пока окно было открыто. Сохранить изменения нельзя: скопируйте нужное
                  и закройте окно.
                </p>
              ) : stale ? (
                <>
                  <p>
                    Пока окно было открыто, этап, гейт или артефакты изменил кто-то ещё. Ваши
                    изменения не записаны. Обновите данные: введённое вами останется в полях.
                  </p>
                  <Button
                    variant="secondary"
                    disabled={refresh.isPending}
                    onClick={() => refresh.mutate()}
                  >
                    {refresh.isPending ? 'Обновляем…' : 'Обновить данные'}
                  </Button>
                  {refresh.error ? <p>{errorText(refresh.error)}</p> : null}
                </>
              ) : clashes && clashes.length > 0 ? (
                <>
                  <p>
                    Данные обновлены, введённое вами осталось. «Сохранить» заменит им то, что сейчас
                    на сервере:
                  </p>
                  <ul className={styles.valueList}>
                    {clashes.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>Данные обновлены. Проверьте поля и сохраните изменения, если они нужны.</p>
              )}
            </div>
          ) : null}
        </form>
      </Modal>
      {deleting === 'stage' && stage && !gone ? (
        <DeleteStageModal
          stage={stage}
          onClose={() => setDeleting(null)}
          onDeleted={onDeleted ?? onClose}
        />
      ) : null}
      {deleting === 'gate' && savedGate ? (
        <DeleteGateModal
          gate={savedGate}
          onClose={() => setDeleting(null)}
          onDeleted={clearGate}
          onMissing={() => {
            setDeleting(null)
            setStale(true)
          }}
        />
      ) : null}
      <ConfirmDiscard
        open={confirming !== null}
        text={`${
          saved.some((p) => !confirming?.includes(p))
            ? `Уже сохранено: ${saved.filter((p) => !confirming?.includes(p)).join(', ')}. `
            : ''
        }Не сохранено и будет потеряно: ${confirming?.join(', ') ?? ''}.`}
        onStay={() => setConfirming(null)}
        onDiscard={onClose}
      />
    </>
  )
}

/* ---------- удаление ---------- */

/**
 * Удаление этапа: сводка затронутого — от сервера, перед каждым подтверждением свежая. Этап стал
 * использоваться после открытия окна (409) — числа перечитываются, подтверждают снова.
 */
function DeleteStageModal({
  stage,
  onClose,
  onDeleted,
}: {
  stage: Stage
  onClose: () => void
  onDeleted: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const impact = useQuery({
    queryKey: PMK.stageImpact(stage.id),
    queryFn: () => fetchStageImpact(stage.id),
    gcTime: 0,
    staleTime: 0,
  })
  const counts = impact.data
  const used = counts !== undefined && counts.processes + counts.gates > 0
  const remove = useMutation({
    mutationFn: () => deleteStage(stage.id, used),
    onSuccess: async () => {
      toast.show('Этап удалён')
      onDeleted()
      await invalidateProcessData(queryClient, PMK.stageImpact(stage.id))
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return
      if (error.status === 409) return impact.refetch()
      // этап уже удалён: перечитанный список скажет об этом в окне этапа
      if (error.status === 404) return invalidateProcessData(queryClient, PMK.stageImpact(stage.id))
    },
  })
  return (
    <Modal
      open
      title="Удалить этап?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!counts || impact.isFetching || remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <div className={styles.deleteText}>
        <p className={styles.stageName}>
          {stage.number}. {stage.name}
        </p>
        {counts ? (
          used ? (
            <>
              <p>
                Будет затронуто: процессов — {counts.processes}, гейтов — {counts.gates}, артефактов
                гейта — {counts.artifacts}.
              </p>
              {counts.processes > 0 ? (
                <p>
                  Процессы, которые идут только на этом этапе, останутся без него; у остальных
                  интервал станет короче.
                </p>
              ) : null}
              {counts.gates > 0 ? <p>Гейт этапа удалится вместе с артефактами.</p> : null}
            </>
          ) : (
            <p className={styles.muted}>Этап не используется.</p>
          )
        ) : impact.error ? (
          <p role="alert" className={styles.error}>
            {errorText(impact.error)}
          </p>
        ) : (
          <p className={styles.muted}>Считаем, что будет затронуто…</p>
        )}
        <p className={styles.muted}>Номера следующих этапов уменьшатся на один.</p>
        {remove.error ? (
          <p role="alert" className={styles.error}>
            {errorText(remove.error)}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}

function DeleteGateModal({
  gate,
  onClose,
  onDeleted,
  onMissing,
}: {
  gate: Gate
  onClose: () => void
  onDeleted: () => void
  /** гейт уже удалён кем-то ещё */
  onMissing: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const count = gate.artifacts.length
  const remove = useMutation({
    mutationFn: () => deleteGate(gate.id, count > 0),
    onSuccess: async () => {
      toast.show('Гейт удалён')
      onDeleted()
      await invalidateProcessData(queryClient)
    },
    // артефакты появились после открытия окна — модель перечитывается, подтверждают снова
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) onMissing()
      return invalidateProcessData(queryClient)
    },
  })
  return (
    <Modal
      open
      title="Удалить гейт?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <div className={styles.deleteText}>
        <p className={styles.stageName}>
          {gate.code} · {gate.name}
        </p>
        {count > 0 ? (
          <p>
            Вместе с гейтом удалятся его артефакты: {count}. Записи в справочнике документов
            останутся.
          </p>
        ) : (
          <p className={styles.muted}>Артефактов у гейта нет.</p>
        )}
        {remove.error ? (
          <p role="alert" className={styles.error}>
            {errorText(remove.error)}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
