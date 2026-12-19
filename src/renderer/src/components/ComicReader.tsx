import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  buildComicSpreads,
  findSpreadIndexForPage,
  stepComicSpread
} from '../../../shared/comicLayout'
import { HIGHLIGHT_COLOR_MAP } from '../../../shared/highlightColors'
import type {
  ComicChapter,
  ComicManifest,
  ComicPage,
  ComicViewPrefs,
  DocumentAnchor,
  NoteRecord
} from '../../../shared/types'
import {
  getDefaultComicPrefs,
  getStoredComicPrefs,
  resolveComicPrefs,
  saveComicPrefs
} from '../engine/comicPrefs'
import { calculateReadingPercent, getScrollReadingPercent } from '../engine/readingPercent'
import { useScrollSave } from '../engine/useScrollSave'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'
import type { PopoverSelectionPayload } from './SelectionPopover'

export interface ComicReaderHandle {
  zoomIn: () => void
  zoomOut: () => void
}

export interface ComicReaderProps {
  docId: string
  initialPage: number
  initialScrollPos: number
  notes: NoteRecord[]
  captureMode: boolean
  prefsNonce?: number
  prefs: ComicViewPrefs | null
  externalManifest?: ComicManifest | null
  actionsRef?: React.MutableRefObject<ComicReaderHandle | null>
  onPrefsInit: (prefs: ComicViewPrefs) => void
  onManifestLoaded: (manifest: ComicManifest) => void
  onPageRemap?: (pageRemap: Record<number, number>) => void
  onChapterLoadingChange?: (chapterId: string | null) => void
  onPageChange: (page: number, totalPages: number) => void
  onSaveScroll: (payload: { scrollPos: number; pdfPage: number; readingPercent: number }) => void
  onCancelCapture: () => void
  onSelection: (payload: PopoverSelectionPayload) => void
  onHoverNote: (note: NoteRecord, rect: DOMRect) => void
  onLeaveNote: () => void
  onNotice?: (message: string) => void
  jumpTarget: { noteId: string; anchor: Extract<DocumentAnchor, { kind: 'comic' }>; nonce: number } | null
  pageJumpRequest: { page?: number; chapterId?: string; nonce: number } | null
  onToggleChrome?: () => void
}

interface PageDimensions {
  width: number
  height: number
}

interface MarqueeBox {
  left: number
  top: number
  width: number
  height: number
}

const STRIP_VIRTUAL_WINDOW = 4
const CAPTURE_LONG_EDGE_MAX = 2048
const MIN_CAPTURE_PX = 16
const SCRUBBER_DEBOUNCE_MS = 150
const DEFAULT_ASPECT_RATIO = 1.414
const MIN_ZOOM = 0.5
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

function getComicPageUrl(
  docId: string,
  pageNumber: number,
  retryToken = 0,
  cacheKey?: string
): string {
  const base = `moonbeam-asset://files/comic/${encodeURIComponent(docId)}/${pageNumber}`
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
      img.crossOrigin = 'anonymous'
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
      img.src = getComicPageUrl(docId, page.index, 0, getRemotePageCacheKey(page))
    })

    if (remaining === 0) {
      finish()
    }
  })
}

export const ComicReader: React.FC<ComicReaderProps> = ({
  docId,
  initialPage,
  initialScrollPos,
  notes,
  captureMode,
  prefsNonce,
  prefs,
  externalManifest,
  actionsRef,
  onPrefsInit,
  onManifestLoaded,
  onPageRemap,
  onChapterLoadingChange,
  onPageChange,
  onSaveScroll,
  onCancelCapture,
  onSelection,
  onHoverNote,
  onLeaveNote,
  onNotice,
  jumpTarget,
  pageJumpRequest,
  onToggleChrome
}) => {
  const stageRef = useRef<HTMLDivElement>(null)
  const frameRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const prevFrameHeightsRef = useRef<Map<number, number>>(new Map())
  const lastObservedStageWidthRef = useRef<number>(0)
  const lastObservedZoomRef = useRef<number>(1)
  const suppressCompensationRef = useRef(false)
  const suppressClickRef = useRef(false)
  const preloadedUrlsRef = useRef<Set<string>>(new Set())
  const currentPageRef = useRef(Math.max(1, initialPage || 1))
  const scrubberTimerRef = useRef<number | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const pendingRestoreRef = useRef<{ page: number; scrollPos: number } | null>(null)
  const pendingZoomFocalRef = useRef<{
    focalXRatio: number
    focalYRatio: number
    contentXRatio: number
    contentYRatio: number
  } | null>(null)
  const initialRestoreRef = useRef({ docId, page: initialPage, scrollPos: initialScrollPos })
  if (initialRestoreRef.current.docId !== docId) {
    initialRestoreRef.current = { docId, page: initialPage, scrollPos: initialScrollPos }
  }
  const handledJumpNonceRef = useRef<number | null>(null)
  const handledPageJumpNonceRef = useRef<number | null>(null)
  const stripResizeObserverRef = useRef<ResizeObserver | null>(null)
  const observedFramesRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const prevModeRef = useRef<ComicViewPrefs['mode'] | null>(null)
  const activeDragCleanupRef = useRef<(() => void) | null>(null)

  const [manifest, setManifest] = useState<ComicManifest | null>(null)
  const manifestRef = useRef<ComicManifest | null>(null)
  manifestRef.current = manifest
  const prefsRef = useRef<ComicViewPrefs | null>(prefs)
  prefsRef.current = prefs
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
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 960, height: 720 })
  const [scrubberDraft, setScrubberDraft] = useState<number | null>(null)
  const [flashNoteId, setFlashNoteId] = useState<string | null>(null)
  const [altHeld, setAltHeld] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null)

  const saveScroll = useScrollSave((pos) => {
    onSaveScroll({
      scrollPos: pos.scrollPos,
      pdfPage: pos.pdfPage ?? currentPageRef.current,
      readingPercent: pos.readingPercent
    })
  })

  // Keep latest callbacks accessible without churning effects
  const callbacksRef = useRef({
    onPrefsInit,
    onManifestLoaded,
    onPageRemap,
    onChapterLoadingChange,
    onPageChange,
    onCancelCapture,
    onSelection,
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
      onNotice
    }
  }, [onPrefsInit, onManifestLoaded, onPageRemap, onChapterLoadingChange, onPageChange, onCancelCapture, onSelection, onNotice])

  // Persist prefs whenever updated by parent
  useEffect(() => {
    if (prefs) {
      saveComicPrefs(docId, prefs)
    }
  }, [docId, prefs, prefsNonce])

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
    prevModeRef.current = null
    handledJumpNonceRef.current = null
    handledPageJumpNonceRef.current = null
    setManifest(null)
    setLoadError(null)
    setDimensionsMap({})
    setLoadedPages({})
    setFailedPages({})
    setRetryTokens({})
    setZoom(1)
    pendingZoomFocalRef.current = null
    setScrubberDraft(null)
    setFlashNoteId(null)
    setMarquee(null)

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
      activeDragCleanupRef.current?.()
    }
  }, [docId])

  // Sync external manifest updates (e.g. from TopBar Sync or Cache/Sync Modal) without resetting zoom/position
  useEffect(() => {
    if (!externalManifest) return
    const prev = manifestRef.current
    if (!prev || prev === externalManifest) return

    const prevPage = prev.pages.find((p) => p.index === currentPageRef.current)

    // Preserve page caches for unchanged page identities; drop only shifted/replaced indices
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
      if (prefsRef.current?.mode === 'strip') {
        pendingChapterJumpRef.current = { page: targetPage }
      }
    }

    setManifest(externalManifest)
    callbacksRef.current.onPageChange(targetPage, total)
  }, [externalManifest])

  // Track stage viewport dimensions
  const stageReady = Boolean(manifest && prefs && !loadError && manifest.pages.length > 0)
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const updateSize = (): void => {
      setStageSize({
        width: Math.max(240, stage.clientWidth),
        height: Math.max(240, stage.clientHeight)
      })
    }
    updateSize()
    lastObservedStageWidthRef.current = stage.clientWidth
    const ro = new ResizeObserver(updateSize)
    ro.observe(stage)
    return () => ro.disconnect()
  }, [stageReady])

  // Track Alt key for region capture cursor/hint
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Alt') setAltHeld(true)
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === 'Alt') setAltHeld(false)
    }
    const onBlur = (): void => setAltHeld(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const pagesWithMeasuredDims = useMemo(() => {
    if (!manifest) return []
    return manifest.pages.map((p) => {
      const dims = dimensionsMap[p.index]
      return dims ? { ...p, width: dims.width, height: dims.height } : p
    })
  }, [manifest, dimensionsMap])

  const spreads = useMemo(() => {
    if (!prefs) return []
    return buildComicSpreads(pagesWithMeasuredDims, prefs)
  }, [pagesWithMeasuredDims, prefs])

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
      if (!manifest || totalPages === 0 || !prefs) return
      const clamped = clamp(Math.round(targetPage), 1, totalPages)
      const targetSpread =
        prefs.mode === 'double'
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

      if (prefs.mode === 'strip') {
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
    [manifest, prefs, saveScroll, scrollStripToPage, spreads, totalPages]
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
    if (prefs?.mode !== 'strip' && activeSpread && activeSpread.pageNumbers.length > 0) {
      const sortedPages = [...activeSpread.pageNumbers].sort((a, b) => a - b)
      for (const pageNum of sortedPages) {
        const nextUnloaded = unloadedNextAfterPage.get(pageNum)
        if (nextUnloaded) return nextUnloaded
      }
      return null
    }
    return unloadedNextAfterPage.get(currentPage) ?? null
  }, [activeSpread, currentPage, manifest, prefs?.mode, totalPages, unloadedNextAfterPage])

  const [scrubberVisible, setScrubberVisible] = useState(true)
  const scrubberIdleTimerRef = useRef<number | null>(null)
  const scrubberHoveredRef = useRef(false)
  const scrubberFocusedRef = useRef(false)
  const scrubberPinned = scrubberDraft !== null || (prefs?.mode !== 'strip' && activeUnloadedNextChapter !== null)
  const scrubberPinnedRef = useRef(scrubberPinned)
  scrubberPinnedRef.current = scrubberPinned
  const revealScrubber = useCallback(() => {
    setScrubberVisible(true)
    if (scrubberIdleTimerRef.current !== null) window.clearTimeout(scrubberIdleTimerRef.current)
    scrubberIdleTimerRef.current = window.setTimeout(() => {
      scrubberIdleTimerRef.current = null
      if (!scrubberHoveredRef.current && !scrubberFocusedRef.current && !scrubberPinnedRef.current) setScrubberVisible(false)
    }, 2400)
  }, [])
  useEffect(() => {
    revealScrubber()
    return () => {
      if (scrubberIdleTimerRef.current !== null) window.clearTimeout(scrubberIdleTimerRef.current)
    }
  }, [revealScrubber])
  useEffect(() => {
    if (prefs?.mode !== 'strip') revealScrubber()
  }, [currentPage, totalPages, prefs?.mode, revealScrubber])
  useEffect(() => {
    revealScrubber()
  }, [scrubberDraft, scrubberPinned, revealScrubber])
  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.currentTarget.getBoundingClientRect().bottom - e.clientY <= 104) revealScrubber()
  }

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
    if (!pending || !manifest || !prefs) return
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
      }, 1500)
    }
  }, [goToPage, manifest, prefs, spreads])

  const stepSpread = useCallback(
    (action: 'left' | 'right' | 'next' | 'prev') => {
      if (!prefs || spreads.length === 0) return
      const isForward =
        action === 'next' || (prefs.direction === 'ltr' ? action === 'right' : action === 'left')
      if (isForward && activeUnloadedNextChapter) {
        void ensureChapterLoadedRef.current(activeUnloadedNextChapter.id, { jump: true })
        return
      }
      const nextPage = stepComicSpread(currentPageRef.current, action, spreads, prefs.direction)
      if (nextPage !== currentPageRef.current) {
        goToPage(nextPage)
      }
    },
    [activeUnloadedNextChapter, goToPage, prefs, spreads]
  )

  // Restore initial scroll position / handle mode switching
  useLayoutEffect(() => {
    if (!manifest || !prefs) return
    const stage = stageRef.current
    if (!stage) return

    const pending = pendingRestoreRef.current
    if (pending) {
      pendingRestoreRef.current = null
      if (prefs.mode === 'strip') {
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
      prevModeRef.current = prefs.mode
      return
    }

    if (prevModeRef.current !== null && prevModeRef.current !== prefs.mode) {
      if (prefs.mode === 'strip') {
        window.requestAnimationFrame(() => scrollStripToPage(currentPageRef.current))
      } else {
        stage.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      }
    }
    prevModeRef.current = prefs.mode
  }, [manifest, prefs, scrollStripToPage])

  // Keep focal point anchored after zoom changes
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
    if (!stageReady || prefs?.mode !== 'strip') return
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
  }, [prefs?.mode, stageReady])

  // Observe only currently mounted strip page frames (±STRIP_VIRTUAL_WINDOW)
  useEffect(() => {
    const ro = stripResizeObserverRef.current
    if (!ro || !stageReady || prefs?.mode !== 'strip') return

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
  }, [currentPage, prefs?.mode, stageReady, totalPages])

  // Lookahead preloader for single/double mode (2-3 pages ahead)
  useEffect(() => {
    if (!manifest || !prefs || prefs.mode === 'strip' || totalPages === 0) return
    const anchorPage = activeSpread ? Math.max(...activeSpread.pageNumbers) : currentPage
    for (let offset = 1; offset <= 3; offset += 1) {
      const nextPage = anchorPage + offset
      if (nextPage > totalPages) break
      if (failedPages[nextPage]) continue
      const pageObj =
        manifest.pages[nextPage - 1]?.index === nextPage
          ? manifest.pages[nextPage - 1]
          : manifest.pages.find((p) => p.index === nextPage)
      const url = getComicPageUrl(
        docId,
        nextPage,
        retryTokens[nextPage] ?? 0,
        getRemotePageCacheKey(pageObj)
      )
      if (preloadedUrlsRef.current.has(url)) continue
      preloadedUrlsRef.current.add(url)
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.src = url
    }
  }, [activeSpread, currentPage, docId, failedPages, manifest, prefs, retryTokens, totalPages])

  // Handle jumpTarget (note highlight jump + flash)
  useEffect(() => {
    if (!manifest || !prefs || !jumpTarget || jumpTarget.anchor.kind !== 'comic') return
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
    setFlashNoteId(jumpTarget.noteId)
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
    }
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null
      setFlashNoteId(null)
    }, 1500)
  }, [jumpTarget, manifest, prefs, stageReady])

  // Handle external pageJumpRequest (supports both page numbers and lazy chapterId jumps)
  useEffect(() => {
    if (!manifest || !prefs || !pageJumpRequest) return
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
  }, [manifest, pageJumpRequest, prefs, loadingChapterId])

  // Keyboard navigation & Escape cancel capture
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (document.querySelector('.modal-backdrop')) return
      if (e.key === 'Escape' && captureMode) {
        e.preventDefault()
        callbacksRef.current.onCancelCapture()
        return
      }
      if (!prefs || prefs.mode === 'strip' || totalPages === 0) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]')) {
        return
      }
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return

      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        stepSpread('left')
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        stepSpread('right')
      } else if (e.key === 'PageUp') {
        e.preventDefault()
        stepSpread('prev')
      } else if (e.key === 'PageDown') {
        e.preventDefault()
        stepSpread('next')
      } else if (e.key === ' ') {
        e.preventDefault()
        stepSpread(e.shiftKey ? 'prev' : 'next')
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [captureMode, prefs, stepSpread, totalPages])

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

  const applyToolbarZoom = useCallback(
    (factor: number) => {
      const stage = stageRef.current
      if (!stage) return
      const next = Number(clamp(zoomRef.current * factor, MIN_ZOOM, MAX_ZOOM).toFixed(3))
      if (next === zoomRef.current) return
      const rect = stage.getBoundingClientRect()
      captureFocalPoint(stage, rect.left + rect.width * 0.5, rect.top + rect.height * 0.5)
      setZoom(next)
    },
    [captureFocalPoint]
  )

  useLayoutEffect(() => {
    if (!actionsRef) return
    actionsRef.current = {
      zoomIn: () => applyToolbarZoom(1.15),
      zoomOut: () => applyToolbarZoom(1 / 1.15)
    }
    return () => {
      actionsRef.current = null
    }
  }, [actionsRef, applyToolbarZoom])

  // Ctrl/Cmd + wheel zoom
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      const next = Number(clamp(zoomRef.current * factor, MIN_ZOOM, MAX_ZOOM).toFixed(3))
      if (next !== zoomRef.current) {
        captureFocalPoint(stage, e.clientX, e.clientY)
        setZoom(next)
      }
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [captureFocalPoint, stageReady])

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
    if (!stage || !manifest || !prefs || prefs.mode !== 'strip') return
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      const curStage = stageRef.current
      if (!curStage || !prefs || prefs.mode !== 'strip') return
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
  }, [findCurrentStripPage, manifest, prefs, saveScroll, totalPages, unloadedNextAfterPage])

  const finalizeRegionCapture = useCallback(
    async (
      targetImg: HTMLImageElement,
      box: MarqueeBox
    ): Promise<void> => {
      if (box.width < MIN_CAPTURE_PX || box.height < MIN_CAPTURE_PX) return
      if (!targetImg.complete || targetImg.naturalWidth <= 0 || targetImg.naturalHeight <= 0) return

      const imgRect = targetImg.getBoundingClientRect()
      if (imgRect.width <= 0 || imgRect.height <= 0) return

      const normX = clamp((box.left - imgRect.left) / imgRect.width, 0, 1)
      const normY = clamp((box.top - imgRect.top) / imgRect.height, 0, 1)
      const normW = clamp(box.width / imgRect.width, 0, 1 - normX)
      const normH = clamp(box.height / imgRect.height, 0, 1 - normY)
      if (normW <= 0 || normH <= 0) return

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
      if (!ctx) return

      try {
        ctx.drawImage(targetImg, srcX, srcY, srcW, srcH, 0, 0, outW, outH)
        const dataUrl = canvas.toDataURL('image/png')
        const imagePath = await window.api.saveCapture(dataUrl)

        const pageNumber = Number(targetImg.dataset.comicPage)
        const pageChapterId =
          targetImg.dataset.comicChapterId ||
          manifestRef.current?.pages.find((p) => p.index === pageNumber)?.chapterId
        const normRect = {
          x: Number(normX.toFixed(4)),
          y: Number(normY.toFixed(4)),
          w: Number(normW.toFixed(4)),
          h: Number(normH.toFixed(4))
        }

        callbacksRef.current.onSelection({
          kind: 'capture',
          quote: '',
          surroundingExplain: '',
          surroundingTranslate: '',
          imagePath,
          imageDataUrl: dataUrl,
          captureAnchor: {
            element: targetImg,
            rect: { left: normRect.x, top: normRect.y, width: normRect.w, height: normRect.h },
            normalized: true
          },
          anchor: {
            kind: 'comic',
            pageNumber,
            ...(pageChapterId ? { chapterId: pageChapterId } : {}),
            rects: [normRect],
            imagePath
          },
          rect: {
            left: box.left,
            top: box.top,
            right: box.left + box.width,
            bottom: box.top + box.height
          }
        })
      } catch (err) {
        const msg = err instanceof Error && err.message ? err.message : '区域截图失败'
        callbacksRef.current.onNotice?.(`区域截图失败：${msg}`)
      }
    },
    []
  )

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const targetEl = e.target as HTMLElement
    if (
      targetEl.closest(
        '.comic-bottom-scrubber, .comic-retry-btn, .comic-note-box, .comic-chapter-boundary, .comic-next-chapter-btn, .comic-scrubber-next-btn'
      )
    ) {
      return
    }

    const stage = stageRef.current
    if (!stage) return

    // Region crop capture when Alt+Drag or captureMode is active
    if (captureMode || e.altKey) {
      const frameEl = targetEl.closest('.comic-page-frame') as HTMLElement | null
      const imgEl =
        frameEl?.querySelector<HTMLImageElement>('img[data-comic-page]') ??
        Array.from(stage.querySelectorAll<HTMLImageElement>('img[data-comic-page]')).find((img) => {
          const r = img.getBoundingClientRect()
          return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
        }) ??
        null

      if (!imgEl || !imgEl.complete || imgEl.naturalWidth <= 0) return

      e.preventDefault()
      e.stopPropagation()

      const imgRect = imgEl.getBoundingClientRect()
      const startX = clamp(e.clientX, imgRect.left, imgRect.right)
      const startY = clamp(e.clientY, imgRect.top, imgRect.bottom)
      let currentBox: MarqueeBox = { left: startX, top: startY, width: 0, height: 0 }
      setMarquee(currentBox)

      const onMove = (ev: MouseEvent): void => {
        const curRect = imgEl.getBoundingClientRect()
        const curX = clamp(ev.clientX, curRect.left, curRect.right)
        const curY = clamp(ev.clientY, curRect.top, curRect.bottom)
        currentBox = {
          left: Math.min(startX, curX),
          top: Math.min(startY, curY),
          width: Math.abs(curX - startX),
          height: Math.abs(curY - startY)
        }
        setMarquee(currentBox)
      }

      const cleanup = (): void => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        window.removeEventListener('blur', onBlur)
        activeDragCleanupRef.current = null
      }

      const onBlur = (): void => {
        cleanup()
        setMarquee(null)
      }

      const onUp = (): void => {
        cleanup()
        setMarquee(null)
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
        void finalizeRegionCapture(imgEl, currentBox)
      }

      activeDragCleanupRef.current?.()
      activeDragCleanupRef.current = cleanup
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
      window.addEventListener('blur', onBlur)
      return
    }

    // Pan drag when zoomed > 1x
    if (zoom > 1.01) {
      e.preventDefault()
      const startX = e.clientX
      const startY = e.clientY
      const startScrollLeft = stage.scrollLeft
      const startScrollTop = stage.scrollTop
      let moved = false

      const onMove = (ev: MouseEvent): void => {
        const dx = ev.clientX - startX
        const dy = ev.clientY - startY
        if (!moved && Math.hypot(dx, dy) > 4) {
          moved = true
          setIsPanning(true)
        }
        if (moved) {
          stage.scrollLeft = startScrollLeft - dx
          stage.scrollTop = startScrollTop - dy
        }
      }

      const cleanup = (): void => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        window.removeEventListener('blur', onBlur)
        setIsPanning(false)
        activeDragCleanupRef.current = null
      }

      const onBlur = (): void => {
        cleanup()
      }

      const onUp = (): void => {
        cleanup()
        if (moved) {
          suppressClickRef.current = true
          window.setTimeout(() => {
            suppressClickRef.current = false
          }, 0)
        }
      }

      activeDragCleanupRef.current?.()
      activeDragCleanupRef.current = cleanup
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
      window.addEventListener('blur', onBlur)
    }
  }

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (suppressClickRef.current || captureMode || e.altKey) return
    if (!prefs || prefs.mode === 'strip') return

    const targetEl = e.target as HTMLElement
    if (
      targetEl.closest(
        '.comic-bottom-scrubber, .comic-retry-btn, .comic-note-box, .comic-chapter-boundary, .comic-next-chapter-btn, .comic-scrubber-next-btn'
      )
    ) {
      return
    }

    const stage = stageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    if (rect.width <= 0) return

    const relX = (e.clientX - rect.left) / rect.width
    if (relX < 0.3) {
      stepSpread('left')
    } else if (relX > 0.7) {
      stepSpread('right')
    } else {
      onToggleChrome?.()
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
      <div className="comic-note-layer">
        {pageNotes.map((note) => {
          if (note.anchor?.kind !== 'comic') return null
          const swatch = HIGHLIGHT_COLOR_MAP[note.highlightColor]?.swatch ?? HIGHLIGHT_COLOR_MAP.amber.swatch
          return note.anchor.rects.map((r, idx) => (
            <div
              key={`${note.id}-${idx}`}
              className={`comic-note-box ${flashNoteId === note.id ? 'is-flashing' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
                '--note-color': swatch
              } as React.CSSProperties}
              onMouseEnter={(ev) => onHoverNote(note, ev.currentTarget.getBoundingClientRect())}
              onMouseLeave={onLeaveNote}
              onClick={(ev) => {
                ev.stopPropagation()
                onHoverNote(note, ev.currentTarget.getBoundingClientRect())
              }}
            />
          ))
        })}
      </div>
    )
  }

  const renderFailedPage = (pageNumber: number, widthStyle?: React.CSSProperties): React.ReactNode => (
    <div className="comic-page-placeholder comic-page-error" style={widthStyle}>
      <span>第 {pageNumber} 页图片加载失败</span>
      <button
        type="button"
        className="comic-retry-btn"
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
    if (prefs?.fitMode === 'width') {
      return Math.max(160, Math.round(stageSize.width * zoom))
    }
    const baseWidth = Math.min(stageSize.width, dims?.width ?? 900)
    return Math.max(160, Math.round(baseWidth * zoom))
  }

  const getSpreadPageDimensions = (page: ComicPage, isDouble: boolean): { width?: number; height?: number; maxWidth: number; maxHeight?: number } => {
    const availW = Math.max(200, stageSize.width - 32)
    const availH = Math.max(200, stageSize.height - 76)
    const perPageAvailW = isDouble ? Math.floor(availW / 2) : availW
    const dims = dimensionsMap[page.index]

    if (!dims) {
      return {
        maxWidth: Math.round(perPageAvailW * zoom),
        maxHeight: prefs?.fitMode === 'contain' ? Math.round(availH * zoom) : undefined
      }
    }

    if (prefs?.fitMode === 'width') {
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
      <div className="reader-stage comic-stage">
        <div className="comic-status-message">加载漫画失败：{loadError}</div>
      </div>
    )
  }

  if (!manifest || !prefs) {
    return (
      <div className="reader-stage comic-stage">
        <div className="comic-status-message">正在加载漫画…</div>
      </div>
    )
  }

  if (manifest.pages.length === 0) {
    const firstUnloaded = manifest.chapters.find((ch) => ch.pagesLoaded === false) ?? null
    const loadingChapterTitle = loadingChapterId
      ? manifest.chapters.find((ch) => ch.id === loadingChapterId)?.title
      : undefined
    return (
      <div className="reader-stage comic-stage">
        <div className="comic-status-message">
          {loadingChapterId ? (
            <>
              <RefreshCw size={18} className="comic-spin" aria-hidden="true" />
              <span>正在加载章节{loadingChapterTitle ? `「${loadingChapterTitle}」` : ''}…</span>
            </>
          ) : firstUnloaded ? (
            <>
              <span>当前章节尚未展开页面</span>
              <button
                type="button"
                className="comic-next-chapter-btn"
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

  const isStrip = prefs.mode === 'strip'
  const isCaptureActive = captureMode || altHeld
  const isScrubberShown = !isCaptureActive && (scrubberVisible || scrubberPinned)
  const loadingChapterTitle = loadingChapterId
    ? manifest.chapters.find((ch) => ch.id === loadingChapterId)?.title
    : undefined
  const stageClassName = [
    'reader-stage',
    'comic-stage',
    isStrip ? 'is-strip-mode' : '',
    isCaptureActive ? 'is-capture-mode' : '',
    !isCaptureActive && zoom > 1.01 ? (isPanning ? 'is-panning' : 'is-pannable') : ''
  ]
    .filter(Boolean)
    .join(' ')

  const sliderValue = scrubberDraft ?? currentPage

  return (
    <div
      ref={stageRef}
      className={stageClassName}
      tabIndex={0}
      onScroll={handleStageScroll}
      onMouseDown={handleStageMouseDown}
      onMouseMove={handleStageMouseMove}
      onClick={handleStageClick}
    >
      {isCaptureActive && (
        <div className="reader-capture-overlay">
          <div className="reader-capture-hint">拖拽框选漫画区域以翻译或解释对白（Esc 取消）</div>
        </div>
      )}

      {loadingChapterId && (
        <div className="comic-chapter-loading-banner" role="status" aria-live="polite">
          <RefreshCw size={13} className="comic-spin" aria-hidden="true" />
          <span>正在加载章节{loadingChapterTitle ? `「${loadingChapterTitle}」` : ''}…</span>
        </div>
      )}

      {isStrip ? (
        <div className="comic-strip-stack">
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
                className="comic-page-frame"
                style={{ width: targetWidth, minHeight: estimatedHeight }}
              >
                <div
                  className="comic-page-placeholder"
                  style={{ width: '100%', minHeight: estimatedHeight }}
                >
                  第 {page.index} 页
                </div>
              </div>
            ) : (
              <div
                ref={(el) => registerFrameRef(page.index, el)}
                data-comic-page={page.index}
                className="comic-page-frame"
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
                      src={getComicPageUrl(docId, page.index, retryToken, getRemotePageCacheKey(page))}
                      crossOrigin="anonymous"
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
                    className="comic-chapter-boundary"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <div className="comic-chapter-boundary-copy">
                      <span className="comic-chapter-boundary-label">本话结束 · 下一话尚未展开</span>
                      <span className="comic-chapter-boundary-title" title={nextUnloaded.title}>
                        {nextUnloaded.title}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="comic-next-chapter-btn"
                      disabled={Boolean(loadingChapterId)}
                      onClick={() => void ensureChapterLoaded(nextUnloaded.id, { jump: true })}
                    >
                      {loadingChapterId === nextUnloaded.id ? (
                        <>
                          <RefreshCw size={13} className="comic-spin" aria-hidden="true" />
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
        <div className="comic-spread-stage">
          {activeSpread && (
            <div className="comic-spread-pair" style={{ margin: 'auto' }}>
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
                    className="comic-page-frame"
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
                          src={getComicPageUrl(docId, page.index, retryToken, getRemotePageCacheKey(page))}
                          crossOrigin="anonymous"
                          alt={page.name}
                          draggable={false}
                          style={
                            sizing.width && sizing.height
                              ? { width: sizing.width, height: sizing.height, maxWidth: 'none' }
                              : {
                                  maxWidth: sizing.maxWidth,
                                  maxHeight: sizing.maxHeight,
                                  width: prefs.fitMode === 'width' ? sizing.maxWidth : 'auto'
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

      {marquee && marquee.width > 0 && marquee.height > 0 && (
        <div
          className="comic-capture-marquee"
          style={{
            left: marquee.left,
            top: marquee.top,
            width: marquee.width,
            height: marquee.height
          }}
        />
      )}

      <div
        className={`comic-bottom-scrubber${isScrubberShown ? '' : ' is-idle'}`}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onMouseEnter={() => {
          scrubberHoveredRef.current = true
          revealScrubber()
        }}
        onMouseLeave={() => {
          scrubberHoveredRef.current = false
          revealScrubber()
        }}
        onFocus={() => {
          scrubberFocusedRef.current = true
          revealScrubber()
        }}
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          scrubberFocusedRef.current = false
          revealScrubber()
        }}
      >
        <input
          type="range"
          min={1}
          max={totalPages}
          value={sliderValue}
          disabled={totalPages <= 1}
          aria-label="漫画页码进度条"
          onChange={handleScrubberChange}
        />
        <span className="comic-scrubber-label">
          {sliderValue} / {totalPages}
        </span>
        {!isStrip && activeUnloadedNextChapter && (
          <button
            type="button"
            className="comic-scrubber-next-btn"
            disabled={Boolean(loadingChapterId)}
            title={`展开并跳转到「${activeUnloadedNextChapter.title}」`}
            onClick={() => void ensureChapterLoaded(activeUnloadedNextChapter.id, { jump: true })}
          >
            {loadingChapterId === activeUnloadedNextChapter.id ? (
              <>
                <RefreshCw size={11} className="comic-spin" aria-hidden="true" />
                加载中…
              </>
            ) : (
              '加载下一话'
            )}
          </button>
        )}
      </div>
    </div>
  )
}
