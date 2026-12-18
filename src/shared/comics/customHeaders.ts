const CUSTOM_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BLOCKED_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailer',
  'upgrade',
  'via',
  'accept-encoding'
])

function cleanHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

export function isAllowedCustomHeaderName(name: string): boolean {
  return CUSTOM_HEADER_NAME_RE.test(name) && !BLOCKED_CUSTOM_HEADERS.has(name.toLowerCase())
}

export function applyCustomHeadersJson(out: Record<string, string>, raw?: string): void {
  if (!raw?.trim()) return
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string' || !isAllowedCustomHeaderName(name)) continue
    const cleaned = cleanHeaderValue(value)
    if (cleaned) out[name] = cleaned
  }
}

export function parseCustomHeadersText(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const idx = line.indexOf(':')
    const name = idx > 0 ? line.slice(0, idx).trim() : ''
    const value = idx > 0 ? cleanHeaderValue(line.slice(idx + 1)) : ''
    if (!name || !value) throw new Error(`自定义请求头格式错误（应为 Key: Value）：${line}`)
    if (!isAllowedCustomHeaderName(name)) throw new Error(`自定义请求头名称不合法或禁止使用：${name}`)
    out[name] = value
  }
  return out
}

export function formatCustomHeadersText(record: Record<string, string>): string {
  return Object.entries(record)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')
}
