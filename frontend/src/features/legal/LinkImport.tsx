import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { LK, uploadLinks, type LegalLinkReport } from '../../api/legal'
import { errorText } from '../../api/reference'
import { Card, Metric } from '../../components'
import { DropZone } from '../imports/DropZone'
import { TemplateButtons } from '../imports/TemplateButtons'
import { useCanEdit } from '../useCanEdit'
import { rowsText } from './model'
import styles from './Legal.module.css'

/** Списки строк отчёта: что произошло и как поступила загрузка. */
const ROW_LISTS: Array<{
  field: 'not_found' | 'conflicts' | 'key_mismatch'
  title: string
  hint: string
}> = [
  {
    field: 'not_found',
    title: 'Не найдены в оргструктуре',
    hint: 'Управленческой должности строки нет в текущей оргструктуре — новая связь не установлена.',
  },
  {
    field: 'conflicts',
    title: 'Конфликты',
    hint: 'Юридическая должность указана в нескольких строках с разными управленческими — связь взята из первой строки.',
  },
  {
    field: 'key_mismatch',
    title: 'Ключ не совпал с названием',
    hint: 'Служебный ключ указывает на другую должность, чем столбцы «Департамент / Блок / Управленческая должность», — связь взята по ключу.',
  },
]

function LinkReport({ report }: { report: LegalLinkReport }) {
  const changes = report.added + report.updated + report.deactivated + report.links_changed
  const lists = ROW_LISTS.filter((list) => report[list.field].length > 0)
  return (
    <section aria-label="Отчёт загрузки файла связки" className={styles.report}>
      {changes === 0 ? (
        <p className={styles.status} role="status">
          Изменений нет
        </p>
      ) : null}
      <div className={styles.metrics}>
        <Metric label="Добавлено" value={report.added} />
        <Metric label="Обновлено" value={report.updated} />
        <Metric label="Неактивно" value={report.deactivated} />
        <Metric label="Связей изменено" value={report.links_changed} />
        <Metric label="Дубли" value={report.duplicates} />
      </div>
      {report.management_only > 0 ? (
        <p className={styles.muted}>
          Строк без юридической должности (пропущены): {report.management_only}
        </p>
      ) : null}
      {lists.length > 0 ? (
        <ul className={styles.rowLists}>
          {lists.map((list) => (
            <li key={list.field} className={styles.rowList}>
              <span className={styles.rowListHead}>
                <span className={styles.rowListTitle}>{list.title}</span>
                <span className={styles.rows} data-rows>
                  {rowsText(report[list.field])}
                </span>
              </span>
              <span className={styles.muted}>{list.hint}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/**
 * Файл связки (спринт 29): «Скачать шаблон» — заполненный из текущей оргструктуры и уже
 * заведённых должностей; загрузка — отчёт со счётчиками и номерами строк. Файл главный для
 * связей; должности, заведённые вручную, загрузка не деактивирует. Гостю — только пример.
 */
export function LinkImport({
  report,
  onReport,
}: {
  /** Отчёт последней загрузки — состояние страницы (переживает смену вкладки) */
  report: LegalLinkReport | null
  onReport: (report: LegalLinkReport | null) => void
}) {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const [progress, setProgress] = useState<number | null>(null)
  const upload = useMutation({
    mutationFn: (file: File) => uploadLinks(file, setProgress),
    onSuccess: async (data) => {
      onReport(data.report)
      await queryClient.invalidateQueries({ queryKey: LK.all })
    },
    onSettled: () => setProgress(null),
  })

  return (
    <Card>
      <section className={styles.section} aria-label="Файл связки">
        <h3 className={styles.sectionTitle}>Файл связки</h3>
        {canEdit ? (
          <>
            <p className={styles.hint}>
              Строка файла — юридическая должность и её управленческая. Шаблон заполнен из текущей
              оргструктуры: для управленческих должностей без юридических есть пустые строки. Связи
              берутся из файла; строки без юридической должности пропускаются.
            </p>
            <DropZone
              title="Файл связки должностей"
              hint="Загрузка из Excel"
              progress={progress}
              error={upload.error ? errorText(upload.error) : null}
              onFile={(file) => {
                onReport(null)
                upload.mutate(file)
              }}
            />
          </>
        ) : (
          <p className={styles.hint}>
            Строка файла — юридическая должность и её управленческая. Файл загружают администратор и
            пользователь.
          </p>
        )}
        <TemplateButtons template="legal" example="legal" />
        {report ? <LinkReport report={report} /> : null}
      </section>
    </Card>
  )
}
