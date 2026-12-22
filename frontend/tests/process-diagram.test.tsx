import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const viewer = vi.hoisted(() => ({
  importXML: vi.fn(),
  destroy: vi.fn(),
  zoom: vi.fn(),
}))

vi.mock('bpmn-js/lib/NavigatedViewer', () => ({
  default: vi.fn(function NavigatedViewer() {
    return {
      importXML: viewer.importXML,
      destroy: viewer.destroy,
      get: () => ({ zoom: viewer.zoom }),
    }
  }),
}))

const api = vi.hoisted(() => ({
  fetchDiagram: vi.fn(),
  fetchDiagramFile: vi.fn(),
  uploadDiagram: vi.fn(),
  deleteDiagram: vi.fn(),
  downloadDiagram: vi.fn(),
  openDiagramPdf: vi.fn(),
}))
vi.mock('../src/api/processDiagram', () => api)

import { ApiError } from '../src/api/client'
import { ToastProvider } from '../src/components'
import { ProcessDiagram } from '../src/features/processes/diagram/ProcessDiagram'
import BpmnViewer from '../src/features/processes/diagram/BpmnViewer'
import { decodeXml } from '../src/features/processes/diagram/decodeXml'

const XML = '<definitions><task name="Синт-задача"/></definitions>'

/** windows-1251: «А» = 0xC0 … «я» = 0xFF, «ё» = 0xB8 */
function win1251(text: string): Uint8Array {
  const bytes: number[] = []
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code >= 0x410 && code <= 0x44f) bytes.push(code - 0x410 + 0xc0)
    else if (ch === 'ё') bytes.push(0xb8)
    else bytes.push(code)
  }
  return new Uint8Array(bytes)
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('decodeXml', () => {
  it('читает windows-1251 по объявлению', () => {
    const src = `<?xml version="1.0" encoding="windows-1251"?>${XML}`
    expect(decodeXml(toBuffer(win1251(src)))).toContain('Синт-задача')
  })

  it('без объявления — UTF-8', () => {
    expect(decodeXml(toBuffer(new TextEncoder().encode(XML)))).toContain('Синт-задача')
  })

  it('UTF-16LE с BOM — по BOM, без BOM в тексте', () => {
    const src = `<?xml version="1.0" encoding="UTF-16"?>${XML}`
    const bytes = new Uint8Array(2 + src.length * 2)
    bytes.set([0xff, 0xfe])
    for (let i = 0; i < src.length; i++) {
      const code = src.charCodeAt(i)
      bytes[2 + i * 2] = code & 0xff
      bytes[3 + i * 2] = code >> 8
    }
    const text = decodeXml(toBuffer(bytes))
    expect(text).toContain('Синт-задача')
    expect(text.startsWith('<?xml')).toBe(true)
  })

  it('UTF-16BE с BOM', () => {
    const bytes = new Uint8Array(2 + XML.length * 2)
    bytes.set([0xfe, 0xff])
    for (let i = 0; i < XML.length; i++) {
      const code = XML.charCodeAt(i)
      bytes[2 + i * 2] = code >> 8
      bytes[3 + i * 2] = code & 0xff
    }
    expect(decodeXml(toBuffer(bytes))).toBe(XML)
  })

  it('UTF-8 с BOM — BOM убирается, объявление не мешает', () => {
    const src = `<?xml version="1.0" encoding="windows-1251"?>${XML}`
    const utf8 = new TextEncoder().encode(src)
    const bytes = new Uint8Array(3 + utf8.length)
    bytes.set([0xef, 0xbb, 0xbf])
    bytes.set(utf8, 3)
    expect(decodeXml(toBuffer(bytes))).toBe(src)
  })

  it('неизвестная кодировка — UTF-8', () => {
    const src = `<?xml version="1.0" encoding="x-unknown"?>${XML}`
    expect(decodeXml(toBuffer(new TextEncoder().encode(src)))).toContain('Синт-задача')
  })
})

describe('BpmnViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    viewer.importXML.mockResolvedValue({ warnings: [] })
    viewer.zoom.mockImplementation((arg?: unknown) => (arg === undefined ? 1 : undefined))
  })

  it('импортирует xml и вписывает схему', async () => {
    render(<BpmnViewer xml={XML} onError={() => {}} />)
    await waitFor(() => expect(viewer.zoom).toHaveBeenCalledWith('fit-viewport'))
    expect(viewer.importXML).toHaveBeenCalledWith(XML)
  })

  it('кнопки масштаба', async () => {
    const user = userEvent.setup()
    render(<BpmnViewer xml={XML} onError={() => {}} />)
    await waitFor(() => expect(viewer.zoom).toHaveBeenCalledWith('fit-viewport'))
    viewer.zoom.mockClear()
    viewer.zoom.mockImplementation((arg?: unknown) => (arg === undefined ? 1 : undefined))

    await user.click(screen.getByRole('button', { name: 'Увеличить' }))
    expect(viewer.zoom).toHaveBeenLastCalledWith(expect.any(Number))
    expect(viewer.zoom.mock.lastCall?.[0]).toBeGreaterThan(1)

    await user.click(screen.getByRole('button', { name: 'Уменьшить' }))
    expect(viewer.zoom.mock.lastCall?.[0]).toBeLessThan(1)

    await user.click(screen.getByRole('button', { name: 'Вписать' }))
    expect(viewer.zoom).toHaveBeenLastCalledWith('fit-viewport')
  })

  it('ошибка импорта вызывает onError', async () => {
    viewer.importXML.mockRejectedValue(new Error('bad'))
    const onError = vi.fn()
    render(<BpmnViewer xml="x" onError={onError} />)
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
  })

  it('размонтирование уничтожает просмотрщик', async () => {
    const { unmount } = render(<BpmnViewer xml={XML} onError={() => {}} />)
    await waitFor(() => expect(viewer.zoom).toHaveBeenCalled())
    unmount()
    expect(viewer.destroy).toHaveBeenCalled()
  })
})

const BPMN_INFO = {
  kind: 'bpmn' as const,
  filename: 'Синт-схема.bpmn',
  size: 2048,
  uploaded_at: '2026-12-15T10:00:00Z',
  uploaded_by: 'synt-user',
}
const PDF_INFO = { ...BPMN_INFO, kind: 'pdf' as const, filename: 'Синт-схема.pdf' }

describe('ProcessDiagram', () => {
  let current: typeof BPMN_INFO | typeof PDF_INFO | null

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    current = null
    viewer.importXML.mockResolvedValue({ warnings: [] })
    viewer.zoom.mockImplementation((arg?: unknown) => (arg === undefined ? 1 : undefined))
    api.fetchDiagram.mockImplementation(async () => current)
    api.fetchDiagramFile.mockResolvedValue(toBuffer(new TextEncoder().encode(XML)))
    api.uploadDiagram.mockImplementation(async () => {
      current = PDF_INFO
      return PDF_INFO
    })
    api.deleteDiagram.mockImplementation(async () => {
      current = null
    })
    api.downloadDiagram.mockResolvedValue(undefined)
    api.openDiagramPdf.mockResolvedValue(undefined)
  })

  function show(editable: boolean) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <ProcessDiagram number="1.1" editable={editable} />
        </ToastProvider>
      </QueryClientProvider>,
    )
  }

  it('нет схемы, просмотр: пустое состояние, из кнопок — только пример файла', async () => {
    show(false)
    expect(await screen.findByText('Схема процесса не загружена')).toBeInTheDocument()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Скачать пример'])
  })

  it('нет схемы, правка: загрузка с подсказкой и accept', async () => {
    show(true)
    expect(await screen.findByRole('button', { name: 'Загрузить схему' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'Файл BPMN из Business Studio, Stormbpmn или другого редактора, либо PDF; до 10 МБ',
      ),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Файл схемы процесса')).toHaveAttribute('accept', '.bpmn,.pdf')
  })

  it('BPMN: просмотрщик, строка сведений и действия', async () => {
    current = BPMN_INFO
    show(true)
    expect(await screen.findByRole('group', { name: 'Масштаб схемы' })).toBeInTheDocument()
    expect(viewer.importXML).toHaveBeenCalledWith(XML)
    expect(screen.getByText(/Синт-схема\.bpmn · 2 КБ · загрузил synt-user · /)).toBeInTheDocument()
    for (const name of ['Скачать', 'Заменить схему', 'Удалить схему'])
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
  })

  it('BPMN, просмотр: только «Скачать»', async () => {
    current = BPMN_INFO
    show(false)
    expect(await screen.findByRole('button', { name: 'Скачать' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Заменить схему' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Удалить схему' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скачать пример' })).toBeNull()
  })

  it('ошибка отрисовки: сообщение и «Скачать»', async () => {
    current = BPMN_INFO
    viewer.importXML.mockRejectedValue(new Error('bad'))
    show(false)
    expect(await screen.findByText('Схему не удалось показать')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Скачать' })).toBeInTheDocument()
  })

  it('PDF: «Открыть PDF» и «Скачать», просмотрщика нет', async () => {
    current = PDF_INFO
    const user = userEvent.setup()
    show(false)
    await user.click(await screen.findByRole('button', { name: 'Открыть PDF' }))
    expect(screen.getByText(/Синт-схема\.pdf · 2 КБ · загрузил synt-user · /)).toBeInTheDocument()
    expect(api.openDiagramPdf).toHaveBeenCalledWith('1.1', 'Синт-схема.pdf')
    await user.click(screen.getByRole('button', { name: 'Скачать' }))
    expect(api.downloadDiagram).toHaveBeenCalledWith('1.1', 'Синт-схема.pdf')
    expect(screen.queryByRole('group', { name: 'Масштаб схемы' })).toBeNull()
    expect(api.fetchDiagramFile).not.toHaveBeenCalled()
  })

  it('windows-1251: просмотрщик получает правильно декодированный текст', async () => {
    current = BPMN_INFO
    const src = `<?xml version="1.0" encoding="windows-1251"?>${XML}`
    api.fetchDiagramFile.mockResolvedValue(toBuffer(win1251(src)))
    show(false)
    await screen.findByRole('group', { name: 'Масштаб схемы' })
    expect(viewer.importXML).toHaveBeenCalledWith(src)
    expect(viewer.importXML.mock.calls[0][0]).toContain('Синт-задача')
  })

  it('удаление с подтверждением возвращает пустое состояние', async () => {
    current = PDF_INFO
    const user = userEvent.setup()
    show(true)
    await user.click(await screen.findByRole('button', { name: 'Удалить схему' }))
    const dialog = await screen.findByRole('dialog', { name: 'Удалить схему процесса?' })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    expect(api.deleteDiagram).toHaveBeenCalledWith('1.1')
    expect(await screen.findByText('Схема процесса не загружена')).toBeInTheDocument()
  })

  it('замена BPMN на PDF меняет вид', async () => {
    current = BPMN_INFO
    const user = userEvent.setup()
    show(true)
    await screen.findByRole('group', { name: 'Масштаб схемы' })
    await user.upload(
      screen.getByLabelText('Файл схемы процесса'),
      new File(['%PDF'], 'Синт-схема.pdf', { type: 'application/pdf' }),
    )
    expect(await screen.findByRole('button', { name: 'Открыть PDF' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Масштаб схемы' })).toBeNull()
  })

  it('замена BPMN на PDF: файл схемы не перечитывается, ошибки отрисовки нет', async () => {
    current = BPMN_INFO
    api.uploadDiagram.mockImplementation(async () => {
      current = { ...PDF_INFO, uploaded_at: '2026-12-15T11:00:00Z' }
      api.fetchDiagramFile.mockResolvedValue(toBuffer(new TextEncoder().encode('%PDF-1.7')))
      viewer.importXML.mockRejectedValue(new Error('not xml'))
      return current
    })
    const user = userEvent.setup()
    show(true)
    await screen.findByRole('group', { name: 'Масштаб схемы' })
    await user.upload(
      screen.getByLabelText('Файл схемы процесса'),
      new File(['%PDF'], 'Синт-схема.pdf', { type: 'application/pdf' }),
    )
    expect(await screen.findByRole('button', { name: 'Открыть PDF' })).toBeInTheDocument()
    expect(api.fetchDiagramFile).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Схему не удалось показать')).toBeNull()
  })

  it('замена BPMN на BPMN: файл перечитывается для новой загрузки', async () => {
    current = BPMN_INFO
    const next = '<definitions><task name="Синт-новая"/></definitions>'
    api.uploadDiagram.mockImplementation(async () => {
      current = { ...BPMN_INFO, uploaded_at: '2026-12-15T11:00:00Z' }
      api.fetchDiagramFile.mockResolvedValue(toBuffer(new TextEncoder().encode(next)))
      return current
    })
    const user = userEvent.setup()
    show(true)
    await screen.findByRole('group', { name: 'Масштаб схемы' })
    await user.upload(
      screen.getByLabelText('Файл схемы процесса'),
      new File(['<x/>'], 'Синт-схема.bpmn'),
    )
    await waitFor(() => expect(viewer.importXML).toHaveBeenLastCalledWith(next))
    expect(api.fetchDiagramFile).toHaveBeenCalledTimes(2)
  })

  it('удаление BPMN: файл схемы не перечитывается', async () => {
    current = BPMN_INFO
    const user = userEvent.setup()
    show(true)
    await screen.findByRole('group', { name: 'Масштаб схемы' })
    await user.click(screen.getByRole('button', { name: 'Удалить схему' }))
    const dialog = await screen.findByRole('dialog', { name: 'Удалить схему процесса?' })
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    expect(await screen.findByText('Схема процесса не загружена')).toBeInTheDocument()
    expect(api.fetchDiagramFile).toHaveBeenCalledTimes(1)
  })

  it('ошибка загрузки 422 показывает текст сервера', async () => {
    const user = userEvent.setup()
    api.uploadDiagram.mockRejectedValue(new ApiError(422, 'Синт-ошибка: файл не похож на BPMN'))
    show(true)
    await user.upload(
      await screen.findByLabelText('Файл схемы процесса'),
      new File(['x'], 'Синт-схема.bpmn'),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Синт-ошибка: файл не похож на BPMN')
  })

  it('в localStorage и sessionStorage ничего не пишется', async () => {
    current = PDF_INFO
    const user = userEvent.setup()
    show(true)
    await user.click(await screen.findByRole('button', { name: 'Открыть PDF' }))
    await user.click(screen.getByRole('button', { name: 'Заменить схему' }))
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})
