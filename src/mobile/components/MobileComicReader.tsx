import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  buildComicSpreads,
  findSpreadIndexForPage,
  stepComicSpread
} from '../../shared/comicLayout'
import { HIGHLIGHT_COLOR_MAP } from '../../shared/highlightColors'
import type {
  ComicChapter,
  ComicLayoutMode,
  ComicManifest,
  ComicPage,
  ComicViewPrefs,
  DocumentAnchor,
  NoteRecord,
  ReadingPosition
} from '../../shared/types'
import {
  getDefaultComicPrefs,
  getStoredComicPrefs,
  resolveComicPrefs,
  saveComicPrefs
} from '../../renderer/src/engine/comicPrefs'
import { stripComicIpcErrorPrefix } from '../../renderer/src/components/ComicOnlineModals'
import { classifyHorizontalSwipe, classifyTapZone } from '../../renderer/src/engine/flowPager'
import { calculateReadingPercent, getScrollReadingPercent } from '../../renderer/src/engine/readingPercent'
import { useScrollSave } from '../../renderer/src/engine/useScrollSave'
import { resolveMobileAssetUrl } from '../nativeBridge'
import type { MobileSelectionPayload } from './MobileSelectionBar'

export interface MobileComicReaderProps {
  docId: string
  initialPage: number
  initialScrollPos: number
  notes: NoteRecord[]
  captureMode: boolean
  chromeVisible: boolean
  prefsNonce?: number
  prefs: ComicViewPrefs | null
  externalManifest?: ComicManifest | null
  onPrefsInit: (prefs: ComicViewPrefs) => void
  onManifestLoaded: (manifest: ComicManifest) => void
  onPageRemap?: (pageRemap: Record<number, number>) => void
  onChapterLoadingChange?: (chapterId: string | null) => void
  onPageChange: (page: number, totalPages: number) => void
  onSaveScroll: (pos: ReadingPosition) => void
  onCancelCapture: () => void
  onSelection: (payload: MobileSelectionPayload) => void
  onNoteTap: (noteId: string) => void
  onCenterTap: () => void
  jumpTarget: { anchor: DocumentAnchor; noteId?: string; nonce: number } | null
  pageJumpRequest: { page?: number; chapterId?: string; nonce: number } | null
  onNotice?: (msg: string) => void
}

interface PageDimensions {
  width: number
  height: number
}

interface CaptureBox {
  x: number
  y: number
  w: number
  h: number
}

const STRIP_VIRTUAL_WINDOW = 4
const CAPTURE_LONG_EDGE_MAX = 2048
const NARROW_VIEWPORT_BREAKPOINT = 720
const SCRUBBER_DEBOUNCE_MS = 150
const DEFAULT_ASPECT_RATIO = 1.414
const MIN_ZOOM = 1.0
const MAX_ZOOM = 3.0

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function remapPageRecord<T>(
  record: Record<number, T>,
  pageRemap: Record<number, number>
): Record<number, T> {
  const next: Record<number, T> = {}
  for (const [rawKey, value] of Object.entries(record)) {
    const oldIndex = Number(rawKey)
    if (!Number.isFinite(oldIndex)) continue
    const mapped = pageRemap[oldIndex] ?? oldIndex
    next[mapped] = value
  }
  return next
}

function getRemotePageCacheKey(page?: ComicPage): string | undefined {
  if (!page || page.locator.kind !== 'remote') return undefined
  return page.locator.cacheKey || `${page.chapterId}:${page.name}`
}

function getMobileComicPageUrl(
  docId: string,
  pageNumber: number,
  retryToken = 0,
  cacheKey?: string
): string {
  const base = resolveMobileAssetUrl(`moonbeam-asset://files/comic/${encodeURIComponent(docId)}/${pageNumber}`)
  const params: string[] = []
  if (cacheKey) params.push(`k=${encodeURIComponent(cacheKey)}`)
  if (retryToken > 0) params.push(`retry=${retryToken}`)
  return params.length > 0 ? `${base}?${params.join('&')}` : base
}

function hasValidDimensions(w?: number, h?: number): boolean {
  return typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0
}

function probePageDimensions(docId: string, pages: ComicPage[]): Promise<Array<{ width?: number; height?: number }>> {
  const targets = pages.slice(0, 3)
  if (targets.length === 0) return Promise.resolve([])

  return new Promise((resolve) => {
    const results: Array<{ width?: number; height?: number }> = targets.map((p) =>
      hasValidDimensions(p.width, p.height) ? { width: p.width, height: p.height } : {}
    )
    let remaining = 0
    let settled = false

    const finish = (): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve(results)
    }

    const timer = window.setTimeout(finish, 1500)

    targets.forEach((page, idx) => {
      if (hasValidDimensions(page.width, page.height)) return
      remaining += 1
      const img = new Image()
      const doneOne = (): void => {
        remaining -= 1
        if (remaining <= 0) finish()
      }
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          results[idx] = { width: img.naturalWidth, height: img.naturalHeight }
        }
        doneOne()
      }
      img.onerror = doneOne
      img.src = getMobileComicPageUrl(docId, page.index, 0, getRemotePageCacheKey(page))
    })

    if (remaining === 0) {
      finish()
    }
  })
}

export const MobileComicReader: React.FC<MobileComicReaderProps> = ({
  docId,
  initialPage,
  initialScrollPos,
  notes,
  captureMode,
  chromeVisible,
  prefsNonce,
  prefs,
  externalManifest,
  onPrefsInit,
  onManifestLoaded,
  onPageRemap,
  onChapterLoadingChange,
  onPageChange,
  onSaveScroll,
  onCancelCapture,
  onSelection,
  onNoteTap,
  onCenterTap,
  jumpTarget,
  pageJumpRequest,
  onNotice
}) => {
  const stageRef = useRef<HTMLDivElement>(null)
  const frameRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const prevFrameHeightsRef = useRef<Map<number, number>>(new Map())
  const lastObservedStageWidthRef = useRef<number>(0)
  const lastObservedZoomRef = useRef<number>(1)
  const suppressCompensationRef = useRef(false)
  const preloadedUrlsRef = useRef<Set<string>>(new Set())
  const currentPageRef = useRef(Math.max(1, initialPage || 1))
  const scrubberTimerRef = useRef<number | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const tapTimerRef = useRef<number | null>(null)
  const pendingRestoreRef = useRef<{ page: number; scrollPos: number } | null>(null)
  const initialRestoreRef = useRef({ docId, page: initialPage, scrollPos: initialScrollPos })
  if (initialRestoreRef.current.docId !== docId) {
    initialRestoreRef.current = { docId, page: initialPage, scrollPos: initialScrollPos }
  }
  const handledJumpNonceRef = useRef<number | null>(null)
  const handledPageJumpNonceRef = useRef<number | null>(null)
  const stripResizeObserverRef = useRef<ResizeObserver | null>(null)
  const observedFramesRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const prevEffectiveModeRef = useRef<ComicLayoutMode | null>(null)

  const [manifest, setManifest] = useState<ComicManifest | null>(null)
  const manifestRef = useRef<ComicManifest | null>(null)
  manifestRef.current = manifest
  const docEpochRef = useRef(0)
  const loadingChapterRef = useRef<string | null>(null)
  const failedAutoChaptersRef = useRef<Set<string>>(new Set())
  const pendingChapterJumpRef = useRef<{
    page: number
    normYOffset?: number
    flashNoteId?: string
  } | null>(null)
  const [loadingChapterId, setLoadingChapterId] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dimensionsMap, setDimensionsMap] = useState<Record<number, PageDimensions>>({})
  const [loadedPages, setLoadedPages] = useState<Record<number, boolean>>({})
  const [failedPages, setFailedPages] = useState<Record<number, boolean>>({})
  const [retryTokens, setRetryTokens] = useState<Record<number, number>>({})
  const [currentPage, setCurrentPage] = useState(Math.max(1, initialPage || 1))
  const [zoom, setZoom] = useState(1)
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 390,
    height: typeof window !== 'undefined' ? window.innerHeight : 844
  }))
  const [scrubberDraft, setScrubberDraft] = useState<number | null>(null)
  const [flashNoteId, setFlashNoteId] = useState<string | null>(null)

  // Mobile 2-stage region capture state
  const [captureStage, setCaptureStage] = useState<'draw' | 'adjust'>('draw')
  const [captureMarquee, setCaptureMarquee] = useState<CaptureBox | null>(null)
  const [capturingShot, setCapturingShot] = useState(false)
  const captureStartRef = useRef<{ x: number; y: number } | null>(null)
  const captureDragRef = useRef<{
    mode: 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
    startX: number
    startY: number
    orig: CaptureBox
  } | null>(null)

  // Touch gesture refs
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pinchRef = useRef<{ dist: number; startZoom: number } | null>(null)
  const pendingZoomFocalRef = useRef<{
    focalXRatio: number
    focalYRatio: number
    contentXRatio: number
    contentYRatio: number
  } | null>(null)
  const lastPinchEndedAtRef = useRef(0)
  const touchStartRef = useRef<{
    x: number
    y: number
    at: number
    scrollLeft: number
    multiTouch: boolean
  } | null>(null)
  const lastTapRef = useRef<{ x: number; y: number; at: number } | null>(null)
  const lastSwipeTurnAtRef = useRef(0)

  const saveScroll = useScrollSave((pos) => {
    onSaveScroll({
      scrollPos: pos.scrollPos,
      pdfPage: pos.pdfPage ?? currentPageRef.current,
      readingPercent: pos.readingPercent
    })
  })

  const callbacksRef = useRef({
    onPrefsInit,
    onManifestLoaded,
    onPageRemap,
    onChapterLoadingChange,
    onPageChange,
    onCancelCapture,
    onSelection,
    onCenterTap,
    onNoteTap,
    onNotice
  })
  useLayoutEffect(() => {
    callbacksRef.current = {
      onPrefsInit,
      onManifestLoaded,
      onPageRemap,
      onChapterLoadingChange,
      onPageChange,
      onCancelCapture,
      onSelection,
      onCenterTap,
      onNoteTap,
      onNotice
    }
  }, [onPrefsInit, onManifestLoaded, onPageRemap, onChapterLoadingChange, onPageChange, onCancelCapture, onSelection, onCenterTap, onNoteTap, onNotice])

  // Persist user prefs (preserving 'double' even when narrow viewport auto-renders 'single')
  useEffect(() => {
    if (prefs) {
      saveComicPrefs(docId, prefs)
    }
  }, [docId, prefs, prefsNonce])

  // Reset capture overlay whenever captureMode toggles
  useEffect(() => {
    if (!captureMode) {
      setCaptureStage('draw')
      setCaptureMarquee(null)
      setCapturingShot(false)
      captureStartRef.current = null
      captureDragRef.current = null
    }
  }, [captureMode])

  // Load manifest and resolve initial prefs
  useEffect(() => {
    let cancelled = false
    const epoch = ++docEpochRef.current
    loadingChapterRef.current = null
    failedAutoChaptersRef.current.clear()
    pendingChapterJumpRef.current = null
    setLoadingChapterId(null)
    callbacksRef.current.onChapterLoadingChange?.(null)
    preloadedUrlsRef.current.clear()
    prevFrameHeightsRef.current.clear()
    prevEffectiveModeRef.current = null
    handledJumpNonceRef.current = null
    handledPageJumpNonceRef.current = null
    setManifest(null)
    setLoadError(null)
    setDimensionsMap({})
    setLoadedPages({})
    setFailedPages({})
    setRetryTokens({})
    setZoom(1)
    setScrubberDraft(null)
    setFlashNoteId(null)

    const init = async (): Promise<void> => {
      try {
        let loaded = await window.api.readComicManifest(docId)
        if (cancelled) return

        // If all chapters are lazy on initial open, auto-expand the first chapter cleanly
        if (loaded.pages.length === 0 && loaded.chapters[0]?.pagesLoaded === false) {
          const firstCh = loaded.chapters[0]
          setManifest(loaded)
          callbacksRef.current.onManifestLoaded(loaded)
          loadingChapterRef.current = firstCh.id
          setLoadingChapterId(firstCh.id)
          callbacksRef.current.onChapterLoadingChange?.(firstCh.id)
          try {
            const expanded = await window.api.ensureComicChapterPages(docId, firstCh.id)
            if (cancelled || docEpochRef.current !== epoch) return
            loaded = expanded.manifest
            if (Object.keys(expanded.pageRemap).length > 0) {
              callbacksRef.current.onPageRemap?.(expanded.pageRemap)
            }
          } catch (err) {
            if (cancelled || docEpochRef.current !== epoch) return
            failedAutoChaptersRef.current.add(firstCh.id)
            callbacksRef.current.onNotice?.(`加载首话失败：${stripComicIpcErrorPrefix(err)}`)
          } finally {
            if (docEpochRef.current === epoch) {
              loadingChapterRef.current = null
              setLoadingChapterId(null)
              callbacksRef.current.onChapterLoadingChange?.(null)
            }
          }
        }

        const seededDims: Record<number, PageDimensions> = {}
        for (const page of loaded.pages) {
          if (hasValidDimensions(page.width, page.height)) {
            seededDims[page.index] = { width: page.width!, height: page.height! }
          }
        }
        setDimensionsMap(seededDims)
        setManifest(loaded)

        const total = loaded.pages.length
        const { page: savedPage, scrollPos: savedScrollPos } = initialRestoreRef.current
        const startPage = total > 0 ? clamp(savedPage || 1, 1, total) : 1
        currentPageRef.current = startPage
        setCurrentPage(startPage)
        pendingRestoreRef.current = { page: startPage, scrollPos: Math.max(0, savedScrollPos || 0) }

        callbacksRef.current.onManifestLoaded(loaded)
        callbacksRef.current.onPageChange(startPage, total)

        const stored = getStoredComicPrefs(docId)
        if (stored) {
          callbacksRef.current.onPrefsInit(stored)
          return
        }

        const sampleDims = getDefaultComicPrefs() ? [] : await probePageDimensions(docId, loaded.pages)
        if (cancelled) return

        setDimensionsMap((prev) => {
          const next = { ...prev }
          let changed = false
          sampleDims.forEach((dim, idx) => {
            const page = loaded.pages[idx]
            if (page && hasValidDimensions(dim.width, dim.height) && !next[page.index]) {
              next[page.index] = { width: dim.width!, height: dim.height! }
              changed = true
            }
          })
          return changed ? next : prev
        })

        const resolved = resolveComicPrefs(docId, sampleDims, {
          direction: loaded.sourceMeta?.defaultDirection,
          mode: loaded.sourceMeta?.defaultMode
        })
        saveComicPrefs(docId, resolved)
        callbacksRef.current.onPrefsInit(resolved)
      } catch (err) {
        if (cancelled) return
        setLoadError(err instanceof Error ? err.message : '漫画加载失败')
      }
    }

    void init()
    return () => {
      cancelled = true
      docEpochRef.current += 1
      loadingChapterRef.current = null
      if (scrubberTimerRef.current !== null) {
        window.clearTimeout(scrubberTimerRef.current)
        scrubberTimerRef.current = null
      }
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current)
        tapTimerRef.current = null
      }
    }
  }, [docId])

  // Track responsive viewport/stage width
  const stageReady = Boolean(manifest && prefs && !loadError && manifest.pages.length > 0)
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const updateSize = (): void => {
      setStageSize({
        width: Math.max(200, stage.clientWidth || window.innerWidth),
        height: Math.max(200, stage.clientHeight || window.innerHeight)
      })
    }
    updateSize()
    lastObservedStageWidthRef.current = stage.clientWidth
    lastObservedZoomRef.current = zoomRef.current
    const ro = new ResizeObserver(updateSize)
    ro.observe(stage)
    return () => ro.disconnect()
  }, [stageReady])

  // Responsive effective mode: narrow screens (< 720px) render 'single' when saved mode is 'double'
  const effectivePrefs = useMemo<ComicViewPrefs | null>(() => {
    if (!prefs) return null
    const effectiveMode: ComicLayoutMode =
      prefs.mode === 'double' && stageSize.width < NARROW_VIEWPORT_BREAKPOINT ? 'single' : prefs.mode
    return effectiveMode === prefs.mode ? prefs : { ...prefs, mode: effectiveMode }
  }, [prefs, stageSize.width])

  const effectivePrefsRef = useRef<ComicViewPrefs | null>(effectivePrefs)
  effectivePrefsRef.current = effectivePrefs
  const effectiveMode = effectivePrefs?.mode ?? 'single'

  // Sync external manifest updates (e.g. from Sync or Cache sheet) without resetting zoom/position
  useEffect(() => {
    if (!externalManifest) return
    const prev = manifestRef.current
    if (!prev || prev === externalManifest) return

    const prevPage = prev.pages.find((p) => p.index === currentPageRef.current)

    const changedIndices = new Set<number>()
    const maxLen = Math.max(prev.pages.length, externalManifest.pages.length)
    for (let i = 0; i < maxLen; i += 1) {
      const oldPage = prev.pages[i]
      const newPage = externalManifest.pages[i]
      const sameLocator =
        oldPage?.locator.kind === 'remote' && newPage?.locator.kind === 'remote'
          ? (oldPage.locator.cacheKey || oldPage.locator.url) === (newPage.locator.cacheKey || newPage.locator.url)
          : oldPage?.locator.kind === newPage?.locator.kind
      if (
        !oldPage ||
        !newPage ||
        oldPage.index !== newPage.index ||
        oldPage.chapterId !== newPage.chapterId ||
        oldPage.name !== newPage.name ||
        !sameLocator
      ) {
        if (oldPage) changedIndices.add(oldPage.index)
        if (newPage) changedIndices.add(newPage.index)
      }
    }

    if (changedIndices.size > 0) {
      for (const idx of changedIndices) {
        prevFrameHeightsRef.current.delete(idx)
      }
      preloadedUrlsRef.current.clear()
      const pruneChanged = <T,>(rec: Record<number, T>): Record<number, T> => {
        let mutated = false
        const next: Record<number, T> = {}
        for (const [k, v] of Object.entries(rec)) {
          const idx = Number(k)
          if (changedIndices.has(idx)) {
            mutated = true
          } else {
            next[idx] = v
          }
        }
        return mutated ? next : rec
      }
      setLoadedPages(pruneChanged)
      setFailedPages(pruneChanged)
      setRetryTokens(pruneChanged)
      setDimensionsMap((cur) => {
        const pruned = pruneChanged(cur)
        let next: Record<number, PageDimensions> | null = null
        for (const page of externalManifest.pages) {
          if (hasValidDimensions(page.width, page.height) && !pruned[page.index]) {
            if (!next) next = { ...pruned }
            next[page.index] = { width: page.width!, height: page.height! }
          }
        }
        return next ?? pruned
      })
    } else {
      setDimensionsMap((cur) => {
        let next: Record<number, PageDimensions> | null = null
        for (const page of externalManifest.pages) {
          if (hasValidDimensions(page.width, page.height) && !cur[page.index]) {
            if (!next) next = { ...cur }
            next[page.index] = { width: page.width!, height: page.height! }
          }
        }
        return next ?? cur
      })
    }

    const matchedNextPage = prevPage
      ? externalManifest.pages.find(
          (p) =>
            p.chapterId === prevPage.chapterId &&
            (prevPage.locator.kind === 'remote' && p.locator.kind === 'remote'
              ? (p.locator.cacheKey || p.locator.url) === (prevPage.locator.cacheKey || prevPage.locator.url)
              : p.name === prevPage.name)
        )
      : undefined

    const total = externalManifest.pages.length
    const targetPage = matchedNextPage
      ? matchedNextPage.index
      : total > 0
        ? clamp(currentPageRef.current, 1, total)
        : 1

    if (targetPage !== currentPageRef.current) {
      currentPageRef.current = targetPage
      setCurrentPage(targetPage)
      if (effectivePrefsRef.current?.mode === 'strip') {
        pendingChapterJumpRef.current = { page: targetPage }
      }
    }

    setManifest(externalManifest)
    callbacksRef.current.onPageChange(targetPage, total)
  }, [externalManifest])

  const pagesWithMeasuredDims = useMemo(() => {
    if (!manifest) return []
    return manifest.pages.map((p) => {
      const dims = dimensionsMap[p.index]
      return dims ? { ...p, width: dims.width, height: dims.height } : p
    })
  }, [manifest, dimensionsMap])

  const spreads = useMemo(() => {
    if (!effectivePrefs) return []
    return buildComicSpreads(pagesWithMeasuredDims, effectivePrefs)
  }, [pagesWithMeasuredDims, effectivePrefs])

  const notesByPage = useMemo(() => {
    const map = new Map<number, NoteRecord[]>()
    for (const note of notes) {
      if (note.anchor?.kind !== 'comic') continue
      const list = map.get(note.anchor.pageNumber)
      if (list) list.push(note)
      else map.set(note.anchor.pageNumber, [note])
    }
    return map
  }, [notes])

  const averageAspectRatio = useMemo(() => {
    const entries = Object.values(dimensionsMap)
    if (entries.length === 0) return DEFAULT_ASPECT_RATIO
    const sum = entries.reduce((acc, d) => acc + d.height / d.width, 0)
    return sum / entries.length
  }, [dimensionsMap])

  const currentSpreadIndex = useMemo(
    () => findSpreadIndexForPage(spreads, currentPage),
    [spreads, currentPage]
  )
  const activeSpread = currentSpreadIndex >= 0 ? spreads[currentSpreadIndex] : null
  const totalPages = manifest?.pages.length ?? 0

  const scrollStripToPage = useCallback((pageNum: number, normYOffset?: number) => {
    const stage = stageRef.current
    const frame = frameRefs.current.get(pageNum)
    if (!stage || !frame) return
    suppressCompensationRef.current = true
    const extraY = typeof normYOffset === 'number' ? Math.max(0, normYOffset * frame.offsetHeight - 40) : 0
    const targetTop = Math.max(0, frame.offsetTop + extraY)
    stage.scrollTo({ top: targetTop, behavior: 'instant' })
    window.requestAnimationFrame(() => {
      suppressCompensationRef.current = false
    })
  }, [])

  const goToPage = useCallback(
    (targetPage: number, normYOffset?: number) => {
      if (!manifest || totalPages === 0 || !effectivePrefs) return
      const clamped = clamp(Math.round(targetPage), 1, totalPages)
      const targetSpread =
        effectivePrefs.mode === 'double'
          ? spreads[findSpreadIndexForPage(spreads, clamped)]
          : undefined
      const snappedPage = targetSpread?.pageNumbers[0] ?? clamped
      const percentPage =
        targetSpread && targetSpread.pageNumbers.length > 0
          ? Math.max(...targetSpread.pageNumbers)
          : snappedPage

      currentPageRef.current = snappedPage
      setCurrentPage(snappedPage)
      callbacksRef.current.onPageChange(snappedPage, totalPages)

      if (effectivePrefs.mode === 'strip') {
        window.requestAnimationFrame(() => {
          scrollStripToPage(snappedPage, normYOffset)
          const stage = stageRef.current
          if (stage) {
            saveScroll({
              scrollPos: stage.scrollTop,
              pdfPage: snappedPage,
              readingPercent: getScrollReadingPercent(stage)
            }, true)
          }
        })
      } else {
        stageRef.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
        saveScroll({
          scrollPos: 0,
          pdfPage: snappedPage,
          readingPercent: calculateReadingPercent(percentPage, totalPages)
        }, true)
      }
    },
    [effectivePrefs, manifest, saveScroll, scrollStripToPage, spreads, totalPages]
  )

  const goToPageRef = useRef(goToPage)
  useLayoutEffect(() => {
    goToPageRef.current = goToPage
  }, [goToPage])

  const unloadedNextAfterPage = useMemo(() => {
    const map = new Map<number, ComicChapter>()
    if (!manifest) return map
    for (let i = 0; i < manifest.chapters.length - 1; i += 1) {
      const ch = manifest.chapters[i]
      const nextCh = manifest.chapters[i + 1]
      if (ch.pagesLoaded !== false && ch.pageCount > 0 && nextCh && nextCh.pagesLoaded === false) {
        map.set(ch.startPage + ch.pageCount - 1, nextCh)
      }
    }
    return map
  }, [manifest])

  const activeUnloadedNextChapter = useMemo<ComicChapter | null>(() => {
    if (!manifest || totalPages === 0) return null
    if (effectiveMode !== 'strip' && activeSpread && activeSpread.pageNumbers.length > 0) {
      const sortedPages = [...activeSpread.pageNumbers].sort((a, b) => a - b)
      for (const pageNum of sortedPages) {
        const nextUnloaded = unloadedNextAfterPage.get(pageNum)
        if (nextUnloaded) return nextUnloaded
      }
      return null
    }
    return unloadedNextAfterPage.get(currentPage) ?? null
  }, [activeSpread, currentPage, effectiveMode, manifest, totalPages, unloadedNextAfterPage])

  const ensureChapterLoaded = useCallback(
    async (
      chapterId: string,
      options?: { jump?: boolean; normYOffset?: number; flashNoteId?: string }
    ): Promise<void> => {
      if (loadingChapterRef.current) return
      const epoch = docEpochRef.current
      loadingChapterRef.current = chapterId
      setLoadingChapterId(chapterId)
      callbacksRef.current.onChapterLoadingChange?.(chapterId)

      try {
        const res = await window.api.ensureComicChapterPages(docId, chapterId)
        if (docEpochRef.current !== epoch) return

        failedAutoChaptersRef.current.delete(chapterId)
        const hasRemap = Object.keys(res.pageRemap).length > 0

        if (hasRemap) {
          preloadedUrlsRef.current.clear()
          prevFrameHeightsRef.current.clear()
          setDimensionsMap((prev) => remapPageRecord(prev, res.pageRemap))
          setLoadedPages((prev) => remapPageRecord(prev, res.pageRemap))
          setFailedPages((prev) => remapPageRecord(prev, res.pageRemap))
          setRetryTokens((prev) => remapPageRecord(prev, res.pageRemap))
          const remappedCurrent = res.pageRemap[currentPageRef.current]
          if (typeof remappedCurrent === 'number' && options?.jump === false) {
            currentPageRef.current = remappedCurrent
            setCurrentPage(remappedCurrent)
          }
          callbacksRef.current.onPageRemap?.(res.pageRemap)
        }

        setDimensionsMap((prev) => {
          let next: Record<number, PageDimensions> | null = null
          for (const page of res.manifest.pages) {
            if (hasValidDimensions(page.width, page.height) && !prev[page.index]) {
              if (!next) next = { ...prev }
              next[page.index] = { width: page.width!, height: page.height! }
            }
          }
          return next ?? prev
        })

        const shouldJump = options?.jump !== false && res.chapter.pageCount > 0
        if (shouldJump) {
          pendingRestoreRef.current = null
          pendingChapterJumpRef.current = {
            page: res.chapter.startPage,
            normYOffset: options?.normYOffset,
            flashNoteId: options?.flashNoteId
          }
        }

        setManifest(res.manifest)
        callbacksRef.current.onManifestLoaded(res.manifest)
        if (!shouldJump) {
          callbacksRef.current.onPageChange(currentPageRef.current, res.manifest.pages.length)
        }
      } catch (err) {
        if (docEpochRef.current !== epoch) return
        failedAutoChaptersRef.current.add(chapterId)
        callbacksRef.current.onNotice?.(`加载章节失败：${stripComicIpcErrorPrefix(err)}`)
      } finally {
        if (docEpochRef.current === epoch) {
          loadingChapterRef.current = null
          setLoadingChapterId(null)
          callbacksRef.current.onChapterLoadingChange?.(null)
        }
      }
    },
    [docId]
  )

  const ensureChapterLoadedRef = useRef(ensureChapterLoaded)
  useLayoutEffect(() => {
    ensureChapterLoadedRef.current = ensureChapterLoaded
  }, [ensureChapterLoaded])

  // Execute queued jump after a lazy chapter finishes expanding into manifest
  useLayoutEffect(() => {
    const pending = pendingChapterJumpRef.current
    if (!pending || !manifest || !effectivePrefs) return
    if (manifest.pages.length < pending.page) return
    pendingChapterJumpRef.current = null
    goToPage(pending.page, pending.normYOffset)
    if (pending.flashNoteId) {
      setFlashNoteId(pending.flashNoteId)
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
      }
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null
        setFlashNoteId(null)
      }, 1600)
    }
  }, [effectivePrefs, goToPage, manifest, spreads])

  const stepSpread = useCallback(
    (action: 'left' | 'right' | 'next' | 'prev') => {
      if (!effectivePrefs || spreads.length === 0) return
      const isForward =
        action === 'next' || (effectivePrefs.direction === 'ltr' ? action === 'right' : action === 'left')
      if (isForward && activeUnloadedNextChapter) {
        void ensureChapterLoadedRef.current(activeUnloadedNextChapter.id, { jump: true })
        return
      }
      const nextPage = stepComicSpread(currentPageRef.current, action, spreads, effectivePrefs.direction)
      if (nextPage !== currentPageRef.current) {
        goToPage(nextPage)
      }
    },
    [activeUnloadedNextChapter, effectivePrefs, goToPage, spreads]
  )

  // Restore initial scroll position & handle effective mode switching
  useLayoutEffect(() => {
    if (!manifest || !effectivePrefs) return
    const stage = stageRef.current
    if (!stage) return

    const pending = pendingRestoreRef.current
    if (pending) {
      pendingRestoreRef.current = null
      if (effectivePrefs.mode === 'strip') {
        suppressCompensationRef.current = true
        if (pending.scrollPos > 0) {
          const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight)
          stage.scrollTop = Math.min(maxScroll, pending.scrollPos)
        } else if (pending.page > 1) {
          const frame = frameRefs.current.get(pending.page)
          if (frame) stage.scrollTop = frame.offsetTop
        }
        window.requestAnimationFrame(() => {
          suppressCompensationRef.current = false
        })
      }
      prevEffectiveModeRef.current = effectivePrefs.mode
      return
    }

    if (prevEffectiveModeRef.current !== null && prevEffectiveModeRef.current !== effectivePrefs.mode) {
      setZoom(1)
      if (effectivePrefs.mode === 'strip') {
        window.requestAnimationFrame(() => scrollStripToPage(currentPageRef.current))
      } else {
        stage.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      }
    }
    prevEffectiveModeRef.current = effectivePrefs.mode
  }, [effectivePrefs, manifest, scrollStripToPage])

  // Keep focal point anchored after pinch or double-tap zoom changes
  useLayoutEffect(() => {
    const focal = pendingZoomFocalRef.current
    const stage = stageRef.current
    if (!focal || !stage) return
    pendingZoomFocalRef.current = null
    const nextLeft = Math.max(
      0,
      Math.min(
        Math.max(0, stage.scrollWidth - stage.clientWidth),
        focal.contentXRatio * stage.scrollWidth - stage.clientWidth * focal.focalXRatio
      )
    )
    const nextTop = Math.max(
      0,
      Math.min(
        Math.max(0, stage.scrollHeight - stage.clientHeight),
        focal.contentYRatio * stage.scrollHeight - stage.clientHeight * focal.focalYRatio
      )
    )
    stage.scrollTo({ left: nextLeft, top: nextTop, behavior: 'instant' })
  }, [zoom])

  // Strip mode: persistent ResizeObserver for scrollHeight anchor compensation on mounted frames only
  useEffect(() => {
    if (!stageReady || effectiveMode !== 'strip') return
    const stage = stageRef.current
    if (!stage) return

    lastObservedStageWidthRef.current = stage.clientWidth
    lastObservedZoomRef.current = zoomRef.current

    const ro = new ResizeObserver((entries) => {
      const currentWidth = stage.clientWidth
      const widthChanged = Math.abs(currentWidth - lastObservedStageWidthRef.current) > 1
      const currentZoom = zoomRef.current
      const zoomChanged = Math.abs(currentZoom - lastObservedZoomRef.current) > 0.005

      for (const entry of entries) {
        const el = entry.target as HTMLDivElement
        const pageNum = Number(el.dataset.comicPage)
        if (!Number.isFinite(pageNum)) continue

        const newHeight = el.offsetHeight
        const prevHeight = prevFrameHeightsRef.current.get(pageNum)
        prevFrameHeightsRef.current.set(pageNum, newHeight)

        if (
          widthChanged ||
          zoomChanged ||
          suppressCompensationRef.current ||
          stage.scrollTop <= 2 ||
          prevHeight === undefined ||
          newHeight <= prevHeight + 0.5
        ) {
          continue
        }

        if (el.offsetTop + prevHeight <= stage.scrollTop + 4) {
          stage.scrollTop += newHeight - prevHeight
        }
      }

      lastObservedStageWidthRef.current = currentWidth
      lastObservedZoomRef.current = currentZoom
    })

    stripResizeObserverRef.current = ro
    const observed = observedFramesRef.current
    return () => {
      ro.disconnect()
      stripResizeObserverRef.current = null
      observed.clear()
    }
  }, [effectiveMode, stageReady])

  // Observe only currently mounted strip page frames (±STRIP_VIRTUAL_WINDOW)
  useEffect(() => {
    const ro = stripResizeObserverRef.current
    if (!ro || !stageReady || effectiveMode !== 'strip') return

    const observed = observedFramesRef.current
    const minPage = Math.max(1, currentPage - STRIP_VIRTUAL_WINDOW)
    const maxPage = Math.min(totalPages, currentPage + STRIP_VIRTUAL_WINDOW)

    for (const [pageNum, prevEl] of observed.entries()) {
      if (pageNum < minPage || pageNum > maxPage || frameRefs.current.get(pageNum) !== prevEl) {
        ro.unobserve(prevEl)
        observed.delete(pageNum)
      }
    }

    for (let pageNum = minPage; pageNum <= maxPage; pageNum += 1) {
      const el = frameRefs.current.get(pageNum)
      if (el && observed.get(pageNum) !== el) {
        prevFrameHeightsRef.current.set(pageNum, el.offsetHeight)
        ro.observe(el)
        observed.set(pageNum, el)
      }
    }
  }, [currentPage, effectiveMode, stageReady, totalPages])

  // Lookahead preloader for single/double mode (2-3 pages ahead)
  useEffect(() => {
    if (!manifest || effectiveMode === 'strip' || totalPages === 0) return
    const anchorPage = activeSpread ? Math.max(...activeSpread.pageNumbers) : currentPage
    for (let offset = 1; offset <= 3; offset += 1) {
      const nextPage = anchorPage + offset
      if (nextPage > totalPages) break
      if (failedPages[nextPage]) continue
      const pageObj =
        manifest.pages[nextPage - 1]?.index === nextPage
          ? manifest.pages[nextPage - 1]
          : manifest.pages.find((p) => p.index === nextPage)
      const url = getMobileComicPageUrl(
        docId,
        nextPage,
        retryTokens[nextPage] ?? 0,
        getRemotePageCacheKey(pageObj)
      )
      if (preloadedUrlsRef.current.has(url)) continue
      preloadedUrlsRef.current.add(url)
      const img = new Image()
      img.src = url
    }
  }, [activeSpread, currentPage, docId, effectiveMode, failedPages, manifest, retryTokens, totalPages])

  // Handle jumpTarget (note highlight jump + flash)
  useEffect(() => {
    if (!manifest || !effectivePrefs || !jumpTarget || jumpTarget.anchor.kind !== 'comic') return
    if (handledJumpNonceRef.current === jumpTarget.nonce) return
    const { pageNumber, chapterId, rects } = jumpTarget.anchor
    const targetChapter = chapterId ? manifest.chapters.find((c) => c.id === chapterId) : undefined
    if (targetChapter && targetChapter.pagesLoaded === false) {
      handledJumpNonceRef.current = jumpTarget.nonce
      void ensureChapterLoadedRef.current(targetChapter.id, {
        jump: true,
        normYOffset: rects[0]?.y,
        flashNoteId: jumpTarget.noteId
      })
      return
    }
    if (!stageReady) return
    handledJumpNonceRef.current = jumpTarget.nonce
    goToPageRef.current(pageNumber, rects[0]?.y)
    setFlashNoteId(jumpTarget.noteId ?? null)
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
    }
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null
      setFlashNoteId(null)
    }, 1600)
  }, [effectivePrefs, jumpTarget, manifest, stageReady])

  // Handle external pageJumpRequest (supports both page numbers and lazy chapterId jumps)
  useEffect(() => {
    if (!manifest || !effectivePrefs || !pageJumpRequest) return
    if (handledPageJumpNonceRef.current === pageJumpRequest.nonce) return
    const pendingChapter = pageJumpRequest.chapterId
      ? manifest.chapters.find((c) => c.id === pageJumpRequest.chapterId)
      : undefined
    if (pendingChapter && pendingChapter.pagesLoaded === false && loadingChapterRef.current) return
    handledPageJumpNonceRef.current = pageJumpRequest.nonce

    if (pendingChapter) {
      if (pendingChapter.pagesLoaded === false) {
        void ensureChapterLoadedRef.current(pendingChapter.id, { jump: true })
        return
      }
      if (pendingChapter.pageCount > 0) {
        goToPageRef.current(pendingChapter.startPage)
        return
      }
    }

    if (typeof pageJumpRequest.page === 'number' && manifest.pages.length > 0) {
      goToPageRef.current(pageJumpRequest.page)
    }
  }, [effectivePrefs, loadingChapterId, manifest, pageJumpRequest])

  const captureFocalPoint = useCallback((stage: HTMLDivElement, clientX: number, clientY: number) => {
    const sr = stage.getBoundingClientRect()
    const focalX = clamp(clientX - sr.left, 0, Math.max(1, stage.clientWidth))
    const focalY = clamp(clientY - sr.top, 0, Math.max(1, stage.clientHeight))
    const focalXRatio = focalX / Math.max(1, stage.clientWidth)
    const focalYRatio = focalY / Math.max(1, stage.clientHeight)
    const contentXRatio = (stage.scrollLeft + focalX) / Math.max(1, stage.scrollWidth)
    const contentYRatio = (stage.scrollTop + focalY) / Math.max(1, stage.scrollHeight)
    pendingZoomFocalRef.current = { focalXRatio, focalYRatio, contentXRatio, contentYRatio }
  }, [])

  // Non-passive two-finger pinch-to-zoom (1x–3x)
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || captureMode) return

    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length === 2) {
        if (tapTimerRef.current !== null) {
          window.clearTimeout(tapTimerRef.current)
          tapTimerRef.current = null
        }
        const t0 = e.touches[0]
        const t1 = e.touches[1]
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY)
        pinchRef.current = { dist, startZoom: zoomRef.current }
      }
    }

    const onTouchMove = (e: TouchEvent): void => {
      const pinch = pinchRef.current
      if (e.touches.length !== 2 || !pinch || pinch.dist <= 10) return
      e.preventDefault()
      const t0 = e.touches[0]
      const t1 = e.touches[1]
      const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY)
      const next = Number(clamp(pinch.startZoom * (dist / pinch.dist), MIN_ZOOM, MAX_ZOOM).toFixed(2))
      if (Math.abs(next - zoomRef.current) >= 0.03) {
        captureFocalPoint(stage, (t0.clientX + t1.clientX) * 0.5, (t0.clientY + t1.clientY) * 0.5)
        setZoom(next)
      }
    }

    const onTouchEnd = (e: TouchEvent): void => {
      if (pinchRef.current && e.touches.length < 2) {
        pinchRef.current = null
        lastPinchEndedAtRef.current = performance.now()
      }
    }

    stage.addEventListener('touchstart', onTouchStart, { passive: true })
    stage.addEventListener('touchmove', onTouchMove, { passive: false })
    stage.addEventListener('touchend', onTouchEnd, { passive: true })
    stage.addEventListener('touchcancel', onTouchEnd, { passive: true })
    return () => {
      stage.removeEventListener('touchstart', onTouchStart)
      stage.removeEventListener('touchmove', onTouchMove)
      stage.removeEventListener('touchend', onTouchEnd)
      stage.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [captureFocalPoint, captureMode, stageReady])

  const registerFrameRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) {
      frameRefs.current.set(pageNum, el)
    } else {
      const observedEl = observedFramesRef.current.get(pageNum)
      if (observedEl) {
        stripResizeObserverRef.current?.unobserve(observedEl)
        observedFramesRef.current.delete(pageNum)
      }
      frameRefs.current.delete(pageNum)
      prevFrameHeightsRef.current.delete(pageNum)
    }
  }, [])

  const handleImageLoad = useCallback((pageNum: number, img: HTMLImageElement) => {
    setFailedPages((prev) => {
      if (!prev[pageNum]) return prev
      const next = { ...prev }
      delete next[pageNum]
      return next
    })
    setLoadedPages((prev) => (prev[pageNum] ? prev : { ...prev, [pageNum]: true }))
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setDimensionsMap((prev) => {
        const cur = prev[pageNum]
        if (cur && cur.width === img.naturalWidth && cur.height === img.naturalHeight) {
          return prev
        }
        return { ...prev, [pageNum]: { width: img.naturalWidth, height: img.naturalHeight } }
      })
    }
  }, [])

  const handleImageError = useCallback((pageNum: number) => {
    setFailedPages((prev) => (prev[pageNum] ? prev : { ...prev, [pageNum]: true }))
  }, [])

  const handleRetryPage = useCallback((pageNum: number) => {
    setFailedPages((prev) => {
      const next = { ...prev }
      delete next[pageNum]
      return next
    })
    setRetryTokens((prev) => ({ ...prev, [pageNum]: (prev[pageNum] ?? 0) + 1 }))
  }, [])

  const findCurrentStripPage = useCallback((stage: HTMLDivElement): number => {
    if (totalPages > 0 && stage.scrollTop > 0 && stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 4) {
      return totalPages
    }
    const anchorY = stage.scrollTop + stage.clientHeight * 0.35
    let bestPage = currentPageRef.current
    let bestDist = Infinity
    for (const [pageNum, el] of frameRefs.current.entries()) {
      const top = el.offsetTop
      const bottom = top + el.offsetHeight
      if (anchorY >= top && anchorY <= bottom) {
        return pageNum
      }
      const dist = anchorY < top ? top - anchorY : anchorY - bottom
      if (dist < bestDist) {
        bestDist = dist
        bestPage = pageNum
      }
    }
    return bestPage
  }, [totalPages])

  const handleStageScroll = useCallback(() => {
    const stage = stageRef.current
    if (!stage || !manifest || effectiveMode !== 'strip') return
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      const curStage = stageRef.current
      if (!curStage || effectiveMode !== 'strip') return
      const detected = findCurrentStripPage(curStage)
      if (detected !== currentPageRef.current) {
        currentPageRef.current = detected
        setCurrentPage(detected)
        callbacksRef.current.onPageChange(detected, totalPages)
      }
      saveScroll({
        scrollPos: curStage.scrollTop,
        pdfPage: detected,
        readingPercent: getScrollReadingPercent(curStage)
      })
      if (
        totalPages > 0 &&
        curStage.scrollTop > 0 &&
        curStage.scrollTop + curStage.clientHeight >= curStage.scrollHeight - 24
      ) {
        const tailNext = unloadedNextAfterPage.get(totalPages)
        if (tailNext && !loadingChapterRef.current && !failedAutoChaptersRef.current.has(tailNext.id)) {
          void ensureChapterLoadedRef.current(tailNext.id, { jump: false })
        }
      }
    })
  }, [effectiveMode, findCurrentStripPage, manifest, saveScroll, totalPages, unloadedNextAfterPage])

  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (captureMode) return
    const targetEl = e.target as HTMLElement
    if (
      targetEl.closest(
        '.m-comic-scrubber, .m-comic-retry-btn, .m-comic-note-box, .m-comic-chapter-boundary, .m-comic-next-chapter-btn, .m-comic-scrubber-next-btn'
      )
    ) {
      touchStartRef.current = null
      return
    }
    if (e.touches.length !== 1) {
      if (touchStartRef.current) touchStartRef.current.multiTouch = true
      return
    }
    const t = e.touches[0]
    touchStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      at: performance.now(),
      scrollLeft: stageRef.current?.scrollLeft ?? 0,
      multiTouch: false
    }
  }

  const handleStageTouchMove = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (e.touches.length > 1 && touchStartRef.current) {
      touchStartRef.current.multiTouch = true
    }
  }

  const handleStageTouchEnd = (e: React.TouchEvent<HTMLDivElement>): void => {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start || start.multiTouch || captureMode || pinchRef.current) return
    if (performance.now() - lastPinchEndedAtRef.current < 260) return
    if (e.changedTouches.length === 0) return

    const targetEl = e.target as HTMLElement
    if (
      targetEl.closest(
        '.m-comic-scrubber, .m-comic-retry-btn, .m-comic-note-box, .m-comic-chapter-boundary, .m-comic-next-chapter-btn, .m-comic-scrubber-next-btn'
      )
    ) {
      return
    }

    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    const durationMs = performance.now() - start.at
    const isZoomed = zoomRef.current > 1.02

    // Horizontal swipe page turn in single/double mode ONLY when zoom === 1
    if (effectiveMode !== 'strip' && !isZoomed) {
      const swipeDir = classifyHorizontalSwipe({ dx, dy, durationMs })
      if (swipeDir) {
        lastSwipeTurnAtRef.current = performance.now()
        lastTapRef.current = null
        if (tapTimerRef.current !== null) {
          window.clearTimeout(tapTimerRef.current)
          tapTimerRef.current = null
        }
        // Map physical swipe direction to RTL/LTR page turn:
        // LTR: swipe left (dx < 0) advances; RTL: swipe right (dx > 0) advances.
        stepSpread(dx < 0 ? 'right' : 'left')
        return
      }
    }

    // Tap detection (double-tap zoom 1x <-> 2x or single-tap zone action)
    if (durationMs < 280 && Math.hypot(dx, dy) < 14) {
      const now = performance.now()
      if (now - lastSwipeTurnAtRef.current < 280) return

      const prevTap = lastTapRef.current
      if (prevTap && now - prevTap.at < 230 && Math.hypot(t.clientX - prevTap.x, t.clientY - prevTap.y) < 40) {
        lastTapRef.current = null
        if (tapTimerRef.current !== null) {
          window.clearTimeout(tapTimerRef.current)
          tapTimerRef.current = null
        }
        const stage = stageRef.current
        if (zoomRef.current > 1.05) {
          if (stage && effectiveMode === 'strip') captureFocalPoint(stage, t.clientX, t.clientY)
          setZoom(1)
          if (stage && effectiveMode !== 'strip') {
            stage.scrollTo({ left: 0, top: 0, behavior: 'instant' })
          }
        } else {
          if (stage) captureFocalPoint(stage, t.clientX, t.clientY)
          setZoom(2)
        }
        return
      }

      lastTapRef.current = { x: t.clientX, y: t.clientY, at: now }
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current)
      }
      const tapX = t.clientX
      tapTimerRef.current = window.setTimeout(() => {
        tapTimerRef.current = null
        lastTapRef.current = null
        if (effectiveMode === 'strip') {
          callbacksRef.current.onCenterTap()
          return
        }
        const stage = stageRef.current
        if (!stage) return
        const rect = stage.getBoundingClientRect()
        const zone = classifyTapZone(tapX, rect.left, rect.width)
        if (zone === 'prev') {
          stepSpread('left')
        } else if (zone === 'next') {
          stepSpread('right')
        } else {
          callbacksRef.current.onCenterTap()
        }
      }, 260)
    }
  }

  // ---- Mobile Region Capture Overlay (offscreen canvas crop -> saveCapture) ----
  const findVisibleComicImageForBox = (box: CaptureBox): HTMLImageElement | null => {
    const stage = stageRef.current
    if (!stage) return null
    const imgs = Array.from(stage.querySelectorAll<HTMLImageElement>('img[data-comic-page]'))
    let bestImg: HTMLImageElement | null = null
    let bestOverlap = 0
    for (const img of imgs) {
      if (!img.complete || img.naturalWidth <= 0) continue
      const r = img.getBoundingClientRect()
      const interW = Math.max(0, Math.min(box.x + box.w, r.right) - Math.max(box.x, r.left))
      const interH = Math.max(0, Math.min(box.y + box.h, r.bottom) - Math.max(box.y, r.top))
      const area = interW * interH
      if (area > bestOverlap) {
        bestOverlap = area
        bestImg = img
      }
    }
    if (bestImg) return bestImg

    const cx = box.x + box.w * 0.5
    const cy = box.y + box.h * 0.5
    let closest: HTMLImageElement | null = null
    let bestDist = Number.POSITIVE_INFINITY
    for (const img of imgs) {
      if (!img.complete || img.naturalWidth <= 0) continue
      const r = img.getBoundingClientRect()
      const dx = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0
      const dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0
      const dist = Math.hypot(dx, dy)
      if (dist < bestDist) {
        bestDist = dist
        closest = img
      }
    }
    return closest
  }

  const spawnDefaultCaptureBox = (): void => {
    const stage = stageRef.current
    const imgs = stage ? Array.from(stage.querySelectorAll<HTMLImageElement>('img[data-comic-page]')) : []
    const vw = window.innerWidth
    const vh = window.innerHeight
    const visibleImg = imgs.find((img) => {
      if (!img.complete || img.naturalWidth <= 0) return false
      const r = img.getBoundingClientRect()
      return r.bottom > 80 && r.top < vh - 80 && r.right > 20 && r.left < vw - 20
    })
    if (visibleImg) {
      const r = visibleImg.getBoundingClientRect()
      const w = Math.max(80, Math.min(vw - 32, Math.round(r.width * 0.72)))
      const h = Math.max(80, Math.min(vh * 0.45, Math.round(r.height * 0.36)))
      const x = Math.round(clamp(r.left + (r.width - w) * 0.5, 16, Math.max(16, vw - w - 16)))
      const y = Math.round(clamp(r.top + (r.height - h) * 0.35, 80, Math.max(80, vh - h - 90)))
      setCaptureMarquee({ x, y, w, h })
    } else {
      setCaptureMarquee({
        x: 20,
        y: Math.round(vh * 0.28),
        w: vw - 40,
        h: Math.round(vh * 0.3)
      })
    }
    setCaptureStage('adjust')
  }

  const applyCaptureDrag = (clientX: number, clientY: number): void => {
    const drag = captureDragRef.current
    if (!drag) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const dx = clientX - drag.startX
    const dy = clientY - drag.startY
    const o = drag.orig
    let { x, y, w, h } = o
    if (drag.mode === 'move') {
      x = clamp(o.x + dx, 0, Math.max(0, vw - o.w))
      y = clamp(o.y + dy, 0, Math.max(0, vh - o.h))
    } else {
      if (drag.mode.includes('e')) w = Math.max(44, o.w + dx)
      if (drag.mode.includes('s')) h = Math.max(44, o.h + dy)
      if (drag.mode.includes('w')) {
        const effDx = clamp(dx, -o.x, o.w - 44)
        x = o.x + effDx
        w = o.w - effDx
      }
      if (drag.mode.includes('n')) {
        const effDy = clamp(dy, -o.y, o.h - 44)
        y = o.y + effDy
        h = o.h - effDy
      }
      w = Math.min(w, vw - x)
      h = Math.min(h, vh - y)
    }
    setCaptureMarquee({ x, y, w, h })
  }

  const handleCaptureTouchStart = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (captureStage !== 'draw') return
    const t = e.touches[0]
    if (!t) return
    captureStartRef.current = { x: t.clientX, y: t.clientY }
    setCaptureMarquee({ x: t.clientX, y: t.clientY, w: 0, h: 0 })
  }

  const handleCaptureTouchMove = (e: React.TouchEvent<HTMLDivElement>): void => {
    const t = e.touches[0]
    if (!t) return
    if (captureStage === 'adjust' && captureDragRef.current) {
      e.preventDefault()
      applyCaptureDrag(t.clientX, t.clientY)
      return
    }
    const start = captureStartRef.current
    if (!start) return
    setCaptureMarquee({
      x: Math.min(start.x, t.clientX),
      y: Math.min(start.y, t.clientY),
      w: Math.abs(t.clientX - start.x),
      h: Math.abs(t.clientY - start.y)
    })
  }

  const handleCaptureTouchEnd = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (captureStage === 'adjust' && captureDragRef.current) {
      captureDragRef.current = null
      return
    }
    const start = captureStartRef.current
    captureStartRef.current = null
    const t = e.changedTouches[0]
    if (!start || !t) {
      if (captureStage === 'draw') setCaptureMarquee(null)
      return
    }
    if (captureStage !== 'draw') return
    const vw = window.innerWidth
    const vh = window.innerHeight
    let x = Math.min(start.x, t.clientX)
    let y = Math.min(start.y, t.clientY)
    let w = Math.abs(t.clientX - start.x)
    let h = Math.abs(t.clientY - start.y)
    if (w < 24 || h < 24) {
      setCaptureMarquee(null)
      return
    }
    w = Math.max(44, w)
    h = Math.max(44, h)
    x = clamp(x, 0, Math.max(0, vw - w))
    y = clamp(y, 0, Math.max(0, vh - h))
    w = Math.min(w, vw - x)
    h = Math.min(h, vh - y)
    setCaptureMarquee({ x, y, w, h })
    setCaptureStage('adjust')
  }

  const startCaptureInteract = (
    e: React.TouchEvent<HTMLDivElement>,
    mode: 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
  ): void => {
    e.stopPropagation()
    const t = e.touches[0]
    if (!t || !captureMarquee) return
    captureDragRef.current = { mode, startX: t.clientX, startY: t.clientY, orig: { ...captureMarquee } }
  }

  const confirmCaptureBox = async (): Promise<void> => {
    const box = captureMarquee
    if (!box || box.w < 16 || box.h < 16) return
    const targetImg = findVisibleComicImageForBox(box)
    if (!targetImg || !targetImg.complete || targetImg.naturalWidth <= 0 || targetImg.naturalHeight <= 0) {
      callbacksRef.current.onNotice?.('未找到可裁剪的漫画图片')
      return
    }
    const imgRect = targetImg.getBoundingClientRect()
    if (imgRect.width <= 0 || imgRect.height <= 0) return

    const left = clamp(box.x, imgRect.left, imgRect.right)
    const top = clamp(box.y, imgRect.top, imgRect.bottom)
    const right = clamp(box.x + box.w, imgRect.left, imgRect.right)
    const bottom = clamp(box.y + box.h, imgRect.top, imgRect.bottom)
    const cropW = right - left
    const cropH = bottom - top
    if (cropW < 12 || cropH < 12) {
      callbacksRef.current.onNotice?.('框选区域需覆盖漫画图片')
      return
    }

    const normX = clamp((left - imgRect.left) / imgRect.width, 0, 1)
    const normY = clamp((top - imgRect.top) / imgRect.height, 0, 1)
    const normW = clamp(cropW / imgRect.width, 0, 1 - normX)
    const normH = clamp(cropH / imgRect.height, 0, 1 - normY)
    if (normW <= 0 || normH <= 0) return

    setCapturingShot(true)
    try {
      const natW = targetImg.naturalWidth
      const natH = targetImg.naturalHeight
      const srcX = clamp(Math.round(normX * natW), 0, Math.max(0, natW - 1))
      const srcY = clamp(Math.round(normY * natH), 0, Math.max(0, natH - 1))
      const srcW = Math.min(natW - srcX, Math.max(1, Math.round(normW * natW)))
      const srcH = Math.min(natH - srcY, Math.max(1, Math.round(normH * natH)))

      const maxEdge = Math.min(CAPTURE_LONG_EDGE_MAX, Math.max(natW, natH))
      const srcLongEdge = Math.max(srcW, srcH)
      const scale = srcLongEdge > maxEdge ? maxEdge / srcLongEdge : 1
      const outW = Math.max(1, Math.round(srcW * scale))
      const outH = Math.max(1, Math.round(srcH * scale))

      const canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法创建绘图上下文')

      ctx.drawImage(targetImg, srcX, srcY, srcW, srcH, 0, 0, outW, outH)
      const dataUrl = canvas.toDataURL('image/png')
      const imagePath = await window.api.saveCapture(dataUrl)
      const pageNumber = Number(targetImg.dataset.comicPage) || currentPageRef.current
      const chapterId =
        targetImg.dataset.comicChapterId ||
        manifestRef.current?.pages.find((p) => p.index === pageNumber)?.chapterId
      const normRect = {
        x: Number(normX.toFixed(4)),
        y: Number(normY.toFixed(4)),
        w: Number(normW.toFixed(4)),
        h: Number(normH.toFixed(4))
      }

      setCaptureMarquee(null)
      setCaptureStage('draw')
      callbacksRef.current.onSelection({
        kind: 'capture',
        quote: '',
        surroundingExplain: '',
        surroundingTranslate: '',
        imagePath,
        imageDataUrl: dataUrl,
        anchor: {
          kind: 'comic',
          pageNumber,
          ...(chapterId ? { chapterId } : {}),
          rects: [normRect],
          imagePath
        }
      })
    } catch (err) {
      callbacksRef.current.onNotice?.(err instanceof Error ? err.message : '截取漫画区域失败')
    } finally {
      setCapturingShot(false)
    }
  }

  const handleScrubberChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const nextPage = Number(e.target.value)
    setScrubberDraft(nextPage)
    if (scrubberTimerRef.current !== null) {
      window.clearTimeout(scrubberTimerRef.current)
    }
    scrubberTimerRef.current = window.setTimeout(() => {
      scrubberTimerRef.current = null
      setScrubberDraft(null)
      goToPage(nextPage)
    }, SCRUBBER_DEBOUNCE_MS)
  }

  const renderNoteLayer = (pageNumber: number): React.ReactNode => {
    const pageNotes = notesByPage.get(pageNumber)
    if (!pageNotes || pageNotes.length === 0) return null
    return (
      <div className="m-comic-note-layer">
        {pageNotes.map((note) => {
          if (note.anchor?.kind !== 'comic') return null
          const swatch = HIGHLIGHT_COLOR_MAP[note.highlightColor]?.swatch ?? HIGHLIGHT_COLOR_MAP.amber.swatch
          return note.anchor.rects.map((r, idx) => (
            <div
              key={`${note.id}-${idx}`}
              className={`m-comic-note-box ${flashNoteId === note.id ? 'is-flashing' : ''}`}
              style={
                {
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                  '--note-color': swatch
                } as React.CSSProperties
              }
              onClick={(ev) => {
                ev.stopPropagation()
                callbacksRef.current.onNoteTap(note.id)
              }}
              onTouchEnd={(ev) => ev.stopPropagation()}
            />
          ))
        })}
      </div>
    )
  }

  const renderFailedPage = (pageNumber: number, widthStyle?: React.CSSProperties): React.ReactNode => (
    <div className="m-comic-page-placeholder m-comic-page-error" style={widthStyle}>
      <span>第 {pageNumber} 页图片加载失败</span>
      <button
        type="button"
        className="m-comic-retry-btn"
        onClick={(e) => {
          e.stopPropagation()
          handleRetryPage(pageNumber)
        }}
      >
        重试加载
      </button>
    </div>
  )

  const stripPageWidth = (page: ComicPage): number => {
    const dims = dimensionsMap[page.index]
    if (effectivePrefs?.fitMode === 'width') {
      return Math.max(160, Math.round(stageSize.width * zoom))
    }
    const baseWidth = Math.min(stageSize.width, dims?.width ?? stageSize.width)
    return Math.max(160, Math.round(baseWidth * zoom))
  }

  const getSpreadPageDimensions = (
    page: ComicPage,
    isDouble: boolean
  ): { width?: number; height?: number; maxWidth: number; maxHeight?: number } => {
    const availW = Math.max(180, stageSize.width)
    const availH = Math.max(200, stageSize.height)
    const perPageAvailW = isDouble ? Math.floor(availW / 2) : availW
    const dims = dimensionsMap[page.index]

    if (!dims) {
      return {
        maxWidth: Math.round(perPageAvailW * zoom),
        maxHeight: effectivePrefs?.fitMode === 'contain' ? Math.round(availH * zoom) : undefined
      }
    }

    if (effectivePrefs?.fitMode === 'width') {
      const width = Math.max(1, Math.round(perPageAvailW * zoom))
      const height = Math.max(1, Math.round(width * (dims.height / dims.width)))
      return { width, height, maxWidth: width }
    }

    const baseScale = Math.min(perPageAvailW / dims.width, availH / dims.height)
    const width = Math.max(1, Math.round(dims.width * baseScale * zoom))
    const height = Math.max(1, Math.round(dims.height * baseScale * zoom))
    return { width, height, maxWidth: width, maxHeight: height }
  }

  if (loadError) {
    return (
      <div className="m-comic-stage">
        <div className="m-comic-status">加载漫画失败：{loadError}</div>
      </div>
    )
  }

  if (!manifest || !effectivePrefs) {
    return (
      <div className="m-comic-stage">
        <div className="m-comic-status">正在加载漫画…</div>
      </div>
    )
  }

  if (manifest.pages.length === 0) {
    const firstUnloaded = manifest.chapters.find((ch) => ch.pagesLoaded === false) ?? null
    const loadingTitle = loadingChapterId
      ? manifest.chapters.find((ch) => ch.id === loadingChapterId)?.title
      : undefined
    return (
      <div className="m-comic-stage">
        <div className="m-comic-status">
          {loadingChapterId ? (
            <>
              <RefreshCw size={18} className="m-comic-spin" aria-hidden="true" />
              <span>正在加载章节{loadingTitle ? `「${loadingTitle}」` : ''}…</span>
            </>
          ) : firstUnloaded ? (
            <>
              <span>当前章节尚未展开页面</span>
              <button
                type="button"
                className="m-comic-next-chapter-btn"
                onClick={() => void ensureChapterLoaded(firstUnloaded.id, { jump: true })}
              >
                加载「{firstUnloaded.title}」
              </button>
            </>
          ) : (
            <span>该漫画中没有可显示的图像页面</span>
          )}
        </div>
      </div>
    )
  }

  const isStrip = effectiveMode === 'strip'
  const sliderValue = scrubberDraft ?? currentPage
  const loadingChapterTitle = loadingChapterId
    ? manifest.chapters.find((ch) => ch.id === loadingChapterId)?.title
    : undefined

  return (
    <div
      ref={stageRef}
      className={`m-comic-stage ${isStrip ? 'is-strip-mode' : 'is-paged-mode'} ${zoom > 1.02 ? 'is-zoomed' : ''}`}
      onScroll={handleStageScroll}
      onTouchStart={handleStageTouchStart}
      onTouchMove={handleStageTouchMove}
      onTouchEnd={handleStageTouchEnd}
    >
      {loadingChapterId && (
        <div className="m-comic-chapter-loading-banner" role="status" aria-live="polite">
          <RefreshCw size={13} className="m-comic-spin" aria-hidden="true" />
          <span>正在加载章节{loadingChapterTitle ? `「${loadingChapterTitle}」` : ''}…</span>
        </div>
      )}

      {isStrip ? (
        <div className="m-comic-strip-stack">
          {manifest.pages.map((page) => {
            const isMounted = Math.abs(page.index - currentPage) <= STRIP_VIRTUAL_WINDOW
            const targetWidth = stripPageWidth(page)
            const dims = dimensionsMap[page.index]
            const ratio = dims ? dims.height / dims.width : averageAspectRatio
            const estimatedHeight = Math.max(120, Math.round(targetWidth * ratio))
            const isLoaded = Boolean(loadedPages[page.index])
            const isFailed = Boolean(failedPages[page.index])
            const nextUnloaded = unloadedNextAfterPage.get(page.index) ?? null
            const retryToken = retryTokens[page.index] ?? 0

            const frameNode = !isMounted ? (
              <div
                ref={(el) => registerFrameRef(page.index, el)}
                data-comic-page={page.index}
                className="m-comic-page-frame"
                style={{ width: targetWidth, minHeight: estimatedHeight }}
              >
                <div
                  className="m-comic-page-placeholder"
                  style={{ width: '100%', minHeight: estimatedHeight }}
                >
                  第 {page.index} 页
                </div>
              </div>
            ) : (
              <div
                ref={(el) => registerFrameRef(page.index, el)}
                data-comic-page={page.index}
                className="m-comic-page-frame"
                style={{
                  width: targetWidth,
                  minHeight: isLoaded || isFailed ? undefined : estimatedHeight
                }}
              >
                {isFailed ? (
                  renderFailedPage(page.index, { width: '100%', minHeight: estimatedHeight })
                ) : (
                  <>
                    <img
                      key={`${page.chapterId}:${page.index}-${retryToken}`}
                      data-comic-page={page.index}
                      data-comic-chapter-id={page.chapterId}
                      src={getMobileComicPageUrl(docId, page.index, retryToken, getRemotePageCacheKey(page))}
                      alt={page.name}
                      draggable={false}
                      onLoad={(ev) => handleImageLoad(page.index, ev.currentTarget)}
                      onError={() => handleImageError(page.index)}
                    />
                    {renderNoteLayer(page.index)}
                  </>
                )}
              </div>
            )

            return (
              <React.Fragment key={`${page.chapterId}:${page.index}`}>
                {frameNode}
                {nextUnloaded && (
                  <div
                    className="m-comic-chapter-boundary"
                    onClick={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    onTouchEnd={(e) => e.stopPropagation()}
                  >
                    <div className="m-comic-chapter-boundary-copy">
                      <span className="m-comic-chapter-boundary-label">本话结束 · 下一话尚未展开</span>
                      <span className="m-comic-chapter-boundary-title" title={nextUnloaded.title}>
                        {nextUnloaded.title}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="m-comic-next-chapter-btn"
                      disabled={Boolean(loadingChapterId)}
                      onClick={() => void ensureChapterLoaded(nextUnloaded.id, { jump: true })}
                    >
                      {loadingChapterId === nextUnloaded.id ? (
                        <>
                          <RefreshCw size={13} className="m-comic-spin" aria-hidden="true" />
                          加载中…
                        </>
                      ) : (
                        '加载下一话'
                      )}
                    </button>
                  </div>
                )}
              </React.Fragment>
            )
          })}
        </div>
      ) : (
        <div className="m-comic-spread-stage">
          {activeSpread && (
            <div className="m-comic-spread-pair">
              {activeSpread.displayPages.map((page) => {
                const isDouble = activeSpread.displayPages.length === 2
                const sizing = getSpreadPageDimensions(page, isDouble)
                const isFailed = Boolean(failedPages[page.index])
                const retryToken = retryTokens[page.index] ?? 0
                const frameStyle: React.CSSProperties | undefined =
                  sizing.width && sizing.height
                    ? { width: sizing.width, height: sizing.height }
                    : undefined

                return (
                  <div
                    key={`${page.chapterId}:${page.index}`}
                    data-comic-page={page.index}
                    className="m-comic-page-frame"
                    style={frameStyle}
                  >
                    {isFailed ? (
                      renderFailedPage(page.index, frameStyle)
                    ) : (
                      <>
                        <img
                          key={`${page.chapterId}:${page.index}-${retryToken}`}
                          data-comic-page={page.index}
                          data-comic-chapter-id={page.chapterId}
                          src={getMobileComicPageUrl(docId, page.index, retryToken, getRemotePageCacheKey(page))}
                          alt={page.name}
                          draggable={false}
                          style={
                            sizing.width && sizing.height
                              ? { width: sizing.width, height: sizing.height, maxWidth: 'none' }
                              : {
                                  maxWidth: sizing.maxWidth,
                                  maxHeight: sizing.maxHeight,
                                  width: effectivePrefs.fitMode === 'width' ? sizing.maxWidth : 'auto'
                                }
                          }
                          onLoad={(ev) => handleImageLoad(page.index, ev.currentTarget)}
                          onError={() => handleImageError(page.index)}
                        />
                        {renderNoteLayer(page.index)}
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {(totalPages > 1 || (!isStrip && activeUnloadedNextChapter)) && (
        <div
          className={`m-comic-scrubber ${chromeVisible && !captureMode ? '' : 'is-hidden'}`}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          <input
            type="range"
            min={1}
            max={Math.max(1, totalPages)}
            value={sliderValue}
            disabled={totalPages <= 1}
            aria-label="漫画页码进度条"
            onChange={handleScrubberChange}
          />
          <span className="m-comic-scrubber-label">
            {sliderValue} / {totalPages}
          </span>
          {!isStrip && activeUnloadedNextChapter && (
            <button
              type="button"
              className="m-comic-scrubber-next-btn"
              disabled={Boolean(loadingChapterId)}
              onClick={() => void ensureChapterLoaded(activeUnloadedNextChapter.id, { jump: true })}
            >
              {loadingChapterId === activeUnloadedNextChapter.id ? (
                <>
                  <RefreshCw size={11} className="m-comic-spin" aria-hidden="true" />
                  加载中…
                </>
              ) : (
                '加载下一话'
              )}
            </button>
          )}
        </div>
      )}

      {captureMode && !capturingShot && (
        <>
          <div className="m-capture-hint">
            <span className="m-capture-hint-text">
              {captureStage === 'draw' ? '拖拽框选，松手可微调' : '拖动边角或框内微调选区'}
            </span>
            <span className="m-capture-hint-actions">
            {captureStage === 'draw' && (
              <button
                type="button"
                style={{
                  color: 'inherit',
                  fontWeight: 700,
                  background: 'rgba(255, 255, 255, 0.2)',
                  padding: '2px 8px',
                  borderRadius: 999
                }}
                onClick={spawnDefaultCaptureBox}
              >
                默认选区
              </button>
            )}
            <button
              type="button"
              style={{ color: 'inherit', fontWeight: 700 }}
              onClick={() => {
                setCaptureMarquee(null)
                setCaptureStage('draw')
                callbacksRef.current.onCancelCapture()
              }}
            >
              取消
            </button>
          </span>
          </div>
          <div
            className="m-capture-overlay m-comic-capture-overlay"
            onTouchStart={handleCaptureTouchStart}
            onTouchMove={handleCaptureTouchMove}
            onTouchEnd={handleCaptureTouchEnd}
            onTouchCancel={handleCaptureTouchEnd}
          >
            {captureStage === 'draw' && captureMarquee && (
              <div
                className="m-capture-marquee"
                style={{
                  left: captureMarquee.x,
                  top: captureMarquee.y,
                  width: captureMarquee.w,
                  height: captureMarquee.h
                }}
              />
            )}
            {captureStage === 'adjust' && captureMarquee && (
              <>
                <div
                  className="m-capture-box"
                  style={{
                    left: captureMarquee.x,
                    top: captureMarquee.y,
                    width: captureMarquee.w,
                    height: captureMarquee.h
                  }}
                  onTouchStart={(e) => startCaptureInteract(e, 'move')}
                >
                  <div className="m-capture-grid" />
                  {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map((dir) => (
                    <div
                      key={dir}
                      className={`m-capture-handle is-${dir}`}
                      onTouchStart={(e) => startCaptureInteract(e, dir)}
                    >
                      <span className="m-capture-knob" />
                    </div>
                  ))}
                </div>
                {(() => {
                  const vw = window.innerWidth
                  const vh = window.innerHeight
                  const box = captureMarquee
                  const centerX = clamp(box.x + box.w / 2, 100, Math.max(100, vw - 100))
                  const belowRoom = vh - (box.y + box.h)
                  const style: React.CSSProperties =
                    belowRoom >= 68
                      ? { left: centerX, top: box.y + box.h + 10 }
                      : box.y >= 78
                        ? { left: centerX, top: box.y - 58 }
                        : { left: centerX, bottom: 'calc(var(--android-safe-bottom, 0px) + 14px)' }
                  return (
                    <div className="m-capture-actions" style={style}>
                      <button
                        type="button"
                        className="m-btn m-btn-secondary m-btn-sm"
                        onTouchStart={(e) => e.stopPropagation()}
                        onClick={() => {
                          setCaptureStage('draw')
                          setCaptureMarquee(null)
                          captureDragRef.current = null
                        }}
                      >
                        重选
                      </button>
                      <button
                        type="button"
                        className="m-btn m-btn-secondary m-btn-sm"
                        onTouchStart={(e) => e.stopPropagation()}
                        onClick={() => {
                          setCaptureMarquee(null)
                          setCaptureStage('draw')
                          callbacksRef.current.onCancelCapture()
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="m-btn m-btn-primary m-btn-sm"
                        onTouchStart={(e) => e.stopPropagation()}
                        onClick={() => void confirmCaptureBox()}
                      >
                        确认识别
                      </button>
                    </div>
                  )
                })()}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
