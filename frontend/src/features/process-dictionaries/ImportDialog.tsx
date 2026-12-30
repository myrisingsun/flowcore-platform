import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  DICTIONARY_SHEETS,
  importDictionary,
  type DictionaryImportResult,
  type DictionaryKind,
} from '../../api/processModel'
import { invalidateProcessData } from '../../api/processes'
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
      : kind === 'stages'
        ? 'больше 50 этапов, 100 артефактов у гейта или 5000 документов в справочнике'
        : 'в справочнике больше 5000 записей',
  // «Этапы и гейты» (спринт 56)
  bad_stage_number: '«№» — целое число от 1',
  number_taken: 'этот номер уже у другого этапа',
  order_conflict: 'новый порядок нарушит этапы процессов — сначала измените их в карточках',
  empty_code: 'не указан код гейта',
  code_too_long: 'код гейта длиннее 20 символов',
  code_not_text:
    'Excel превратил код гейта в дату или число — задайте ячейке текстовый формат и введите код заново',
  no_stage: 'у нового гейта не указан этап',
  unknown_stage: 'такого этапа нет',
  stage_taken: 'у этапа уже есть другой гейт',
  decided_by_too_long: '«Кто принимает решение» длиннее 300 символов',
  unknown_gate: 'гейта с таким кодом нет',
  number_not_text:
    'номер процесса введён числом: Excel мог отбросить ноль (2.10 → 2.1) — задайте ячейке текстовый формат и введите номер заново',
  bad_process: 'некорректный номер процесса или это тип процессов',
  no_process: 'процесса-источника нет в перечне',
  bad_conditions: 'неизвестное условие или значение, или запись не по образцу',
})

const countsText = (
  c: { created: number; updated: number; unchanged: number },
  capital = false,
): string =>
  `${capital ? 'Новых' : 'новых'} — ${c.created}, изменённых — ${c.updated}, без изменений — ${c.unchanged}`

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
      await invalidateProcessData(queryClient)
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
        text={
          kind === 'stages'
            ? 'Листы «Этапы», «Гейты» и «Артефакты гейтов»: пустая ячейка — без изменений, непустая — перезаписывает. Ничего не удаляется.'
            : `Лист «${DICTIONARY_SHEETS[kind]}»: пустая ячейка — без изменений, непустая — перезаписывает.`
        }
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
          {preview.result.sheets ? (
            <ul className={styles.valueList} aria-label="Изменения по листам">
              {preview.result.sheets.map((s) => (
                <li key={s.sheet}>
                  «{s.sheet}»: {countsText(s)}
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.impact}>{countsText(preview.result, true)}</p>
          )}
          {errors.length > 0 ? (
            <>
              <p className={styles.error}>В файле ошибки — ничего не записано.</p>
              <ul className={styles.valueList} aria-label="Ошибки строк">
                {errors.map((e, i) => (
                  <li key={`${e.sheet ?? ''}-${e.row}-${e.code}-${i}`}>
                    {e.sheet ? `Лист «${e.sheet}», строка ${e.row}` : `Строка ${e.row}`}:{' '}
                    {labels[e.code] ?? e.code}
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
