import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { computeFlowZoomAnchor, computeFlowZoomScroll, scaleMeasuredHeights } from '../engine/zoomAnchor'
import type { FlowZoomAnchor, ZoomFocalPoint } from '../engine/zoomAnchor'
import type { DetectedTextEncoding, TextEncodingOption } from '../../../shared/textEncoding'
import type {
  DocChunkInput,
  DocFormat,
  DocumentAnchor,
  DocumentEvidence,
  NoteRecord,
  PdfLayoutMode,
  ReadingPosition,
  SiteNeighbors,
  TocItem
} from '../../../shared/types'
import {
  applyFlowHighlights,
  buildFlowAnchor,
  jumpToFlowAnchor,
  resolveFlowAnchorForSections,
  resolveFlowNotesForSections
} from '../engine/anchorUtils'
import { computeViewportChunkIndex, locateEvidenceInSections } from '../engine/evidenceLocator'
import {
  extractSurroundingContext,
  parseFlowDocument,
  type MarkdownRenderHooks
} from '../engine/docParser'
import {
  applyFindHighlights,
  clearFindHighlights,
  searchFlowSections,
  type FlowFindMatch
} from '../engine/findInDocument'
import {
  buildHeightMetrics,
  computeVisibleRange,
  findSectionForBlockIndex,
  findSectionForHeadingId,
  VIRTUALIZE_MIN_SECTIONS,
  type FlowHeightMetrics,
  type FlowVirtualSection,
  type FlowVisibleRange
} from '../engine/flowVirtualizer'
import {
  renderMermaidInContainer,
  useDocumentTheme,
  type DocumentTheme
} from '../engine/mermaidRenderer'
import {
  collectStageLineTops,
  computeFlowPageMetrics,
  computePrevPageScrollTop,
  computeSnappedNextScrollTop,
  type FlowPageMetrics,
  type PageTurnDirection
} from '../engine/flowPager'
import { getRestoredScrollTop, getScrollReadingPercent } from '../engine/readingPercent'
import { useScrollSave } from '../engine/useScrollSave'
import type { PopoverSelectionPayload } from './SelectionPopover'

export interface FlowFindState {
  open: boolean
  query: string
  caseSensitive: boolean
  activeIndex: number
  navNonce: number
}

interface FlowReaderProps {
  docId: string
  format: Exclude<DocFormat, 'pdf'>
  zoom: number
  paperWidth: number
  paperMarginX: number
  fontSize: number
  readerFontFamily: string
  layoutMode?: PdfLayoutMode
  encoding?: TextEncodingOption
  markdownHooks?: MarkdownRenderHooks
  zoomFocalPointRef?: React.MutableRefObject<ZoomFocalPoint | null>
  captureMode: boolean
  shortcutsDisabled?: boolean
  activeCaptureBox?: { left: number; top: number; width: number; height: number } | null
  initialScrollPos: number
  initialReadingPercent: number | null
  notes: NoteRecord[]
  jumpTarget: { anchor: DocumentAnchor; noteId?: string; nonce: number } | null
  tocJumpTarget: { headingId: string; nonce: number } | null
  evidenceJumpTarget?: { docId: string; evidence: DocumentEvidence; nonce: number } | null
  onEvidenceJumpResult?: (nonce: number, result: { ok: boolean; reason?: 'removed' | 'changed' }) => void
  onCurrentChunkChange?: (chunkIndex: number) => void
  siteNeighbors?: SiteNeighbors | null
  onOpenSitePage?: (docId: string) => void
  findState?: FlowFindState
  onFindMatchCount?: (count: number) => void
  onEncodingDetected?: (encoding: DetectedTextEncoding) => void
  onOpenLinkedDoc?: (req: { docId?: string; headingTarget?: string; rawHref?: string; siteUrl?: string }) => void
  onParsed: (toc: TocItem[], chunks: DocChunkInput[]) => void
  onSelect: (payload: PopoverSelectionPayload) => void
  onNoteClick: (noteId: string) => void
  onNoteHoverStart: (noteId: string, rect: DOMRect) => void
  onNoteHoverEnd: () => void
  onScrollSave: (position: ReadingPosition) => void
}

interface MarqueeBox {
  x: number
  y: number
  w: number
  h: number
}

interface VirtualSectionViewProps {
  section: FlowVirtualSection
  notes: NoteRecord[]
  sectionMatches: FlowFindMatch[]
  activeFindIndex: number
  layoutKey: string
  theme: DocumentTheme
  onMeasure: (index: number, height: number, el: HTMLDivElement) => void
}

const EMPTY_NOTES: NoteRecord[] = []
const EMPTY_FIND_MATCHES: FlowFindMatch[] = []

const VirtualSectionView: React.FC<VirtualSectionViewProps> = React.memo(
  ({ section, notes, sectionMatches, activeFindIndex, layoutKey, theme, onMeasure }) => {
    const elRef = useRef<HTMLDivElement>(null)
    const writtenHtmlRef = useRef<string | null>(null)
    const onMeasureRef = useRef(onMeasure)
    onMeasureRef.current = onMeasure

    // Write section HTML once per section parse so scroll/zoom never wipes injected <mark> tags
    useLayoutEffect(() => {
      const el = elRef.current
      if (!el) return
      if (writtenHtmlRef.current !== section.html) {
        el.innerHTML = section.html
        writtenHtmlRef.current = section.html
      }
      clearFindHighlights(el)
      applyFlowHighlights(el, notes)
      if (sectionMatches.length > 0) {
        applyFindHighlights(el, sectionMatches, activeFindIndex)
      }
    }, [section.html, notes, sectionMatches, activeFindIndex])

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
        if (h > 0) onMeasureRef.current(section.index, h, el)
      }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(el)
      return () => observer.disconnect()
    }, [section.index, section.html, layoutKey])

    return <div ref={elRef} className="flow-vsection" data-section-index={section.index} />
  }
)

VirtualSectionView.displayName = 'VirtualSectionView'

export const FlowReader: React.FC<FlowReaderProps> = ({
  docId,
  format,
  zoomFocalPointRef,
  zoom,
  paperWidth,
  paperMarginX,
  fontSize,
  readerFontFamily,
  layoutMode = 'scroll',
  encoding = 'auto',
  markdownHooks,
  captureMode,
  shortcutsDisabled = false,
  activeCaptureBox,
  initialScrollPos,
  initialReadingPercent,
  notes,
  jumpTarget,
  tocJumpTarget,
  evidenceJumpTarget,
  onEvidenceJumpResult,
  onCurrentChunkChange,
  siteNeighbors,
  onOpenSitePage,
  findState,
  onFindMatchCount,
  onEncodingDetected,
  onOpenLinkedDoc,
  onParsed,
  onSelect,
  onNoteClick,
  onNoteHoverStart,
  onNoteHoverEnd,
  onScrollSave
}) => {
  const stageRef = useRef<HTMLDivElement>(null)
  const proseRef = useRef<HTMLDivElement>(null)
  const chunksRef = useRef<DocChunkInput[]>([])
  const hoveredNoteIdRef = useRef<string | null>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)
  const [html, setHtml] = useState<string>('')
  const [sections, setSections] = useState<FlowVirtualSection[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [altHeld, setAltHeld] = useState(false)
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null)
  const [capturePending, setCapturePending] = useState(false)
  const [viewportHeight, setViewportHeight] = useState(720)
  const [metricsVersion, setMetricsVersion] = useState(0)
  const [pinnedSectionIndex, setPinnedSectionIndex] = useState<number | null>(null)
  const [jumpSeq, setJumpSeq] = useState(0)
  const [visibleRange, setVisibleRange] = useState<FlowVisibleRange>({
    startIndex: 0,
    endIndex: -1,
    topSpacerHeight: 0,
    bottomSpacerHeight: 0
  })
  const [pageInfo, setPageInfo] = useState<FlowPageMetrics>({
    currentPage: 1,
    totalPages: 1,
    maxScrollTop: 0,
    pageStep: 560,
    readingPercent: 0
  })
  const [turnDirection, setTurnDirection] = useState<PageTurnDirection | null>(null)
  const turnAnimTimerRef = useRef<number | null>(null)

  const saveScroll = useScrollSave(onScrollSave)
  const scrollRatioRef = useRef(0)
  const hasRestoredInitialScrollRef = useRef(false)
  const initialScrollPosRef = useRef(initialScrollPos)
  const initialReadingPercentRef = useRef(initialReadingPercent)
  const saveScrollRef = useRef(saveScroll)
  const notesRef = useRef(notes)
  const measuredHeightsRef = useRef<Map<number, number>>(new Map())
  const metricsRef = useRef<FlowHeightMetrics>({ heights: [], offsets: [], totalHeight: 0 })
  const sectionsRef = useRef<FlowVirtualSection[]>([])
  const visibleRangeRef = useRef<FlowVisibleRange>(visibleRange)
  const layoutMetricsInputRef = useRef({ fontSize: 16.5, contentWidth: 640 })
  const compensatedScrollTopRef = useRef<number | null>(null)
  const measureRafRef = useRef<number | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const isProgrammaticScrollRef = useRef(false)
  const pendingRatioRestoreRef = useRef<number | null>(null)
  const prevLayoutKeyRef = useRef<string | null>(null)
  const prevLayoutMetricsRef = useRef<{ fontSize: number; contentWidth: number } | null>(null)
  const zoomLockRef = useRef<{
    anchor: FlowZoomAnchor
    timerId: number | null
  } | null>(null)
  const pendingScrollTopRef = useRef<{
    top: number
    isInitial: boolean
    expectedRange: FlowVisibleRange
  } | null>(null)
  const marqueeCleanupRef = useRef<(() => void) | null>(null)
  const selectionUpCleanupRef = useRef<(() => void) | null>(null)
  const handleMouseUpRef = useRef<() => void>(() => undefined)
  const pendingFindGlobalIndexRef = useRef<number | null>(null)
  const lastReportedChunkRef = useRef<number | undefined>(undefined)
  const lastChunkReportAtRef = useRef(0)
  const chunkReportTimerRef = useRef<number | null>(null)
  const handledEvidenceNonceRef = useRef<number | null>(null)
  const onCurrentChunkChangeRef = useRef(onCurrentChunkChange)
  onCurrentChunkChangeRef.current = onCurrentChunkChange
  const onEvidenceJumpResultRef = useRef(onEvidenceJumpResult)
  onEvidenceJumpResultRef.current = onEvidenceJumpResult
  const pendingJumpRef = useRef<
    | { kind: 'toc'; headingId: string; secIdx: number; nonce: number }
    | { kind: 'find'; globalIndex: number; secIdx: number; nonce: number }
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
  sectionsRef.current = sections
  visibleRangeRef.current = visibleRange

  const isVirtualized = sections.length > VIRTUALIZE_MIN_SECTIONS
  const theme = useDocumentTheme()
  const clampedWidthScale = Math.max(0.85, Math.min(1.45, zoom))
  const effectiveFontSize = fontSize * zoom
  const effectiveContentWidth = Math.max(240, Math.round(paperWidth * clampedWidthScale) - paperMarginX * 2)
  const layoutKey = `${zoom}|${fontSize}|${paperWidth}|${paperMarginX}|${readerFontFamily}`
  layoutMetricsInputRef.current = {
    fontSize: effectiveFontSize,
    contentWidth: effectiveContentWidth
  }

  // #71: capture the exact zoom anchor during render, while the DOM still carries
  // the OLD layout (before layout effects re-flow anything at the new zoom), and
  // rescale measured section heights BEFORE metrics recompute so the very first
  // reflow render keeps spacer heights tightly accurate (no second wipe-render).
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
      const focal = zoomFocalPointRef?.current
      const focalY = focal && Date.now() - focal.nonce < 500 ? focal.clientY : null

      let anchor: FlowZoomAnchor | null = null
      const existingLock = zoomLockRef.current
      if (existingLock) {
        // Rapid consecutive zoom steps: keep the steady locked anchor unless the
        // pointer moved far enough to mean the user is targeting a new paragraph.
        const pointerViewportY = focalY !== null ? focalY - stageRect.top : null
        if (pointerViewportY === null || Math.abs(pointerViewportY - existingLock.anchor.viewportY) < 40) {
          anchor = existingLock.anchor
        }
      }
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
          focalY
        )
      }
      if (anchor) {
        zoomLockRef.current = { anchor, timerId: zoomLockRef.current?.timerId ?? null }
      }
      if (isVirtualized && prevLayoutMetricsRef.current) {
        scaleMeasuredHeights(measuredHeightsRef.current, prevLayoutMetricsRef.current, {
          fontSize: effectiveFontSize,
          contentWidth: effectiveContentWidth
        })
      }
    }
  }
  prevLayoutKeyRef.current = layoutKey
  prevLayoutMetricsRef.current = { fontSize: effectiveFontSize, contentWidth: effectiveContentWidth }

  const metrics = useMemo(() => {
    void metricsVersion
    return buildHeightMetrics(sections, measuredHeightsRef.current, {
      fontSize: effectiveFontSize,
      contentWidth: effectiveContentWidth
    })
  }, [sections, effectiveFontSize, effectiveContentWidth, metricsVersion])
  metricsRef.current = metrics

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

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const updateHeight = (): void => {
      if (stage.clientHeight > 0) setViewportHeight(stage.clientHeight)
    }
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(stage)
    return () => {
      observer.disconnect()
      marqueeCleanupRef.current?.()
      selectionUpCleanupRef.current?.()
      if (measureRafRef.current !== null) cancelAnimationFrame(measureRafRef.current)
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current)
      if (chunkReportTimerRef.current !== null) window.clearTimeout(chunkReportTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (shortcutsDisabled) {
      setAltHeld(false)
      marqueeCleanupRef.current?.()
      dragStartRef.current = null
      setMarquee(null)
      return
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Alt') setAltHeld(true)
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === 'Alt') setAltHeld(false)
    }
    const onBlur = (): void => {
      setAltHeld(false)
      marqueeCleanupRef.current?.()
      dragStartRef.current = null
      setMarquee(null)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [shortcutsDisabled])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setHtml('')
    setSections([])
    setVisibleRange({
      startIndex: 0,
      endIndex: -1,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0
    })
    measuredHeightsRef.current.clear()
    setPinnedSectionIndex(null)
    pendingJumpRef.current = null
    pendingScrollTopRef.current = null
    pendingRatioRestoreRef.current = null
    prevLayoutKeyRef.current = null
    prevLayoutMetricsRef.current = null
    clearZoomLock()
    isProgrammaticScrollRef.current = false
    scrollRatioRef.current = 0
    hasRestoredInitialScrollRef.current = false
    lastReportedChunkRef.current = undefined
    if (chunkReportTimerRef.current !== null) {
      window.clearTimeout(chunkReportTimerRef.current)
      chunkReportTimerRef.current = null
    }

    ;(async () => {
      try {
        const [bytes, archivedChunks] = await Promise.all([
          window.api.readDocumentBytes(docId), format === 'html' ? window.api.getDocChunks(docId) : undefined
        ])
        if (cancelled) return
        const parsed = await parseFlowDocument(format, bytes, { encoding, markdownHooks, archivedChunks })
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

  const activeFindQuery = findState?.open ? findState.query : ''
  const findMatches = useMemo(() => {
    if (!activeFindQuery.trim() || loading || loadError || sections.length === 0) {
      return EMPTY_FIND_MATCHES
    }
    return searchFlowSections(sections, activeFindQuery, Boolean(findState?.caseSensitive))
  }, [sections, activeFindQuery, findState?.caseSensitive, loading, loadError])

  useEffect(() => {
    onFindMatchCount?.(findMatches.length)
  }, [findMatches.length, onFindMatchCount])

  const activeFindGlobalIndex =
    findState?.open && findMatches.length > 0
      ? ((findState.activeIndex % findMatches.length) + findMatches.length) % findMatches.length
      : -1

  const findMatchesBySection = useMemo(() => {
    const map = new Map<number, FlowFindMatch[]>()
    for (const m of findMatches) {
      const list = map.get(m.sectionIndex)
      if (list) list.push(m)
      else map.set(m.sectionIndex, [m])
    }
    return map
  }, [findMatches])

  // Non-virtualized path: write rendered HTML once per parsed document so scroll saves never wipe <mark>
  useLayoutEffect(() => {
    const el = proseRef.current
    const stage = stageRef.current
    if (!el || !stage || loading || loadError || !html || isVirtualized) return
    el.innerHTML = html
    clearFindHighlights(el)
    applyFlowHighlights(el, notesRef.current)
    if (findMatches.length > 0) {
      applyFindHighlights(el, findMatches, activeFindGlobalIndex)
    }
    const top = getRestoredScrollTop(
      stage,
      initialScrollPosRef.current,
      initialReadingPercentRef.current
    )
    stage.scrollTo({ top, behavior: 'instant' })
    hasRestoredInitialScrollRef.current = true
    const maxScroll = stage.scrollHeight - stage.clientHeight
    scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
    if (initialReadingPercentRef.current === null || stage.scrollTop !== initialScrollPosRef.current) {
      saveScrollRef.current(
        { scrollPos: stage.scrollTop, readingPercent: getScrollReadingPercent(stage) },
        true
      )
    }
    reportCurrentChunkNow()
  }, [html, loading, loadError, isVirtualized])

  // Non-virtualized path: re-apply persistent note highlights and find highlights without resetting scroll
  useLayoutEffect(() => {
    const el = proseRef.current
    if (!el || loading || loadError || !html || isVirtualized) return
    clearFindHighlights(el)
    applyFlowHighlights(el, effectiveNotes)
    if (findMatches.length > 0) {
      applyFindHighlights(el, findMatches, activeFindGlobalIndex)
    }
  }, [html, effectiveNotes, findMatches, activeFindGlobalIndex, loading, loadError, isVirtualized])

  // Non-virtualized path: render Mermaid diagrams lazily and re-theme on Light/Dark switch
  useEffect(() => {
    if (isVirtualized || loading || loadError || !html) return
    let cancelled = false
    void renderMermaidInContainer(proseRef.current, theme, () => cancelled)
    return () => {
      cancelled = true
    }
  }, [html, isVirtualized, loading, loadError, theme])

  const isSameVisibleRange = (a: FlowVisibleRange, b: FlowVisibleRange): boolean =>
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.topSpacerHeight === b.topSpacerHeight &&
    a.bottomSpacerHeight === b.bottomSpacerHeight

  const scrollToHeadingEl = (target: Element, stage: HTMLDivElement | null): void => {
    if (stage) {
      const stageRect = stage.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const desiredTop = Math.max(0, targetRect.top - stageRect.top + stage.scrollTop - 20)
      stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
    }
    target.classList.remove('bandu-flash')
    void (target as HTMLElement).offsetWidth
    target.classList.add('bandu-flash')
    window.setTimeout(() => target.classList.remove('bandu-flash'), 1600)
  }

  const scrollToEvidenceBlock = (target: HTMLElement, stage: HTMLDivElement | null): void => {
    if (stage) {
      const stageRect = stage.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const desiredTop = Math.max(
        0,
        targetRect.top - stageRect.top + stage.scrollTop - stage.clientHeight / 2 + targetRect.height / 2
      )
      stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
    }
    target.classList.remove('bandu-flash')
    void target.offsetWidth
    target.classList.add('bandu-flash')
    window.setTimeout(() => target.classList.remove('bandu-flash'), 1800)
  }

  const reportCurrentChunkNow = (): void => {
    lastChunkReportAtRef.current = Date.now()
    const next = computeViewportChunkIndex({
      stage: stageRef.current,
      prose: proseRef.current,
      chunks: chunksRef.current,
      scrollRatio: scrollRatioRef.current
    })
    if (next !== undefined && next !== lastReportedChunkRef.current) {
      lastReportedChunkRef.current = next
      onCurrentChunkChangeRef.current?.(next)
    }
  }

  const scheduleCurrentChunkReport = (): void => {
    const elapsed = Date.now() - lastChunkReportAtRef.current
    if (elapsed >= 120) {
      if (chunkReportTimerRef.current !== null) {
        window.clearTimeout(chunkReportTimerRef.current)
        chunkReportTimerRef.current = null
      }
      reportCurrentChunkNow()
      return
    }
    if (chunkReportTimerRef.current === null) {
      chunkReportTimerRef.current = window.setTimeout(() => {
        chunkReportTimerRef.current = null
        reportCurrentChunkNow()
      }, 120 - elapsed)
    }
  }

  // Virtualized path: compute visible range around target scroll position before applying scrollTop
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!isVirtualized || loading || loadError || !stage) return

    const proseTop = proseRef.current ? proseRef.current.offsetTop : 76
    let desiredScrollTop = stage.scrollTop
    let pendingIsInitial: boolean | null = null

    if (!hasRestoredInitialScrollRef.current && pendingScrollTopRef.current === null) {
      const estimatedScrollHeight = metrics.totalHeight + proseTop + 64
      desiredScrollTop = getRestoredScrollTop(
        { scrollHeight: estimatedScrollHeight, clientHeight: stage.clientHeight },
        initialScrollPosRef.current,
        initialReadingPercentRef.current
      )
      pendingIsInitial = true
    } else if (pendingRatioRestoreRef.current !== null) {
      const ratio = pendingRatioRestoreRef.current
      pendingRatioRestoreRef.current = null
      const estimatedMax = Math.max(0, metrics.totalHeight + proseTop + 64 - stage.clientHeight)
      desiredScrollTop = estimatedMax > 0 ? Math.round(ratio * estimatedMax) : 0
      pendingIsInitial = false
    } else if (pendingScrollTopRef.current !== null) {
      desiredScrollTop = pendingScrollTopRef.current.top
    }

    const localScrollTop = Math.max(0, desiredScrollTop - proseTop)
    const nextRange = computeVisibleRange({
      offsets: metrics.offsets,
      heights: metrics.heights,
      totalHeight: metrics.totalHeight,
      scrollTop: localScrollTop,
      viewportHeight,
      prevRange: hasRestoredInitialScrollRef.current ? visibleRangeRef.current : null,
      pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex
    })

    if (pendingIsInitial !== null) {
      pendingScrollTopRef.current = {
        top: Math.max(0, desiredScrollTop),
        isInitial: pendingIsInitial,
        expectedRange: nextRange
      }
    } else if (pendingScrollTopRef.current !== null) {
      pendingScrollTopRef.current = {
        ...pendingScrollTopRef.current,
        expectedRange: nextRange
      }
    }

    setVisibleRange((prev) => (isSameVisibleRange(prev, nextRange) ? prev : nextRange))
  }, [isVirtualized, loading, loadError, metrics, viewportHeight, pinnedSectionIndex])

  // Apply deferred initial / ratio scroll only after virtualized spacers & sections commit to DOM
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
      if (
        maxScroll > 0 &&
        (initialReadingPercentRef.current === null ||
          Math.abs(stage.scrollTop - initialScrollPosRef.current) > 1)
      ) {
        saveScrollRef.current(
          { scrollPos: stage.scrollTop, readingPercent: getScrollReadingPercent(stage) },
          true
        )
      }
      reportCurrentChunkNow()
    }
  }, [isVirtualized, loading, loadError, visibleRange, metrics])

  // #71 unified zoom anchor lock: a single persistent lock session keeps the exact
  // reading line pinned across the reflow render, ResizeObserver re-measurements,
  // and any follow-up metrics renders — for non-virtualized AND virtualized docs.
  const handledLayoutKeyRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (loading || loadError || !hasRestoredInitialScrollRef.current) return
    const stage = stageRef.current
    if (!stage) return
    if (zoomLockRef.current) {
      applyZoomAnchorLock()
      if (zoomFocalPointRef) zoomFocalPointRef.current = null
      scheduleZoomLockRelease(320)
      handledLayoutKeyRef.current = layoutKey
      return
    }
    if (handledLayoutKeyRef.current === null) {
      handledLayoutKeyRef.current = layoutKey
      return
    }
    if (handledLayoutKeyRef.current === layoutKey) return
    handledLayoutKeyRef.current = layoutKey
    // No exact anchor could be captured — fall back to proportional restoration.
    if (isVirtualized) {
      if (pendingRatioRestoreRef.current === null) {
        pendingRatioRestoreRef.current = scrollRatioRef.current
      }
      setMetricsVersion((v) => v + 1)
      return
    }
    const maxScroll = stage.scrollHeight - stage.clientHeight
    if (maxScroll > 0) {
      isProgrammaticScrollRef.current = true
      stage.scrollTo({ top: Math.round(scrollRatioRef.current * maxScroll), behavior: 'instant' })
      isProgrammaticScrollRef.current = false
    }
  }, [layoutKey, visibleRange, metrics, isVirtualized, loading, loadError, applyZoomAnchorLock, scheduleZoomLockRelease])

  // Cancel the zoom lock immediately on real user scroll / interaction.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) clearZoomLock()
    }
    const onPointerDown = (): void => clearZoomLock()
    const onKeyDown = (e: KeyboardEvent): void => {
      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'PageUp' ||
        e.key === 'PageDown' ||
        e.key === 'Home' ||
        e.key === 'End' ||
        e.key === ' '
      ) {
        clearZoomLock()
      }
    }
    stage.addEventListener('wheel', onWheel, { passive: true })
    stage.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      stage.removeEventListener('wheel', onWheel)
      stage.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      clearZoomLock()
    }
  }, [clearZoomLock, loading])

  const handleSectionMeasure = useCallback(
    (index: number, height: number, el: HTMLDivElement): void => {
      const prevMeasured = measuredHeightsRef.current.get(index)
      if (prevMeasured !== undefined && Math.abs(prevMeasured - height) < 2) return

      const curMetrics = metricsRef.current
      const prevEffective = prevMeasured ?? curMetrics.heights[index] ?? height
      measuredHeightsRef.current.set(index, height)

      // Synchronously refresh metrics so subsequent handleScroll calls never see stale offsets
      metricsRef.current = buildHeightMetrics(
        sectionsRef.current,
        measuredHeightsRef.current,
        layoutMetricsInputRef.current
      )

      const delta = height - prevEffective
      const stage = stageRef.current
      if (zoomLockRef.current) {
        // During a zoom lock the DOM element itself did not move — the delta is a
        // relic of rescaled estimates, so skip the wasAboveViewport compensation
        // entirely and re-pin the exact anchor instead.
        applyZoomAnchorLock()
        scheduleZoomLockRelease(260)
      } else if (
        stage &&
        stage.scrollTop > 2 &&
        hasRestoredInitialScrollRef.current &&
        !isProgrammaticScrollRef.current &&
        pendingScrollTopRef.current === null &&
        Math.abs(delta) >= 2
      ) {
        const elRect = el.getBoundingClientRect()
        const stageRect = stage.getBoundingClientRect()
        const wasAboveViewport = elRect.bottom - delta <= stageRect.top + 2
        if (wasAboveViewport) {
          const nextTop = Math.max(0, stage.scrollTop + delta)
          compensatedScrollTopRef.current = nextTop
          stage.scrollTop = nextTop
        }
      }

      if (measureRafRef.current === null) {
        measureRafRef.current = requestAnimationFrame(() => {
          measureRafRef.current = null
          setMetricsVersion((v) => v + 1)
        })
      }
    },
    [applyZoomAnchorLock, scheduleZoomLockRelease]
  )

  const scrollToFindMark = (target: Element, stage: HTMLDivElement | null): void => {
    if (!stage) return
    const stageRect = stage.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const desiredTop = Math.max(
      0,
      targetRect.top - stageRect.top + stage.scrollTop - stage.clientHeight * 0.42
    )
    stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
  }

  // Execute pending TOC / note / find jump once the target virtualized section has mounted
  useLayoutEffect(() => {
    const pending = pendingJumpRef.current
    const prose = proseRef.current
    const stage = stageRef.current
    if (!pending || !prose || !isVirtualized) return

    const targetSectionMounted =
      visibleRange.endIndex >= visibleRange.startIndex &&
      pending.secIdx >= visibleRange.startIndex &&
      pending.secIdx <= visibleRange.endIndex

    if (pending.kind === 'toc') {
      const target = prose.querySelector(`#${CSS.escape(pending.headingId)}`)
      if (!target) {
        if (targetSectionMounted) {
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
    } else if (pending.kind === 'find') {
      const markTarget = prose.querySelector(`mark.mb-find-hit[data-find-index="${pending.globalIndex}"]`)
      if (!markTarget) {
        if (targetSectionMounted) {
          pendingJumpRef.current = null
          isProgrammaticScrollRef.current = false
          setPinnedSectionIndex(null)
        }
        return
      }
      pendingJumpRef.current = null
      scrollToFindMark(markTarget, stage)
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
    } else if (pending.kind === 'evidence') {
      const target = prose.querySelector(`[data-block-index="${pending.blockIndex}"]`) as HTMLElement | null
      if (!target) {
        if (targetSectionMounted) {
          pendingJumpRef.current = null
          isProgrammaticScrollRef.current = false
          setPinnedSectionIndex(null)
          onEvidenceJumpResultRef.current?.(pending.nonce, { ok: false, reason: 'changed' })
        }
        return
      }
      pendingJumpRef.current = null
      scrollToEvidenceBlock(target, stage)
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
      onEvidenceJumpResultRef.current?.(pending.nonce, { ok: true })
    } else {
      const hasMark = pending.noteId
        ? prose.querySelector(`mark[data-note-id="${pending.noteId}"]`)
        : null
      const hasBlock = prose.querySelector(`[data-block-index="${pending.anchor.blockIndex}"]`)
      if (!hasMark && !hasBlock) {
        if (targetSectionMounted) {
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

  // Navigate to active Ctrl+F match (including unmounted virtualized sections)
  useEffect(() => {
    if (!findState?.open || findMatches.length === 0 || activeFindGlobalIndex < 0) {
      pendingFindGlobalIndexRef.current = null
      return
    }
    const prose = proseRef.current
    const stage = stageRef.current
    if (!prose || !stage) return
    const activeMatch = findMatches[activeFindGlobalIndex]
    if (!activeMatch) return

    pendingFindGlobalIndexRef.current = activeMatch.globalIndex
    if (!isVirtualized) {
      const hitEl = prose.querySelector(`mark.mb-find-hit[data-find-index="${activeMatch.globalIndex}"]`)
      if (hitEl) scrollToFindMark(hitEl, stage)
      return
    }

    const mountedHit = prose.querySelector(`mark.mb-find-hit[data-find-index="${activeMatch.globalIndex}"]`)
    if (mountedHit) {
      pendingJumpRef.current = null
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
      scrollToFindMark(mountedHit, stage)
      return
    }

    const secIdx = activeMatch.sectionIndex
    const proseTop = prose.offsetTop
    const approxTop = Math.max(0, proseTop + (metricsRef.current.offsets[secIdx] ?? 0) - 120)
    isProgrammaticScrollRef.current = true
    stage.scrollTo({ top: approxTop, behavior: 'instant' })
    pendingJumpRef.current = {
      kind: 'find',
      globalIndex: activeMatch.globalIndex,
      secIdx,
      nonce: findState.navNonce
    }
    setPinnedSectionIndex(secIdx)
    setJumpSeq((n) => n + 1)
  }, [
    findState?.open,
    findState?.navNonce,
    activeFindGlobalIndex,
    findMatches,
    isVirtualized
  ])

  // Handle jump-to-note anchor
  useEffect(() => {
    if (!jumpTarget || jumpTarget.anchor.kind !== 'flow' || !proseRef.current) return
    const prose = proseRef.current
    const anchor = resolveFlowAnchorForSections(sections, jumpTarget.anchor)
    if (!isVirtualized) {
      jumpToFlowAnchor(prose, anchor, jumpTarget.noteId, stageRef.current)
      return
    }
    const existingMark = jumpTarget.noteId
      ? prose.querySelector(`mark[data-note-id="${jumpTarget.noteId}"]`)
      : null
    const existingBlock = prose.querySelector(`[data-block-index="${anchor.blockIndex}"]`)
    if (existingMark || existingBlock) {
      pendingJumpRef.current = null
      isProgrammaticScrollRef.current = false
      setPinnedSectionIndex(null)
      jumpToFlowAnchor(prose, anchor, jumpTarget.noteId, stageRef.current)
      return
    }

    let secIdx = findSectionForBlockIndex(sections, anchor.blockIndex)
    if (secIdx < 0 && anchor.headingId) {
      secIdx = findSectionForHeadingId(sections, anchor.headingId)
    }
    if (secIdx < 0) secIdx = 0
    const stage = stageRef.current
    if (stage) {
      const proseTop = prose.offsetTop
      const approxTop = Math.max(0, proseTop + (metricsRef.current.offsets[secIdx] ?? 0) - 120)
      isProgrammaticScrollRef.current = true
      stage.scrollTo({ top: approxTop, behavior: 'instant' })
    }
    pendingJumpRef.current = {
      kind: 'note',
      anchor,
      noteId: jumpTarget.noteId,
      secIdx,
      nonce: jumpTarget.nonce
    }
    setPinnedSectionIndex(secIdx)
    setJumpSeq((n) => n + 1)
  }, [jumpTarget, isVirtualized, sections])

  const jumpToHeadingId = useCallback(
    (headingId: string, nonce = Date.now()): void => {
      const prose = proseRef.current
      if (!prose) return
      if (!isVirtualized) {
        const target = prose.querySelector(`#${CSS.escape(headingId)}`)
        if (target) scrollToHeadingEl(target, stageRef.current)
        return
      }
      const existingTarget = prose.querySelector(`#${CSS.escape(headingId)}`)
      if (existingTarget) {
        pendingJumpRef.current = null
        isProgrammaticScrollRef.current = false
        setPinnedSectionIndex(null)
        scrollToHeadingEl(existingTarget, stageRef.current)
        return
      }

      const secIdx = findSectionForHeadingId(sections, headingId)
      if (secIdx < 0) return
      const stage = stageRef.current
      if (stage) {
        const proseTop = prose.offsetTop
        const approxTop = Math.max(0, proseTop + (metricsRef.current.offsets[secIdx] ?? 0) - 20)
        isProgrammaticScrollRef.current = true
        stage.scrollTo({ top: approxTop, behavior: 'instant' })
      }
      pendingJumpRef.current = {
        kind: 'toc',
        headingId,
        secIdx,
        nonce
      }
      setPinnedSectionIndex(secIdx)
      setJumpSeq((n) => n + 1)
    },
    [isVirtualized, sections]
  )

  // Handle TOC heading jump
  useEffect(() => {
    if (!tocJumpTarget) return
    jumpToHeadingId(tocJumpTarget.headingId, tocJumpTarget.nonce)
  }, [tocJumpTarget, jumpToHeadingId])

  // Handle cross-page / in-page AI evidence jump
  useEffect(() => {
    if (!evidenceJumpTarget || evidenceJumpTarget.docId !== docId) return
    if (handledEvidenceNonceRef.current === evidenceJumpTarget.nonce) return
    if (loading) return
    handledEvidenceNonceRef.current = evidenceJumpTarget.nonce

    const prose = proseRef.current
    if (loadError || !prose || sections.length === 0) {
      onEvidenceJumpResultRef.current?.(evidenceJumpTarget.nonce, { ok: false, reason: 'changed' })
      return
    }

    const hit = locateEvidenceInSections(sections, evidenceJumpTarget.evidence)
    if (!hit) {
      onEvidenceJumpResultRef.current?.(evidenceJumpTarget.nonce, { ok: false, reason: 'changed' })
      return
    }

    const existingBlock = prose.querySelector(`[data-block-index="${hit.blockIndex}"]`) as HTMLElement | null
    if (!isVirtualized || existingBlock) {
      if (existingBlock) {
        pendingJumpRef.current = null
        isProgrammaticScrollRef.current = false
        setPinnedSectionIndex(null)
        scrollToEvidenceBlock(existingBlock, stageRef.current)
        onEvidenceJumpResultRef.current?.(evidenceJumpTarget.nonce, { ok: true })
      } else {
        onEvidenceJumpResultRef.current?.(evidenceJumpTarget.nonce, { ok: false, reason: 'changed' })
      }
      return
    }

    const stage = stageRef.current
    if (stage) {
      const proseTop = prose.offsetTop
      const approxTop = Math.max(0, proseTop + (metricsRef.current.offsets[hit.secIdx] ?? 0) - 120)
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
  }, [evidenceJumpTarget, docId, loading, loadError, isVirtualized, sections])

  const handleScroll = (): void => {
    const stage = stageRef.current
    if (stage && !loading && !loadError && hasRestoredInitialScrollRef.current) {
      const maxScroll = stage.scrollHeight - stage.clientHeight
      if (maxScroll > 0) scrollRatioRef.current = stage.scrollTop / maxScroll
      if (layoutMode === 'paged') {
        setPageInfo(computeFlowPageMetrics(stage.scrollTop, stage.scrollHeight, stage.clientHeight))
      }
      saveScroll({ scrollPos: stage.scrollTop, readingPercent: getScrollReadingPercent(stage) })
      scheduleCurrentChunkReport()
      if (
        compensatedScrollTopRef.current !== null &&
        Math.abs(stage.scrollTop - compensatedScrollTopRef.current) <= 2
      ) {
        if (!zoomLockRef.current) compensatedScrollTopRef.current = null
        return
      }
      compensatedScrollTopRef.current = null
      if (isVirtualized && scrollRafRef.current === null) {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null
          const curStage = stageRef.current
          if (!curStage) return
          const curMetrics = metricsRef.current
          const proseTop = proseRef.current ? proseRef.current.offsetTop : 76
          const localScrollTop = Math.max(0, curStage.scrollTop - proseTop)
          const nextRange = computeVisibleRange({
            offsets: curMetrics.offsets,
            heights: curMetrics.heights,
            totalHeight: curMetrics.totalHeight,
            scrollTop: localScrollTop,
            viewportHeight: curStage.clientHeight || viewportHeight,
            prevRange: visibleRangeRef.current,
            pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex
          })
          setVisibleRange((prev) => (isSameVisibleRange(prev, nextRange) ? prev : nextRange))
          scheduleCurrentChunkReport()
        })
      }
    }
  }

  const findNearestBlockAnchor = (box: MarqueeBox): { anchor: DocumentAnchor; blockText: string } => {
    const container = proseRef.current
    if (!container) {
      return {
        anchor: { kind: 'flow', blockIndex: 0, startOffset: 0, endOffset: 0, quote: '' },
        blockText: ''
      }
    }
    const cx = box.x + box.w / 2
    const cy = box.y + box.h / 2
    const blocks = Array.from(container.querySelectorAll('[data-block-index]')) as HTMLElement[]
    let bestEl: HTMLElement | null = null
    let bestDist = Number.POSITIVE_INFINITY

    for (const el of blocks) {
      const r = el.getBoundingClientRect()
      if (cy >= r.top && cy <= r.bottom && cx >= r.left && cx <= r.right) {
        bestEl = el
        break
      }
      const dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0
      const dx = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0
      const dist = dx + dy
      if (dist < bestDist) {
        bestDist = dist
        bestEl = el
      }
    }

    const blockIndex = bestEl ? Number(bestEl.getAttribute('data-block-index') ?? '0') : 0
    const blockText = (bestEl?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    return {
      anchor: { kind: 'flow', blockIndex, startOffset: 0, endOffset: 0, quote: '' },
      blockText
    }
  }

  const finishMarqueeCapture = async (box: MarqueeBox): Promise<void> => {
    if (box.w < 16 || box.h < 16) return
    setCapturePending(true)

    try {
      // Wait for the marquee and hint to clear before capturing the page pixels.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
      const stage = stageRef.current
      if (!stage) return
      const stageRect = stage.getBoundingClientRect()
      const flowCaptureBox = {
        left: box.x - stageRect.left + stage.scrollLeft,
        top: box.y - stageRect.top + stage.scrollTop,
        width: box.w,
        height: box.h
      }

      const { anchor, blockText } = findNearestBlockAnchor(box)
      const captured = await window.api.capturePageRegion({
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h
      })
      if (anchor.kind === 'flow') {
        anchor.imagePath = captured.imagePath
      }
      const chunks = chunksRef.current
      const surrounding = blockText
        ? extractSurroundingContext(chunks, blockText, 'explain')
        : ''

      onSelect({
        kind: 'capture',
        quote: '',
        imagePath: captured.imagePath,
        imageDataUrl: captured.dataUrl,
        flowCaptureBox,
        captureAnchor: { element: stage, rect: flowCaptureBox },
        anchor,
        surroundingTranslate: surrounding,
        surroundingExplain: surrounding,
        rect: {
          left: box.x,
          top: box.y,
          right: box.x + box.w,
          bottom: box.y + box.h
        }
      })
    } catch {
      // ignore capture failure
    } finally {
      setCapturePending(false)
    }
  }

  const triggerTurnAnim = useCallback((dir: PageTurnDirection): void => {
    if (turnAnimTimerRef.current !== null) window.clearTimeout(turnAnimTimerRef.current)
    setTurnDirection(dir)
    turnAnimTimerRef.current = window.setTimeout(() => {
      turnAnimTimerRef.current = null
      setTurnDirection(null)
    }, 180)
  }, [])

  const turnFlowPage = useCallback(
    (dir: PageTurnDirection): void => {
      const stage = stageRef.current
      if (!stage || loading || loadError || layoutMode !== 'paged') return
      const maxScrollTop = Math.max(0, stage.scrollHeight - stage.clientHeight)
      const lineTops = collectStageLineTops(proseRef.current, stage)
      const nextTop =
        dir === 'next'
          ? computeSnappedNextScrollTop({
              currentScrollTop: stage.scrollTop,
              maxScrollTop,
              clientHeight: stage.clientHeight,
              lineTops,
              topChromeOffset: 24,
              bottomSafeOffset: 68
            })
          : computePrevPageScrollTop({
              currentScrollTop: stage.scrollTop,
              clientHeight: stage.clientHeight,
              lineTops,
              topChromeOffset: 24
            })
      if (nextTop === null) return

      stage.scrollTo({ top: nextTop, behavior: 'instant' })
      triggerTurnAnim(dir)
      const nextMetrics = computeFlowPageMetrics(stage.scrollTop, stage.scrollHeight, stage.clientHeight)
      setPageInfo(nextMetrics)
      if (maxScrollTop > 0) scrollRatioRef.current = stage.scrollTop / maxScrollTop
      saveScrollRef.current(
        { scrollPos: stage.scrollTop, readingPercent: nextMetrics.readingPercent },
        true
      )
      if (isVirtualized) {
        const curMetrics = metricsRef.current
        const proseTop = proseRef.current ? proseRef.current.offsetTop : 76
        const nextRange = computeVisibleRange({
          offsets: curMetrics.offsets,
          heights: curMetrics.heights,
          totalHeight: curMetrics.totalHeight,
          scrollTop: Math.max(0, stage.scrollTop - proseTop),
          viewportHeight: stage.clientHeight || viewportHeight,
          prevRange: visibleRangeRef.current,
          pinnedSectionIndex: zoomLockRef.current?.anchor.sectionIndex ?? pinnedSectionIndex
        })
        setVisibleRange((prev) => (isSameVisibleRange(prev, nextRange) ? prev : nextRange))
      }
    },
    [isVirtualized, layoutMode, loadError, loading, pinnedSectionIndex, triggerTurnAnim, viewportHeight]
  )

  useEffect(() => {
    if (layoutMode !== 'paged' || loading || loadError) return
    const stage = stageRef.current
    if (!stage) return
    setPageInfo(computeFlowPageMetrics(stage.scrollTop, stage.scrollHeight, stage.clientHeight))
  }, [layoutMode, loading, loadError, html, metricsVersion, viewportHeight, visibleRange])

  useEffect(
    () => () => {
      if (turnAnimTimerRef.current !== null) window.clearTimeout(turnAnimTimerRef.current)
    },
    []
  )

  useEffect(() => {
    if (layoutMode !== 'paged' || shortcutsDisabled) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault()
        turnFlowPage('next')
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        turnFlowPage('prev')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [layoutMode, shortcutsDisabled, turnFlowPage])

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (shortcutsDisabled || capturePending || e.button !== 0) return
    if (!captureMode && !e.altKey) return
    e.preventDefault()
    e.stopPropagation()
    marqueeCleanupRef.current?.()

    const start = { x: e.clientX, y: e.clientY }
    dragStartRef.current = start
    setMarquee({ x: start.x, y: start.y, w: 0, h: 0 })

    const clampPoint = (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect) return { x: clientX, y: clientY }
      return {
        x: Math.min(Math.max(rect.left, clientX), rect.right),
        y: Math.min(Math.max(rect.top, clientY), rect.bottom)
      }
    }

    const onMove = (ev: MouseEvent): void => {
      const cur = clampPoint(ev.clientX, ev.clientY)
      setMarquee({
        x: Math.min(start.x, cur.x),
        y: Math.min(start.y, cur.y),
        w: Math.abs(cur.x - start.x),
        h: Math.abs(cur.y - start.y)
      })
    }

    const cleanup = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      marqueeCleanupRef.current = null
    }

    const onUp = (ev: MouseEvent): void => {
      cleanup()
      dragStartRef.current = null
      const cur = clampPoint(ev.clientX, ev.clientY)
      const box: MarqueeBox = {
        x: Math.min(start.x, cur.x),
        y: Math.min(start.y, cur.y),
        w: Math.abs(cur.x - start.x),
        h: Math.abs(cur.y - start.y)
      }
      setMarquee(null)
      void finishMarqueeCapture(box)
    }

    marqueeCleanupRef.current = cleanup
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const handleMouseUp = (): void => {
    if (dragStartRef.current || captureMode || altHeld) return
    const container = proseRef.current
    if (!container) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) return

    const built = buildFlowAnchor(container, sel)
    if (!built) return

    const range = sel.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return

    const chunks = chunksRef.current
    onSelect({
      kind: 'text',
      quote: built.quote,
      anchor: built.anchor,
      surroundingTranslate: extractSurroundingContext(chunks, built.quote, 'translate'),
      surroundingExplain: extractSurroundingContext(chunks, built.quote, 'explain'),
      textRange: { range: range.cloneRange(), content: container },
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    })
  }

  handleMouseUpRef.current = handleMouseUp

  // A drag selection often ends in the page margin, so finish it wherever the button is released.
  const handleProseMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    selectionUpCleanupRef.current?.()
    const finishSelection = (): void => {
      selectionUpCleanupRef.current?.()
      handleMouseUpRef.current()
    }
    selectionUpCleanupRef.current = () => {
      window.removeEventListener('mouseup', finishSelection)
      selectionUpCleanupRef.current = null
    }
    window.addEventListener('mouseup', finishSelection)
  }

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (captureMode || altHeld) return
    const target = e.target as HTMLElement
    const mark = target.closest('mark[data-note-id]') as HTMLElement | null
    if (mark) {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) {
        const noteId = mark.getAttribute('data-note-id')
        if (noteId) onNoteClick(noteId)
        return
      }
    }

    const link = target.closest('a') as HTMLAnchorElement | null
    if (link) {
      e.preventDefault()
      const tocId = link.getAttribute('data-toc-id')
      if (tocId) {
        jumpToHeadingId(tocId)
        return
      }
      const linkedDocId = link.getAttribute('data-linked-doc-id')
      if (linkedDocId) {
        const headingTarget = link.getAttribute('data-linked-heading') || undefined
        onOpenLinkedDoc?.({ docId: linkedDocId, headingTarget, siteUrl: link.getAttribute('data-site-url') ?? undefined })
        return
      }
      const rawHref = (link.getAttribute('href') ?? '').trim()
      if (rawHref.startsWith('#')) {
        const fragment = rawHref.slice(1)
        if (fragment) {
          const directTarget = proseRef.current?.querySelector(`#${CSS.escape(fragment)}`)
          if (directTarget) scrollToHeadingEl(directTarget, stageRef.current)
        }
        return
      }
      if (/^https?:\/\//i.test(rawHref) || /^mailto:/i.test(rawHref)) {
        void window.api.openExternal(rawHref)
        return
      }
      if (rawHref) {
        onOpenLinkedDoc?.({ rawHref })
      }
    }
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.buttons !== 0 || captureMode || altHeld) return
    const mark = (e.target as HTMLElement).closest('mark[data-note-id]') as HTMLElement | null
    if (mark) {
      const noteId = mark.getAttribute('data-note-id')
      if (noteId) {
        if (hoveredNoteIdRef.current !== noteId) {
          hoveredNoteIdRef.current = noteId
          onNoteHoverStart(noteId, mark.getBoundingClientRect())
        }
        return
      }
    }
    if (hoveredNoteIdRef.current !== null) {
      hoveredNoteIdRef.current = null
      onNoteHoverEnd()
    }
  }

  const handleMouseLeave = (): void => {
    if (hoveredNoteIdRef.current !== null) {
      hoveredNoteIdRef.current = null
      onNoteHoverEnd()
    }
  }

  const isMarqueeActive = captureMode || altHeld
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
      className={`reader-stage flow-capture-stage ${layoutMode === 'paged' ? 'is-paged' : ''} ${isMarqueeActive ? 'capture-mode' : ''}`}
      onScroll={handleScroll}
      onMouseDown={handleStageMouseDown}
    >
      {isMarqueeActive && !marquee && !capturePending && !activeCaptureBox && (
        <div className="reader-capture-overlay">
          <div className="reader-capture-hint">拖拽框选区域以翻译或解释截图内容（Esc 取消）</div>
        </div>
      )}

      <article
        className={`paper-sheet ${turnDirection ? `flow-turn-${turnDirection}` : ''}`}
        style={{
          '--paper-padding-x': `${paperMarginX}px`,
          maxWidth: Math.round(paperWidth * clampedWidthScale)
        } as React.CSSProperties}
      >
        {loading ? (
          <div style={{ color: 'var(--text-muted)', padding: '32px 0' }}>正在排版文档…</div>
        ) : loadError ? (
          <div style={{ color: 'var(--danger)' }}>文档加载失败：{loadError}</div>
        ) : (
          <div
            ref={proseRef}
            className="prose-paper"
            style={{ fontSize: fontSize * zoom, fontFamily: readerFontFamily }}
            onMouseDown={handleProseMouseDown}
            onClick={handleClick}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
          >
            {isVirtualized && (
              <>
                {visibleRange.topSpacerHeight > 0 && (
                  <div
                    className="flow-vspacer"
                    style={{ height: visibleRange.topSpacerHeight }}
                    aria-hidden="true"
                  />
                )}
                {mountedSections.map((sec) => (
                  <VirtualSectionView
                    key={sec.index}
                    section={sec}
                    notes={notesBySection.get(sec.index) ?? EMPTY_NOTES}
                    sectionMatches={findMatchesBySection.get(sec.index) ?? EMPTY_FIND_MATCHES}
                    activeFindIndex={activeFindGlobalIndex}
                    layoutKey={layoutKey}
                    theme={theme}
                    onMeasure={handleSectionMeasure}
                  />
                ))}
                {visibleRange.bottomSpacerHeight > 0 && (
                  <div
                    className="flow-vspacer"
                    style={{ height: visibleRange.bottomSpacerHeight }}
                    aria-hidden="true"
                  />
                )}
              </>
            )}
          </div>
        )}
        {!loading && !loadError && siteNeighbors && (siteNeighbors.previous || siteNeighbors.next) && (
          <nav className="flow-site-footer" aria-label="文档站上下页导航">
            {siteNeighbors.previous ? (
              <button
                type="button"
                className="flow-site-footer-btn is-prev"
                title={siteNeighbors.previous.title}
                onClick={() => onOpenSitePage?.(siteNeighbors.previous!.id)}
              >
                <span className="flow-site-footer-dir">← 上一页</span>
                <span className="flow-site-footer-title">{siteNeighbors.previous.title}</span>
              </button>
            ) : (
              <span aria-hidden="true" />
            )}
            {siteNeighbors.next ? (
              <button
                type="button"
                className="flow-site-footer-btn is-next"
                title={siteNeighbors.next.title}
                onClick={() => onOpenSitePage?.(siteNeighbors.next!.id)}
              >
                <span className="flow-site-footer-dir">下一页 →</span>
                <span className="flow-site-footer-title">{siteNeighbors.next.title}</span>
              </button>
            ) : (
              <span aria-hidden="true" />
            )}
          </nav>
        )}
      </article>

      {!loading && !loadError && layoutMode === 'paged' && pageInfo.totalPages > 1 && (
        <div className="flow-pager-bar">
          <button
            type="button"
            className="btn-secondary btn-compact"
            disabled={pageInfo.currentPage <= 1}
            onClick={() => turnFlowPage('prev')}
            title="上一页 (←)"
          >
            <ChevronLeft size={14} />
            上一页
          </button>
          <span>
            {pageInfo.currentPage} / {pageInfo.totalPages}
          </span>
          <button
            type="button"
            className="btn-secondary btn-compact"
            disabled={pageInfo.currentPage >= pageInfo.totalPages}
            onClick={() => turnFlowPage('next')}
            title="下一页 (→)"
          >
            下一页
            <ChevronRight size={14} />
          </button>
        </div>
      )}

      {activeCaptureBox && !marquee && !capturePending && (
        <div
          className="flow-active-capture"
          style={{
            left: activeCaptureBox.left,
            top: activeCaptureBox.top,
            width: activeCaptureBox.width,
            height: activeCaptureBox.height
          }}
        />
      )}

      {marquee && (
        <div
          className="flow-marquee"
          style={{
            left: marquee.x,
            top: marquee.y,
            width: marquee.w,
            height: marquee.h
          }}
        />
      )}
    </div>
  )
}
