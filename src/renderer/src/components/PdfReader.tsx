import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TextLayer } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type {
  DocumentAnchor,
  NoteRecord,
  PdfLayoutMode,
  ReadingPosition,
  TocItem
} from '../../../shared/types'
import { extractSurroundingContext } from '../engine/docParser'
import {
  computePdfFindRects,
  joinPdfTextItems,
  searchPdfPageTexts,
  type PdfFindHighlightRect,
  type PdfFindMatch
} from '../engine/findInDocument'
import { getDocument } from '../engine/pdf'
import { calculateReadingPercent, getRestoredScrollTop, getScrollReadingPercent } from '../engine/readingPercent'
import { computePdfZoomAnchor, computePdfZoomScroll } from '../engine/zoomAnchor'
import type { PdfZoomAnchor, ZoomFocalPoint } from '../engine/zoomAnchor'
import { useScrollSave } from '../engine/useScrollSave'
import type { PopoverSelectionPayload } from './SelectionPopover'

interface PdfReaderProps {
  docId: string
  zoomFocalPointRef?: React.MutableRefObject<ZoomFocalPoint | null>
  zoom: number
  fitWidth: boolean
  layoutMode: PdfLayoutMode
  captureMode: boolean
  shortcutsDisabled?: boolean
  initialScrollPos: number
  initialPdfPage: number
  initialReadingPercent: number | null
  notes: NoteRecord[]
  activeCapture?: Extract<DocumentAnchor, { kind: 'pdf' }> | null
  jumpTarget: { anchor: DocumentAnchor; noteId?: string; nonce: number } | null
  pageJumpRequest: { page: number; nonce: number } | null
  findState?: {
    open: boolean
    query: string
    caseSensitive: boolean
    activeIndex: number
    navNonce: number
  }
  onFindMatchCount?: (count: number) => void
  onFitZoomChange?: (zoom: number) => void
  onParsed: (toc: TocItem[], totalPages: number) => void
  onCurrentPageChange: (page: number) => void
  onSelect: (payload: PopoverSelectionPayload) => void
  onNoteClick: (noteId: string) => void
  onNoteHoverStart: (noteId: string, rect: DOMRect) => void
  onNoteHoverEnd: () => void
  onScrollSave: (position: ReadingPosition) => void
}

interface PageMeta {
  pageNumber: number
  width: number
  height: number
}

interface MarqueeRect {
  x: number
  y: number
  w: number
  h: number
}

interface PdfPageViewProps {
  pdf: PDFDocumentProxy
  meta: PageMeta
  zoom: number
  captureMode: boolean
  altHeld: boolean
  panActive: boolean
  forceVisible?: boolean
  pageNotes: NoteRecord[]
  activeCaptureRects?: Array<{ x: number; y: number; w: number; h: number }>
  flashNoteId: string | null
  findQuery: string
  findCaseSensitive: boolean
  activeFindMatchIndexInPage: number
  registerShellRef: (pageNumber: number, el: HTMLDivElement | null) => void
  onSelect: (payload: PopoverSelectionPayload) => void
  onNoteClick: (noteId: string) => void
  onNoteHoverStart: (noteId: string, rect: DOMRect) => void
  onNoteHoverEnd: () => void
}

function findHitNoteRect(
  pageNotes: NoteRecord[],
  nx: number,
  ny: number
): { note: NoteRecord; rect: { x: number; y: number; w: number; h: number } } | null {
  const pad = 0.004
  for (const note of pageNotes) {
    if (note.anchor?.kind !== 'pdf') continue
    for (const r of note.anchor.rects) {
      if (nx >= r.x - pad && nx <= r.x + r.w + pad && ny >= r.y - pad && ny <= r.y + r.h + pad) {
        return { note, rect: r }
      }
    }
  }
  return null
}

const EMPTY_PAGE_NOTES: NoteRecord[] = []
const EMPTY_FIND_RECTS: PdfFindHighlightRect[] = []

const PdfPageView: React.FC<PdfPageViewProps> = React.memo(({
  pdf,
  meta,
  zoom,
  captureMode,
  altHeld,
  panActive,
  forceVisible,
  pageNotes,
  activeCaptureRects,
  flashNoteId,
  findQuery,
  findCaseSensitive,
  activeFindMatchIndexInPage,
  registerShellRef,
  onSelect,
  onNoteClick,
  onNoteHoverStart,
  onNoteHoverEnd
}) => {
  const shellRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const pageTextRef = useRef('')
  const [isVisible, setIsVisible] = useState(Boolean(forceVisible) || meta.pageNumber <= 3)
  const [textLayerVersion, setTextLayerVersion] = useState(0)
  const [findRects, setFindRects] = useState<PdfFindHighlightRect[]>(EMPTY_FIND_RECTS)
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)
  const marqueeCleanupRef = useRef<(() => void) | null>(null)
  const selectionUpCleanupRef = useRef<(() => void) | null>(null)
  const finishSelectionRef = useRef<() => Promise<void>>(async () => undefined)
  const hoveredNoteIdRef = useRef<string | null>(null)

  const displayWidth = Math.round(meta.width * zoom)
  const displayHeight = Math.round(meta.height * zoom)

  useEffect(() => {
    return () => {
      marqueeCleanupRef.current?.()
      selectionUpCleanupRef.current?.()
    }
  }, [])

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
      { rootMargin: '900px 400px' }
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
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
        const curCanvas = canvasRef.current
        const curTextLayerEl = textLayerRef.current
        if (!curCanvas || !curTextLayerEl) return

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

        // Render selectable transparent TextLayer aligned with viewport
        curTextLayerEl.innerHTML = ''
        curTextLayerEl.style.setProperty('--scale-factor', String(viewport.scale))
        const textContent = await page.getTextContent()
        if (cancelled) return

        pageTextRef.current = joinPdfTextItems(textContent.items.map((item) => ('str' in item ? item.str : '')))
        textLayerInstance = new TextLayer({
          textContentSource: textContent,
          container: curTextLayerEl,
          viewport
        })
        await textLayerInstance.render()
        if (!cancelled) setTextLayerVersion((v) => v + 1)
      } catch {
        // Ignore cancelled render tasks
      }
    })()

    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayerInstance?.cancel()
    }
  }, [isVisible, pdf, meta.pageNumber, zoom])

  useLayoutEffect(() => {
    const textLayerEl = textLayerRef.current
    const shell = shellRef.current
    if (!isVisible || !findQuery.trim() || !textLayerEl || !shell || textLayerEl.childNodes.length === 0) {
      setFindRects(EMPTY_FIND_RECTS)
      return
    }
    setFindRects(computePdfFindRects(textLayerEl, shell, findQuery, findCaseSensitive))
  }, [isVisible, findQuery, findCaseSensitive, textLayerVersion])

  const isMarqueeActive = captureMode || altHeld

  const finalizeMarqueeBox = async (box: MarqueeRect): Promise<void> => {
    const shell = shellRef.current
    const srcCanvas = canvasRef.current
    if (!shell || !srcCanvas || box.w < 16 || box.h < 16) return
    const shellRect = shell.getBoundingClientRect()
    if (shellRect.width <= 0 || shellRect.height <= 0 || srcCanvas.width <= 0 || srcCanvas.height <= 0) return

    const scaleX = srcCanvas.width / shellRect.width
    const scaleY = srcCanvas.height / shellRect.height

    const cropCanvas = document.createElement('canvas')
    cropCanvas.width = Math.max(1, Math.round(box.w * scaleX))
    cropCanvas.height = Math.max(1, Math.round(box.h * scaleY))
    const cropCtx = cropCanvas.getContext('2d')
    if (!cropCtx) return

    cropCtx.drawImage(
      srcCanvas,
      Math.round(box.x * scaleX),
      Math.round(box.y * scaleY),
      cropCanvas.width,
      cropCanvas.height,
      0,
      0,
      cropCanvas.width,
      cropCanvas.height
    )

    const dataUrl = cropCanvas.toDataURL('image/png')
    const imagePath = await window.api.saveCapture(dataUrl)

    const normRect = {
      x: Number((box.x / shellRect.width).toFixed(4)),
      y: Number((box.y / shellRect.height).toFixed(4)),
      w: Number((box.w / shellRect.width).toFixed(4)),
      h: Number((box.h / shellRect.height).toFixed(4))
    }

    onSelect({
      kind: 'capture',
      quote: '',
      imagePath,
      imageDataUrl: dataUrl,
      captureAnchor: {
        element: shell,
        rect: {
          left: normRect.x,
          top: normRect.y,
          width: normRect.w,
          height: normRect.h
        },
        normalized: true
      },
      anchor: {
        kind: 'pdf',
        pageNumber: meta.pageNumber,
        rects: [normRect],
        imagePath
      },
      surroundingTranslate: '',
      surroundingExplain: '',
      rect: {
        left: shellRect.left + box.x,
        top: shellRect.top + box.y,
        right: shellRect.left + box.x + box.w,
        bottom: shellRect.top + box.y + box.h
      }
    })
  }

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (panActive || e.button !== 0) return
    if (!captureMode && !e.altKey) {
      // A text selection may end in the gap between pages, so finish it wherever the button is released.
      selectionUpCleanupRef.current?.()
      const finishSelection = (): void => {
        selectionUpCleanupRef.current?.()
        void finishSelectionRef.current()
      }
      selectionUpCleanupRef.current = () => {
        window.removeEventListener('mouseup', finishSelection)
        selectionUpCleanupRef.current = null
      }
      window.addEventListener('mouseup', finishSelection)
      return
    }

    e.preventDefault()
    e.stopPropagation()
    const shell = shellRef.current
    if (!shell) return
    marqueeCleanupRef.current?.()

    const rect = shell.getBoundingClientRect()
    const start = {
      x: Math.min(Math.max(0, e.clientX - rect.left), rect.width),
      y: Math.min(Math.max(0, e.clientY - rect.top), rect.height)
    }
    dragStartRef.current = start
    setMarquee({ x: start.x, y: start.y, w: 0, h: 0 })

    const computeBox = (clientX: number, clientY: number): MarqueeRect => {
      const curRect = shellRef.current?.getBoundingClientRect() ?? rect
      const currX = Math.min(Math.max(0, clientX - curRect.left), curRect.width)
      const currY = Math.min(Math.max(0, clientY - curRect.top), curRect.height)
      return {
        x: Math.min(start.x, currX),
        y: Math.min(start.y, currY),
        w: Math.abs(currX - start.x),
        h: Math.abs(currY - start.y)
      }
    }

    const onMove = (ev: MouseEvent): void => {
      setMarquee(computeBox(ev.clientX, ev.clientY))
    }

    const cleanup = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onCancel)
      marqueeCleanupRef.current = null
    }

    const onCancel = (): void => {
      cleanup()
      dragStartRef.current = null
      setMarquee(null)
    }

    const onUp = (ev: MouseEvent): void => {
      cleanup()
      dragStartRef.current = null
      const box = computeBox(ev.clientX, ev.clientY)
      setMarquee(null)
      void finalizeMarqueeBox(box).catch(() => undefined)
    }

    marqueeCleanupRef.current = cleanup
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onCancel)
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (panActive || dragStartRef.current) return
    const shell = shellRef.current
    if (!shell) return
    const rect = shell.getBoundingClientRect()

    // Hit-test normalized PDF highlight rects even though TextLayer sits on top for text selection
    if (e.buttons === 0 && pageNotes.length > 0 && rect.width > 0 && rect.height > 0) {
      const nx = (e.clientX - rect.left) / rect.width
      const ny = (e.clientY - rect.top) / rect.height
      const hit = findHitNoteRect(pageNotes, nx, ny)
      if (hit) {
        if (hoveredNoteIdRef.current !== hit.note.id) {
          hoveredNoteIdRef.current = hit.note.id
          const boxRect = new DOMRect(
            rect.left + hit.rect.x * rect.width,
            rect.top + hit.rect.y * rect.height,
            hit.rect.w * rect.width,
            hit.rect.h * rect.height
          )
          onNoteHoverStart(hit.note.id, boxRect)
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

  const handleShellClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (panActive) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const shell = shellRef.current
    if (!shell || pageNotes.length === 0) return
    const rect = shell.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const nx = (e.clientX - rect.left) / rect.width
    const ny = (e.clientY - rect.top) / rect.height
    const hit = findHitNoteRect(pageNotes, nx, ny)
    if (hit) {
      onNoteClick(hit.note.id)
    }
  }

  const finishMarqueeOrSelection = async (): Promise<void> => {
    if (panActive || dragStartRef.current) return

    // Normal TextLayer text selection
    const sel = window.getSelection()
    const textLayerEl = textLayerRef.current
    const shell = shellRef.current
    if (!sel || sel.isCollapsed || !textLayerEl || !shell) return
    const range = sel.getRangeAt(0)
    if (!textLayerEl.contains(range.commonAncestorContainer)) return

    const quote = sel.toString().replace(/\s+/g, ' ').trim()
    if (!quote) return

    const shellRect = shell.getBoundingClientRect()
    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1
    )
    const normRects = clientRects.map((r) => ({
      x: Number(((r.left - shellRect.left) / shellRect.width).toFixed(4)),
      y: Number(((r.top - shellRect.top) / shellRect.height).toFixed(4)),
      w: Number((r.width / shellRect.width).toFixed(4)),
      h: Number((r.height / shellRect.height).toFixed(4))
    }))

    const bounding = range.getBoundingClientRect()
    const chunks = [{ content: pageTextRef.current, pageNumber: meta.pageNumber }]
    onSelect({
      kind: 'text',
      quote,
      anchor: {
        kind: 'pdf',
        pageNumber: meta.pageNumber,
        rects: normRects,
        quote
      },
      surroundingTranslate: extractSurroundingContext(chunks, quote, 'translate', meta.pageNumber),
      surroundingExplain: extractSurroundingContext(chunks, quote, 'explain', meta.pageNumber),
      textRange: { range: range.cloneRange(), content: textLayerEl },
      rect: {
        left: bounding.left,
        top: bounding.top,
        right: bounding.right,
        bottom: bounding.bottom
      }
    })
  }

  finishSelectionRef.current = finishMarqueeOrSelection

  return (
    <div
      ref={shellRef}
      className={`pdf-page-shell ${isMarqueeActive ? 'capture-mode' : ''}`}
      style={{ width: displayWidth, height: displayHeight }}
      data-page-number={meta.pageNumber}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onClick={handleShellClick}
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
              } ${
                note.imagePath ? 'is-capture' : ''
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

      <div ref={textLayerRef} className="pdf-text-layer" />

      {findRects.length > 0 && (
        <div className="pdf-find-layer">
          {findRects.map((r, idx) => (
            <div
              key={`find-${idx}`}
              className={`pdf-find-box ${
                r.matchIndexInPage === activeFindMatchIndexInPage ? 'is-current' : ''
              }`}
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

      {activeCaptureRects?.map((r, idx) => (
        <div
          key={`active-capture-${idx}`}
          className="pdf-active-capture"
          style={{
            left: `${r.x * 100}%`,
            top: `${r.y * 100}%`,
            width: `${r.w * 100}%`,
            height: `${r.h * 100}%`
          }}
        />
      ))}

      {marquee && (
        <div
          className="pdf-marquee"
          style={{
            left: marquee.x,
            top: marquee.y,
            width: marquee.w,
            height: marquee.h
          }}
        />
      )}

      <span className="pdf-page-badge">{meta.pageNumber}</span>
    </div>
  )
})

PdfPageView.displayName = 'PdfPageView'

export const PdfReader: React.FC<PdfReaderProps> = ({
  docId,
  zoomFocalPointRef,
  zoom,
  fitWidth,
  layoutMode,
  captureMode,
  shortcutsDisabled = false,
  initialScrollPos,
  initialPdfPage,
  initialReadingPercent,
  notes,
  activeCapture,
  jumpTarget,
  pageJumpRequest,
  findState,
  onFindMatchCount,
  onFitZoomChange,
  onParsed,
  onCurrentPageChange,
  onSelect,
  onNoteClick,
  onNoteHoverStart,
  onNoteHoverEnd,
  onScrollSave
}) => {
  const stageRef = useRef<HTMLDivElement>(null)
  const pageShellsRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const pageTextsCacheRef = useRef<string[]>([])
  const saveScroll = useScrollSave(onScrollSave)
  const scrollRatioRef = useRef(0)
  const scrollXRatioRef = useRef(0.5)
  const lastScrollTopRef = useRef(-1)
  const scrollRafRef = useRef<number | null>(null)
  const panRafRef = useRef<number | null>(null)
  const wheelGlideRafRef = useRef<number | null>(null)
  const wheelTargetLeftRef = useRef<number | null>(null)
  const wheelLastTimeRef = useRef<number>(0)
  const currentPageRef = useRef(initialPdfPage)
  const previousLayoutRef = useRef(layoutMode)
  const restoredRef = useRef(false)
  const prevEffectiveZoomRef = useRef<number | null>(null)
  const pendingZoomAnchorRef = useRef<PdfZoomAnchor | null>(null)
  const panStartRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null)

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
  const [pagesMeta, setPagesMeta] = useState<PageMeta[]>([])
  const [pageTextsReadyCount, setPageTextsReadyCount] = useState(0)
  const [activePagedNumber, setActivePagedNumber] = useState(1)
  const [stageInnerWidth, setStageInnerWidth] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [indexError, setIndexError] = useState(false)
  const [indexAttempt, setIndexAttempt] = useState(0)
  const [altHeld, setAltHeld] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [flashNoteId, setFlashNoteId] = useState<string | null>(null)

  const registerShellRef = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageShellsRef.current.set(pageNumber, el)
    else pageShellsRef.current.delete(pageNumber)
  }, [])

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measureWidth = (): void => {
      const { paddingLeft, paddingRight } = getComputedStyle(stage)
      setStageInnerWidth(stage.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight))
    }
    measureWidth()
    const observer = new ResizeObserver(measureWidth)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  // Size the continuous view to its widest page so scrolling cannot change the zoom.
  const widestPage = useMemo(() => pagesMeta.reduce((width, page) => Math.max(width, page.width), 0), [pagesMeta])
  const referenceWidth = layoutMode === 'paged' ? pagesMeta[activePagedNumber - 1]?.width ?? 0 : widestPage
  const effectiveZoom = fitWidth && stageInnerWidth > 0 && referenceWidth > 0
    ? Math.min(2.4, stageInnerWidth / referenceWidth)
    : zoom

  useEffect(() => {
    onFitZoomChange?.(effectiveZoom)
  }, [effectiveZoom, onFitZoomChange])

  // #71: capture the exact zoom anchor during render, while the DOM still carries
  // the OLD scaled page rects, before any layout effect re-flows the pages.
  if (
    restoredRef.current &&
    !loading &&
    !loadError &&
    prevEffectiveZoomRef.current !== null &&
    Math.abs(effectiveZoom - prevEffectiveZoomRef.current) > 1e-4
  ) {
    const stage = stageRef.current
    if (stage) {
      const focal = zoomFocalPointRef?.current
      const focalFresh = focal && Date.now() - focal.nonce < 500 ? focal : null
      const stageRect = stage.getBoundingClientRect()
      const pages: Array<{ pageNumber: number; rect: { left: number; top: number; width: number; height: number } }> = []
      for (const [pageNumber, shell] of pageShellsRef.current) {
        pages.push({ pageNumber, rect: shell.getBoundingClientRect() })
      }
      pendingZoomAnchorRef.current = computePdfZoomAnchor(
        { left: stageRect.left, top: stageRect.top, width: stage.clientWidth, height: stage.clientHeight },
        pages,
        focalFresh
      )
    }
  }
  prevEffectiveZoomRef.current = effectiveZoom

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage || loading || loadError || !restoredRef.current) return
    if (previousLayoutRef.current !== layoutMode) {
      previousLayoutRef.current = layoutMode
      const page = currentPageRef.current
      if (layoutMode === 'paged') {
        setActivePagedNumber(page)
        stage.scrollTo({ top: 0, behavior: 'instant' })
        saveScroll({ scrollPos: 0, pdfPage: page, readingPercent: calculateReadingPercent(page, pagesMeta.length) })
      } else {
        const top = getPageScrollTop(stage, page)
        stage.scrollTo({ top, behavior: 'instant' })
        const maxScroll = stage.scrollHeight - stage.clientHeight
        scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
      }
      return
    }
    // #71: exact anchor-preserving restore beats proportional ratio restore.
    const anchor = pendingZoomAnchorRef.current
    if (anchor) {
      pendingZoomAnchorRef.current = null
      const shell = pageShellsRef.current.get(anchor.pageNumber)
      if (shell) {
        const stageRect = stage.getBoundingClientRect()
        const next = computePdfZoomScroll(
          anchor,
          { left: stageRect.left, top: stageRect.top, width: stage.clientWidth, height: stage.clientHeight },
          shell.getBoundingClientRect(),
          {
            scrollTop: stage.scrollTop,
            scrollLeft: stage.scrollLeft,
            scrollHeight: stage.scrollHeight,
            scrollWidth: stage.scrollWidth
          }
        )
        stage.scrollTop = next.scrollTop
        stage.scrollLeft = next.scrollLeft
        lastScrollTopRef.current = stage.scrollTop
        const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight)
        scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
        const maxX = Math.max(0, stage.scrollWidth - stage.clientWidth)
        scrollXRatioRef.current = maxX > 0 ? stage.scrollLeft / maxX : 0.5
        if (zoomFocalPointRef) zoomFocalPointRef.current = null
        return
      }
    }
    const maxScrollX = Math.max(0, stage.scrollWidth - stage.clientWidth)
    const desiredLeft = maxScrollX > 0 ? Math.round(scrollXRatioRef.current * maxScrollX) : 0
    if (layoutMode === 'scroll') {
      const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight)
      stage.scrollTo({
        top: Math.round(scrollRatioRef.current * maxScroll),
        left: desiredLeft,
        behavior: 'instant'
      })
    } else if (maxScrollX > 0) {
      stage.scrollTo({ left: desiredLeft, behavior: 'instant' })
    }
  }, [effectiveZoom, layoutMode, loading, loadError, pagesMeta.length, saveScroll])

  // Track Alt (marquee) and Space (pan) keys
  useEffect(() => {
    if (shortcutsDisabled) {
      setAltHeld(false)
      setSpaceHeld(false)
      panStartRef.current = null
      setIsPanning(false)
      return
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Alt') setAltHeld(true)
      if (e.code === 'Space') {
        const target = e.target as HTMLElement | null
        if (target?.closest('input, textarea, select, button, [contenteditable]')) return
        e.preventDefault()
        setSpaceHeld(true)
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === 'Alt') setAltHeld(false)
      if (e.code === 'Space') setSpaceHeld(false)
    }
    const onBlur = (): void => {
      setAltHeld(false)
      setSpaceHeld(false)
      panStartRef.current = null
      setIsPanning(false)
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

  const cancelHorizontalWheelGlide = useCallback((): void => {
    if (wheelGlideRafRef.current !== null) {
      cancelAnimationFrame(wheelGlideRafRef.current)
      wheelGlideRafRef.current = null
    }
    wheelTargetLeftRef.current = null
  }, [])

  useEffect(() => {
    return () => {
      cancelHorizontalWheelGlide()
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current)
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current)
    }
  }, [cancelHorizontalWheelGlide])

  // Non-passive Shift+Wheel horizontal scroll with smooth frame-rate-independent easing
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    const stepGlide = (now: number): void => {
      const target = wheelTargetLeftRef.current
      if (target === null) {
        wheelGlideRafRef.current = null
        return
      }
      const dt = Math.min(48, Math.max(4, now - (wheelLastTimeRef.current || now)))
      wheelLastTimeRef.current = now
      const diff = target - stage.scrollLeft
      if (Math.abs(diff) <= 0.75) {
        stage.scrollLeft = target
        wheelTargetLeftRef.current = null
        wheelGlideRafRef.current = null
        return
      }
      const alpha = 1 - Math.exp(-dt / 45)
      stage.scrollLeft += diff * alpha
      wheelGlideRafRef.current = requestAnimationFrame(stepGlide)
    }

    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.metaKey) {
        cancelHorizontalWheelGlide()
        return
      }
      if (e.deltaX !== 0) {
        cancelHorizontalWheelGlide()
        return
      }
      if (!e.shiftKey || e.deltaY === 0) return
      const maxScrollX = stage.scrollWidth - stage.clientWidth
      if (maxScrollX <= 0) return

      e.preventDefault()
      const deltaPx =
        e.deltaMode === 1
          ? e.deltaY * 32
          : e.deltaMode === 2
            ? e.deltaY * stage.clientWidth * 0.85
            : e.deltaY
      const base = wheelTargetLeftRef.current ?? stage.scrollLeft
      wheelTargetLeftRef.current = Math.min(maxScrollX, Math.max(0, base + deltaPx))
      if (wheelGlideRafRef.current === null) {
        wheelLastTimeRef.current = performance.now()
        wheelGlideRafRef.current = requestAnimationFrame(stepGlide)
      }
    }

    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      stage.removeEventListener('wheel', onWheel)
      cancelHorizontalWheelGlide()
    }
  }, [cancelHorizontalWheelGlide])

  // Handle free panning via Space+Drag or Middle Mouse Drag (rAF-coalesced)
  useEffect(() => {
    if (!isPanning) return
    let pendingCoords: { x: number; y: number } | null = null

    const applyPan = (): void => {
      panRafRef.current = null
      const start = panStartRef.current
      const stage = stageRef.current
      if (!start || !stage || !pendingCoords) return
      stage.scrollLeft = start.scrollLeft - (pendingCoords.x - start.x)
      stage.scrollTop = start.scrollTop - (pendingCoords.y - start.y)
    }

    const onMouseMove = (e: MouseEvent): void => {
      pendingCoords = { x: e.clientX, y: e.clientY }
      if (panRafRef.current === null) {
        panRafRef.current = requestAnimationFrame(applyPan)
      }
    }
    const onMouseUp = (): void => {
      if (panRafRef.current !== null) {
        cancelAnimationFrame(panRafRef.current)
        panRafRef.current = null
      }
      panStartRef.current = null
      setIsPanning(false)
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      if (panRafRef.current !== null) {
        cancelAnimationFrame(panRafRef.current)
        panRafRef.current = null
      }
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [isPanning])

  // Load PDF document, outline & background text chunks
  useEffect(() => {
    let cancelled = false
    let task: ReturnType<typeof getDocument> | undefined
    setLoading(true)
    setLoadError(null)
    setPagesMeta([])
    setPdfDoc(null)
    setActivePagedNumber(1)
    pageTextsCacheRef.current = []
    setPageTextsReadyCount(0)
    prevEffectiveZoomRef.current = null
    pendingZoomAnchorRef.current = null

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
          if (cancelled) return
          const page = await loadedPdf.getPage(p)
          const vp = page.getViewport({ scale: 1 })
          metas.push({ pageNumber: p, width: vp.width, height: vp.height })
        }
        if (cancelled) return

        // Extract outline
        const toc: TocItem[] = []
        try {
          const rawOutline = await loadedPdf.getOutline()
          const flattenOutline = async (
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
                    const pageIdx = await loadedPdf.getPageIndex(destArray[0])
                    pageNumber = pageIdx + 1
                  }
                } catch {
                  // ignore unresolvable destination
                }
              }
              toc.push({
                id: `pdf-toc-${toc.length + 1}`,
                title: item.title || '未命名章节',
                level,
                pageNumber
              })
              if (item.items && item.items.length > 0 && level < 4) {
                await flattenOutline(item.items, level + 1)
              }
            }
          }
          await flattenOutline(rawOutline, 1)
        } catch {
          // ignore outline failure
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
        onParsed(toc, total)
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

  useEffect(() => {
    if (!pdfDoc) return
    let cancelled = false
    setIndexError(false)
    void (async () => {
      try {
        let first = await window.api.getPdfIndexNextPage(docId)
        while (!cancelled && first <= pdfDoc.numPages) {
          const pages: string[] = []
          for (let p = first; p < first + 8 && p <= pdfDoc.numPages; p++) {
            if (cancelled) return
            const page = await pdfDoc.getPage(p)
            const text = await page.getTextContent()
            pages.push(joinPdfTextItems(text.items.map((item) => ('str' in item ? item.str : ''))))
          }
          if (cancelled) return
          if (await window.api.appendPdfIndexBatch(docId, first, pages, pdfDoc.numPages)) {
            first += pages.length
          } else {
            const next = await window.api.getPdfIndexNextPage(docId)
            if (next <= first) throw new Error('PDF index batch rejected')
            first = next
          }
        }
      } catch {
        if (!cancelled) setIndexError(true)
      }
    })()
    return () => { cancelled = true }
  }, [docId, indexAttempt, pdfDoc])

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage || !pagesMeta.length || restoredRef.current) return
    restoredRef.current = true
    previousLayoutRef.current = layoutMode
    if (layoutMode === 'scroll') {
      const top = getRestoredScrollTop(stage, initialScrollPos, initialReadingPercent)
      stage.scrollTo({ top, behavior: 'instant' })
      const savedPage = currentPageRef.current
      if (savedPage > 1 && findCurrentVisiblePage(stage) !== savedPage) {
        stage.scrollTo({ top: getPageScrollTop(stage, savedPage), behavior: 'instant' })
      }
      const maxScroll = stage.scrollHeight - stage.clientHeight
      scrollRatioRef.current = maxScroll > 0 ? stage.scrollTop / maxScroll : 0
      lastScrollTopRef.current = stage.scrollTop
    }
    if (initialReadingPercent === null || (layoutMode === 'scroll' && stage.scrollTop !== initialScrollPos)) {
      const readingPercent = layoutMode === 'paged'
        ? calculateReadingPercent(activePagedNumber, pagesMeta.length)
        : getScrollReadingPercent(stage)
      saveScroll({ scrollPos: stage.scrollTop, pdfPage: currentPageRef.current, readingPercent }, true)
    }
  }, [activePagedNumber, initialPdfPage, initialReadingPercent, initialScrollPos, layoutMode, pagesMeta.length, saveScroll])

  const goToPage = useCallback(
    (pageNum: number) => {
      if (!pagesMeta.length) return
      const clamped = Math.min(Math.max(1, pageNum), pagesMeta.length)
      if (layoutMode === 'paged') {
        currentPageRef.current = clamped
        setActivePagedNumber(clamped)
        onCurrentPageChange(clamped)
        stageRef.current?.scrollTo({ top: 0, behavior: 'instant' })
        saveScroll({
          scrollPos: 0,
          pdfPage: clamped,
          readingPercent: calculateReadingPercent(clamped, pagesMeta.length)
        }, true)
        return
      }
      const shell = pageShellsRef.current.get(clamped)
      const stage = stageRef.current
      if (shell && stage) {
        const stageRect = stage.getBoundingClientRect()
        const shellRect = shell.getBoundingClientRect()
        const desiredTop = Math.max(0, shellRect.top - stageRect.top + stage.scrollTop - 16)
        stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
      }
    },
    [layoutMode, onCurrentPageChange, pagesMeta.length, saveScroll]
  )

  useEffect(() => {
    if (shortcutsDisabled || layoutMode !== 'paged' || pagesMeta.length === 0) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]')) return
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        goToPage(activePagedNumber - 1)
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault()
        goToPage(activePagedNumber + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePagedNumber, goToPage, layoutMode, pagesMeta.length, shortcutsDisabled])

  const goToPageRef = useRef(goToPage)
  useLayoutEffect(() => {
    goToPageRef.current = goToPage
  }, [goToPage])
  const pagesReady = pagesMeta.length > 0

  // Jump requests survive loading but must not replay when the layout changes.
  useEffect(() => {
    if (!pagesReady || !jumpTarget || jumpTarget.anchor.kind !== 'pdf') return
    const pdfAnchor = jumpTarget.anchor
    const firstRect = pdfAnchor.rects[0]
    const stage = stageRef.current
    const shell = pageShellsRef.current.get(pdfAnchor.pageNumber)
    if (layoutMode === 'scroll' && stage && shell && firstRect) {
      const stageRect = stage.getBoundingClientRect()
      const shellRect = shell.getBoundingClientRect()
      const boxCenterY =
        shellRect.top - stageRect.top + stage.scrollTop + (firstRect.y + firstRect.h / 2) * shellRect.height
      const desiredTop = Math.max(0, boxCenterY - stage.clientHeight * 0.45)
      stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
    } else {
      goToPageRef.current(pdfAnchor.pageNumber)
    }
    if (jumpTarget.noteId) {
      setFlashNoteId(jumpTarget.noteId)
      const timer = window.setTimeout(() => setFlashNoteId(null), 1800)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [jumpTarget, layoutMode, pagesReady])

  useEffect(() => {
    if (pagesReady && pageJumpRequest) goToPageRef.current(pageJumpRequest.page)
  }, [pageJumpRequest, pagesReady])

  // Lazily extract per-page text when Ctrl+F is active so cross-page search works instantaneously
  useEffect(() => {
    if (!pdfDoc || !findState?.open) return
    if (pageTextsCacheRef.current.length >= pdfDoc.numPages) {
      if (pageTextsReadyCount < pdfDoc.numPages) setPageTextsReadyCount(pdfDoc.numPages)
      return
    }
    let cancelled = false
    void (async () => {
      const next = [...pageTextsCacheRef.current]
      for (let p = next.length + 1; p <= pdfDoc.numPages; p++) {
        if (cancelled) return
        const page = await pdfDoc.getPage(p)
        const textContent = await page.getTextContent()
        const text = joinPdfTextItems(textContent.items.map((item) => ('str' in item ? item.str : '')))
        next[p - 1] = text
        if (p % 10 === 0 || p === pdfDoc.numPages) {
          pageTextsCacheRef.current = next
          if (!cancelled) setPageTextsReadyCount(next.length)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pdfDoc, findState?.open, pageTextsReadyCount])

  const activeFindQuery = findState?.open ? findState.query : ''
  const pdfFindMatches = useMemo<PdfFindMatch[]>(() => {
    void pageTextsReadyCount
    if (!activeFindQuery.trim() || pageTextsCacheRef.current.length === 0) return []
    return searchPdfPageTexts(
      pageTextsCacheRef.current,
      activeFindQuery,
      Boolean(findState?.caseSensitive)
    )
  }, [activeFindQuery, findState?.caseSensitive, pageTextsReadyCount])

  useEffect(() => {
    onFindMatchCount?.(pdfFindMatches.length)
  }, [pdfFindMatches.length, onFindMatchCount])

  const activePdfFindMatch = useMemo(() => {
    if (!findState?.open || pdfFindMatches.length === 0) return null
    const idx =
      ((findState.activeIndex % pdfFindMatches.length) + pdfFindMatches.length) %
      pdfFindMatches.length
    return pdfFindMatches[idx] ?? null
  }, [findState?.open, findState?.activeIndex, pdfFindMatches])

  useEffect(() => {
    if (!pagesReady || !activePdfFindMatch) return
    const targetPage = activePdfFindMatch.pageNumber
    goToPageRef.current(targetPage)

    // The target page may still be rendering its text layer, so wait for the highlight to exist.
    let attempts = 0
    let timer = 0
    const centerOnMatch = (): void => {
      const shell = pageShellsRef.current.get(targetPage)
      const stage = stageRef.current
      const currentBox = shell?.querySelector('.pdf-find-box.is-current') as HTMLElement | null
      if (stage && currentBox) {
        const stageRect = stage.getBoundingClientRect()
        const boxRect = currentBox.getBoundingClientRect()
        const desiredTop = Math.max(
          0,
          boxRect.top - stageRect.top + stage.scrollTop - stage.clientHeight * 0.42
        )
        stage.scrollTo({ top: desiredTop, behavior: 'smooth' })
      } else if (++attempts < 20) {
        timer = window.setTimeout(centerOnMatch, 80)
      }
    }
    timer = window.setTimeout(centerOnMatch, 80)
    return () => window.clearTimeout(timer)
  }, [pagesReady, activePdfFindMatch, findState?.navNonce])

  const getPageScrollTop = (stage: HTMLDivElement, page: number): number => {
    if (page === 1) return 0
    const shell = pageShellsRef.current.get(page)
    if (!shell) return 0
    return shell.offsetTop - Math.max(0, stage.clientHeight * 0.35 - shell.offsetHeight * 0.5)
  }

  const findCurrentVisiblePage = (stage: HTMLDivElement): number => {
    if (stage.scrollTop === 0) return 1
    const stageRect = stage.getBoundingClientRect()
    const centerY = stageRect.top + stageRect.height * 0.35

    let bestPage = 1
    let bestDist = Number.POSITIVE_INFINITY
    for (const [pageNum, el] of pageShellsRef.current.entries()) {
      const r = el.getBoundingClientRect()
      const dist = Math.abs(r.top + r.height * 0.5 - centerY)
      if (dist < bestDist) {
        bestDist = dist
        bestPage = pageNum
      }
    }
    return bestPage
  }

  const handleScroll = (): void => {
    const stage = stageRef.current
    if (!stage || loading || loadError) return
    const maxScrollX = stage.scrollWidth - stage.clientWidth
    if (maxScrollX > 0) scrollXRatioRef.current = stage.scrollLeft / maxScrollX
    if (layoutMode !== 'scroll') return

    // Skip vertical page detection & state updates during pure horizontal scrolling
    const currentTop = stage.scrollTop
    if (Math.abs(currentTop - lastScrollTopRef.current) < 0.5) return
    lastScrollTopRef.current = currentTop

    if (scrollRafRef.current !== null) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      const curStage = stageRef.current
      if (!curStage || loading || loadError || layoutMode !== 'scroll') return
      const page = findCurrentVisiblePage(curStage)
      const maxScroll = curStage.scrollHeight - curStage.clientHeight
      if (maxScroll > 0) scrollRatioRef.current = curStage.scrollTop / maxScroll
      if (page !== currentPageRef.current) {
        currentPageRef.current = page
        setActivePagedNumber(page)
        onCurrentPageChange(page)
      }
      saveScroll({
        scrollPos: curStage.scrollTop,
        pdfPage: page,
        readingPercent: getScrollReadingPercent(curStage)
      })
    })
  }

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    cancelHorizontalWheelGlide()
    const stage = stageRef.current
    if (!stage) return
    const isMiddlePan = e.button === 1
    const isSpacePan = e.button === 0 && spaceHeld && !captureMode && !altHeld
    if (!isMiddlePan && !isSpacePan) return
    e.preventDefault()
    panStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop
    }
    setIsPanning(true)
  }

  const notesByPage = useMemo(() => {
    const map = new Map<number, NoteRecord[]>()
    for (const note of notes) {
      if (note.anchor?.kind !== 'pdf') continue
      const list = map.get(note.anchor.pageNumber)
      if (list) list.push(note)
      else map.set(note.anchor.pageNumber, [note])
    }
    return map
  }, [notes])

  const pagedMeta = pagesMeta[activePagedNumber - 1]
  const panActive = spaceHeld || isPanning

  return (
    <div
      ref={stageRef}
      className={`reader-stage pdf-reader-stage ${isPanning ? 'is-panning' : spaceHeld ? 'is-pan-ready' : ''}`}
      onScroll={handleScroll}
      onMouseDown={handleStageMouseDown}
    >
      {(captureMode || altHeld) && !activeCapture && (
        <div className="reader-capture-overlay">
          <div className="reader-capture-hint">拖拽框选区域以识别或翻译公式与图表（Esc 取消）</div>
        </div>
      )}

      {indexError && !loading && !loadError && (
        <div className="pdf-index-notice" role="status">
          文本索引已暂停，PDF 仍可阅读。
          <button type="button" className="btn-secondary btn-sm" onClick={() => setIndexAttempt((value) => value + 1)}>
            继续索引
          </button>
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)' }}>
          正在渲染 PDF 文档…
        </div>
      ) : loadError ? (
        <div className="paper-sheet" style={{ color: 'var(--danger)' }}>
          PDF 加载失败：{loadError}
        </div>
      ) : (
        pdfDoc &&
        (layoutMode === 'paged' && pagedMeta ? (
          <div className="pdf-paged-stage">
              <PdfPageView
              key={pagedMeta.pageNumber}
              pdf={pdfDoc}
              meta={pagedMeta}
              zoom={effectiveZoom}
              captureMode={captureMode}
              altHeld={altHeld}
              panActive={panActive}
              forceVisible
              pageNotes={notesByPage.get(pagedMeta.pageNumber) ?? EMPTY_PAGE_NOTES}
              activeCaptureRects={
                activeCapture?.pageNumber === pagedMeta.pageNumber ? activeCapture.rects : undefined
              }
              flashNoteId={flashNoteId}
              findQuery={activeFindQuery}
              findCaseSensitive={Boolean(findState?.caseSensitive)}
              activeFindMatchIndexInPage={
                activePdfFindMatch?.pageNumber === pagedMeta.pageNumber
                  ? activePdfFindMatch.matchIndexInPage
                  : -1
              }
              registerShellRef={registerShellRef}
              onSelect={onSelect}
              onNoteClick={onNoteClick}
              onNoteHoverStart={onNoteHoverStart}
              onNoteHoverEnd={onNoteHoverEnd}
            />

            <div className="pdf-pager-bar">
              <button
                className="btn-secondary btn-sm"
                disabled={activePagedNumber <= 1}
                onClick={() => goToPage(activePagedNumber - 1)}
              >
                <ChevronLeft size={14} />
                <span>上一页</span>
              </button>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                第 {activePagedNumber} / {pagesMeta.length} 页
              </span>
              <button
                className="btn-secondary btn-sm"
                disabled={activePagedNumber >= pagesMeta.length}
                onClick={() => goToPage(activePagedNumber + 1)}
              >
                <span>下一页</span>
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        ) : (
          <div className="pdf-stack">
            {pagesMeta.map((meta) => (
                <PdfPageView
                key={meta.pageNumber}
                pdf={pdfDoc}
                meta={meta}
                zoom={effectiveZoom}
                captureMode={captureMode}
                altHeld={altHeld}
                panActive={panActive}
                pageNotes={notesByPage.get(meta.pageNumber) ?? EMPTY_PAGE_NOTES}
                activeCaptureRects={
                  activeCapture?.pageNumber === meta.pageNumber ? activeCapture.rects : undefined
                }
                flashNoteId={flashNoteId}
                findQuery={activeFindQuery}
                findCaseSensitive={Boolean(findState?.caseSensitive)}
                activeFindMatchIndexInPage={
                  activePdfFindMatch?.pageNumber === meta.pageNumber
                    ? activePdfFindMatch.matchIndexInPage
                    : -1
                }
                registerShellRef={registerShellRef}
                onSelect={onSelect}
                onNoteClick={onNoteClick}
                onNoteHoverStart={onNoteHoverStart}
                onNoteHoverEnd={onNoteHoverEnd}
              />
            ))}
          </div>
        ))
      )}
    </div>
  )
}
