/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { guessComicMime } from '../comicSort'
import type { ComicLayoutMode, ComicReadDirection } from '../types'
import { applyCustomHeadersJson } from './customHeaders'
import { suwayomiSource } from './suwayomiClient'
import {
  ComicSourceError,
  MAX_COMIC_PAGES,
  type ComicChapterInput,
  type ComicRemotePageInput,
  type ComicSeriesPayload,
  type ComicSourceAdapter,
  type ComicSourceContext
} from './types'

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const OPDS_PSE_REL = 'http://vaemendis.net/opds-pse/stream'
const OPDS_PSE_NS = 'http://vaemendis.net/opds-pse/ns'
const OPDS_IMAGE_REL = 'http://opds-spec.org/image'
const OPDS_THUMBNAIL_REL = 'http://opds-spec.org/image/thumbnail'

/** Pure-JS UTF-8 Base64 encoder shared across Desktop Node and Android WebView. */
export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += B64_CHARS[(triple >> 18) & 0x3f]
    out += B64_CHARS[(triple >> 12) & 0x3f]
    out += i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 0x3f] : '='
    out += i + 2 < bytes.length ? B64_CHARS[triple & 0x3f] : '='
  }
  return out
}

/** Validates an http/https URL with no embedded credentials and returns its normalized form. */
export function assertHttpComicUrl(rawUrl: string): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed) {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', '无效的漫画 URL')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', `无效的漫画 URL：${trimmed}`, { url: trimmed })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', `仅支持 http/https 协议：${parsed.protocol}`, {
      url: trimmed
    })
  }
  if (parsed.username || parsed.password) {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', '不允许在漫画 URL 中包含用户名或密码', {
      url: trimmed
    })
  }
  return parsed.toString()
}

/** Resolves a relative or absolute reference against `baseUrl` within http/https bounds. */
export function resolveComicHttpUrl(baseUrl: string, ref: string): string | null {
  const raw = typeof ref === 'string' ? ref.trim() : ''
  if (!raw) return null
  try {
    const resolved = new URL(raw, baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    if (resolved.username || resolved.password) return null
    return resolved.toString()
  } catch {
    return null
  }
}

function getHeaderCaseInsensitive(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v
  }
  return undefined
}

/**
 * Detects Cloudflare Turnstile/JS challenge, hCaptcha, or reCAPTCHA challenge pages.
 * Returns `ComicSourceError('ERR_CHALLENGE_REQUIRED')` when matched, or `null`.
 */
export function detectChallengeResponse(
  status: number,
  headers: Record<string, string>,
  bodyText: string
): ComicSourceError | null {
  const cfMitigated = getHeaderCaseInsensitive(headers, 'cf-mitigated')
  if (cfMitigated && cfMitigated.trim().length > 0) {
    return new ComicSourceError(
      'ERR_CHALLENGE_REQUIRED',
      '目标站点触发了 Cloudflare 安全验证，请在浏览器完成验证后重试',
      { status }
    )
  }

  const body = bodyText || ''
  const hasCloudflareMarker =
    body.includes('Attention Required! | Cloudflare') ||
    body.includes('challenges.cloudflare.com') ||
    body.includes('cf-turnstile') ||
    (body.includes('Just a moment...') &&
      (body.includes('_cf_chl_opt') || body.includes('challenge-platform') || body.includes('cf-browser-verification')))

  if (hasCloudflareMarker) {
    return new ComicSourceError(
      'ERR_CHALLENGE_REQUIRED',
      '目标站点触发了 Cloudflare 人机验证，请在浏览器完成验证后重试',
      { status }
    )
  }

  const hasCaptchaMarker =
    body.includes('hcaptcha.com/1/api.js') ||
    /\bclass=["'][^"']*\bh-captcha\b/i.test(body) ||
    body.includes('google.com/recaptcha/api.js') ||
    body.includes('recaptcha/api.js') ||
    /\bclass=["'][^"']*\bg-recaptcha\b/i.test(body)

  if (hasCaptchaMarker) {
    return new ComicSourceError(
      'ERR_CHALLENGE_REQUIRED',
      '目标站点触发了验证码挑战（hCaptcha / reCAPTCHA），请在浏览器完成验证后重试',
      { status }
    )
  }

  return null
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

/** Builds HTTP request headers from source auth configuration (`apiKey`, `username`/`password`, `cookie`, custom header). */
export function buildAuthHeaders(auth: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  const authorization = auth.authorization?.trim()
  const apiKey = (auth.apiKey || auth.token || '').trim()
  const username = auth.username ?? ''
  const password = auth.password ?? ''

  const authMode = auth.authMode
  if (authMode !== 'none') {
    if (authorization) {
      out.Authorization = sanitizeHeaderValue(authorization)
    } else if (apiKey) {
      out.Authorization = /^(?:Bearer|Basic|ApiKey)\s+/i.test(apiKey)
        ? sanitizeHeaderValue(apiKey)
        : `Bearer ${sanitizeHeaderValue(apiKey)}`
    } else if ((username || password) && authMode !== 'ui_login') {
      out.Authorization = `Basic ${encodeBase64Utf8(`${username}:${password}`)}`
    }
  }

  if (auth.cookie?.trim()) {
    out.Cookie = sanitizeHeaderValue(auth.cookie)
  }

  if (auth.xApiKey?.trim()) {
    out['X-API-Key'] = sanitizeHeaderValue(auth.xApiKey)
  }

  const customName = auth.headerName?.trim()
  const customValue = auth.headerValue?.trim()
  if (customName && customValue && !/[\r\n:]/.test(customName)) {
    out[customName] = sanitizeHeaderValue(customValue)
  }

  applyCustomHeadersJson(out, auth.customHeadersJson)
  return out
}


function resolveRequiredUrl(baseUrl: string, ref: string, label: string): string {
  const resolved = resolveComicHttpUrl(baseUrl, ref)
  if (!resolved) {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', `${label} URL 无效或超出 http/https 范围`)
  }
  return resolved
}

export function normalizeHeaderRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && k.trim() && !/[\r\n:]/.test(k)) {
      out[k.trim()] = sanitizeHeaderValue(v)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function normalizeFeedPage(raw: unknown, baseUrl: string, index: number): ComicRemotePageInput {
  if (typeof raw === 'string') {
    return { url: resolveRequiredUrl(baseUrl, raw, `第 ${index + 1} 页`) }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `漫画 Feed 第 ${index + 1} 页格式无效`)
  }
  const rec = raw as Record<string, unknown>
  if (typeof rec.url !== 'string' || !rec.url.trim()) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `漫画 Feed 第 ${index + 1} 页缺少 url`)
  }
  const url = resolveRequiredUrl(baseUrl, rec.url, `第 ${index + 1} 页`)
  const headers = normalizeHeaderRecord(rec.headers)
  return {
    url,
    ...(typeof rec.name === 'string' && rec.name.trim() ? { name: rec.name.trim() } : {}),
    ...(typeof rec.mime === 'string' && rec.mime.trim() ? { mime: rec.mime.trim() } : {}),
    ...(typeof rec.width === 'number' && Number.isFinite(rec.width) && rec.width > 0
      ? { width: rec.width }
      : {}),
    ...(typeof rec.height === 'number' && Number.isFinite(rec.height) && rec.height > 0
      ? { height: rec.height }
      : {}),
    ...(headers ? { headers } : {}),
    ...(typeof rec.cacheKey === 'string' && rec.cacheKey.trim() ? { cacheKey: rec.cacheKey.trim() } : {})
  }
}

const COMIC_READ_DIRECTIONS = new Set(['rtl', 'ltr'])
const COMIC_VIEW_MODES = new Set(['strip', 'single', 'double'])

function parseComicFeedPayload(raw: unknown, baseUrl: string): ComicSeriesPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', '不是有效的 MoonBeam Comic Feed JSON 对象')
  }
  const rec = raw as Record<string, unknown>
  if (rec.moonbeamComicFeed !== 1) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'Comic Feed 缺少有效的 moonbeamComicFeed === 1 声明')
  }
  if (typeof rec.title !== 'string' || !rec.title.trim()) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'Comic Feed 缺少有效标题')
  }
  if (!Array.isArray(rec.chapters)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'Comic Feed 缺少 chapters 数组')
  }

  let totalPages = 0
  const chapters: ComicChapterInput[] = rec.chapters.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `第 ${idx + 1} 章格式无效`)
    }
    const ch = item as Record<string, unknown>
    const title = typeof ch.title === 'string' && ch.title.trim() ? ch.title.trim() : `第 ${idx + 1} 话`
    const sourceUrl =
      typeof ch.sourceUrl === 'string' && ch.sourceUrl.trim()
        ? resolveRequiredUrl(baseUrl, ch.sourceUrl, `${title} sourceUrl`)
        : undefined
    const pagesUrl =
      typeof ch.pagesUrl === 'string' && ch.pagesUrl.trim()
        ? resolveRequiredUrl(baseUrl, ch.pagesUrl, `${title} pagesUrl`)
        : undefined
    const remoteUrl =
      typeof ch.remoteUrl === 'string' && ch.remoteUrl.trim()
        ? resolveRequiredUrl(baseUrl, ch.remoteUrl, `${title} remoteUrl`)
        : undefined

    let pages: ComicRemotePageInput[] | undefined
    if (ch.pages !== undefined) {
      if (!Array.isArray(ch.pages)) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${title}」的 pages 必须为数组`)
      }
      pages = ch.pages.map((p, pIdx) => normalizeFeedPage(p, baseUrl, pIdx))
      totalPages += pages.length
    } else if (!pagesUrl && !sourceUrl) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${title}」既没有 pages 也没有 pagesUrl`)
    }

    const declaredCount =
      typeof ch.pageCount === 'number' && Number.isFinite(ch.pageCount) && ch.pageCount > 0
        ? Math.floor(ch.pageCount)
        : undefined
    if (!pages && declaredCount) {
      totalPages += declaredCount
    }

    if (totalPages > MAX_COMIC_PAGES) {
      throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `漫画总页数超过上限（${MAX_COMIC_PAGES} 页）`)
    }

    return {
      ...(typeof ch.remoteId === 'string' && ch.remoteId.trim() ? { remoteId: ch.remoteId.trim() } : {}),
      title,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(pagesUrl ? { pagesUrl } : {}),
      ...(remoteUrl ? { remoteUrl } : {}),
      ...(typeof ch.updatedAt === 'number' && Number.isFinite(ch.updatedAt) ? { updatedAt: ch.updatedAt } : {}),
      ...(pages ? { pages } : {}),
      ...(declaredCount ? { pageCount: declaredCount } : {})
    }
  })

  const coverUrl =
    typeof rec.coverUrl === 'string' && rec.coverUrl.trim()
      ? resolveComicHttpUrl(baseUrl, rec.coverUrl) ?? undefined
      : undefined
  const headers = normalizeHeaderRecord(rec.headers)
  const defaultDirection = COMIC_READ_DIRECTIONS.has(rec.defaultDirection as string) ? rec.defaultDirection : undefined
  const defaultMode = COMIC_VIEW_MODES.has(rec.defaultMode as string) ? rec.defaultMode : undefined

  return {
    ...(typeof rec.remoteId === 'string' && rec.remoteId.trim() ? { remoteId: rec.remoteId.trim() } : {}),
    title: rec.title.trim(),
    ...(typeof rec.author === 'string' && rec.author.trim() ? { author: rec.author.trim() } : {}),
    ...(typeof rec.description === 'string' && rec.description.trim()
      ? { description: rec.description.trim() }
      : {}),
    ...(coverUrl ? { coverUrl } : {}),
    ...(headers ? { headers } : {}),
    ...(defaultDirection ? { defaultDirection: defaultDirection as ComicReadDirection } : {}),
    ...(defaultMode ? { defaultMode: defaultMode as ComicLayoutMode } : {}),
    chapters
  }
}

function notModifiedSeries(etag: string | undefined): ComicSeriesPayload {
  return { title: '', chapters: [], notModified: true, ...(etag ? { etag } : {}) }
}

export const comicFeedSource: ComicSourceAdapter = {
  id: 'builtin:comic-feed',
  name: 'MoonBeam Comic Feed (JSON)',
  builtin: true,
  authFields: [
    { key: 'apiKey', label: 'Bearer Token / API Key', type: 'password', secret: true },
    { key: 'xApiKey', label: 'X-API-Key 请求头', type: 'password', secret: true, placeholder: '如 Komga / 自建服务的 X-API-Key' },
    { key: 'username', label: '用户名 (Basic)', type: 'text' },
    { key: 'password', label: '密码 (Basic)', type: 'password', secret: true },
    { key: 'cookie', label: 'Cookie', type: 'password', secret: true }
  ],
  urlPatterns: ['\\.json(?:[?#].*)?$'],
  async match(url, ctx) {
    let pathname = ''
    let search = ''
    try {
      const parsed = new URL(url)
      pathname = parsed.pathname.toLowerCase()
      search = parsed.search.toLowerCase()
      if (pathname.endsWith('.json')) return true
    } catch {
      return false
    }
    const headers = buildAuthHeaders(ctx.getAuth('builtin:comic-feed'))
    const hasConfiguredCredentials = Object.keys(headers).length > 0
    const looksLikeJson = pathname.includes('json') || search.includes('json')
    try {
      const res = await ctx.fetchText(url, { headers })
      const data = JSON.parse(res.text) as Record<string, unknown>
      return Boolean(data && typeof data === 'object' && !Array.isArray(data) && data.moonbeamComicFeed === 1)
    } catch (error) {
      if (error instanceof ComicSourceError) {
        if (error.code === 'ERR_CHALLENGE_REQUIRED') {
          throw error
        }
        if (error.code === 'ERR_AUTH_REQUIRED') {
          if (hasConfiguredCredentials && looksLikeJson) {
            throw error
          }
          return false
        }
      }
      return false
    }
  },
  async fetchSeries(url, ctx, options) {
    const headers = buildAuthHeaders(ctx.getAuth('builtin:comic-feed'))
    const res = await ctx.fetchJson<unknown>(url, { headers, etag: options?.etag })
    if (res.notModified) return notModifiedSeries(res.headers.etag || options?.etag)
    const payload = parseComicFeedPayload(res.data, res.url || url)
    if (res.headers.etag && !payload.etag) {
      payload.etag = res.headers.etag
    }
    return payload
  },
  async fetchChapterPages(chapter, seriesUrl, ctx) {
    const targetRef = chapter.sourceUrl || chapter.remoteUrl
    if (!targetRef) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」缺少拉取地址`)
    }
    const chapterUrl = resolveRequiredUrl(seriesUrl, targetRef, chapter.title)
    let isSameOrigin = false
    try {
      isSameOrigin = new URL(chapterUrl).origin === new URL(assertHttpComicUrl(seriesUrl)).origin
    } catch {
      isSameOrigin = false
    }
    const headers = isSameOrigin ? buildAuthHeaders(ctx.getAuth('builtin:comic-feed')) : undefined
    const res = await ctx.fetchJson<unknown>(chapterUrl, headers ? { headers } : undefined)
    let rawPages: unknown
    if (Array.isArray(res.data)) {
      rawPages = res.data
    } else if (res.data && typeof res.data === 'object') {
      const rec = res.data as Record<string, unknown>
      rawPages = rec.pages ?? rec.items
    }
    if (!Array.isArray(rawPages)) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」未返回有效 pages 数组`)
    }
    if (rawPages.length > MAX_COMIC_PAGES) {
      throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `单章页数超过上限（${MAX_COMIC_PAGES} 页）`)
    }
    return rawPages.map((p, idx) => normalizeFeedPage(p, res.url || chapterUrl, idx))
  }
}

function directChildElements(parent: Element, localName: string): Element[] {
  const out: Element[] = []
  for (const child of Array.from(parent.children)) {
    const name = child.localName || child.tagName.split(':').pop() || child.tagName
    if (name === localName) out.push(child)
  }
  return out
}

function firstDirectText(parent: Element, localName: string): string | undefined {
  const el = directChildElements(parent, localName)[0]
  const text = el?.textContent?.trim()
  return text ? text : undefined
}

function readPseCount(link: Element): number | undefined {
  const raw =
    link.getAttribute('pse:count') ??
    link.getAttributeNS?.(OPDS_PSE_NS, 'count') ??
    Array.from(link.attributes).find((attr) => attr.localName === 'count' || attr.name.endsWith(':count'))?.value
  if (!raw) return undefined
  const parsed = Number.parseInt(raw.trim(), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

const SUPPORTED_COMIC_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp'
])

function normalizeOpdsComicMime(mimeHint: string | undefined): string | undefined {
  if (!mimeHint) return undefined
  const base = mimeHint.split(';')[0]?.trim().toLowerCase()
  if (!base || !SUPPORTED_COMIC_IMAGE_MIMES.has(base)) return undefined
  return base === 'image/jpg' ? 'image/jpeg' : base
}

function expandOpdsPageTemplate(
  templateUrl: string,
  count: number,
  mimeHint?: string
): ComicRemotePageInput[] {
  if (count > MAX_COMIC_PAGES) {
    throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `OPDS 章节页数超过上限（${MAX_COMIC_PAGES} 页）`)
  }
  const pages: ComicRemotePageInput[] = []
  const pageNumberRe = /(?:\{pageNumber\}|%7BpageNumber%7D)/gi
  const maxWidthRe = /(?:\{maxWidth\}|%7BmaxWidth%7D)/gi
  const safeMime = normalizeOpdsComicMime(mimeHint)

  for (let pageNumber = 0; pageNumber < count; pageNumber++) {
    const url = templateUrl.replace(pageNumberRe, String(pageNumber)).replace(maxWidthRe, '4096')
    const inferredMime = safeMime ?? guessComicMime(url) ?? 'image/jpeg'
    pages.push({
      url,
      name: `page-${String(pageNumber + 1).padStart(4, '0')}`,
      mime: inferredMime
    })
  }
  return pages
}

function pickOpdsCover(container: Element, baseUrl: string): string | undefined {
  const links = directChildElements(container, 'link')
  const full = links.find((l) => l.getAttribute('rel') === OPDS_IMAGE_REL && l.getAttribute('href'))
  const thumb = links.find((l) => l.getAttribute('rel') === OPDS_THUMBNAIL_REL && l.getAttribute('href'))
  const chosen = full ?? thumb
  const href = chosen?.getAttribute('href')
  return href ? resolveComicHttpUrl(baseUrl, href) ?? undefined : undefined
}

function isOpdsStreamOrMediaLink(link: Element): boolean {
  const rel = link.getAttribute('rel') || ''
  const type = (link.getAttribute('type') || '').toLowerCase()
  return rel === OPDS_PSE_REL || type.startsWith('application/x-cbz') || type.startsWith('image/')
}

function parseOpdsDocument(doc: Document, baseUrl: string): ComicSeriesPayload {
  const root = doc.documentElement
  const rootName = root?.localName || root?.tagName?.split(':').pop()
  if (!root || rootName !== 'feed') {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'OPDS 响应根节点必须为 <feed>')
  }

  const title = firstDirectText(root, 'title')
  if (!title) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'OPDS <feed> 缺少 <title>')
  }

  const remoteId = firstDirectText(root, 'id')
  const description = firstDirectText(root, 'subtitle') ?? firstDirectText(root, 'summary')
  const feedAuthorEl = directChildElements(root, 'author')[0]
  let author = feedAuthorEl ? firstDirectText(feedAuthorEl, 'name') : undefined
  let coverUrl = pickOpdsCover(root, baseUrl)

  const entries = directChildElements(root, 'entry')
  if (entries.length === 0) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'OPDS <feed> 中未包含任何 <entry> 章节')
  }

  let totalPages = 0
  const chapters: ComicChapterInput[] = []

  entries.forEach((entry, idx) => {
    const entryTitle = firstDirectText(entry, 'title') || `第 ${idx + 1} 话`
    const entryId = firstDirectText(entry, 'id')
    const updatedRaw = firstDirectText(entry, 'updated')
    const updatedAt = updatedRaw && Number.isFinite(Date.parse(updatedRaw)) ? Date.parse(updatedRaw) : undefined

    if (!author) {
      const entryAuthorEl = directChildElements(entry, 'author')[0]
      author = entryAuthorEl ? firstDirectText(entryAuthorEl, 'name') : undefined
    }
    if (!coverUrl) {
      coverUrl = pickOpdsCover(entry, baseUrl)
    }

    const links = directChildElements(entry, 'link')
    const pseLink = links.find((l) => l.getAttribute('rel') === OPDS_PSE_REL && l.getAttribute('href'))
    const imageLink = links.find((l) => {
      const rel = l.getAttribute('rel') || ''
      const type = (l.getAttribute('type') || '').toLowerCase()
      return (
        type.startsWith('image/') &&
        rel !== OPDS_IMAGE_REL &&
        rel !== OPDS_THUMBNAIL_REL &&
        Boolean(l.getAttribute('href'))
      )
    })
    const cbzLink = links.find((l) => {
      const type = (l.getAttribute('type') || '').toLowerCase()
      return type.startsWith('application/x-cbz') && Boolean(l.getAttribute('href'))
    })

    const targetLink = pseLink ?? imageLink ?? cbzLink
    if (!targetLink) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `OPDS 章节「${entryTitle}」缺少 opds-pse/stream 或媒体链接`)
    }

    const href = targetLink.getAttribute('href') || ''
    const resolvedHref = resolveRequiredUrl(baseUrl, href, entryTitle)
    const linkType = (targetLink.getAttribute('type') || '').toLowerCase()
    const pseCount = readPseCount(targetLink)
    const hasTemplate = /(?:\{pageNumber\}|%7BpageNumber%7D)/i.test(resolvedHref)

    let pages: ComicRemotePageInput[]
    if (pseCount && hasTemplate) {
      pages = expandOpdsPageTemplate(resolvedHref, pseCount, linkType)
    } else if (pseCount && pseLink) {
      pages = expandOpdsPageTemplate(resolvedHref, pseCount, linkType)
    } else if (linkType.startsWith('image/')) {
      pages = [{ url: resolvedHref, mime: normalizeOpdsComicMime(linkType) ?? guessComicMime(resolvedHref) ?? 'image/jpeg' }]
    } else {
      throw new ComicSourceError(
        'ERR_NOT_SUPPORTED',
        `OPDS 章节「${entryTitle}」缺少 pse:count 或 {pageNumber} 分页模板，无法流式分页读取`
      )
    }

    totalPages += pages.length
    if (totalPages > MAX_COMIC_PAGES) {
      throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `OPDS 漫画总页数超过上限（${MAX_COMIC_PAGES} 页）`)
    }

    chapters.push({
      ...(entryId ? { remoteId: entryId } : {}),
      title: entryTitle,
      sourceUrl: resolvedHref,
      remoteUrl: resolvedHref,
      ...(updatedAt ? { updatedAt } : {}),
      pageTemplate: resolvedHref,
      pageCount: pages.length,
      pages
    })
  })

  return {
    ...(remoteId ? { remoteId } : {}),
    title,
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    chapters
  }
}

export const opdsPseSource: ComicSourceAdapter = {
  id: 'builtin:opds-pse',
  name: 'OPDS 1.2 + Page Streaming (Komga / Kavita / Lanraragi)',
  builtin: true,
  authFields: [
    { key: 'username', label: '用户名 (Basic)', type: 'text' },
    { key: 'password', label: '密码 (Basic)', type: 'password', secret: true },
    { key: 'apiKey', label: 'API Key / Bearer Token', type: 'password', secret: true },
    { key: 'xApiKey', label: 'X-API-Key 请求头', type: 'password', secret: true, placeholder: 'Komga 等支持 X-API-Key 的服务' }
  ],
  urlPatterns: ['/opds(?:/|$)', '\\.(?:xml|atom|opds)(?:[?#].*)?$'],
  async match(url, ctx) {
    try {
      const headers = buildAuthHeaders(ctx.getAuth('builtin:opds-pse'))
      const res = await ctx.fetchText(url, { headers })
      const trimmed = res.text.trimStart()
      if (!trimmed.startsWith('<')) return false
      const doc = ctx.parseXml(res.text)
      const root = doc.documentElement
      const rootName = root?.localName || root?.tagName?.split(':').pop()
      if (rootName !== 'feed') return false
      const entries = directChildElements(root, 'entry')
      return entries.some((entry) => directChildElements(entry, 'link').some(isOpdsStreamOrMediaLink))
    } catch (error) {
      if (
        error instanceof ComicSourceError &&
        (error.code === 'ERR_CHALLENGE_REQUIRED' || error.code === 'ERR_AUTH_REQUIRED')
      ) {
        throw error
      }
      return false
    }
  },
  async fetchSeries(url, ctx, options) {
    const headers = buildAuthHeaders(ctx.getAuth('builtin:opds-pse'))
    const res = await ctx.fetchText(url, { headers, etag: options?.etag })
    if (res.notModified) return notModifiedSeries(res.headers.etag || options?.etag)
    const doc = ctx.parseXml(res.text)
    const payload = parseOpdsDocument(doc, res.url || url)
    if (res.headers.etag && !payload.etag) {
      payload.etag = res.headers.etag
    }
    return payload
  },
  async fetchChapterPages(chapter, seriesUrl, ctx) {
    const series = await this.fetchSeries(seriesUrl, ctx)
    const matched = series.chapters.find(
      (ch) =>
        (chapter.remoteId && ch.remoteId === chapter.remoteId) ||
        (chapter.sourceUrl && ch.sourceUrl === chapter.sourceUrl) ||
        ch.title === chapter.title
    )
    if (!matched || !matched.pages) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `OPDS 源中未找到章节「${chapter.title}」`)
    }
    return matched.pages
  }
}

export const BUILTIN_COMIC_SOURCES: ComicSourceAdapter[] = [comicFeedSource, opdsPseSource, suwayomiSource]
