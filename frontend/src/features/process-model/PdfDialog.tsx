import { useState } from 'react'
import { Button, Modal, Select } from '../../components'
import type { PaperFormat } from '../orgchart/pdf/pages'
import page from '../processes/Processes.module.css'
import type { ModelPdfParts } from './pdf/exportModelPdf'
import type { SectionsReason } from './pdf/pages'
import styles from './ProcessModel.module.css'

const PAPER_OPTIONS = [
  { value: 'a3', label: 'A3' },
  { value: 'a2', label: 'A2' },
]

/** Подсказка о листах по участкам для выбранного формата — с настоящей причиной, если их не будет. */
function sectionsHint(
  view: 'compact' | 'expanded',
  format: PaperFormat,
  reasonOf: (paper: PaperFormat) => SectionsReason | null,
): string {
  const reason = reasonOf(format)
  if (reason === null)
    return 'Листы по участкам — схема в читаемом масштабе по колонкам, стрелки между участками — заглушками с кодами процессов.'
  if (reason === 'readable')
    return 'Схема читается на обзорном листе — отдельных листов по участкам не будет.'
  // на A2 участки будут — достаточно формата; иначе схему увеличит только меньшая высота
  const larger =
    format === 'a3' && reasonOf('a2') !== 'tall'
      ? 'Чтобы увеличить схему, выберите формат A2.'
      : view === 'compact'
        ? // в сжатом виде переключателей нет, владелец показан всегда
          'Чтобы уменьшить высоту схемы, скройте неактивные процессы сценарием («Скрыть неактивные»).'
        : 'Чтобы уменьшить высоту схемы, выберите вид «Сжатый» или выключите «Владелец» / «Входы и выходы» в «Показывать на схеме», либо скройте неактивные процессы сценарием («Скрыть неактивные»).'
  return `Схема высокая: листы по участкам режут её только по колонкам и не крупнее обзорного листа ${format.toUpperCase()} по высоте — отдельных листов не будет. ${larger}`
}

/**
 * Окно «Выгрузить PDF» процессной модели (спринт 40, ADR-30): формат и состав — обзорный лист
 * (всегда), листы по участкам, приложения. Выбор — только в состоянии страницы; PDF — в текущем
 * состоянии схемы.
 */
export function PdfDialog({
  view,
  paper,
  parts,
  sectionsReasonOf,
  onExport,
  onClose,
}: {
  /** вид узла на экране (ADR-34): от него зависит совет о высоте схемы */
  view: 'compact' | 'expanded'
  paper: PaperFormat
  parts: ModelPdfParts
  /** будут ли листы по участкам на формате: null — будут, иначе причина (`sectionsReason`) */
  sectionsReasonOf: (paper: PaperFormat) => SectionsReason | null
  onExport: (paper: PaperFormat, parts: ModelPdfParts) => void
  onClose: () => void
}) {
  const [format, setFormat] = useState(paper)
  const [chosen, setChosen] = useState(parts)
  const check = (key: keyof ModelPdfParts, label: string) => (
    <label className={page.check}>
      <input
        type="checkbox"
        checked={chosen[key]}
        onChange={(event) => setChosen({ ...chosen, [key]: event.target.checked })}
      />
      {label}
    </label>
  )
  return (
    <Modal
      open
      title="Выгрузить PDF"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button onClick={() => onExport(format, chosen)}>Выгрузить</Button>
        </>
      }
    >
      <Select
        label="Формат"
        value={format}
        options={PAPER_OPTIONS}
        onChange={(event) => setFormat(event.target.value as PaperFormat)}
      />
      <fieldset className={styles.pdfParts}>
        <legend className="label">Состав</legend>
        <label className={page.check}>
          <input type="checkbox" checked disabled />
          Обзорный лист
        </label>
        {check('sections', 'Листы по участкам')}
        {check('appendices', 'Приложения')}
      </fieldset>
      <p className={page.muted} data-sections-hint>
        {sectionsHint(view, format, sectionsReasonOf)}
      </p>
      <p className={page.muted}>
        Приложения — таблицы «Входы и выходы» и «Контрольные точки» всей модели.
      </p>
    </Modal>
  )
}
