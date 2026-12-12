import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TextLayer } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type {
  DocChunkInput,
  DocumentAnchor,
  NoteRecord,
  PdfLayoutMode,
  ReadingPosition,
  TocItem
} from '../../shared/types'
import { extractSurroundingContext } from '../../renderer/src/engine/docParser'
import { classifyHorizontalSwipe, classifyTapZone, type PageTurnDirection } from '../../renderer/src/engine/flowPager'
import {
  computePdfFindRects,
  joinPdfTextItems,
  searchPdfPageTexts,
  type PdfFindHighlightRect,
  type PdfFindMatch
} from '../../renderer/src/engine/findInDocument'
import { getDocument } from '../../renderer/src/engine/pdf'
import {
  calculateReadingPercent,
  getRestoredScrollTop,
  getScrollReadingPercent
} from '../../renderer/src/engine/readingPercent'
import { useScrollSave } from '../../renderer/src/engine/useScrollSave'
import type { MobileTextSelection } from './MobileFlowReader'

interface PageMeta {
  pageNumber: number
  width: number
  height: number
}

interface MobilePdfReaderProps {
  docId: string
  zoom: number
  fitWidth: boolean
  layoutMode: PdfLayoutMode
  initialScrollPos: number
  initialPdfPage: number
  initialReadingPercent: number | null
  notes: NoteRecord[]
  jumpTarget: { anchor: DocumentAnchor; noteId?: string; nonce: number } | null
  pageJumpRequest: { page: number; nonce: number } | null
  onZoomChange: (nextZoom: number) => void
  onFitZoomChange?: (zoom: number) => void
  onParsed: (
    toc: TocItem[],
    chunks: DocChunkInput[] | null,
    totalPages: number,
    persistChunks?: boolean
  ) => void
  findState?: { open: boolean; query: string; caseSensitive: boolean; activeIndex: number; jumpNonce: number }
  onFindMatchesChange?: (total: number) => void
  onCurrentPageChange: (page: number) => void
  onSelectText: (payload: MobileTextSelection | null) => void
  onNoteTap: (noteId: string) => void
  onCenterTap: (clientX?: number) => void
  onScrollSave: (position: ReadingPosition) => void
}

const EMPTY_NOTES: NoteRecord[] = []

function findHitNoteRect(pageNotes: NoteRecord[], nx: number, ny: number): NoteRecord | null {
  const pad = 0.012
  for (const note of pageNotes) {
    if (note.anchor?.kind !== 'pdf') continue
    for (const r of note.anchor.rects) {
      if (nx >= r.x - pad && nx <= r.x + r.w + pad && ny >= r.y - pad && ny <= r.y + r.h + pad) {
        return note
      }
    }
  }
  return null
}

const MobilePdfPageView: React.FC<{
  pdf: PDFDocumentProxy
  meta: PageMeta
  zoom: number
  forceVisible?: boolean
  pageNotes: NoteRecord[]
  flashNoteId: string | null
  findQuery: string
  findCaseSensitive: boolean
  findActiveMatchInPage: number
  registerShellRef: (pageNumber: number, el: HTMLDivElement | null) => void
  onNoteTap: (noteId: string) => void
  onCenterTap: (clientX?: number) => void
}> = React.memo(({
  pdf,
  meta,
  zoom,
  forceVisible,
  pageNotes,
  flashNoteId,
  findQuery,
  findCaseSensitive,
  findActiveMatchInPage,
  registerShellRef,
  onNoteTap,
  onCenterTap
}) => {
  const shellRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const [isVisible, setIsVisible] = useState(Boolean(forceVisible) || meta.pageNumber <= 2)
  const [findRects, setFindRects] = useState<PdfFindHighlightRect[]>([])
  const findQueryRef = useRef(findQuery)
  findQueryRef.current = findQuery
  const findCaseSensitiveRef = useRef(findCaseSensitive)
  findCaseSensitiveRef.current = findCaseSensitive

  const displayWidth = Math.round(meta.width * zoom)
  const displayHeight = Math.round(meta.height * zoom)

  useEffect(() => {
    if (forceVisible) setIsVisible(true)
  }, [forceVisible])

  useLayoutEffect(() => {
    registerShellRef(meta.pageNumber, shellRef.current)
    return () => registerShellRef(meta.pageNumber, null)
  }, [meta.pageNumber, registerShellRef])

  useEffect(() => {
    const el = shellRef.current
    if (!el || forceVisible) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsVisible(entry.isIntersecting)
        }
      },
      { rootMargin: '700px 300px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [forceVisible])

  useEffect(() => {
    const canvas = canvasRef.current
    const textLayerEl = textLayerRef.current
    if (!isVisible) {
      if (canvas && (canvas.width > 0 || canvas.height > 0)) {
        canvas.width = 0
        canvas.height = 0
      }
      if (textLayerEl && textLayerEl.childNodes.length > 0) {
        textLayerEl.innerHTML = ''
      }
      if (!findQueryRef.current.trim()) setFindRects([])
      return
    }

    let cancelled = false
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null
    let textLayerInstance: TextLayer | null = null

    ;(async () => {
      try {
        const page = await pdf.getPage(meta.pageNumber)
        if (cancelled) return
        const viewport = page.getViewport({ scale: zoom })
        const dpr = Math.min(window.devicePixelRatio || 1, 2.25)
        const curCanvas = canvasRef.current
        const curTextLayer = textLayerRef.current
        if (!curCanvas || !curTextLayer) return

        curCanvas.width = Math.floor(viewport.width * dpr)
        curCanvas.height = Math.floor(viewport.height * dpr)
        curCanvas.style.width = `${viewport.width}px`
        curCanvas.style.height = `${viewport.height}px`

        const ctx = curCanvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        renderTask = page.render({ canvasContext: ctx, viewport })
        await renderTask.promise
        if (cancelled) return

        curTextLayer.innerHTML = ''
        curTextLayer.style.setProperty('--scale-factor', String(viewport.scale))
        const textContent = await page.getTextContent()
        if (cancelled) return
        textLayerInstance = new TextLayer({
          textContentSource: textContent,
          container: curTextLayer,
          viewport
        })
        await textLayerInstance.render()
        if (cancelled) return
        const queryNow = findQueryRef.current.trim()
        if (queryNow && shellRef.current) {
          setFindRects(
            computePdfFindRects(curTextLayer, shellRef.current, queryNow, findCaseSensitiveRef.current)
          )
        } else {
          setFindRects([])
        }
      } catch {
        // ignore cancelled render
      }
    })()

    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayerInstance?.cancel()
    }
  }, [isVisible, pdf, meta.pageNumber, zoom])

  // Re-compute highlight rects when query changes without needing a full re-render
  useEffect(() => {
    if (!findQuery.trim()) {
      setFindRects([])
      return
    }
    const textLayerEl = textLayerRef.current
    const shell = shellRef.current
    if (!textLayerEl || !shell || textLayerEl.childNodes.length === 0) return
    setFindRects(computePdfFindRects(textLayerEl, shell, findQuery, findCaseSensitive))
  }, [findQuery, findCaseSensitive])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const shell = shellRef.current
    if (shell && pageNotes.length > 0) {
      const rect = shell.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const hit = findHitNoteRect(
          pageNotes,
          (e.clientX - rect.left) / rect.width,
          (e.clientY - rect.top) / rect.height
        )
        if (hit) {
          onNoteTap(hit.id)
          return
        }
      }
    }
    onCenterTap(e.clientX)
  }

  return (
    <div
      ref={shellRef}
      className="pdf-page-shell"
      style={{ width: displayWidth, height: displayHeight }}
      data-page-number={meta.pageNumber}
      onClick={handleClick}
    >
      <canvas ref={canvasRef} className="pdf-page-canvas" />
      <div className="pdf-highlights-layer">
        {pageNotes.map((note) => {
          if (note.anchor?.kind !== 'pdf') return null
          return note.anchor.rects.map((r, idx) => (
            <div
              key={`${note.id}-${idx}`}
              className={`pdf-hl-box hl-${note.highlightColor || 'amber'} style-${
                note.markStyle || 'highlight'
              } ${flashNoteId === note.id ? 'flash' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`
              }}
            />
          ))
        })}
      </div>
      {findRects.length > 0 && (
        <div className="pdf-find-layer">
          {findRects.map((r, idx) => (
            <div
              key={`find-${idx}`}
              className={`mb-pdf-find-rect ${r.matchIndexInPage === findActiveMatchInPage ? 'is-current' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`
              }}
            />
          ))}
        </div>
      )}
      <div ref={textLayerRef} className="pdf-text-layer" />
      <span className="pdf-page-badge">{meta.pageNumber}</span>
    </div>
  )
})

MobilePdfPageView.displayName = 'MobilePdfPageView'

export const MobilePdfReader: React.FC<MobilePdfReaderProps> = ({
  docId,
  zoom,
  fitWidth,
  layoutMode,
  initialScrollPos,
  initialPdfPage,
  initialReadingPercent,
  notes,
  jumpTarget,
  pageJumpRequest,
  findState,
  onFindMatchesChange,
  onZoomChange,
  onFitZoomChange,
  onParsed,
  onCurrentPageChange,
  onSelectText,
  onNoteTap,
  onCenterTap,
  onScrollSave
}) => {
  const stageRef = useRef<HTMLDivElement>(null)
  const pageShellsRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const chunksRef = useRef<DocChunkInput[]>([])
  const tocRef = useRef<TocItem[]>([])
  const pageTextsRef = useRef<string[]>([])
  const [findMatches, setFindMatches] = useState<PdfFindMatch[]>([])
  const saveScroll = useScrollSave(onScrollSave)
  const currentPageRef = useRef(initialPdfPage)
  const lastScrollTopRef = useRef(-1)
  const scrollRafRef = useRef<number | null>(null)
  const restoreReleaseRafRef = useRef<number | null>(null)
  const restoredRef = useRef(false)
  const isRestoringZoomRef = useRef(false)
  const previousLayoutRef = useRef(layoutMode)
  const zoomAnchorRef = useRef({
    page: Math.max(1, initialPdfPage),
    pageOffsetRatio: 0,
    xRatio: 0.5,
    focalYRatio: 0.35,
    focalXRatio: 0.5
  })
  const pinchStartRef = useRef<{ dist: number; startZoom: number } | null>(null)
  const swipeStartRef = useRef<{ x: number; y: number; at: number; scrollLeft: number } | null>(null)
  const lastSwipeTurnAtRef = useRef(0)
  const turnAnimTimerRef = useRef<number | null>(null)
  const onSelectTextRef = useRef(onSelectText)
  const onZoomChangeRef = useRef(onZoomChange)
  onSelectTextRef.current = onSelectText
  onZoomChangeRef.current = onZoomChange

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
  const [pagesMeta, setPagesMeta] = useState<PageMeta[]>([])
  const [activePagedNumber, setActivePagedNumber] = useState(1)
  const [turnDirection, setTurnDirection] = useState<PageTurnDirection | null>(null)
  const [stageInnerWidth, setStageInnerWidth] = useState(360)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [flashNoteId, setFlashNoteId] = useState<string | null>(null)

  const registerShellRef = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageShellsRef.current.set(pageNumber, el)
    else pageShellsRef.current.delete(pageNumber)
  }, [])

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = (): void => {
      setStageInnerWidth(Math.max(260, stage.clientWidth - 16))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => {
      observer.disconnect()
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current)
      if (restoreReleaseRafRef.current !== null) cancelAnimationFrame(restoreReleaseRafRef.current)
    }
  }, [])

  const widestPage = useMemo(
    () => pagesMeta.reduce((w, p) => Math.max(w, p.width), 0),
    [pagesMeta]
  )
  const refWidth = layoutMode === 'paged' ? pagesMeta[activePagedNumber - 1]?.width ?? widestPage : widestPage
  const effectiveZoom =
    fitWidth && stageInnerWidth > 0 && refWidth > 0
      ? Math.min(2.6, Math.max(0.45, stageInnerWidth / refWidth))
      : zoom
  const effectiveZoomRef = useRef(effectiveZoom)
  effectiveZoomRef.current = effectiveZoom

  useEffect(() => {
    onFitZoomChange?.(effectiveZoom)
  }, [effectiveZoom, onFitZoomChange])

  const captureAnchor = useCallback(
    (stage: HTMLDivElement, focalClientX?: number, focalClientY?: number): void => {
      if (stage.clientHeight <= 0 || stage.clientWidth <= 0) return
      const sr = stage.getBoundingClientRect()
      const focalY =
        focalClientY !== undefined
          ? Math.min(stage.clientHeight, Math.max(0, focalClientY - sr.top))
          : stage.clientHeight * 0.35
      const focalX =
        focalClientX !== undefined
          ? Math.min(stage.clientWidth, Math.max(0, focalClientX - sr.left))
          : stage.clientWidth * 0.5
      const focalYRatio = focalY / stage.clientHeight
      const focalXRatio = focalX / stage.clientWidth
      const resolveShellXRatio = (shellEl: HTMLDivElement | null | undefined): number => {
        if (stage.scrollWidth > stage.clientWidth) {
          return Math.min(1, Math.max(0, (stage.scrollLeft + focalX) / stage.scrollWidth))
        }
        if (shellEl) {
          const shRect = shellEl.getBoundingClientRect()
          if (shRect.width > 0) {
            return Math.min(1, Math.max(0, ((focalClientX ?? sr.left + focalX) - shRect.left) / shRect.width))
          }
        }
        return 0.5
      }

      if (layoutMode === 'paged') {
        const shell = pageShellsRef.current.get(currentPageRef.current)
        const pageOffsetRatio =
          shell && shell.offsetHeight > 0
            ? Math.min(1, Math.max(0, (stage.scrollTop + focalY - shell.offsetTop) / shell.offsetHeight))
            : 0
        zoomAnchorRef.current = {
          page: currentPageRef.current,
          pageOffsetRatio,
          xRatio: resolveShellXRatio(shell),
          focalYRatio,
          focalXRatio
        }
        return
      }

      const focusDocY = stage.scrollTop + focalY
      let bestPage = currentPageRef.current
      let bestShell: HTMLDivElement | null = null
      let bestDist = Number.POSITIVE_INFINITY
      for (const [pageNum, el] of pageShellsRef.current.entries()) {
        const top = el.offsetTop
        const bottom = top + el.offsetHeight
        if (focusDocY >= top && focusDocY <= bottom) {
          bestPage = pageNum
          bestShell = el
          break
        }
        const dist = Math.abs((top + bottom) * 0.5 - focusDocY)
        if (dist < bestDist) {
          bestDist = dist
          bestPage = pageNum
          bestShell = el
        }
      }
      if (!bestShell) return
      const pageOffsetRatio =
        bestShell.offsetHeight > 0
          ? Math.min(1.2, Math.max(-0.2, (focusDocY - bestShell.offsetTop) / bestShell.offsetHeight))
          : 0
      zoomAnchorRef.current = {
        page: bestPage,
        pageOffsetRatio,
        xRatio: resolveShellXRatio(bestShell),
        focalYRatio,
        focalXRatio
      }
    },
    [layoutMode]
  )

  // Preserve exact page, line, and horizontal focal point across zoom & layout changes
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage || loading || loadError || !restoredRef.current || pagesMeta.length === 0) return

    isRestoringZoomRef.current = true
    if (restoreReleaseRafRef.current !== null) {
      cancelAnimationFrame(restoreReleaseRafRef.current)
      restoreReleaseRafRef.current = null
    }

    if (previousLayoutRef.current !== layoutMode) {
      previousLayoutRef.current = layoutMode
      const page = currentPageRef.current
      if (layoutMode === 'paged') {
        setActivePagedNumber(page)
        stage.scrollTo({ top: 0, left: 0, behavior: 'instant' })
        zoomAnchorRef.current = { page, pageOffsetRatio: 0, xRatio: 0.5, focalYRatio: 0.35, focalXRatio: 0.5 }
        saveScroll(
          { scrollPos: 0, pdfPage: page, readingPercent: calculateReadingPercent(page, pagesMeta.length) },
          true
        )
      } else {
        const shell = pageShellsRef.current.get(page)
        const top = shell ? Math.max(0, shell.offsetTop - 60) : 0
        stage.scrollTo({ top, left: 0, behavior: 'instant' })
        lastScrollTopRef.current = stage.scrollTop
        zoomAnchorRef.current = { page, pageOffsetRatio: 0, xRatio: 0.5, focalYRatio: 0.35, focalXRatio: 0.5 }
      }
    } else {
      const anchor = zoomAnchorRef.current
      const shell = pageShellsRef.current.get(anchor.page)
      const desiredLeft =
        stage.scrollWidth > stage.clientWidth
          ? Math.max(
              0,
              Math.min(
                stage.scrollWidth - stage.clientWidth,
                anchor.xRatio * stage.scrollWidth - stage.clientWidth * anchor.focalXRatio
              )
            )
          : 0
      if (shell) {
        const desiredTop = Math.max(
          0,
          Math.min(
            Math.max(0, stage.scrollHeight - stage.clientHeight),
            shell.offsetTop + anchor.pageOffsetRatio * shell.offsetHeight - stage.clientHeight * anchor.focalYRatio
          )
        )
        stage.scrollTo({ top: desiredTop, left: desiredLeft, behavior: 'instant' })
      } else {
        stage.scrollTo({ left: desiredLeft, behavior: 'instant' })
      }
      lastScrollTopRef.current = stage.scrollTop
    }

    restoreReleaseRafRef.current = requestAnimationFrame(() => {
      restoreReleaseRafRef.current = null
      isRestoringZoomRef.current = false
    })
  }, [effectiveZoom, layoutMode, loading, loadError, pagesMeta.length, saveScroll])

  // Non-passive two-finger pinch-to-zoom anchored at finger midpoint
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length === 2) {
        const t0 = e.touches[0]
        const t1 = e.touches[1]
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY)
        const midX = (t0.clientX + t1.clientX) * 0.5
        const midY = (t0.clientY + t1.clientY) * 0.5
        captureAnchor(stage, midX, midY)
        pinchStartRef.current = { dist, startZoom: effectiveZoomRef.current }
      }
    }

    const onTouchMove = (e: TouchEvent): void => {
      const pinch = pinchStartRef.current
      if (e.touches.length !== 2 || !pinch || pinch.dist <= 10) return
      e.preventDefault()
      const t0 = e.touches[0]
      const t1 = e.touches[1]
      const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY)
      const next = Math.min(
        2.6,
        Math.max(0.5, Number((pinch.startZoom * (dist / pinch.dist)).toFixed(2)))
      )
      if (Math.abs(next - effectiveZoomRef.current) >= 0.04) {
        onZoomChangeRef.current(next)
      }
    }

    const onTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length < 2) {
        pinchStartRef.current = null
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
  }, [captureAnchor])

  // Debounced touch text selection on PDF TextLayer
  useEffect(() => {
    let timer: number | null = null
    const onSelChange = (): void => {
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
        const sel = window.getSelection()
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
          onSelectTextRef.current(null)
          return
        }
        const range = sel.getRangeAt(0)
        const el =
          range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? (range.commonAncestorContainer as HTMLElement)
            : range.commonAncestorContainer.parentElement
        let shell = el?.closest('.pdf-page-shell') as HTMLElement | null
        if (!shell) {
          const startEl =
            range.startContainer.nodeType === Node.ELEMENT_NODE
              ? (range.startContainer as HTMLElement)
              : range.startContainer.parentElement
          shell = startEl?.closest('.pdf-page-shell') as HTMLElement | null
        }
        if (!shell) {
          onSelectTextRef.current(null)
          return
        }
        const pageNumber = Number(shell.getAttribute('data-page-number') ?? '1')
        const quote = sel.toString().replace(/\s+/g, ' ').trim()
        if (!quote) {
          onSelectTextRef.current(null)
          return
        }
        const shellRect = shell.getBoundingClientRect()
        const normRects = Array.from(range.getClientRects())
          .map((r) => {
            const left = Math.max(r.left, shellRect.left)
            const top = Math.max(r.top, shellRect.top)
            const right = Math.min(r.right, shellRect.right)
            const bottom = Math.min(r.bottom, shellRect.bottom)
            return { left, top, width: right - left, height: bottom - top }
          })
          .filter((r) => r.width > 1 && r.height > 1)
          .map((r) => ({
            x: Number(Math.min(1, Math.max(0, (r.left - shellRect.left) / shellRect.width)).toFixed(4)),
            y: Number(Math.min(1, Math.max(0, (r.top - shellRect.top) / shellRect.height)).toFixed(4)),
            w: Number(Math.min(1, Math.max(0, r.width / shellRect.width)).toFixed(4)),
            h: Number(Math.min(1, Math.max(0, r.height / shellRect.height)).toFixed(4))
          }))
        const chunks = chunksRef.current
        onSelectTextRef.current({
          quote,
          anchor: { kind: 'pdf', pageNumber, rects: normRects, quote },
          surroundingTranslate: extractSurroundingContext(chunks, quote, 'translate', pageNumber),
          surroundingExplain: extractSurroundingContext(chunks, quote, 'explain', pageNumber)
        })
      }, 250)
    }
    document.addEventListener('selectionchange', onSelChange)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelChange)
    }
  }, [])

  // Load PDF document & reuse cached FTS5 chunks
  useEffect(() => {
    let cancelled = false
    let task: ReturnType<typeof getDocument> | undefined
    setLoading(true)
    setLoadError(null)
    setPagesMeta([])
    setPdfDoc(null)
    pageTextsRef.current = []
    restoredRef.current = false

    ;(async () => {
      try {
        const bytes = await window.api.readDocumentBytes(docId)
        if (cancelled) return
        task = getDocument({ data: bytes })
        const loadedPdf = await task.promise
        if (cancelled) return

        const total = loadedPdf.numPages
        const metas: PageMeta[] = []
        for (let p = 1; p <= total; p++) {
          const page = await loadedPdf.getPage(p)
          const vp = page.getViewport({ scale: 1 })
          metas.push({ pageNumber: p, width: vp.width, height: vp.height })
        }
        if (cancelled) return

        const toc: TocItem[] = []
        try {
          const rawOutline = await loadedPdf.getOutline()
          const flatten = async (
            items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>,
            level: number
          ): Promise<void> => {
            if (!items) return
            for (const item of items) {
              let pageNumber: number | undefined
              if (item.dest) {
                try {
                  const destArray =
                    typeof item.dest === 'string'
                      ? await loadedPdf.getDestination(item.dest)
                      : item.dest
                  if (Array.isArray(destArray) && destArray[0]) {
                    pageNumber = (await loadedPdf.getPageIndex(destArray[0])) + 1
                  }
                } catch {
                  // ignore
                }
              }
              toc.push({ id: `pdf-toc-${toc.length + 1}`, title: item.title || '未命名章节', level, pageNumber })
              if (item.items?.length && level < 4) await flatten(item.items, level + 1)
            }
          }
          await flatten(rawOutline, 1)
        } catch {
          // ignore
        }

        if (toc.length === 0) {
          for (let p = 1; p <= Math.min(total, 60); p++) {
            toc.push({ id: `pdf-page-${p}`, title: `第 ${p} 页`, level: 1, pageNumber: p })
          }
        }

        if (cancelled) return
        const startPage = Math.min(total, Math.max(1, initialPdfPage))
        currentPageRef.current = startPage
        setActivePagedNumber(startPage)
        onCurrentPageChange(startPage)
        setPdfDoc(loadedPdf)
        setPagesMeta(metas)
        setLoading(false)
        tocRef.current = toc
        onParsed(toc, null, total)

        const cached = await window.api.getDocChunks(docId).catch(() => [])
        if (cancelled) return
        if (cached.length > 0) {
          const mapped = cached.map((c) => ({
            chunkIndex: c.chunkIndex,
            pageNumber: c.pageNumber,
            headingPath: c.headingPath,
            content: c.content
          }))
          chunksRef.current = mapped
          const texts: string[] = new Array(total).fill('')
          for (const c of cached) {
            if (c.pageNumber && c.pageNumber >= 1 && c.pageNumber <= total) {
              texts[c.pageNumber - 1] = texts[c.pageNumber - 1]
                ? `${texts[c.pageNumber - 1]} ${c.content}`
                : c.content
            }
          }
          pageTextsRef.current = texts
          onParsed(toc, mapped, total, false)
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err))
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
      void task?.destroy().catch(() => undefined)
    }
  }, [docId])

  // Incrementally persist PDF text into the native FTS index in small batches.
  useEffect(() => {
    if (!pdfDoc) return
    let cancelled = false
    void (async () => {
      try {
        let first = await window.api.getPdfIndexNextPage(docId)
        let indexedAny = false
        while (!cancelled && first <= pdfDoc.numPages) {
          const batchPages: string[] = []
          for (let pageNo = first; pageNo < first + 8 && pageNo <= pdfDoc.numPages; pageNo++) {
            if (cancelled) return
            try {
              const page = await pdfDoc.getPage(pageNo)
              const textContent = await page.getTextContent()
              const text = joinPdfTextItems(textContent.items.map((item) => ('str' in item ? item.str : '')))
              batchPages.push(text)
              pageTextsRef.current[pageNo - 1] = text
            } catch {
              batchPages.push('')
            }
          }
          if (cancelled) return
          if (await window.api.appendPdfIndexBatch(docId, first, batchPages, pdfDoc.numPages)) {
            indexedAny = indexedAny || batchPages.some((text) => text.trim().length > 0)
            first += batchPages.length
          } else {
            const next = await window.api.getPdfIndexNextPage(docId)
            if (next <= first) break
            first = next
          }
        }
        if (!cancelled && indexedAny) {
          const cached = await window.api.getDocChunks(docId).catch(() => [])
          if (cancelled || cached.length === 0) return
          const mapped = cached.map((c) => ({
            chunkIndex: c.chunkIndex,
            pageNumber: c.pageNumber,
            headingPath: c.headingPath,
            content: c.content
          }))
          chunksRef.current = mapped
          onParsed(tocRef.current, mapped, pdfDoc.numPages, false)
        }
      } catch {
        // Search remains available for pages already cached in memory.
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, pdfDoc])

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage || !pagesMeta.length || restoredRef.current) return
    restoredRef.current = true
    previousLayoutRef.current = layoutMode
    if (layoutMode === 'scroll') {
      const top = getRestoredScrollTop(stage, initialScrollPos, initialReadingPercent)
      stage.scrollTo({ top, behavior: 'instant' })
      const savedPage = currentPageRef.current
      if (savedPage > 1 && findVisiblePage(stage) !== savedPage) {
        const shell = pageShellsRef.current.get(savedPage)
        if (shell) stage.scrollTo({ top: Math.max(0, shell.offsetTop - 60), behavior: 'instant' })
      }
      lastScrollTopRef.current = stage.scrollTop
      captureAnchor(stage)
    } else {
      zoomAnchorRef.current = {
        page: currentPageRef.current,
        pageOffsetRatio: 0,
        xRatio: 0.5,
        focalYRatio: 0.35,
        focalXRatio: 0.5
      }
    }
  }, [captureAnchor, initialReadingPercent, initialScrollPos, layoutMode, pagesMeta.length])

  const goToPage = useCallback(
    (pageNum: number, directionHint?: PageTurnDirection) => {
      if (!pagesMeta.length) return
      const clamped = Math.min(Math.max(1, pageNum), pagesMeta.length)
      if (layoutMode === 'paged') {
        const prev = currentPageRef.current
        const dir =
          directionHint ??
          (clamped > prev ? 'next' : clamped < prev ? 'prev' : undefined)
        if (dir && clamped !== prev) {
          if (turnAnimTimerRef.current !== null) window.clearTimeout(turnAnimTimerRef.current)
          setTurnDirection(dir)
          turnAnimTimerRef.current = window.setTimeout(() => {
            turnAnimTimerRef.current = null
            setTurnDirection(null)
          }, 190)
        }
        currentPageRef.current = clamped
        setActivePagedNumber(clamped)
        onCurrentPageChange(clamped)
        stageRef.current?.scrollTo({ top: 0, behavior: 'instant' })
        saveScroll(
          { scrollPos: 0, pdfPage: clamped, readingPercent: calculateReadingPercent(clamped, pagesMeta.length) },
          true
        )
        return
      }
      const shell = pageShellsRef.current.get(clamped)
      const stage = stageRef.current
      if (shell && stage) {
        const sr = stage.getBoundingClientRect()
        const pr = shell.getBoundingClientRect()
        stage.scrollTo({ top: Math.max(0, pr.top - sr.top + stage.scrollTop - 60), behavior: 'smooth' })
      }
    },
    [layoutMode, onCurrentPageChange, pagesMeta.length, saveScroll]
  )

  useEffect(
    () => () => {
      if (turnAnimTimerRef.current !== null) window.clearTimeout(turnAnimTimerRef.current)
    },
    []
  )

  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (layoutMode !== 'paged' || e.touches.length !== 1) {
      swipeStartRef.current = null
      return
    }
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) {
      swipeStartRef.current = null
      return
    }
    const t = e.touches[0]
    swipeStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      at: performance.now(),
      scrollLeft: stageRef.current?.scrollLeft ?? 0
    }
  }

  const handleStageTouchEnd = (e: React.TouchEvent<HTMLDivElement>): void => {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    if (!start || layoutMode !== 'paged' || e.changedTouches.length === 0) return
    if (pinchStartRef.current) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    const dir = classifyHorizontalSwipe({ dx, dy, durationMs: performance.now() - start.at })
    if (!dir) return
    const stage = stageRef.current
    if (stage && stage.scrollWidth > stage.clientWidth + 4) {
      const atLeftEdge = start.scrollLeft <= 2
      const atRightEdge = start.scrollLeft + stage.clientWidth >= stage.scrollWidth - 2
      if ((dir === 'prev' && !atLeftEdge) || (dir === 'next' && !atRightEdge)) return
    }
    lastSwipeTurnAtRef.current = performance.now()
    if (dir === 'next' && currentPageRef.current < pagesMeta.length) {
      goToPage(currentPageRef.current + 1, 'next')
    } else if (dir === 'prev' && currentPageRef.current > 1) {
      goToPage(currentPageRef.current - 1, 'prev')
    }
  }

  const handlePagedPageTap = useCallback(
    (clientX?: number) => {
      if (performance.now() - lastSwipeTurnAtRef.current < 320) return
      if (layoutMode === 'paged' && typeof clientX === 'number' && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect()
        const zone = classifyTapZone(clientX, rect.left, rect.width)
        if (zone === 'prev') {
          if (currentPageRef.current > 1) goToPage(currentPageRef.current - 1, 'prev')
          return
        }
        if (zone === 'next') {
          if (currentPageRef.current < pagesMeta.length) goToPage(currentPageRef.current + 1, 'next')
          return
        }
      }
      onCenterTap()
    },
    [goToPage, layoutMode, onCenterTap, pagesMeta.length]
  )

  useEffect(() => {
    if (pagesMeta.length > 0 && pageJumpRequest) goToPage(pageJumpRequest.page)
  }, [pageJumpRequest, pagesMeta.length, goToPage])

  // ---- In-document find (#42) ----
  const findQuery = findState?.open ? findState.query.trim() : ''
  const findCaseSensitive = findState?.caseSensitive ?? false

  // Lazily extract any missing page texts, then compute matches
  useEffect(() => {
    if (!findQuery || !pdfDoc || pagesMeta.length === 0) {
      setFindMatches([])
      onFindMatchesChange?.(0)
      return
    }
    let cancelled = false
    ;(async () => {
      const total = pagesMeta.length
      const texts = pageTextsRef.current
      for (let p = 1; p <= total; p++) {
        if (cancelled) return
        if (typeof texts[p - 1] === 'string' && texts[p - 1].length > 0) continue
        try {
          const page = await pdfDoc.getPage(p)
          const tc = await page.getTextContent()
          const text = joinPdfTextItems(tc.items.map((it) => ('str' in it ? it.str : '')))
          texts[p - 1] = text
        } catch {
          texts[p - 1] = ''
        }
      }
      if (cancelled) return
      const results = searchPdfPageTexts(
        Array.from({ length: total }, (_, i) => texts[i] ?? ''),
        findQuery,
        findCaseSensitive
      )
      setFindMatches(results)
      onFindMatchesChange?.(results.length)
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, findCaseSensitive, pdfDoc, pagesMeta.length, onFindMatchesChange])

  // Jump to the page of the active match
  useEffect(() => {
    if (!findState?.open || !findQuery) return
    const match = findMatches[findState.activeIndex]
    if (!match) return
    goToPage(match.pageNumber)
    let attempts = 0
    let timer = 0
    const tryScrollToMatch = () => {
      attempts += 1
      const shell = pageShellsRef.current.get(match.pageNumber)
      const stage = stageRef.current
      const currentBox = shell?.querySelector('.mb-pdf-find-rect.is-current') as HTMLElement | null
      if (stage && currentBox) {
        const stageRect = stage.getBoundingClientRect()
        const boxRect = currentBox.getBoundingClientRect()
        stage.scrollTo({
          top: Math.max(0, boxRect.top - stageRect.top + stage.scrollTop - stage.clientHeight * 0.42),
          behavior: 'smooth'
        })
        return
      }
      if (attempts < 10) timer = window.setTimeout(tryScrollToMatch, 80)
    }
    timer = window.setTimeout(tryScrollToMatch, 80)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findState?.activeIndex, findState?.jumpNonce, findMatches, findQuery, goToPage])

  const activeMatch = findState?.open ? findMatches[findState.activeIndex ?? -1] : undefined

  useEffect(() => {
    if (!pagesMeta.length || !jumpTarget || jumpTarget.anchor.kind !== 'pdf') return
    const pdfAnchor = jumpTarget.anchor
    const firstRect = pdfAnchor.rects[0]
    const stage = stageRef.current
    const shell = pageShellsRef.current.get(pdfAnchor.pageNumber)
    if (layoutMode === 'scroll' && stage && shell && firstRect) {
      const stageRect = stage.getBoundingClientRect()
      const shellRect = shell.getBoundingClientRect()
      const boxCenterY = shellRect.top - stageRect.top + stage.scrollTop + (firstRect.y + firstRect.h / 2) * shellRect.height
      stage.scrollTo({ top: Math.max(0, boxCenterY - stage.clientHeight * 0.45), behavior: 'smooth' })
    } else {
      goToPage(pdfAnchor.pageNumber)
    }
    if (jumpTarget.noteId) {
      setFlashNoteId(jumpTarget.noteId)
      const t = window.setTimeout(() => setFlashNoteId(null), 1800)
      return () => window.clearTimeout(t)
    }
    return undefined
  }, [jumpTarget, layoutMode, pagesMeta.length, goToPage])

  const findVisiblePage = (stage: HTMLDivElement): number => {
    if (stage.scrollTop <= 0) return 1
    const sr = stage.getBoundingClientRect()
    const centerY = sr.top + sr.height * 0.35
    let best = 1
    let bestDist = Number.POSITIVE_INFINITY
    for (const [num, el] of pageShellsRef.current.entries()) {
      const r = el.getBoundingClientRect()
      const dist = Math.abs(r.top + r.height * 0.5 - centerY)
      if (dist < bestDist) {
        bestDist = dist
        best = num
      }
    }
    return best
  }

  const handleScroll = (): void => {
    const stage = stageRef.current
    if (!stage || loading || loadError || isRestoringZoomRef.current) return
    captureAnchor(stage)
    if (layoutMode !== 'scroll') return
    if (Math.abs(stage.scrollTop - lastScrollTopRef.current) < 1) return
    lastScrollTopRef.current = stage.scrollTop
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      const cur = stageRef.current
      if (!cur || isRestoringZoomRef.current) return
      const page = findVisiblePage(cur)
      if (page !== currentPageRef.current) {
        currentPageRef.current = page
        setActivePagedNumber(page)
        onCurrentPageChange(page)
      }
      saveScroll({
        scrollPos: cur.scrollTop,
        pdfPage: page,
        readingPercent: getScrollReadingPercent(cur)
      })
    })
  }

  const notesByPage = useMemo(() => {
    const map = new Map<number, NoteRecord[]>()
    for (const n of notes) {
      if (n.anchor?.kind !== 'pdf') continue
      const list = map.get(n.anchor.pageNumber)
      if (list) list.push(n)
      else map.set(n.anchor.pageNumber, [n])
    }
    return map
  }, [notes])

  const pagedMeta = pagesMeta[activePagedNumber - 1]

  return (
    <div
      ref={stageRef}
      className="m-pdf-stage"
      onScroll={handleScroll}
      onTouchStart={handleStageTouchStart}
      onTouchEnd={handleStageTouchEnd}
      onTouchCancel={() => {
        swipeStartRef.current = null
      }}
    >
      {loading ? (
        <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)' }}>
          正在加载 PDF 文档…
        </div>
      ) : loadError ? (
        <div style={{ color: 'var(--danger)', padding: 24 }}>PDF 加载失败：{loadError}</div>
      ) : (
        pdfDoc &&
        (layoutMode === 'paged' && pagedMeta ? (
          <div className={`m-pdf-paged ${turnDirection ? `m-turn-${turnDirection}` : ''}`}>
            <MobilePdfPageView
              key={pagedMeta.pageNumber}
              pdf={pdfDoc}
              meta={pagedMeta}
              zoom={effectiveZoom}
              forceVisible
              pageNotes={notesByPage.get(pagedMeta.pageNumber) ?? EMPTY_NOTES}
              flashNoteId={flashNoteId}
              findQuery={findQuery}
              findCaseSensitive={findCaseSensitive}
              findActiveMatchInPage={
                activeMatch && activeMatch.pageNumber === pagedMeta.pageNumber
                  ? activeMatch.matchIndexInPage
                  : -1
              }
              registerShellRef={registerShellRef}
              onNoteTap={onNoteTap}
              onCenterTap={handlePagedPageTap}
            />
            <div className="m-pdf-pager">
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                disabled={activePagedNumber <= 1}
                onClick={() => goToPage(activePagedNumber - 1)}
              >
                <ChevronLeft size={16} />
                上一页
              </button>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {activePagedNumber} / {pagesMeta.length}
              </span>
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                disabled={activePagedNumber >= pagesMeta.length}
                onClick={() => goToPage(activePagedNumber + 1)}
              >
                下一页
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        ) : (
          <div className="m-pdf-stack">
            {pagesMeta.map((meta) => (
              <MobilePdfPageView
                key={meta.pageNumber}
                pdf={pdfDoc}
                meta={meta}
                zoom={effectiveZoom}
                pageNotes={notesByPage.get(meta.pageNumber) ?? EMPTY_NOTES}
                flashNoteId={flashNoteId}
                findQuery={findQuery}
                findCaseSensitive={findCaseSensitive}
                findActiveMatchInPage={
                  activeMatch && activeMatch.pageNumber === meta.pageNumber
                    ? activeMatch.matchIndexInPage
                    : -1
                }
                registerShellRef={registerShellRef}
                onNoteTap={onNoteTap}
                onCenterTap={onCenterTap}
              />
            ))}
          </div>
        ))
      )}
    </div>
  )
}
