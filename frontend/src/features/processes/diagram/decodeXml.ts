/** Кодировка по метке порядка байтов (BOM): она важнее объявления XML. */
function bomLabel(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be'
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8'
  return null
}

/**
 * Текст BPMN из байтов файла: кодировка — по BOM (UTF-16LE / UTF-16BE / UTF-8, BOM в текст не
 * попадает), иначе из объявления `<?xml … encoding="…"?>`, по умолчанию UTF-8.
 */
export function decodeXml(buffer: ArrayBuffer): string {
  const bom = bomLabel(new Uint8Array(buffer, 0, Math.min(3, buffer.byteLength)))
  if (bom) return new TextDecoder(bom).decode(buffer)
  const head = new TextDecoder('latin1').decode(
    new Uint8Array(buffer, 0, Math.min(200, buffer.byteLength)),
  )
  const label = /<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/i
    .exec(head)?.[1]
    ?.trim()
    .toLowerCase()
  try {
    return new TextDecoder(label || 'utf-8').decode(buffer)
  } catch {
    return new TextDecoder('utf-8').decode(buffer)
  }
}
