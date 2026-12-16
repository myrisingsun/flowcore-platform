import type { QueryClient } from '@tanstack/react-query'
import { ME_QUERY_KEY } from '../api/auth'
import {
  deleteUiPreference,
  fetchUiPreference,
  saveUiPreference,
  tablePreferencesQuery,
  UI_PREFS_KEY,
  type TablePrefsValue,
  type UiPreference,
} from '../api/uiPreferences'
import { EMPTY_PREFS, normalizePrefs, SAVE_DELAY_MS, toBody } from './columnPrefs'

/**
 * Черновики настроек столбцов (спринт 25) — одно хранилище на QueryClient, общее для всех
 * экземпляров таблицы с одним id:
 * - значение на экране — локальное (после первого изменения) или серверное из предзагрузки;
 * - изменение до известного серверного значения (предзагрузка идёт или упала) копится в
 *   черновике и сливается с серверным значением (ожидание предзагрузки, иначе GET по ключу);
 * - PUT — через паузу SAVE_DELAY_MS, запросы по ключу строго по очереди (PUT, DELETE);
 * - beforeunload / pagehide / уход вкладки в фон — несохранённое уходит сразу (fetch keepalive);
 * - выход и смена пользователя — `clear()`: отложенное не отправляется, ответы старых
 *   запросов не применяются, уведомлений нет.
 */

type Change = (value: TablePrefsValue) => TablePrefsValue

interface Entry {
  /** Значение на экране после изменений этой сессии; undefined — серверное */
  value: TablePrefsValue | undefined
  /** Изменения, ждущие серверного значения */
  draft: Change[] | null
  /** К отправке (PUT после паузы) */
  pending: TablePrefsValue | null
  timer: ReturnType<typeof setTimeout> | undefined
  /** Очередь запросов по ключу */
  queue: Promise<void>
  listeners: Set<() => void>
}

const SAVE_ERROR =
  'Не удалось сохранить настройки столбцов. Они действуют до перезагрузки страницы.'
const RESET_ERROR = 'Не удалось сбросить настройки столбцов на сервере. Попробуйте ещё раз.'

export class PrefsStore {
  private entries = new Map<string, Entry>()
  /** Поколение сессии: после выхода ответы и таймеры прошлой сессии игнорируются */
  private generation = 0
  private notify: ((text: string) => void) | null = null

  constructor(private client: QueryClient) {
    if (typeof window === 'undefined') return
    // beforeunload — раньше выгрузки документа (перезагрузка, переход), pagehide — закрытие
    // вкладки и bfcache; повторная отправка исключена (pending очищается)
    window.addEventListener('beforeunload', () => this.flushAll(true))
    window.addEventListener('pagehide', () => this.flushAll(true))
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushAll(true)
    })
  }

  /** Уведомления об ошибках сохранения (тост приложения). */
  setNotify(notify: ((text: string) => void) | null) {
    this.notify = notify
  }

  private entry(key: string): Entry {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        value: undefined,
        draft: null,
        pending: null,
        timer: undefined,
        queue: Promise.resolve(),
        listeners: new Set(),
      }
      this.entries.set(key, entry)
    }
    return entry
  }

  subscribe(key: string, listener: () => void): () => void {
    const entry = this.entry(key)
    entry.listeners.add(listener)
    return () => {
      entry.listeners.delete(listener)
      // последняя таблица с этим id ушла с экрана — несохранённое отправляется сразу
      if (entry.listeners.size === 0) this.flush(key)
    }
  }

  get(key: string): TablePrefsValue | undefined {
    return this.entries.get(key)?.value
  }

  private set(key: string, value: TablePrefsValue | undefined) {
    const entry = this.entry(key)
    entry.value = value
    entry.listeners.forEach((listener) => listener())
  }

  /** Пользователь сессии (id, в тестовых ответах без id — логин). */
  private user(): string | undefined {
    const me = this.client.getQueryData<{ id?: string; login?: string } | null>(ME_QUERY_KEY)
    return me ? (me.id ?? me.login) : undefined
  }

  /** Серверное значение из успешной предзагрузки; undefined — ещё неизвестно. */
  private server(key: string): TablePrefsValue | undefined {
    const list = this.client.getQueryData<UiPreference[]>(UI_PREFS_KEY)
    return list ? normalizePrefs(list.find((item) => item.key === key)?.value) : undefined
  }

  /** Серверное значение: ждём предзагрузку (с повтором), не удалась — GET по ключу. */
  private async base(key: string): Promise<TablePrefsValue> {
    try {
      const list = await this.client.fetchQuery(tablePreferencesQuery)
      return normalizePrefs(list.find((item) => item.key === key)?.value)
    } catch {
      return normalizePrefs((await fetchUiPreference(key))?.value)
    }
  }

  commit(key: string, change: Change) {
    const entry = this.entry(key)
    if (entry.draft) {
      entry.draft.push(change)
      this.set(key, change(entry.value ?? EMPTY_PREFS))
      return
    }
    const known = entry.value ?? this.server(key)
    if (known) {
      this.set(key, change(known))
      this.schedule(key)
      return
    }
    entry.draft = [change]
    this.set(key, change(EMPTY_PREFS))
    const generation = this.generation
    const user = this.user()
    const current = () => generation === this.generation && user === this.user()
    this.base(key).then(
      (server) => {
        if (!current()) return
        const draft = entry.draft ?? []
        entry.draft = null
        this.set(
          key,
          draft.reduce((value, apply) => apply(value), server),
        )
        this.schedule(key)
      },
      () => {
        if (!current()) return
        // серверное значение не получить — не перезаписываем его; экран не откатывается
        entry.draft = null
        this.notify?.(SAVE_ERROR)
      },
    )
  }

  private schedule(key: string) {
    const entry = this.entry(key)
    entry.pending = entry.value ?? null
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => this.flush(key), SAVE_DELAY_MS)
  }

  /** Отправить несохранённое сразу; `keepalive` — при закрытии и перезагрузке вкладки. */
  flush(key: string, keepalive = false) {
    const entry = this.entry(key)
    clearTimeout(entry.timer)
    entry.timer = undefined
    const value = entry.pending
    entry.pending = null
    if (!value) return
    const body = toBody(value)
    if (keepalive) {
      void saveUiPreference(key, body, { keepalive: true }).catch(() => {})
      return
    }
    this.enqueue(key, () => saveUiPreference(key, body), SAVE_ERROR)
  }

  flushAll(keepalive = false) {
    for (const key of this.entries.keys()) this.flush(key, keepalive)
  }

  /** Запрос по ключу — после завершения предыдущего (PUT и DELETE не обгоняют друг друга). */
  private enqueue(key: string, run: () => Promise<unknown>, error: string) {
    const entry = this.entry(key)
    const generation = this.generation
    entry.queue = entry.queue.then(async () => {
      if (generation !== this.generation) return
      try {
        await run()
      } catch {
        if (generation === this.generation) this.notify?.(error)
      }
    })
  }

  /** «Сбросить»: отложенное отменяется (во всех экземплярах), DELETE — после ушедшего PUT. */
  reset(key: string) {
    const entry = this.entry(key)
    clearTimeout(entry.timer)
    entry.timer = undefined
    entry.pending = null
    entry.draft = null
    this.set(key, EMPTY_PREFS)
    this.enqueue(key, () => deleteUiPreference(key), RESET_ERROR)
  }

  /** Выход и смена пользователя: всё отложенное отбрасывается, экран — по умолчанию. */
  clear() {
    this.generation += 1
    for (const [key, entry] of this.entries) {
      clearTimeout(entry.timer)
      entry.timer = undefined
      entry.pending = null
      entry.draft = null
      entry.queue = Promise.resolve()
      this.set(key, undefined)
    }
  }
}

const stores = new WeakMap<QueryClient, PrefsStore>()

export function prefsStore(client: QueryClient): PrefsStore {
  let store = stores.get(client)
  if (!store) {
    store = new PrefsStore(client)
    stores.set(client, store)
  }
  return store
}

/** Сброс настроек сессии (выход, смена пользователя, выход в соседней вкладке). */
export function clearTablePrefs(client: QueryClient) {
  stores.get(client)?.clear()
  client.removeQueries({ queryKey: UI_PREFS_KEY })
}
