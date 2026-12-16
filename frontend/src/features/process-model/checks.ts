import type { ControlPoint, Flow, Output, ProcessPoint } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { displayCode, flowNameText } from '../processes/model'
import { buildModelGraph, compareNumbers, outputItems } from './graph'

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
 * - `broken` — «разрыв»: связь или привязка точки у процесса, которого нет в перечне (без перехода).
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
  'unused-output' | 'no-source' | 'isolated' | 'no-owner' | 'broken' | 'back-edge' | 'cycle'

export const CHECK_LABELS: Record<CheckKind, string> = {
  'unused-output': 'Неиспользуемые выходы',
  'no-source': 'Вход без источника',
  isolated: 'Процесс без связей',
  'no-owner': 'Процесс без владельца',
  broken: 'Разрыв',
  'back-edge': 'Обратная связь',
  cycle: 'Цикл',
}

export const WARNING_KINDS: readonly CheckKind[] = [
  'unused-output',
  'no-source',
  'isolated',
  'no-owner',
  'broken',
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
  tab?: 'flows'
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

export interface ChecksInput {
  tree: readonly ProcessNode[]
  flows: readonly Flow[]
  /** выходы процессов (спринт 43) */
  outputs: readonly Output[]
  points: readonly ControlPoint[]
  links: readonly ProcessPoint[]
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

export function modelChecks({ tree, flows, outputs, points, links }: ChecksInput): ModelChecks {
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
