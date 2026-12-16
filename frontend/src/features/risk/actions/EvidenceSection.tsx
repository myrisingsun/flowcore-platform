import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../../api/client'
import { errorText } from '../../../api/reference'
import {
  addEvidenceLink,
  deleteEvidence,
  downloadEvidence,
  fetchAction,
  RAK,
  uploadEvidence,
  type RiskActionCard,
  type RiskEvidence,
} from '../../../api/riskActions'
import { RMK } from '../../../api/riskMatrix'
import { Button, Card, Input, Modal, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { DropZone } from '../../imports/DropZone'
import { useDownload } from '../../useDownload'
import { dash, dateTimeRu, orNull } from '../matrix/model'
import { ErrorLine } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { EVIDENCE_ACCEPT, EVIDENCE_MAX_BYTES, NO_FIO_HINT, sizeRu } from './model'
import { useCanEdit } from '../../useCanEdit'

const TOO_BIG = 'Размер файла превышает 20 МБ'

/** Доказательства исполнения (FR-A-01): файл ≤ 20 МБ или ссылка; скачивание и удаление. */
export function EvidenceSection({ card }: { card: RiskActionCard }) {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const toast = useToast()
  const download = useDownload()
  const [progress, setProgress] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<RiskEvidence | null>(null)
  const editable = !card.merged_into && canEdit

  // Доказательство меняет «результат» меры (переход в «Выполнено»): карточку — заново.
  const refresh = async () => {
    await queryClient.fetchQuery({
      queryKey: RAK.card(card.code),
      queryFn: () => fetchAction(card.code),
      staleTime: 0,
    })
    await queryClient.invalidateQueries({ queryKey: RAK.journal(card.code) })
    await queryClient.invalidateQueries({ queryKey: RMK.all, refetchType: 'none' })
  }

  const upload = useMutation({
    mutationFn: (file: File) => uploadEvidence(card.code, file, setProgress),
    onSuccess: async (evidence) => {
      setUploadError(null)
      await refresh()
      toast.show(`Файл «${evidence.file_name ?? ''}» загружен`)
    },
    onError: (error) =>
      setUploadError(
        error instanceof ApiError && error.status === 413 ? TOO_BIG : errorText(error),
      ),
    onSettled: () => setProgress(null),
  })

  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Доказательства">
        <h3 className={matrixStyles.sectionTitle}>Доказательства</h3>
        <ResponsiveTable<RiskEvidence>
          id="risk.action.evidence"
          rows={card.evidence}
          rowKey={(row) => String(row.id)}
          emptyText="Доказательств нет"
          columns={[
            {
              key: 'what',
              header: 'Файл или ссылка',
              required: true,
              render: (row) =>
                row.kind === 'link' && row.url ? (
                  <a href={row.url} target="_blank" rel="noopener noreferrer">
                    {row.title || row.url}
                  </a>
                ) : (
                  <Button
                    variant="text"
                    disabled={download.pending}
                    onClick={() => void download.run(() => downloadEvidence(card.code, row))}
                  >
                    {row.file_name ?? 'Файл'}
                  </Button>
                ),
            },
            {
              key: 'size',
              header: 'Размер',
              render: (row) => (row.kind === 'file' ? sizeRu(row.size_bytes) : 'Ссылка'),
            },
            { key: 'at', header: 'Добавлено', render: (row) => dateTimeRu(row.uploaded_at) },
            { key: 'by', header: 'Кем (логин)', render: (row) => dash(row.uploaded_by) },
            ...(editable
              ? [
                  {
                    key: 'remove',
                    header: '',
                    render: (row: RiskEvidence) => (
                      <Button
                        variant="text"
                        aria-label={`Удалить доказательство: ${row.file_name ?? row.title ?? row.url ?? ''}`}
                        onClick={() => setRemoving(row)}
                      >
                        Удалить
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {editable ? (
          <>
            <DropZone
              hint="Доказательство"
              title="Файл-доказательство"
              text="PDF, DOCX, XLSX, PNG или JPG до 20 МБ."
              accept={EVIDENCE_ACCEPT}
              progress={progress}
              error={uploadError}
              onFile={(file) => {
                if (file.size > EVIDENCE_MAX_BYTES) {
                  setUploadError(TOO_BIG)
                  return
                }
                setUploadError(null)
                setProgress(0)
                upload.mutate(file)
              }}
            />
            <LinkForm code={card.code} onAdded={refresh} />
          </>
        ) : null}
      </section>
      {removing ? (
        <RemoveModal
          code={card.code}
          evidence={removing}
          onDone={refresh}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </Card>
  )
}

const linkSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, 'Укажите ссылку')
    .max(2000, 'Не длиннее 2 000 символов')
    .refine((raw) => /^https?:\/\/\S+$/i.test(raw), 'Ссылка — с http:// или https://'),
  title: z.string().max(500, 'Не длиннее 500 символов'),
})
type LinkValues = z.infer<typeof linkSchema>

function LinkForm({ code, onAdded }: { code: string; onAdded: () => Promise<void> }) {
  const toast = useToast()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<LinkValues>({
    resolver: zodResolver(linkSchema),
    defaultValues: { url: '', title: '' },
  })
  const add = useMutation({
    mutationFn: (values: LinkValues) =>
      addEvidenceLink(code, values.url.trim(), orNull(values.title)),
    onSuccess: async () => {
      reset()
      await onAdded()
      toast.show('Ссылка добавлена')
    },
  })
  return (
    <form
      className={matrixStyles.form}
      aria-label="Ссылка-доказательство"
      onSubmit={handleSubmit((values) => add.mutate(values))}
      noValidate
    >
      <div className={matrixStyles.grid}>
        <Input
          label="Ссылка на документ"
          placeholder="https://"
          error={errors.url?.message}
          {...register('url')}
        />
        <Input
          label="Название ссылки"
          placeholder={NO_FIO_HINT}
          error={errors.title?.message}
          {...register('title')}
        />
        <Button type="submit" variant="secondary" disabled={add.isPending}>
          Добавить ссылку
        </Button>
      </div>
      <ErrorLine error={add.error} />
    </form>
  )
}

function RemoveModal({
  code,
  evidence,
  onDone,
  onClose,
}: {
  code: string
  evidence: RiskEvidence
  onDone: () => Promise<void>
  onClose: () => void
}) {
  const remove = useMutation({
    mutationFn: () => deleteEvidence(code, evidence.id),
    onSuccess: async () => {
      await onDone()
      onClose()
    },
  })
  return (
    <Modal
      open
      title="Удалить доказательство?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={matrixStyles.text}>
        {evidence.kind === 'file'
          ? `Файл «${evidence.file_name ?? ''}» будет удалён без возможности восстановления.`
          : 'Ссылка будет удалена.'}
      </p>
      <ErrorLine error={remove.error} />
    </Modal>
  )
}
