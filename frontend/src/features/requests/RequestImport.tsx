import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import {
  parseRequestFile,
  requestErrorText,
  type ParamsSchema,
  type RequestDraft,
} from '../../api/requests'
import { Button, Card, Modal } from '../../components'
import { DropZone } from '../imports/DropZone'
import { TemplateButtons } from '../imports/TemplateButtons'
import { PHASES_NOTE } from './phasesNote'
import styles from './Requests.module.css'

const ACCEPT =
  '.docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** Подписи реквизитов для списка нераспознанного (коды P, F, K — из схемы). */
const FIELD_LABELS: Record<string, string> = {
  request_date: 'Дата запроса',
  initiator: 'Инициатор',
  basis: 'Основание',
  object_name: 'Наименование объекта',
  object_type: 'Тип объекта',
  milestones: 'Вехи КСГ',
  special_conditions: 'Особые условия',
  K: 'K · Коэффициент одновременности',
}

function fieldLabel(field: string, schema: ParamsSchema): string {
  const param = [...schema.object_params, ...schema.phases].find((p) => p.code === field)
  return param ? `${param.code} · ${param.name}` : (FIELD_LABELS[field] ?? field)
}

export interface RequestImportProps {
  schema: ParamsSchema
  /** Есть ли в форме введённые значения — тогда перед заменой спрашиваем подтверждение. */
  hasInput: () => boolean
  onApply: (draft: RequestDraft) => void
  /** Отмечена ли в форме хотя бы одна фаза: в файле их нет, без них прирост занижен. */
  hasPhases: boolean
  onGoToPhases: () => void
}

/** Загрузка заполненной формы запроса (DOCX/PDF): черновик подставляется в форму, не сохраняется. */
export function RequestImport({
  schema,
  hasInput,
  onApply,
  hasPhases,
  onGoToPhases,
}: RequestImportProps) {
  const [progress, setProgress] = useState<number | null>(null)
  const [pending, setPending] = useState<RequestDraft | null>(null)
  const [applied, setApplied] = useState<RequestDraft | null>(null)

  const apply = (draft: RequestDraft) => {
    onApply(draft)
    setApplied(draft)
    setPending(null)
  }

  const parse = useMutation({
    mutationFn: (file: File) => parseRequestFile(file, setProgress),
    onSuccess: (draft) => (hasInput() ? setPending(draft) : apply(draft)),
    onSettled: () => setProgress(null),
  })

  const codes = new Set(schema.object_params.map((p) => p.code))
  const recognizedParams = applied ? applied.recognized.filter((code) => codes.has(code)).length : 0
  const milestones = applied ? Object.values(applied.milestones ?? {}).length : 0

  return (
    <>
      <DropZone
        hint="Автозаполнение"
        title="Загрузить заполненный запрос (DOCX или PDF)"
        text="Перетащите файл .docx или .pdf (до 10 МБ) сюда или выберите на компьютере. Значения подставятся в форму — проверьте их и сохраните запрос."
        accept={ACCEPT}
        progress={progress}
        error={parse.error ? requestErrorText(parse.error) : null}
        onFile={(file) => {
          setProgress(0)
          parse.mutate(file)
        }}
      />
      <TemplateButtons template="request" example="request" />

      {applied ? (
        <Card className={styles.importSummary}>
          <p className={styles.sub} role="status">
            Распознано {recognizedParams} из {schema.object_params.length} параметров, вех:{' '}
            {milestones}. Запрос не сохранён — проверьте значения и нажмите «Сохранить».
          </p>
          {hasPhases ? null : (
            <div className={styles.note}>
              <span className={styles.noteDot} />
              <div className={styles.phasesNote}>
                <p role="status">{PHASES_NOTE}</p>
                <Button variant="secondary" onClick={onGoToPhases}>
                  Перейти к фазам
                </Button>
              </div>
            </div>
          )}
          {applied.unrecognized.length > 0 ? (
            <div className={styles.importList}>
              <span className="label">Не распознано — заполните вручную</span>
              <ul aria-label="Нераспознанные поля">
                {applied.unrecognized.map((item) => (
                  <li key={`${item.field}-${item.raw}`} className={styles.note}>
                    <span className={styles.noteDot} />
                    <span>
                      {fieldLabel(item.field, schema)}
                      {item.raw ? `: «${item.raw}»` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
      ) : null}

      <Modal
        open={pending !== null}
        title="Заменить введённые значения?"
        onClose={() => setPending(null)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setPending(null)}>
              Отмена
            </Button>
            <Button onClick={() => pending && apply(pending)}>Заменить</Button>
          </>
        }
      >
        <p className={styles.sub}>
          В форме уже есть данные. Значения из файла заменят их полностью; поля, которых нет в
          файле, станут пустыми.
        </p>
      </Modal>
    </>
  )
}
