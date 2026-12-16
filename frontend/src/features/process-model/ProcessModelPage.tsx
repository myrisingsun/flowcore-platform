import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { fetchProcessModel, PMK, type Flow } from '../../api/processModel'
import { fetchProcessTree, PK, type Process, type ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Card, Input, useTableColumns, useToast } from '../../components'
import { cx } from '../../components/cx'
import { useModalLayer } from '../../components/ModalLayer'
import { useServiceNames } from '../settings/useServiceNames'
import { resolveLogoSrc } from '../branding/useBranding'
import { useContour } from '../contour/useContour'
import { PanZoom, type PanZoomHandle } from '../orgchart/PanZoom'
import type { PaperFormat } from '../orgchart/pdf/pages'
import { screenTheme } from '../orgchart/theme'
import type { FlowDirection } from '../processes/FlowForm'
import { LinkForm } from '../processes/LinkForm'
import { displayCode, flatten } from '../processes/model'
import { OutputForm } from '../processes/OutputForm'
import { ProcessCard } from '../processes/ProcessCard'
import { CreateProcessModal } from '../processes/ProcessForm'
import { useCanEdit } from '../useCanEdit'
import page from '../processes/Processes.module.css'
import { positionProcessGroups, type OwnerProcesses } from '../structure/positionProcesses'
import { usePositionCards } from '../structure/usePositionCards'
import type { HighlightInfo, ScenarioInfo } from './captions'
import { modelChecks } from './checks'
import { ChecksPanel } from './ChecksPanel'
import {
  conditionGroups,
  conditionLookup,
  conditionsText,
  scenarioSelection,
  selectionIds,
  selectionOf,
  selectionText,
  sortedConditions,
} from './conditions'
import { ConditionsDialog } from './ConditionsDialog'
import { ControlPointsDialog } from './ControlPointsDialog'
import {
  buildModelGraph,
  nodeOf,
  outputItems,
  pointItems,
  unusedCount,
  type ModelNode,
} from './graph'
import {
  effectiveOwnerScope,
  highlightOf,
  highlightOptions,
  ownerOptionOf,
  ownerProcesses,
  ownerScopeNumbers,
  unlinkedHighlight,
  unusedNumbers,
  type Highlight,
  type OwnerOption,
  type OwnerRef,
  type OwnerScope,
} from './highlight'
import { buildModelLayout, type IoSection } from './layout'
import { LINKED_OWNER, ModelControls, type HighlightMode } from './ModelControls'
import { ModelLegend } from './ModelLegend'
import {
  EdgePanel,
  NodePanel,
  OwnerPanel,
  PointsPanel,
  type EdgeFlow,
  type NodeScenario,
  type PanelEntry,
} from './ModelPanel'
import { ModelContent } from './ModelSvg'
import { PdfDialog } from './PdfDialog'
import type { ModelPdfParts } from './pdf/exportModelPdf'
import { sectionsReason } from './pdf/pages'
import { overviewSheet } from './pdf/sheet'
import { pointProcessNumbers, pointsById } from './points'
import styles from './ProcessModel.module.css'
import { hideInactive, levelScenario, scenarioActivity } from './scenario'
import { ScenarioPanel } from './ScenarioPanel'
import type { TraceOptions } from './trace'
import { UnlinkedList } from './UnlinkedList'
import { ownerKeysOf, readModelUrl, writeModelUrl, type ModelUrlState } from './urlState'
import { VIEW_FIELDS, VIEW_FIELDS_ID, VIEW_TOGGLES, type ViewFieldKey } from './viewFields'
import { ViewSettings } from './ViewSettings'

const norm = (text: string | null) => (text ?? '').toLowerCase().replace(/ё/g, 'е')

/**
 * Выбор в списках «Подсветка»: «Направление», подразделение или владелец, записанный текстом
 * (`value` — ключ сравнения, пусто — значение ещё не выбрано). Свободные тексты: только в
 * состоянии страницы. Владелец-должность — в адресе (`owner`), контрольная точка — тоже (`cp`,
 * только id); у `point` здесь — только выбор вида подсветки до выбора точки. `unused` —
 * неиспользуемые выходы (спринт 43): без значения, в адрес не пишется.
 */
interface Pick {
  kind: 'direction' | 'unit' | 'owner' | 'point' | 'unused'
  value: string
}

/** Владелец, по которому подсвечена схема. */
interface OwnerView {
  /** название должности или текст поля «Владелец» */
  label: string
  /** должность (иначе записан текстом) */
  position: boolean
  /** процессы в двух блоках; null — карточка должности загружается или не загрузилась */
  groups: OwnerProcesses | null
  error: unknown
  /** подсветка, пока нет `groups`: по полю «Владелец» перечня */
  fallback: OwnerRef | null
}

const NO_KEYS: string[] = []

const isEdgeFlow = (flow: Flow): flow is EdgeFlow =>
  flow.source_number !== null && flow.target_number !== null

/**
 * Владелец для подсветки и панели. Строка списка владельцев: должность — процессы из карточек
 * должности по всем её ключам (со слитыми и ключами из адреса; с ролями функциональной
 * матрицы), текст — по перечню. Должность из адреса, которой нет в полях «Владелец» (`linked`:
 * ссылка «Показать на модели» окна должности — роли менеджера, методолога или по функциональной
 * матрице), проверяется теми же карточками: ключи, которых нет в оргструктуре (404), — в
 * `missing` (убираются из адреса); при другой ошибке владелец остаётся, ошибка — в панели.
 */
function useOwner(
  tree: readonly ProcessNode[],
  options: readonly OwnerOption[],
  /** ключи должности из адреса */
  urlKeys: readonly string[],
  /** владелец, записанный текстом (выбор в списке) */
  text: string | null,
  /** перечень загружен: по неполному списку владельцев должность из адреса не проверяется */
  ready: boolean,
): {
  owner: OwnerView | null
  listed: OwnerOption | undefined
  linked: boolean
  missing: string[]
} {
  const listed = useMemo(() => {
    if (urlKeys.length > 0)
      return options.find(
        (o) => o.owner.kind === 'position' && urlKeys.some((key) => o.keys.includes(key)),
      )
    return text ? ownerOptionOf(options, { kind: 'text', text }) : undefined
  }, [options, urlKeys, text])
  const linked = ready && urlKeys.length > 0 && !listed
  const keys = useMemo(
    () =>
      listed?.owner.kind === 'position'
        ? [...new Set([...listed.keys, ...urlKeys])]
        : linked
          ? urlKeys
          : NO_KEYS,
    [listed, linked, urlKeys],
  )
  const cards = usePositionCards(keys)
  const missing = linked ? cards.missing : NO_KEYS
  const owner = useMemo<OwnerView | null>(() => {
    if (listed?.owner.kind === 'text')
      return {
        label: listed.label,
        position: false,
        groups: ownerProcesses(tree, listed.owner),
        error: null,
        fallback: null,
      }
    const groups = cards.processes ? positionProcessGroups(cards.processes) : null
    if (listed)
      return {
        label: listed.label,
        position: true,
        groups,
        error: cards.error,
        fallback: listed.owner,
      }
    if (!linked) return null
    if (groups)
      return { label: cards.positions[0].name, position: true, groups, error: null, fallback: null }
    // карточка не загрузилась, но должность не «не найдена»: подпись — название из ключа
    if (!cards.loading && cards.error && missing.length === 0)
      return {
        label: urlKeys[0].split('|').pop()?.trim() ?? '',
        position: true,
        groups: null,
        error: cards.error,
        fallback: null,
      }
    return null
  }, [tree, listed, linked, urlKeys, cards, missing])
  return { owner, listed, linked: linked && owner !== null, missing }
}

/** Элемент целиком внутри видимой области холста. */
function inside(el: Element, bounds: Element): boolean {
  const box = el.getBoundingClientRect()
  const area = bounds.getBoundingClientRect()
  return (
    box.left >= area.left &&
    box.right <= area.right &&
    box.top >= area.top &&
    box.bottom <= area.bottom
  )
}

/**
 * Узел, область нажатия стрелки на схеме или строка списка «Не связаны» (значение атрибута — номер
 * процесса или id стрелки).
 */
const findIn = <E extends HTMLElement | SVGElement = SVGElement>(
  root: Element | null,
  attr: string,
  value: string,
): E | null =>
  [...(root?.querySelectorAll<E>(`[${attr}]`) ?? [])].find(
    (el) => el.getAttribute(attr) === value,
  ) ?? null

/**
 * Раздел «Процессная модель» (спринт 36, ADR-26; анализ — спринт 37, ADR-27; схема по связям —
 * спринт 42, ADR-31): схема связанных процессов любого уровня со стрелками по связям, список «Не
 * связаны», ввод предшественников и последователей на схеме, подсветка, трассировка и боковая
 * панель узла, стрелки и владельца. В адресе — номера процессов и ключ должности владельца
 * (`urlState`); «Направление», подразделение, владелец текстом, названия связей и строка поиска
 * списка — только в состоянии страницы.
 */
export function ProcessModelPage() {
  const [params, setParams] = useSearchParams()
  const url = useMemo(() => readModelUrl(params), [params])
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState<Process | null>(null)
  const [pick, setPick] = useState<Pick | null>(null)
  const [scope, setScope] = useState<OwnerScope>('result')
  const [edgeId, setEdgeId] = useState<string | null>(null)
  /** владелец, панель которого закрыта (подсветка остаётся) */
  const [closedOwner, setClosedOwner] = useState<string | null>(null)
  /**
   * панель, открытая действием пользователя (`node:N`, `edge:id`, `owner`, `points`), и чем она
   * открыта
   */
  const [entry, setEntry] = useState<{ panel: string; how: PanelEntry } | null>(null)
  /**
   * раздел панели узла, на который перешли по «ещё N»; относится к этому узлу, сбрасывается выбором
   * другого узла и закрытием панели
   */
  const [focusSection, setFocusSection] = useState<{ number: string; section: IoSection } | null>(
    null,
  )
  /** панель «Контрольные точки» открыта (узел и стрелка закрывают её собой, как панель владельца) */
  const [pointsOpen, setPointsOpen] = useState(false)
  // переход со страницы «Справочники процессов» (`state.open`): окно открывается один раз
  const location = useLocation()
  const navigate = useNavigate()
  const openFromState = (location.state as { open?: string } | null)?.open
  const [dictionary, setDictionary] = useState(openFromState === 'points')
  /** панель «Сценарий» открыта (спринт 39); окно «Условия» открыто */
  const [scenarioOpen, setScenarioOpen] = useState(false)
  const [conditionsOpen, setConditionsOpen] = useState(openFromState === 'conditions')
  useEffect(() => {
    // состояние перехода снимается, чтобы окно не открывалось повторно при обновлении страницы
    if (openFromState === 'points' || openFromState === 'conditions')
      navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, state: null },
      )
  }, [openFromState, navigate, location.pathname, location.search])
  /** панель «Проверка модели» открыта (спринт 40); взаимоисключающая с панелями точек и сценария */
  const [checksOpen, setChecksOpen] = useState(false)
  const canEdit = useCanEdit()
  /** окно «Выгрузить PDF» (спринт 40): формат и состав — последний выбор на странице */
  const [pdfOpen, setPdfOpen] = useState(false)
  const [paper, setPaper] = useState<PaperFormat>('a3')
  const [pdfParts, setPdfParts] = useState<ModelPdfParts>({ sections: true, appendices: true })
  const [exporting, setExporting] = useState(false)
  /** форма связи на схеме (спринт 42; спринт 43 — набор связи, `LinkForm`): процесс и направление */
  const [flowForm, setFlowForm] = useState<{ number: string; direction: FlowDirection } | null>(
    null,
  )
  /** «Передать…» выхода в панели узла (спринт 43): процесс и id выхода */
  const [transfer, setTransfer] = useState<{ number: string; outputId: number } | null>(null)
  /**
   * вкладка открываемой карточки: строка «Неиспользуемые выходы» «Проверки модели» — «Входы и
   * выходы» (спринт 43); другие способы открыть карточку — «Основное»
   */
  const [cardTab, setCardTab] = useState<'main' | 'flows'>('main')
  /** процесс, к которому схема сдвигается, когда он появится на ней (после сохранения связи) */
  const [revealing, setRevealing] = useState<{ number: string } | null>(null)
  const revealed = useRef<{ number: string } | null>(null)
  const canvas = useRef<PanZoomHandle>(null)
  const stage = useRef<HTMLDivElement>(null)
  /** режим «Во весь экран» (спринт 44): только состояние страницы, не адрес и не учётная запись */
  const [full, setFull] = useState(false)
  const [viewOpen, setViewOpen] = useState(false)
  const restoreFocus = useRef(false)
  const toolbar = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const contour = useContour()
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const toast = useToast()

  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  // тот же ключ, что у вкладки «Входы и выходы» карточки: правка связи перечитывает и схему
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const data = useMemo(() => tree.data ?? [], [tree.data])
  const flows = useMemo(() => model.data?.flows ?? [], [model.data])
  // выходы процессов (спринт 43, ADR-33) — набор связи в форме «+ Предшественник / + Последователь»
  const outputs = useMemo(() => model.data?.outputs ?? [], [model.data])
  // контрольные точки (спринт 38, ADR-28): справочник и привязки — в том же ответе
  const points = useMemo(() => model.data?.control_points ?? [], [model.data])
  const links = useMemo(() => model.data?.process_points ?? [], [model.data])
  const lookup = useMemo(
    () => ({ points: pointsById(points), links: new Map(links.map((l) => [l.id, l])) }),
    [points, links],
  )
  const view = useTableColumns(VIEW_FIELDS_ID, VIEW_FIELDS)
  const fields = useMemo(() => new Set(view.visible.map((f) => f.key)), [view.visible])
  const graph = useMemo(
    () => buildModelGraph(data, flows, { points: { dictionary: points, links }, outputs }),
    [data, flows, points, links, outputs],
  )
  /**
   * выходы по процессам (спринт 43): панель процесса из списка «Не связаны», маркер «⚠ N» строк
   * списка и подсветка «Неиспользуемые выходы»
   */
  const processOutputs = useMemo(() => outputItems(outputs, flows), [outputs, flows])
  const unusedByNumber = useMemo(
    () => new Map([...processOutputs].map(([number, items]) => [number, unusedCount(items)])),
    [processOutputs],
  )
  const unused = useMemo(() => unusedNumbers(processOutputs), [processOutputs])
  // последний неиспользуемый выход передан или удалён — подсветка «Неиспользуемые выходы»
  // снимается сама: пустой набор приглушил бы всю схему, а группы «Проверки модели» с кнопкой
  // «Снять подсветку» уже нет
  if (pick?.kind === 'unused' && model.data !== undefined && unused.size === 0) setPick(null)
  const processes = useMemo(() => flatten(data), [data])

  // ---------- сценарий (спринт 39, ADR-29): выбор из адреса, активность, «Скрыть неактивные» ----------
  const conditions = useMemo(() => sortedConditions(model.data?.conditions ?? []), [model.data])
  const conditionsById = useMemo(() => conditionLookup(conditions), [conditions])
  const scenarios = useMemo(
    () => [...(model.data?.scenarios ?? [])].sort((a, b) => a.sort - b.sort || a.id - b.id),
    [model.data],
  )
  const processConditions = useMemo(() => model.data?.process_conditions ?? [], [model.data])
  const applied = url.sc !== null ? (scenarios.find((s) => s.id === url.sc) ?? null) : null
  const selection = useMemo(
    () =>
      applied ? scenarioSelection(applied, conditionsById) : selectionOf(url.cond, conditionsById),
    [applied, url.cond, conditionsById],
  )
  const activity = useMemo(
    () =>
      scenarioActivity({ processes, flows, processConditions, lookup: conditionsById }, selection),
    [processes, flows, processConditions, conditionsById, selection],
  )
  // выбор последнего применённого сценария: сценарий удалён (у себя или другим пользователем) —
  // его выбор остаётся своим (`cond`), даже если обновление списка опередит переход адреса
  const lastApplied = useRef<{ id: number; cond: number[] } | null>(null)
  useEffect(() => {
    if (applied)
      lastApplied.current = { id: applied.id, cond: selectionIds(selection, conditionsById) }
  }, [applied, selection, conditionsById])
  const hiding = url.hide && selection.size > 0
  // «Скрыть неактивные» — граф без неактивных узлов и связей; активные узлы остаются, даже если все
  // их связи неактивны (ADR-29); иначе — тот же граф
  const shown = useMemo(
    () => (hiding ? hideInactive(graph, activity) : graph),
    [hiding, graph, activity],
  )
  const levelSc = useMemo(
    () => (selection.size > 0 ? levelScenario(shown, activity) : null),
    [selection, shown, activity],
  )
  const layout = useMemo(() => buildModelLayout(shown, { fields }), [shown, fields])
  const layoutRef = useRef(layout)
  useEffect(() => {
    layoutRef.current = layout
  })

  const index = useMemo(() => new Map(processes.map((p) => [p.number, p])), [processes])
  const card = url.process ? (index.get(url.process) ?? null) : null
  const options = useMemo(() => highlightOptions(data), [data])

  /** Адрес: `process` — новой записью истории (работают «назад» и «вперёд»), остальное — заменой. */
  const update = useCallback(
    (patch: Partial<ModelUrlState>, replace = true) =>
      setParams((prev) => writeModelUrl(prev, { ...readModelUrl(prev), ...patch }), { replace }),
    [setParams],
  )
  /**
   * Вид схемы закрепляется, как после сдвига мышью: выбор, подсветка и переключатели меняют
   * размер холста (панель справа) и схемы — без закрепления холст вернулся бы к исходному виду.
   */
  const hold = () => canvas.current?.hold()

  // ---------- выбор и подсветка ----------
  /** процессы списка «Не связаны» — по всем связям контура, без учёта сценария */
  const unlinked = useMemo(() => new Set(graph.unlinked.map((p) => p.number)), [graph])
  /** перечень и модель загружены: до ответа модели связей нет, и все процессы — «Не связаны» */
  const ready = tree.data !== undefined && !model.isLoading
  // `sel` из адреса — узел схемы или процесс списка «Не связаны»; до загрузки модели — не выбран
  const selNumber =
    ready &&
    url.sel !== null &&
    index.has(url.sel) &&
    (nodeOf(graph, url.sel) || unlinked.has(url.sel))
      ? url.sel
      : null
  // узел и стрелка — на показанной схеме: скрытый неактивный узел остаётся в адресе
  const selNode = selNumber ? (shown.nodes.find((n) => n.number === selNumber) ?? null) : null
  /** выбран процесс списка «Не связаны»: его панель — без входов, выходов и трассировки */
  const selUnlinked =
    selNumber && !selNode && unlinked.has(selNumber) ? (index.get(selNumber) ?? null) : null
  /** контрольные точки по процессам — у панели и строк списка «Не связаны» */
  const processPoints = useMemo(() => pointItems(points, links), [points, links])
  const unlinkedNode = useMemo<ModelNode | null>(() => {
    if (!selUnlinked) return null
    const own = processOutputs.get(selUnlinked.number) ?? []
    return {
      number: selUnlinked.number,
      process: selUnlinked,
      tone: 'core',
      parent: null,
      inputs: [],
      outgoing: [],
      outputs: own,
      unusedOutputs: unusedCount(own),
      points: processPoints.get(selUnlinked.number) ?? [],
    }
  }, [selUnlinked, processPoints, processOutputs])
  /** узел боковой панели: выбранный узел схемы или процесс из списка «Не связаны» */
  const panelNode = selNode ?? unlinkedNode
  const edge = edgeId ? (shown.edges.find((e) => e.id === edgeId) ?? null) : null
  const tracing = url.trace !== null && selNode !== null

  const textOwner = pick?.kind === 'owner' && pick.value ? pick.value : null
  const { owner, listed, linked, missing } = useOwner(
    data,
    options.owners,
    url.owner,
    textOwner,
    ready,
  )
  // у должности нет процессов «Отвечает за результат» — подсвечиваются все её процессы
  const ownerScope = owner?.groups ? effectiveOwnerScope(owner.groups, scope) : scope
  // точка подсветки из адреса — пока справочник не загружен, известна только по id
  const cpPoint = url.cp !== null ? (lookup.points.get(url.cp) ?? null) : null
  const mode: HighlightMode = tracing
    ? 'trace'
    : url.owner.length > 0
      ? 'owner'
      : url.cp !== null
        ? 'point'
        : (pick?.kind ?? 'none')
  const value =
    mode === 'owner'
      ? listed
        ? String(options.owners.indexOf(listed))
        : linked
          ? LINKED_OWNER
          : ''
      : mode === 'point'
        ? url.cp !== null
          ? String(url.cp)
          : ''
        : mode === 'trace' || !pick
          ? ''
          : pick.value

  const highlight = useMemo<Highlight | null>(() => {
    if (url.trace && selNumber && tracing)
      return { kind: 'trace', start: selNumber, direction: url.trace, depth: url.depth }
    if (owner) {
      if (owner.groups)
        return { kind: 'processes', numbers: ownerScopeNumbers(owner.groups, ownerScope) }
      // пока карточка должности загружается — по полю «Владелец» перечня
      return owner.fallback ? { kind: 'owner', owner: owner.fallback } : null
    }
    if (url.cp !== null)
      return { kind: 'point', id: url.cp, numbers: pointProcessNumbers(links, url.cp) }
    if (pick?.kind === 'unused') return { kind: 'unused', numbers: unused }
    if (pick && (pick.kind === 'direction' || pick.kind === 'unit') && pick.value)
      return { kind: pick.kind, value: pick.value }
    return null
  }, [tracing, url.trace, selNumber, url.depth, owner, ownerScope, url.cp, links, pick, unused])
  const active = useMemo(() => highlightOf(shown, highlight), [shown, highlight])
  // строки списка «Не связаны» — по владельцу и точке (узлы схемы — по своему процессу)
  const unlinkedLit = useMemo(
    () => unlinkedHighlight(graph.unlinked, highlight),
    [graph.unlinked, highlight],
  )
  /** Подсветка словами — колонтитул PDF. */
  const highlightInfo = (): HighlightInfo | null => {
    if (!highlight) return null
    if (highlight.kind === 'trace' && selNode && url.trace)
      return {
        kind: 'trace',
        code: displayCode(selNode.process),
        direction: url.trace,
        depth: url.depth,
      }
    if (owner) return { kind: 'owner', label: owner.label, scope: ownerScope }
    if (highlight.kind === 'point') return cpPoint ? { kind: 'point', label: cpPoint.name } : null
    if (highlight.kind === 'unused') return { kind: 'unused' }
    if (highlight.kind !== 'direction' && highlight.kind !== 'unit') return null
    const list = highlight.kind === 'direction' ? options.directions : options.units
    return {
      kind: highlight.kind,
      label: list.find((o) => o.value === highlight.value)?.label ?? highlight.value,
    }
  }

  // ---------- адрес: недопустимые значения убираются, когда данные загружены ----------
  // `focus` прежних версий (уровень декомпозиции) убирается сразу: схема одна (ADR-31)
  const dropFocus = params.has('focus')
  const dropProcess =
    tree.data !== undefined && !tree.isFetching && url.process !== null && !index.has(url.process)
  const dropSel = ready && url.sel !== null && selNumber === null
  // трассировка — только от узла схемы
  const dropTrace =
    ready && url.trace !== null && selNumber !== null && nodeOf(graph, selNumber) === null
  // владелец из адреса — только существующая должность: ключи с ответом 404 убираются
  const dropKeys = missing.join('\n')
  // точка из адреса — только из справочника контура
  const dropCp = model.data !== undefined && url.cp !== null && cpPoint === null
  // сценарий из адреса — только из списка контура; свой выбор — только значения справочника,
  // по одному на условие (первое)
  const dropSc = model.data !== undefined && url.sc !== null && applied === null
  const condIds = selectionIds(selectionOf(url.cond, conditionsById), conditionsById).join(',')
  const fixCond = model.data !== undefined && condIds !== url.cond.join(',')
  useEffect(() => {
    const drop = [dropFocus, dropProcess, dropSel, dropTrace, dropKeys, dropCp, dropSc, fixCond]
    if (!drop.some(Boolean)) return
    const gone = dropKeys.split('\n')
    update({
      ...(dropProcess ? { process: null } : {}),
      ...(dropSel || dropTrace ? { trace: null } : {}),
      ...(dropSel ? { sel: null } : {}),
      ...(dropKeys ? { owner: url.owner.filter((key) => !gone.includes(key)) } : {}),
      ...(dropCp ? { cp: null } : {}),
      ...(dropSc
        ? {
            sc: null,
            cond: lastApplied.current?.id === url.sc ? lastApplied.current.cond : [],
          }
        : {}),
      ...(fixCond ? { cond: condIds ? condIds.split(',').map(Number) : [] } : {}),
    })
  }, [
    dropFocus,
    dropProcess,
    dropSel,
    dropTrace,
    dropKeys,
    dropCp,
    dropSc,
    fixCond,
    condIds,
    url.sc,
    url.owner,
    update,
  ])

  /** Фокус — в боковой панели: её замена другой панелью переносит фокус на новый заголовок. */
  const inPanel = () =>
    stage.current?.querySelector('[role="complementary"]')?.contains(document.activeElement) ??
    false
  /** Кнопка панели на панели инструментов; во весь экран панели нет — фокус на «Выйти». */
  const focusToolbar = (selector: string) => {
    const target =
      toolbar.current?.querySelector<HTMLElement>(selector) ??
      layerRef.current?.querySelector<HTMLElement>('[data-full-exit]')
    target?.focus()
  }
  const entryOf = (keyboard: boolean): PanelEntry => (keyboard ? 'keyboard' : 'pointer')
  const selectNode = (number: string, keyboard = inPanel(), extra: Partial<ModelUrlState> = {}) => {
    hold()
    setEdgeId(null)
    // панель этого узла уже открыта: с клавиатуры — перейти в неё
    if (keyboard && panelNode?.number === number && !edge)
      stage.current?.querySelector<HTMLElement>('[role="complementary"] h3')?.focus()
    setEntry({ panel: `node:${number}`, how: entryOf(keyboard) })
    setFocusSection(null)
    // с карточкой (`process`) — новой записью истории, как `openCard`
    update({ sel: number, ...extra }, extra.process === undefined)
  }
  const selectEdge = (id: string, keyboard: boolean) => {
    hold()
    setEntry({ panel: `edge:${id}`, how: entryOf(keyboard) })
    setEdgeId(id)
  }
  const clearSelection = () => {
    hold()
    setEdgeId(null)
    setFocusSection(null)
    if (url.sel) update({ sel: null, trace: null })
  }
  /**
   * Закрытие панели возвращает фокус на узел, строку списка или стрелку, с которых она открыта;
   * список «Не связаны» свёрнут — на его заголовок.
   */
  const closeNode = (number: string) => {
    ;(
      findIn(stage.current, 'data-process', number) ??
      findIn<HTMLElement>(stage.current, 'data-unlinked', number) ??
      (unlinked.has(number)
        ? stage.current?.querySelector<HTMLElement>('[data-unlinked-toggle]')
        : null)
    )?.focus()
    clearSelection()
  }
  const closeEdge = (id: string) => {
    findIn(stage.current, 'data-edge-hit', id)?.focus()
    hold()
    setEdgeId(null)
  }
  const openCard = (number: string | null) => {
    setCardTab('main')
    update({ process: number }, false)
  }
  /** «Скрыть неактивные» снимается, чтобы показать неактивный процесс, — с сообщением. */
  const revealInactive = () => {
    toast.show('Процесс неактивен в выбранном сценарии — «Скрыть неактивные» выключено')
    return { hide: false }
  }
  /**
   * Процесс из списка панели или «Проверки модели»: его узел или строка списка «Не связаны». Узел
   * скрыт «Скрыть неактивные» — флажок снимается, узел выбирается (одинаково для всех панелей).
   * `extra` — изменения адреса вместе с выбором (карточка процесса).
   */
  const showProcess = (number: string, extra: Partial<ModelUrlState> = {}) => {
    if (nodeOf(shown, number)) return selectNode(number, inPanel(), extra)
    // не на показанной схеме, но узел всей схемы — скрыт как неактивный
    if (hiding && activity.inactiveProcesses.has(number) && nodeOf(graph, number))
      return selectNode(number, inPanel(), { ...revealInactive(), ...extra })
    if (unlinked.has(number)) selectNode(number, inPanel(), extra)
  }
  /** Строка «Проверки модели»; `tab` — открыть и карточку процесса на этой вкладке (спринт 43). */
  const showCheck = (number: string, tab?: 'flows') => {
    if (!tab) return showProcess(number)
    setCardTab(tab)
    showProcess(number, { process: number })
  }
  /**
   * Подсветка «Неиспользуемые выходы» (спринт 43): из «Проверки модели»; маркером «⚠ N» узла — и
   * выбор узла. Подсветка одна: трассировка, владелец и точка снимаются.
   */
  const highlightUnused = (number: string | null) => {
    hold()
    setClosedOwner(null)
    setPick({ kind: 'unused', value: '' })
    const patch: Partial<ModelUrlState> = { trace: null, owner: [], cp: null }
    if (number) selectNode(number, false, patch)
    else update(patch)
  }
  const unusedLit = highlight?.kind === 'unused'
  /** Связь сохранена в форме на схеме: процесс выбран и показан, когда появится на схеме. */
  const flowSaved = (number: string) => {
    hold()
    setEdgeId(null)
    update({ sel: number })
    setRevealing({ number })
  }

  const setMode = (next: HighlightMode) => {
    if (next === 'trace') return
    hold()
    setClosedOwner(null)
    setPick(next === 'none' ? null : { kind: next, value: '' })
    update({ trace: null, owner: [], cp: null })
  }
  const setValue = (next: string) => {
    // должность из ссылки — уже текущее значение
    if (next === LINKED_OWNER) return
    hold()
    if (mode === 'owner') {
      // «Не выбрано» — пустая строка: Number('') — это 0, а не «нет строки»
      const chosen = next === '' ? null : (options.owners[Number(next)]?.owner ?? null)
      setClosedOwner(null)
      setPick({ kind: 'owner', value: chosen?.kind === 'text' ? chosen.text : '' })
      update({ trace: null, owner: ownerKeysOf(chosen), cp: null })
    } else if (mode === 'point') {
      highlightPoint(next === '' ? null : Number(next))
    } else if (mode === 'direction' || mode === 'unit') {
      setPick({ kind: mode, value: next })
      update({ trace: null, cp: null })
    }
  }
  /** Подсветка по контрольной точке (список «Контрольная точка», панель точек); null — снять. */
  const highlightPoint = (id: number | null) => {
    hold()
    setPick(id === null ? null : { kind: 'point', value: '' })
    update({ trace: null, owner: [], cp: id })
  }
  const reset = () => {
    hold()
    setClosedOwner(null)
    setPick(null)
    update({ trace: null, owner: [], cp: null })
  }
  const setTrace = (next: TraceOptions | null) => {
    hold()
    if (!next) return update({ trace: null })
    // подсветка одна: трассировка заменяет выбор в списках
    setPick(null)
    update({ trace: next.direction, depth: next.depth, owner: [], cp: null })
  }
  // ---------- сценарий ----------
  /** Сохранённый сценарий: в адрес — его id, свой выбор убирается. */
  const applyScenario = (id: number) => {
    hold()
    update({ sc: id, cond: [] })
  }
  /** Значение условия (null — «Любое»): выбор становится своим (`cond`). */
  const chooseValue = (conditionId: number, valueId: number | null) => {
    hold()
    const next = new Map(selection)
    if (valueId === null) next.delete(conditionId)
    else next.set(conditionId, valueId)
    update({ sc: null, cond: selectionIds(next, conditionsById) })
  }
  const detachScenario = () => update({ sc: null, cond: selectionIds(selection, conditionsById) })
  const setHide = (on: boolean) => {
    hold()
    update({ hide: on })
  }
  const resetScenario = () => {
    hold()
    update({ sc: null, cond: [], hide: false })
  }
  /** Сценарий словами — колонтитул PDF и строка рядом с кнопкой «Сценарий». */
  const scenarioInfo: ScenarioInfo | null = applied
    ? { kind: 'saved', name: applied.name, hidden: hiding }
    : selection.size > 0
      ? {
          kind: 'own',
          pairs: selectionText(selection, conditionsById) ?? '',
          hidden: hiding,
        }
      : null
  const ownConditions = (number: string) =>
    processConditions
      .filter((row) => row.process_number === number && !row.process_missing)
      .flatMap((row) => row.value_ids)
  const nodeScenario: NodeScenario | null =
    panelNode && conditions.length > 0
      ? {
          groups: conditionGroups(ownConditions(panelNode.number), conditionsById),
          selected: selection.size > 0,
          inactive: activity.inactiveProcesses.has(panelNode.number),
          failing: (activity.failing.get(panelNode.number) ?? []).map(
            (id) => conditionsById.conditions.get(id)?.name ?? '',
          ),
          subprocesses: levelSc?.subprocesses.get(panelNode.number) ?? null,
        }
      : null

  const setField = (key: ViewFieldKey, on: boolean) => {
    hold()
    view.setVisible(key, on)
  }
  const showAll = () => {
    hold()
    for (const field of VIEW_TOGGLES) view.setVisible(field.key, true)
  }

  // ---------- проверка модели (спринт 40, ADR-30): по данным контура, без сценария и подсветки ----------
  const checks = useMemo(
    () => (checksOpen ? modelChecks({ tree: data, flows, outputs, points, links }) : null),
    [checksOpen, data, flows, outputs, points, links],
  )

  const legendScenario = { conditions: conditions.length > 0, selected: selection.size > 0 }
  const exportPdf = async (format: PaperFormat, parts: ModelPdfParts) => {
    setPdfOpen(false)
    setPaper(format)
    setPdfParts(parts)
    setExporting(true)
    try {
      // PDF-генератор — отдельный чанк: не попадает в основной бандл
      const { exportModelPdf } = await import('./pdf/exportModelPdf')
      const logoSrc = await resolveLogoSrc(queryClient, contour.code)
      await exportModelPdf({
        graph: shown,
        layout,
        active,
        highlight: highlightInfo(),
        scenario: levelSc,
        scenarioInfo,
        legendScenario,
        contour: contour.name,
        paper: format,
        logoSrc,
        creator: serviceName,
        parts,
        // приложения — вся модель и сценарий, как на экране
        appendix: {
          processes: index,
          flows,
          outputs,
          points,
          links,
          conditions: conditionsById,
          activity: selection.size > 0 ? activity : null,
          hide: hiding,
        },
      })
    } catch {
      toast.show('Не удалось сформировать PDF. Попробуйте ещё раз.')
    } finally {
      setExporting(false)
    }
  }

  // поиск по номеру, коду карты и названию: совпавший процесс подсвечивает свой узел; совпавшие
  // процессы списка «Не связаны» — только числом в строке состояния
  const { matched, matchedUnlinked } = useMemo(() => {
    const q = norm(query.trim())
    if (!q) return { matched: null, matchedUnlinked: 0 }
    const out = new Set<string>()
    let inList = 0
    for (const p of processes) {
      if (![p.number, p.map_code, p.name].some((field) => norm(field).includes(q))) continue
      const node = nodeOf(shown, p.number)
      if (node) out.add(node)
      else if (unlinked.has(p.number)) inList += 1
    }
    return { matched: out, matchedUnlinked: inList }
  }, [processes, query, shown, unlinked])
  const first = matched ? layout.nodes.find((n) => matched.has(n.number)) : undefined
  const firstX = first ? first.x + first.w / 2 : null
  const firstY = first ? first.y + first.h / 2 : null
  useEffect(() => {
    if (firstX !== null && firstY !== null) canvas.current?.panTo(firstX, firstY)
  }, [firstX, firstY])

  // узел получил фокус с клавиатуры за краем холста — показать его (нажатие мышью схему не
  // двигает: иначе узел ушёл бы из-под курсора до отпускания кнопки)
  const reveal = (event: FocusEvent<HTMLDivElement>) => {
    const el = event.target.closest('[data-process]')
    const node = el && layout.nodes.find((n) => n.number === el.getAttribute('data-process'))
    if (!el || !node || !el.matches(':focus-visible')) return
    if (!inside(el, event.currentTarget))
      canvas.current?.panTo(node.x + node.w / 2, node.y + node.h / 2)
  }
  // выбранный узел (нажатие, Enter, строка панели, ссылка) не целиком на холсте — показать его
  // по тому же правилу. Проверка — после открытия панели (холст стал уже) и через два кадра:
  // к этому времени холст применил исходный вид. Остальное вид не двигает.
  useEffect(() => {
    if (!ready || selNumber === null) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const el = findIn(stage.current, 'data-process', selNumber)
        const node = layoutRef.current.nodes.find((n) => n.number === selNumber)
        if (!el?.ownerSVGElement || !node || inside(el, el.ownerSVGElement)) return
        canvas.current?.panTo(node.x + node.w / 2, node.y + node.h / 2)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [ready, selNumber])
  // процесс со связью, сохранённой на схеме, — в центр холста, когда он стал узлом (раскладка
  // могла переставить узлы)
  useEffect(() => {
    if (!revealing || revealed.current === revealing) return
    // запрос отработан, даже если процесс так и не стал узлом: более поздняя раскладка (другой
    // сценарий, «Скрыть неактивные») схему уже не сдвигает
    revealed.current = revealing
    const node = layout.nodes.find((n) => n.number === revealing.number)
    if (!node) return
    canvas.current?.panTo(node.x + node.w / 2, node.y + node.h / 2)
  }, [revealing, layout])
  /** Нажатие на пустое место холста снимает выбор (после перетаскивания нажатия нет). */
  const clickCanvas = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element
    if (target.closest('[data-process], [data-edge-hit], [data-floating]')) return
    if (edge || selNumber) clearSelection()
  }

  const loading = tree.isLoading || model.isLoading
  const error = tree.error ?? model.error
  const found = matched ? layout.nodes.filter((n) => matched.has(n.number)).length : 0
  const ownerId =
    url.owner.length > 0
      ? `position:${url.owner.join('\n')}`
      : textOwner
        ? `text:${textOwner}`
        : null
  const ownerClosed = owner !== null && closedOwner === ownerId
  /** список «Не связаны»: когда перечень загружен и такие процессы есть */
  const list = !loading && graph.unlinked.length > 0
  const entryFor = (id: string) => (entry?.panel === id ? entry.how : undefined)
  /** выход окна «Передать…»: удалён другим пользователем — окна нет */
  const transferOutput = transfer
    ? (outputs.find((o) => o.id === transfer.outputId && o.process_number === transfer.number) ??
      null)
    : null

  const panel = edge ? (
    <EdgePanel
      key={edge.id}
      edge={edge}
      flows={flows
        .filter((f): f is EdgeFlow => edge.flowIds.includes(f.id) && isEdgeFlow(f))
        .sort((a, b) => a.sort - b.sort || a.id - b.id)}
      index={index}
      conditionsOf={(flow) => conditionsText(flow.condition_value_ids ?? [], conditionsById)}
      inactive={selection.size > 0 ? activity.inactiveFlows : undefined}
      entry={entryFor(`edge:${edge.id}`)}
      onSelect={showProcess}
      onClose={() => closeEdge(edge.id)}
    />
  ) : panelNode ? (
    // key: панель другого узла — новая: выбор направления и глубины трассировки на неё не
    // переносится, фокус и прокрутка при открытии срабатывают заново
    <NodePanel
      key={panelNode.number}
      node={panelNode}
      linked={selNode !== null}
      index={index}
      points={lookup}
      scenario={nodeScenario}
      trace={selNode && url.trace ? { direction: url.trace, depth: url.depth } : null}
      entry={entryFor(`node:${panelNode.number}`)}
      focusSection={focusSection}
      onOpenCard={() => openCard(panelNode.number)}
      onAddFlow={
        canEdit ? (direction) => setFlowForm({ number: panelNode.number, direction }) : undefined
      }
      onTransfer={
        canEdit ? (outputId) => setTransfer({ number: panelNode.number, outputId }) : undefined
      }
      onTrace={setTrace}
      onClose={() => closeNode(panelNode.number)}
    />
  ) : pointsOpen ? (
    <PointsPanel
      points={points}
      links={links}
      index={index}
      active={url.cp}
      entry={entryFor('points')}
      onHighlight={highlightPoint}
      onSelect={showProcess}
      onDictionary={() => setDictionary(true)}
      onClose={() => {
        hold()
        setEntry(null)
        flushSync(() => setPointsOpen(false))
        focusToolbar('[data-points-panel]')
      }}
    />
  ) : checksOpen && checks ? (
    <ChecksPanel
      checks={checks}
      entry={entryFor('checks')}
      unusedLit={unusedLit}
      onUnused={(on) => {
        if (on) return highlightUnused(null)
        hold()
        setPick(null)
      }}
      onSelect={showCheck}
      onClose={() => {
        hold()
        setEntry(null)
        flushSync(() => setChecksOpen(false))
        focusToolbar('[data-checks-panel]')
      }}
    />
  ) : scenarioOpen ? (
    <ScenarioPanel
      conditions={conditions}
      scenarios={scenarios}
      lookup={conditionsById}
      selection={selection}
      applied={applied?.id ?? null}
      hide={url.hide}
      canEdit={canEdit}
      entry={entryFor('scenario')}
      onApply={applyScenario}
      onChoose={chooseValue}
      onHide={setHide}
      onDetach={detachScenario}
      onReset={resetScenario}
      onDictionary={() => setConditionsOpen(true)}
      onClose={() => {
        hold()
        setEntry(null)
        flushSync(() => setScenarioOpen(false))
        focusToolbar('[data-scenario-panel]')
      }}
    />
  ) : owner && !ownerClosed ? (
    <OwnerPanel
      label={owner.label}
      position={owner.position}
      groups={owner.groups}
      error={owner.error}
      scope={ownerScope}
      entry={entryFor('owner')}
      onScope={(next) => {
        hold()
        setScope(next)
      }}
      onSelect={showProcess}
      onClose={() => {
        hold()
        setEntry(null)
        // кнопка «Процессы владельца» появляется вместо панели — фокус переходит на неё
        flushSync(() => setClosedOwner(ownerId))
        focusToolbar('[data-owner-panel]')
      }}
    />
  ) : null

  function exitFull() {
    restoreFocus.current = true
    setViewOpen(false)
    setFull(false)
  }

  // возврат фокуса на «Во весь экран» после выхода
  useEffect(() => {
    if (full || !restoreFocus.current) return
    restoreFocus.current = false
    toolbar.current?.querySelector<HTMLElement>('[data-full-screen]')?.focus()
  }, [full])

  // Слой «Во весь экран» — модальный: фокус внутри, Tab по кругу, прокрутка фона заблокирована
  useModalLayer(layerRef, full)
  useEffect(() => {
    if (full) layerRef.current?.querySelector<HTMLElement>('[data-view-toggle]')?.focus()
  }, [full])

  // Esc: окно закрывается своим Esc; затем «Вид»; затем боковая панель (у неё свой Esc); затем
  // выход из режима. Слушатель — в фазе перехвата, чтобы «Вид» закрылся раньше панели.
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      if (viewOpen) {
        event.preventDefault()
        setViewOpen(false)
        layerRef.current?.querySelector<HTMLElement>('[data-view-toggle]')?.focus()
        return
      }
      if (panel !== null) return
      exitFull()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  return (
    <>
      <div className={page.head}>
        <span className="label">Процессы</span>
        <h2 className={page.title}>Процессная модель</h2>
      </div>

      {full ? null : (
        <Card className={page.toolbar}>
          <div ref={toolbar} className={page.row}>
            <Input
              className={styles.search}
              label="Поиск процесса"
              type="search"
              placeholder="Номер, код карты или название"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {matched ? (
              <span className={styles.status} role="status">
                {found > 0
                  ? `Найдено на схеме: ${found}`
                  : matchedUnlinked > 0
                    ? `Ничего не найдено на схеме · в списке «Не связаны»: ${matchedUnlinked}`
                    : 'Ничего не найдено'}
              </span>
            ) : null}
            <ModelControls
              options={options}
              mode={mode}
              value={value}
              onMode={setMode}
              onValue={setValue}
              canReset={highlight !== null || mode !== 'none'}
              onReset={reset}
              fields={fields}
              onField={setField}
              onAll={showAll}
              linked={linked && owner ? owner.label : null}
              points={points}
              links={links}
              onPointsPanel={() => {
                clearSelection()
                setEntry({ panel: 'points', how: 'keyboard' })
                setScenarioOpen(false)
                setChecksOpen(false)
                setPointsOpen(true)
              }}
              onDictionary={() => setDictionary(true)}
              onScenarioPanel={() => {
                clearSelection()
                setEntry({ panel: 'scenario', how: 'keyboard' })
                setPointsOpen(false)
                setChecksOpen(false)
                setScenarioOpen(true)
              }}
              scenarioStatus={
                applied
                  ? `Сценарий: ${applied.name}`
                  : selection.size > 0
                    ? `Выбрано условий: ${selection.size}`
                    : null
              }
              onConditions={() => setConditionsOpen(true)}
              onChecksPanel={() => {
                clearSelection()
                setEntry({ panel: 'checks', how: 'keyboard' })
                setPointsOpen(false)
                setScenarioOpen(false)
                setChecksOpen(true)
              }}
            />
            {owner &&
            (ownerClosed || edge || panelNode || pointsOpen || scenarioOpen || checksOpen) ? (
              // панель владельца закрыта или уступила место панели узла или стрелки: кнопка
              // снимает выбор и открывает её с фокусом на заголовке
              <Button
                variant="text"
                data-owner-panel=""
                onClick={() => {
                  clearSelection()
                  setEntry({ panel: 'owner', how: 'keyboard' })
                  setClosedOwner(null)
                  setPointsOpen(false)
                  setScenarioOpen(false)
                  setChecksOpen(false)
                }}
              >
                Процессы владельца
              </Button>
            ) : null}
            <Button
              disabled={layout.nodes.length === 0 || exporting}
              onClick={() => setPdfOpen(true)}
            >
              {exporting ? 'Формируем PDF…' : 'Выгрузить PDF'}
            </Button>
            <Button data-full-screen="" variant="secondary" onClick={() => setFull(true)}>
              Во весь экран
            </Button>
          </div>
          {/* стрелок нет во всей схеме, а не скрыты «Скрыть неактивные» */}
          {model.data && layout.nodes.length > 0 && graph.edges.length === 0 ? (
            <p className={styles.hint} role="note">
              Стрелок пока нет: связи есть только с внешней стороной, без второй стороны или с
              процессом, которого нет в перечне
            </p>
          ) : null}
        </Card>
      )}

      {error ? (
        <p className={page.error} role="alert">
          {errorText(error)}
        </p>
      ) : null}
      <div
        ref={layerRef}
        tabIndex={full ? -1 : undefined}
        className={full ? styles.full : undefined}
        role={full ? 'group' : undefined}
        aria-label={full ? 'Схема во весь экран' : undefined}
      >
        {full ? (
          <div className={styles.fullBar}>
            <Button
              data-view-toggle=""
              variant="secondary"
              aria-expanded={viewOpen}
              onClick={() => setViewOpen((open) => !open)}
            >
              Вид
            </Button>
            <Button data-full-exit="" variant="secondary" onClick={exitFull}>
              Выйти
            </Button>
            {viewOpen ? (
              <div className={styles.viewPopover}>
                <ViewSettings fields={fields} onField={setField} onAll={showAll} />
              </div>
            ) : null}
          </div>
        ) : null}
        <div
          ref={stage}
          className={cx(
            styles.stage,
            list && !full && styles.withList,
            panel !== null && styles.withPanel,
            full && styles.stageFull,
          )}
        >
          {list && !full ? (
            <UnlinkedList
              processes={graph.unlinked}
              tree={data}
              selected={selNumber}
              highlighted={unlinkedLit}
              points={fields.has('points') ? processPoints : null}
              unused={unusedByNumber}
              forceOpen={graph.nodes.length === 0}
              onSelect={(number, keyboard) => selectNode(number, keyboard)}
            />
          ) : null}
          <Card className={styles.canvas} onFocusCapture={reveal} onClick={clickCanvas}>
            {layout.nodes.length > 0 ? (
              <PanZoom
                ref={canvas}
                width={layout.width}
                height={layout.height}
                fitKey="model"
                start={layout.start}
                clearControls
                label="Схема процессной модели"
              >
                <ModelContent
                  layout={layout}
                  theme={screenTheme}
                  matched={matched}
                  active={active}
                  scenario={levelSc}
                  selectedNode={selNode?.number ?? null}
                  selectedEdge={edge?.id ?? null}
                  onSelect={(p, keyboard) => selectNode(p.number, keyboard)}
                  onSelectEdge={(e, keyboard) => selectEdge(e.id, keyboard)}
                  onUnused={(p) => highlightUnused(p.number)}
                  onMore={(number, section) => {
                    // `keyboard = true` и для мыши: фокус должен перейти внутрь панели — на раздел;
                    // `selectNode` сбрасывает раздел, поэтому он ставится после
                    selectNode(number, true)
                    // каждое нажатие — новый объект: фокус переносится и на тот же раздел
                    setFocusSection({ number, section })
                  }}
                />
              </PanZoom>
            ) : (
              <div className={page.state}>
                {loading
                  ? 'Загрузка схемы…'
                  : graph.nodes.length > 0
                    ? // все узлы скрыты «Скрыть неактивные»
                      'В выбранном сценарии нет активных связей'
                    : graph.unlinked.length === 0
                      ? 'Нет данных: загрузите карту бизнес-процессов в разделе «Загрузки».'
                      : 'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя'}
              </div>
            )}
          </Card>
          {panel}
        </div>
      </div>
      {layout.nodes.length > 0 && !full ? (
        <Card className={styles.legendCard}>
          <ModelLegend
            graph={shown}
            layout={layout}
            scenario={{ conditions: conditions.length > 0, selected: selection.size > 0 }}
          />
        </Card>
      ) : null}

      {/* key: при переключении процесса вкладка, режим и форма не переносятся */}
      {card ? (
        <ProcessCard
          key={card.number}
          process={card}
          initialTab={cardTab}
          onClose={() => openCard(null)}
          onOpen={openCard}
          onAddChild={setCreating}
        />
      ) : null}
      {flowForm && index.has(flowForm.number) ? (
        <LinkForm
          process={index.get(flowForm.number) as ProcessNode}
          direction={flowForm.direction}
          flows={flows}
          outputs={outputs}
          processes={processes}
          onSaved={() => flowSaved(flowForm.number)}
          onClose={() => setFlowForm(null)}
        />
      ) : null}
      {transfer && transferOutput ? (
        <OutputForm
          process={{ number: transfer.number }}
          mode="transfer"
          output={transferOutput}
          flows={flows}
          outputs={outputs}
          processes={processes}
          onClose={() => setTransfer(null)}
        />
      ) : null}
      {dictionary ? <ControlPointsDialog onClose={() => setDictionary(false)} /> : null}
      {conditionsOpen ? <ConditionsDialog onClose={() => setConditionsOpen(false)} /> : null}
      {pdfOpen ? (
        <PdfDialog
          view={fields.has('expanded') ? 'expanded' : 'compact'}
          paper={paper}
          parts={pdfParts}
          sectionsReasonOf={(format) => {
            const { sheet } = overviewSheet({
              graph: shown,
              layout,
              highlight: highlightInfo(),
              scenarioInfo,
              legendScenario,
              paper: format,
            })
            return sectionsReason(layout, sheet.area, sheet.scale)
          }}
          onExport={(format, parts) => void exportPdf(format, parts)}
          onClose={() => setPdfOpen(false)}
        />
      ) : null}
      {creating ? (
        <CreateProcessModal
          tree={data}
          parent={creating}
          onClose={() => setCreating(null)}
          onCreated={(number) => {
            setCreating(null)
            openCard(number)
          }}
        />
      ) : null}
    </>
  )
}
