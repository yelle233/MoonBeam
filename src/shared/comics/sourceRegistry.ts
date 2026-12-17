import type { SiteRenderFn } from '../sites/platform'
import type { ComicSourceSummary } from '../types'
import {
  BUILTIN_COMIC_SOURCES,
  assertHttpComicUrl,
  detectChallengeResponse,
  encodeBase64Utf8,
  resolveComicHttpUrl
} from './builtinSources'
import { compilePluginComicAdapter } from './pluginSource'
import {
  ComicSourceError,
  type ComicHttpClient,
  type ComicSourceAdapter,
  type ComicSourceContext,
  type ComicSourcePlatform,
  type PluginComicSourceEntry
} from './types'

/** Validates that a comic URL uses http/https without embedded credentials and returns its normalized form. */
export function assertValidComicUrl(rawUrl: string): string {
  return assertHttpComicUrl(rawUrl)
}

/** Creates a platform-agnostic `ComicSourceContext` backed by the given `platform` and `http` transport. */
export function createComicSourceContext(options: {
  platform: ComicSourcePlatform
  http: ComicHttpClient
  getAuth?: (sourceId?: string) => Record<string, string>
  renderPage?: SiteRenderFn
  signal?: AbortSignal
}): ComicSourceContext {
  const { platform, http, renderPage, signal } = options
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

function compileEnabledPluginSources(pluginSources: PluginComicSourceEntry[]): ComicSourceAdapter[] {
  const adapters: ComicSourceAdapter[] = []
  for (const entry of pluginSources) {
    if (!entry.enabled || !entry.profile.adapterCode) continue
    adapters.push(compilePluginComicAdapter(entry.profile, entry.pluginId))
  }
  return adapters
}

function toSummary(source: {
  id: string
  name: string
  builtin: boolean
  pluginId?: string
  authFields: ComicSourceSummary['authFields']
  urlPatterns: string[]
}): ComicSourceSummary {
  return {
    id: source.id,
    name: source.name,
    builtin: source.builtin,
    ...(source.pluginId ? { pluginId: source.pluginId } : {}),
    authFields: source.authFields.map((f) => ({ ...f })),
    urlPatterns: [...source.urlPatterns]
  }
}

/**
 * Resolves the matching `ComicSourceAdapter` for a comic URL.
 * Priority: explicit `explicitSourceId` -> enabled `comics:source` plugin sources -> built-in adapters.
 */
export async function resolveComicSource(params: {
  url: string
  explicitSourceId?: string
  pluginSources: PluginComicSourceEntry[]
  ctx: ComicSourceContext
}): Promise<ComicSourceAdapter> {
  const normalizedUrl = assertValidComicUrl(params.url)
  const pluginAdapters = compileEnabledPluginSources(params.pluginSources)
  const explicitId = params.explicitSourceId?.trim()

  if (explicitId) {
    const found =
      pluginAdapters.find((adapter) => adapter.id === explicitId) ??
      BUILTIN_COMIC_SOURCES.find((adapter) => adapter.id === explicitId)
    if (!found) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `未找到指定的漫画图源：${explicitId}`, {
        url: normalizedUrl
      })
    }
    return found
  }

  for (const adapter of pluginAdapters) {
    if (await adapter.match(normalizedUrl, params.ctx)) {
      return adapter
    }
  }

  for (const adapter of BUILTIN_COMIC_SOURCES) {
    if (await adapter.match(normalizedUrl, params.ctx)) {
      return adapter
    }
  }

  throw new ComicSourceError('ERR_NOT_SUPPORTED', '未找到匹配该链接的漫画图源', {
    url: normalizedUrl
  })
}

/** Lists summaries of all built-in comic sources and enabled plugin comic sources. */
export function listComicSourceSummaries(
  pluginSources: PluginComicSourceEntry[] = []
): ComicSourceSummary[] {
  const seen = new Set<string>()
  const summaries: ComicSourceSummary[] = []

  for (const builtin of BUILTIN_COMIC_SOURCES) {
    seen.add(builtin.id)
    summaries.push(toSummary(builtin))
  }

  for (const entry of pluginSources) {
    if (!entry.enabled) continue
    if (seen.has(entry.profile.id)) continue
    seen.add(entry.profile.id)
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
