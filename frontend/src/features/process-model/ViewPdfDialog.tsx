import { useState } from 'react'
import { Button, Modal, Select } from '../../components'
import type { PaperFormat } from '../orgchart/pdf/pages'
import page from '../processes/Processes.module.css'
import { PAPER_OPTIONS } from './pdf/paper'

/** Окно «Выгрузить PDF» сетки и матрицы (спринт 62): формат, как у графа, и что попадёт в файл. */
export function ViewPdfDialog({
  raci,
  searching,
  paper,
  onExport,
  onClose,
}: {
  /** матрица RACI; иначе — сетка */
  raci: boolean
  /** введён поиск */
  searching: boolean
  paper: PaperFormat
  onExport: (paper: PaperFormat) => void
  onClose: () => void
}) {
  const [format, setFormat] = useState(paper)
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
          <Button onClick={() => onExport(format)}>Выгрузить</Button>
        </>
      }
    >
      <Select
        label="Формат"
        value={format}
        options={PAPER_OPTIONS}
        onChange={(event) => setFormat(event.target.value as PaperFormat)}
      />
      <p className={page.muted}>
        {raci
          ? 'В файле — вся матрица: выбранные уровень, строки, участники и сценарий, пустые столбцы, если они показаны. Большая матрица займёт несколько листов.'
          : 'В файле — вся сетка: строки, раскрытые узлы и сценарий, как на экране. Большая сетка займёт несколько листов.'}
      </p>
      {searching ? <p className={page.muted}>Поиск на файл не влияет.</p> : null}
    </Modal>
  )
}
