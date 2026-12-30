import { useState } from 'react'
import type {
  ConditionsReport,
  ControlPointsReport,
  FlowsReport,
  StagesReport,
} from '../../api/processModel'
import type { ProcessReport } from '../../api/processes'
import { Button, Card } from '../../components'
import { CLARIFY_FIELD_LABELS, fieldLabels, PROCESS_FIELD_LABELS } from '../processes/model'
import { RiskLinkingSummary } from './RiskLinkingSummary'
import styles from './Imports.module.css'

interface Item {
  number: string
  name: string
  fields?: string[]
}

function ListCard({
  title,
  hint,
  empty,
  items,
  fieldsPrefix = 'изменено',
}: {
  title: string
  hint: string
  empty: string
  items: Item[]
  fieldsPrefix?: string
}) {
  return (
    <Card>
      <div className={styles.cardHead}>
        <h3 className={styles.cardTitle}>{title}</h3>
        <span className={styles.count}>{items.length}</span>
      </div>
      <p className={styles.cardHint}>{hint}</p>
      {items.length === 0 ? (
        <p className={styles.empty}>{empty}</p>
      ) : (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.number} className={styles.item}>
              <div className={styles.itemMain}>
                <span>
                  {item.number} {item.name}
                </span>
                {item.fields?.length ? (
                  <span className={styles.meta}>
                    {fieldsPrefix}: {item.fields.join(', ')}
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** Ошибки строк листа «Входы и выходы» — по кодам отчёта; неизвестный код — как есть. */
const FLOW_ERRORS: Record<string, string> = {
  name_too_long: 'Название связи слишком длинное',
  text_too_long: 'Внешняя сторона длиннее 300 символов',
  note_too_long: 'Примечание длиннее 2000 символов',
  bad_number: 'Некорректный № БП: цифры через точку, например 1.2.3',
  number_not_text:
    'Номер процесса введён числом: Excel мог отбросить ноль (2.10 → 2.1). Задайте ячейке текстовый формат и введите номер заново',
  bad_header: 'Шапка листа не распознана — проверьте названия столбцов; связи не изменены',
  too_many_total: 'В листе больше 5000 связей',
  no_process_end: 'Источник или получатель должен быть процессом',
  number_and_text: 'Указаны и процесс, и внешняя сторона — оставьте одно',
  self_loop: 'Источник и получатель совпадают',
  type_end: 'Тип процессов не может быть источником или получателем',
  ancestor_end: 'Связь процесса с его подпроцессом не создаётся',
  duplicate: 'Такая строка уже есть в листе',
  two_triggers: 'У получателя уже есть запускающий вход',
  trigger_without_target: 'Запускать можно только процесс-получатель',
  too_many: 'У процесса больше 200 связей',
  bad_trigger_value: 'В столбце «Запускает получателя» — «да» или пусто',
  bad_conditions:
    'В столбце «Условия» — неизвестное условие или значение, или запись не по образцу «Условие: значение | значение; Условие: значение»',
  no_recipient: 'Нет ни получателя, ни названия выхода',
  pair_mixed: 'У связи уже есть выходы — уберите строку без названия',
  too_many_outputs: 'У процесса больше 100 выходов',
  too_many_outputs_total: 'В контуре больше 5000 выходов',
}

/**
 * Предупреждения листа — строка сохранена: номера нет в перечне («разрыв» у передачи, выход у
 * номера); «Код связи» не число, не найден или повторяется — строка сопоставляется по сторонам
 * и названию, иначе добавляется.
 */
const flowWarning = (w: FlowsReport['warnings'][number]): string =>
  w.code === 'flow_break'
    ? `Процесса ${w.number ?? ''} нет в перечне — строка сохранена`
    : w.code === 'unknown_id'
      ? 'Код связи не найден или повторяется — строка сопоставлена по сторонам и названию'
      : w.code

const flowEnd = (number: string | null) => number ?? 'внешний'

/**
 * Блок «Входы и выходы» (спринт 35, ADR-25): лист заменяет связи контура; листа нет — связи
 * сохранены; ошибка в любой строке — связи и выходы не изменены. Только номера процессов и номера
 * строк.
 */
function FlowsCard({ flows }: { flows: FlowsReport }) {
  // лист есть, но не применён: ошибка в строке или шапка не распознана
  const failed = !flows.applied
  return (
    <Card>
      <section aria-label="Входы и выходы" className={styles.result}>
        <h3 className={styles.cardTitle}>Входы и выходы</h3>
        {!flows.sheet ? (
          <p className={styles.cardHint}>Лист не найден — связи сохранены.</p>
        ) : failed ? (
          <>
            <p className={styles.error}>В листе ошибки — связи и выходы не изменены.</p>
            <ul className={styles.list} aria-label="Ошибки листа «Входы и выходы»">
              {flows.errors.map((e, i) => (
                <li key={`${e.row}-${e.code}-${i}`} className={styles.item}>
                  <div className={styles.itemMain}>
                    <span>Строка {e.row}</span>
                    <span className={styles.error}>{FLOW_ERRORS[e.code] ?? e.code}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className={styles.cardHint}>
              Добавлено: {flows.added} · обновлено: {flows.updated} · удалено: {flows.removed} ·
              разрывов: {flows.breaks} · без изменений: {flows.unchanged}
              {flows.conditions_changed ? ` · условия изменены: ${flows.conditions_changed}` : ''}.
            </p>
            <p className={styles.cardHint}>
              Выходы: добавлено: {flows.outputs_added} · переименовано: {flows.outputs_renamed} ·
              удаляется: {flows.outputs_removed} · не используется: {flows.outputs_unused}.
            </p>
            {flows.artifacts_added > 0 || flows.parties_added > 0 ? (
              <p className={styles.cardHint}>
                Справочник пополнен: документов — {flows.artifacts_added}, внешних сторон —{' '}
                {flows.parties_added}
              </p>
            ) : null}
            {flows.removed_outputs.length > 0 ? (
              <>
                <p className={styles.cardHint}>Выходы удаляются у процессов — их нет в листе:</p>
                <ul className={styles.list} aria-label="Процессы с удаляемыми выходами">
                  {[...new Set(flows.removed_outputs.map((o) => o.process_number))].map((n) => (
                    <li key={n} className={styles.item}>
                      {n}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {flows.removed_items.length > 0 ? (
              <>
                <p className={styles.cardHint}>Удаляемые связи — их нет в листе:</p>
                <ul className={styles.list} aria-label="Удаляемые связи">
                  {flows.removed_items.map((item) => (
                    <li key={item.id} className={styles.item}>
                      {flowEnd(item.source_number)} → {flowEnd(item.target_number)}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        )}
        {flows.warnings.length > 0 ? (
          <ul className={styles.list} aria-label="Предупреждения листа «Входы и выходы»">
            {flows.warnings.map((w, i) => (
              <li key={`${w.row}-${w.code}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>Строка {w.row}</span>
                  <span className={styles.meta}>{flowWarning(w)}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </Card>
  )
}

/** Ошибки строк листа «Контрольные точки» (спринт 38) — по кодам отчёта; неизвестный код — как есть. */
const POINT_ERRORS: Record<string, string> = {
  bad_header: 'Шапка листа не распознана — проверьте названия столбцов; привязки не изменены',
  number_not_text:
    'Номер процесса введён числом: Excel мог отбросить ноль (2.10 → 2.1). Задайте ячейке текстовый формат и введите номер заново',
  bad_number: 'Некорректный № БП: цифры через точку, например 1.2.3',
  no_point: 'Не указана контрольная точка',
  name_too_long: 'Название точки длиннее 200 символов',
  description_too_long: 'Описание точки длиннее 2000 символов',
  no_kind: 'Новая точка: укажите «Вид» — веха, контроль или решение',
  bad_kind: '«Вид» — «Веха», «Контроль» или «Решение»',
  point_conflict: 'У точки в разных строках разные «Вид» или «Описание точки»',
  unknown_position: 'Ответственная должность не найдена в оргструктуре или неоднозначна',
  type_end: 'Тип процессов не может иметь контрольных точек',
  duplicate: 'Точка указана у процесса дважды',
  note_too_long: 'Примечание длиннее 2000 символов',
  too_many: 'У процесса больше 50 контрольных точек',
}

/** Предупреждение листа: номера нет в перечне — привязка сохранена «разрывом». */
const pointWarning = (w: ControlPointsReport['warnings'][number]): string =>
  w.code === 'point_break'
    ? `Процесса ${w.number ?? ''} нет в перечне — привязка сохранена с пометкой «процесс удалён»`
    : w.code

/** Удаляемые привязки по процессам: «процесс 2.3 — 2» (без названий точек). */
function removedByProcess(items: ControlPointsReport['removed_items']): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const item of items)
    counts.set(item.process_number, (counts.get(item.process_number) ?? 0) + 1)
  return [...counts].sort((a, b) => a[0].localeCompare(b[0], 'ru', { numeric: true }))
}

/**
 * Блок «Контрольные точки» (спринт 38, ADR-28): лист заменяет привязки точек контура, справочник
 * только пополняется; листа нет — привязки сохранены; ошибка в любой строке — привязки и
 * справочник не изменены. Только номера процессов, номера строк и счётчики — без названий точек.
 */
function PointsCard({ points }: { points: ControlPointsReport }) {
  return (
    <Card>
      <section aria-label="Контрольные точки" className={styles.result}>
        <h3 className={styles.cardTitle}>Контрольные точки</h3>
        {!points.sheet ? (
          <p className={styles.cardHint}>Лист не найден — привязки сохранены.</p>
        ) : !points.applied ? (
          <>
            <p className={styles.error}>
              Привязки не применены: в листе ошибки — привязки и справочник точек не изменены.
            </p>
            <ul className={styles.list} aria-label="Ошибки листа «Контрольные точки»">
              {points.errors.map((e, i) => (
                <li key={`${e.row}-${e.code}-${i}`} className={styles.item}>
                  <div className={styles.itemMain}>
                    <span>Строка {e.row}</span>
                    <span className={styles.error}>{POINT_ERRORS[e.code] ?? e.code}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className={styles.cardHint}>
              Добавлено: {points.added} · обновлено: {points.updated} · удалено: {points.removed} ·
              разрывов: {points.breaks} · без изменений: {points.unchanged} · новых точек в
              справочнике: {points.points_created}. Точек справочника обновлено:{' '}
              {points.points_updated}.
            </p>
            {points.removed_items.length > 0 ? (
              <>
                <p className={styles.cardHint}>Удаляемые привязки — их нет в листе:</p>
                <ul className={styles.list} aria-label="Удаляемые привязки точек">
                  {removedByProcess(points.removed_items).map(([number, n]) => (
                    <li key={number} className={styles.item}>
                      процесс {number} — {n}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        )}
        {points.warnings.length > 0 ? (
          <ul className={styles.list} aria-label="Предупреждения листа «Контрольные точки»">
            {points.warnings.map((w, i) => (
              <li key={`${w.row}-${w.code}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>Строка {w.row}</span>
                  <span className={styles.meta}>{pointWarning(w)}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </Card>
  )
}

/** Ошибки строк листа «Условия» (спринт 39) — по кодам отчёта; неизвестный код — как есть. */
const CONDITION_ERRORS: Record<string, string> = {
  bad_header: 'Шапка листа не распознана — проверьте названия столбцов; справочник не пополнен',
  no_condition: 'Не указано условие',
  no_value: 'Не указано значение',
  bad_name: 'В названии нельзя использовать «:», «;» и «|»',
  name_too_long: 'Название условия или значения длиннее 100 символов',
  description_too_long: 'Описание условия длиннее 2000 символов',
  too_many_values: 'У условия было бы больше 50 значений',
  too_many_conditions: 'Не больше 100 условий в контуре — строка пропущена',
}

/** Предупреждения столбца «Условия» листа «Бизнес-процессы»: условия процесса не изменены. */
const conditionWarning = (w: ConditionsReport['warnings'][number]): string =>
  w.code === 'bad_conditions'
    ? 'Неизвестное условие или значение, или запись не по образцу — условия процесса не изменены'
    : w.code === 'type_conditions'
      ? 'Тип процессов не может иметь условий — ячейка пропущена'
      : w.code

/**
 * Блок «Условия» (спринт 39, ADR-29): лист «Условия» только пополняет справочник (ошибка строки
 * пропускает строку), столбец «Условия» листа «Бизнес-процессы» задаёт условия процессов
 * (столбца нет — сохранены). Только номера строк и процессов, коды и счётчики — без названий.
 */
function ConditionsCard({
  conditions,
  columnKept,
}: {
  conditions: ConditionsReport
  /** столбца «Условия» на листе «Бизнес-процессы» нет — условия процессов не менялись */
  columnKept: boolean
}) {
  return (
    <Card>
      <section aria-label="Условия" className={styles.result}>
        <h3 className={styles.cardTitle}>Условия</h3>
        {conditions.sheet ? (
          <p className={styles.cardHint}>
            Справочник пополнен: условий добавлено — {conditions.conditions_added}, значений —{' '}
            {conditions.values_added}, описаний заполнено — {conditions.descriptions_filled}.
          </p>
        ) : (
          <p className={styles.cardHint}>Лист «Условия» не найден — справочник не изменён.</p>
        )}
        <p className={styles.cardHint}>
          {columnKept
            ? 'Столбца «Условия» нет — условия процессов сохранены.'
            : `Условия процессов изменены: ${conditions.processes_changed}.`}
        </p>
        {conditions.errors.length > 0 ? (
          <ul className={styles.list} aria-label="Ошибки листа «Условия»">
            {conditions.errors.map((e, i) => (
              <li key={`${e.row}-${e.code}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>Строка {e.row}</span>
                  <span className={styles.error}>{CONDITION_ERRORS[e.code] ?? e.code}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {conditions.warnings.length > 0 ? (
          <ul className={styles.list} aria-label="Предупреждения столбца «Условия»">
            {conditions.warnings.map((w, i) => (
              <li key={`${w.row}-${w.code}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>
                    Строка {w.row}
                    {w.number ? ` · № ${w.number}` : ''}
                  </span>
                  <span className={styles.meta}>{conditionWarning(w)}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </Card>
  )
}

/** Предупреждения столбца «Этапы»: этапы процесса не изменены. */
const STAGE_WARNINGS: Record<string, string> = {
  bad_stages:
    'Запись не по образцу «2; 4–5», конец раньше начала или интервалы пересекаются — этапы процесса не изменены',
  unknown_stage: 'Этапа с таким номером нет — этапы процесса не изменены',
  type_stages: 'Тип процессов не может иметь этапов — ячейка пропущена',
}

/** Строк списка «было — стало» до «Показать все». */
const STAGES_SHOWN = 10

/**
 * Блок «Этапы» (спринт 56, ADR-45): процессы, у которых изменятся этапы, — «было — стало» номерами.
 * Номера в файле читаются по текущему порядку этапов: файл, выгруженный до перестановки, назначит
 * другие этапы — это видно здесь до «Применить». Длинный список свёрнут.
 */
function StagesCard({ stages, columnKept }: { stages: StagesReport; columnKept: boolean }) {
  const [all, setAll] = useState(false)
  const { changed, warnings } = stages
  const rows = all ? changed : changed.slice(0, STAGES_SHOWN)
  return (
    <Card>
      <section aria-label="Этапы" className={styles.result}>
        <h3 className={styles.cardTitle}>Этапы</h3>
        <p className={styles.cardHint}>
          {columnKept
            ? 'Столбца «Этапы» нет — этапы процессов сохранены.'
            : `Этапы процессов изменены: ${stages.processes_changed}.`}
        </p>
        {changed.length > 0 ? (
          <>
            <p className={styles.notice}>
              Числа — номера этапов в справочнике сейчас. Если после выгрузки файла этапы
              переставляли, добавляли или удаляли, те же номера означают другие этапы — проверьте
              список.
            </p>
            <table className={styles.changes} aria-label="Изменённые этапы процессов">
              <thead>
                <tr>
                  <th scope="col">Процесс</th>
                  <th scope="col">Было</th>
                  <th scope="col">Стало</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.number}>
                    <th scope="row">{row.number}</th>
                    <td>{row.old ?? 'не указаны'}</td>
                    <td>{row.new ?? 'не указаны'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {changed.length > STAGES_SHOWN ? (
              <div>
                <Button variant="secondary" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? 'Свернуть список' : `Показать все: ${changed.length}`}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
        {warnings.length > 0 ? (
          <ul className={styles.list} aria-label="Предупреждения столбца «Этапы»">
            {warnings.map((w, i) => (
              <li key={`${w.row}-${w.code}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>
                    Строка {w.row}
                    {w.number ? ` · № ${w.number}` : ''}
                  </span>
                  <span className={styles.meta}>{STAGE_WARNINGS[w.code] ?? w.code}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </Card>
  )
}

/** Ошибки строк листа «Роли» (спринт 57) — по кодам отчёта; неизвестный код — как есть. */
const ROLE_ERRORS: Record<string, string> = {
  bad_header: 'Шапка листа не распознана — проверьте названия столбцов',
  number_not_text:
    'Номер процесса введён числом: Excel мог отбросить ноль (2.10 → 2.1). Задайте ячейке текстовый формат и введите номер заново',
  bad_number: 'Номер процесса пуст или неверен: цифры через точку, например 1.2.3',
  type_role: 'Тип процессов не может иметь ролей',
  no_process: 'Процесса с таким номером нет в карте',
  no_position: 'Не указана должность',
  unknown_position: 'Такой должности нет в оргструктуре',
  ambiguous_position:
    'Название подходит к нескольким должностям — скопируйте должность с листа «Должности»',
  no_role: 'Не указана роль',
  role_not_text: 'Роль введена числом или датой — выберите её из списка',
  bad_role: 'Неизвестная роль: «Исполняет», «Участвует» или «Информируется»',
  owner_role: 'Владелец задаётся на листе «Бизнес-процессы», в столбце «Владелец»',
  duplicate: 'Эта должность уже указана в той же роли процесса',
  too_many: 'У процесса больше 1000 ролей',
}

/** Процессов в списке изменений ролей до «Показать все». */
const ROLES_SHOWN = 10

/**
 * Блок «Роли» (спринт 57, ADR-46): лист заменяет роли процессов карты; листа нет — роли
 * сохранены; ошибка в любой строке — роли не изменены. Процессы, у которых роли снимаются, —
 * первыми. Только номера и счётчики, без должностей.
 */
function RolesCard({ roles }: { roles: ProcessReport['roles'] }) {
  const [all, setAll] = useState(false)
  const changed = [...roles.changed].sort((a, b) => Number(b.removed > 0) - Number(a.removed > 0))
  const rows = all ? changed : changed.slice(0, ROLES_SHOWN)
  return (
    <Card>
      <section aria-label="Роли" className={styles.result}>
        <h3 className={styles.cardTitle}>Роли</h3>
        {!roles.sheet ? (
          <p className={styles.cardHint}>Лист «Роли» не найден — роли процессов сохранены.</p>
        ) : !roles.applied ? (
          <>
            <p className={styles.error}>В листе ошибки — роли процессов не изменены.</p>
            <ul className={styles.list} aria-label="Ошибки листа «Роли»">
              {roles.errors.map((e, i) => (
                <li key={`${e.row}-${e.code}-${i}`} className={styles.item}>
                  <div className={styles.itemMain}>
                    <span>Строка {e.row}</span>
                    <span className={styles.error}>{ROLE_ERRORS[e.code] ?? e.code}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className={styles.cardHint}>
              Добавлено ролей: {roles.added} · снято: {roles.removed} · процессов изменено:{' '}
              {roles.processes_changed}.
            </p>
            {roles.removed > 0 ? (
              <p className={styles.notice}>
                Снимаются роли, которых нет на листе: {roles.removed}. Процесс без строк на листе
                остаётся без ролей — проверьте, что строки не удалены случайно.
              </p>
            ) : null}
            {changed.length > 0 ? (
              <table className={styles.changes} aria-label="Изменения ролей по процессам">
                <thead>
                  <tr>
                    <th scope="col">Процесс</th>
                    <th scope="col">Добавлено</th>
                    <th scope="col">Снято</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.number}>
                      <th scope="row">{row.number}</th>
                      <td>{row.added}</td>
                      <td>{row.removed > 0 ? <strong>{row.removed}</strong> : 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {changed.length > ROLES_SHOWN ? (
              <div>
                <Button variant="secondary" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? 'Свернуть список' : `Показать все: ${changed.length}`}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </Card>
  )
}

/** Роли текстом без ссылки на должность: «Владелец — 3, Методолог — 1» (только числа). */
function rolesTextOnly(report: ProcessReport): string {
  const counts = new Map<string, number>()
  for (const item of report.roles_text_only)
    for (const f of item.fields) counts.set(f, (counts.get(f) ?? 0) + 1)
  return [...counts].map(([f, n]) => `${PROCESS_FIELD_LABELS[f] ?? f} — ${n}`).join(', ')
}

/**
 * Отчёт сверки перечня процессов (ADR-23): новые / удалённые / изменённые по № БП, столбцы,
 * которых нет в файле, роли без должности, ячейки с ошибкой, процессы без родителя, ошибки строк,
 * блоки «Входы и выходы» (спринт 35), «Контрольные точки» (спринт 38), «Условия» (спринт 39),
 * «Этапы» (спринт 56) и «Роли» (спринт 57). Только номера, названия и коды полей — значения
 * ячеек не показываются.
 */
export function ProcessImportReport({ report }: { report: ProcessReport }) {
  const same =
    report.new.length + report.removed.length + report.changed.length + report.errors.length ===
      0 &&
    !report.stages?.processes_changed &&
    !report.roles?.processes_changed
  const roles = rolesTextOnly(report)
  return (
    <section aria-label="Отчёт сверки процессов" className={styles.report}>
      <RiskLinkingSummary relink={report.risk_linking} />
      {same ? (
        <p className={styles.meta} role="status">
          Без изменений: {report.unchanged} процессов совпадают с текущей картой.
        </p>
      ) : null}
      {report.kept_columns.length > 0 ? (
        <p className={styles.meta}>
          Нет в файле — значения сохранены: {fieldLabels(report.kept_columns)}.
        </p>
      ) : null}
      {roles ? (
        <p className={styles.meta}>
          Роли текстом без ссылки на должность: {roles}. Должность выбирается в карточке процесса.
        </p>
      ) : null}
      <div className={styles.cards}>
        <ListCard
          title="Новые"
          hint="Процессы, которых не было в перечне."
          empty="Новых процессов нет"
          items={report.new}
        />
        <ListCard
          title="Удалённые"
          hint="Были в перечне, отсутствуют в файле."
          empty="Удалённых процессов нет"
          items={report.removed}
        />
        <ListCard
          title="Изменённые"
          hint={`Без изменений: ${report.unchanged}.`}
          empty="Изменённых процессов нет"
          items={report.changed.map((item) => ({
            ...item,
            fields: item.fields.map((f) => PROCESS_FIELD_LABELS[f] ?? f),
          }))}
        />
      </div>
      {report.orphans.length > 0 ? (
        <ListCard
          title="Без родителя"
          hint="Родительского процесса нет в файле — процесс стал процессом верхнего уровня."
          empty=""
          items={report.orphans}
        />
      ) : null}
      {report.edits_kept.length > 0 ? (
        <ListCard
          title="Сохранены ручные правки"
          hint="Значение в файле отличается от правки в карточке процесса — оставлена правка."
          empty=""
          fieldsPrefix="поля"
          items={report.edits_kept.map((item) => ({
            ...item,
            fields: item.fields.map((f) => CLARIFY_FIELD_LABELS[f] ?? f),
          }))}
        />
      ) : null}
      {report.warnings.length > 0 ? (
        <Card>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>Ошибки в ячейках</h3>
            <span className={styles.count}>{report.warnings.length}</span>
          </div>
          <p className={styles.cardHint}>
            Значение не принято — у процесса осталось прежнее, если в строке не сказано иное.
          </p>
          <ul className={styles.list}>
            {report.warnings.map((w, i) => (
              <li key={`${w.row}-${w.field}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>
                    Строка {w.row} · № {w.number} · {PROCESS_FIELD_LABELS[w.field] ?? w.field}
                  </span>
                  <span className={styles.error}>{w.error}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {/* первым из блоков листов: сдвиг номеров этапов нужно заметить до «Применить» */}
      {report.stages ? (
        <StagesCard stages={report.stages} columnKept={report.kept_columns.includes('stages')} />
      ) : null}
      {report.roles ? <RolesCard roles={report.roles} /> : null}
      <FlowsCard flows={report.flows} />
      {report.control_points ? <PointsCard points={report.control_points} /> : null}
      {report.conditions ? (
        <ConditionsCard
          conditions={report.conditions}
          columnKept={report.kept_columns.includes('conditions')}
        />
      ) : null}
      {report.errors.length > 0 ? (
        <Card>
          <div className={styles.cardHead}>
            <h3 className={styles.cardTitle}>Ошибки строк</h3>
            <span className={styles.count}>{report.errors.length}</span>
          </div>
          <p className={styles.cardHint}>Строки пропущены, остальной перечень загружен.</p>
          <ul className={styles.list}>
            {report.errors.map((e, i) => (
              <li key={`${e.row}-${i}`} className={styles.item}>
                <div className={styles.itemMain}>
                  <span>
                    Строка {e.row}
                    {e.number ? ` · № ${e.number}` : ''}
                  </span>
                  <span className={styles.error}>{e.error}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </section>
  )
}
