import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  DICTIONARY_SHEETS,
  importDictionary,
  PMK,
  type DictionaryImportResult,
  type DictionaryKind,
} from '../../api/processModel'
import { ApiError } from '../../api/client'
import { errorText } from '../../api/reference'
import { Button, Modal, useToast } from '../../components'
import { DropZone } from '../imports/DropZone'
import styles from './ProcessDictionaries.module.css'

/** Подписи кодов ошибок строк; значения ячеек не показываются. */
const rowErrorLabels = (kind: DictionaryKind): Record<string, string> => ({
  empty_name: 'не указано название',
  name_too_long: 'название слишком длинное',
  bad_kind: 'неизвестный вид',
  description_too_long: 'описание длиннее 2000 символов',
  separators: 'недопустимые разделители в названии',
  conflict: 'у записи в разных строках разные значения',
  limit:
    kind === 'conditions'
      ? 'больше 100 условий или 50 значений у условия'
      : 'в справочнике больше 5000 записей',
})

/**
 * Окно загрузки справочника из Excel: файл → предпросмотр (`dry_run`) → «Применить» тем же файлом.
 * Ошибка в любой строке — применить нельзя, ничего не записывается.
 */
export function ImportDialog({ kind, onClose }: { kind: DictionaryKind; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [progress, setProgress] = useState<number | null>(null)
  const [preview, setPreview] = useState<{ file: File; result: DictionaryImportResult } | null>(
    null,
  )

  const check = useMutation({
    mutationFn: (file: File) =>
      importDictionary(kind, file, true, setProgress).then((result) => ({ file, result })),
    onMutate: () => {
      setPreview(null)
      apply.reset()
    },
    onSuccess: setPreview,
    onSettled: () => setProgress(null),
  })
  const apply = useMutation({
    mutationFn: (file: File) => importDictionary(kind, file, false, setProgress),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PMK.model })
      toast.show('Справочник обновлён')
      onClose()
    },
    onSettled: () => setProgress(null),
  })

  const labels = rowErrorLabels(kind)
  const applyRowErrors = apply.error instanceof ApiError ? apply.error.rowErrors : []
  const errors = [...(preview?.result.errors ?? []), ...applyRowErrors]
  const error = check.error ?? apply.error

  return (
    <Modal
      open
      wide
      title={`Загрузка: ${DICTIONARY_SHEETS[kind]}`}
      onClose={onClose}
      actions={
        <>
          <Button
            disabled={!preview || errors.length > 0 || apply.isPending}
            onClick={() => preview && apply.mutate(preview.file)}
          >
            Применить
          </Button>
          <Button variant="text" onClick={onClose}>
            Закрыть
          </Button>
        </>
      }
    >
      <DropZone
        hint="Excel"
        title={DICTIONARY_SHEETS[kind]}
        text={`Лист «${DICTIONARY_SHEETS[kind]}»: пустая ячейка — без изменений, непустая — перезаписывает.`}
        progress={progress}
        disabled={apply.isPending}
        onFile={(file) => check.mutate(file)}
      />
      {error ? (
        <p role="alert" className={styles.error}>
          {errorText(error)}
        </p>
      ) : null}
      {preview ? (
        <section aria-label="Предпросмотр загрузки" className={styles.section}>
          <p className={styles.impact}>
            Новых — {preview.result.created}, изменённых — {preview.result.updated}, без изменений —{' '}
            {preview.result.unchanged}
          </p>
          {errors.length > 0 ? (
            <>
              <p className={styles.error}>В файле ошибки — ничего не записано.</p>
              <ul className={styles.valueList} aria-label="Ошибки строк">
                {errors.map((e, i) => (
                  <li key={`${e.row}-${e.code}-${i}`}>
                    Строка {e.row}: {labels[e.code] ?? e.code}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
    </Modal>
  )
}
