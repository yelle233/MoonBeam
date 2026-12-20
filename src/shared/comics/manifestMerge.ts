import { guessComicMime, normalizeComicPath } from '../comicSort'
import { sha256Hex } from '../sites/platform'
import {
  COMIC_ARCHIVE_VERSION,
  type ComicChapter,
  type ComicManifest,
  type ComicPage,
  type ComicPageLocator,
  type ComicReadDirection
} from '../types'
import {
  ComicSourceError,
  MAX_COMIC_PAGES,
  type ComicChapterInput,
  type ComicRemotePageInput,
  type ComicSeriesPayload
} from './types'

function normalizeChapterTitleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ')
}

function makeDeterministicChapterId(
  sourceId: string,
  sourceUrl: string,
  ch: Pick<ComicChapterInput, 'remoteId' | 'sourceUrl' | 'pagesUrl' | 'remoteUrl' | 'title'>,
  usedIds: Set<string>
): string {
  const key = ch.remoteId?.trim()
    ? `rid:${ch.remoteId.trim()}`
    : ch.sourceUrl?.trim()
      ? `url:${ch.sourceUrl.trim()}`
      : ch.pagesUrl?.trim()
        ? `purl:${ch.pagesUrl.trim()}`
        : ch.remoteUrl?.trim()
          ? `rurl:${ch.remoteUrl.trim()}`
          : `title:${normalizeChapterTitleKey(ch.title)}`
  const base = `ch-${sha256Hex(`${sourceId}\0${sourceUrl}\0${key}`).slice(0, 12)}`
  let candidate = base
  let suffix = 2
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix++}`
  }
  usedIds.add(candidate)
  return candidate
}

function deriveSafePageName(raw: ComicRemotePageInput, offset: number): string {
  if (raw.name && raw.name.trim()) {
    const clean = normalizeComicPath(raw.name.trim()).split('/').pop()
    if (clean && clean !== '.' && clean !== '..') return clean
  }
  try {
    const pathname = new URL(raw.url).pathname
    const last = decodeURIComponent(pathname.split('/').pop() || '')
    if (last && last !== '.' && last !== '..') return last
  } catch {
    // ignore URL parse failures and fall back
  }
  return `page-${String(offset + 1).padStart(4, '0')}.jpg`
}

function derivePageMime(raw: ComicRemotePageInput, name: string): string {
  if (raw.mime && raw.mime.trim().toLowerCase().startsWith('image/')) {
    return raw.mime.trim().toLowerCase()
  }
  const byName = guessComicMime(name)
  if (byName) return byName
  try {
    const byPath = guessComicMime(new URL(raw.url).pathname)
    if (byPath) return byPath
  } catch {
    // ignore
  }
  return 'image/jpeg'
}

function toComicPages(
  chapterId: string,
  rawPages: ComicRemotePageInput[],
  startIndex: number,
  existingByUrl?: Map<string, ComicPage>
): ComicPage[] {
  return rawPages.map((raw, offset) => {
    const pageIndex = startIndex + offset
    const name = deriveSafePageName(raw, offset)
    const mime = derivePageMime(raw, name)
    const prev = existingByUrl?.get(raw.url)
    const prevLoc = prev?.locator.kind === 'remote' ? prev.locator : undefined

    const mergedHeaders = raw.headers && Object.keys(raw.headers).length > 0 ? { ...raw.headers } : undefined
    const cacheKey = raw.cacheKey || prevLoc?.cacheKey || sha256Hex(`${chapterId}\0${offset}\0${raw.url}`).slice(0, 16)

    const locator: ComicPageLocator = {
      kind: 'remote',
      url: raw.url,
      ...(mergedHeaders ? { headers: mergedHeaders } : {}),
      ...(prevLoc?.cachedFile ? { cachedFile: prevLoc.cachedFile } : {}),
      mime,
      ...(typeof prevLoc?.byteSize === 'number' ? { byteSize: prevLoc.byteSize } : {}),
      cacheKey
    }

    const width = raw.width ?? prev?.width
    const height = raw.height ?? prev?.height
    return {
      index: pageIndex,
      chapterId,
      name,
      mime,
      ...(width && height ? { width, height } : {}),
      locator
    }
  })
}

function countCachedPages(pages: ComicPage[]): number {
  let count = 0
  for (const page of pages) {
    if (page.locator.kind === 'remote') {
      if (page.locator.cachedFile) count += 1
    } else {
      count += 1
    }
  }
  return count
}

function groupPagesByChapter(pages: ComicPage[]): Map<string, ComicPage[]> {
  const map = new Map<string, ComicPage[]>()
  for (const page of pages) {
    let list = map.get(page.chapterId)
    if (!list) {
      list = []
      map.set(page.chapterId, list)
    }
    list.push(page)
  }
  return map
}

function assertWithinPageLimit(loadedCount: number, chapters: ReadonlyArray<Pick<ComicChapter, 'pageCount'>>): void {
  const declaredTotal = chapters.reduce((sum, ch) => sum + Math.max(0, ch.pageCount || 0), 0)
  if (loadedCount > MAX_COMIC_PAGES || declaredTotal > MAX_COMIC_PAGES) {
    throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `漫画总页数超过上限（${MAX_COMIC_PAGES} 页）`)
  }
}

/** Builds an initial `ComicManifest` (`sourceKind: 'site'`) from a fetched `ComicSeriesPayload`. */
export function buildRemoteComicManifest(params: {
  sourceUrl: string
  sourceId: string
  series: ComicSeriesPayload
  now?: number
  defaultDirection?: ComicReadDirection
  rateLimitMs?: number
  authScopeId?: string
  opdsLibraryId?: string
  suwayomiServerId?: string
}): ComicManifest {
  const { sourceUrl, sourceId, series, now = Date.now(), rateLimitMs, authScopeId, opdsLibraryId, suwayomiServerId } = params
  const defaultDirection = series.defaultDirection ?? params.defaultDirection
  const usedIds = new Set<string>()
  const chapters: ComicChapter[] = []
  const pages: ComicPage[] = []
  let nextPageIndex = 1

  series.chapters.forEach((chInput, idx) => {
    const id = makeDeterministicChapterId(sourceId, sourceUrl, chInput, usedIds)
    const chapterSourceUrl = chInput.pagesUrl ?? chInput.sourceUrl
    const chapterRemoteUrl = chInput.remoteUrl ?? chInput.sourceUrl ?? chInput.pagesUrl

    if (Array.isArray(chInput.pages)) {
      const startPage = nextPageIndex
      const chPages = toComicPages(id, chInput.pages, startPage)
      nextPageIndex += chPages.length
      pages.push(...chPages)
      chapters.push({
        id,
        index: idx,
        title: chInput.title,
        startPage,
        pageCount: chPages.length,
        ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
        cached: false,
        ...(chInput.remoteId ? { remoteId: chInput.remoteId } : {}),
        ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
        ...(chInput.updatedAt !== undefined ? { updatedAt: chInput.updatedAt } : {}),
        pagesLoaded: true,
        cachedCount: 0
      })
    } else {
      const declaredCount =
        typeof chInput.pageCount === 'number' && Number.isFinite(chInput.pageCount) && chInput.pageCount > 0
          ? Math.floor(chInput.pageCount)
          : 0
      chapters.push({
        id,
        index: idx,
        title: chInput.title,
        startPage: nextPageIndex,
        pageCount: declaredCount,
        ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
        cached: false,
        ...(chInput.remoteId ? { remoteId: chInput.remoteId } : {}),
        ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
        ...(chInput.updatedAt !== undefined ? { updatedAt: chInput.updatedAt } : {}),
        pagesLoaded: false,
        cachedCount: 0
      })
    }
  })

  assertWithinPageLimit(pages.length, chapters)

  return {
    v: COMIC_ARCHIVE_VERSION,
    sourceKind: 'site',
    chapters,
    pages,
    sourceMeta: {
      sourceUrl,
      sourcePluginId: sourceId,
      ...(series.remoteId ? { remoteId: series.remoteId } : {}),
      lastSyncedAt: now,
      ...(series.author ? { author: series.author } : {}),
      ...(series.description ? { description: series.description } : {}),
      ...(series.coverUrl ? { coverUrl: series.coverUrl } : {}),
      newChapterCount: 0,
      ...(series.etag ? { etag: series.etag } : {}),
      ...(series.headers && Object.keys(series.headers).length > 0 ? { headers: { ...series.headers } } : {}),
      ...(defaultDirection ? { defaultDirection } : {}),
      ...(series.defaultMode ? { defaultMode: series.defaultMode } : {}),
      ...(rateLimitMs && rateLimitMs > 0 ? { rateLimitMs } : {}),
      ...(authScopeId ? { authScopeId } : {}),
      ...(opdsLibraryId ? { opdsLibraryId } : {}),
      ...(suwayomiServerId ? { suwayomiServerId } : {})
    }
  }
}

/**
 * Applies fetched pages for `chapterId` into `manifest`, recomputing contiguous 1-based page indices
 * and returning an exact `pageRemap` (`oldPageNumber -> newPageNumber`) for all shifted pages.
 */
export function applyChapterPagesToManifest(
  manifest: ComicManifest,
  chapterId: string,
  rawPages: ComicRemotePageInput[]
): { manifest: ComicManifest; chapter: ComicChapter; pageRemap: Record<number, number> } {
  const targetIdx = manifest.chapters.findIndex((ch) => ch.id === chapterId)
  if (targetIdx < 0) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `未找到目标章节：${chapterId}`)
  }

  const pagesByChapter = groupPagesByChapter(manifest.pages)
  const projectedLoaded =
    rawPages.length +
    manifest.chapters.reduce((sum, ch, idx) => {
      if (idx === targetIdx) return sum
      return sum + (pagesByChapter.get(ch.id)?.length ?? 0)
    }, 0)
  const projectedDeclared =
    rawPages.length +
    manifest.chapters.reduce((sum, ch, idx) => {
      if (idx === targetIdx) return sum
      return sum + Math.max(0, ch.pageCount || 0)
    }, 0)

  if (projectedLoaded > MAX_COMIC_PAGES || projectedDeclared > MAX_COMIC_PAGES) {
    throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `展开章节后总页数超过上限（${MAX_COMIC_PAGES} 页）`)
  }

  const existingTargetMap = new Map<string, ComicPage>()
  for (const p of pagesByChapter.get(chapterId) ?? []) {
    if (p.locator.kind === 'remote') {
      existingTargetMap.set(p.locator.url, p)
    }
  }

  let nextPageIndex = 1
  const nextChapters: ComicChapter[] = []
  const nextPages: ComicPage[] = []
  const pageRemap: Record<number, number> = {}

  manifest.chapters.forEach((ch, idx) => {
    if (idx === targetIdx) {
      const startPage = nextPageIndex
      const chPages = toComicPages(ch.id, rawPages, startPage, existingTargetMap)
      nextPageIndex += chPages.length
      nextPages.push(...chPages)
      const cachedCount = countCachedPages(chPages)
      nextChapters.push({
        ...ch,
        index: idx,
        startPage,
        pageCount: chPages.length,
        pagesLoaded: true,
        cachedCount,
        cached: chPages.length > 0 && cachedCount === chPages.length
      })
      return
    }

    const existingChPages = pagesByChapter.get(ch.id) ?? []
    if (ch.pagesLoaded === false && existingChPages.length === 0) {
      nextChapters.push({
        ...ch,
        index: idx,
        startPage: nextPageIndex
      })
      return
    }

    const startPage = nextPageIndex
    for (const oldPage of existingChPages) {
      const newIndex = nextPageIndex++
      if (oldPage.index !== newIndex) {
        pageRemap[oldPage.index] = newIndex
      }
      nextPages.push({ ...oldPage, index: newIndex })
    }
    const cachedCount = countCachedPages(existingChPages)
    nextChapters.push({
      ...ch,
      index: idx,
      startPage,
      pageCount: existingChPages.length,
      pagesLoaded: true,
      cachedCount,
      cached: existingChPages.length > 0 && cachedCount === existingChPages.length
    })
  })

  return {
    manifest: {
      ...manifest,
      chapters: nextChapters,
      pages: nextPages
    },
    chapter: nextChapters[targetIdx],
    pageRemap
  }
}

function matchExistingChapter(
  remote: ComicChapterInput,
  existingChapters: ComicChapter[],
  consumedIds: Set<string>
): ComicChapter | undefined {
  if (remote.remoteId?.trim()) {
    const byRemoteId = existingChapters.find(
      (ch) => !consumedIds.has(ch.id) && ch.remoteId?.trim() === remote.remoteId?.trim()
    )
    if (byRemoteId) return byRemoteId
  }

  const remoteUrls = [remote.sourceUrl, remote.pagesUrl, remote.remoteUrl]
    .map((url) => url?.trim() ?? '')
    .filter(Boolean)
  if (remoteUrls.length > 0) {
    const byUrl = existingChapters.find(
      (ch) =>
        !consumedIds.has(ch.id) &&
        remoteUrls.some((url) => ch.sourceUrl?.trim() === url || ch.remoteUrl?.trim() === url)
    )
    if (byUrl) return byUrl
  }

  const normTitle = normalizeChapterTitleKey(remote.title)
  if (normTitle) {
    const byTitle = existingChapters.find(
      (ch) => !consumedIds.has(ch.id) && normalizeChapterTitleKey(ch.title) === normTitle
    )
    if (byTitle) return byTitle
  }

  return undefined
}

function pagesMatchUrls(existingPages: ComicPage[], remotePages: ComicRemotePageInput[]): boolean {
  if (existingPages.length !== remotePages.length) return false
  for (let i = 0; i < existingPages.length; i++) {
    const loc = existingPages[i].locator
    if (loc.kind !== 'remote' || loc.url !== remotePages[i].url) return false
  }
  return true
}

/**
 * Merges a synced `ComicSeriesPayload` into an existing `ComicManifest`, preserving stable `chapter.id`
 * values (`remoteId -> sourceUrl -> normalized title`) and existing loaded/cached page locators.
 */
export function mergeSyncedComicManifest(
  existing: ComicManifest,
  series: ComicSeriesPayload,
  now = Date.now(),
  options?: { defaultDirection?: ComicReadDirection; rateLimitMs?: number }
): { manifest: ComicManifest; addedChapters: number } {
  const sourceUrl = existing.sourceMeta?.sourceUrl || ''
  const sourceId = existing.sourceMeta?.sourcePluginId || ''

  if (series.notModified) {
    const etag = series.etag ?? existing.sourceMeta?.etag
    return {
      manifest: {
        ...existing,
        sourceMeta: existing.sourceMeta && {
          ...existing.sourceMeta,
          lastSyncedAt: now,
          newChapterCount: 0,
          ...(etag ? { etag } : {})
        }
      },
      addedChapters: 0
    }
  }

  const defaultDirection = series.defaultDirection ?? options?.defaultDirection ?? existing.sourceMeta?.defaultDirection
  const defaultMode = series.defaultMode ?? existing.sourceMeta?.defaultMode
  const rateLimitMs = options?.rateLimitMs ?? existing.sourceMeta?.rateLimitMs
  const existingPagesByChapter = groupPagesByChapter(existing.pages)
  const consumedIds = new Set<string>()
  const usedIds = new Set<string>(existing.chapters.map((ch) => ch.id))

  let addedChapters = 0
  let nextPageIndex = 1
  const nextChapters: ComicChapter[] = []
  const nextPages: ComicPage[] = []

  series.chapters.forEach((remoteCh, idx) => {
    const matched = matchExistingChapter(remoteCh, existing.chapters, consumedIds)
    const chapterSourceUrl = remoteCh.pagesUrl ?? remoteCh.sourceUrl
    const chapterRemoteUrl = remoteCh.remoteUrl ?? remoteCh.sourceUrl ?? remoteCh.pagesUrl

    if (matched) {
      consumedIds.add(matched.id)
      const prevPages = existingPagesByChapter.get(matched.id) ?? []

      if (matched.pagesLoaded !== false && prevPages.length > 0) {
        const startPage = nextPageIndex
        let chPages: ComicPage[]
        if (!Array.isArray(remoteCh.pages) || pagesMatchUrls(prevPages, remoteCh.pages)) {
          chPages = prevPages.map((p) => ({ ...p, index: nextPageIndex++ }))
        } else {
          const prevByUrl = new Map<string, ComicPage>()
          for (const p of prevPages) {
            if (p.locator.kind === 'remote') prevByUrl.set(p.locator.url, p)
          }
          chPages = toComicPages(matched.id, remoteCh.pages, startPage, prevByUrl)
          nextPageIndex += chPages.length
        }
        nextPages.push(...chPages)
        const cachedCount = countCachedPages(chPages)
        nextChapters.push({
          ...matched,
          index: idx,
          title: remoteCh.title,
          startPage,
          pageCount: chPages.length,
          ...(remoteCh.remoteId ? { remoteId: remoteCh.remoteId } : {}),
          ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
          ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
          ...(remoteCh.updatedAt !== undefined ? { updatedAt: remoteCh.updatedAt } : {}),
          pagesLoaded: true,
          cachedCount,
          cached: chPages.length > 0 && cachedCount === chPages.length
        })
        return
      }

      if (Array.isArray(remoteCh.pages)) {
        const startPage = nextPageIndex
        const chPages = toComicPages(matched.id, remoteCh.pages, startPage)
        nextPageIndex += chPages.length
        nextPages.push(...chPages)
        const cachedCount = countCachedPages(chPages)
        nextChapters.push({
          ...matched,
          index: idx,
          title: remoteCh.title,
          startPage,
          pageCount: chPages.length,
          ...(remoteCh.remoteId ? { remoteId: remoteCh.remoteId } : {}),
          ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
          ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
          ...(remoteCh.updatedAt !== undefined ? { updatedAt: remoteCh.updatedAt } : {}),
          pagesLoaded: true,
          cachedCount,
          cached: chPages.length > 0 && cachedCount === chPages.length
        })
        return
      }

      const declaredCount =
        typeof remoteCh.pageCount === 'number' && Number.isFinite(remoteCh.pageCount) && remoteCh.pageCount > 0
          ? Math.floor(remoteCh.pageCount)
          : matched.pageCount
      nextChapters.push({
        ...matched,
        index: idx,
        title: remoteCh.title,
        startPage: nextPageIndex,
        pageCount: declaredCount,
        ...(remoteCh.remoteId ? { remoteId: remoteCh.remoteId } : {}),
        ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
        ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
        ...(remoteCh.updatedAt !== undefined ? { updatedAt: remoteCh.updatedAt } : {}),
        pagesLoaded: false,
        cachedCount: 0,
        cached: false
      })
      return
    }

    addedChapters += 1
    const newId = makeDeterministicChapterId(sourceId, sourceUrl, remoteCh, usedIds)
    if (Array.isArray(remoteCh.pages)) {
      const startPage = nextPageIndex
      const chPages = toComicPages(newId, remoteCh.pages, startPage)
      nextPageIndex += chPages.length
      nextPages.push(...chPages)
      nextChapters.push({
        id: newId,
        index: idx,
        title: remoteCh.title,
        startPage,
        pageCount: chPages.length,
        ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
        cached: false,
        ...(remoteCh.remoteId ? { remoteId: remoteCh.remoteId } : {}),
        ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
        ...(remoteCh.updatedAt !== undefined ? { updatedAt: remoteCh.updatedAt } : {}),
        pagesLoaded: true,
        cachedCount: 0
      })
    } else {
      const declaredCount =
        typeof remoteCh.pageCount === 'number' && Number.isFinite(remoteCh.pageCount) && remoteCh.pageCount > 0
          ? Math.floor(remoteCh.pageCount)
          : 0
      nextChapters.push({
        id: newId,
        index: idx,
        title: remoteCh.title,
        startPage: nextPageIndex,
        pageCount: declaredCount,
        ...(chapterRemoteUrl ? { remoteUrl: chapterRemoteUrl } : {}),
        cached: false,
        ...(remoteCh.remoteId ? { remoteId: remoteCh.remoteId } : {}),
        ...(chapterSourceUrl ? { sourceUrl: chapterSourceUrl } : {}),
        ...(remoteCh.updatedAt !== undefined ? { updatedAt: remoteCh.updatedAt } : {}),
        pagesLoaded: false,
        cachedCount: 0
      })
    }
  })

  assertWithinPageLimit(nextPages.length, nextChapters)

  return {
    manifest: {
      ...existing,
      chapters: nextChapters,
      pages: nextPages,
      sourceMeta: {
        sourceUrl,
        sourcePluginId: sourceId,
        ...(series.remoteId ?? existing.sourceMeta?.remoteId
          ? { remoteId: series.remoteId ?? existing.sourceMeta?.remoteId }
          : {}),
        lastSyncedAt: now,
        ...(series.author ?? existing.sourceMeta?.author
          ? { author: series.author ?? existing.sourceMeta?.author }
          : {}),
        ...(series.description ?? existing.sourceMeta?.description
          ? { description: series.description ?? existing.sourceMeta?.description }
          : {}),
        ...(series.coverUrl ?? existing.sourceMeta?.coverUrl
          ? { coverUrl: series.coverUrl ?? existing.sourceMeta?.coverUrl }
          : {}),
        newChapterCount: addedChapters,
        ...(series.etag ?? existing.sourceMeta?.etag ? { etag: series.etag ?? existing.sourceMeta?.etag } : {}),
        ...(series.headers ?? existing.sourceMeta?.headers
          ? { headers: { ...(series.headers ?? existing.sourceMeta?.headers) } }
          : {}),
        ...(defaultDirection ? { defaultDirection } : {}),
        ...(defaultMode ? { defaultMode } : {}),
        ...(rateLimitMs ? { rateLimitMs } : {}),
        ...(existing.sourceMeta?.authScopeId ? { authScopeId: existing.sourceMeta.authScopeId } : {}),
        ...(existing.sourceMeta?.opdsLibraryId ? { opdsLibraryId: existing.sourceMeta.opdsLibraryId } : {}),
        ...(existing.sourceMeta?.suwayomiServerId ? { suwayomiServerId: existing.sourceMeta.suwayomiServerId } : {})
      }
    },
    addedChapters
  }
}

/** Computes aggregate loaded and offline-cached page/byte counts for a remote comic manifest. */
export function computeRemoteComicStats(manifest: ComicManifest): {
  totalPages: number
  loadedPages: number
  cachedPages: number
  cachedBytes: number
} {
  const loadedPages = manifest.pages.length
  const declaredTotal = manifest.chapters.reduce((sum, ch) => sum + Math.max(0, ch.pageCount || 0), 0)
  const totalPages = Math.max(loadedPages, declaredTotal)

  let cachedPages = 0
  let cachedBytes = 0
  for (const page of manifest.pages) {
    if (page.locator.kind === 'remote') {
      if (page.locator.cachedFile) {
        cachedPages += 1
        cachedBytes += Math.max(0, page.locator.byteSize || 0)
      }
    } else {
      cachedPages += 1
    }
  }

  return {
    totalPages,
    loadedPages,
    cachedPages,
    cachedBytes
  }
}
