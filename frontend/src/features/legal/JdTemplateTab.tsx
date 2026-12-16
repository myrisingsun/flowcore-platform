import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  downloadJdTemplate,
  fetchJdTemplate,
  fetchJdVersions,
  LK,
  putJdSections,
  uploadJdTemplate,
  type JdSections,
  type JdTemplate,
} from '../../api/legal'
import { errorText } from '../../api/reference'
import { Button, Card, Modal, TextArea, useToast } from '../../components'
import { fmtDateTime } from '../home/format'
import { DropZone } from '../imports/DropZone'
import { useDownload } from '../useDownload'
import { text } from './model'
import styles from './Legal.module.css'
import { useCanEdit } from '../useCanEdit'

const DOCX_ACCEPT = '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const sectionsSchema = z.object({
  general: text(20000),
  rights: text(20000),
  responsibility: text(20000),
})

const SECTION_FIELDS: Array<{ key: keyof JdSections; label: string }> = [
  { key: 'general', label: 'Общие положения' },
  { key: 'rights', label: 'Права' },
  { key: 'responsibility', label: 'Ответственность' },
]

/**
 * Новая версия формы: текущая — из ответа, список версий перечитывается. Ключи кэша (с контуром)
 * берутся при рендере, до запроса: ответ, пришедший после смены контура, не попадёт в кэш
 * другого контура (ADR-08).
 */
function useApplyTemplate() {
  const queryClient = useQueryClient()
  const templateKey = LK.template
  const versionsKey = LK.versions
  return async (template: JdTemplate) => {
    queryClient.setQueryData(templateKey, template)
    await queryClient.invalidateQueries({ queryKey: versionsKey })
  }
}

/**
 * Общие разделы ДИ — текстом, по строке на пункт; «Сохранить» создаёт версию формы. onDirty —
 * есть несохранённые правки (загрузка формы их спрашивает: новая версия берёт сохранённые
 * разделы).
 */
function SectionsForm({
  sections,
  onDirty,
}: {
  sections: JdSections
  onDirty: (dirty: boolean) => void
}) {
  const canEdit = useCanEdit()
  const toast = useToast()
  const apply = useApplyTemplate()
  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<JdSections>({ resolver: zodResolver(sectionsSchema), defaultValues: sections })
  useEffect(() => onDirty(isDirty), [isDirty, onDirty])
  const save = useMutation({
    mutationFn: putJdSections,
    onSuccess: async (template) => {
      await apply(template)
      toast.show(`Разделы сохранены, версия ${template.version}`)
    },
  })
  return (
    <form
      className={styles.form}
      aria-label="Разделы формы"
      noValidate
      onSubmit={handleSubmit((values) => save.mutate(values))}
    >
      {SECTION_FIELDS.map(({ key, label }) => (
        <TextArea
          key={key}
          label={label}
          rows={6}
          hint={canEdit ? 'По строке на пункт.' : undefined}
          readOnly={!canEdit}
          error={errors[key]?.message}
          {...register(key)}
        />
      ))}
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      {canEdit ? (
        <div className={styles.actions}>
          <Button type="submit" disabled={save.isPending || !isDirty}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

/**
 * Вкладка «Форма ДИ»: текущая версия, скачать DOCX, загрузить новую (форма с неизвестной
 * меткой или макросом — 422 с перечнем от сервера), общие разделы, метки и версии формы.
 */
export function JdTemplateTab() {
  const canEdit = useCanEdit()
  const toast = useToast()
  const download = useDownload()
  const apply = useApplyTemplate()
  const [progress, setProgress] = useState<number | null>(null)
  const [sectionsDirty, setSectionsDirty] = useState(false)
  // файл, выбранный при несохранённых разделах: ждёт подтверждения
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const template = useQuery({ queryKey: LK.template, queryFn: fetchJdTemplate })
  const versions = useQuery({ queryKey: LK.versions, queryFn: fetchJdVersions })
  const upload = useMutation({
    mutationFn: (file: File) => uploadJdTemplate(file, setProgress),
    onSuccess: async (data) => {
      await apply(data)
      toast.show(`Загружена форма, версия ${data.version}`)
    },
    onSettled: () => setProgress(null),
  })

  if (template.isLoading)
    return (
      <p className={styles.muted} role="status">
        Загрузка…
      </p>
    )
  if (!template.data)
    return (
      <p role="alert" className={styles.error}>
        {errorText(template.error)}
      </p>
    )
  const current = template.data

  return (
    <div className={styles.panel}>
      <Card>
        <section className={styles.section} aria-label="Типовая форма ДИ">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>Типовая форма ДИ</h3>
            <Button
              variant="secondary"
              disabled={download.pending}
              onClick={() => download.run(downloadJdTemplate)}
            >
              {download.pending ? 'Готовим файл…' : 'Скачать форму'}
            </Button>
          </div>
          <p className={styles.status}>
            Версия {current.version} · {current.file_name} · {fmtDateTime(current.created_at)}
          </p>
          {canEdit ? (
            <DropZone
              title="Загрузить новую форму"
              hint="Форма ДИ"
              text="Перетащите файл .docx сюда или выберите на компьютере. До 5 МБ, без макросов, внешних связей, внедрённых объектов и исправлений; поля Word, кроме номеров страниц, заменяются их текстом; метки — только из списка ниже. Автор, примечания и свойства документа не сохраняются, тексты разделов остаются прежними."
              accept={DOCX_ACCEPT}
              progress={progress}
              error={upload.error ? errorText(upload.error) : null}
              onFile={(file) => (sectionsDirty ? setPendingFile(file) : upload.mutate(file))}
            />
          ) : null}
        </section>
      </Card>

      <Card>
        <section className={styles.section} aria-label="Общие разделы">
          <h3 className={styles.sectionTitle}>Общие разделы</h3>
          <p className={styles.hint}>
            {canEdit
              ? 'Одинаковы для всех должностных инструкций. Сохранение создаёт новую версию формы.'
              : 'Одинаковы для всех должностных инструкций.'}
          </p>
          <SectionsForm
            key={current.version}
            sections={current.sections}
            onDirty={setSectionsDirty}
          />
        </section>
      </Card>

      <Card>
        <section className={styles.section} aria-label="Метки">
          <h3 className={styles.sectionTitle}>Метки формы</h3>
          <p className={styles.hint}>
            Метки, которые можно поставить в тексте формы; другие метки форма не принимает. Списки
            выводятся циклом по абзацам, как в форме по умолчанию: абзацы{' '}
            <code className={styles.mark}>{'{%p for item in functions %}'}</code>,{' '}
            <code className={styles.mark}>{'{{ item }}'}</code> и{' '}
            <code className={styles.mark}>{'{%p endfor %}'}</code>.
          </p>
          <ul className={styles.marks} aria-label="Метки формы">
            {current.marks.map((mark) => (
              <li key={mark.name} className={styles.markItem}>
                <code className={styles.mark}>{`{{ ${mark.name} }}`}</code>
                <span className={styles.markText}>{mark.description}</span>
              </li>
            ))}
          </ul>
        </section>
      </Card>

      <Modal
        open={pendingFile !== null}
        title="Загрузить форму без сохранения разделов?"
        onClose={() => setPendingFile(null)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setPendingFile(null)}>
              Продолжить правку
            </Button>
            <Button
              onClick={() => {
                if (pendingFile) upload.mutate(pendingFile)
                setPendingFile(null)
              }}
            >
              Загрузить без сохранения
            </Button>
          </>
        }
      >
        <p className={styles.muted}>
          Несохранённые правки общих разделов будут потеряны: новая версия формы берёт сохранённые
          тексты разделов. Чтобы их не потерять, сначала сохраните разделы.
        </p>
      </Modal>

      <Card>
        <section className={styles.section} aria-label="Версии">
          <h3 className={styles.sectionTitle}>Версии формы</h3>
          {versions.error ? (
            <p role="alert" className={styles.error}>
              {errorText(versions.error)}
            </p>
          ) : null}
          {versions.data ? (
            <ul className={styles.versions} aria-label="Версии формы">
              {versions.data.map((v) => (
                <li key={v.version} className={styles.version}>
                  <span className={styles.versionNumber}>Версия {v.version}</span>
                  <span>{v.file_name}</span>
                  <span className={styles.muted}>
                    {fmtDateTime(v.created_at)} · {v.created_by ?? 'форма по умолчанию'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </Card>
    </div>
  )
}
