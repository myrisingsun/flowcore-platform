import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ROLE_LABELS, type Role } from '../../api/auth'
import { fetchReadiness, HK } from '../../api/home'
import { Button, Card, Chip } from '../../components'
import { navItems } from '../../components/Sidebar'
import { useMe } from '../auth/useAuth'
import { useContour } from '../contour/useContour'
import { EXAMPLE_NOTE_FULL } from '../imports/exampleNote'
import { useServiceNames } from '../settings/useServiceNames'
import { useCanEdit, useIsServiceAdmin } from '../useCanEdit'
import { GLOSSARY, ROLES, visibleModules } from './content'
import { ModuleCard } from './ModuleCard'
import { StepList } from './StepList'
import styles from './Guide.module.css'

/** «Начало работы» (спринт 54): порядок заполнения контура, модули, роли, контуры и словарь. */
export default function GuidePage() {
  const { code, name, role, calcEnabled, riskEnabled } = useContour()
  const canEdit = useCanEdit()
  const isServiceAdmin = useIsServiceAdmin()
  const readiness = useQuery({ queryKey: HK.readiness, queryFn: fetchReadiness })
  const required = readiness.data?.steps.filter((step) => step.required) ?? []
  const done = required.filter((step) => step.done).length
  const menu = navItems(calcEnabled, riskEnabled, canEdit, isServiceAdmin)
  const modules = visibleModules(code, isServiceAdmin, menu)
  const { open, toggle } = useOpenCard(!readiness.isPending)

  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <span className="label">{name}</span>
        <h2 className={styles.title}>Начало работы</h2>
        <p className={styles.lead}>
          {canEdit
            ? 'Заполните контур по шагам. Ниже описано, как работает каждый модуль.'
            : 'Здесь видно, какие данные уже загружены и как работает каждый модуль.'}
        </p>
      </header>

      <section className={styles.section} aria-labelledby="guide-steps">
        <h3 id="guide-steps" className={styles.sectionTitle}>
          Порядок заполнения
        </h3>
        {readiness.data ? (
          <p>
            {done === required.length
              ? `Обязательные шаги выполнены: ${done} из ${required.length}.`
              : `Заполнено ${done} из ${required.length} обязательных шагов.`}
          </p>
        ) : readiness.isError ? (
          <div className={styles.failed}>
            <p role="alert">
              Не удалось загрузить состояние заполнения. Шаги показаны без отметок о выполнении.
            </p>
            <Button variant="secondary" onClick={() => void readiness.refetch()}>
              Повторить
            </Button>
          </div>
        ) : (
          <p role="status">Проверяем, что уже загружено…</p>
        )}
        <p className={styles.meta}>
          {canEdit ? 'Шаблон — файл нужной формы для ваших данных. ' : ''}
          {EXAMPLE_NOTE_FULL}
        </p>
        <Card className={styles.stepsCard}>
          <StepList steps={readiness.data?.steps} />
        </Card>
      </section>

      <section className={styles.section} aria-labelledby="guide-modules">
        <h3 id="guide-modules" className={styles.sectionTitle}>
          Модули
        </h3>
        {modules.map((module) => (
          <ModuleCard
            key={module.id}
            module={module}
            canEdit={canEdit}
            open={open === module.id}
            onToggle={() => toggle(module.id)}
          />
        ))}
      </section>

      <div className={styles.pair}>
        <Roles current={role} />
        <Contours />
      </div>
      <Glossary calcEnabled={calcEnabled} />
    </div>
  )
}

/**
 * Открытая карточка — якорь адреса (`#risks`), в хранилища браузера ничего не пишется. К карточке
 * прокручивает только переход по ссылке: по своей кнопке она уже на экране. Состояние шагов
 * (`settled`) меняет их высоту, поэтому после его загрузки прокрутка один раз повторяется.
 */
function useOpenCard(settled: boolean) {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const shown = useRef('')
  const open = hash.slice(1)

  useEffect(() => {
    if (open === shown.current) return
    shown.current = settled ? open : ''
    if (!open) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    document.getElementById(open)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' })
  }, [open, settled])

  const toggle = (id: string) => {
    shown.current = open === id ? '' : id
    navigate({ hash: shown.current }, { replace: true })
  }
  return { open, toggle }
}

function Roles({ current }: { current?: Role }) {
  return (
    <Card>
      <section className={styles.section} aria-labelledby="guide-roles">
        <h3 id="guide-roles" className={styles.sectionTitle}>
          Роли
        </h3>
        <dl className={styles.terms}>
          {(Object.keys(ROLES) as Role[]).map((role) => (
            <div key={role}>
              <dt>
                {ROLE_LABELS[role]} {role === current ? <Chip>Ваша роль</Chip> : null}
              </dt>
              <dd>{ROLES[role]}</dd>
            </div>
          ))}
        </dl>
      </section>
    </Card>
  )
}

function Contours() {
  const { data: user } = useMe()
  const { contourLabel } = useServiceNames()
  const names = (user?.contours ?? []).map((item) => `«${contourLabel(item.code).name}»`)
  return (
    <Card>
      <section className={styles.section} aria-labelledby="guide-contours">
        <h3 id="guide-contours" className={styles.sectionTitle}>
          Контуры
        </h3>
        <p>
          Контур — отдельный набор данных: своя оргструктура, свои процессы и риски. Данные одного
          контура не видны в другом. Каждый контур заполняют отдельно.
        </p>
        <p>
          {names.length > 1
            ? `Вам доступны контуры ${names.join(' и ')}. Переключатель — в шапке страницы, на телефоне — под значком профиля.`
            : `Вам доступен контур ${names.join('')}.`}
        </p>
      </section>
    </Card>
  )
}

function Glossary({ calcEnabled }: { calcEnabled: boolean }) {
  return (
    <Card>
      <section className={styles.section} aria-labelledby="guide-glossary">
        <h3 id="guide-glossary" className={styles.sectionTitle}>
          Словарь
        </h3>
        <dl className={styles.glossary}>
          {GLOSSARY.filter((item) => calcEnabled || !item.calc).map(({ term, text }) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>
    </Card>
  )
}
