import type { ProcessNode } from '../../api/processes'
import { displayCode } from '../processes/model'
import type { GateState } from './gates'
import { outputRows, type ModelNode } from './graph'
import { ownerRelation } from './highlight'
import { rolesText, type ModelRole } from './structure'

/**
 * Строка пояснения над сеткой «Этапы и гейты» (спринт 59, ADR-47): словами то, что показывают яркие
 * карточки и линии; её же читает экранный диктор. Только коды и числа — без названий и ФИО.
 */

/** Выбранный процесс; `placed` — процессы с карточками в сетке, null — линий на экране нет. */
export function processNote(
  node: Pick<ModelNode, 'process' | 'inputs' | 'outgoing' | 'outputs'>,
  index: ReadonlyMap<string, ProcessNode>,
  placed: ReadonlySet<string> | null,
  /** разрез «По структуре»: есть ли у процесса исполнитель; null — строки-владельцы */
  executor: boolean | null = null,
): string {
  const links = [...node.inputs, ...node.outgoing]
  const other = links.map(({ counterpart }) =>
    counterpart.kind === 'process' ? index.get(counterpart.number) : undefined,
  )
  const transfers = other.filter((p) => p && ownerRelation(node.process, p) === 'transfer').length
  const outputs = outputRows(node).length
  const recipients = node.outgoing.length
  const unplaced = placed !== null && !placed.has(node.process.number)
  const hidden = placed && !unplaced ? other.filter((p) => !p || !placed.has(p.number)).length : 0
  return [
    `Выбран процесс ${displayCode(node.process)}: входов ${node.inputs.length}, выходов ${outputs}`,
    recipients !== outputs ? ` (получателей ${recipients})` : '',
    links.length > 0 ? `, передач другому владельцу ${transfers}` : '',
    unplaced ? '. У процесса не указаны этапы, линий на сетке нет' : '',
    executor !== null && placed && !unplaced && links.length > hidden
      ? executor
        ? '. Линии — между исполнителями'
        : '. Исполнитель не указан: линии — от строки «Без исполнителя»'
      : '',
    hidden > 0 ? `. Без линии: ${hidden} — вторая сторона внешняя или без этапа` : '',
  ].join('')
}

/** Выбранная должность разреза «По структуре» (спринт 60): без названия и ФИО. */
export function positionNote(roles: Iterable<ModelRole>, gates: readonly string[]): string {
  return [
    `Выбрана должность: ${rolesText(roles, ', ') || 'ролей в процессах нет'}`,
    gates.length > 0 ? `. Влияет на гейты: ${gates.join(', ')}` : '',
  ].join('')
}

/** Выбранный процесс матрицы RACI (спринт 61): роли всех его должностей — по старшей у каждой. */
export function raciNote(
  code: string,
  roles: Iterable<ModelRole>,
  shown: boolean,
  /** действует, но скрыт: у участников нет роли или процесс идёт на других этапах */
  hidden: 'participants' | 'stage' | null,
): string {
  return [
    `Выбран процесс ${code}: ${rolesText(roles, ', ') || 'ролей нет'}`,
    shown ? '' : '. В выбранном сценарии не действует, в матрице его нет',
    hidden === 'participants' ? '. У выбранных участников роли в нём нет, в матрице он скрыт' : '',
    hidden === 'stage' ? '. На выбранном этапе его нет' : '',
  ].join('')
}

/** Выбранный гейт. */
export function gateNote(code: string, state: GateState): string {
  const stopped = state.required.filter((item) => item.stopped).length
  return [
    `Выбран гейт ${code}: обязательных артефактов ${state.required.length}, процессов-источников ${state.sources.size}, владельцев ${state.owners.length}`,
    state.skipped.length > 0 ? `. Не требуются в этом сценарии: ${state.skipped.length}` : '',
    stopped > 0 ? `. Нужны, но источник не действует: ${stopped}` : '',
  ].join('')
}
