import {
  downloadExample,
  downloadTemplate,
  EXAMPLE_KINDS,
  type ExampleKind,
  type TemplateKind,
} from '../../api/templates'
import { Button } from '../../components'
import { useContour } from '../contour/useContour'
import { useCanEdit } from '../useCanEdit'
import { useDownload } from '../useDownload'
import { EXAMPLE_NOTE } from './exampleNote'
import styles from './Imports.module.css'

/**
 * Шаблоны не для гостя: `org`, `fm` и `risks` сервер отдаёт только с правом правки (403),
 * остальные нужны только для загрузки, которой у гостя нет.
 */
const EDIT_ONLY: TemplateKind[] = ['org', 'fm', 'risks', 'processes', 'it-systems', 'legal']

function DownloadButton({
  label,
  describedBy,
  onDownload,
}: {
  label: string
  describedBy?: string
  onDownload: () => Promise<void>
}) {
  const download = useDownload()
  return (
    <Button
      variant="secondary"
      disabled={download.pending}
      aria-describedby={describedBy}
      onClick={() => download.run(onDownload)}
    >
      {download.pending ? 'Готовим файл…' : label}
    </Button>
  )
}

export interface TemplateButtonsProps {
  template?: TemplateKind
  example?: ExampleKind
  /**
   * Предупреждение о примере; `false` — когда оно одно на группу кнопок или пример удаляется
   * там же (схема процесса).
   */
  note?: boolean
  /** id заголовка загрузки: описание кнопок, когда на странице их несколько пар. */
  describedBy?: string
}

/** «Скачать шаблон» и «Скачать пример» у загрузки; недоступного роли или контуру — нет. */
export function TemplateButtons({
  template,
  example,
  note = true,
  describedBy,
}: TemplateButtonsProps) {
  const { code } = useContour()
  const canEdit = useCanEdit()
  const hasTemplate = template !== undefined && (canEdit || !EDIT_ONLY.includes(template))
  const hasExample = example !== undefined && EXAMPLE_KINDS[code].includes(example)
  if (!hasTemplate && !hasExample) return null
  return (
    <div className={styles.files}>
      <div className={styles.fileButtons}>
        {hasTemplate ? (
          <DownloadButton
            label="Скачать шаблон"
            describedBy={describedBy}
            onDownload={() => downloadTemplate(template)}
          />
        ) : null}
        {hasExample ? (
          <DownloadButton
            label="Скачать пример"
            describedBy={describedBy}
            onDownload={() => downloadExample(example)}
          />
        ) : null}
      </div>
      {hasExample && note ? <p className={styles.note}>{EXAMPLE_NOTE}</p> : null}
    </div>
  )
}
