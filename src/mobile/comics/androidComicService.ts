import { getSuwayomiServerAuthScopeId } from '../../shared/comics/suwayomiClient'
import { readAndroidSuwayomiServers, resolveAndroidUrlAuthBinding } from './androidServerRegistry'
import {
  applyChapterPagesToManifest,
  buildRemoteComicManifest,
  mergeSyncedComicManifest
} from '../../shared/comics/manifestMerge'
import { compileCustomComicSource, parseComicSourceImportText } from '../../shared/comics/customSourceCompiler'
import {
  assertValidComicUrl,
  createComicRateLimiter,
  createComicSourceContext,
  listComicSourceSummaries,
  resolveComicSource,
  resolveComicSourceById,
  wrapContextWithRateLimit
} from '../../shared/comics/sourceRegistry'
import {
  listAndroidCustomComicSources,
  saveAndroidCustomComicSource,
  toggleAndroidCustomComicSource,
  deleteAndroidCustomComicSource,
  upsertAndroidCustomComicSources
} from './androidCustomComicSourceStore'
import {
  ComicSourceError,
  type ComicHttpClient,
  type ComicSourceContext,
  type PluginComicSourceEntry
} from '../../shared/comics/types'
import type { SiteRenderFn, SiteRenderRequest, SiteRenderResult } from '../../shared/sites/platform'
import type {
  ComicCacheProgressEvent,
  ComicCacheResult,
  ComicCacheStats,
  ComicChapterPagesResult,
  ComicDiscoveryPage,
  ComicDiscoverySearchResult,
  ComicImportUrlOptions,
  ComicImportUrlResult,
  ComicManifest,
  ComicPage,
  ComicSeriesPreview,
  ComicSourceAuthMeta,
  ComicSourceImportResult,
  ComicSourceSummary,
  ComicSyncResult,
  CustomComicSourceInput,
  DocumentRecord
} from '../../shared/types'
import type { NativeInvoke } from '../sites/androidSiteSource'
import { decodeBase64, webSitePlatform } from '../sites/webSitePlatform'

const MAX_COMIC_TEXT_BYTES = 16 * 1024 * 1024
const MAX_COMIC_PAGE_BYTES = 30 * 1024 * 1024
const DOWNLOAD_CONCURRENCY = 3
const PROGRESS_THROTTLE_MS = 200

interface NativeComicFetchResponse {
  status: number
  finalUrl: string
  contentType: string | null
  headers?: Record<string, string>
  bodyBase64?: string
  notModified?: boolean
}

interface NativeSaveRemoteComicResponse {
  doc: DocumentRecord
  manifest: ComicManifest
  deduped: boolean
}

interface NativeUpdateRemoteManifestResponse {
  doc: DocumentRecord
  manifest: ComicManifest
}

interface ActiveDownloadEntry {
  controller: AbortController
  taskIds: Set<string>
  promise: Promise<ComicCacheResult>
}

let taskSeq = 0
const manifestLocks = new Map<string, Promise<void>>()
const expandInflight = new Map<string, Promise<ComicChapterPagesResult>>()
const inflightByDoc = new Map<string, Set<Promise<unknown>>>()
const activeDownloads = new Map<string, ActiveDownloadEntry>()

function nextTaskId(prefix: string): string {
  return `${prefix}:${++taskSeq}:${Date.now()}`
}

function getOriginSafe(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined
  try {
    return new URL(rawUrl).origin
  } catch {
    return undefined
  }
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function normalizeHeaders(raw?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k.toLowerCase()] = v
    }
  }
  return out
}

function trackInflight<T>(docId: string, promise: Promise<T>): Promise<T> {
  let set = inflightByDoc.get(docId)
  if (!set) {
    set = new Set()
    inflightByDoc.set(docId, set)
  }
  set.add(promise)
  const cleanup = (): void => {
    set?.delete(promise)
    if (set && set.size === 0) inflightByDoc.delete(docId)
  }
  promise.then(cleanup, cleanup)
  return promise
}

async function withManifestLock<T>(docId: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = manifestLocks.get(docId) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => current)
  manifestLocks.set(docId, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (manifestLocks.get(docId) === tail) {
      manifestLocks.delete(docId)
    }
  }
}

export async function loginAndroidSuwayomiServer(
  args: { serverUrl: string; scopeId?: string; username?: string; password?: string; customHeadersJson?: string; persist: boolean },
  invokeNative: NativeInvoke
): Promise<string | undefined> {
  const res = await invokeNative<{ ok: boolean; accessToken?: string }>('suwayomi:login', [args])
  return res.accessToken
}

/** Retries once after a native UI login when a ui_login Suwayomi server rejects the request with 401. */
function withUiLoginRetry(http: ComicHttpClient, authScopeId: string | undefined, invokeNative: NativeInvoke): ComicHttpClient {
  const server = authScopeId?.startsWith('suwayomi-srv:')
    ? readAndroidSuwayomiServers().find((item) => getSuwayomiServerAuthScopeId(item.id) === authScopeId)
    : undefined
  if (!server || server.authMode !== 'ui_login' || !authScopeId) return http
  return {
    request: async (req) => {
      const res = await http.request(req)
      if (res.status !== 401) return res
      await loginAndroidSuwayomiServer({ serverUrl: server.serverUrl, scopeId: authScopeId, persist: true }, invokeNative)
      return http.request(req)
    }
  }
}

export function createAndroidComicContext(params: {
  sourceUrl: string
  invokeNative: NativeInvoke
  pinnedSourceId?: string
  authScopeId?: string
  signal?: AbortSignal
}): { ctx: ComicSourceContext; setPinnedSourceId: (id: string) => void } {
  const { sourceUrl, invokeNative, signal, authScopeId } = params
  const sourceOrigin = getOriginSafe(sourceUrl)
  const explicitLanOrigin = sourceOrigin
  let pinnedSourceId = params.pinnedSourceId
  let lastQueriedSourceId: string | undefined

  const http: ComicHttpClient = {
    request: async (req) => {
      const effectiveSignal = req.signal ?? signal
      if (effectiveSignal?.aborted) {
        throw new ComicSourceError('ECANCELED', '操作已取消', { url: req.url })
      }
      const taskId = nextTaskId('comic-http')
      const onAbort = (): void => {
        void invokeNative('site-http:cancel', [taskId]).catch(() => undefined)
      }
      effectiveSignal?.addEventListener('abort', onAbort, { once: true })
      try {
        const effectiveSourceId = authScopeId ?? pinnedSourceId ?? lastQueriedSourceId ?? null
        const res = await invokeNative<NativeComicFetchResponse>('comic:fetch-http', [
          {
            url: req.url,
            method: req.method ?? 'GET',
            body: req.body ?? null,
            headers: req.headers,
            etag: req.etag ?? null,
            maxBytes: req.responseType === 'bytes' ? MAX_COMIC_PAGE_BYTES : MAX_COMIC_TEXT_BYTES,
            explicitLanOrigin: explicitLanOrigin ?? null,
            taskId,
            sourceId: effectiveSourceId,
            sourceOrigin: sourceOrigin ?? null
          }
        ])
        const bytes = decodeBase64(res.bodyBase64 ?? '')
        const headers = normalizeHeaders(res.headers)
        return {
          status: res.status,
          url: res.finalUrl || req.url,
          headers,
          ...(req.responseType === 'bytes'
            ? { bodyBytes: bytes }
            : { bodyText: webSitePlatform.decodeUtf8(bytes) }),
          ...(res.notModified ? { notModified: true } : {})
        }
      } catch (err) {
        const code = getErrorCode(err)
        if (effectiveSignal?.aborted || code === 'ECANCELED') {
          throw new ComicSourceError('ECANCELED', '操作已取消', { url: req.url, cause: err })
        }
        if (code === 'ERR_UNSAFE_HOST' || code === 'ERR_OUT_OF_SCOPE') {
          throw new ComicSourceError(
            'ERR_OUT_OF_SCOPE',
            err instanceof Error ? err.message : '请求地址不在允许访问范围内',
            { url: req.url, cause: err }
          )
        }
        if (code === 'EFBIG') {
          throw new ComicSourceError(
            'ERR_LIMIT_EXCEEDED',
            err instanceof Error ? err.message : '响应体积超出安全上限',
            { url: req.url, cause: err }
          )
        }
        throw err
      } finally {
        effectiveSignal?.removeEventListener('abort', onAbort)
      }
    }
  }

  const renderPage: SiteRenderFn = async (req: SiteRenderRequest): Promise<SiteRenderResult> => {
    if (signal?.aborted) {
      throw new ComicSourceError('ECANCELED', '操作已取消', { url: req?.url })
    }
    if (!req || typeof req.url !== 'string' || typeof req.scopeOrigin !== 'string') {
      throw new ComicSourceError('ERR_OUT_OF_SCOPE', 'renderPage 目标地址无效')
    }
    let targetUrl: URL
    let scopeUrl: URL
    try {
      targetUrl = new URL(req.url)
      scopeUrl = new URL(req.scopeOrigin)
    } catch {
      throw new ComicSourceError('ERR_OUT_OF_SCOPE', 'renderPage 目标地址无效', { url: req.url })
    }
    if (
      (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') ||
      (scopeUrl.protocol !== 'http:' && scopeUrl.protocol !== 'https:') ||
      targetUrl.username ||
      targetUrl.password ||
      scopeUrl.username ||
      scopeUrl.password ||
      targetUrl.origin !== scopeUrl.origin
    ) {
      throw new ComicSourceError(
        'ERR_OUT_OF_SCOPE',
        'renderPage 仅支持同源 HTTP/HTTPS 且不允许嵌入凭据',
        { url: req.url }
      )
    }

    const taskId = nextTaskId('comic-render')
    const onAbort = (): void => {
      void invokeNative('site-render:cancel', [taskId]).catch(() => undefined)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return await invokeNative<SiteRenderResult>('comic:render-page', [
        taskId,
        {
          url: targetUrl.href,
          scopeOrigin: scopeUrl.origin,
          scopePrefix: req.scopePrefix ?? null,
          explicitLanOrigin: explicitLanOrigin ?? null,
          readySelector: req.readySelector ?? null,
          expandSelector: req.expandSelector ?? null,
          settleMs: req.settleMs ?? null
        }
      ])
    } catch (err) {
      const code = getErrorCode(err)
      if (signal?.aborted || code === 'ECANCELED') {
        throw new ComicSourceError('ECANCELED', '操作已取消', { url: req.url, cause: err })
      }
      if (code === 'ERR_UNSAFE_HOST' || code === 'ERR_OUT_OF_SCOPE') {
        throw new ComicSourceError(
          'ERR_OUT_OF_SCOPE',
          err instanceof Error ? err.message : 'renderPage 目标地址不在允许访问范围内',
          { url: req.url, cause: err }
        )
      }
      throw err
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  // Plaintext credentials remain strictly inside native ComicAuthStore; JS only records
  // which sourceId is active so native comic:fetch-http injects headers on same-origin calls.
  const ctx = createComicSourceContext({
    platform: webSitePlatform,
    http: withUiLoginRetry(http, authScopeId, invokeNative),
    getAuth: (sourceId?: string) => {
      lastQueriedSourceId = !pinnedSourceId && sourceId ? sourceId : undefined
      return {}
    },
    ...(authScopeId
      ? { onAuthTokenRefreshed: (token: string) => void saveAndroidComicSourceAuth(authScopeId, { apiKey: token }, invokeNative).catch(() => undefined) }
      : {}),
    renderPage,
    signal
  })

  return {
    ctx,
    setPinnedSourceId: (id: string) => {
      pinnedSourceId = id
      lastQueriedSourceId = undefined
    }
  }
}

async function listPluginSources(invokeNative: NativeInvoke): Promise<PluginComicSourceEntry[]> {
  try {
    const list = await invokeNative<PluginComicSourceEntry[]>('comic:list-plugin-sources')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

const ANDROID_THUMB_CACHE_LIMIT = 80
const androidSourceThumbCache = new Map<string, string>()

function encodeBytesToBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += chars[(triple >> 18) & 0x3f]
    out += chars[(triple >> 12) & 0x3f]
    out += i + 1 < bytes.length ? chars[(triple >> 6) & 0x3f] : '='
    out += i + 2 < bytes.length ? chars[triple & 0x3f] : '='
  }
  return out
}

function sniffAndroidComicImageMime(bytes: Uint8Array, contentType?: string | null): string | null {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (contentType && contentType.toLowerCase().startsWith('image/')) {
    return contentType.split(';')[0].trim().toLowerCase()
  }
  return null
}

export async function listAndroidComicSources(
  invokeNative: NativeInvoke
): Promise<ComicSourceSummary[]> {
  const pluginSources = await listPluginSources(invokeNative)
  return listComicSourceSummaries(pluginSources, listAndroidCustomComicSources())
}

export function saveAndroidCustomComicSourceEntry(input: CustomComicSourceInput) {
  const saved = saveAndroidCustomComicSource(input)
  compileCustomComicSource(saved)
  return saved
}

export function toggleAndroidCustomComicSourceEntry(sourceId: string, enabled: boolean) {
  return toggleAndroidCustomComicSource(sourceId, enabled)
}

export async function deleteAndroidCustomComicSourceEntry(
  sourceId: string,
  invokeNative: NativeInvoke
): Promise<void> {
  const cleanId = sourceId.trim()
  const meta = await getAndroidComicSourceAuthMeta(cleanId, invokeNative).catch(() => null)
  const keys = meta?.configuredKeys ?? []
  if (keys.length > 0) {
    await saveAndroidComicSourceAuth(cleanId, Object.fromEntries(keys.map((key) => [key, ''])), invokeNative).catch(() => undefined)
  }
  deleteAndroidCustomComicSource(cleanId)
}

export function importAndroidCustomComicSourcesFromJson(rawText: string): ComicSourceImportResult {
  const { valid, skipped } = parseComicSourceImportText(rawText)
  return upsertAndroidCustomComicSources(valid, skipped)
}

export async function importAndroidCustomComicSourcesFromUrl(
  rawUrl: string,
  invokeNative: NativeInvoke
): Promise<ComicSourceImportResult> {
  const url = assertValidComicUrl(rawUrl)
  const { ctx } = createAndroidComicContext({ sourceUrl: url, invokeNative })
  const res = await ctx.fetchText(url, { headers: { Accept: 'application/json, text/plain;q=0.9, */*;q=0.8' } })
  const { valid, skipped } = parseComicSourceImportText(res.text, url)
  return upsertAndroidCustomComicSources(valid, skipped)
}

export async function browseAndroidComicSource(
  sourceId: string,
  tabId: string,
  page: number | undefined,
  invokeNative: NativeInvoke
): Promise<ComicDiscoveryPage> {
  const pluginSources = await listPluginSources(invokeNative)
  const source = resolveComicSourceById({
    sourceId,
    customSources: listAndroidCustomComicSources(),
    pluginSources
  })
  if (!source || typeof source.browse !== 'function') {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${sourceId}」不支持分类浏览`)
  }
  const { ctx } = createAndroidComicContext({
    sourceUrl: source.homepage || 'https://moonbeam.local',
    invokeNative,
    pinnedSourceId: source.id
  })
  return source.browse(tabId, page ?? 1, wrapContextWithRateLimit(ctx, source.rateLimitMs))
}

export async function searchAndroidComicSources(
  query: string,
  sourceId: string | null | undefined,
  page: number | undefined,
  invokeNative: NativeInvoke
): Promise<ComicDiscoverySearchResult> {
  const trimmed = query.trim()
  if (!trimmed) return { pages: [], errors: [] }
  const customSources = listAndroidCustomComicSources()
  const pluginSources = await listPluginSources(invokeNative)

  if (sourceId && sourceId.trim()) {
    const source = resolveComicSourceById({ sourceId, customSources, pluginSources })
    if (!source || typeof source.search !== 'function') {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${sourceId}」不支持关键词搜索`)
    }
    const { ctx } = createAndroidComicContext({
      sourceUrl: source.homepage || 'https://moonbeam.local',
      invokeNative,
      pinnedSourceId: source.id
    })
    const resultPage = await source.search(trimmed, page ?? 1, wrapContextWithRateLimit(ctx, source.rateLimitMs))
    return { pages: [resultPage], errors: [] }
  }

  const targets = listComicSourceSummaries(pluginSources, customSources)
    .filter((summary) => summary.supportsSearch)
    .map((summary) => resolveComicSourceById({ sourceId: summary.id, customSources, pluginSources }))
    .filter((adapter): adapter is NonNullable<typeof adapter> => Boolean(adapter && typeof adapter.search === 'function'))

  const settled = await Promise.allSettled(
    targets.map(async (source) => {
      const { ctx } = createAndroidComicContext({
        sourceUrl: source.homepage || 'https://moonbeam.local',
        invokeNative,
        pinnedSourceId: source.id
      })
      return source.search!(trimmed, page ?? 1, wrapContextWithRateLimit(ctx, source.rateLimitMs))
    })
  )

  const pages: ComicDiscoveryPage[] = []
  const errors: Array<{ sourceId: string; sourceName: string; message: string }> = []
  settled.forEach((entry, index) => {
    const target = targets[index]
    if (entry.status === 'fulfilled') {
      pages.push(entry.value)
    } else {
      const reason = entry.reason
      errors.push({
        sourceId: target.id,
        sourceName: target.name,
        message: reason instanceof Error ? reason.message : String(reason)
      })
    }
  })
  return { pages, errors }
}

export async function previewAndroidComicSeries(
  rawUrl: string,
  explicitSourceId: string | undefined,
  invokeNative: NativeInvoke,
  options?: { authScopeId?: string }
): Promise<ComicSeriesPreview> {
  const normalizedUrl = assertValidComicUrl(rawUrl)
  const { authScopeId } = resolveAndroidUrlAuthBinding(normalizedUrl, options)
  const pluginSources = await listPluginSources(invokeNative)
  const { ctx, setPinnedSourceId } = createAndroidComicContext({
    sourceUrl: normalizedUrl,
    invokeNative,
    pinnedSourceId: explicitSourceId?.trim() || undefined,
    authScopeId
  })
  const source = await resolveComicSource({
    url: normalizedUrl,
    explicitSourceId,
    customSources: listAndroidCustomComicSources(),
    pluginSources,
    ctx
  })
  setPinnedSourceId(source.id)
  const series = await source.fetchSeries(normalizedUrl, wrapContextWithRateLimit(ctx, source.rateLimitMs))
  return {
    sourceId: source.id,
    sourceName: source.name,
    url: normalizedUrl,
    title: series.title.trim() || '未命名漫画',
    ...(series.author ? { author: series.author } : {}),
    ...(series.description ? { description: series.description } : {}),
    ...(series.coverUrl ? { coverUrl: series.coverUrl } : {}),
    chapterCount: series.chapters.length,
    chapters: series.chapters.map((ch, idx) => ({
      id: ch.remoteId || ch.sourceUrl || `ch-${idx + 1}`,
      title: ch.title,
      ...(ch.updatedAt ? { updatedAt: ch.updatedAt } : {})
    }))
  }
}

export async function fetchAndroidComicSourceThumbnail(
  sourceId: string,
  imageUrl: string,
  invokeNative: NativeInvoke
): Promise<string | null> {
  let url: string
  try {
    url = assertValidComicUrl(imageUrl)
  } catch {
    return null
  }
  const cacheKey = `${sourceId}\0${url}`
  const cached = androidSourceThumbCache.get(cacheKey)
  if (cached) {
    androidSourceThumbCache.delete(cacheKey)
    androidSourceThumbCache.set(cacheKey, cached)
    return cached
  }
  const pluginSources = await listPluginSources(invokeNative)
  const source = resolveComicSourceById({
    sourceId,
    customSources: listAndroidCustomComicSources(),
    pluginSources
  })
  const { ctx } = createAndroidComicContext({
    sourceUrl: source?.homepage || url,
    invokeNative,
    pinnedSourceId: sourceId
  })
  const headers: Record<string, string> = { ...(source?.headers ?? {}) }
  if (!headers.Referer && !headers.referer && source?.homepage) {
    headers.Referer = source.homepage
  }
  try {
    const res = await ctx.http.request({
      url,
      method: 'GET',
      headers,
      responseType: 'bytes'
    })
    if (res.status < 200 || res.status >= 300 || !res.bodyBytes?.length) return null
    const mime = sniffAndroidComicImageMime(res.bodyBytes, res.headers['content-type'])
    if (!mime) return null
    const dataUrl = `data:${mime};base64,${encodeBytesToBase64(res.bodyBytes)}`
    androidSourceThumbCache.set(cacheKey, dataUrl)
    if (androidSourceThumbCache.size > ANDROID_THUMB_CACHE_LIMIT) {
      const oldest = androidSourceThumbCache.keys().next().value
      if (oldest !== undefined) androidSourceThumbCache.delete(oldest)
    }
    return dataUrl
  } catch {
    return null
  }
}

export function getAndroidComicSourceAuthMeta(
  sourceId: string,
  invokeNative: NativeInvoke
): Promise<ComicSourceAuthMeta> {
  return invokeNative<ComicSourceAuthMeta>('comic:get-auth-meta', [sourceId])
}

export function saveAndroidComicSourceAuth(
  sourceId: string,
  values: Record<string, string>,
  invokeNative: NativeInvoke
): Promise<ComicSourceAuthMeta> {
  return invokeNative<ComicSourceAuthMeta>('comic:save-auth', [sourceId, values])
}

export async function importAndroidComicUrl(
  rawUrl: string,
  explicitSourceId: string | undefined,
  invokeNative: NativeInvoke,
  options?: ComicImportUrlOptions
): Promise<ComicImportUrlResult> {
  const normalizedUrl = assertValidComicUrl(rawUrl)
  const { authScopeId, opdsLibraryId, suwayomiServerId } = resolveAndroidUrlAuthBinding(normalizedUrl, options)
  const pluginSources = await listPluginSources(invokeNative)
  const { ctx, setPinnedSourceId } = createAndroidComicContext({
    sourceUrl: normalizedUrl,
    invokeNative,
    pinnedSourceId: explicitSourceId?.trim() || undefined,
    authScopeId
  })

  const source = await resolveComicSource({
    url: normalizedUrl,
    explicitSourceId,
    customSources: listAndroidCustomComicSources(),
    pluginSources,
    ctx
  })
  setPinnedSourceId(source.id)

  const fileHash = webSitePlatform.sha256Hex(`comic-site-v1:${source.id}:${normalizedUrl}`)
  const fetchedSeries = await source.fetchSeries(normalizedUrl, wrapContextWithRateLimit(ctx, source.rateLimitMs))
  let fallbackCoverUrl: string | undefined
  if (options?.coverUrl) {
    try {
      fallbackCoverUrl = assertValidComicUrl(options.coverUrl)
    } catch {
      fallbackCoverUrl = undefined
    }
  }
  const series =
    !fetchedSeries.coverUrl && fallbackCoverUrl
      ? { ...fetchedSeries, coverUrl: fallbackCoverUrl }
      : fetchedSeries
  const manifest = buildRemoteComicManifest({
    sourceUrl: normalizedUrl,
    sourceId: source.id,
    series,
    defaultDirection: source.defaultDirection,
    rateLimitMs: source.rateLimitMs,
    authScopeId,
    opdsLibraryId,
    suwayomiServerId
  })

  let coverBase64: string | null = null
  if (typeof options?.coverDataUrl === 'string') {
    const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(options.coverDataUrl.trim())
    if (match) {
      coverBase64 = match[1].replace(/\s+/g, '')
    }
  }

  const title = series.title.trim() || '未命名漫画'
  const saved = await invokeNative<NativeSaveRemoteComicResponse>('comic:save-remote-comic', [
    {
      title,
      fileHash,
      manifest,
      coverUrl: manifest.sourceMeta?.coverUrl ?? fallbackCoverUrl ?? null,
      fallbackCoverUrl: fallbackCoverUrl ?? null,
      coverBase64
    }
  ])

  return {
    doc: saved.doc,
    manifest: saved.manifest,
    sourceName: source.name
  }
}

export async function syncAndroidComicSource(
  docId: string,
  invokeNative: NativeInvoke
): Promise<ComicSyncResult> {
  const [doc, manifest] = await Promise.all([
    invokeNative<DocumentRecord | null>('doc:get', [docId]),
    invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
  ])
  if (!doc || doc.format !== 'comic') {
    throw new Error('漫画不存在')
  }
  if (manifest.sourceKind !== 'site' || !manifest.sourceMeta?.sourceUrl) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', '该漫画不是在线图源漫画，无法同步更新')
  }

  const sourceUrl = manifest.sourceMeta.sourceUrl
  const sourcePluginId = manifest.sourceMeta.sourcePluginId
  const pluginSources = await listPluginSources(invokeNative)
  const { ctx, setPinnedSourceId } = createAndroidComicContext({
    sourceUrl,
    invokeNative,
    pinnedSourceId: sourcePluginId,
    authScopeId: manifest.sourceMeta?.authScopeId
  })

  const source = await resolveComicSource({
    url: sourceUrl,
    explicitSourceId: sourcePluginId,
    customSources: listAndroidCustomComicSources(),
    pluginSources,
    ctx
  })
  setPinnedSourceId(source.id)

  const series = await source.fetchSeries(
    sourceUrl,
    wrapContextWithRateLimit(ctx, source.rateLimitMs),
    { etag: manifest.sourceMeta?.etag }
  )

  return withManifestLock(docId, async () => {
    const latest = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
    const { manifest: merged, addedChapters } = mergeSyncedComicManifest(latest, series, Date.now(), {
      defaultDirection: source.defaultDirection,
      rateLimitMs: source.rateLimitMs
    })
    const nextTitle = series.title.trim()
    const options: { title?: string; touch: boolean } = { touch: true }
    if (nextTitle && nextTitle !== doc.title) {
      options.title = nextTitle
    }
    const updated = await invokeNative<NativeUpdateRemoteManifestResponse>(
      'comic:update-remote-manifest',
      [docId, merged, options]
    )
    return {
      docId,
      manifest: updated.manifest,
      addedChapters,
      totalChapters: updated.manifest.chapters.length
    }
  })
}

export function ensureAndroidComicChapterPages(
  docId: string,
  chapterId: string,
  invokeNative: NativeInvoke,
  signal?: AbortSignal
): Promise<ComicChapterPagesResult> {
  const key = `${docId}\0${chapterId}`
  const existing = expandInflight.get(key)
  if (existing) return existing

  const work = trackInflight(
    docId,
    (async (): Promise<ComicChapterPagesResult> => {
      const manifest = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
      if (manifest.sourceKind !== 'site' || !manifest.sourceMeta?.sourceUrl) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', '该漫画不是在线图源漫画')
      }
      const chapter = manifest.chapters.find((ch) => ch.id === chapterId)
      if (!chapter) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `未找到目标章节：${chapterId}`)
      }
      if (
        chapter.pagesLoaded !== false &&
        manifest.pages.some((p) => p.chapterId === chapterId)
      ) {
        return { manifest, chapter, pageRemap: {} }
      }

      const sourceUrl = manifest.sourceMeta.sourceUrl
      const sourcePluginId = manifest.sourceMeta.sourcePluginId
      const pluginSources = await listPluginSources(invokeNative)
      const { ctx, setPinnedSourceId } = createAndroidComicContext({
        sourceUrl,
        invokeNative,
        pinnedSourceId: sourcePluginId,
        authScopeId: manifest.sourceMeta?.authScopeId,
        signal
      })

      const source = await resolveComicSource({
        url: sourceUrl,
        explicitSourceId: sourcePluginId,
        customSources: listAndroidCustomComicSources(),
        pluginSources,
        ctx
      })
      setPinnedSourceId(source.id)

      const rawPages = await source.fetchChapterPages(
        chapter,
        sourceUrl,
        wrapContextWithRateLimit(ctx, source.rateLimitMs)
      )
      if (signal?.aborted) {
        throw new ComicSourceError('ECANCELED', '操作已取消')
      }

      return withManifestLock(docId, async () => {
        const latest = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
        const latestChapter = latest.chapters.find((ch) => ch.id === chapterId)
        if (
          latestChapter &&
          latestChapter.pagesLoaded !== false &&
          latest.pages.some((p) => p.chapterId === chapterId)
        ) {
          return { manifest: latest, chapter: latestChapter, pageRemap: {} }
        }

        const applied = applyChapterPagesToManifest(latest, chapterId, rawPages)
        const updated = await invokeNative<NativeUpdateRemoteManifestResponse>(
          'comic:update-remote-manifest',
          [docId, applied.manifest]
        )

        const remapEntries = Object.keys(applied.pageRemap)
        if (remapEntries.length > 0) {
          await invokeNative<number>('comic:remap-note-pages', [docId, applied.pageRemap])
        }

        const freshDoc = await invokeNative<DocumentRecord | null>('doc:get', [docId]).catch(
          () => null
        )
        if (freshDoc && freshDoc.lastPdfPage > 0 && updated.manifest.pages.length > 0) {
          const totalPages = updated.manifest.pages.length
          const remapped = applied.pageRemap[freshDoc.lastPdfPage]
          if (remapped !== undefined) {
            const nextPercent = Math.max(0, Math.min(100, Math.round((remapped / totalPages) * 100)))
            await invokeNative('doc:update-scroll', [
              docId,
              freshDoc.lastScrollPos,
              remapped,
              nextPercent
            ]).catch(() => undefined)
          } else if (freshDoc.readingPercent !== null) {
            const clampedPage = Math.min(freshDoc.lastPdfPage, totalPages)
            const nextPercent = Math.max(
              0,
              Math.min(100, Math.round((clampedPage / totalPages) * 100))
            )
            await invokeNative('doc:update-scroll', [
              docId,
              freshDoc.lastScrollPos,
              freshDoc.lastPdfPage,
              nextPercent
            ]).catch(() => undefined)
          }
        }

        const updatedChapter =
          updated.manifest.chapters.find((ch) => ch.id === chapterId) ?? applied.chapter
        return {
          manifest: updated.manifest,
          chapter: updatedChapter,
          pageRemap: applied.pageRemap
        }
      })
    })().finally(() => {
      expandInflight.delete(key)
    })
  )

  expandInflight.set(key, work)
  return work
}

export function downloadAndroidComicChapters(
  docId: string,
  chapterIds: string[] | undefined,
  invokeNative: NativeInvoke,
  emitProgress: (event: ComicCacheProgressEvent) => void
): Promise<ComicCacheResult> {
  const active = activeDownloads.get(docId)
  if (active) return active.promise

  const controller = new AbortController()
  const taskIds = new Set<string>()

  const promise = (async (): Promise<ComicCacheResult> => {
    const initial = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
    if (initial.sourceKind !== 'site') {
      return {
        docId,
        cached: 0,
        failed: 0,
        cancelled: false,
        manifest: initial
      }
    }

    const targetIdSet =
      Array.isArray(chapterIds) && chapterIds.length > 0 ? new Set(chapterIds) : null
    const targetChapters = targetIdSet
      ? initial.chapters.filter((ch) => targetIdSet.has(ch.id))
      : initial.chapters

    let lastEmit = 0
    const emit = (ev: ComicCacheProgressEvent, force = false): void => {
      const now = Date.now()
      if (force || now - lastEmit >= PROGRESS_THROTTLE_MS) {
        lastEmit = now
        emitProgress(ev)
      }
    }

    let completedPages = 0
    let totalPages = 0
    let failedPages = 0
    let cached = 0

    try {
      for (const ch of targetChapters) {
        if (controller.signal.aborted) break
        if (ch.pagesLoaded === false) {
          emit(
            {
              docId,
              phase: 'expanding',
              chapterId: ch.id,
              completedPages,
              totalPages,
              failedPages
            },
            true
          )
          await ensureAndroidComicChapterPages(docId, ch.id, invokeNative, controller.signal)
        }
      }

      const expandedManifest = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
      const effectiveTargetIds = new Set(targetChapters.map((ch) => ch.id))
      const allTargetPages = expandedManifest.pages.filter(
        (p) => effectiveTargetIds.has(p.chapterId) && p.locator.kind === 'remote'
      )
      totalPages = allTargetPages.length

      const pendingPages: ComicPage[] = []
      for (const p of allTargetPages) {
        if (p.locator.kind === 'remote' && p.locator.cachedFile) {
          completedPages += 1
          continue
        }
        pendingPages.push(p)
      }

      if (!controller.signal.aborted && pendingPages.length > 0) {
        emit(
          {
            docId,
            phase: 'downloading',
            chapterId: pendingPages[0]?.chapterId,
            completedPages,
            totalPages,
            failedPages
          },
          true
        )

        const rateLimitMs = expandedManifest.sourceMeta?.rateLimitMs ?? 0
        const rateLimiter = rateLimitMs > 0 ? createComicRateLimiter(rateLimitMs) : null
        let cursor = 0
        const workerCount = Math.min(DOWNLOAD_CONCURRENCY, pendingPages.length)
        const workers = Array.from({ length: workerCount }, async () => {
          while (!controller.signal.aborted) {
            const idx = cursor++
            if (idx >= pendingPages.length) break
            const page = pendingPages[idx]
            const pageTaskId = nextTaskId(`comic-cache:${docId}`)
            taskIds.add(pageTaskId)
            try {
              await rateLimiter?.acquire(controller.signal)
              await invokeNative('comic:cache-remote-page', [docId, page.index, pageTaskId])
              cached += 1
              completedPages += 1
              emit({
                docId,
                phase: 'downloading',
                chapterId: page.chapterId,
                completedPages,
                totalPages,
                failedPages
              })
            } catch {
              if (controller.signal.aborted) break
              failedPages += 1
              emit({
                docId,
                phase: 'downloading',
                chapterId: page.chapterId,
                completedPages,
                totalPages,
                failedPages
              })
            } finally {
              taskIds.delete(pageTaskId)
            }
          }
        })
        await Promise.all(workers)
      }

      const cancelled = controller.signal.aborted
      let latestManifest = expandedManifest
      try {
        latestManifest = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
      } catch {
        // document may have been deleted during cancellation
      }

      emit(
        {
          docId,
          phase: cancelled ? 'cancelled' : 'done',
          completedPages,
          totalPages,
          failedPages
        },
        true
      )

      return {
        docId,
        cached,
        failed: failedPages,
        cancelled,
        manifest: latestManifest
      }
    } catch (error) {
      if (controller.signal.aborted) {
        let latestManifest = initial
        try {
          latestManifest = await invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
        } catch {
          // ignore if deleted
        }
        emit(
          {
            docId,
            phase: 'cancelled',
            completedPages,
            totalPages,
            failedPages
          },
          true
        )
        return {
          docId,
          cached,
          failed: failedPages,
          cancelled: true,
          manifest: latestManifest
        }
      }
      emit(
        {
          docId,
          phase: 'error',
          completedPages,
          totalPages,
          failedPages,
          error: error instanceof Error ? error.message : String(error)
        },
        true
      )
      throw error
    }
  })().finally(() => {
    activeDownloads.delete(docId)
  })

  activeDownloads.set(docId, { controller, taskIds, promise })
  return promise
}

export async function cancelAndroidComicDownload(
  docId: string,
  invokeNative: NativeInvoke,
  maxDrainMs?: number
): Promise<void> {
  const active = activeDownloads.get(docId)
  const waits: Promise<unknown>[] = []
  if (active) {
    active.controller.abort(new Error('已取消漫画下载'))
    for (const taskId of active.taskIds) {
      void invokeNative('site-http:cancel', [taskId]).catch(() => undefined)
    }
    waits.push(active.promise.catch(() => undefined))
  }
  const inflightSet = inflightByDoc.get(docId)
  if (inflightSet?.size) {
    waits.push(Promise.allSettled([...inflightSet]))
  }
  if (waits.length === 0) return
  const drain = Promise.allSettled(waits)
  if (typeof maxDrainMs === 'number' && maxDrainMs > 0) {
    await Promise.race([
      drain,
      new Promise<void>((resolve) => setTimeout(resolve, maxDrainMs))
    ])
    return
  }
  await drain
}

export async function clearAndroidComicCache(
  docId: string,
  invokeNative: NativeInvoke
): Promise<ComicCacheStats> {
  await cancelAndroidComicDownload(docId, invokeNative)
  return withManifestLock(docId, () =>
    invokeNative<ComicCacheStats>('comic:clear-cache', [docId])
  )
}

export function getAndroidComicCacheStats(
  docId: string,
  invokeNative: NativeInvoke
): Promise<ComicCacheStats> {
  return invokeNative<ComicCacheStats>('comic:cache-stats', [docId])
}
