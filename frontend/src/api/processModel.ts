import { apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import type { components } from './schema'

/**
 * Процессная модель (спринт 35, ADR-25): связи процессов — входы и выходы. Одна запись на
 * передачу: источник → получатель и название выхода. Названия, примечания и внешние стороны —
 * свободные тексты (могут содержать ФИО): ответы `no-store`, значения не кладутся в адрес
 * страницы, localStorage и консоль.
 */

type S = components['schemas']

/**
 * Связь: сторона — номер процесса, внешняя сторона текстом или пусто; `*_missing` — номер
 * указан, но такого процесса в перечне нет («разрыв»).
 */
export type Flow = S['FlowOut']
/**
 * Новая связь: только заполненные поля (у признака запуска и условий в схеме есть умолчание).
 */
export type FlowCreate = Omit<S['FlowCreate'], 'is_trigger' | 'condition_value_ids'> &
  Partial<Pick<S['FlowCreate'], 'is_trigger' | 'condition_value_ids'>>
/** Правка: только изменённые поля; конец, которого нет в теле, сервер не перепроверяет. */
export type FlowPatch = S['FlowPatch']
export type ProcessModel = S['ProcessModelOut']
/** Вход, запускающий процесс (`ProcessOut.trigger_input`). */
export type TriggerInput = S['ProcessTriggerInput']
/** Блок «Входы и выходы» отчёта загрузки карты: номера и коды, без названий связей. */
export type FlowsReport = S['ProcessFlowsReport']

/**
 * Выходы процесса (спринт 43, ADR-33): справочник выходов у процесса; передача выхода — связь с
 * `output_id`. Выход без передач — «не используется». Название — свободный текст (может
 * содержать ФИО): не в адрес страницы, localStorage и консоль.
 */
export type Output = S['OutputOut']
/** Новый выход: `targets` — процессы-получатели (связь создаётся), `external` — внешние. */
export type OutputCreate = Pick<S['OutputCreate'], 'process_number' | 'name'> &
  Partial<Pick<S['OutputCreate'], 'targets' | 'external'>>
/** Набор связи последователя в распределении выходов: `output_ids` — весь новый набор пары. */
export type DistributionLink = S['DistributionLink']

/**
 * Контрольные точки (спринт 38, ADR-28): справочник контура и привязки к процессам. Название,
 * описание и примечание привязки — свободные тексты (могут содержать ФИО): в адрес страницы —
 * только id точки, в localStorage и консоль — ничего.
 */
export type ControlPoint = S['ControlPointOut']
export type ControlPointKind = ControlPoint['kind']
export type ControlPointIn = S['ControlPointIn']
export type ControlPointPatch = S['ControlPointPatch']
/** Привязка точки к процессу; `responsible_key` = null — отвечает владелец процесса. */
export type ProcessPoint = S['ProcessPointOut']
export type ProcessPointIn = S['ProcessPointIn']
/** Блок «Контрольные точки» отчёта загрузки карты: номера, id и коды, без названий. */
export type ControlPointsReport = S['ProcessControlPointsReport']

/**
 * Условия и сценарии (спринт 39, ADR-29): справочник условий контура со значениями, условия
 * процессов (`value_ids`) и связей (`condition_value_ids`), сохранённые сценарии — одно значение
 * на условие. Названия и описания — свободные тексты: в адрес страницы — только id, в
 * localStorage и консоль — ничего.
 */
export type Condition = S['ConditionOut']
export type ConditionValue = S['ConditionValueOut']
export type ConditionIn = S['ConditionIn']
export type ConditionPatch = S['ConditionPatch']
/** Где используются значения: процессов, связей, сценариев. */
export type ConditionImpact = S['ConditionImpactOut']
/** Условия процесса; `process_missing` — процесса с таким номером нет в перечне («разрыв»). */
export type ProcessConditions = S['ProcessConditionsOut']
export type Scenario = S['ScenarioOut']
export type ScenarioIn = S['ScenarioIn']
export type ScenarioPatch = S['ScenarioPatch']
/** Блок «Условия» отчёта загрузки карты: номера строк, коды и счётчики, без названий. */
export type ConditionsReport = S['ProcessConditionsReport']

/*
 * Справочники «Документы и информация» и «Внешние стороны» (спринт 45, ADR-35): названия и описания —
 * свободные тексты (могут содержать ФИО), в адрес страницы и консоль не попадают. Выходы и связи
 * в запросах по-прежнему передают тексты — запись по названию находит сервер.
 */
export type Artifact = S['ArtifactOut']
export type ArtifactKind = NonNullable<Artifact['kind']>
export type ArtifactIn = S['ArtifactIn']
export type ArtifactPatch = S['ArtifactPatch']
export type Party = S['PartyOut']
export type PartyIn = S['PartyIn']
export type PartyPatch = S['PartyPatch']
/** Сводка объединения и предпросмотра: затронуто процессов, склеено выходов и передач. */
export type MergeSummary = S['MergeOut']
export type DictionaryKind = 'artifacts' | 'parties' | 'points' | 'conditions'
export type DictionaryImportResult = S['DictionaryImportOut']

/** Лист книги справочника — он же имя скачиваемого шаблона. */
export const DICTIONARY_SHEETS: Record<DictionaryKind, string> = {
  artifacts: 'Документы и информация',
  parties: 'Внешние стороны',
  points: 'Контрольные точки',
  conditions: 'Условия',
}

export const PMK = {
  /** Связи контура */
  get model() {
    return scoped('process-model')
  },
  /** Сводка влияния перед удалением условия */
  conditionImpact(id: number) {
    return scoped('process-model', 'condition-impact', id)
  },
}

export const fetchProcessModel = () => apiFetch<ProcessModel>('/process-model')
/** Новая связь (admin и пользователь): 409 — такая связь уже есть, 422 — недопустимый конец. */
export const createFlow = (body: FlowCreate) =>
  apiFetch<Flow>('/process-model/flows', { method: 'POST', body })
export const patchFlow = (id: number, body: FlowPatch) =>
  apiFetch<Flow>(`/process-model/flows/${id}`, { method: 'PATCH', body })
export const deleteFlow = (id: number) =>
  apiFetch<void>(`/process-model/flows/${id}`, { method: 'DELETE' })

/*
 * Выходы и наборы связей (спринт 43, ADR-33): после записи вызывающий перечитывает данные
 * `invalidateProcessData` — процессная модель (`PMK.model`), карточки и триггеры процессов.
 */

/** Новый выход (admin и пользователь): 409 — такой выход у процесса уже есть, 422 — пусто, пределы, конец. */
export const createOutput = (body: OutputCreate) =>
  apiFetch<Output>('/process-model/outputs', { method: 'POST', body })
/** Переименование выхода вместе с названием его передач: 409 — название занято у процесса. */
export const renameOutput = (id: number, name: string) =>
  apiFetch<Output>(`/process-model/outputs/${id}`, { method: 'PATCH', body: { name } })
/** Удаление выхода с его передачами; связь процессов без передач остаётся «без названия». */
export const deleteOutput = (id: number) =>
  apiFetch<void>(`/process-model/outputs/${id}`, { method: 'DELETE' })

const linkPath = (source: string, target: string) =>
  `/process-model/links/${encodeURIComponent(source)}/${encodeURIComponent(target)}`

/**
 * Набор связи source → target: передачи пары сводятся к выходам набора (пустой — связь без
 * названия); нет связи — создаётся. 422 — конец связи или выход не процесса-источника.
 */
export const setLink = (source: string, target: string, outputIds: number[]) =>
  apiFetch<Flow[]>(linkPath(source, target), { method: 'PUT', body: { output_ids: outputIds } })
/** Удаление связи со всеми передачами; выходы остаются у источника. */
export const deleteLink = (source: string, target: string) =>
  apiFetch<void>(linkPath(source, target), { method: 'DELETE' })
/** Распределение выходов процесса одним запросом: меняются только связи с перечисленными `target`. */
export const setDistribution = (number: string, links: DistributionLink[]) =>
  apiFetch<Flow[]>(`/process-model/processes/${encodeURIComponent(number)}/distribution`, {
    method: 'PUT',
    body: { links },
  })

/** Новая запись справочника (admin и пользователь): 409 — такая запись уже есть. */
export const createArtifact = (body: ArtifactIn) =>
  apiFetch<Artifact>('/process-model/artifacts', { method: 'POST', body })
/** Правка: новое название меняет копии в выходах и передачах; 409 — название занято. */
export const patchArtifact = (id: number, body: ArtifactPatch) =>
  apiFetch<Artifact>(`/process-model/artifacts/${id}`, { method: 'PATCH', body })
/** Удаление неиспользуемой записи: 409 — «Используется: процессов N, связей M». */
export const deleteArtifact = (id: number) =>
  apiFetch<void>(`/process-model/artifacts/${id}`, { method: 'DELETE' })
/** Объединение записи в `intoId`; `dryRun` — только сводка, ничего не меняется. */
export const mergeArtifact = (id: number, intoId: number, dryRun: boolean) =>
  apiFetch<MergeSummary>(`/process-model/artifacts/${id}/merge?dry_run=${dryRun}`, {
    method: 'POST',
    body: { into_id: intoId },
  })

/** Новая внешняя сторона (admin и пользователь): 409 — такая запись уже есть. */
export const createParty = (body: PartyIn) =>
  apiFetch<Party>('/process-model/parties', { method: 'POST', body })
export const patchParty = (id: number, body: PartyPatch) =>
  apiFetch<Party>(`/process-model/parties/${id}`, { method: 'PATCH', body })
export const deleteParty = (id: number) =>
  apiFetch<void>(`/process-model/parties/${id}`, { method: 'DELETE' })
export const mergeParty = (id: number, intoId: number, dryRun: boolean) =>
  apiFetch<MergeSummary>(`/process-model/parties/${id}/merge?dry_run=${dryRun}`, {
    method: 'POST',
    body: { into_id: intoId },
  })

/** Новая точка справочника (admin и пользователь): 409 — такое название уже есть. */
export const createControlPoint = (body: ControlPointIn) =>
  apiFetch<ControlPoint>('/process-model/control-points', { method: 'POST', body })
/** Правка точки: только изменённые поля. */
export const patchControlPoint = (id: number, body: ControlPointPatch) =>
  apiFetch<ControlPoint>(`/process-model/control-points/${id}`, { method: 'PATCH', body })
/**
 * Удаление точки. Точка привязана к процессам и нет `confirm` — 409 (`ApiError.uses` — число
 * привязок); с `confirm` привязки удаляются вместе с точкой.
 */
export const deleteControlPoint = (id: number, confirm = false) =>
  apiFetch<void>(`/process-model/control-points/${id}${confirm ? '?confirm=true' : ''}`, {
    method: 'DELETE',
  })
/** Точки процесса по порядку заменяют текущие (не больше 50). */
export const putProcessPoints = (number: string, items: ProcessPointIn[]) =>
  apiFetch<ProcessPoint[]>(
    `/process-model/processes/${encodeURIComponent(number)}/control-points`,
    {
      method: 'PUT',
      body: { items },
    },
  )

/** Новое условие со значениями (admin и пользователь): 409 — такое условие уже есть. */
export const createCondition = (body: ConditionIn) =>
  apiFetch<Condition>('/process-model/conditions', { method: 'POST', body })
/** Правка условия: только изменённые поля. */
export const patchCondition = (id: number, body: ConditionPatch) =>
  apiFetch<Condition>(`/process-model/conditions/${id}`, { method: 'PATCH', body })
/** Процессов, связей и сценариев со значениями условия — перед удалением. */
export const fetchConditionImpact = (id: number) =>
  apiFetch<ConditionImpact>(`/process-model/conditions/${id}/impact`)
/**
 * Удаление условия. Значения используются и нет `confirm` — 409 (`ApiError.counts`); с `confirm`
 * условия процессов, связей и значения сценариев удаляются вместе с ним.
 */
export const deleteCondition = (id: number, confirm = false) =>
  apiFetch<void>(`/process-model/conditions/${id}${confirm ? '?confirm=true' : ''}`, {
    method: 'DELETE',
  })
/** Новое значение условия: 409 — такое значение уже есть, 422 — больше 50 значений. */
export const addConditionValue = (conditionId: number, name: string) =>
  apiFetch<ConditionValue>(`/process-model/conditions/${conditionId}/values`, {
    method: 'POST',
    body: { name },
  })
export const renameConditionValue = (id: number, name: string) =>
  apiFetch<ConditionValue>(`/process-model/condition-values/${id}`, {
    method: 'PATCH',
    body: { name },
  })
/** Удаление значения: используется или последнее у условия — 409 с текстом сервера. */
export const deleteConditionValue = (id: number) =>
  apiFetch<void>(`/process-model/condition-values/${id}`, { method: 'DELETE' })
/** Условия процесса заменяют текущие; пустой список — действует всегда. */
export const putProcessConditions = (number: string, valueIds: number[]) =>
  apiFetch<ProcessConditions>(`/process-model/processes/${encodeURIComponent(number)}/conditions`, {
    method: 'PUT',
    body: { value_ids: valueIds },
  })

/** Новый сценарий (admin и пользователь): 409 — такой сценарий уже есть. */
export const createScenario = (body: ScenarioIn) =>
  apiFetch<Scenario>('/process-model/scenarios', { method: 'POST', body })
/** Правка сценария: только переданные поля; `values` заменяют выбор целиком. */
export const patchScenario = (id: number, body: ScenarioPatch) =>
  apiFetch<Scenario>(`/process-model/scenarios/${id}`, { method: 'PATCH', body })
export const deleteScenario = (id: number) =>
  apiFetch<void>(`/process-model/scenarios/${id}`, { method: 'DELETE' })

/** Шаблон справочника (все роли): лист со столбцами и текущими записями. */
export const downloadDictionaryTemplate = (kind: DictionaryKind) =>
  downloadFile(
    `/process-model/dictionaries/${kind}/template.xlsx`,
    `${DICTIONARY_SHEETS[kind]}.xlsx`,
  )

/**
 * Загрузка справочника из Excel (admin и пользователь): `dryRun` — только сводка и ошибки строк
 * (номера и коды, без значений ячеек); применение с ошибками строк — 422.
 */
export const importDictionary = (
  kind: DictionaryKind,
  file: File,
  dryRun: boolean,
  onProgress: (fraction: number) => void = () => {},
) =>
  uploadMultipart<DictionaryImportResult>(
    `/process-model/dictionaries/${kind}/import${dryRun ? '?dry_run=true' : ''}`,
    file,
    onProgress,
  )
