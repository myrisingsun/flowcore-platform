import { downloadFile } from './client'
import type { ContourCode } from './contour'
import { downloadItTemplate } from './it'
import { downloadLinksTemplate } from './legal'
import { downloadProcessesXlsx } from './processes'
import { downloadDictionaryTemplate } from './processModel'
import { downloadOrgTemplate } from './reference'
import type { paths } from './schema'

/** Виды примеров `GET /imports/examples/{kind}` (спринт 54). */
export type ExampleKind =
  paths['/api/v1/imports/examples/{kind}']['get']['parameters']['path']['kind']
/** У схемы процесса есть только пример: шаблона нет. */
export type TemplateKind = Exclude<ExampleKind, 'diagram'>

const MC_EXAMPLES: ExampleKind[] = [
  'org',
  'processes',
  'it-systems',
  'legal',
  'artifacts',
  'parties',
  'points',
  'conditions',
  'stages',
  'risks',
  'diagram',
]

/** Примеры контура; матрица и запрос — только там, где есть методика расчёта (иначе 404). */
export const EXAMPLE_KINDS: Record<ContourCode, ExampleKind[]> = {
  developer: [...MC_EXAMPLES, 'fm', 'request'],
  mc: MC_EXAMPLES,
}

const TEMPLATES: Record<TemplateKind, () => Promise<void>> = {
  org: downloadOrgTemplate,
  processes: downloadProcessesXlsx,
  fm: () => downloadFile('/imports/fm/template.xlsx', 'Шаблон_Функциональная_матрица.xlsx'),
  'it-systems': downloadItTemplate,
  legal: downloadLinksTemplate,
  artifacts: () => downloadDictionaryTemplate('artifacts'),
  parties: () => downloadDictionaryTemplate('parties'),
  points: () => downloadDictionaryTemplate('points'),
  conditions: () => downloadDictionaryTemplate('conditions'),
  stages: () => downloadDictionaryTemplate('stages'),
  risks: () => downloadFile('/risk/imports/template.xlsx', 'Шаблон_Матрица_рисков.xlsx'),
  request: () => downloadFile('/requests/template.docx', 'Шаблон_Запрос.docx'),
}

/** Шаблон загрузки; имя файла приходит от сервера. */
export const downloadTemplate = (kind: TemplateKind): Promise<void> => TEMPLATES[kind]()

const EXTENSIONS: Partial<Record<ExampleKind, string>> = { request: 'docx', diagram: 'bpmn' }

/** Заполненный пример — вымышленная организация; имя файла приходит от сервера. */
export const downloadExample = (kind: ExampleKind): Promise<void> =>
  downloadFile(`/imports/examples/${kind}`, `Пример.${EXTENSIONS[kind] ?? 'xlsx'}`)
