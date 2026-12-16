import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  fetchProcessProfiles,
  fetchVnd,
  putRiskLegalEntities,
  putRiskProcesses,
  putRiskVnd,
  RLK,
} from '../../../api/riskLinking'
import { patchRisk, RMK, type RiskCard } from '../../../api/riskMatrix'
import { Button, Card, Chip, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { useLegalEntities } from '../matrix/hooks'
import { dash } from '../matrix/model'
import { useRiskReadOnly } from '../matrix/readOnly'
import { ErrorLine } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { PROCESS_STATUS_LABELS, VND_STATUS_LABELS } from './model'
import { ChecksModal, PositionsModal } from './PickerModals'
import { PositionLine } from './shared'
import styles from './Linking.module.css'

/** Сохранение связи риска: карточка из ответа — в кэш, остальные экраны матрицы — обновить. */
function useSaved(code: string, message: string) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return async (card: RiskCard) => {
    queryClient.setQueryData(RMK.card(code), card)
    await queryClient.invalidateQueries({ queryKey: RMK.all })
    toast.show(message)
  }
}

/** Происхождение связи с должностью: «Авто» — по тексту книги, «Вручную» — выбрано в карточке. */
function OriginChip({ manual }: { manual: boolean }) {
  return manual ? <Chip tone="input">Вручную</Chip> : <Chip tone="fixed">Авто</Chip>
}

/** Признак «владелец не назначен»: должность есть, действующего назначения нет. */
function VacancyWarning({ card }: { card: RiskCard }) {
  if (!card.owner_vacant) return null
  return (
    <p className={styles.warning} role="status">
      <Chip tone="undefined">Владелец не назначен</Chip> На должности владельца нет действующего
      назначения. Риск перейдёт к сотруднику, как только его назначат на должность.
    </p>
  )
}

/** Вкладка «Владелец и контроль»: должности из оргструктуры контура (сотрудник — по назначению). */
export function OwnerPositions({ card }: { card: RiskCard }) {
  const locked = useRiskReadOnly(card)
  const [editing, setEditing] = useState<'owner' | 'control' | null>(null)
  const saved = useSaved(card.code, 'Должности сохранены')
  const path = useContourPath()
  const owner = card.owner_position
  // Вернуть снятую вручную должность контроля: она снова попадает в список контроля.
  const restore = useMutation({
    mutationFn: (key: string) =>
      patchRisk(card.code, { control_position_keys: [...card.control_position_keys, key] }),
    onSuccess: saved,
  })
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Должности в оргструктуре">
        <h3 className={matrixStyles.sectionTitle}>Должности в оргструктуре</h3>
        <VacancyWarning card={card} />
        <dl className={matrixStyles.fields}>
          <dt>Должность владельца</dt>
          <dd>
            {owner ? (
              <span className={matrixStyles.cardHead}>
                <PositionLine position={owner} />
                <OriginChip manual={card.owner_position_origin === 'manual'} />
                <Link
                  to={path(
                    `/risk-references?tab=assignments&position=${encodeURIComponent(owner.key)}`,
                  )}
                >
                  Назначения
                </Link>
              </span>
            ) : (
              'Не выбрана: владелец — только текст книги'
            )}
          </dd>
          <dt>Должности контроля</dt>
          <dd>
            {card.control_positions.length === 0 ? (
              'Не выбраны'
            ) : (
              <ul className={styles.chosen}>
                {card.control_positions.map((p) => (
                  <li key={p.key} className={matrixStyles.cardHead}>
                    <PositionLine position={p} />
                    <OriginChip manual={card.control_positions_manual.includes(p.key)} />
                  </li>
                ))}
              </ul>
            )}
          </dd>
          {card.control_positions_excluded.length > 0 ? (
            <>
              <dt>Снято вручную</dt>
              <dd>
                <ul className={styles.chosen} aria-label="Снято вручную">
                  {card.control_positions_excluded.map((key) => (
                    <li key={key} className={matrixStyles.cardHead}>
                      <span>{key}</span>
                      {locked ? null : (
                        <Button
                          variant="text"
                          aria-label={`Вернуть должность контроля ${key}`}
                          disabled={restore.isPending}
                          onClick={() => restore.mutate(key)}
                        >
                          Вернуть
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <ErrorLine error={restore.error} />
              </dd>
            </>
          ) : null}
        </dl>
        {locked ? null : (
          <div className={matrixStyles.toolbar}>
            <Button variant="secondary" onClick={() => setEditing('owner')}>
              Должность владельца
            </Button>
            <Button variant="secondary" onClick={() => setEditing('control')}>
              Должности контроля
            </Button>
          </div>
        )}
      </section>
      {editing === 'owner' ? (
        <PositionsModal
          title={`Должность владельца ${card.code}`}
          initial={owner ? [owner] : []}
          multiple={false}
          onSave={async ([key]) =>
            saved(await patchRisk(card.code, { owner_position_key: key ?? null }))
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
      {editing === 'control' ? (
        <PositionsModal
          title={`Должности контроля ${card.code}`}
          initial={card.control_positions}
          multiple
          onSave={async (keys) =>
            saved(await patchRisk(card.code, { control_position_keys: keys }))
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  )
}

/** Вкладка «Процессы и юрлица»: процессы (n:m, «разрыв» — номера вне перечня), ВНД, юрлица. */
export function ProcessLinks({ card }: { card: RiskCard }) {
  const locked = useRiskReadOnly(card)
  const [editing, setEditing] = useState<'processes' | 'vnd' | 'entities' | null>(null)
  const path = useContourPath()
  return (
    <>
      <Card>
        <section className={matrixStyles.section} aria-label="Процессы">
          <div className={matrixStyles.sectionHead}>
            <h3 className={matrixStyles.sectionTitle}>Процессы</h3>
            {locked ? null : (
              <Button variant="secondary" onClick={() => setEditing('processes')}>
                Изменить процессы
              </Button>
            )}
          </div>
          <ResponsiveTable
            id="risk.card.processes"
            card={{ title: ['number', 'name'] }}
            rows={card.processes}
            rowKey={(row) => row.number}
            emptyText="Связанных процессов нет"
            columns={[
              {
                key: 'number',
                header: 'Процесс',
                required: true,
                render: (row) => (
                  <Link to={path(`/risk-processes?process=${encodeURIComponent(row.number)}`)}>
                    {row.number}
                  </Link>
                ),
              },
              { key: 'name', header: 'Название', required: true, render: (row) => dash(row.name) },
              {
                key: 'status',
                header: 'Статус',
                render: (row) => (
                  <Chip tone={row.status === 'gap' ? 'undefined' : 'fixed'}>
                    {PROCESS_STATUS_LABELS[row.status]}
                  </Chip>
                ),
              },
              {
                key: 'origin',
                header: 'Источник',
                render: (row) => (row.origin === 'file' ? 'Книга v3' : 'Вручную'),
              },
            ]}
          />
          {card.processes.some((p) => p.status === 'gap') ? (
            <p className={matrixStyles.hint}>
              «Разрыв» — номера нет в перечне процессов; снимется после загрузки перечня с этим
              номером.
            </p>
          ) : null}
        </section>
      </Card>
      <Card>
        <section className={matrixStyles.section} aria-label="ВНД">
          <div className={matrixStyles.sectionHead}>
            <h3 className={matrixStyles.sectionTitle}>ВНД</h3>
            {locked ? null : (
              <Button variant="secondary" onClick={() => setEditing('vnd')}>
                Изменить ВНД
              </Button>
            )}
          </div>
          <ResponsiveTable
            id="risk.card.vnd"
            card={{ title: ['code', 'name'] }}
            rows={card.vnd}
            rowKey={(row) => String(row.id)}
            emptyText="Связанных ВНД нет"
            columns={[
              { key: 'code', header: 'ВНД', required: true, render: (row) => dash(row.code) },
              { key: 'name', header: 'Название', required: true, render: (row) => row.name },
              {
                key: 'status',
                header: 'Статус',
                render: (row) =>
                  VND_STATUS_LABELS[row.status as keyof typeof VND_STATUS_LABELS] ?? row.status,
              },
            ]}
          />
        </section>
      </Card>
      <Card>
        <section className={matrixStyles.section} aria-label="Юрлица">
          <div className={matrixStyles.sectionHead}>
            <h3 className={matrixStyles.sectionTitle}>Применимость к юрлицам</h3>
            {locked ? null : (
              <Button variant="secondary" onClick={() => setEditing('entities')}>
                Изменить
              </Button>
            )}
          </div>
          {card.legal_entities.length === 0 ? (
            <p className={matrixStyles.text}>Риск применим ко всем юрлицам.</p>
          ) : (
            <ul className={matrixStyles.plainList}>
              {card.legal_entities.map((entity) => (
                <li key={entity.id}>{entity.name}</li>
              ))}
            </ul>
          )}
        </section>
      </Card>
      {editing === 'processes' ? (
        <ProcessesModal card={card} onClose={() => setEditing(null)} />
      ) : null}
      {editing === 'vnd' ? <VndModal card={card} onClose={() => setEditing(null)} /> : null}
      {editing === 'entities' ? (
        <EntitiesModal card={card} onClose={() => setEditing(null)} />
      ) : null}
    </>
  )
}

function ProcessesModal({ card, onClose }: { card: RiskCard; onClose: () => void }) {
  const saved = useSaved(card.code, 'Процессы сохранены')
  const list = useQuery({
    queryKey: RLK.processes(true),
    queryFn: () => fetchProcessProfiles(true),
    staleTime: 60_000,
  })
  // Процессы перечня, номера-«разрывы» других рисков и текущие связи этого риска.
  const options = (list.data ?? []).map((p) => ({
    value: p.number,
    label: p.in_list
      ? `${p.number} · ${p.name ?? 'без названия'}`
      : `${p.number} · разрыв: нет в перечне`,
  }))
  for (const p of card.processes)
    if (!options.some((o) => o.value === p.number))
      options.push({ value: p.number, label: `${p.number} · разрыв: нет в перечне` })
  return (
    <ChecksModal
      title={`Процессы ${card.code}`}
      legend="Процессы"
      hint="Отмеченные заменят текущий список. Снятая отметка у «разрыва» убирает связь."
      options={options}
      initial={card.process_numbers}
      loading={list.isLoading}
      error={list.error}
      onSave={async (numbers) => saved(await putRiskProcesses(card.code, numbers))}
      onClose={onClose}
    />
  )
}

function VndModal({ card, onClose }: { card: RiskCard; onClose: () => void }) {
  const saved = useSaved(card.code, 'ВНД сохранены')
  const list = useQuery({ queryKey: RLK.vnd, queryFn: fetchVnd, staleTime: 60_000 })
  const options = (list.data ?? []).map((v) => ({
    value: String(v.id),
    label: [v.code, v.name].filter(Boolean).join(' · '),
  }))
  return (
    <ChecksModal
      title={`ВНД ${card.code}`}
      legend="Внутренние нормативные документы"
      options={options}
      initial={card.vnd.map((v) => String(v.id))}
      loading={list.isLoading}
      error={list.error}
      onSave={async (ids) => saved(await putRiskVnd(card.code, ids.map(Number)))}
      onClose={onClose}
    />
  )
}

function EntitiesModal({ card, onClose }: { card: RiskCard; onClose: () => void }) {
  const saved = useSaved(card.code, 'Применимость сохранена')
  const entities = useLegalEntities(card.legal_entities)
  return (
    <ChecksModal
      title={`Применимость ${card.code} к юрлицам`}
      legend="Юрлица-исключения"
      hint="Без отметок риск применим ко всем юрлицам; отмеченные заменят текущий список."
      options={entities.options}
      initial={card.legal_entity_ids.map(String)}
      loading={entities.isLoading}
      error={entities.error}
      onSave={async (ids) => saved(await putRiskLegalEntities(card.code, ids.map(Number)))}
      onClose={onClose}
    />
  )
}
