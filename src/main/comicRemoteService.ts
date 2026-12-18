import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import { buildAuthHeaders, detectChallengeResponse } from '../shared/comics/builtinSources'
import { compileCustomComicSource, parseComicSourceImportText } from '../shared/comics/customSourceCompiler'
import {
  getOpdsLibraryAuthScopeId,
  normalizeOpdsCatalogUrl,
  parseOpdsCatalogFeed,
  parseOpenSearchTemplate
} from '../shared/comics/opdsCatalog'
import {
  applyChapterPagesToManifest,
  buildRemoteComicManifest,
  computeRemoteComicStats,
  mergeSyncedComicManifest
} from '../shared/comics/manifestMerge'
import {
  assertValidComicUrl,
  createComicRateLimiter,
  createComicSourceContext,
  listComicSourceSummaries,
  resolveComicSource,
  resolveComicSourceById,
  wrapContextWithRateLimit
} from '../shared/comics/sourceRegistry'
import {
  ComicSourceError,
  type ComicHttpClient,
  type ComicSourceContext
} from '../shared/comics/types'
import {
  AGGREGATE_SEARCH_BATCH,
  SUWAYOMI_SOURCE_ID,
  browseSuwayomiSource,
  browseSuwayomiSources,
  buildSuwayomiAuthHeaders,
  fetchSuwayomiSources,
  finalizeAggregateResult,
  getSuwayomiServerAuthScopeId,
  normalizeSuwayomiServerUrl,
  searchSuwayomiSource,
  searchSuwayomiSources,
  selectSuwayomiAggregateBatch,
  suwayomiGraphqlRequest,
  testSuwayomiConnection
} from '../shared/comics/suwayomiClient'
import {
  formatSuwayomiSourceLabel,
  isSuwayomiAggregateSelector,
  resolveSuwayomiTargetSources
} from '../shared/comics/suwayomiSourceGrouping'
import type { SiteRenderFn } from '../shared/sites/platform'
import type {
  ComicCacheProgressEvent,
  ComicCacheResult,
  ComicCacheStats,
  ComicChapterPagesResult,
  ComicDiscoveryPage,
  ComicDiscoverySearchResult,
  ComicImportUrlResult,
  ComicManifest,
  ComicPage,
  ComicSeriesPreview,
  ComicSourceAuthMeta,
  ComicSourceImportResult,
  ComicSourceSummary,
  ComicSyncResult,
  ComicImportUrlOptions,
  CustomComicSourceInput,
  CustomComicSourceRecord,
  OpdsCatalogFeed,
  OpdsLibraryInput,
  OpdsLibraryRecord,
  SuwayomiAuthMode,
  SuwayomiServerInput,
  SuwayomiServerRecord,
  SuwayomiSourceInfo,
  SuwayomiTestResult
} from '../shared/types'
import {
  ComicManifestCache,
  MAX_COMIC_PAGE_BYTES,
  MAX_COMIC_TOTAL_BYTES
} from './comicArchive'
import type { ComicAuthStore } from './comicAuthStore'
import type { LibraryDatabase } from './db'
import { CustomComicSourceStore } from './customComicSourceStore'
import { OpdsLibraryStore } from './opdsLibraryStore'
import { SuwayomiServerStore, type StoredSuwayomiServer } from './suwayomiServerStore'
import { isPathInsideDir } from './markdownAssets'
import type { AppPaths } from './paths'
import type { PluginManager } from './pluginManager'
import { nodeSitePlatform } from './sites/nodeSitePlatform'
import { createElectronSiteBrowser, type IsolatedSiteBrowser } from './sites/siteBrowser'
import {
  checkSiteHostSafety,
  createSiteConnection,
  fetchSafeHttpResponse,
  type ProxyResolver
} from './sites/siteConnection'
import { detectImageMime } from './sites/siteImage'

const MAX_COMIC_TEXT_BYTES = 16 * 1024 * 1024
const MAX_COVER_DOWNLOAD_BYTES = 20 * 1024 * 1024
const MAX_COVER_WIDTH = 540
const MAX_COVER_HEIGHT = 800
const DOWNLOAD_CONCURRENCY = 3
const PROGRESS_THROTTLE_MS = 200

const COMIC_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp'
}

export interface ComicRemoteServiceDeps {
  db: LibraryDatabase
  paths: AppPaths
  authStore: ComicAuthStore
  opdsLibraryStore?: OpdsLibraryStore
  suwayomiServerStore?: SuwayomiServerStore
  customSourceStore?: CustomComicSourceStore
  pluginManager: PluginManager
  comicCache: ComicManifestCache
  resolveProxy?: ProxyResolver
  onProgress?: (event: ComicCacheProgressEvent) => void
  checkHostSafety?: typeof checkSiteHostSafety
  createConnection?: typeof createSiteConnection
  createBrowser?: typeof createElectronSiteBrowser
}

function isAvifBrandAt(bytes: Uint8Array, offset: number): boolean {
  return (
    bytes[offset] === 0x61 && // a
    bytes[offset + 1] === 0x76 && // v
    bytes[offset + 2] === 0x69 && // i
    (bytes[offset + 3] === 0x66 || bytes[offset + 3] === 0x73) // f or s
  )
}

function isAvifBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  if (
    bytes[4] !== 0x66 || // f
    bytes[5] !== 0x74 || // t
    bytes[6] !== 0x79 || // y
    bytes[7] !== 0x70 // p
  ) {
    return false
  }
  const declaredSize =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0
  if (declaredSize > 0 && declaredSize < 12) return false
  const boxEnd = Math.min(bytes.length, declaredSize === 0 ? 64 : Math.min(64, declaredSize))
  if (isAvifBrandAt(bytes, 8)) return true
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    if (isAvifBrandAt(bytes, offset)) return true
  }
  return false
}

function detectComicImage(bytes: Uint8Array): { mime: string; ext: string } | null {
  const detected = detectImageMime(bytes)
  if (detected && Object.hasOwn(COMIC_MIME_TO_EXT, detected)) {
    return { mime: detected, ext: COMIC_MIME_TO_EXT[detected] }
  }
  if (isAvifBytes(bytes)) {
    return { mime: 'image/avif', ext: '.avif' }
  }
  return null
}

function convertImageCoverToPng(coverBytes: Buffer): Uint8Array | null {
  try {
    const image = (
      nativeImage as unknown as {
        createFromBuffer?: (buf: Buffer) => {
          isEmpty(): boolean
          getSize(): { width: number; height: number }
          resize(opts: { width: number; height: number; quality: string }): unknown
          toPNG(): Uint8Array
        }
      }
    )?.createFromBuffer?.(coverBytes)
    if (image && !image.isEmpty()) {
      const { width, height } = image.getSize()
      const scale = Math.min(1, MAX_COVER_WIDTH / width, MAX_COVER_HEIGHT / height)
      const cover =
        scale === 1
          ? image
          : (image.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: 'best'
            }) as typeof image)
      return cover.toPNG()
    }
  } catch {
    // fall through to raw PNG pass-through
  }
  if (detectComicImage(coverBytes)) {
    return new Uint8Array(coverBytes)
  }
  return null
}

function decodeCoverDataUrl(raw?: string): Buffer | null {
  if (typeof raw !== 'string') return null
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw.trim())
  if (!match) return null
  try {
    const buf = Buffer.from(match[1].replace(/\s+/g, ''), 'base64')
    if (buf.length === 0 || buf.length > MAX_COVER_DOWNLOAD_BYTES) return null
    return detectComicImage(buf) ? buf : null
  } catch {
    return null
  }
}

function saveBestEffortCover(db: LibraryDatabase, docId: string, coverBytes: Buffer | null): void {
  if (!coverBytes || coverBytes.length === 0) return
  const png = convertImageCoverToPng(coverBytes)
  if (!png) return
  try {
    db.setDocumentCover(docId, png)
  } catch {
    // cover save is best-effort
  }
}

function writeManifestAtomic(assetsDir: string, manifest: ComicManifest): void {
  fs.mkdirSync(assetsDir, { recursive: true })
  const dest = path.join(assetsDir, 'comic.json')
  const tmp = `${dest}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(manifest), 'utf8')
    fs.renameSync(tmp, dest)
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
}

const CROSS_ORIGIN_STRIPPED_HEADERS = ['authorization', 'cookie', 'x-api-key']

const SUWAYOMI_AUTH_KEYS_BY_MODE: Record<SuwayomiAuthMode, string[]> = {
  none: ['username', 'password', 'apiKey', 'authorization'],
  basic: ['apiKey', 'authorization'],
  bearer: ['username', 'password', 'authorization'],
  ui_login: ['authorization']
}
const SUWAYOMI_SOURCES_TTL_MS = 10 * 60 * 1000
const SUWAYOMI_THUMB_CACHE_LIMIT = 80

function getOriginSafe(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined
  try {
    return new URL(rawUrl).origin
  } catch {
    return undefined
  }
}

function recomputeChapterCacheCounts(manifest: ComicManifest): ComicManifest {
  const countsByChapter = new Map<string, { loaded: number; cached: number }>()
  for (const page of manifest.pages) {
    let entry = countsByChapter.get(page.chapterId)
    if (!entry) {
      entry = { loaded: 0, cached: 0 }
      countsByChapter.set(page.chapterId, entry)
    }
    entry.loaded += 1
    if (page.locator.kind !== 'remote' || Boolean(page.locator.cachedFile)) {
      entry.cached += 1
    }
  }

  return {
    ...manifest,
    chapters: manifest.chapters.map((ch) => {
      const stats = countsByChapter.get(ch.id)
      const cachedCount = stats?.cached ?? 0
      const loaded = stats?.loaded ?? 0
      return {
        ...ch,
        cachedCount,
        cached: loaded > 0 && cachedCount === loaded
      }
    })
  }
}

/**
 * Coordinates desktop remote comic importing, syncing, lazy chapter expansion,
 * read-through disk caching, batch chapter downloading/cancellation, and cache cleanup.
 */
export class ComicRemoteService {
  private readonly manifestLocks = new Map<string, Promise<void>>()
  private readonly expandInflight = new Map<string, Promise<ComicChapterPagesResult>>()
  private readonly pageInflight = new Map<string, Promise<{ bytes: Uint8Array; mime: string }>>()
  private readonly inflightByDoc = new Map<string, Set<Promise<unknown>>>()
  private readonly activeDownloads = new Map<
    string,
    { controller: AbortController; promise: Promise<ComicCacheResult> }
  >()
  private readonly docRateLimiters = new Map<
    string,
    { intervalMs: number; limiter: ReturnType<typeof createComicRateLimiter> }
  >()

  private readonly libraryStore: OpdsLibraryStore
  private readonly suwayomiStore: SuwayomiServerStore
  private readonly customSourceStore: CustomComicSourceStore
  private readonly opdsThumbCache = new Map<string, string>()
  private readonly suwayomiThumbCache = new Map<string, string>()
  private readonly suwayomiSourcesCache = new Map<string, { at: number; sources: SuwayomiSourceInfo[] }>()

  constructor(private readonly deps: ComicRemoteServiceDeps) {
    this.libraryStore = deps.opdsLibraryStore ?? new OpdsLibraryStore(deps.paths.pluginsDir)
    this.suwayomiStore = deps.suwayomiServerStore ?? new SuwayomiServerStore(deps.paths.pluginsDir)
    this.customSourceStore = deps.customSourceStore ?? new CustomComicSourceStore(deps.paths.pluginsDir)
  }

  private getDocRateLimiter(docId: string, manifest: ComicManifest): ReturnType<typeof createComicRateLimiter> | null {
    const rateLimitMs = manifest.sourceMeta?.rateLimitMs ?? 0
    if (!(rateLimitMs > 0)) {
      this.docRateLimiters.delete(docId)
      return null
    }
    const cached = this.docRateLimiters.get(docId)
    if (cached && cached.intervalMs === rateLimitMs) return cached.limiter
    const limiter = createComicRateLimiter(rateLimitMs)
    this.docRateLimiters.set(docId, { intervalMs: rateLimitMs, limiter })
    return limiter
  }

  listSources(): ComicSourceSummary[] {
    return listComicSourceSummaries(
      this.deps.pluginManager.listEnabledComicSources(),
      this.customSourceStore.list()
    )
  }

  listCustomComicSources(): CustomComicSourceRecord[] {
    return this.customSourceStore.list()
  }

  saveCustomComicSource(input: CustomComicSourceInput): CustomComicSourceRecord {
    const saved = this.customSourceStore.save(input)
    compileCustomComicSource(saved)
    return saved
  }

  toggleCustomComicSource(sourceId: string, enabled: boolean): CustomComicSourceRecord {
    return this.customSourceStore.toggle(sourceId, enabled)
  }

  deleteCustomComicSource(sourceId: string): void {
    const scopeId = sourceId.trim()
    const keys = this.deps.authStore.getAuthMeta(scopeId).configuredKeys
    if (keys.length > 0) {
      this.deps.authStore.saveAuth(scopeId, Object.fromEntries(keys.map((key) => [key, ''])))
    }
    this.customSourceStore.delete(scopeId)
  }

  importCustomComicSourcesFromJson(rawText: string): ComicSourceImportResult {
    const { valid, skipped } = parseComicSourceImportText(rawText)
    return this.customSourceStore.upsertMany(valid, skipped)
  }

  async importCustomComicSourcesFromUrl(rawUrl: string): Promise<ComicSourceImportResult> {
    const url = assertValidComicUrl(rawUrl)
    const res = await fetchSafeHttpResponse({
      url,
      method: 'GET',
      headers: { Accept: 'application/json, text/plain;q=0.9, */*;q=0.8' },
      maxBytes: 4 * 1024 * 1024,
      resolveProxy: this.deps.resolveProxy,
      checkHostSafety: this.deps.checkHostSafety,
      createConnection: this.deps.createConnection
    })
    if (res.status < 200 || res.status >= 300) {
      throw new ComicSourceError('ERR_HTTP', `拉取图源订阅失败（HTTP ${res.status}）`, { status: res.status, url })
    }
    const text = res.bytes.toString('utf8')
    const { valid, skipped } = parseComicSourceImportText(text, url)
    return this.customSourceStore.upsertMany(valid, skipped)
  }

  async browseComicSource(sourceId: string, tabId: string, page = 1): Promise<ComicDiscoveryPage> {
    const source = resolveComicSourceById({
      sourceId,
      customSources: this.customSourceStore.list(),
      pluginSources: this.deps.pluginManager.listEnabledComicSources()
    })
    if (!source || typeof source.browse !== 'function') {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${sourceId}」不支持分类浏览`)
    }
    const baseUrl = source.homepage || 'https://moonbeam.local'
    return this.withSourceContext(baseUrl, (ctx) => source.browse!(tabId, page, wrapContextWithRateLimit(ctx, source.rateLimitMs)))
  }

  async searchComicSources(
    query: string,
    sourceId?: string | null,
    page = 1
  ): Promise<ComicDiscoverySearchResult> {
    const trimmed = query.trim()
    if (!trimmed) return { pages: [], errors: [] }
    const customSources = this.customSourceStore.list()
    const pluginSources = this.deps.pluginManager.listEnabledComicSources()

    if (sourceId && sourceId.trim()) {
      const source = resolveComicSourceById({ sourceId, customSources, pluginSources })
      if (!source || typeof source.search !== 'function') {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${sourceId}」不支持关键词搜索`)
      }
      const baseUrl = source.homepage || 'https://moonbeam.local'
      const resultPage = await this.withSourceContext(baseUrl, (ctx) =>
        source.search!(trimmed, page, wrapContextWithRateLimit(ctx, source.rateLimitMs))
      )
      return { pages: [resultPage], errors: [] }
    }

    const targets = listComicSourceSummaries(pluginSources, customSources)
      .filter((summary) => summary.supportsSearch)
      .map((summary) => resolveComicSourceById({ sourceId: summary.id, customSources, pluginSources }))
      .filter((adapter): adapter is NonNullable<typeof adapter> => Boolean(adapter && typeof adapter.search === 'function'))

    const settled = await Promise.allSettled(
      targets.map(async (source) => {
        const baseUrl = source.homepage || 'https://moonbeam.local'
        return this.withSourceContext(baseUrl, (ctx) =>
          source.search!(trimmed, page, wrapContextWithRateLimit(ctx, source.rateLimitMs))
        )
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

  async previewComicSeries(
    rawUrl: string,
    explicitSourceId?: string,
    options?: { authScopeId?: string }
  ): Promise<ComicSeriesPreview> {
    const normalizedUrl = assertValidComicUrl(rawUrl)
    const { authScopeId } = this.resolveUrlAuthBinding(normalizedUrl, options)
    return this.withSourceContext(normalizedUrl, async (ctx) => {
      const source = await resolveComicSource({
        url: normalizedUrl,
        explicitSourceId,
        customSources: this.customSourceStore.list(),
        pluginSources: this.deps.pluginManager.listEnabledComicSources(),
        ctx
      })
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
    }, undefined, authScopeId)
  }

  async fetchComicSourceThumbnail(sourceId: string, imageUrl: string): Promise<string | null> {
    let url: string
    try {
      url = assertValidComicUrl(imageUrl)
    } catch {
      return null
    }
    const cacheKey = `src:${sourceId}\0${url}`
    const cached = this.opdsThumbCache.get(cacheKey)
    if (cached) {
      this.opdsThumbCache.delete(cacheKey)
      this.opdsThumbCache.set(cacheKey, cached)
      return cached
    }
    const source = resolveComicSourceById({
      sourceId,
      customSources: this.customSourceStore.list(),
      pluginSources: this.deps.pluginManager.listEnabledComicSources()
    })
    const sourceOrigin = source?.homepage ? getOriginSafe(source.homepage) : undefined
    const targetOrigin = getOriginSafe(url)
    const authHeaders =
      sourceOrigin && targetOrigin && sourceOrigin === targetOrigin
        ? buildAuthHeaders(this.deps.authStore.getAuth(sourceId))
        : {}
    const headers: Record<string, string> = {
      ...(source?.headers ?? {}),
      ...authHeaders
    }
    if (!headers.Referer && !headers.referer && source?.homepage) {
      headers.Referer = source.homepage
    }
    try {
      const res = await fetchSafeHttpResponse({
        url,
        allowCustomHeaders: true,
        method: 'GET',
        headers,
        maxBytes: 2 * 1024 * 1024,
        resolveProxy: this.deps.resolveProxy,
        explicitLanOrigin: sourceOrigin,
        checkHostSafety: this.deps.checkHostSafety,
        createConnection: this.deps.createConnection
      })
      if (res.status < 200 || res.status >= 300 || res.bytes.length === 0) return null
      const detected = detectComicImage(res.bytes)
      if (!detected) return null
      const dataUrl = `data:${detected.mime};base64,${res.bytes.toString('base64')}`
      this.opdsThumbCache.set(cacheKey, dataUrl)
      if (this.opdsThumbCache.size > 80) {
        const oldest = this.opdsThumbCache.keys().next().value
        if (oldest !== undefined) this.opdsThumbCache.delete(oldest)
      }
      return dataUrl
    } catch {
      return null
    }
  }

  getAuthMeta(sourceId: string): ComicSourceAuthMeta {
    return this.deps.authStore.getAuthMeta(sourceId)
  }

  saveAuth(sourceId: string, values: Record<string, string>): ComicSourceAuthMeta {
    return this.deps.authStore.saveAuth(sourceId, values)
  }

  listOpdsLibraries(): OpdsLibraryRecord[] {
    return this.libraryStore.list().map((lib) => this.enrichOpdsLibrary(lib))
  }

  saveOpdsLibrary(input: OpdsLibraryInput): OpdsLibraryRecord {
    const lib = this.libraryStore.save({ id: input.id, name: input.name, catalogUrl: input.catalogUrl })
    if (input.auth && typeof input.auth === 'object') {
      this.deps.authStore.saveAuth(getOpdsLibraryAuthScopeId(lib.id), input.auth)
    }
    this.clearOpdsThumbnails(lib.id)
    return this.enrichOpdsLibrary(lib)
  }

  deleteOpdsLibrary(libraryId: string): void {
    const cleanId = typeof libraryId === 'string' ? libraryId.trim() : ''
    const scopeId = getOpdsLibraryAuthScopeId(cleanId)
    const keys = this.deps.authStore.getAuthMeta(scopeId).configuredKeys
    if (keys.length > 0) {
      this.deps.authStore.saveAuth(scopeId, Object.fromEntries(keys.map((key) => [key, ''])))
    }
    this.libraryStore.delete(cleanId)
    this.clearOpdsThumbnails(cleanId)
  }

  listSuwayomiServers(): SuwayomiServerRecord[] {
    return this.suwayomiStore.list().map((srv) => this.enrichSuwayomiServer(srv))
  }

  saveSuwayomiServer(input: SuwayomiServerInput): SuwayomiServerRecord {
    const existing = input.id ? this.suwayomiStore.get(input.id) : null
    const authMode = input.authMode ?? existing?.authMode ?? 'none'
    const srv = this.suwayomiStore.save({
      id: input.id,
      name: input.name,
      serverUrl: input.serverUrl,
      authMode,
      defaultLangs: input.defaultLangs
    })
    const clearing = Object.fromEntries(SUWAYOMI_AUTH_KEYS_BY_MODE[authMode].map((key) => [key, '']))
    this.deps.authStore.saveAuth(getSuwayomiServerAuthScopeId(srv.id), { ...(input.auth ?? {}), ...clearing, authMode })
    this.clearSuwayomiCaches(srv.id)
    return this.enrichSuwayomiServer(srv)
  }

  deleteSuwayomiServer(serverId: string): void {
    const cleanId = typeof serverId === 'string' ? serverId.trim() : ''
    const scopeId = getSuwayomiServerAuthScopeId(cleanId)
    const keys = this.deps.authStore.getAuthMeta(scopeId).configuredKeys
    if (keys.length > 0) {
      this.deps.authStore.saveAuth(scopeId, Object.fromEntries(keys.map((key) => [key, ''])))
    }
    this.suwayomiStore.delete(cleanId)
    this.clearSuwayomiCaches(cleanId)
  }

  async testSuwayomiServer(input: SuwayomiServerInput): Promise<SuwayomiTestResult> {
    const serverUrl = normalizeSuwayomiServerUrl(input.serverUrl)
    const auth = this.resolveSuwayomiAuth(input)
    const scopeId = input.id ? getSuwayomiServerAuthScopeId(input.id) : null
    const result = await this.withSourceContext(serverUrl, (ctx) =>
      testSuwayomiConnection(ctx, serverUrl, auth, (token) => {
        if (scopeId) this.deps.authStore.saveAuth(scopeId, { apiKey: token })
      })
    )
    return {
      ok: result.ok,
      version: result.version,
      ...(result.buildType ? { buildType: result.buildType } : {}),
      sourceCount: result.sourceCount
    }
  }

  async listSuwayomiServerSources(serverId: string, forceRefresh = false): Promise<SuwayomiSourceInfo[]> {
    return this.loadSuwayomiSources(this.requireSuwayomiServer(serverId), forceRefresh)
  }

  async browseSuwayomiServer(
    serverId: string,
    sourceId: string,
    tabId: 'popular' | 'latest',
    page = 1
  ): Promise<ComicDiscoveryPage | ComicDiscoverySearchResult> {
    const srv = this.requireSuwayomiServer(serverId)
    const sources = await this.loadSuwayomiSources(srv)
    if (isSuwayomiAggregateSelector(sourceId)) {
      const targets = resolveSuwayomiTargetSources(sources, sourceId, srv.defaultLangs)
      if (targets.length === 0) throw new Error('该服务器没有可用子源')
      return this.withSuwayomiContext(srv, (ctx, auth, onTokenRefreshed) =>
        browseSuwayomiSources(
          targets.map((src) => ({ sourceId: src.id, sourceName: formatSuwayomiSourceLabel(src), supportsLatest: src.supportsLatest })),
          (source, effectiveTab, sourcePage) =>
            browseSuwayomiSource(ctx, srv.serverUrl, auth, source, effectiveTab, sourcePage, onTokenRefreshed),
          tabId,
          page
        )
      )
    }
    const source = sources.find((src) => src.id === sourceId)
    if (!source) throw new Error('未找到该 Suwayomi 子源')
    return this.withSuwayomiContext(srv, (ctx, auth, onTokenRefreshed) =>
      browseSuwayomiSource(
        ctx,
        srv.serverUrl,
        auth,
        { sourceId: source.id, sourceName: formatSuwayomiSourceLabel(source) },
        tabId,
        page,
        onTokenRefreshed
      )
    )
  }

  async searchSuwayomiServer(
    serverId: string,
    query: string,
    sourceId?: string | null,
    page = 1
  ): Promise<ComicDiscoverySearchResult> {
    const srv = this.requireSuwayomiServer(serverId)
    const trimmed = typeof query === 'string' ? query.trim() : ''
    if (!trimmed) return { pages: [], errors: [] }
    const sources = await this.loadSuwayomiSources(srv)
    const targets = resolveSuwayomiTargetSources(sources, sourceId, srv.defaultLangs)
    const { batch, sourcePage, hasMoreBatches } = selectSuwayomiAggregateBatch(targets, page, AGGREGATE_SEARCH_BATCH)
    const result = await this.withSuwayomiContext(srv, (ctx, auth, onTokenRefreshed) =>
      searchSuwayomiSources(
        batch.map((src) => ({ sourceId: src.id, sourceName: formatSuwayomiSourceLabel(src) })),
        (source) => searchSuwayomiSource(ctx, srv.serverUrl, auth, source, trimmed, sourcePage, onTokenRefreshed)
      )
    )
    return finalizeAggregateResult(result, hasMoreBatches)
  }

  async fetchSuwayomiThumbnail(serverId: string, imageUrl: string): Promise<string | null> {
    const srv = this.suwayomiStore.get(serverId)
    if (!srv) return null
    let target: URL
    try {
      target = new URL(imageUrl, srv.serverUrl)
    } catch {
      return null
    }
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password ||
      target.origin !== new URL(srv.serverUrl).origin
    ) {
      return null
    }
    const cacheKey = `${srv.id}\0${target.toString()}`
    const cached = this.suwayomiThumbCache.get(cacheKey)
    if (cached) {
      this.suwayomiThumbCache.delete(cacheKey)
      this.suwayomiThumbCache.set(cacheKey, cached)
      return cached
    }
    const scopeId = getSuwayomiServerAuthScopeId(srv.id)
    const dataUrl = await this.withSuwayomiContext(srv, async (ctx, auth, onTokenRefreshed) => {
      const fetchOnce = (current: Record<string, string>) =>
        ctx.http.request({
          url: target.toString(),
          method: 'GET',
          headers: buildSuwayomiAuthHeaders(ctx, current),
          responseType: 'bytes'
        })
      let res = await fetchOnce(auth)
      if (res.status === 401 && auth.authMode === 'ui_login') {
        await suwayomiGraphqlRequest(ctx, srv.serverUrl, auth, 'query { aboutServer { version } }', {}, onTokenRefreshed)
        res = await fetchOnce(this.deps.authStore.getAuth(scopeId))
      }
      if (res.status < 200 || res.status >= 300 || !res.bodyBytes?.length) return null
      const bytes = Buffer.from(res.bodyBytes)
      const detected = detectComicImage(bytes)
      return detected ? `data:${detected.mime};base64,${bytes.toString('base64')}` : null
    })
    if (dataUrl) {
      this.suwayomiThumbCache.set(cacheKey, dataUrl)
      if (this.suwayomiThumbCache.size > SUWAYOMI_THUMB_CACHE_LIMIT) {
        const oldest = this.suwayomiThumbCache.keys().next().value
        if (oldest !== undefined) this.suwayomiThumbCache.delete(oldest)
      }
    }
    return dataUrl
  }

  private enrichSuwayomiServer(srv: StoredSuwayomiServer): SuwayomiServerRecord {
    const configuredAuthKeys = this.deps.authStore
      .getAuthMeta(getSuwayomiServerAuthScopeId(srv.id))
      .configuredKeys.filter((key) => key !== 'authMode')
    return { ...srv, configuredAuthKeys }
  }

  private requireSuwayomiServer(serverId: string): StoredSuwayomiServer {
    const srv = this.suwayomiStore.get(typeof serverId === 'string' ? serverId : '')
    if (!srv) throw new Error('Suwayomi 服务器不存在或已删除')
    return srv
  }

  private resolveSuwayomiAuth(input: {
    id?: string
    authMode?: SuwayomiAuthMode
    auth?: Record<string, string>
  }): Record<string, string> {
    const stored = input.id ? this.deps.authStore.getAuth(getSuwayomiServerAuthScopeId(input.id)) : {}
    const authMode: SuwayomiAuthMode =
      input.authMode ?? (input.id ? this.suwayomiStore.get(input.id)?.authMode : undefined) ?? 'none'
    const merged: Record<string, string> = { ...stored, ...(input.auth ?? {}), authMode }
    for (const key of SUWAYOMI_AUTH_KEYS_BY_MODE[authMode]) delete merged[key]
    return merged
  }

  private async loadSuwayomiSources(srv: StoredSuwayomiServer, forceRefresh = false): Promise<SuwayomiSourceInfo[]> {
    const cached = this.suwayomiSourcesCache.get(srv.id)
    if (!forceRefresh && cached && Date.now() - cached.at < SUWAYOMI_SOURCES_TTL_MS) return cached.sources
    const sources = await this.withSuwayomiContext(srv, (ctx, auth, onTokenRefreshed) =>
      fetchSuwayomiSources(ctx, srv.serverUrl, auth, onTokenRefreshed)
    )
    this.suwayomiSourcesCache.set(srv.id, { at: Date.now(), sources })
    return sources
  }

  private async withSuwayomiContext<T>(
    srv: StoredSuwayomiServer,
    fn: (
      ctx: ComicSourceContext,
      auth: Record<string, string>,
      onTokenRefreshed: (token: string) => void
    ) => Promise<T>
  ): Promise<T> {
    const scopeId = getSuwayomiServerAuthScopeId(srv.id)
    const onTokenRefreshed = (token: string) => this.deps.authStore.saveAuth(scopeId, { apiKey: token })
    return this.withSourceContext(
      srv.serverUrl,
      (ctx) => fn(ctx, this.deps.authStore.getAuth(scopeId), onTokenRefreshed),
      undefined,
      scopeId
    )
  }

  private clearSuwayomiCaches(serverId: string): void {
    this.suwayomiSourcesCache.delete(serverId)
    for (const key of Array.from(this.suwayomiThumbCache.keys())) {
      if (key.startsWith(`${serverId}\0`)) this.suwayomiThumbCache.delete(key)
    }
  }

  async browseOpdsCatalog(libraryId: string, feedUrl?: string): Promise<OpdsCatalogFeed> {
    const lib = this.requireOpdsLibrary(libraryId)
    const targetUrl = normalizeOpdsCatalogUrl(feedUrl || lib.catalogUrl)
    const libraryOrigin = getOriginSafe(lib.catalogUrl)
    const headers = this.opdsRequestHeaders(lib.id, lib.catalogUrl, targetUrl)
    const res = await this.fetchOpdsText(targetUrl, headers, libraryOrigin)
    const { feed, openSearchDescUrl } = parseOpdsCatalogFeed(nodeSitePlatform.parseXml(res.text), res.url || targetUrl)
    if (openSearchDescUrl && !feed.searchTemplate) {
      try {
        const osRes = await this.fetchOpdsText(
          openSearchDescUrl,
          this.opdsRequestHeaders(lib.id, lib.catalogUrl, openSearchDescUrl),
          libraryOrigin
        )
        feed.searchTemplate = parseOpenSearchTemplate(nodeSitePlatform.parseXml(osRes.text), osRes.url || openSearchDescUrl)
      } catch {
        feed.searchTemplate = undefined
      }
    }
    return feed
  }

  async fetchOpdsThumbnail(libraryId: string, thumbnailUrl: string): Promise<string | null> {
    const lib = this.libraryStore.get(libraryId)
    if (!lib) return null
    let url: string
    try {
      url = normalizeOpdsCatalogUrl(thumbnailUrl)
    } catch {
      return null
    }
    const cacheKey = `${lib.id}\0${url}`
    const cached = this.opdsThumbCache.get(cacheKey)
    if (cached) {
      this.opdsThumbCache.delete(cacheKey)
      this.opdsThumbCache.set(cacheKey, cached)
      return cached
    }
    const libraryOrigin = getOriginSafe(lib.catalogUrl)
    try {
      const res = await fetchSafeHttpResponse({
        url,
        allowCustomHeaders: true,
        method: 'GET',
        headers: this.opdsRequestHeaders(lib.id, lib.catalogUrl, url),
        maxBytes: 2 * 1024 * 1024,
        resolveProxy: this.deps.resolveProxy,
        explicitLanOrigin: libraryOrigin,
        checkHostSafety: this.deps.checkHostSafety,
        createConnection: this.deps.createConnection
      })
      if (res.status < 200 || res.status >= 300 || res.bytes.length === 0) return null
      const detected = detectComicImage(res.bytes)
      if (!detected) return null
      const dataUrl = `data:${detected.mime};base64,${res.bytes.toString('base64')}`
      this.opdsThumbCache.set(cacheKey, dataUrl)
      if (this.opdsThumbCache.size > 80) {
        const oldest = this.opdsThumbCache.keys().next().value
        if (oldest !== undefined) this.opdsThumbCache.delete(oldest)
      }
      return dataUrl
    } catch {
      return null
    }
  }

  private enrichOpdsLibrary(lib: { id: string; name: string; catalogUrl: string; createdAt: number; updatedAt: number }): OpdsLibraryRecord {
    return {
      ...lib,
      configuredAuthKeys: this.deps.authStore.getAuthMeta(getOpdsLibraryAuthScopeId(lib.id)).configuredKeys
    }
  }

  private requireOpdsLibrary(libraryId: string) {
    const lib = this.libraryStore.get(libraryId)
    if (!lib) throw new Error('书库不存在或已删除')
    return lib
  }

  private clearOpdsThumbnails(libraryId: string): void {
    for (const key of Array.from(this.opdsThumbCache.keys())) {
      if (key.startsWith(`${libraryId}\0`)) this.opdsThumbCache.delete(key)
    }
  }

  private opdsRequestHeaders(libraryId: string, catalogUrl: string, targetUrl: string): Record<string, string> {
    const sameOrigin = getOriginSafe(targetUrl) === getOriginSafe(catalogUrl)
    const authHeaders = sameOrigin ? buildAuthHeaders(this.deps.authStore.getAuth(getOpdsLibraryAuthScopeId(libraryId))) : {}
    return { Accept: 'application/atom+xml, application/xml, text/xml, */*;q=0.8', ...authHeaders }
  }

  private async fetchOpdsText(
    url: string,
    headers: Record<string, string>,
    libraryOrigin: string | undefined
  ): Promise<{ text: string; url: string }> {
    const res = await fetchSafeHttpResponse({
      url,
      allowCustomHeaders: true,
      method: 'GET',
      headers,
      maxBytes: MAX_COMIC_TEXT_BYTES,
      resolveProxy: this.deps.resolveProxy,
      explicitLanOrigin: libraryOrigin,
      checkHostSafety: this.deps.checkHostSafety,
      createConnection: this.deps.createConnection
    })
    const text = res.bytes.toString('utf8')
    const challenge = detectChallengeResponse(res.status, res.headers, text)
    if (challenge) throw challenge
    if (res.status === 401 || res.status === 403) {
      throw new ComicSourceError(
        'ERR_AUTH_REQUIRED',
        `书库需要认证或账号凭据无效（HTTP ${res.status}），请点击「编辑」检查用户名/密码或 X-API-Key`,
        { status: res.status, url: res.url }
      )
    }
    if (res.status >= 400) {
      throw new ComicSourceError('ERR_HTTP', `书库请求失败（HTTP ${res.status}）`, { status: res.status, url: res.url })
    }
    return { text, url: res.url || url }
  }

  private trackInflight<T>(docId: string, promise: Promise<T>): Promise<T> {
    let set = this.inflightByDoc.get(docId)
    if (!set) {
      set = new Set()
      this.inflightByDoc.set(docId, set)
    }
    set.add(promise)
    const cleanup = () => {
      set?.delete(promise)
      if (set && set.size === 0) this.inflightByDoc.delete(docId)
    }
    promise.then(cleanup, cleanup)
    return promise
  }

  private async withManifestLock<T>(docId: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.manifestLocks.get(docId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => current)
    this.manifestLocks.set(docId, tail)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.manifestLocks.get(docId) === tail) {
        this.manifestLocks.delete(docId)
      }
    }
  }

  private loadRemoteComic(docId: string): {
    doc: NonNullable<ReturnType<LibraryDatabase['getDocument']>>
    manifest: ComicManifest
  } {
    const doc = this.deps.db.getDocument(docId)
    if (!doc || doc.format !== 'comic') {
      throw new Error('漫画不存在')
    }
    const manifest = this.deps.comicCache.get(
      doc.id,
      doc.filePath,
      this.deps.paths.rootDir,
      this.deps.paths.filesDir
    )
    return { doc, manifest }
  }

  private createHttpClient(explicitLanOrigin?: string, signal?: AbortSignal): ComicHttpClient {
    return {
      request: async (req) => {
        const res = await fetchSafeHttpResponse({
          url: req.url,
          allowCustomHeaders: true,
          method: req.method,
          body: req.body,
          headers: req.headers,
          etag: req.etag,
          maxBytes: req.responseType === 'bytes' ? MAX_COMIC_PAGE_BYTES : MAX_COMIC_TEXT_BYTES,
          signal: req.signal ?? signal,
          resolveProxy: this.deps.resolveProxy,
          explicitLanOrigin,
          checkHostSafety: this.deps.checkHostSafety,
          createConnection: this.deps.createConnection
        })
        return {
          status: res.status,
          url: res.url,
          headers: res.headers,
          ...(req.responseType === 'bytes'
            ? { bodyBytes: new Uint8Array(res.bytes) }
            : { bodyText: res.bytes.toString('utf8') }),
          ...(res.notModified ? { notModified: true } : {})
        }
      }
    }
  }

  private async withSourceContext<T>(
    sourceUrl: string,
    fn: (ctx: ComicSourceContext) => Promise<T>,
    signal?: AbortSignal,
    authScopeId?: string
  ): Promise<T> {
    const explicitLanOrigin = getOriginSafe(sourceUrl)
    const hostSafety = this.deps.checkHostSafety ?? checkSiteHostSafety
    const browserFactory = this.deps.createBrowser ?? createElectronSiteBrowser
    let browser: IsolatedSiteBrowser | null = null
    const renderPage: SiteRenderFn = async (req) => {
      if (!req || typeof req.url !== 'string' || typeof req.scopeOrigin !== 'string') {
        throw new ComicSourceError('ERR_OUT_OF_SCOPE', 'renderPage 目标地址无效')
      }
      let targetUrl: URL
      let scopeUrl: URL
      try {
        targetUrl = new URL(req.url)
        scopeUrl = new URL(req.scopeOrigin)
      } catch {
        throw new ComicSourceError('ERR_OUT_OF_SCOPE', 'renderPage 目标地址无效', {
          url: req.url
        })
      }
      if (
        (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') ||
        (scopeUrl.protocol !== 'http:' && scopeUrl.protocol !== 'https:') ||
        targetUrl.username ||
        targetUrl.password ||
        scopeUrl.username ||
        scopeUrl.password
      ) {
        throw new ComicSourceError(
          'ERR_OUT_OF_SCOPE',
          'renderPage 仅支持 HTTP/HTTPS 且不允许嵌入凭据',
          { url: req.url }
        )
      }
      const [targetSafe, scopeSafe] = await Promise.all([
        hostSafety(targetUrl, this.deps.resolveProxy, signal, explicitLanOrigin),
        hostSafety(scopeUrl, this.deps.resolveProxy, signal, explicitLanOrigin)
      ])
      if (!targetSafe || !scopeSafe) {
        throw new ComicSourceError('ERR_OUT_OF_SCOPE', 'renderPage 目标地址不在允许访问范围内', {
          url: req.url
        })
      }
      if (!browser) {
        browser = browserFactory(this.deps.resolveProxy, signal)
      }
      return browser.render(req)
    }
    const ctx = createComicSourceContext({
      platform: nodeSitePlatform,
      http: this.createHttpClient(explicitLanOrigin, signal),
      getAuth: (sourceId) =>
        authScopeId
          ? this.deps.authStore.getAuth(authScopeId)
          : sourceId
            ? this.deps.authStore.getAuth(sourceId)
            : {},
      ...(authScopeId
        ? { onAuthTokenRefreshed: (token: string) => this.deps.authStore.saveAuth(authScopeId, { apiKey: token }) }
        : {}),
      renderPage,
      signal
    })
    try {
      return await fn(ctx)
    } finally {
      if (browser) {
        await (browser as IsolatedSiteBrowser).dispose().catch(() => {})
      }
    }
  }

  private buildAssetHeaders(
    targetUrl: string,
    manifest: ComicManifest,
    pageHeaders?: Record<string, string>
  ): Record<string, string> {
    const sourceUrl = manifest.sourceMeta?.sourceUrl
    const effectiveAuthId = manifest.sourceMeta?.authScopeId || manifest.sourceMeta?.sourcePluginId
    const sourceOrigin = getOriginSafe(sourceUrl)
    const targetOrigin = getOriginSafe(targetUrl)
    const sameOrigin = Boolean(sourceOrigin && targetOrigin && sourceOrigin === targetOrigin)

    const merged: Record<string, string> = {}
    if (manifest.sourceMeta?.headers) {
      for (const [k, v] of Object.entries(manifest.sourceMeta.headers)) {
        const lower = k.toLowerCase()
        if (!sameOrigin && CROSS_ORIGIN_STRIPPED_HEADERS.includes(lower)) continue
        merged[k] = v
      }
    }
    if (sameOrigin && effectiveAuthId) {
      const authHeaders = buildAuthHeaders(this.deps.authStore.getAuth(effectiveAuthId))
      for (const [k, v] of Object.entries(authHeaders)) {
        merged[k] = v
      }
    }
    if (pageHeaders) {
      for (const [k, v] of Object.entries(pageHeaders)) {
        const lower = k.toLowerCase()
        if (!sameOrigin && CROSS_ORIGIN_STRIPPED_HEADERS.includes(lower)) continue
        merged[k] = v
      }
    }
    return merged
  }

  private async fetchRemoteCoverBestEffort(
    coverUrl: string | undefined,
    manifest: ComicManifest,
    fallbackReferer?: string
  ): Promise<Buffer | null> {
    if (!coverUrl) return null
    try {
      const sourceOrigin = getOriginSafe(manifest.sourceMeta?.sourceUrl)
      const headers = this.buildAssetHeaders(coverUrl, manifest)
      if (!headers.Referer && !headers.referer && fallbackReferer) {
        headers.Referer = fallbackReferer
      }
      const res = await fetchSafeHttpResponse({
        url: coverUrl,
        allowCustomHeaders: true,
        method: 'GET',
        headers,
        maxBytes: MAX_COVER_DOWNLOAD_BYTES,
        resolveProxy: this.deps.resolveProxy,
        explicitLanOrigin: sourceOrigin,
        checkHostSafety: this.deps.checkHostSafety,
        createConnection: this.deps.createConnection
      })
      if (res.status < 200 || res.status >= 300 || res.bytes.length === 0) return null
      if (!detectComicImage(res.bytes)) return null
      return res.bytes
    } catch {
      return null
    }
  }

  private async resolveImportCoverBytes(
    manifest: ComicManifest,
    sourceHomepage: string | undefined,
    options?: ComicImportUrlOptions
  ): Promise<Buffer | null> {
    const candidates: string[] = []
    for (const raw of [manifest.sourceMeta?.coverUrl, options?.coverUrl]) {
      if (typeof raw !== 'string') continue
      const trimmed = raw.trim()
      if (!trimmed || candidates.includes(trimmed)) continue
      try {
        candidates.push(assertValidComicUrl(trimmed))
      } catch {
        // ignore invalid candidate URL
      }
    }
    for (const url of candidates) {
      const bytes = await this.fetchRemoteCoverBestEffort(url, manifest, sourceHomepage)
      if (bytes) return bytes
    }
    return decodeCoverDataUrl(options?.coverDataUrl)
  }

  private resolveUrlAuthBinding(
    normalizedUrl: string,
    options?: ComicImportUrlOptions
  ): { authScopeId?: string; opdsLibraryId?: string; suwayomiServerId?: string } {
    const explicitScope = options?.authScopeId?.trim() || undefined
    if (explicitScope) {
      const opdsLibraryId = options?.opdsLibraryId?.trim() || undefined
      const suwayomiServerId = options?.suwayomiServerId?.trim() || undefined
      return {
        authScopeId: explicitScope,
        ...(opdsLibraryId ? { opdsLibraryId } : {}),
        ...(suwayomiServerId ? { suwayomiServerId } : {})
      }
    }
    const server = this.suwayomiStore.findByUrl(normalizedUrl)
    if (server) return { authScopeId: getSuwayomiServerAuthScopeId(server.id), suwayomiServerId: server.id }
    const origin = getOriginSafe(normalizedUrl)
    const library = this.libraryStore.list().find((lib) => getOriginSafe(lib.catalogUrl) === origin)
    if (library) return { authScopeId: getOpdsLibraryAuthScopeId(library.id), opdsLibraryId: library.id }
    return {}
  }

  async importComicUrl(
    rawUrl: string,
    explicitSourceId?: string,
    options?: ComicImportUrlOptions
  ): Promise<ComicImportUrlResult> {
    const normalizedUrl = assertValidComicUrl(rawUrl)
    const { authScopeId, opdsLibraryId, suwayomiServerId } = this.resolveUrlAuthBinding(normalizedUrl, options)
    return this.withSourceContext(normalizedUrl, async (ctx) => {
      const pluginSources = this.deps.pluginManager.listEnabledComicSources()
      const customSources = this.customSourceStore.list()
      const source = await resolveComicSource({
        url: normalizedUrl,
        explicitSourceId,
        customSources,
        pluginSources,
        ctx
      })

      const fileHash = crypto
        .createHash('sha256')
        .update(`comic-site-v1:${source.id}:${normalizedUrl}`)
        .digest('hex')

      const existing = this.deps.db.findDocumentByHash(fileHash)
      const limitedCtx = wrapContextWithRateLimit(ctx, source.rateLimitMs)
      if (existing) {
        this.deps.db.touchDocument(existing.id)
        let doc = this.deps.db.getDocument(existing.id) ?? existing
        let manifest: ComicManifest
        try {
          manifest = this.deps.comicCache.get(
            doc.id,
            doc.filePath,
            this.deps.paths.rootDir,
            this.deps.paths.filesDir
          )
          if (
            (options !== undefined || authScopeId) &&
            manifest.sourceMeta &&
            (manifest.sourceMeta.authScopeId !== authScopeId ||
              manifest.sourceMeta.opdsLibraryId !== opdsLibraryId ||
              manifest.sourceMeta.suwayomiServerId !== suwayomiServerId)
          ) {
            const nextSourceMeta = { ...manifest.sourceMeta, authScopeId, opdsLibraryId, suwayomiServerId }
            if (!authScopeId) delete nextSourceMeta.authScopeId
            if (!opdsLibraryId) delete nextSourceMeta.opdsLibraryId
            if (!suwayomiServerId) delete nextSourceMeta.suwayomiServerId
            manifest = { ...manifest, sourceMeta: nextSourceMeta }
            writeManifestAtomic(path.join(this.deps.paths.filesDir, `${doc.id}-assets`), manifest)
            this.deps.comicCache.invalidate(doc.id)
          }
        } catch {
          const series = await source.fetchSeries(normalizedUrl, limitedCtx)
          manifest = buildRemoteComicManifest({
            sourceUrl: normalizedUrl,
            sourceId: source.id,
            series,
            defaultDirection: source.defaultDirection,
            rateLimitMs: source.rateLimitMs,
            authScopeId,
            opdsLibraryId,
            suwayomiServerId
          })
          const assetsDir = path.join(this.deps.paths.filesDir, `${doc.id}-assets`)
          writeManifestAtomic(assetsDir, manifest)
          this.deps.comicCache.invalidate(doc.id)
        }
        if (!doc.coverId) {
          const coverBytes = await this.resolveImportCoverBytes(manifest, source.homepage, options)
          saveBestEffortCover(this.deps.db, doc.id, coverBytes)
          doc = this.deps.db.getDocument(existing.id) ?? doc
        }
        return { doc, manifest, sourceName: source.name }
      }

      const fetchedSeries = await source.fetchSeries(normalizedUrl, limitedCtx)
      let fallbackCoverUrl: string | undefined
      if (!fetchedSeries.coverUrl && options?.coverUrl) {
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

      const coverBytes = await this.resolveImportCoverBytes(manifest, source.homepage, options)
      const docId = crypto.randomUUID()
      const assetsDir = path.join(this.deps.paths.filesDir, `${docId}-assets`)
      const relPath = path.join('files', `${docId}-assets`, 'comic.json')

      let inserted = false
      try {
        writeManifestAtomic(assetsDir, manifest)
        const title = series.title.trim() || '未命名漫画'
        this.deps.db.insertDocument({
          id: docId,
          title,
          format: 'comic',
          filePath: relPath,
          fileHash
        })
        inserted = true
        saveBestEffortCover(this.deps.db, docId, coverBytes)
        this.deps.comicCache.invalidate(docId)
        const doc = this.deps.db.getDocument(docId)
        if (!doc) throw new Error('写入漫画记录失败')
        this.deps.comicCache.get(
          doc.id,
          doc.filePath,
          this.deps.paths.rootDir,
          this.deps.paths.filesDir
        )
        return { doc, manifest, sourceName: source.name }
      } catch (error) {
        if (inserted) {
          try {
            this.deps.db.deleteDocument(docId)
          } catch {
            // ignore rollback cleanup errors
          }
        }
        fs.rmSync(assetsDir, { recursive: true, force: true })
        this.deps.comicCache.invalidate(docId)
        throw error
      }
    }, undefined, authScopeId)
  }

  async syncComicSource(docId: string): Promise<ComicSyncResult> {
    const { doc, manifest } = this.loadRemoteComic(docId)
    if (manifest.sourceKind !== 'site' || !manifest.sourceMeta?.sourceUrl) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', '该漫画不是在线图源漫画，无法同步更新')
    }
    const sourceUrl = manifest.sourceMeta.sourceUrl
    const sourcePluginId = manifest.sourceMeta.sourcePluginId

    const { series, source } = await this.withSourceContext(sourceUrl, async (ctx) => {
      const pluginSources = this.deps.pluginManager.listEnabledComicSources()
      const customSources = this.customSourceStore.list()
      const source = await resolveComicSource({
        url: sourceUrl,
        explicitSourceId: sourcePluginId,
        customSources,
        pluginSources,
        ctx
      })
      const series = await source.fetchSeries(
        sourceUrl,
        wrapContextWithRateLimit(ctx, source.rateLimitMs),
        { etag: manifest.sourceMeta?.etag }
      )
      return { series, source }
    }, undefined, manifest.sourceMeta?.authScopeId)

    const { merged, addedChapters } = await this.withManifestLock(docId, () => {
      const latest = this.loadRemoteComic(docId).manifest
      const res = mergeSyncedComicManifest(latest, series, Date.now(), {
        defaultDirection: source.defaultDirection,
        rateLimitMs: source.rateLimitMs
      })
      const assetsDir = path.join(this.deps.paths.filesDir, `${docId}-assets`)
      writeManifestAtomic(assetsDir, res.manifest)
      this.deps.comicCache.invalidate(docId)
      return { merged: res.manifest, addedChapters: res.addedChapters }
    })

    const nextTitle = series.title.trim()
    if (nextTitle && nextTitle !== doc.title) {
      this.deps.db.renameDocument(docId, nextTitle)
    }
    this.deps.db.touchDocument(docId)

    const freshDoc = this.deps.db.getDocument(docId)
    if (freshDoc && !freshDoc.coverId && merged.sourceMeta?.coverUrl) {
      const coverBytes = await this.fetchRemoteCoverBestEffort(merged.sourceMeta.coverUrl, merged)
      saveBestEffortCover(this.deps.db, docId, coverBytes)
    }

    return {
      docId,
      manifest: merged,
      addedChapters,
      totalChapters: merged.chapters.length
    }
  }

  ensureComicChapterPages(
    docId: string,
    chapterId: string,
    signal?: AbortSignal
  ): Promise<ComicChapterPagesResult> {
    const key = `${docId}\0${chapterId}`
    const existing = this.expandInflight.get(key)
    if (existing) return existing

    const work = this.trackInflight(
      docId,
      (async (): Promise<ComicChapterPagesResult> => {
        const { manifest } = this.loadRemoteComic(docId)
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
        const rawPages = await this.withSourceContext(
          sourceUrl,
          async (ctx) => {
            const pluginSources = this.deps.pluginManager.listEnabledComicSources()
            const customSources = this.customSourceStore.list()
            const source = await resolveComicSource({
              url: sourceUrl,
              explicitSourceId: sourcePluginId,
              customSources,
              pluginSources,
              ctx
            })
            return source.fetchChapterPages(chapter, sourceUrl, wrapContextWithRateLimit(ctx, source.rateLimitMs))
          },
          signal,
          manifest.sourceMeta?.authScopeId
        )

        const applied = await this.withManifestLock(docId, () => {
          const latest = this.loadRemoteComic(docId).manifest
          const latestChapter = latest.chapters.find((ch) => ch.id === chapterId)
          if (
            latestChapter &&
            latestChapter.pagesLoaded !== false &&
            latest.pages.some((p) => p.chapterId === chapterId)
          ) {
            return { manifest: latest, chapter: latestChapter, pageRemap: {} as Record<number, number> }
          }
          const res = applyChapterPagesToManifest(latest, chapterId, rawPages)
          const assetsDir = path.join(this.deps.paths.filesDir, `${docId}-assets`)
          writeManifestAtomic(assetsDir, res.manifest)
          this.deps.comicCache.invalidate(docId)

          if (Object.keys(res.pageRemap).length > 0) {
            this.deps.db.remapComicNotePages(docId, res.pageRemap)
          }

          const freshDoc = this.deps.db.getDocument(docId)
          if (freshDoc) {
            const totalPages = res.manifest.pages.length
            if (freshDoc.lastPdfPage > 0 && totalPages > 0) {
              const remapped = res.pageRemap[freshDoc.lastPdfPage]
              if (remapped !== undefined) {
                const nextPercent = Math.max(0, Math.min(100, Math.round((remapped / totalPages) * 100)))
                this.deps.db.updateScrollPos(docId, freshDoc.lastScrollPos, remapped, nextPercent)
              } else if (freshDoc.readingPercent !== null) {
                const clampedPage = Math.min(freshDoc.lastPdfPage, totalPages)
                const nextPercent = Math.max(0, Math.min(100, Math.round((clampedPage / totalPages) * 100)))
                this.deps.db.updateScrollPos(docId, freshDoc.lastScrollPos, freshDoc.lastPdfPage, nextPercent)
              }
            }
          }

          return res
        })

        const freshDoc = this.deps.db.getDocument(docId)
        if (freshDoc && !freshDoc.coverId && applied.manifest.pages.length > 0) {
          const coverTarget =
            applied.manifest.sourceMeta?.coverUrl ||
            (applied.manifest.pages[0].locator.kind === 'remote'
              ? applied.manifest.pages[0].locator.url
              : undefined)
          const coverBytes = await this.fetchRemoteCoverBestEffort(coverTarget, applied.manifest)
          saveBestEffortCover(this.deps.db, docId, coverBytes)
        }

        return applied
      })().finally(() => {
        this.expandInflight.delete(key)
      })
    )

    this.expandInflight.set(key, work)
    return work
  }

  async serveRemotePage(
    docId: string,
    pageNumber: number,
    signal?: AbortSignal
  ): Promise<{ bytes: Uint8Array; mime: string }> {
    if (!docId || !Number.isInteger(pageNumber) || pageNumber < 1) {
      throw new Error('无效的漫画页码')
    }

    const { manifest } = this.loadRemoteComic(docId)
    const page = manifest.pages.find((p) => p.index === pageNumber)
    if (!page || page.locator.kind !== 'remote') {
      throw new Error('远程漫画页面不存在')
    }

    const assetsDir = path.join(this.deps.paths.filesDir, `${docId}-assets`)
    const remoteDir = path.join(assetsDir, 'remote')

    if (page.locator.cachedFile) {
      const absCached = path.resolve(assetsDir, page.locator.cachedFile)
      if (isPathInsideDir(absCached, remoteDir)) {
        try {
          const cachedBytes = await fs.promises.readFile(absCached)
          const mime =
            page.locator.mime ||
            page.mime ||
            detectComicImage(cachedBytes)?.mime ||
            'image/jpeg'
          return { bytes: new Uint8Array(cachedBytes), mime }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
        }
      }
    }

    const remoteUrl = page.locator.url
    const pageHeaders = page.locator.headers
    const inflightKey = `${docId}\0${remoteUrl}`
    const existing = this.pageInflight.get(inflightKey)
    if (existing) return existing

    const work = this.trackInflight(
      docId,
      (async (): Promise<{ bytes: Uint8Array; mime: string }> => {
        signal?.throwIfAborted()

        const currentStats = computeRemoteComicStats(manifest)
        if (currentStats.cachedBytes >= MAX_COMIC_TOTAL_BYTES) {
          throw new Error('漫画缓存总体积超出安全上限（2GB）')
        }

        const sourceOrigin = getOriginSafe(manifest.sourceMeta?.sourceUrl)
        const headers = this.buildAssetHeaders(remoteUrl, manifest, pageHeaders)
        await this.getDocRateLimiter(docId, manifest)?.acquire(signal)

        const res = await fetchSafeHttpResponse({
          url: remoteUrl,
          allowCustomHeaders: true,
          method: 'GET',
          headers,
          maxBytes: MAX_COMIC_PAGE_BYTES,
          signal,
          resolveProxy: this.deps.resolveProxy,
          explicitLanOrigin: sourceOrigin,
          checkHostSafety: this.deps.checkHostSafety,
          createConnection: this.deps.createConnection
        })

        if (res.status < 200 || res.status >= 300) {
          throw new Error(`下载漫画页面失败（HTTP ${res.status}）`)
        }
        if (res.bytes.length === 0) {
          throw new Error('远程漫画图片为空')
        }
        if (res.bytes.length > MAX_COMIC_PAGE_BYTES) {
          throw new Error('单页图片体积超过限制（30MB）')
        }

        const detected = detectComicImage(res.bytes)
        if (!detected) {
          throw new Error('远程漫画页面不是受支持的图片格式')
        }

        signal?.throwIfAborted()
        if (!this.deps.db.getDocument(docId)) {
          throw new Error('漫画已删除')
        }

        const latestBeforeWrite = this.loadRemoteComic(docId).manifest
        const latestBytes = computeRemoteComicStats(latestBeforeWrite).cachedBytes
        if (latestBytes + res.bytes.length > MAX_COMIC_TOTAL_BYTES) {
          throw new Error('漫画缓存总体积超出安全上限（2GB）')
        }

        const urlHash = crypto.createHash('sha256').update(remoteUrl).digest('hex')
        const relCachedFile = `remote/${urlHash}${detected.ext}`
        const absDest = path.join(assetsDir, relCachedFile)

        await fs.promises.mkdir(remoteDir, { recursive: true })
        const tmpPath = `${absDest}.${crypto.randomUUID()}.tmp`
        let moved = false
        try {
          await fs.promises.writeFile(tmpPath, res.bytes)
          signal?.throwIfAborted()
          if (!this.deps.db.getDocument(docId)) {
            throw new Error('漫画已删除')
          }
          await fs.promises.rename(tmpPath, absDest)
          moved = true
        } finally {
          if (!moved) {
            await fs.promises.rm(tmpPath, { force: true }).catch(() => {})
          }
        }

        await this.withManifestLock(docId, async () => {
          if (!this.deps.db.getDocument(docId)) return
          const latest = this.loadRemoteComic(docId).manifest
          const lockedBytes = computeRemoteComicStats(latest).cachedBytes
          if (lockedBytes + res.bytes.length > MAX_COMIC_TOTAL_BYTES) {
            await fs.promises.unlink(absDest).catch(() => {})
            throw new Error('漫画缓存总体积超出安全上限（2GB）')
          }
          let changed = false
          const nextPages: ComicPage[] = latest.pages.map((p) => {
            if (p.locator.kind === 'remote' && p.locator.url === remoteUrl) {
              changed = true
              return {
                ...p,
                mime: detected.mime,
                locator: {
                  ...p.locator,
                  cachedFile: relCachedFile,
                  mime: detected.mime,
                  byteSize: res.bytes.length
                }
              }
            }
            return p
          })
          if (!changed) return
          const nextManifest = recomputeChapterCacheCounts({
            ...latest,
            pages: nextPages
          })
          writeManifestAtomic(assetsDir, nextManifest)
          this.deps.comicCache.invalidate(docId)
        })

        const freshDoc = this.deps.db.getDocument(docId)
        if (freshDoc && !freshDoc.coverId && pageNumber === 1) {
          saveBestEffortCover(this.deps.db, docId, res.bytes)
        }

        return { bytes: new Uint8Array(res.bytes), mime: detected.mime }
      })().finally(() => {
        this.pageInflight.delete(inflightKey)
      })
    )

    this.pageInflight.set(inflightKey, work)
    return work
  }

  downloadChapters(docId: string, chapterIds?: string[]): Promise<ComicCacheResult> {
    const active = this.activeDownloads.get(docId)
    if (active) return active.promise

    const controller = new AbortController()
    const promise = (async (): Promise<ComicCacheResult> => {
      const initial = this.loadRemoteComic(docId).manifest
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
      const emit = (ev: ComicCacheProgressEvent, force = false) => {
        const now = Date.now()
        if (force || now - lastEmit >= PROGRESS_THROTTLE_MS) {
          lastEmit = now
          this.deps.onProgress?.(ev)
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
            await this.ensureComicChapterPages(docId, ch.id, controller.signal)
          }
        }

        const expandedManifest = this.loadRemoteComic(docId).manifest
        const effectiveTargetIds = new Set(targetChapters.map((ch) => ch.id))
        const assetsDir = path.join(this.deps.paths.filesDir, `${docId}-assets`)
        const remoteDir = path.join(assetsDir, 'remote')

        const allTargetPages = expandedManifest.pages.filter(
          (p) => effectiveTargetIds.has(p.chapterId) && p.locator.kind === 'remote'
        )
        totalPages = allTargetPages.length

        const pendingPages: ComicPage[] = []
        for (const p of allTargetPages) {
          if (p.locator.kind === 'remote' && p.locator.cachedFile) {
            const absCached = path.resolve(assetsDir, p.locator.cachedFile)
            if (isPathInsideDir(absCached, remoteDir) && fs.existsSync(absCached)) {
              completedPages += 1
              continue
            }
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

          let cursor = 0
          const workerCount = Math.min(DOWNLOAD_CONCURRENCY, pendingPages.length)
          const workers = Array.from({ length: workerCount }, async () => {
            while (!controller.signal.aborted) {
              const idx = cursor++
              if (idx >= pendingPages.length) break
              const page = pendingPages[idx]
              try {
                await this.serveRemotePage(docId, page.index, controller.signal)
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
              }
            }
          })
          await Promise.all(workers)
        }

        const cancelled = controller.signal.aborted
        let latestManifest = expandedManifest
        try {
          latestManifest = this.loadRemoteComic(docId).manifest
        } catch {
          // doc might have been deleted during cancellation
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
            latestManifest = this.loadRemoteComic(docId).manifest
          } catch {
            // ignore if doc deleted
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
      this.activeDownloads.delete(docId)
    })

    this.activeDownloads.set(docId, { controller, promise })
    return promise
  }

  async cancelDownload(docId: string, maxDrainMs?: number): Promise<void> {
    this.docRateLimiters.delete(docId)
    const active = this.activeDownloads.get(docId)
    const waits: Promise<unknown>[] = []
    if (active) {
      active.controller.abort(new Error('已取消漫画下载'))
      waits.push(active.promise.catch(() => {}))
    }
    const inflightSet = this.inflightByDoc.get(docId)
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

  cancelAll(): void {
    for (const active of this.activeDownloads.values()) {
      active.controller.abort(new Error('应用正在退出'))
    }
  }

  async clearCache(docId: string): Promise<ComicCacheStats> {
    await this.cancelDownload(docId)
    return this.withManifestLock(docId, () => {
      const { manifest } = this.loadRemoteComic(docId)
      const assetsDir = path.join(this.deps.paths.filesDir, `${docId}-assets`)
      const remoteDir = path.join(assetsDir, 'remote')
      fs.rmSync(remoteDir, { recursive: true, force: true })

      if (manifest.sourceKind !== 'site') {
        return { docId, ...computeRemoteComicStats(manifest) }
      }

      const nextPages: ComicPage[] = manifest.pages.map((page) => {
        if (page.locator.kind !== 'remote') return page
        const { cachedFile: _cf, byteSize: _bs, ...restLocator } = page.locator
        return {
          ...page,
          locator: restLocator
        }
      })

      const nextManifest: ComicManifest = {
        ...manifest,
        chapters: manifest.chapters.map((ch) => ({
          ...ch,
          cached: false,
          cachedCount: 0
        })),
        pages: nextPages
      }

      writeManifestAtomic(assetsDir, nextManifest)
      this.deps.comicCache.invalidate(docId)
      return { docId, ...computeRemoteComicStats(nextManifest) }
    })
  }

  getCacheStats(docId: string): ComicCacheStats {
    const { manifest } = this.loadRemoteComic(docId)
    return {
      docId,
      ...computeRemoteComicStats(manifest)
    }
  }
}
