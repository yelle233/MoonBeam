import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  DocChunkInput,
  DocFormat,
  DocumentAnchor,
  DocumentEvidence,
  NoteRecord,
  ReadingPosition,
  SiteNeighbors,
  TocItem
} from '../../shared/types'
import { computeViewportChunkIndex, locateEvidenceInSections } from '../../renderer/src/engine/evidenceLocator'
import {
  applyFlowHighlights,
  buildFlowAnchor,
  jumpToFlowAnchor,
  resolveFlowAnchorForSections,
  resolveFlowNotesForSections
} from '../../renderer/src/engine/anchorUtils'
import {
  classifyHorizontalSwipe,
  classifyTapZone,
  collectStageLineTops,
  computeFlowPageMetrics,
  computePrevPageScrollTop,
  computeSnappedNextScrollTop,
  type PageTurnDirection
} from '../../renderer/src/engine/flowPager'
import { extractSurroundingContext, parseFlowDocument, type MarkdownRenderHooks } from '../../renderer/src/engine/docParser'
import {
  applyFindHighlights,
  clearFindHighlights,
  searchFlowSections,
  type FlowFindMatch
} from '../../renderer/src/engine/findInDocument'
import {
  buildHeightMetrics,
  computeVisibleRange,
  DEFAULT_HYSTERESIS_PX,
  findSectionForBlockIndex,
  findSectionForHeadingId,
  VIRTUALIZE_MIN_SECTIONS,
  type FlowHeightMetrics,
  type FlowVirtualSection,
  type FlowVisibleRange
} from '../../renderer/src/engine/flowVirtualizer'
import type { TextEncodingOption } from '../../shared/textEncoding'
import { renderMermaidInContainer, useDocumentTheme, type DocumentTheme } from '../../renderer/src/engine/mermaidRenderer'
import { getRestoredScrollTop, getScrollReadingPercent } from '../../renderer/src/engine/readingPercent'
import { useScrollSave } from '../../renderer/src/engine/useScrollSave'
import { resolveMobileAssetUrl } from '../nativeBridge'
import {
  computeFlowZoomAnchor,
  computeFlowZoomScroll,
  scaleMeasuredHeights,
  type FlowZoomAnchor
} from '../../renderer/src/engine/zoomAnchor'

export interface MobileTextSelection {
  quote: string
  anchor: DocumentAnchor
  surroundingTranslate: string
  surroundingExplain: string
}

export interface MobileFindState {
  open: boolean
  query: string
  caseSensitive: boolean
  activeIndex: number
  jumpNonce: number
}

interface MobileFlowReaderProps {
  docId: string
  format: Exclude<DocFormat, 'pdf'>
  fontSize: number
  readerFontFamily: string
  initialScrollPos: number
  initialReadingPercent: number | null
  notes: NoteRecord[]
  jumpTarget: { anchor: DocumentAnchor; noteId?: string; nonce: number } | null
  tocJumpTarget: { headingId: string; nonce: number } | null
  encoding?: TextEncodingOption
  markdownHooks?: MarkdownRenderHooks
  findState?: MobileFindState
  onFindMatchesChange?: (total: number) => void
  onEncodingDetected?: (encoding: string) => void
  onParsed: (toc: TocItem[], chunks: DocChunkInput[]) => void
  onSelectText: (payload: MobileTextSelection | null) => void
  onNoteTap: (noteId: string) => void
  onCenterTap: () => void
  onScrollSave: (position: ReadingPosition) => void
  evidenceJumpTarget?: { docId: string; evidence: DocumentEvidence; nonce: number } | null
  onEvidenceJumpResult?: (nonce: number, result: { ok: boolean; reason?: 'removed' | 'changed' }) => void
  onCurrentChunkChange?: (chunkIndex: number) => void
  siteNeighbors?: SiteNeighbors | null
  onOpenSitePage?: (docId: string, fragment?: string, siteUrl?: string) => void
  sourceRemoved?: boolean
  onSiteLinkMissing?: (siteUrl: string | null) => void
}

const SITE_ANCHOR_PREFIX = 'site-anchor-'
const EMPTY_NOTES: NoteRecord[] = []
const EMPTY_FIND_MATCHES: FlowFindMatch[] = []

function rewriteAssetImgs(container: HTMLElement): void {
  container.querySelectorAll<HTMLImageElement>('img[src^="moonbeam-asset://"]').forEach((img) => {
    const raw = img.getAttribute('src')
    if (raw) img.src = resolveMobileAssetUrl(raw)
  })
}

const MobileVirtualSection: React.FC<{
  section: FlowVirtualSection
  notes: NoteRecord[]
  layoutKey: string
  theme: DocumentTheme
  findMatches: FlowFindMatch[]
  findActiveIndex: number
  onMeasure: (index: number, height: number) => void
}> = React.memo(({ section, notes, layoutKey, theme, findMatches, findActiveIndex, onMeasure }) => {
  const elRef = useRef<HTMLDivElement>(null)
  const writtenHtmlRef = useRef<string | null>(null)
  const onMeasureRef = useRef(onMeasure)
  onMeasureRef.current = onMeasure

  useLayoutEffect(() => {
    const el = elRef.current
    if (!el) return
    if (writtenHtmlRef.current !== section.html) {
      el.innerHTML = section.html
      rewriteAssetImgs(el)
      writtenHtmlRef.current = section.html
    }
    clearFindHighlights(el)
    applyFlowHighlights(el, notes)
    applyFindHighlights(el, findMatches, findActiveIndex)
  }, [section.html, notes, findMatches, findActiveIndex])

  useEffect(() => {
    let cancelled = false
    void renderMermaidInContainer(elRef.current, theme, () => cancelled)
    return () => {
      cancelled = true
    }
  }, [section.html, theme])

  useLayoutEffect(() => {
    const el = elRef.current
    if (!el) return
    const measure = (): void => {
      const h = Math.round(el.getBoundingClientRect().height || el.offsetHeight)
      if (h > 0) onMeasureRef.current(section.index, h)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [section.index, section.html, layoutKey])

  return <div ref={elRef} className="flow-vsection" data-section-index={section.index} />
})

MobileVirtualSection.displayName = 'MobileVirtualSection'

export const MobileFlowReader: React.FC<MobileFlowReaderProps> = ({
  docId,
  format,
  fontSize,
  readerFontFamily,
  initialScrollPos,
  initialReadingPercent,
  notes,
  jumpTarget,
  tocJumpTarget,
  encoding,
  markdownHooks,
  findState,
  onFindMatchesChange,
  onEncodingDetected,
  onParsed,
  onSelectText,
  onNoteTap,
  onCenterTap,
  onScrollSave,
  evidenceJumpTarget,
  onEvidenceJumpResult,
  onCurrentChunkChange,
  siteNeighbors,
  onOpenSitePage,
  sourceRemoved,
  onSiteLinkMissing
}) => {
  const onEvidenceJumpResultRef = useRef(onEvidenceJumpResult)
  onEvidenceJumpResultRef.current = onEvidenceJumpResult
  const onCurrentChunkChangeRef = useRef(onCurrentChunkChange)
  onCurrentChunkChangeRef.current = onCurrentChunkChange
  const handledEvidenceNonceRef = useRef<number | null>(null)
  const handledTocNonceRef = useRef<number | null>(null)
  const lastChunkIndexRef = useRef<number | null>(null)
  const [flashBlock, setFlashBlock] = useState<number | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const proseRef = useRef<HTMLDivElement>(null)
  const chunksRef = useRef<DocChunkInput[]>([])
  const [html, setHtml] = useState('')
  const [sections, setSections] = useState<FlowVirtualSection[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [viewportHeight, setViewportHeight] = useState(720)
  const [stageWidth, setStageWidth] = useState(360)
  const [metricsVersion, setMetricsVersion] = useState(0)
  const [pinnedSectionIndex, setPinnedSectionIndex] = useState<number | null>(null)
  const [jumpSeq, setJumpSeq] = useState(0)
  const [visibleRange, setVisibleRange] = useState<FlowVisibleRange>({
    startIndex: 0,
    endIndex: -1,
    topSpacerHeight: 0,
    bottomSpacerHeight: 0
  })
  const [turnDirection, setTurnDirection] = useState<PageTurnDirection | null>(null)
  const swipeStartRef = useRef<{ x: number; y: number; at: number } | null>(null)
  const lastSwipeTurnAtRef = useRef(0)
  const turnAnimTimerRef = useRef<number | null>(null)

  const saveScroll = useScrollSave(onScrollSave)
  const theme = useDocumentTheme()
  const scrollRatioRef = useRef(0)
  const hasRestoredInitialScrollRef = useRef(false)
  const initialScrollPosRef = useRef(initialScrollPos)
  const initialReadingPercentRef = useRef(initialReadingPercent)
  const saveScrollRef = useRef(saveScroll)
  const notesRef = useRef(notes)
  const onSelectTextRef = useRef(onSelectText)
  const measuredHeightsRef = useRef<Map<number, number>>(new Map())
  const metricsRef = useRef<FlowHeightMetrics>({ heights: [], offsets: [], totalHeight: 0 })
  const measureRafRef = useRef<number | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const isProgrammaticScrollRef = useRef(false)
  const visibleRangeRef = useRef<FlowVisibleRange>({
    startIndex: 0,
    endIndex: -1,
    topSpacerHeight: 0,
    bottomSpacerHeight: 0
  })
  const compensatedScrollTopRef = useRef<number | null>(null)
  const prevLayoutKeyRef = useRef<string | null>(null)
  const prevLayoutMetricsRef = useRef<{ fontSize: number; contentWidth: number } | null>(null)
  const zoomLockRef = useRef<{ anchor: FlowZoomAnchor; timerId: number | null } | null>(null)
  const pendingScrollTopRef = useRef<{
    top: number
    isInitial: boolean
    expectedRange: FlowVisibleRange
  } | null>(null)
  const pendingJumpRef = useRef<
    | { kind: 'toc'; headingId: string; secIdx: number; nonce: number }
    | { kind: 'evidence'; blockIndex: number; secIdx: number; nonce: number }
    | {
        kind: 'note'
        anchor: Extract<DocumentAnchor, { kind: 'flow' }>
        noteId?: string
        secIdx: number
        nonce: number
      }
    | null
  >(null)

  const effectiveNotes = useMemo(
    () => resolveFlowNotesForSections(sections, notes),
    [sections, notes]
  )

  initialScrollPosRef.current = initialScrollPos
  initialReadingPercentRef.current = initialReadingPercent
  saveScrollRef.current = saveScroll
  notesRef.current = effectiveNotes
  onSelectTextRef.current = onSelectText

  const isVirtualized = sections.length > VIRTUALIZE_MIN_SECTIONS
  const layoutKey = `${fontSize}|${stageWidth}|${readerFontFamily}`
  const effectiveContentWidth = Math.max(240, stageWidth - 36)

  // #71: capture the exact zoom/layout anchor during render while the DOM still
  // carries the OLD layout, and rescale measured heights before metrics recompute.
  if (
    hasRestoredInitialScrollRef.current &&
    !loading &&
    !loadError &&
    prevLayoutKeyRef.current !== null &&
    prevLayoutKeyRef.current !== layoutKey
  ) {
    const stage = stageRef.current
    const prose = proseRef.current
    if (stage && prose) {
      const stageRect = stage.getBoundingClientRect()
      let anchor: FlowZoomAnchor | null = zoomLockRef.current?.anchor ?? null
      if (!anchor) {
        const blocks: Array<{ blockIndex: number; sectionIndex: number; top: number; height: number }> = []
        for (const el of Array.from(prose.querySelectorAll('[data-block-index]')) as HTMLElement[]) {
          const rect = el.getBoundingClientRect()
          if (rect.bottom < stageRect.top - 200 || rect.top > stageRect.bottom + 200) continue
          const sectionEl = el.closest('.flow-vsection[data-section-index]') as HTMLElement | null
          blocks.push({
            blockIndex: Number(el.getAttribute('data-block-index') ?? '0'),
            sectionIndex: sectionEl ? Number(sectionEl.getAttribute('data-section-index') ?? '0') : 0,
            top: rect.top,
            height: rect.height
          })
        }
        anchor = computeFlowZoomAnchor(
          { left: stageRect.left, top: stageRect.top, width: stage.clientWidth, height: stage.clientHeight },
          blocks,
          null
        )
      }
      if (anchor) {
        zoomLockRef.current = { anchor, timerId: zoomLockRef.current?.timerId ?? null }
      }
      if (isVirtualized && prevLayoutMetricsRef.current) {
        scaleMeasuredHeights(measuredHeightsRef.current, prevLayoutMetricsRef.current, {
          fontSize,
          contentWidth: effectiveContentWidth
        })
      }
    }
  }
  prevLayoutKeyRef.current = layoutKey
  prevLayoutMetricsRef.current = { fontSize, contentWidth: effectiveContentWidth }

  const metrics = useMemo(() => {
    void metricsVersion
    return buildHeightMetrics(sections, measuredHeightsRef.current, {
      fontSize,
      contentWidth: Math.max(240, stageWidth - 36)
    })
  }, [sections, fontSize, stageWidth, metricsVersion])
  metricsRef.current = metrics

  // ---- In-document find (#42) ----
  const findQuery = findState?.open ? findState.query.trim() : ''
  const findMatches = useMemo<FlowFindMatch[]>(() => {
    if (!findQuery || sections.length === 0) return []
    return searchFlowSections(sections, findQuery, findState?.caseSensitive ?? false)
  }, [findQuery, findState?.caseSensitive, sections])

  const findMatchesRef = useRef<FlowFindMatch[]>([])
  const findActiveIndexRef = useRef(-1)
  findMatchesRef.current = findMatches
  findActiveIndexRef.current = findState?.activeIndex ?? -1

  useEffect(() => {
    onFindMatchesChange?.(findQuery ? findMatches.length : 0)
  }, [findQuery, findMatches.length, onFindMatchesChange])

  const findMatchesBySection = useMemo(() => {
    const map = new Map<number, FlowFindMatch[]>()
    if (findMatches.length === 0) return map
    for (const m of findMatches) {
      const list = map.get(m.sectionIndex)
      if (list) list.push(m)
      else map.set(m.sectionIndex, [m])
    }
    return map
  }, [findMatches])

  const scrollFindMarkIntoCenter = useCallback((el: Element): void => {
    const stage = stageRef.current
    if (!stage) return
    const stageRect = stage.getBoundingClientRect()
    const targetRect = el.getBoundingClientRect()
    const desired = Math.max(
      0,
      targetRect.top - stageRect.top + stage.scrollTop - stageRect.height / 2 + targetRect.height / 2
    )
    stage.scrollTo({ top: desired, behavior: 'smooth' })
  }, [])

  // Jump to active match (pins & mounts its section first when virtualized)
  useEffect(() => {
    if (!findState?.open || !findQuery) return
    const match = findMatches[findState.activeIndex]
    if (!match) return
    const prose = proseRef.current
    if (!prose) return
    const existing = prose.querySelector(`mark.mb-find-hit[data-find-index="${match.globalIndex}"]`)
    if (existing) {
      scrollFindMarkIntoCenter(existing)
      return
    }
    if (!isVirtualized) return
    let secIdx = findSectionForBlockIndex(sections, match.blockIndex)
    if (secIdx < 0) secIdx = match.sectionIndex
    if (secIdx < 0) return
    const stage = stageRef.current
    if (stage) {
      const proseTop = prose.offsetTop
      isProgrammaticScrollRef.current = true
      stage.scrollTo({
        top: Math.max(0, proseTop + (metricsRef.current.offsets[secIdx] ?? 0) - 68),
        behavior: 'instant'
      })
    }
    setPinnedSectionIndex(secIdx)
    setJumpSeq((n) => n + 1)
    let frames = 0
    const retry = (): void => {
      frames += 1
      const el = proseRef.current?.querySelector(
        `mark.mb-find-hit[data-find-index="${match.globalIndex}"]`
      )
      if (el) {
        scrollFindMarkIntoCenter(el)
        isProgrammaticScrollRef.current = false
        setPinnedSectionIndex(null)
        return
      }
      if (frames < 30) requestAnimationFrame(retry)
      else {
        isProgrammaticScrollRef.current = false
        setPinnedSectionIndex(null)
      }
    }
    requestAnimationFrame(retry)
  }, [
    findState?.open,
    findState?.activeIndex,
    findState?.jumpNonce,
    findQuery,
    findMatches,
    isVirtualized,
    sections,
    scrollFindMarkIntoCenter
  ])


  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const updateSize = (): void => {
      if (stage.clientHeight > 0) setViewportHeight(stage.clientHeight)
      if (stage.clientWidth > 0) setStageWidth(stage.clientWidth)
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(stage)
    return () => {
      observer.disconnect()
      if (measureRafRef.current !== null) cancelAnimationFrame(measureRafRef.current)
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current)
    }
  }, [])

  // Touch-friendly debounced selectionchange listener for Android drag handles
  useEffect(() => {
    let timer: number | null = null
    const handleSelectionChange = (): void => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const activeEl = document.activeElement as HTMLElement | null
        if (
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            Boolean(activeEl.closest('.m-sheet-backdrop')) ||
            Boolean(activeEl.closest('.m-selection-bar')))
        ) {
          return
        }
        const container = proseRef.current
        const sel = window.getSelection()
        if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
          onSelectTextRef.current(null)
          return
        }
        const built = buildFlowAnchor(container, sel)
        if (!built || !built.quote.trim()) {
          onSelectTextRef.current(null)
          return
        }
        const chunks = chunksRef.current
        onSelectTextRef.current({
          quote: built.quote,
          anchor: built.anchor,
          surroundingTranslate: extractSurroundingContext(chunks, built.quote, 'translate'),
          surroundingExplain: extractSurroundingContext(chunks, built.quote, 'explain')
        })
      }, 240)
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('selectionchange', handleSelectionChange)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setHtml('')
    setSections([])
    setVisibleRange({ startIndex: 0, endIndex: -1, topSpacerHeight: 0, bottomSpacerHeight: 0 })
    measuredHeightsRef.current.clear()
    setPinnedSectionIndex(null)
    pendingJumpRef.current = null
    pendingScrollTopRef.current = null
    isProgrammaticScrollRef.current = false
    scrollRatioRef.current = 0
    hasRestoredInitialScrollRef.current = false

    ;(async () => {
      try {
        const bytes = await window.api.readDocumentBytes(docId)
        if (cancelled) return
        const parsed = await parseFlowDocument(format, bytes, {
          encoding: encoding ?? 'auto',
          markdownHooks
        })
        if (cancelled) return
        chunksRef.current = parsed.chunks
        setHtml(parsed.html)
        setSections(parsed.sections)
        if (parsed.detectedEncoding) onEncodingDetected?.(parsed.detectedEncoding)
        onParsed(parsed.toc, parsed.chunks)
        setLoading(false)
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err))
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [docId, format, encoding, markdownHooks])

  const isSameVisibleRange = (a: FlowVisibleRange, b: FlowVisibleRange): boolean =>
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.topSpacerHeight === b.topSpacerHeight &&
    a.bottomSpacerHeight === b.bottomSpacerHeight

  const scrollToHeadingEl = (target: Element, stage: HTMLDivElement | null): void => {
    if (stage) {
      const stageRect = stage.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const desiredTop = Math.max(0, targetRect.top - stageRect.top + stage.scrollTop - 68)
      stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
    }
    target.classList.remove('bandu-flash')
    void (target as HTMLElement).offsetWidth
    target.classList.add('bandu-flash')
    window.setTimeout(() => target.classList.remove('bandu-flash'), 1600)
  }

  const persistInitialReadingPercent = useCallback((stage: HTMLElement): void => {
    if (initialReadingPercentRef.current !== null) return
    saveScrollRef.current(
      { scrollPos: stage.scrollTop, readingPercent: getScrollReadingPercent(stage) },
      true
    )
  }, [])

  // Non-virtualized render
  useLayoutEffect(() => {
    const el = proseRef.current
    const stage = stageRef.current
    if (!el || !stage || loading || loadError || !html || isVirtualized) return
    el.innerHTML = html
    rewriteAssetImgs(el)
    clearFindHighlights(el)
    applyFlowHighlights(el, notesRef.current)
    applyFindHighlights(el, findMatchesRef.current, findActiveIndexRef.current)
    const top = getRestoredScrollTop(stage, initialScrollPosRef.current, initialReadingPercentRef.current)
    stage.scrollTo({ top, behavior: 'instant' })
    hasRestoredInitialScrollRef.current = true
    persistInitialReadingPercent(stage)
    const maxScroll = stage.scrollHeight - stage.clientHeight
    scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
  }, [html, loading, loadError, isVirtualized, persistInitialReadingPercent])

  useLayoutEffect(() => {
    const el = proseRef.current
    if (!el || loading || loadError || !html || isVirtualized) return
    clearFindHighlights(el)
    applyFlowHighlights(el, effectiveNotes)
    applyFindHighlights(el, findMatches, findState?.activeIndex ?? -1)
  }, [html, effectiveNotes, loading, loadError, isVirtualized, findMatches, findState?.activeIndex])

  useEffect(() => {
    if (isVirtualized || loading || loadError || !html) return
    let cancelled = false
    void renderMermaidInContainer(proseRef.current, theme, () => cancelled)
    return () => {
      cancelled = true
    }
  }, [html, isVirtualized, loading, loadError, theme])

  // Virtualized range & initial restore
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!isVirtualized || loading || loadError || !stage) return
    const proseTop = proseRef.current ? proseRef.current.offsetTop : 64
    let desiredScrollTop = stage.scrollTop
    let pendingIsInitial: boolean | null = null

    if (!hasRestoredInitialScrollRef.current && pendingScrollTopRef.current === null) {
      desiredScrollTop = getRestoredScrollTop(
        { scrollHeight: metrics.totalHeight + proseTop + 80, clientHeight: stage.clientHeight },
        initialScrollPosRef.current,
        initialReadingPercentRef.current
      )
      pendingIsInitial = true
    } else if (pendingScrollTopRef.current !== null) {
      desiredScrollTop = pendingScrollTopRef.current.top
    }

    const nextRange = computeVisibleRange({
      offsets: metrics.offsets,
      heights: metrics.heights,
      totalHeight: metrics.totalHeight,
      scrollTop: Math.max(0, desiredScrollTop - proseTop),
      viewportHeight,
      pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex,
      hysteresisPx: DEFAULT_HYSTERESIS_PX,
      prevRange: visibleRangeRef.current
    })

    if (pendingIsInitial !== null) {
      pendingScrollTopRef.current = {
        top: Math.max(0, desiredScrollTop),
        isInitial: pendingIsInitial,
        expectedRange: nextRange
      }
    } else if (pendingScrollTopRef.current !== null) {
      pendingScrollTopRef.current = { ...pendingScrollTopRef.current, expectedRange: nextRange }
    }

    setVisibleRange((prev) => (isSameVisibleRange(prev, nextRange) ? prev : nextRange))
  }, [isVirtualized, loading, loadError, metrics, viewportHeight, pinnedSectionIndex])

  useEffect(() => {
    visibleRangeRef.current = visibleRange
  }, [visibleRange])

  useLayoutEffect(() => {
    const stage = stageRef.current
    const pending = pendingScrollTopRef.current
    if (!isVirtualized || loading || loadError || !stage || !pending) return
    if (visibleRange.endIndex < visibleRange.startIndex) return
    if (!isSameVisibleRange(visibleRange, pending.expectedRange)) return

    pendingScrollTopRef.current = null
    isProgrammaticScrollRef.current = true
    stage.scrollTo({ top: pending.top, behavior: 'instant' })
    isProgrammaticScrollRef.current = false
    const maxScroll = stage.scrollHeight - stage.clientHeight
    scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
    if (pending.isInitial) {
      hasRestoredInitialScrollRef.current = true
      persistInitialReadingPercent(stage)
    }
  }, [isVirtualized, loading, loadError, visibleRange, metrics, persistInitialReadingPercent])

  const clearZoomLock = useCallback((): void => {
    if (zoomLockRef.current?.timerId !== null && zoomLockRef.current?.timerId !== undefined) {
      window.clearTimeout(zoomLockRef.current.timerId)
    }
    zoomLockRef.current = null
  }, [])

  const scheduleZoomLockRelease = useCallback((ms = 320): void => {
    const lock = zoomLockRef.current
    if (!lock) return
    if (lock.timerId !== null) window.clearTimeout(lock.timerId)
    lock.timerId = window.setTimeout(() => {
      zoomLockRef.current = null
    }, ms)
  }, [])

  const applyZoomAnchorLock = useCallback((): boolean => {
    const lock = zoomLockRef.current
    const stage = stageRef.current
    const prose = proseRef.current
    if (!lock || !stage || !prose) return false
    const block = prose.querySelector(`[data-block-index="${lock.anchor.blockIndex}"]`) as HTMLElement | null
    if (!block) return false
    const stageRect = stage.getBoundingClientRect()
    const blockRect = block.getBoundingClientRect()
    const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight)
    const targetTop = computeFlowZoomScroll(
      lock.anchor,
      stageRect.top,
      blockRect.top,
      blockRect.height,
      stage.scrollTop,
      maxScroll
    )
    if (Math.abs(stage.scrollTop - targetTop) >= 0.5) {
      isProgrammaticScrollRef.current = true
      stage.scrollTop = targetTop
      compensatedScrollTopRef.current = targetTop
      isProgrammaticScrollRef.current = false
    }
    scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
    return true
  }, [])

  const handledLayoutKeyRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (loading || loadError || !hasRestoredInitialScrollRef.current) return
    const stage = stageRef.current
    if (!stage) return
    if (zoomLockRef.current) {
      applyZoomAnchorLock()
      scheduleZoomLockRelease(320)
      handledLayoutKeyRef.current = layoutKey
      return
    }
    if (handledLayoutKeyRef.current === null || handledLayoutKeyRef.current === layoutKey) {
      handledLayoutKeyRef.current = layoutKey
      return
    }
    handledLayoutKeyRef.current = layoutKey
    if (!isVirtualized) {
      const maxScroll = stage.scrollHeight - stage.clientHeight
      if (maxScroll > 0) {
        isProgrammaticScrollRef.current = true
        stage.scrollTop = Math.round(scrollRatioRef.current * maxScroll)
        isProgrammaticScrollRef.current = false
      }
    }
  }, [layoutKey, visibleRange, metrics, isVirtualized, loading, loadError, applyZoomAnchorLock, scheduleZoomLockRelease])

  // Cancel the zoom lock on real user interaction.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const cancel = (): void => clearZoomLock()
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) clearZoomLock()
    }
    stage.addEventListener('wheel', onWheel, { passive: true })
    stage.addEventListener('pointerdown', cancel, { passive: true })
    stage.addEventListener('touchstart', cancel, { passive: true })
    return () => {
      stage.removeEventListener('wheel', onWheel)
      stage.removeEventListener('pointerdown', cancel)
      stage.removeEventListener('touchstart', cancel)
      clearZoomLock()
    }
  }, [clearZoomLock, loading])

  const handleSectionMeasure = useCallback((index: number, height: number): void => {
    const prevMeasured = measuredHeightsRef.current.get(index)
    if (prevMeasured !== undefined && Math.abs(prevMeasured - height) < 1) return

    const curMetrics = metricsRef.current
    const prevEffective = prevMeasured ?? curMetrics.heights[index] ?? height
    measuredHeightsRef.current.set(index, height)
    const delta = height - prevEffective
    const stage = stageRef.current
    const secBottom = (curMetrics.offsets[index] ?? 0) + prevEffective

    const wasAboveViewport = stage ? secBottom <= stage.scrollTop + 40 : false
    if (zoomLockRef.current) {
      applyZoomAnchorLock()
      scheduleZoomLockRelease(260)
    } else if (
      stage &&
      hasRestoredInitialScrollRef.current &&
      !isProgrammaticScrollRef.current &&
      Math.abs(delta) >= 1 &&
      wasAboveViewport
    ) {
      const nextTop = Math.max(0, stage.scrollTop + delta)
      compensatedScrollTopRef.current = nextTop
      stage.scrollTop = nextTop
    }

    if (measureRafRef.current === null) {
      measureRafRef.current = requestAnimationFrame(() => {
        measureRafRef.current = null
        setMetricsVersion((v) => v + 1)
      })
    }
  }, [applyZoomAnchorLock, scheduleZoomLockRelease])

  const jumpToHeadingId = useCallback(
    (headingId: string, nonce = Date.now()): void => {
      const prose = proseRef.current
      if (!prose) return
      const candidates = [
        headingId,
        headingId.startsWith(SITE_ANCHOR_PREFIX) ? headingId.slice(SITE_ANCHOR_PREFIX.length) : `${SITE_ANCHOR_PREFIX}${headingId}`
      ]
      for (const candidate of candidates) {
        const existingTarget = prose.querySelector(`#${CSS.escape(candidate)}`) ??
          prose.querySelector(`[data-heading-id="${CSS.escape(candidate)}"]`) ??
          prose.querySelector(`[name="${CSS.escape(candidate)}"]`)
        if (existingTarget) {
          pendingJumpRef.current = null
          isProgrammaticScrollRef.current = false
          setPinnedSectionIndex(null)
          scrollToHeadingEl(existingTarget, stageRef.current)
          return
        }
      }
      if (!isVirtualized) return
      const secIdx = candidates.map((candidate) => findSectionForHeadingId(sections, candidate)).find((idx) => idx >= 0) ?? -1
      if (secIdx < 0) return
      const stage = stageRef.current
      if (stage) {
        const proseTop = prose.offsetTop
        isProgrammaticScrollRef.current = true
        stage.scrollTo({
          top: Math.max(0, proseTop + (metricsRef.current.offsets[secIdx] ?? 0) - 68),
          behavior: 'instant'
        })
      }
      pendingJumpRef.current = { kind: 'toc', headingId, secIdx, nonce }
      setPinnedSectionIndex(secIdx)
      setJumpSeq((n) => n + 1)
    },
    [isVirtualized, sections]
  )

  useLayoutEffect(() => {
    const pending = pendingJumpRef.current
    const prose = proseRef.current
    const stage = stageRef.current
    if (!pending || !prose || !isVirtualized) return
    const mounted =
      visibleRange.endIndex >= visibleRange.startIndex &&
      pending.secIdx >= visibleRange.startIndex &&
      pending.secIdx <= visibleRange.endIndex

    if (pending.kind === 'toc') {
      const target = prose.querySelector(`#${CSS.escape(pending.headingId)}`)
      if (!target) {
        if (mounted) {
          pendingJumpRef.current = null
          isProgrammaticScrollRef.current = false
          setPinnedSectionIndex(null)
        }
        return
      }
      pendingJumpRef.current = null
      scrollToHeadingEl(target, stage)
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
    } else if (pending.kind === 'evidence') {
      const target = prose.querySelector(`[data-block-index="${pending.blockIndex}"]`) as HTMLElement | null
      if (!target) {
        if (mounted) {
          pendingJumpRef.current = null
          isProgrammaticScrollRef.current = false
          setPinnedSectionIndex(null)
          onEvidenceJumpResultRef.current?.(pending.nonce, { ok: false, reason: 'changed' })
        }
        return
      }
      pendingJumpRef.current = null
      scrollToHeadingEl(target, stage)
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
      onEvidenceJumpResultRef.current?.(pending.nonce, { ok: true })
    } else {
      const hasMark = pending.noteId ? prose.querySelector(`mark[data-note-id="${pending.noteId}"]`) : null
      const hasBlock = prose.querySelector(`[data-block-index="${pending.anchor.blockIndex}"]`)
      if (!hasMark && !hasBlock) {
        if (mounted) {
          pendingJumpRef.current = null
          isProgrammaticScrollRef.current = false
          setPinnedSectionIndex(null)
        }
        return
      }
      pendingJumpRef.current = null
      jumpToFlowAnchor(prose, pending.anchor, pending.noteId, stage)
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
    }
  }, [isVirtualized, visibleRange, jumpSeq])

  useEffect(() => {
    if (!tocJumpTarget || loading) return
    if (handledTocNonceRef.current === tocJumpTarget.nonce) return
    handledTocNonceRef.current = tocJumpTarget.nonce
    jumpToHeadingId(tocJumpTarget.headingId, tocJumpTarget.nonce)
  }, [tocJumpTarget, loading, jumpToHeadingId])

  // Cross-page AI evidence jump, mirroring FlowReader: locate the block, scroll it, and flash it.
  useEffect(() => {
    if (!evidenceJumpTarget || evidenceJumpTarget.docId !== docId) return
    if (handledEvidenceNonceRef.current === evidenceJumpTarget.nonce) return
    if (loading) return
    handledEvidenceNonceRef.current = evidenceJumpTarget.nonce
    const reportResult = (ok: boolean, reason?: 'removed' | 'changed'): void => {
      onEvidenceJumpResultRef.current?.(evidenceJumpTarget.nonce, ok ? { ok } : { ok, reason: reason ?? 'changed' })
    }

    const prose = proseRef.current
    if (loadError || !prose || sections.length === 0) {
      reportResult(false)
      return
    }
    const hit = locateEvidenceInSections(sections, evidenceJumpTarget.evidence)
    if (!hit) {
      reportResult(false)
      return
    }

    const existingBlock = prose.querySelector(`[data-block-index="${hit.blockIndex}"]`) as HTMLElement | null
    if (!isVirtualized || existingBlock) {
      if (existingBlock) {
        pendingJumpRef.current = null
        isProgrammaticScrollRef.current = false
        setPinnedSectionIndex(null)
        scrollToHeadingEl(existingBlock, stageRef.current)
        setFlashBlock(hit.blockIndex)
        reportResult(true)
      } else {
        reportResult(false)
      }
      return
    }

    const stage = stageRef.current
    if (stage) {
      const approxTop = Math.max(0, prose.offsetTop + (metricsRef.current.offsets[hit.secIdx] ?? 0) - 120)
      isProgrammaticScrollRef.current = true
      stage.scrollTo({ top: approxTop, behavior: 'instant' })
    }
    pendingJumpRef.current = {
      kind: 'evidence',
      blockIndex: hit.blockIndex,
      secIdx: hit.secIdx,
      nonce: evidenceJumpTarget.nonce
    }
    setPinnedSectionIndex(hit.secIdx)
    setJumpSeq((n) => n + 1)
    setFlashBlock(hit.blockIndex)
  }, [evidenceJumpTarget, docId, loading, loadError, isVirtualized, sections])

  useEffect(() => {
    if (flashBlock === null) return
    const target = proseRef.current?.querySelector(`[data-block-index="${flashBlock}"]`) as HTMLElement | null
    target?.classList.add('m-evidence-flash')
    const timer = window.setTimeout(() => {
      target?.classList.remove('m-evidence-flash')
      setFlashBlock(null)
    }, 1600)
    return () => {
      window.clearTimeout(timer)
      target?.classList.remove('m-evidence-flash')
    }
  }, [flashBlock])

  const reportCurrentChunk = useCallback((): void => {
    const stage = stageRef.current
    const callback = onCurrentChunkChangeRef.current
    if (!stage || !callback) return
    const maxScroll = stage.scrollHeight - stage.clientHeight
    const ratio = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
    const chunkIndex = computeViewportChunkIndex({
      stage,
      prose: proseRef.current,
      chunks: chunksRef.current,
      scrollRatio: ratio
    })
    if (chunkIndex === undefined || chunkIndex === lastChunkIndexRef.current) return
    lastChunkIndexRef.current = chunkIndex
    callback(chunkIndex)
  }, [])

  useEffect(() => {
    if (!jumpTarget || jumpTarget.anchor.kind !== 'flow' || !proseRef.current) return
    const prose = proseRef.current
    const anchor = resolveFlowAnchorForSections(sections, jumpTarget.anchor)
    const existing =
      (jumpTarget.noteId ? prose.querySelector(`mark[data-note-id="${jumpTarget.noteId}"]`) : null) ??
      prose.querySelector(`[data-block-index="${anchor.blockIndex}"]`)
    if (!isVirtualized || existing) {
      pendingJumpRef.current = null
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
      jumpToFlowAnchor(prose, anchor, jumpTarget.noteId, stageRef.current)
      return
    }
    let secIdx = findSectionForBlockIndex(sections, anchor.blockIndex)
    if (secIdx < 0 && anchor.headingId) secIdx = findSectionForHeadingId(sections, anchor.headingId)
    if (secIdx < 0) secIdx = 0
    const stage = stageRef.current
    if (stage) {
      isProgrammaticScrollRef.current = true
      stage.scrollTo({
        top: Math.max(0, prose.offsetTop + (metricsRef.current.offsets[secIdx] ?? 0) - 100),
        behavior: 'instant'
      })
    }
    pendingJumpRef.current = { kind: 'note', anchor, noteId: jumpTarget.noteId, secIdx, nonce: jumpTarget.nonce }
    setPinnedSectionIndex(secIdx)
    setJumpSeq((n) => n + 1)
  }, [jumpTarget, isVirtualized, sections])

  const handleScroll = (): void => {
    const stage = stageRef.current
    if (!stage || loading || loadError || !hasRestoredInitialScrollRef.current) return
    if (
      compensatedScrollTopRef.current !== null &&
      Math.abs(stage.scrollTop - compensatedScrollTopRef.current) <= 2
    ) {
      compensatedScrollTopRef.current = null
      return
    }
    compensatedScrollTopRef.current = null
    const maxScroll = stage.scrollHeight - stage.clientHeight
    if (maxScroll > 0) scrollRatioRef.current = stage.scrollTop / maxScroll
    saveScroll({ scrollPos: stage.scrollTop, readingPercent: getScrollReadingPercent(stage) })
    reportCurrentChunk()
    if (isVirtualized && scrollRafRef.current === null) {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null
        const curStage = stageRef.current
        if (!curStage) return
        const curMetrics = metricsRef.current
        const proseTop = proseRef.current ? proseRef.current.offsetTop : 64
        const nextRange = computeVisibleRange({
          offsets: curMetrics.offsets,
          heights: curMetrics.heights,
          totalHeight: curMetrics.totalHeight,
          scrollTop: Math.max(0, curStage.scrollTop - proseTop),
          viewportHeight: curStage.clientHeight || viewportHeight,
          pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex,
          hysteresisPx: DEFAULT_HYSTERESIS_PX,
          prevRange: visibleRangeRef.current
        })
        setVisibleRange((prev) => (isSameVisibleRange(prev, nextRange) ? prev : nextRange))
      })
    }
  }

  useEffect(
    () => () => {
      if (turnAnimTimerRef.current !== null) window.clearTimeout(turnAnimTimerRef.current)
    },
    []
  )

  const triggerTurnAnim = useCallback((dir: PageTurnDirection): void => {
    if (turnAnimTimerRef.current !== null) window.clearTimeout(turnAnimTimerRef.current)
    setTurnDirection(dir)
    turnAnimTimerRef.current = window.setTimeout(() => {
      turnAnimTimerRef.current = null
      setTurnDirection(null)
    }, 190)
  }, [])

  const turnFlowPage = useCallback(
    (dir: PageTurnDirection): void => {
      const stage = stageRef.current
      if (!stage || loading || loadError) return
      const maxScrollTop = Math.max(0, stage.scrollHeight - stage.clientHeight)
      const lineTops = collectStageLineTops(proseRef.current, stage)
      const nextTop =
        dir === 'next'
          ? computeSnappedNextScrollTop({
              currentScrollTop: stage.scrollTop,
              maxScrollTop,
              clientHeight: stage.clientHeight,
              lineTops,
              topChromeOffset: 62,
              bottomSafeOffset: 24
            })
          : computePrevPageScrollTop({
              currentScrollTop: stage.scrollTop,
              clientHeight: stage.clientHeight,
              lineTops,
              topChromeOffset: 62
            })
      if (nextTop === null) return

      stage.scrollTo({ top: nextTop, behavior: 'instant' })
      triggerTurnAnim(dir)
      const nextMetrics = computeFlowPageMetrics(stage.scrollTop, stage.scrollHeight, stage.clientHeight)
      if (maxScrollTop > 0) scrollRatioRef.current = stage.scrollTop / maxScrollTop
      saveScrollRef.current(
        { scrollPos: stage.scrollTop, readingPercent: nextMetrics.readingPercent },
        true
      )
      if (isVirtualized) {
        const curMetrics = metricsRef.current
        const proseTop = proseRef.current ? proseRef.current.offsetTop : 64
        const nextRange = computeVisibleRange({
          offsets: curMetrics.offsets,
          heights: curMetrics.heights,
          totalHeight: curMetrics.totalHeight,
          scrollTop: Math.max(0, stage.scrollTop - proseTop),
          viewportHeight: stage.clientHeight || viewportHeight,
          pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex,
          hysteresisPx: DEFAULT_HYSTERESIS_PX,
          prevRange: visibleRangeRef.current
        })
        setVisibleRange((prev) => (isSameVisibleRange(prev, nextRange) ? prev : nextRange))
      }
    },
    [isVirtualized, loadError, loading, pinnedSectionIndex, triggerTurnAnim, viewportHeight]
  )

  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (e.touches.length !== 1) {
      swipeStartRef.current = null
      return
    }
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) {
      swipeStartRef.current = null
      return
    }
    const hScrollEl = (e.target as HTMLElement | null)?.closest(
      'pre, table, .mb-mermaid-block, .bandu-math-block, .katex-display'
    ) as HTMLElement | null
    if (hScrollEl && hScrollEl.scrollWidth > hScrollEl.clientWidth + 4) {
      swipeStartRef.current = null
      return
    }
    const t = e.touches[0]
    swipeStartRef.current = { x: t.clientX, y: t.clientY, at: performance.now() }
  }

  const handleStageTouchEnd = (e: React.TouchEvent<HTMLDivElement>): void => {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    if (!start || e.changedTouches.length === 0) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const t = e.changedTouches[0]
    const dir = classifyHorizontalSwipe({
      dx: t.clientX - start.x,
      dy: t.clientY - start.y,
      durationMs: performance.now() - start.at
    })
    if (!dir) return
    lastSwipeTurnAtRef.current = performance.now()
    turnFlowPage(dir)
  }

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const target = e.target as HTMLElement
    const mark = target.closest('mark[data-note-id]') as HTMLElement | null
    if (mark) {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) {
        const noteId = mark.getAttribute('data-note-id')
        if (noteId) {
          onNoteTap(noteId)
          return
        }
      }
    }

    const link = target.closest('a') as HTMLAnchorElement | null
    if (link) {
      e.preventDefault()
      e.stopPropagation()
      const tocId = link.getAttribute('data-toc-id')
      if (tocId) {
        jumpToHeadingId(tocId)
        return
      }
      const linkedDocId = link.getAttribute('data-linked-doc-id')
      if (linkedDocId) {
        const heading = link.getAttribute('data-linked-heading') || undefined
        const fragment = heading?.startsWith(SITE_ANCHOR_PREFIX) ? heading.slice(SITE_ANCHOR_PREFIX.length) : heading
        const siteUrl = link.getAttribute('data-site-url') ?? undefined
        if (onOpenSitePage) {
          onOpenSitePage(linkedDocId, fragment, siteUrl)
        } else {
          onSiteLinkMissing?.(siteUrl ?? null)
        }
        return
      }
      const rawHref = (link.getAttribute('href') ?? '').trim()
      if (rawHref.startsWith('#')) {
        const fragment = rawHref.slice(1)
        if (fragment) jumpToHeadingId(decodeURIComponent(fragment))
        return
      }
      if (/^https?:\/\//i.test(rawHref) || /^mailto:/i.test(rawHref)) {
        void window.api.openExternal(rawHref)
        return
      }
      return
    }

    if (target.closest('summary, details, button, input, pre, code')) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    if (performance.now() - lastSwipeTurnAtRef.current < 320) return
    const stage = stageRef.current
    if (stage) {
      const rect = stage.getBoundingClientRect()
      const zone = classifyTapZone(e.clientX, rect.left, rect.width)
      if (zone === 'prev') {
        turnFlowPage('prev')
        return
      }
      if (zone === 'next') {
        turnFlowPage('next')
        return
      }
    }
    onCenterTap()
  }

  const mountedSections = useMemo(
    () =>
      isVirtualized && visibleRange.endIndex >= visibleRange.startIndex
        ? sections.slice(visibleRange.startIndex, visibleRange.endIndex + 1)
        : [],
    [isVirtualized, sections, visibleRange.startIndex, visibleRange.endIndex]
  )

  const notesBySection = useMemo(() => {
    const map = new Map<number, NoteRecord[]>()
    if (!isVirtualized || sections.length === 0 || effectiveNotes.length === 0) return map
    for (const note of effectiveNotes) {
      if (note.anchor?.kind !== 'flow') continue
      const startBlock = note.anchor.blockIndex
      const endBlock = note.anchor.endBlockIndex ?? startBlock
      const startSecIdx = findSectionForBlockIndex(sections, startBlock)
      const endSecIdx = endBlock === startBlock ? startSecIdx : findSectionForBlockIndex(sections, endBlock)
      const from = startSecIdx >= 0 ? startSecIdx : endSecIdx
      const to = endSecIdx >= 0 ? endSecIdx : startSecIdx
      if (from < 0 || to < 0) continue
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
        const sec = sections[i]
        const list = map.get(sec.index)
        if (list) list.push(note)
        else map.set(sec.index, [note])
      }
    }
    return map
  }, [isVirtualized, sections, effectiveNotes])

  return (
    <div
      ref={stageRef}
      className="m-flow-stage"
      onScroll={handleScroll}
      onTouchStart={handleStageTouchStart}
      onTouchEnd={handleStageTouchEnd}
      onTouchCancel={() => {
        swipeStartRef.current = null
      }}
    >
      {loading ? (
        <div style={{ color: 'var(--text-muted)', padding: '36px 0', textAlign: 'center' }}>
          正在排版文档…
        </div>
      ) : loadError ? (
        <div style={{ color: 'var(--danger)', padding: '24px 0' }}>文档加载失败：{loadError}</div>
      ) : (
        <>
        {sourceRemoved && (
          <div className="m-site-removed-banner" role="note">
            该页面已从原文档站移除，因包含笔记或对话而保留离线副本。
          </div>
        )}
        <div
          ref={proseRef}
          className={`prose-paper ${turnDirection ? `m-turn-${turnDirection}` : ''}`}
          style={{ fontSize, fontFamily: readerFontFamily }}
          onClick={handleClick}
        >
          {isVirtualized && (
            <>
              {visibleRange.topSpacerHeight > 0 && (
                <div className="flow-vspacer" style={{ height: visibleRange.topSpacerHeight }} aria-hidden="true" />
              )}
              {mountedSections.map((sec) => (
                <MobileVirtualSection
                  key={sec.index}
                  section={sec}
                  notes={notesBySection.get(sec.index) ?? EMPTY_NOTES}
                  layoutKey={layoutKey}
                  theme={theme}
                  findMatches={findMatchesBySection.get(sec.index) ?? EMPTY_FIND_MATCHES}
                  findActiveIndex={findState?.activeIndex ?? -1}
                  onMeasure={handleSectionMeasure}
                />
              ))}
              {visibleRange.bottomSpacerHeight > 0 && (
                <div className="flow-vspacer" style={{ height: visibleRange.bottomSpacerHeight }} aria-hidden="true" />
              )}
            </>
          )}
        </div>
        {siteNeighbors && (siteNeighbors.previous || siteNeighbors.next) && (
          <nav className="m-site-neighbors" aria-label="文档站翻页">
            <button
              type="button"
              disabled={!siteNeighbors.previous}
              onClick={() => siteNeighbors.previous && onOpenSitePage?.(siteNeighbors.previous.id)}
            >
              {siteNeighbors.previous ? `← 上一页：${siteNeighbors.previous.title}` : '没有上一页'}
            </button>
            <button
              type="button"
              disabled={!siteNeighbors.next}
              onClick={() => siteNeighbors.next && onOpenSitePage?.(siteNeighbors.next.id)}
            >
              {siteNeighbors.next ? `下一页：${siteNeighbors.next.title} →` : '没有下一页'}
            </button>
          </nav>
        )}
        </>
      )}
    </div>
  )
}
