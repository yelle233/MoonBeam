import { DEFAULT_APPEARANCE } from '../shared/appearance'
import { DEFAULT_PROMPTS } from '../shared/defaultPrompts'
import { BUILTIN_MODEL_PROVIDERS } from '../shared/modelProviders'
import type {
  AppSettings,
  BanduApi,
  ComicCacheProgressEvent,
  ComicManifest,
  DocChunk,
  DocSite,
  DocumentRecord,
  ImportResult,
  LlmStreamEvent,
  PluginAiStreamEvent,
  ShelfGroup,
  SiteCacheResult,
  SiteDeleteSummary,
  SiteNavNode,
  SiteNeighbors,
  SitePage,
  SiteTocSummary,
  UpdateDownloadState
} from '../shared/types'
import {
  browseAndroidComicSource,
  cancelAndroidComicDownload,
  clearAndroidComicCache,
  deleteAndroidCustomComicSourceEntry,
  downloadAndroidComicChapters,
  ensureAndroidComicChapterPages,
  fetchAndroidComicSourceThumbnail,
  getAndroidComicCacheStats,
  getAndroidComicSourceAuthMeta,
  importAndroidComicUrl,
  importAndroidCustomComicSourcesFromJson,
  importAndroidCustomComicSourcesFromUrl,
  listAndroidComicSources,
  previewAndroidComicSeries,
  saveAndroidComicSourceAuth,
  saveAndroidCustomComicSourceEntry,
  searchAndroidComicSources,
  syncAndroidComicSource,
  toggleAndroidCustomComicSourceEntry
} from './comics/androidComicService'
import { listAndroidCustomComicSources } from './comics/androidCustomComicSourceStore'
import {
  browseAndroidSuwayomiServer,
  deleteAndroidSuwayomiServer,
  fetchAndroidSuwayomiThumbnail,
  listAndroidSuwayomiServerSources,
  listAndroidSuwayomiServers,
  saveAndroidSuwayomiServer,
  searchAndroidSuwayomiServer,
  testAndroidSuwayomiServer
} from './comics/androidSuwayomiService'
import {
  browseAndroidOpdsCatalog,
  deleteAndroidOpdsLibrary,
  fetchAndroidOpdsThumbnail,
  listAndroidOpdsLibraries,
  saveAndroidOpdsLibrary
} from './comics/androidOpdsService'
import {
  cancelAndroidSiteImport,
  cancelAndroidSiteSync,
  deleteAndroidSite,
  importAndroidSiteUrl,
  resyncAndroidSite
} from './sites/androidSiteTasks'

interface AndroidNativeBridge {
  invoke: (callId: string, method: string, argsJson: string) => void
  syncSystemBars?: (isDark: boolean, bgColor: string) => void
  showNativeToast?: (message: string) => void
  clearWebSelection?: () => void
}

declare global {
  interface Window {
    __MOONBEAM_ANDROID__?: AndroidNativeBridge
    __onMoonbeamNativeResponse?: (callId: string, ok: boolean, payloadJson: string) => void
    __onMoonbeamNativeEvent?: (channel: string, payloadJson: string) => void
    __onMoonbeamInsets?: (
      topPx: number,
      bottomPx: number,
      leftPx?: number,
      rightPx?: number,
      imePx?: number
    ) => void
    __MOONBEAM_HANDLE_BACK__?: () => boolean
  }
}

type PendingCall = {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

const pendingCalls = new Map<string, PendingCall>()
let callSeq = 0

const llmListeners = new Set<(ev: LlmStreamEvent) => void>()
const openDocListeners = new Set<(doc: DocumentRecord) => void>()
const updateStateListeners = new Set<(state: UpdateDownloadState) => void>()
const pluginAiStreamListeners = new Set<(ev: PluginAiStreamEvent) => void>()
const siteProgressListeners = new Set<(site: DocSite) => void>()
const comicCacheProgressListeners = new Set<(event: ComicCacheProgressEvent) => void>()

function emitSiteProgress(site: DocSite): void {
  for (const fn of siteProgressListeners) fn(site)
}

function emitComicCacheProgress(event: ComicCacheProgressEvent): void {
  for (const fn of comicCacheProgressListeners) fn(event)
}

interface MobileBackEntry {
  handler: () => boolean
  priority: number
  seq: number
}

const backHandlers: MobileBackEntry[] = []
let backHandlerSeq = 0

export function registerMobileBackHandler(handler: () => boolean, priority = 0): () => void {
  const entry: MobileBackEntry = { handler, priority, seq: ++backHandlerSeq }
  backHandlers.push(entry)
  return () => {
    const idx = backHandlers.lastIndexOf(entry)
    if (idx >= 0) backHandlers.splice(idx, 1)
  }
}

export function syncMobileSystemBars(isDark: boolean, bgColor: string): void {
  window.__MOONBEAM_ANDROID__?.syncSystemBars?.(isDark, bgColor)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', bgColor)
}

export interface MobileFontItem {
  name: string
  fileName: string
  url: string
  source: 'system' | 'custom'
}

export interface MobileFontInventory {
  fonts: MobileFontItem[]
  defaultSerifUrl: string | null
  defaultMonoUrl: string | null
}

export function listMobileFonts(): Promise<MobileFontInventory> {
  if (!isAndroidNativeEnv()) {
    return Promise.resolve({ fonts: [], defaultSerifUrl: null, defaultMonoUrl: null })
  }
  return invokeNative<MobileFontInventory>('font:list')
}

export function importMobileFont(): Promise<MobileFontItem | null> {
  if (!isAndroidNativeEnv()) return Promise.resolve(null)
  return invokeNative<MobileFontItem | null>('font:import')
}

export function isAndroidNativeEnv(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__MOONBEAM_ANDROID__)
}

export function resolveMobileAssetUrl(imagePath: string): string {
  if (!imagePath) return ''
  if (/^(?:https?:|data:|blob:)/i.test(imagePath)) return imagePath
  const cleaned = imagePath.replace(/^moonbeam-asset:\/\//i, '').replace(/^\/+/, '')
  if (isAndroidNativeEnv()) {
    return `https://appassets.androidplatform.net/moonbeam-asset/${cleaned}`
  }
  return `moonbeam-asset://${cleaned}`
}

function invokeNative<T>(method: string, args: unknown[] = []): Promise<T> {
  const bridge = window.__MOONBEAM_ANDROID__
  if (!bridge) {
    return Promise.reject(new Error(`Android native bridge unavailable for ${method}`))
  }
  const callId = `m-${++callSeq}-${Date.now()}`
  return new Promise<T>((resolve, reject) => {
    pendingCalls.set(callId, {
      resolve: resolve as (value: unknown) => void,
      reject
    })
    try {
      bridge.invoke(callId, method, JSON.stringify(args))
    } catch (err) {
      pendingCalls.delete(callId)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

function createDefaultBrowserSettings(): AppSettings {
  return {
    activeProviderId: 'openai',
    modelProviders: BUILTIN_MODEL_PROVIDERS.map((p) => ({
      ...p,
      hasApiKey: false,
      apiKeyPreview: '',
      builtin: true
    })),
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    fastModel: 'gpt-4o-mini',
    hasApiKey: false,
    apiKeyPreview: '',
    customModelPresets: [],
    theme: 'light',
    searchProvider: 'duckduckgo',
    hasSearchApiKey: false,
    searchApiKeyPreview: '',
    searxngUrl: 'http://localhost:8080',
    aiSearchBaseUrl: '',
    aiSearchModel: '',
    hasAiSearchApiKey: false,
    aiSearchApiKeyPreview: '',
    aiSearchExtraBody: '',
    ...DEFAULT_APPEARANCE,
    fontSize: 16.5,
    paperMarginX: 18,
    pdfFitWidth: true,
    customPrompts: { ...DEFAULT_PROMPTS },
    temperature: 0.35,
    maxTokens: null,
    closeBehavior: 'quit',
    pdfLayoutMode: 'scroll',
    flowLayoutMode: 'scroll',
    visionProviderId: '',
    visionModel: '',
    autoCheckUpdates: true,
    ignoredUpdateVersion: '',
    lastUpdateCheckAt: 0,
    pluginSafeMode: false,
    pluginRegistryUrl: 'https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json'
  }
}

/**
 * Exports a UTF-8 text file on mobile: prefers navigator.share when the file
 * can be handed to the system sheet, otherwise falls back to a blob download.
 */
export function setMobileCaptureMode(active: boolean): void {
  try {
    ;(window as unknown as { __MOONBEAM_ANDROID__?: { setCaptureMode?: (active: boolean) => void } })
      .__MOONBEAM_ANDROID__?.setCaptureMode?.(active)
  } catch {
    // browser preview: no-op
  }
}

export async function saveMobileTextFile(filename: string, content: string): Promise<void> {
  const safeName = filename.replace(/[\\/:*?"<>|]/g, '_') || 'export.txt'
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const nav = typeof navigator !== 'undefined' ? navigator : null
  if (nav && 'canShare' in nav && typeof File !== 'undefined') {
    try {
      const file = new File([blob], safeName, { type: 'text/plain' })
      const shareData = { files: [file], title: safeName }
      if ((nav as { canShare?: (d: unknown) => boolean }).canShare?.(shareData)) {
        await (nav as unknown as { share: (d: unknown) => Promise<void> }).share(shareData)
        return
      }
    } catch {
      // fall through to blob download
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = safeName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function dismissNativeTextSelection(): void {
  try {
    window.getSelection()?.removeAllRanges()
  } catch {
    // ignore selection cleanup error
  }
  try {
    const active = document.activeElement as HTMLElement | null
    if (active && typeof active.blur === 'function' && active.tagName !== 'BODY') {
      active.blur()
    }
  } catch {
    // ignore focus cleanup error
  }
  try {
    window.__MOONBEAM_ANDROID__?.clearWebSelection?.()
  } catch {
    // ignore ActionMode cleanup error
  }
}

export function installMobileApi(): void {
  window.__onMoonbeamNativeResponse = (callId, ok, payloadJson) => {
    const entry = pendingCalls.get(callId)
    if (!entry) return
    pendingCalls.delete(callId)
    try {
      const parsed = payloadJson ? JSON.parse(payloadJson) : undefined
      if (ok) {
        entry.resolve(parsed)
      } else {
        const msg =
          typeof parsed === 'string'
            ? parsed
            : typeof parsed?.message === 'string'
              ? parsed.message
              : '操作失败'
        const err = new Error(msg) as Error & { code?: string }
        if (parsed && typeof parsed === 'object' && typeof parsed.code === 'string' && parsed.code) {
          err.code = parsed.code
        }
        entry.reject(err)
      }
    } catch (err) {
      entry.reject(err instanceof Error ? err : new Error(String(err)))
    }
  }

  window.__onMoonbeamNativeEvent = (channel, payloadJson) => {
    try {
      const payload = payloadJson ? JSON.parse(payloadJson) : undefined
      if (channel === 'llm:stream-event' && payload) {
        for (const fn of llmListeners) fn(payload as LlmStreamEvent)
      } else if (channel === 'app:open-document' && payload) {
        for (const fn of openDocListeners) fn(payload as DocumentRecord)
      } else if (channel === 'app:update-state' && payload) {
        for (const fn of updateStateListeners) fn(payload as UpdateDownloadState)
      } else if (channel === 'site:progress' && payload) {
        emitSiteProgress(payload as DocSite)
      } else if (channel === 'comic:cache-progress' && payload) {
        emitComicCacheProgress(payload as ComicCacheProgressEvent)
      } else if (channel === 'plugin:ai-stream-event' && payload) {
        for (const fn of pluginAiStreamListeners) fn(payload as PluginAiStreamEvent)
      }
    } catch {
      // ignore malformed native event
    }
  }

  window.__onMoonbeamInsets = (topPx, bottomPx, leftPx = 0, rightPx = 0, imePx = 0) => {
    const root = document.documentElement
    const ime = Math.max(0, Math.round(imePx))
    root.style.setProperty('--android-safe-top', `${Math.max(0, Math.round(topPx))}px`)
    root.style.setProperty('--android-safe-bottom', `${Math.max(0, Math.round(bottomPx))}px`)
    root.style.setProperty('--android-safe-left', `${Math.max(0, Math.round(leftPx))}px`)
    root.style.setProperty('--android-safe-right', `${Math.max(0, Math.round(rightPx))}px`)
    root.style.setProperty('--android-ime-bottom', `${ime}px`)
    root.classList.toggle('ime-open', ime > 0)
    if (ime > 0) {
      window.requestAnimationFrame(() => {
        const active = document.activeElement
        if (
          active instanceof HTMLElement &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.isContentEditable)
        ) {
          active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      })
    }
  }

  window.__MOONBEAM_HANDLE_BACK__ = () => {
    const ordered = [...backHandlers].sort((a, b) => (b.priority - a.priority) || (b.seq - a.seq))
    for (const entry of ordered) {
      if (entry.handler()) return true
    }
    return false
  }

  if (typeof window.api !== 'undefined') return

  const nativeAvailable = isAndroidNativeEnv()

  const unsupportedDocSite = <T>(): Promise<T> =>
    Promise.reject(new Error('移动端暂不支持文档站功能'))
  const unsupportedComicOnline = <T>(): Promise<T> =>
    Promise.reject(new Error('当前环境暂不支持在线漫画图源'))

  const api: BanduApi = {
    onSiteProgress: (callback) => {
      siteProgressListeners.add(callback)
      return () => {
        siteProgressListeners.delete(callback)
      }
    },
    listDocSites: () =>
      nativeAvailable ? invokeNative<DocSite[]>('site:list') : Promise.resolve([]),
    listSitePages: (siteId) =>
      nativeAvailable ? invokeNative<SitePage[]>('site:pages', [siteId]) : Promise.resolve([]),
    resyncSite: (id) =>
      nativeAvailable ? resyncAndroidSite(id, invokeNative, emitSiteProgress) : unsupportedDocSite(),
    getSiteDeleteSummary: (id) =>
      nativeAvailable
        ? invokeNative<SiteDeleteSummary>('site:delete-summary', [id])
        : Promise.resolve({ pages: 0, notes: 0, sessions: 0 }),
    deleteSite: (id) =>
      nativeAvailable ? deleteAndroidSite(id, invokeNative) : unsupportedDocSite(),
    cancelSiteSync: (id) => {
      cancelAndroidSiteSync(id)
      return Promise.resolve()
    },
    listSiteNavTrail: (siteId, docId, fragment) =>
      nativeAvailable ? invokeNative<number[]>('site:nav-trail', [siteId, docId, fragment]) : Promise.resolve([]),
    listSiteNavChildren: (siteId, parent) =>
      nativeAvailable ? invokeNative<SiteNavNode[]>('site:nav-children', [siteId, parent]) : Promise.resolve([]),
    getSiteNeighbors: (id) =>
      nativeAvailable
        ? invokeNative<SiteNeighbors>('site:neighbors', [id])
        : Promise.resolve({ previous: null, next: null }),
    searchSiteChunks: (siteId, query, limit) =>
      nativeAvailable
        ? invokeNative<Array<DocChunk & { docTitle: string }>>('site:search', [siteId, query, limit ?? 6])
        : Promise.resolve([]),
    getSiteTocSummary: (siteId, query) =>
      nativeAvailable
        ? invokeNative<SiteTocSummary>('site:toc-summary', [siteId, query ?? null])
        : Promise.resolve({ topLevel: [], matchedPages: [] }),
    importSiteUrl: (url, requestId, onActivity) =>
      nativeAvailable
        ? importAndroidSiteUrl(url, requestId, onActivity, invokeNative, emitSiteProgress)
        : unsupportedDocSite(),
    cancelSiteImport: (requestId) => {
      cancelAndroidSiteImport(requestId)
      return Promise.resolve()
    },
    cacheSiteAssets: (siteId) =>
      nativeAvailable ? invokeNative<SiteCacheResult>('site:cache-assets', [siteId]) : unsupportedDocSite(),
    cancelSiteAssetCache: (siteId) =>
      nativeAvailable ? invokeNative<void>('site:cancel-cache', [siteId]) : Promise.resolve(),
    getDocument: (docId) =>
      nativeAvailable ? invokeNative<DocumentRecord | null>('doc:get', [docId]) : Promise.resolve(null),
    listDocuments: () =>
      nativeAvailable ? invokeNative('doc:list') : Promise.resolve([]),
    openFileDialog: () =>
      nativeAvailable
        ? invokeNative('doc:open-dialog')
        : Promise.resolve({ imported: [], skipped: [] }),
    importComicFolder: () =>
      nativeAvailable
        ? invokeNative<ImportResult>('doc:import-comic-folder')
        : Promise.resolve({ imported: [], skipped: [] }),
    importPaths: (paths) =>
      nativeAvailable
        ? invokeNative('doc:import-paths', [paths])
        : Promise.resolve({ imported: [], skipped: [] }),
    importSampleDocument: () =>
      invokeNative('doc:import-sample'),
    readDocumentBytes: async (docId) => {
      if (!nativeAvailable) return new Uint8Array()
      const resp = await fetch(
        `https://appassets.androidplatform.net/docfile/${encodeURIComponent(docId)}`
      )
      if (!resp.ok) {
        throw new Error(`无法读取本地文档 (${resp.status})`)
      }
      return new Uint8Array(await resp.arrayBuffer())
    },
    readComicManifest: (docId: string) =>
      nativeAvailable
        ? invokeNative<ComicManifest>('doc:read-comic-manifest', [docId])
        : Promise.resolve({ v: 1, sourceKind: 'folder', chapters: [], pages: [] }),
    listComicSources: () =>
      nativeAvailable ? listAndroidComicSources(invokeNative) : Promise.resolve([]),
    getComicSourceAuthMeta: (sourceId) =>
      nativeAvailable
        ? getAndroidComicSourceAuthMeta(sourceId, invokeNative)
        : Promise.resolve({ sourceId, configuredKeys: [] }),
    saveComicSourceAuth: (sourceId, values) =>
      nativeAvailable
        ? saveAndroidComicSourceAuth(sourceId, values, invokeNative)
        : unsupportedComicOnline(),
    importComicUrl: (url, sourceId, options) =>
      nativeAvailable
        ? importAndroidComicUrl(url, sourceId, invokeNative, options)
        : unsupportedComicOnline(),
    listOpdsLibraries: () =>
      nativeAvailable ? listAndroidOpdsLibraries(invokeNative) : Promise.resolve([]),
    saveOpdsLibrary: (input) =>
      nativeAvailable ? saveAndroidOpdsLibrary(input, invokeNative) : unsupportedComicOnline(),
    deleteOpdsLibrary: (libraryId) =>
      nativeAvailable ? deleteAndroidOpdsLibrary(libraryId, invokeNative) : unsupportedComicOnline(),
    browseOpdsCatalog: (libraryId, feedUrl) =>
      nativeAvailable ? browseAndroidOpdsCatalog(libraryId, feedUrl, invokeNative) : unsupportedComicOnline(),
    fetchOpdsThumbnail: (libraryId, thumbnailUrl) =>
      nativeAvailable ? fetchAndroidOpdsThumbnail(libraryId, thumbnailUrl, invokeNative) : Promise.resolve(null),
    listSuwayomiServers: () =>
      nativeAvailable ? listAndroidSuwayomiServers(invokeNative) : Promise.resolve([]),
    saveSuwayomiServer: (input) =>
      nativeAvailable ? saveAndroidSuwayomiServer(input, invokeNative) : unsupportedComicOnline(),
    deleteSuwayomiServer: (serverId) =>
      nativeAvailable ? deleteAndroidSuwayomiServer(serverId, invokeNative) : unsupportedComicOnline(),
    testSuwayomiServer: (input) =>
      nativeAvailable ? testAndroidSuwayomiServer(input, invokeNative) : unsupportedComicOnline(),
    listSuwayomiServerSources: (serverId, forceRefresh) =>
      nativeAvailable ? listAndroidSuwayomiServerSources(serverId, invokeNative, forceRefresh) : Promise.resolve([]),
    browseSuwayomiServer: (serverId, sourceId, tabId, page) =>
      nativeAvailable
        ? browseAndroidSuwayomiServer(serverId, sourceId, tabId, page ?? 1, invokeNative)
        : unsupportedComicOnline(),
    searchSuwayomiServer: (serverId, query, sourceId, page) =>
      nativeAvailable
        ? searchAndroidSuwayomiServer(serverId, query, sourceId, page ?? 1, invokeNative)
        : unsupportedComicOnline(),
    fetchSuwayomiThumbnail: (serverId, imageUrl) =>
      nativeAvailable ? fetchAndroidSuwayomiThumbnail(serverId, imageUrl, invokeNative) : Promise.resolve(null),
    listCustomComicSources: () => Promise.resolve(listAndroidCustomComicSources()),
    saveCustomComicSource: (input) => Promise.resolve(saveAndroidCustomComicSourceEntry(input)),
    toggleCustomComicSource: (sourceId, enabled) =>
      Promise.resolve(toggleAndroidCustomComicSourceEntry(sourceId, enabled)),
    deleteCustomComicSource: (sourceId) =>
      nativeAvailable
        ? deleteAndroidCustomComicSourceEntry(sourceId, invokeNative)
        : (deleteAndroidCustomComicSourceEntry(sourceId, invokeNative).catch(() => undefined)),
    importCustomComicSourcesFromUrl: (url) =>
      nativeAvailable ? importAndroidCustomComicSourcesFromUrl(url, invokeNative) : unsupportedComicOnline(),
    importCustomComicSourcesFromJson: (rawText) =>
      Promise.resolve(importAndroidCustomComicSourcesFromJson(rawText)),
    browseComicSource: (sourceId, tabId, page) =>
      nativeAvailable ? browseAndroidComicSource(sourceId, tabId, page, invokeNative) : unsupportedComicOnline(),
    searchComicSources: (query, sourceId, page) =>
      nativeAvailable ? searchAndroidComicSources(query, sourceId, page, invokeNative) : unsupportedComicOnline(),
    previewComicSeries: (url, sourceId, options) =>
      nativeAvailable ? previewAndroidComicSeries(url, sourceId, invokeNative, options) : unsupportedComicOnline(),
    fetchComicSourceThumbnail: (sourceId, imageUrl) =>
      nativeAvailable ? fetchAndroidComicSourceThumbnail(sourceId, imageUrl, invokeNative) : Promise.resolve(null),
    syncComicSource: (docId) =>
      nativeAvailable
        ? syncAndroidComicSource(docId, invokeNative)
        : unsupportedComicOnline(),
    ensureComicChapterPages: (docId, chapterId) =>
      nativeAvailable
        ? ensureAndroidComicChapterPages(docId, chapterId, invokeNative)
        : unsupportedComicOnline(),
    downloadComicChapters: (docId, chapterIds) =>
      nativeAvailable
        ? downloadAndroidComicChapters(docId, chapterIds, invokeNative, emitComicCacheProgress)
        : unsupportedComicOnline(),
    cancelComicDownload: (docId) =>
      nativeAvailable
        ? cancelAndroidComicDownload(docId, invokeNative)
        : Promise.resolve(),
    clearComicCache: (docId) =>
      nativeAvailable
        ? clearAndroidComicCache(docId, invokeNative)
        : Promise.resolve({ docId, totalPages: 0, loadedPages: 0, cachedPages: 0, cachedBytes: 0 }),
    getComicCacheStats: (docId) =>
      nativeAvailable
        ? getAndroidComicCacheStats(docId, invokeNative)
        : Promise.resolve({ docId, totalPages: 0, loadedPages: 0, cachedPages: 0, cachedBytes: 0 }),
    onComicCacheProgress: (callback) => {
      comicCacheProgressListeners.add(callback)
      return () => {
        comicCacheProgressListeners.delete(callback)
      }
    },
    readDocumentCover: (docId, coverId, owner = 'document') =>
      nativeAvailable
        ? invokeNative('doc:read-cover', [docId, coverId, owner])
        : Promise.resolve(null),
    chooseDocumentCover: (docId, owner = 'document') =>
      nativeAvailable
        ? invokeNative('doc:choose-cover', [docId, owner])
        : Promise.resolve(null),
    resetDocumentCover: (docId, owner = 'document') =>
      nativeAvailable ? invokeNative('doc:reset-cover', [docId, owner]) : Promise.resolve(),
    setDocumentFavorite: (docId, isFavorite, owner = 'document') =>
      nativeAvailable
        ? invokeNative('doc:set-favorite', [docId, isFavorite, owner])
        : Promise.resolve(),
    renameDocument: (docId, title, owner = 'document') =>
      nativeAvailable ? invokeNative('doc:rename', [docId, title, owner]) : Promise.resolve(title),
    markDocumentOpened: (docId) =>
      nativeAvailable
        ? invokeNative('doc:mark-opened', [docId])
        : Promise.resolve(Date.now()),
    recordReadingInterval: (docId, start, end) =>
      nativeAvailable
        ? invokeNative('reading:record-interval', [docId, start, end])
        : Promise.resolve(),
    listReadingDays: (month) =>
      nativeAvailable
        ? invokeNative('reading:list-days', [month])
        : Promise.resolve([]),
    getDocChunks: (docId) =>
      nativeAvailable
        ? invokeNative('doc:get-chunks', [docId])
        : Promise.resolve([]),
    saveDocChunks: (docId, chunks) =>
      nativeAvailable
        ? invokeNative('doc:save-chunks', [docId, chunks])
        : Promise.resolve(),
    searchDocChunks: (docId, query, limit) =>
      nativeAvailable
        ? invokeNative('doc:search-chunks', [docId, query, limit ?? 5])
        : Promise.resolve([]),
    getPdfIndexNextPage: (docId) =>
      nativeAvailable ? invokeNative('doc:pdf-index-next-page', [docId]) : Promise.resolve(1),
    appendPdfIndexBatch: (docId, firstPage, pages, totalPages) =>
      nativeAvailable
        ? invokeNative('doc:pdf-index-append', [docId, firstPage, pages, totalPages])
        : Promise.resolve(false),
    getPdfOutlineContext: (docId) =>
      nativeAvailable
        ? invokeNative('doc:pdf-outline-context', [docId])
        : Promise.resolve({ chunks: [], allowFullText: false }),
    updateScrollPos: (docId, scrollPos, pdfPage, readingPercent) =>
      nativeAvailable
        ? invokeNative('doc:update-scroll', [docId, scrollPos, pdfPage ?? null, readingPercent ?? null])
        : Promise.resolve(),
    updateOutline: (docId, outlineMd) =>
      nativeAvailable
        ? invokeNative('doc:update-outline', [docId, outlineMd])
        : Promise.resolve(),
    deleteDocument: async (docId) => {
      if (!nativeAvailable) return
      await cancelAndroidComicDownload(docId, invokeNative, 2000).catch(() => undefined)
      await invokeNative('doc:delete', [docId])
    },
    listShelfGroups: () =>
      nativeAvailable ? invokeNative<ShelfGroup[]>('shelf-group:list') : Promise.resolve([]),
    createShelfGroup: (name) => invokeNative<ShelfGroup>('shelf-group:create', [name]),
    renameShelfGroup: (groupId, name) => invokeNative<ShelfGroup>('shelf-group:rename', [groupId, name]),
    deleteShelfGroup: (groupId) => invokeNative<void>('shelf-group:delete', [groupId]),
    reorderShelfGroups: (groupIds) => invokeNative<ShelfGroup[]>('shelf-group:reorder', [groupIds]),
    setItemShelfGroups: (itemId, groupIds, owner = 'document') =>
      invokeNative<ShelfGroup[]>('shelf-group:set-item-groups', [itemId, groupIds, owner]),
    readShelfGroupCover: (groupId, coverId) =>
      nativeAvailable ? invokeNative<string | null>('shelf-group:read-cover', [groupId, coverId]) : Promise.resolve(null),
    chooseShelfGroupCover: (groupId) => invokeNative<string | null>('shelf-group:choose-cover', [groupId]),
    resetShelfGroupCover: (groupId) => invokeNative<void>('shelf-group:reset-cover', [groupId]),

    saveCapture: (dataUrl) => invokeNative('capture:save', [dataUrl]),
    capturePageRegion: (rect) => invokeNative('capture:page-region', [rect]),

    listNotes: (docId) =>
      nativeAvailable ? invokeNative('note:list', [docId]) : Promise.resolve([]),
    createNote: (input) => invokeNative('note:create', [input]),
    updateNote: (input) => invokeNative('note:update', [input]),
    deleteNote: (noteId) => invokeNative('note:delete', [noteId]),
    exportNotes: (docId) => invokeNative('note:export', [docId]),

    listChatSessions: (docId, owner = 'document') =>
      nativeAvailable ? invokeNative('chat:sessions', [docId, owner]) : Promise.resolve([]),
    // The shared BanduApi has no title parameter; the native side accepts null for the title.
    createChatSession: (docId, owner = 'document') => invokeNative('chat:create', [docId, null, owner]),
    setChatSessionArchived: (sessionId, archived) =>
      invokeNative('chat:archive', [sessionId, archived]),
    deleteChatSession: (sessionId) => invokeNative('chat:delete', [sessionId]),
    listChatMessages: (sessionId) =>
      nativeAvailable ? invokeNative('chat:list', [sessionId]) : Promise.resolve([]),
    startTutorChat: (req) => invokeNative('chat:start', [req]),

    platform: 'android',
    getSettings: () =>
      nativeAvailable
        ? invokeNative('settings:get')
        : Promise.resolve(createDefaultBrowserSettings()),
    saveSettings: (patch) => invokeNative('settings:save', [patch]),
    testLlmConnection: (override) => invokeNative('settings:test-llm', [override ?? {}]),
    fetchLlmModels: (override) => invokeNative('settings:fetch-llm-models', [override ?? {}]),
    getDataDir: () =>
      nativeAvailable ? invokeNative('settings:get-data-dir') : Promise.resolve(''),
    openDataDir: () => Promise.resolve(),
    getDataDirInfo: () =>
      (nativeAvailable ? invokeNative<string>('settings:get-data-dir') : Promise.resolve(''))
        .then((dir) => ({ currentDir: dir, defaultDir: dir, isCustom: false, isEnvOverride: false })),
    chooseDataDir: () => Promise.resolve(null),
    inspectDataDirTarget: () => Promise.resolve({ ok: false, error: '移动端暂不支持自定义数据目录' }),
    changeDataDir: () => Promise.resolve({ ok: false, error: '移动端暂不支持自定义数据目录' }),
    resetDataDir: () => Promise.resolve({ ok: false, error: '移动端暂不支持自定义数据目录' }),
    getAppVersion: () =>
      nativeAvailable ? invokeNative('app:get-version') : Promise.resolve('1.0.9'),
    checkForUpdates: (force?: boolean) =>
      nativeAvailable
        ? invokeNative('app:check-updates', [Boolean(force)])
        : Promise.resolve({ status: 'error' as const, currentVersion: '1.0.9', checkedAt: Date.now(), error: '当前环境不支持检查更新' }),
    getUpdateDownloadState: () =>
      nativeAvailable
        ? invokeNative<UpdateDownloadState>('app:get-update-state')
        : Promise.resolve({
            phase: 'idle' as const,
            downloadedBytes: 0,
            totalBytes: 0,
            bytesPerSecond: 0,
            percent: 0
          }),
    downloadUpdate: (asset, version) =>
      nativeAvailable
        ? invokeNative<UpdateDownloadState>('app:download-update', [asset, version ?? null])
        : Promise.resolve({
            phase: 'error' as const,
            downloadedBytes: 0,
            totalBytes: asset.size || 0,
            bytesPerSecond: 0,
            percent: 0,
            error: '当前环境不支持应用内下载更新',
            needsManualInstall: true
          }),
    cancelUpdateDownload: () =>
      nativeAvailable ? invokeNative('app:cancel-update-download') : Promise.resolve(),
    installDownloadedUpdate: () =>
      nativeAvailable
        ? invokeNative('app:install-update')
        : Promise.resolve({ ok: false, needsManualInstall: true, message: '当前环境不支持应用内安装' }),
    onUpdateStateChanged: (callback) => {
      updateStateListeners.add(callback)
      return () => {
        updateStateListeners.delete(callback)
      }
    },
    getContributors: () =>
      nativeAvailable ? invokeNative('app:get-contributors') : Promise.resolve([]),
    openExternal: (url) => {
      if (!nativeAvailable) return Promise.resolve()
      try {
        const parsed = new URL(url, window.location.href)
        if (parsed.hostname.toLowerCase() === 'appassets.androidplatform.net') return Promise.resolve()
        if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return Promise.resolve()
        return invokeNative('shell:open-external', [url])
      } catch {
        return Promise.resolve()
      }
    },
    toggleFullscreen: () => Promise.resolve(false),
    minimizeWindow: () => Promise.resolve(),
    toggleMaximizeWindow: () => Promise.resolve(false),
    closeWindow: () => Promise.resolve(),
    isWindowMaximized: () => Promise.resolve(false),
    getPathForFile: () => '',

    // Plugins
    listPlugins: () =>
      nativeAvailable ? invokeNative('plugin:list') : Promise.resolve([]),
    readPluginBundle: (pluginId) =>
      nativeAvailable ? invokeNative('plugin:read-bundle', [pluginId]) : Promise.resolve(null),
    readPluginCover: (pluginId, marketplace) =>
      nativeAvailable
        ? invokeNative<string | null>('plugin:read-cover', [pluginId, Boolean(marketplace)])
        : Promise.resolve(null),
    fetchPluginMarketplace: () =>
      nativeAvailable
        ? invokeNative('plugin:marketplace-index')
        : Promise.resolve({ entries: [], fromFallback: true, error: '当前环境不支持插件市场' }),
    installMarketplacePlugin: (entry) => invokeNative('plugin:install-marketplace', [entry]),
    installGithubPlugin: (repoInput) => invokeNative('plugin:install-github', [repoInput]),
    installLocalPluginDialog: () =>
      nativeAvailable ? invokeNative('plugin:install-local-dialog') : Promise.resolve(null),
    setPluginEnabled: (pluginId, enabled) =>
      invokeNative('plugin:set-enabled', [pluginId, enabled]),
    uninstallPlugin: (pluginId) => invokeNative('plugin:uninstall', [pluginId]),
    getPluginConfig: (pluginId) =>
      nativeAvailable ? invokeNative('plugin:get-config', [pluginId]) : Promise.resolve({}),
    savePluginConfig: (pluginId, data) => invokeNative('plugin:save-config', [pluginId, data]),
    pluginHttpFetch: (pluginId, url, init) =>
      invokeNative('plugin:http-fetch', [pluginId, url, init ?? null]),
    pluginAiComplete: (pluginId, prompt, options) =>
      invokeNative('plugin:ai-complete', [pluginId, prompt, options ?? null]),
    startPluginAiStream: (pluginId, requestId, prompt, options) =>
      nativeAvailable
        ? invokeNative('plugin:ai-stream-start', [pluginId, requestId, prompt, options ?? null])
        : Promise.resolve({ ok: false, error: '当前环境不支持插件 AI 流式调用' }),
    abortPluginAiStream: (requestId) =>
      nativeAvailable ? invokeNative('plugin:ai-stream-abort', [requestId]) : Promise.resolve(),
    onPluginAiStreamEvent: (callback) => {
      pluginAiStreamListeners.add(callback)
      return () => {
        pluginAiStreamListeners.delete(callback)
      }
    },
    checkPluginUpdates: (pluginId) =>
      nativeAvailable
        ? invokeNative('plugin:check-updates', [pluginId ?? null])
        : Promise.resolve({ checkedAt: Date.now(), items: {}, marketplaceFromFallback: true }),
    updatePlugin: (pluginId) => invokeNative('plugin:update', [pluginId]),

    startLlmStream: (req) => invokeNative('llm:stream-start', [req]),
    abortLlmStream: (requestId) => invokeNative('llm:stream-abort', [requestId]),
    onLlmEvent: (callback) => {
      llmListeners.add(callback)
      return () => {
        llmListeners.delete(callback)
      }
    },

    notifyRendererReady: () =>
      nativeAvailable ? invokeNative('app:renderer-ready') : Promise.resolve(),
    onOpenDocumentFromOS: (callback) => {
      openDocListeners.add(callback)
      return () => {
        openDocListeners.delete(callback)
      }
    },
    onFullscreenChanged: () => () => undefined,
    onMaximizeChanged: () => () => undefined,
    onTriggerImport: () => () => undefined,
    onOpenSettings: () => () => undefined
  }

  window.api = api
}
