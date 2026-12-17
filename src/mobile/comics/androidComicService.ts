import {
  applyChapterPagesToManifest,
  buildRemoteComicManifest,
  mergeSyncedComicManifest
} from '../../shared/comics/manifestMerge'
import {
  assertValidComicUrl,
  createComicRateLimiter,
  createComicSourceContext,
  listComicSourceSummaries,
  resolveComicSource,
  wrapContextWithRateLimit
} from '../../shared/comics/sourceRegistry'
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
  ComicImportUrlResult,
  ComicManifest,
  ComicPage,
  ComicSourceAuthMeta,
  ComicSourceSummary,
  ComicSyncResult,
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
    http,
    getAuth: (sourceId?: string) => {
      lastQueriedSourceId = !pinnedSourceId && sourceId ? sourceId : undefined
      return {}
    },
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

export async function listAndroidComicSources(
  invokeNative: NativeInvoke
): Promise<ComicSourceSummary[]> {
  const pluginSources = await listPluginSources(invokeNative)
  return listComicSourceSummaries(pluginSources)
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
  options?: { authScopeId?: string; opdsLibraryId?: string }
): Promise<ComicImportUrlResult> {
  const normalizedUrl = assertValidComicUrl(rawUrl)
  const authScopeId = options?.authScopeId?.trim() || undefined
  const opdsLibraryId = options?.opdsLibraryId?.trim() || undefined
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
    pluginSources,
    ctx
  })
  setPinnedSourceId(source.id)

  const fileHash = webSitePlatform.sha256Hex(`comic-site-v1:${source.id}:${normalizedUrl}`)
  const series = await source.fetchSeries(normalizedUrl, wrapContextWithRateLimit(ctx, source.rateLimitMs))
  const manifest = buildRemoteComicManifest({
    sourceUrl: normalizedUrl,
    sourceId: source.id,
    series,
    defaultDirection: source.defaultDirection,
    rateLimitMs: source.rateLimitMs,
    authScopeId,
    opdsLibraryId
  })

  const title = series.title.trim() || '未命名漫画'
  const saved = await invokeNative<NativeSaveRemoteComicResponse>('comic:save-remote-comic', [
    {
      title,
      fileHash,
      manifest,
      coverUrl: manifest.sourceMeta?.coverUrl ?? null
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
