import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  addProcessLink,
  deleteProcessLink,
  fetchProcessLinks,
  PK,
  type ProcessLink,
} from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, Select, useToast } from '../../components'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import styles from './Processes.module.css'

const MAX_LINKS = 50

const KINDS: Array<{ kind: ProcessLink['kind']; title: string }> = [
  { kind: 'normative', title: 'Нормативные документы' },
  { kind: 'scheme', title: 'Схемы процесса' },
]

/** Только http(s) с хостом: иные схемы (javascript:, ftp:, file:) ссылкой не выводятся. */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}

const linkSchema = z.object({
  kind: z.enum(['normative', 'scheme']),
  title: z.string().trim().min(1, 'Укажите название').max(300, 'Не более 300 символов'),
  url: z
    .string()
    .trim()
    .min(1, 'Укажите адрес ссылки')
    .max(2000, 'Не более 2000 символов')
    .refine(isHttpUrl, 'Адрес должен начинаться с http:// или https://'),
})
type LinkForm = z.infer<typeof linkSchema>

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function AddLinkForm({ number }: { number: string }) {
  const queryClient = useQueryClient()
  const narrow = usePhoneLayout()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<LinkForm>({
    resolver: zodResolver(linkSchema),
    defaultValues: { kind: 'normative', title: '', url: '' },
  })
  const add = useMutation({
    mutationFn: (values: LinkForm) => addProcessLink(number, values),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PK.links(number) })
      toast.show('Ссылка добавлена')
      reset()
    },
  })
  return (
    <form
      className={styles.linkForm}
      aria-label="Добавить ссылку"
      noValidate
      onSubmit={handleSubmit((values) => add.mutate(values))}
    >
      {/* вид, название, адрес и кнопка — одной строкой (спринт 34) */}
      <div className={styles.linkFields}>
        <Select
          label="Вид"
          options={KINDS.map((k) => ({
            value: k.kind,
            label: k.kind === 'normative' ? 'Нормативный документ' : 'Схема процесса',
          }))}
          {...register('kind')}
        />
        <Input
          label="Название"
          maxLength={300}
          error={errors.title?.message}
          {...register('title')}
        />
        <Input
          label="Адрес ссылки"
          type="url"
          inputMode="url"
          placeholder="https://"
          maxLength={2000}
          error={errors.url?.message}
          {...register('url')}
        />
        <Button
          className={narrow ? undefined : 'field-row-action'}
          type="submit"
          variant="secondary"
          disabled={add.isPending}
        >
          {add.isPending ? 'Добавляем…' : 'Добавить ссылку'}
        </Button>
      </div>
      {add.error ? (
        <p role="alert" className={styles.error}>
          {errorText(add.error)}
        </p>
      ) : null}
    </form>
  )
}

function DeleteLinkModal({
  number,
  link,
  onClose,
}: {
  number: string
  link: ProcessLink
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: () => deleteProcessLink(number, link.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PK.links(number) })
      toast.show('Ссылка удалена')
      onClose()
    },
  })
  return (
    <Modal
      open
      title="Удалить ссылку?"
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
      <p className={styles.roleValue}>«{link.title}»</p>
      {remove.error ? (
        <p role="alert" className={styles.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

/**
 * Раздел «Документы и схемы» карточки процесса: ссылки на внешние нормативные документы и
 * схемы (только http/https, открываются в новой вкладке). Admin добавляет и удаляет ссылки
 * (удаление — с подтверждением), остальные роли — только просмотр. Компактно (спринт 34):
 * группы рядом, ссылка — строка «название · сайт», форма — одна строка.
 */
export function ProcessLinks({
  number,
  editable,
}: {
  number: string
  /** режим правки карточки (ADR-40): форма ссылки и «Удалить» */
  editable: boolean
}) {
  const [deleting, setDeleting] = useState<ProcessLink | null>(null)
  const { data, isLoading, error } = useQuery({
    queryKey: PK.links(number),
    queryFn: () => fetchProcessLinks(number),
  })
  if (isLoading) return <p className={styles.muted}>Загрузка ссылок…</p>
  if (error || !data) return <p className={styles.error}>{errorText(error)}</p>
  return (
    <section className={styles.linkGroups} aria-label="Документы и схемы">
      <div className={styles.linkKinds}>
        {KINDS.map(({ kind, title }) => {
          const links = data.filter((l) => l.kind === kind)
          return (
            <div key={kind}>
              <h4 className="label">{title}</h4>
              {links.length === 0 ? (
                <p className={styles.muted}>Ссылок нет</p>
              ) : (
                <ul className={styles.linkList} aria-label={title}>
                  {links.map((link) => (
                    <li key={link.id} className={styles.linkItem}>
                      <span className={styles.linkText}>
                        {isHttpUrl(link.url) ? (
                          <a
                            className={styles.posLink}
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {link.title}
                          </a>
                        ) : (
                          <span>{link.title}</span>
                        )}
                        <span className={styles.muted}>{hostOf(link.url)}</span>
                      </span>
                      {editable ? (
                        <Button
                          variant="text"
                          className={styles.linkDelete}
                          aria-label={`Удалить ссылку «${link.title}»`}
                          onClick={() => setDeleting(link)}
                        >
                          Удалить
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>
      {editable ? (
        data.length >= MAX_LINKS ? (
          <p className={styles.muted}>Добавлено {MAX_LINKS} ссылок — это предел для процесса.</p>
        ) : (
          <AddLinkForm number={number} />
        )
      ) : null}
      {deleting ? (
        <DeleteLinkModal number={number} link={deleting} onClose={() => setDeleting(null)} />
      ) : null}
    </section>
  )
}
