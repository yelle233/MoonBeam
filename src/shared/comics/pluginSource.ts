/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { ComicSourceProfile } from '../plugins'
import type { SiteRenderFn, SiteRenderRequest } from '../sites/platform'
import {
  assertHttpComicUrl,
  detectChallengeResponse,
  normalizeHeaderRecord,
  resolveComicHttpUrl
} from './builtinSources'
import type { ComicDiscoveryItem, ComicDiscoveryPage, ComicDiscoveryTab } from '../types'
import {
  ComicSourceError,
  MAX_COMIC_PAGES,
  type ComicChapterInput,
  type ComicFetchJsonResult,
  type ComicFetchTextResult,
  type ComicRemotePageInput,
  type ComicSeriesPayload,
  type ComicSourceAdapter,
  type ComicSourceContext,
  type PluginComicSourceEntry
} from './types'

const SHADOWED_GLOBALS = [
  'process',
  'require',
  'global',
  'globalThis',
  'window',
  'document',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'localStorage',
  'eval',
  'Function'
] as const

export interface PluginControlledContext {
  fetchText(
    url: string,
    init?: { headers?: Record<string, string>; etag?: string }
  ): Promise<ComicFetchTextResult>
  fetchJson<T = unknown>(
    url: string,
    init?: { headers?: Record<string, string>; etag?: string }
  ): Promise<ComicFetchJsonResult<T>>
  renderPage?: SiteRenderFn
  parseHtml(html: string): Document
  parseXml(xml: string): Document
  getAuth(): Record<string, string>
  resolveUrl(baseUrl: string, ref: string): string | null
  encodeBase64(text: string): string
  detectChallenge(
    status: number,
    headers: Record<string, string>,
    bodyText: string
  ): ComicSourceError | null
}

const MAX_DISCOVERY_ITEMS = 100

interface RawPluginAdapterModule {
  match?: (url: string, ctx: PluginControlledContext) => boolean | Promise<boolean>
  search?: (query: string, page: number, ctx: PluginControlledContext) => Promise<unknown>
  browse?: (tabId: string, page: number, ctx: PluginControlledContext) => Promise<unknown>
  fetchSeries?: (
    url: string,
    ctx: PluginControlledContext,
    options?: { etag?: string }
  ) => Promise<ComicSeriesPayload>
  fetchChapterPages?: (
    chapter: { id: string; remoteId?: string; title: string; sourceUrl?: string; remoteUrl?: string },
    seriesUrl: string,
    ctx: PluginControlledContext
  ) => Promise<ComicRemotePageInput[]>
}

function mergeHeaderRecords(
  ...records: Array<Record<string, string> | undefined>
): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const record of records) {
    for (const [k, v] of Object.entries(record ?? {})) {
      for (const existing of Object.keys(out)) {
        if (existing.toLowerCase() === k.toLowerCase()) delete out[existing]
      }
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function buildControlledContext(
  profile: ComicSourceProfile,
  ctx: ComicSourceContext
): PluginControlledContext {
  const defaultHeaders = normalizeHeaderRecord(profile.headers)
  const mergeHeaders = (override?: Record<string, string>): Record<string, string> | undefined =>
    mergeHeaderRecords(defaultHeaders, normalizeHeaderRecord(override))

  const controlled: PluginControlledContext = {
    fetchText(url, init) {
      const safeUrl = assertHttpComicUrl(url)
      ctx.getAuth(profile.id)
      return ctx.fetchText(safeUrl, {
        ...init,
        headers: mergeHeaders(init?.headers)
      })
    },
    fetchJson<T = unknown>(url: string, init?: { headers?: Record<string, string>; etag?: string }) {
      const safeUrl = assertHttpComicUrl(url)
      ctx.getAuth(profile.id)
      return ctx.fetchJson<T>(safeUrl, {
        ...init,
        headers: mergeHeaders(init?.headers)
      })
    },
    parseHtml(html) {
      return ctx.parseHtml(html)
    },
    parseXml(xml) {
      return ctx.parseXml(xml)
    },
    getAuth() {
      return { ...ctx.getAuth(profile.id) }
    },
    resolveUrl(baseUrl, ref) {
      return ctx.resolveUrl(baseUrl, ref)
    },
    encodeBase64(text) {
      return ctx.encodeBase64(text)
    },
    detectChallenge(status, headers, bodyText) {
      return detectChallengeResponse(status, headers, bodyText)
    }
  }

  if (ctx.renderPage) {
    const hostRender = ctx.renderPage
    controlled.renderPage = (req: SiteRenderRequest) => {
      const safeUrl = assertHttpComicUrl(req.url)
      const safeOrigin = assertHttpComicUrl(req.scopeOrigin)
      return hostRender({
        ...req,
        url: safeUrl,
        scopeOrigin: new URL(safeOrigin).origin
      })
    }
  }

  return controlled
}

function resolvePluginUrl(seriesUrl: string, raw: string, label: string): string {
  const resolved = resolveComicHttpUrl(seriesUrl, raw)
  if (!resolved) {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', `插件返回的${label}无效或超出 http/https 范围`, { url: raw })
  }
  return resolved
}

function normalizePluginSeries(raw: unknown, seriesUrl: string, profile: ComicSourceProfile, etag?: string): ComicSeriesPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', '插件图源 fetchSeries 返回值格式无效')
  }
  const rec = raw as Record<string, unknown>
  if (rec.notModified === true) {
    const nextEtag = typeof rec.etag === 'string' && rec.etag.trim() ? rec.etag.trim() : etag
    return { title: '', chapters: [], notModified: true, ...(nextEtag ? { etag: nextEtag } : {}) }
  }
  if (typeof rec.title !== 'string' || !rec.title.trim()) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', '插件图源 fetchSeries 缺少有效 title')
  }
  if (!Array.isArray(rec.chapters)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', '插件图源 fetchSeries 缺少 chapters 数组')
  }

  let totalPages = 0
  const chapters: ComicChapterInput[] = rec.chapters.map((chRaw, idx) => {
    if (!chRaw || typeof chRaw !== 'object' || Array.isArray(chRaw)) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `插件章节 #${idx + 1} 格式无效`)
    }
    const ch = chRaw as Record<string, unknown>
    const title = typeof ch.title === 'string' && ch.title.trim() ? ch.title.trim() : `第 ${idx + 1} 话`
    let pages: ComicRemotePageInput[] | undefined
    if (ch.pages !== undefined) {
      if (!Array.isArray(ch.pages)) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `插件章节「${title}」pages 必须为数组`)
      }
      pages = ch.pages.map((p, pIdx) => normalizePluginPage(p, seriesUrl, pIdx))
      totalPages += pages.length
    }
    const pageCount =
      typeof ch.pageCount === 'number' && Number.isFinite(ch.pageCount) && ch.pageCount > 0
        ? Math.floor(ch.pageCount)
        : undefined
    if (!pages && pageCount) totalPages += pageCount
    if (totalPages > MAX_COMIC_PAGES) {
      throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `插件返回总页数超过上限（${MAX_COMIC_PAGES} 页）`)
    }
    return {
      ...(typeof ch.remoteId === 'string' && ch.remoteId.trim() ? { remoteId: ch.remoteId.trim() } : {}),
      title,
      ...(typeof ch.sourceUrl === 'string' && ch.sourceUrl.trim()
        ? { sourceUrl: resolvePluginUrl(seriesUrl, ch.sourceUrl, `章节「${title}」sourceUrl`) }
        : {}),
      ...(typeof ch.remoteUrl === 'string' && ch.remoteUrl.trim()
        ? { remoteUrl: resolvePluginUrl(seriesUrl, ch.remoteUrl, `章节「${title}」remoteUrl`) }
        : {}),
      ...(typeof ch.pagesUrl === 'string' && ch.pagesUrl.trim()
        ? { pagesUrl: resolvePluginUrl(seriesUrl, ch.pagesUrl, `章节「${title}」pagesUrl`) }
        : {}),
      ...(typeof ch.updatedAt === 'number' && Number.isFinite(ch.updatedAt) ? { updatedAt: ch.updatedAt } : {}),
      ...(pages ? { pages } : {}),
      ...(pageCount ? { pageCount } : {})
    }
  })

  const headers = mergeHeaderRecords(
    normalizeHeaderRecord(profile.headers),
    normalizeHeaderRecord(rec.headers)
  )
  const defaultDirection =
    rec.defaultDirection === 'rtl' || rec.defaultDirection === 'ltr' ? rec.defaultDirection : profile.defaultDirection
  const defaultMode =
    rec.defaultMode === 'strip' || rec.defaultMode === 'single' || rec.defaultMode === 'double'
      ? rec.defaultMode
      : undefined

  return {
    ...(typeof rec.remoteId === 'string' && rec.remoteId.trim() ? { remoteId: rec.remoteId.trim() } : {}),
    title: rec.title.trim(),
    ...(typeof rec.author === 'string' && rec.author.trim() ? { author: rec.author.trim() } : {}),
    ...(typeof rec.description === 'string' && rec.description.trim()
      ? { description: rec.description.trim() }
      : {}),
    ...(typeof rec.coverUrl === 'string' && rec.coverUrl.trim()
      ? { coverUrl: resolvePluginUrl(seriesUrl, rec.coverUrl, '封面地址') }
      : {}),
    ...(typeof rec.etag === 'string' && rec.etag.trim() ? { etag: rec.etag.trim() } : {}),
    ...(headers ? { headers } : {}),
    ...(defaultDirection ? { defaultDirection } : {}),
    ...(defaultMode ? { defaultMode } : {}),
    chapters
  }
}

function normalizePluginPage(raw: unknown, baseUrl: string, index: number): ComicRemotePageInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `插件返回第 ${index + 1} 页格式无效`)
  }
  const rec = raw as Record<string, unknown>
  if (typeof rec.url !== 'string' || !rec.url.trim()) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `插件返回第 ${index + 1} 页缺少 url`)
  }
  let resolved: string
  try {
    resolved = assertHttpComicUrl(new URL(rec.url.trim(), baseUrl).toString())
  } catch (error) {
    if (error instanceof ComicSourceError) throw error
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', `插件返回第 ${index + 1} 页 URL 无效`, {
      url: rec.url.trim()
    })
  }
  const headers = normalizeHeaderRecord(rec.headers)
  return {
    url: resolved,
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

function compileAdapterModule(profile: ComicSourceProfile): RawPluginAdapterModule {
  if (!profile.adapterCode || !profile.adapterCode.trim()) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `漫画图源「${profile.id}」缺少适配器脚本（adapterCode）`)
  }

  const mod: { exports: Record<string, unknown> } = { exports: {} }
  let returned: unknown
  try {
    // Outer non-strict wrapper shadows host globals (including `eval`), while inner IIFE isolates `this` and supports `"use strict"`.
    const loader = new Function(
      'module',
      'exports',
      ...SHADOWED_GLOBALS,
      `return (function(module, exports) {\n${profile.adapterCode}\n}).call(Object.create(null), module, exports);`
    )
    returned = loader(mod, mod.exports)
  } catch (error) {
    if (error instanceof ComicSourceError) throw error
    throw new ComicSourceError(
      'ERR_NOT_SUPPORTED',
      `漫画图源适配器「${profile.id}」编译或执行失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }

  const moduleExported = ((mod.exports as { default?: unknown }).default ?? mod.exports) as RawPluginAdapterModule
  const hasModuleMethods =
    typeof moduleExported?.fetchSeries === 'function' &&
    typeof moduleExported?.fetchChapterPages === 'function'
  const returnedExported =
    returned && typeof returned === 'object'
      ? (((returned as { default?: unknown }).default ?? returned) as RawPluginAdapterModule)
      : undefined
  const exported = hasModuleMethods ? moduleExported : (returnedExported ?? moduleExported)
  if (typeof exported?.fetchSeries !== 'function' || typeof exported?.fetchChapterPages !== 'function') {
    throw new ComicSourceError(
      'ERR_NOT_SUPPORTED',
      `漫画图源适配器「${profile.id}」必须导出 fetchSeries 与 fetchChapterPages 方法`
    )
  }
  return exported
}

function normalizeDiscoveryResult(
  raw: unknown,
  sourceId: string,
  sourceName: string,
  page: number,
  extra?: { tabId?: string; query?: string }
): ComicDiscoveryPage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${sourceName}」发现/搜索返回值格式无效`)
  }
  const rec = raw as Record<string, unknown>
  const rawItems = Array.isArray(rec.items) ? rec.items : []
  const items: ComicDiscoveryItem[] = []
  for (let i = 0; i < rawItems.length && items.length < MAX_DISCOVERY_ITEMS; i++) {
    const entry = rawItems[i]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const rawUrl = typeof item.url === 'string' ? item.url.trim() : ''
    if (!title || !rawUrl) continue
    let url: string
    try {
      url = assertHttpComicUrl(rawUrl)
    } catch {
      continue
    }
    let coverUrl: string | undefined
    if (typeof item.coverUrl === 'string' && item.coverUrl.trim()) {
      coverUrl = resolveComicHttpUrl(url, item.coverUrl.trim()) ?? undefined
    }
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `${sourceId}:${url}`
    items.push({
      id,
      sourceId,
      sourceName,
      title,
      url,
      ...(coverUrl ? { coverUrl } : {}),
      ...(typeof item.subtitle === 'string' && item.subtitle.trim() ? { subtitle: item.subtitle.trim() } : {}),
      ...(typeof item.author === 'string' && item.author.trim() ? { author: item.author.trim() } : {})
    })
  }
  return {
    sourceId,
    sourceName,
    items,
    page: typeof rec.page === 'number' && Number.isFinite(rec.page) && rec.page > 0 ? Math.floor(rec.page) : page,
    hasNextPage: Boolean(rec.hasNextPage),
    ...(extra?.tabId ? { tabId: extra.tabId } : {}),
    ...(extra?.query ? { query: extra.query } : {})
  }
}

/** Compiles a validated plugin `ComicSourceProfile` into a sandboxed `ComicSourceAdapter`. */
export function compilePluginComicAdapter(
  profile: ComicSourceProfile,
  pluginId?: string,
  extraMeta?: { supportsSearch?: boolean; browseTabs?: ComicDiscoveryTab[]; lang?: string; homepage?: string }
): ComicSourceAdapter {
  const compiled = compileAdapterModule(profile)
  let patterns: RegExp[]
  try {
    patterns = profile.urlPatterns.map((pattern) => new RegExp(pattern))
  } catch (error) {
    throw new ComicSourceError(
      'ERR_NOT_SUPPORTED',
      `漫画图源「${profile.id}」的 urlPatterns 正则表达式无效`,
      { cause: error }
    )
  }
  const safeProfileHeaders = normalizeHeaderRecord(profile.headers)
  const displayName = profile.name?.trim() || profile.id
  const supportsSearch = extraMeta?.supportsSearch ?? typeof compiled.search === 'function'
  const browseTabs = extraMeta?.browseTabs?.length ? [...extraMeta.browseTabs] : undefined

  const adapter: ComicSourceAdapter = {
    id: profile.id,
    name: displayName,
    builtin: false,
    ...(pluginId ? { pluginId } : {}),
    authFields: profile.authFields ? [...profile.authFields] : [],
    urlPatterns: [...profile.urlPatterns],
    ...(profile.defaultDirection ? { defaultDirection: profile.defaultDirection } : {}),
    ...(profile.rateLimitMs !== undefined ? { rateLimitMs: profile.rateLimitMs } : {}),
    ...(safeProfileHeaders ? { headers: safeProfileHeaders } : {}),
    ...(extraMeta?.lang ? { lang: extraMeta.lang } : {}),
    ...(extraMeta?.homepage ? { homepage: extraMeta.homepage } : {}),
    ...(supportsSearch ? { supportsSearch: true } : {}),
    ...(browseTabs ? { browseTabs } : {}),
    async match(url, ctx) {
      if (!patterns.some((re) => re.test(url))) return false
      if (typeof compiled.match !== 'function') return true
      try {
        return Boolean(await compiled.match(url, buildControlledContext(profile, ctx)))
      } catch (error) {
        if (error instanceof ComicSourceError) throw error
        return false
      }
    },
    ...(typeof compiled.search === 'function'
      ? {
          async search(query: string, page: number, ctx: ComicSourceContext) {
            const controlled = buildControlledContext(profile, ctx)
            const raw = await compiled.search!(query, page, controlled)
            return normalizeDiscoveryResult(raw, profile.id, displayName, page, { query })
          }
        }
      : {}),
    ...(typeof compiled.browse === 'function'
      ? {
          async browse(tabId: string, page: number, ctx: ComicSourceContext) {
            const controlled = buildControlledContext(profile, ctx)
            const raw = await compiled.browse!(tabId, page, controlled)
            return normalizeDiscoveryResult(raw, profile.id, displayName, page, { tabId })
          }
        }
      : {}),
    async fetchSeries(url, ctx, options) {
      const controlled = buildControlledContext(profile, ctx)
      const res = await compiled.fetchSeries!(url, controlled, options)
      return normalizePluginSeries(res, url, profile, options?.etag)
    },
    async fetchChapterPages(chapter, seriesUrl, ctx) {
      const controlled = buildControlledContext(profile, ctx)
      const rawPages = await compiled.fetchChapterPages!(chapter, seriesUrl, controlled)
      if (!Array.isArray(rawPages)) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `插件章节「${chapter.title}」未返回有效页面数组`)
      }
      if (rawPages.length > MAX_COMIC_PAGES) {
        throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `单章页数超过上限（${MAX_COMIC_PAGES} 页）`)
      }
      return rawPages.map((p, idx) => normalizePluginPage(p, seriesUrl, idx))
    }
  }
  return adapter
}

export function createPluginComicSource(entry: PluginComicSourceEntry): ComicSourceAdapter {
  return compilePluginComicAdapter(entry.profile, entry.pluginId)
}
