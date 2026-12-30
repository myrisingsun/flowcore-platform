import type {
  ControlPoint,
  Flow,
  Gate,
  Output,
  OwnerMissing,
  ProcessPoint,
  ProcessRoles,
  ProcessStages,
  Stage,
} from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { displayCode, flowNameText } from '../processes/model'
import { ROLE_LABELS } from '../processes/roles'
import { buildModelGraph, compareNumbers, outputItems } from './graph'
import { spansOf, stageLookup } from './stages'

/**
 * «Проверка модели» (спринт 40, ADR-30): пробелы процессной модели по текущим данным контура —
 * перечню, связям, выходам процессов и привязкам контрольных точек (`GET /processes/tree`,
 * `GET /process-model`). Без учёта сценария и подсветки. Чистая функция на клиенте; тексты строк
 * (названия процессов, связей, выходов и точек) — те же, что уже видны в разделе: в адрес
 * страницы, хранилища браузера и консоль не попадают.
 *
 * Замечания:
 * - `unused-output` — неиспользуемый выход (спринт 43, ADR-33): у выхода из справочника нет ни
 *   одной передачи — ни процессу, ни внешней стороне; одна строка на выход. Строка ведёт к процессу
 *   и открывает его карточку на вкладке «Входы и выходы» (`tab`); выход удалённого процесса —
 *   строка без перехода;
 * - `no-source` — вход без источника: получатель — процесс, источник не указан;
 * - `isolated` — процесс без связей ни у него, ни у подпроцессов: строка — самый верхний такой
 *   процесс ветки (уровень 2 и глубже; подпроцессы отдельно не перечисляются);
 * - `no-owner` — процесс уровня 2 и глубже без должности владельца и без текста поля «Владелец»;
 * - `broken` — «разрыв»: связь или привязка точки у процесса, которого нет в перечне (без перехода);
 * - `no-stage` — процесс уровня 2 и глубже без этапов (спринт 56, ADR-45): строка открывает карточку
 *   на «Этапах и ролях». Пока в справочнике нет ни одного этапа, контур этапами не пользуется — не проверяется;
 * - `no-gate-source` — артефакт гейта без процесса-источника или с источником не из перечня: ссылка
 *   на этап гейта в справочнике;
 * - `late-source` — самый ранний интервал источника начинается позже этапа гейта: туда же. Источник
 *   без этапов уже назван в `no-stage`;
 * - `back-stage` — связь ведёт на более ранний этап: все интервалы получателя заканчиваются раньше,
 *   чем начинается самый ранний интервал источника (поздний повтор получателя снимает замечание);
 *   строка открывает «Этапы и роли» источника.
 * - `no-executor` — процесс уровня 2 и глубже без роли «исполняет» (спринт 57, ADR-46); владелец
 *   исполнителем не считается. Строка открывает «Этапы и роли»;
 * - `role-missing` — должности роли нет в текущей оргструктуре: одна строка на роль, туда же;
 * - `owner-missing` — владельца нет в текущей оргструктуре или он записан текстом без должности
 *   (типы тоже): строка открывает «Основное».
 * Гейт и интервал с этапом не из `stages` (одновременная правка) пропускаются.
 *
 * Сведения (по узлам схемы «по связям», спринт 42, ADR-31: процесс любого уровня — свой узел,
 * концы связей к предкам не поднимаются):
 * - `back-edge` — обратная связь: стрелка схемы, которую ранжирование раскладки считает обратной
 *   (`ModelEdge.back`, шаг 1 `rankGraph`), одной строкой на стрелку — у процесса-источника;
 * - `cycle` — замкнутый путь по связям: компонента сильной связности узлов схемы из двух узлов и
 *   больше — одной строкой с кодами узлов.
 *
 * Строка с процессом ведёт к его узлу схемы или к строке списка «Не связаны».
 */

export type CheckKind =
  | 'unused-output'
  | 'no-source'
  | 'isolated'
  | 'no-owner'
  | 'broken'
  | 'no-stage'
  | 'no-gate-source'
  | 'late-source'
  | 'back-stage'
  | 'no-executor'
  | 'role-missing'
  | 'owner-missing'
  | 'back-edge'
  | 'cycle'

export const CHECK_LABELS: Record<CheckKind, string> = {
  'unused-output': 'Неиспользуемые выходы',
  'no-source': 'Вход без источника',
  isolated: 'Процесс без связей',
  'no-owner': 'Процесс без владельца',
  broken: 'Разрыв',
  'no-stage': 'Процесс без этапа',
  'no-gate-source': 'Артефакт гейта без источника',
  'late-source': 'Источник начинается позже гейта',
  'back-stage': 'Связь ведёт на более ранний этап',
  'no-executor': 'Процесс без исполнителя',
  'role-missing': 'Должности роли нет в оргструктуре',
  'owner-missing': 'Владельца нет в оргструктуре',
  'back-edge': 'Обратная связь',
  cycle: 'Цикл',
}

export const WARNING_KINDS: readonly CheckKind[] = [
  'unused-output',
  'no-source',
  'isolated',
  'no-owner',
  'broken',
  'no-stage',
  'no-gate-source',
  'late-source',
  'back-stage',
  'no-executor',
  'role-missing',
  'owner-missing',
]
export const INFO_KINDS: readonly CheckKind[] = ['back-edge', 'cycle']

export interface CheckItem {
  kind: CheckKind
  /** ключ строки, уникальный в проверке */
  key: string
  /** процесс, к которому ведёт строка; null — без перехода («разрыв») */
  number: string | null
  /** код процесса (или номера удалённых процессов) */
  code: string
  /** название процесса; null — процесса нет в перечне */
  title: string | null
  /** суть замечания */
  text: string
  /** вкладка карточки процесса, которую строка открывает вместе с переходом; нет — карточка не открывается */
  tab?: 'main' | 'stages' | 'flows'
  /** id этапа гейта: строка — ссылка на этап в справочнике «Этапы и гейты» */
  stage?: number
}

export interface CheckGroup {
  kind: CheckKind
  label: string
  items: CheckItem[]
}

export interface ModelChecks {
  /** непустые группы замечаний в порядке `WARNING_KINDS` */
  warnings: CheckGroup[]
  /** непустые группы сведений в порядке `INFO_KINDS` */
  info: CheckGroup[]
  total: number
}

/** Строк во всех группах; у замечаний — число ссылки «Проверка модели · N» (спринт 62). */
export const countOf = (groups: readonly CheckGroup[]) =>
  groups.reduce((sum, group) => sum + group.items.length, 0)

export interface ChecksInput {
  tree: readonly ProcessNode[]
  flows: readonly Flow[]
  /** выходы процессов (спринт 43) */
  outputs: readonly Output[]
  points: readonly ControlPoint[]
  links: readonly ProcessPoint[]
  /** этапы, гейты с артефактами и этапы процессов (спринт 56) */
  stages?: readonly Stage[]
  gates?: readonly Gate[]
  processStages?: readonly ProcessStages[]
  /** роли процессов и процессы с ненайденным владельцем (спринт 57); ролей нет — не проверяются */
  processRoles?: readonly ProcessRoles[]
  ownersMissing?: readonly OwnerMissing[]
}

/** Кодов в строке цикла; остальные — «и ещё N». */
const CYCLE_CODES = 8

const flatten = (nodes: readonly ProcessNode[]): ProcessNode[] =>
  nodes.flatMap((p) => [p, ...flatten(p.children)])

const depthOf = (number: string) => number.split('.').length

/** Номер и все его предки по началу номера: «2.1.5» → «2.1.5», «2.1», «2». */
const prefixes = (number: string): string[] => {
  const parts = number.split('.')
  return parts.map((_, i) => parts.slice(0, i + 1).join('.'))
}

/** Компоненты сильной связности (Тарьян, без рекурсии): вершины в порядке обхода. */
function components(nodes: readonly string[], next: ReadonlyMap<string, string[]>): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const out: string[][] = []
  let counter = 0
  for (const root of nodes) {
    if (index.has(root)) continue
    const work: Array<{ v: string; i: number }> = [{ v: root, i: 0 }]
    index.set(root, counter)
    low.set(root, counter)
    counter += 1
    stack.push(root)
    onStack.add(root)
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const targets = next.get(frame.v) ?? []
      if (frame.i < targets.length) {
        const w = targets[frame.i]
        frame.i += 1
        if (!index.has(w)) {
          index.set(w, counter)
          low.set(w, counter)
          counter += 1
          stack.push(w)
          onStack.add(w)
          work.push({ v: w, i: 0 })
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v) ?? 0, index.get(w) ?? 0))
        }
        continue
      }
      work.pop()
      const parent = work[work.length - 1]
      if (parent) low.set(parent.v, Math.min(low.get(parent.v) ?? 0, low.get(frame.v) ?? 0))
      if (low.get(frame.v) === index.get(frame.v)) {
        const component: string[] = []
        let w: string | undefined
        do {
          w = stack.pop()
          if (w === undefined) break
          onStack.delete(w)
          component.push(w)
        } while (w !== frame.v)
        out.push(component)
      }
    }
  }
  return out
}

/**
 * Процессы уровня 2 и глубже без роли «исполняет» (ADR-46): владелец исполнителем не считается. Общая
 * с нижней строкой сетки «По структуре».
 */
export function withoutExecutor(
  processes: readonly ProcessNode[],
  processRoles: readonly ProcessRoles[],
): ProcessNode[] {
  const executed = new Set(
    processRoles
      .filter((row) => !row.process_missing && row.roles.some((r) => r.role === 'executor'))
      .map((row) => row.process_number),
  )
  return processes.filter((p) => depthOf(p.number) >= 2 && !executed.has(p.number))
}

export function modelChecks({
  tree,
  flows,
  outputs,
  points,
  links,
  stages = [],
  gates = [],
  processStages = [],
  processRoles,
  ownersMissing = [],
}: ChecksInput): ModelChecks {
  const all = flatten(tree)
  const index = new Map(all.map((p) => [p.number, p]))
  const items: CheckItem[] = []
  const code = (number: string) => {
    const p = index.get(number)
    return p ? displayCode(p) : number
  }
  const about = (number: string) => ({
    number,
    code: code(number),
    title: index.get(number)?.name ?? null,
  })
  const bySort = [...flows].sort((a, b) => a.sort - b.sort || a.id - b.id)
  const isProcess = (number: string | null, missing: boolean): number is string =>
    number !== null && !missing && index.has(number)
  const blank = (number: string | null, text: string | null) => !number && !text?.trim()

  // неиспользуемые выходы: у выхода нет ни одной передачи (получатель любой), по номеру и порядку
  const byProcess = [...outputItems(outputs, flows)].sort((a, b) => compareNumbers(a[0], b[0]))
  for (const [number, list] of byProcess)
    for (const o of list) {
      if (o.used) continue
      items.push(
        index.has(number)
          ? {
              kind: 'unused-output',
              key: `unused-output:${o.id}`,
              ...about(number),
              text: `Выход «${o.name}» — не используется`,
              tab: 'flows',
            }
          : {
              kind: 'unused-output',
              key: `unused-output:${o.id}`,
              number: null,
              code: number,
              title: null,
              text: `Выход «${o.name}» у удалённого процесса ${number}`,
            },
      )
    }

  // входы без источника
  for (const f of bySort) {
    if (isProcess(f.target_number, f.target_missing) && blank(f.source_number, f.source_text))
      items.push({
        kind: 'no-source',
        key: `no-source:${f.id}`,
        ...about(f.target_number),
        text: `Вход «${flowNameText(f.name)}» — источник не указан`,
      })
  }

  // процессы без связей: самый верхний процесс ветки, у которой нет ни одной связи
  const touched = new Set<string>()
  for (const f of flows) {
    for (const [number, missing] of [
      [f.source_number, f.source_missing],
      [f.target_number, f.target_missing],
    ] as const)
      if (number && !missing) for (const p of prefixes(number)) touched.add(p)
  }
  const visit = (nodes: readonly ProcessNode[]) => {
    for (const p of nodes) {
      if (depthOf(p.number) >= 2 && !touched.has(p.number)) {
        items.push({
          kind: 'isolated',
          key: `isolated:${p.number}`,
          ...about(p.number),
          text:
            p.children.length > 0
              ? 'Нет связей ни у процесса, ни у подпроцессов'
              : 'Нет ни входов, ни выходов',
        })
        continue
      }
      visit(p.children)
    }
  }
  visit(tree)

  // процессы без владельца: ни должности, ни текста
  for (const p of all)
    if (depthOf(p.number) >= 2 && !p.owner_key && !p.owner?.trim())
      items.push({
        kind: 'no-owner',
        key: `no-owner:${p.number}`,
        ...about(p.number),
        text: 'Владелец не указан',
      })

  // «разрывы»: связи и точки у процессов, которых нет в перечне
  for (const f of bySort) {
    const gone = [
      f.source_missing ? f.source_number : null,
      f.target_missing ? f.target_number : null,
    ].filter((n): n is string => n !== null)
    if (gone.length === 0) continue
    items.push({
      kind: 'broken',
      key: `broken:flow:${f.id}`,
      number: null,
      code: gone.join(', '),
      title: null,
      text: `Связь «${flowNameText(f.name)}» у ${gone.length > 1 ? 'удалённых процессов' : 'удалённого процесса'} ${gone.join(' и ')}`,
    })
  }
  const pointName = new Map(points.map((p) => [p.id, p.name]))
  for (const l of [...links].sort(
    (a, b) => compareNumbers(a.process_number, b.process_number) || a.sort - b.sort || a.id - b.id,
  )) {
    if (!l.process_missing) continue
    const name = pointName.get(l.control_point_id)
    items.push({
      kind: 'broken',
      key: `broken:point:${l.id}`,
      number: null,
      code: l.process_number,
      title: null,
      text: `Контрольная точка${name ? ` «${name}»` : ''} у удалённого процесса ${l.process_number}`,
    })
  }

  // этапы и гейты: начало самого раннего и конец самого позднего интервала процессов перечня
  const stageById = stageLookup(stages)
  const range = new Map<string, { start: number; end: number }>()
  for (const row of processStages) {
    if (row.process_missing) continue
    const spans = spansOf(row.intervals, stageById)
    if (spans.length > 0)
      range.set(row.process_number, {
        start: Math.min(...spans.map((s) => s.from.number)),
        end: Math.max(...spans.map((s) => s.to.number)),
      })
  }
  if (stages.length > 0)
    for (const p of all)
      if (depthOf(p.number) >= 2 && !range.has(p.number))
        items.push({
          kind: 'no-stage',
          key: `no-stage:${p.number}`,
          ...about(p.number),
          text: 'Этапы не указаны',
          tab: 'stages',
        })
  for (const gate of gates) {
    const stage = stageById.get(gate.stage_id)
    if (!stage) continue
    for (const a of gate.artifacts) {
      const place = { number: null, code: gate.code, title: a.name, stage: stage.id }
      const source = a.source_number
      if (source === null || a.source_missing) {
        items.push({
          kind: 'no-gate-source',
          key: `no-gate-source:${a.id}`,
          ...place,
          text:
            source === null
              ? 'Процесс-источник не указан'
              : `Процесса-источника ${source} нет в перечне`,
        })
        continue
      }
      const start = range.get(source)?.start ?? 0
      if (start > stage.number)
        items.push({
          kind: 'late-source',
          key: `late-source:${a.id}`,
          ...place,
          text: `Источник ${code(source)} начинается на этапе ${start}, гейт завершает этап ${stage.number}`,
        })
    }
  }
  for (const f of bySort) {
    const source = f.source_number === null ? undefined : range.get(f.source_number)
    const target = f.target_number === null ? undefined : range.get(f.target_number)
    if (f.source_number === null || f.target_number === null || !source || !target) continue
    if (target.end >= source.start) continue
    items.push({
      kind: 'back-stage',
      key: `back-stage:${f.id}`,
      ...about(f.source_number),
      text: `«${flowNameText(f.name)}» → ${code(f.target_number)}: источник начинается на этапе ${source.start}, получатель заканчивается на этапе ${target.end}`,
      tab: 'stages',
    })
  }

  // роли: у процесса нет исполнителя, должности роли или владельца нет в оргструктуре
  if (processRoles) {
    const roles = processRoles.filter((row) => !row.process_missing)
    for (const p of withoutExecutor(all, processRoles))
      items.push({
        kind: 'no-executor',
        key: `no-executor:${p.number}`,
        ...about(p.number),
        text: 'Исполнитель не указан',
        tab: 'stages',
      })
    for (const row of roles)
      for (const r of row.roles)
        if (!r.in_orgchart)
          items.push({
            kind: 'role-missing',
            key: `role-missing:${row.process_number}:${r.role}:${r.position_key}`,
            ...about(row.process_number),
            text: `${ROLE_LABELS[r.role]}: ${r.label}`,
            tab: 'stages',
          })
  }
  for (const o of ownersMissing)
    if (index.has(o.process_number))
      items.push({
        kind: 'owner-missing',
        key: `owner-missing:${o.process_number}`,
        ...about(o.process_number),
        text: o.position_key
          ? `Владелец: ${o.label ?? 'должность не найдена'}`
          : 'Владелец записан текстом, должность не выбрана',
        tab: 'main',
      })

  // обратные связи: обратные рёбра ранжирования схемы
  const graph = buildModelGraph(tree, flows)
  for (const e of graph.edges) {
    if (!e.back) continue
    items.push({
      kind: 'back-edge',
      key: `back-edge:${e.id}`,
      ...about(e.source),
      text: `Обратная связь ${code(e.source)} → ${code(e.target)}${e.count > 1 ? ` · связей: ${e.count}` : ''}`,
    })
  }

  // циклы: компоненты сильной связности графа узлов схемы (петель в графе нет)
  const next = new Map<string, string[]>()
  for (const e of graph.edges) {
    const list = next.get(e.source) ?? []
    list.push(e.target)
    next.set(e.source, list)
  }
  const vertices = [...next.keys()].sort(compareNumbers)
  for (const list of next.values()) list.sort(compareNumbers)
  for (const component of components(vertices, next)) {
    if (component.length < 2) continue
    const members = [...component].sort(compareNumbers)
    const codes = members.slice(0, CYCLE_CODES).map(code)
    const more = members.length - codes.length
    items.push({
      kind: 'cycle',
      key: `cycle:${members.join(',')}`,
      ...about(members[0]),
      text: `Замкнутый путь по связям: ${codes.join(', ')}${more > 0 ? ` и ещё ${more}` : ''}`,
    })
  }

  const group = (kinds: readonly CheckKind[]): CheckGroup[] =>
    kinds
      .map((kind) => ({
        kind,
        label: CHECK_LABELS[kind],
        items: items
          .filter((item) => item.kind === kind)
          .sort((a, b) =>
            a.number !== null && b.number !== null ? compareNumbers(a.number, b.number) : 0,
          ),
      }))
      .filter((g) => g.items.length > 0)
  return { warnings: group(WARNING_KINDS), info: group(INFO_KINDS), total: items.length }
}
