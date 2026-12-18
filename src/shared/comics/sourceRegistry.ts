import type { SiteRenderFn } from '../sites/platform'
import type { ComicSourceSummary, CustomComicSourceRecord } from '../types'
import {
  BUILTIN_COMIC_SOURCES,
  assertHttpComicUrl,
  detectChallengeResponse,
  encodeBase64Utf8,
  resolveComicHttpUrl
} from './builtinSources'
import { compileCustomComicSource } from './customSourceCompiler'
import { compilePluginComicAdapter } from './pluginSource'
import {
  ComicSourceError,
  type ComicHttpClient,
  type ComicSourceAdapter,
  type ComicSourceContext,
  type ComicSourcePlatform,
  type PluginComicSourceEntry
} from './types'

const RATE_LIMIT_MAX_MS = 60_000

function waitForSlot(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new ComicSourceError('ECANCELED', '操作已取消'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Creates a limiter that reserves FIFO slots at least `minIntervalMs` apart; a cancelled waiter releases its slot. */
export function createComicRateLimiter(minIntervalMs: number): { acquire(signal?: AbortSignal): Promise<void> } {
  const interval =
    Number.isFinite(minIntervalMs) && minIntervalMs > 0 ? Math.min(RATE_LIMIT_MAX_MS, Math.round(minIntervalMs)) : 0
  let nextSlotAt = 0
  return {
    acquire(signal) {
      if (signal?.aborted) {
        return Promise.reject(new ComicSourceError('ECANCELED', '操作已取消'))
      }
      if (interval === 0) return Promise.resolve()
      const now = Date.now()
      const slot = Math.max(now, nextSlotAt)
      const reservedEnd = slot + interval
      nextSlotAt = reservedEnd
      return waitForSlot(slot - now, signal).catch((error) => {
        if (nextSlotAt === reservedEnd) nextSlotAt = slot
        throw error
      })
    }
  }
}

/** Wraps a `ComicHttpClient` so every request first acquires a slot from `createComicRateLimiter`. */
export function wrapHttpClientWithRateLimit(http: ComicHttpClient, minIntervalMs = 0): ComicHttpClient {
  const limiter = createComicRateLimiter(minIntervalMs)
  return {
    request: async (req) => {
      await limiter.acquire(req.signal)
      return http.request(req)
    }
  }
}

/** Returns a context whose `fetchText`/`fetchJson` are throttled to `minIntervalMs`; unchanged when no limit is set. */
export function wrapContextWithRateLimit(ctx: ComicSourceContext, minIntervalMs?: number): ComicSourceContext {
  if (!(minIntervalMs && minIntervalMs > 0)) return ctx
  const http = wrapHttpClientWithRateLimit(ctx.http, minIntervalMs)
  const limited = createComicSourceContext({
    platform: ctx.platform,
    http,
    getAuth: (sourceId) => ctx.getAuth(sourceId),
    renderPage: ctx.renderPage,
    signal: ctx.signal
  })
  return { ...ctx, http, fetchText: limited.fetchText, fetchJson: limited.fetchJson }
}

/** Validates that a comic URL uses http/https without embedded credentials and returns its normalized form. */
export function assertValidComicUrl(rawUrl: string): string {
  return assertHttpComicUrl(rawUrl)
}

/** Creates a platform-agnostic `ComicSourceContext` backed by the given `platform` and `http` transport. */
export function createComicSourceContext(options: {
  platform: ComicSourcePlatform
  http: ComicHttpClient
  getAuth?: (sourceId?: string) => Record<string, string>
  onAuthTokenRefreshed?: (accessToken: string) => void
  renderPage?: SiteRenderFn
  signal?: AbortSignal
}): ComicSourceContext {
  const { platform, http, renderPage, signal, onAuthTokenRefreshed } = options
  const getAuth = options.getAuth ?? (() => ({}))

  const fetchText: ComicSourceContext['fetchText'] = async (url, init) => {
    if (signal?.aborted) {
      throw new ComicSourceError('ECANCELED', '操作已取消', { url })
    }
    const safeUrl = assertHttpComicUrl(url)
    const res = await http.request({
      url: safeUrl,
      method: 'GET',
      headers: init?.headers,
      etag: init?.etag,
      responseType: 'text',
      signal
    })
    const bodyText =
      res.bodyText ?? (res.bodyBytes ? platform.decodeUtf8(res.bodyBytes) : '')
    const challenge = detectChallengeResponse(res.status, res.headers, bodyText)
    if (challenge) {
      throw new ComicSourceError('ERR_CHALLENGE_REQUIRED', challenge.message, {
        status: res.status,
        url: res.url || safeUrl
      })
    }
    if (res.status === 401 || res.status === 403) {
      throw new ComicSourceError('ERR_AUTH_REQUIRED', `图源认证失败（HTTP ${res.status}）`, {
        status: res.status,
        url: res.url || safeUrl
      })
    }
    if (!res.notModified && res.status >= 400) {
      throw new ComicSourceError('ERR_HTTP', `图源请求失败（HTTP ${res.status}）`, {
        status: res.status,
        url: res.url || safeUrl
      })
    }
    return {
      status: res.status,
      url: res.url || safeUrl,
      headers: res.headers,
      text: bodyText,
      ...(res.notModified ? { notModified: true } : {})
    }
  }

  const fetchJson: ComicSourceContext['fetchJson'] = async <T = unknown>(
    url: string,
    init?: { headers?: Record<string, string>; etag?: string }
  ) => {
    const res = await fetchText(url, init)
    if (res.notModified) {
      return { status: res.status, url: res.url, headers: res.headers, data: undefined as T, notModified: true }
    }
    let data: T
    try {
      data = JSON.parse(res.text) as T
    } catch (cause) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', '目标返回内容不是有效的 JSON', {
        status: res.status,
        url: res.url,
        cause
      })
    }
    return {
      status: res.status,
      url: res.url,
      headers: res.headers,
      data,
      ...(res.notModified ? { notModified: true } : {})
    }
  }

  return {
    platform,
    http,
    ...(renderPage ? { renderPage } : {}),
    ...(signal ? { signal } : {}),
    getAuth: (sourceId?: string) => ({ ...getAuth(sourceId) }),
    ...(onAuthTokenRefreshed ? { onAuthTokenRefreshed } : {}),
    fetchText,
    fetchJson,
    parseHtml: (html: string) => platform.parseHtml(html),
    parseXml: (xml: string) => platform.parseXml(xml),
    resolveUrl: (baseUrl: string, ref: string) => resolveComicHttpUrl(baseUrl, ref),
    encodeBase64: (text: string) => encodeBase64Utf8(text),
    detectChallenge: (status, headers, bodyText) =>
      detectChallengeResponse(status, headers, bodyText)
  }
}

function compileExplicitPluginEntry(entry: PluginComicSourceEntry, normalizedUrl: string): ComicSourceAdapter {
  if (!entry.profile.adapterCode || !entry.profile.adapterCode.trim()) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `漫画图源「${entry.profile.id}」缺少适配器脚本（adapterCode）`, {
      url: normalizedUrl
    })
  }
  try {
    return compilePluginComicAdapter(entry.profile, entry.pluginId)
  } catch (error) {
    if (error instanceof ComicSourceError) throw error
    throw new ComicSourceError(
      'ERR_NOT_SUPPORTED',
      `漫画图源「${entry.profile.id}」编译失败：${error instanceof Error ? error.message : String(error)}`,
      { url: normalizedUrl, cause: error }
    )
  }
}

function toSummary(
  source: Pick<
    ComicSourceAdapter,
    'id' | 'name' | 'builtin' | 'pluginId' | 'authFields' | 'urlPatterns' | 'supportsSearch' | 'browseTabs' | 'lang' | 'homepage'
  >,
  extra?: { customKind?: 'json' | 'js'; subscriptionUrl?: string }
): ComicSourceSummary {
  return {
    id: source.id,
    name: source.name,
    builtin: source.builtin,
    ...(source.pluginId ? { pluginId: source.pluginId } : {}),
    authFields: source.authFields.map((f) => ({ ...f })),
    urlPatterns: [...source.urlPatterns],
    ...(source.supportsSearch ? { supportsSearch: true } : {}),
    ...(source.browseTabs?.length ? { browseTabs: source.browseTabs.map((t) => ({ ...t })) } : {}),
    ...(source.lang ? { lang: source.lang } : {}),
    ...(extra?.customKind ? { customKind: extra.customKind } : {}),
    ...(source.homepage ? { homepage: source.homepage } : {}),
    ...(extra?.subscriptionUrl ? { subscriptionUrl: extra.subscriptionUrl } : {})
  }
}

/**
 * Resolves the matching `ComicSourceAdapter` for a comic URL.
 * Priority: explicit `explicitSourceId` -> enabled native custom sources -> enabled `comics:source` plugin sources -> built-in adapters.
 */
export async function resolveComicSource(params: {
  url: string
  explicitSourceId?: string
  customSources?: CustomComicSourceRecord[]
  pluginSources: PluginComicSourceEntry[]
  ctx: ComicSourceContext
}): Promise<ComicSourceAdapter> {
  const normalizedUrl = assertValidComicUrl(params.url)
  const explicitId = params.explicitSourceId?.trim()
  const customSources = params.customSources ?? []

  if (explicitId) {
    const explicitCustom = customSources.find((entry) => entry.enabled && entry.id === explicitId)
    if (explicitCustom) {
      return compileCustomComicSource(explicitCustom)
    }
    const explicitPlugin = params.pluginSources.find(
      (entry) => entry.enabled && entry.profile.id === explicitId
    )
    if (explicitPlugin) {
      return compileExplicitPluginEntry(explicitPlugin, normalizedUrl)
    }
    const explicitBuiltin = BUILTIN_COMIC_SOURCES.find((adapter) => adapter.id === explicitId)
    if (explicitBuiltin) {
      return explicitBuiltin
    }
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `未找到指定的漫画图源：${explicitId}`, {
      url: normalizedUrl
    })
  }

  let deferredError: ComicSourceError | null = null
  const captureDeferredError = (error: unknown): boolean => {
    if (
      error instanceof ComicSourceError &&
      (error.code === 'ERR_CHALLENGE_REQUIRED' || error.code === 'ERR_AUTH_REQUIRED')
    ) {
      if (
        !deferredError ||
        (error.code === 'ERR_CHALLENGE_REQUIRED' && deferredError.code !== 'ERR_CHALLENGE_REQUIRED')
      ) {
        deferredError = error
      }
      return true
    }
    return false
  }

  for (const entry of customSources) {
    if (!entry.enabled) continue
    let adapter: ComicSourceAdapter
    try {
      adapter = compileCustomComicSource(entry)
    } catch (error) {
      console.warn(`[comic-source] skipping broken custom source "${entry.id}":`, error)
      continue
    }
    try {
      if (await adapter.match(normalizedUrl, params.ctx)) {
        return adapter
      }
    } catch (error) {
      if (captureDeferredError(error)) continue
      throw error
    }
  }

  for (const entry of params.pluginSources) {
    if (!entry.enabled || !entry.profile.adapterCode) continue
    let adapter: ComicSourceAdapter
    try {
      adapter = compilePluginComicAdapter(entry.profile, entry.pluginId)
    } catch (error) {
      console.warn(`[comic-source] skipping broken plugin source "${entry.profile.id}":`, error)
      continue
    }
    try {
      if (await adapter.match(normalizedUrl, params.ctx)) {
        return adapter
      }
    } catch (error) {
      if (captureDeferredError(error)) continue
      throw error
    }
  }

  for (const adapter of BUILTIN_COMIC_SOURCES) {
    try {
      if (await adapter.match(normalizedUrl, params.ctx)) {
        return adapter
      }
    } catch (error) {
      if (captureDeferredError(error)) continue
      throw error
    }
  }

  if (deferredError) {
    throw deferredError
  }

  throw new ComicSourceError('ERR_NOT_SUPPORTED', '未找到匹配该链接的漫画图源', {
    url: normalizedUrl
  })
}

/** Resolve an enabled comic source adapter directly by ID for browse/search/thumbnail operations. */
export function resolveComicSourceById(params: {
  sourceId: string
  customSources?: CustomComicSourceRecord[]
  pluginSources?: PluginComicSourceEntry[]
}): ComicSourceAdapter | null {
  const id = params.sourceId.trim()
  if (!id) return null
  const custom = (params.customSources ?? []).find((entry) => entry.enabled && entry.id === id)
  if (custom) return compileCustomComicSource(custom)
  const plugin = (params.pluginSources ?? []).find(
    (entry) => entry.enabled && entry.profile.id === id && entry.profile.adapterCode
  )
  if (plugin) return compilePluginComicAdapter(plugin.profile, plugin.pluginId)
  return BUILTIN_COMIC_SOURCES.find((adapter) => adapter.id === id) ?? null
}

/** Lists summaries of all built-in comic sources, enabled native custom sources, and enabled plugin comic sources. */
export function listComicSourceSummaries(
  pluginSources: PluginComicSourceEntry[] = [],
  customSources: CustomComicSourceRecord[] = []
): ComicSourceSummary[] {
  const seen = new Set<string>()
  const summaries: ComicSourceSummary[] = []

  for (const builtin of BUILTIN_COMIC_SOURCES) {
    seen.add(builtin.id)
    summaries.push(toSummary(builtin))
  }

  for (const entry of customSources) {
    if (!entry.enabled || seen.has(entry.id)) continue
    try {
      const adapter = compileCustomComicSource(entry)
      seen.add(entry.id)
      summaries.push(
        toSummary(adapter, {
          customKind: entry.kind,
          subscriptionUrl: entry.subscriptionUrl
        })
      )
    } catch (error) {
      console.warn(`[comic-source] skipping broken custom source "${entry.id}" in summary:`, error)
    }
  }

  for (const entry of pluginSources) {
    if (!entry.enabled) continue
    if (seen.has(entry.profile.id)) continue
    seen.add(entry.profile.id)
    if (entry.profile.adapterCode) {
      try {
        summaries.push(toSummary(compilePluginComicAdapter(entry.profile, entry.pluginId)))
        continue
      } catch {
        // Fall through to metadata-only summary below.
      }
    }
    summaries.push(
      toSummary({
        id: entry.profile.id,
        name: entry.profile.name?.trim() || entry.profile.id,
        builtin: false,
        pluginId: entry.pluginId,
        authFields: entry.profile.authFields ?? [],
        urlPatterns: entry.profile.urlPatterns
      })
    )
  }

  return summaries
}
