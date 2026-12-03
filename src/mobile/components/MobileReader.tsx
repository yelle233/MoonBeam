import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Globe,
  Heart,
  Highlighter,
  List,
  MapPin,
  MessageSquare,
  Minus,
  Plus,
  RotateCcw,
  ScanSearch,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Underline,
  X
} from 'lucide-react'
import {
  ACCENT_PRESETS,
  DEFAULT_APPEARANCE,
  PAPER_BG_PRESETS,
  resolveFontStack
} from '../../shared/appearance'
import { HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_MAP } from '../../shared/highlightColors'
import { isLocalModelEndpoint } from '../../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  ChatMessage,
  DocChunk,
  DocChunkInput,
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  NoteMarkStyle,
  NoteRecord,
  PaperBgPreset,
  ReadingPosition,
  SearchSource,
  TocItem
} from '../../shared/types'
import { MarkdownView } from '../../renderer/src/components/MarkdownView'
import { buildOutlineTree, type OutlineNode } from '../../renderer/src/engine/outlineTree'
import {
  buildMapOutlineSegmentMessages,
  buildReduceOutlineMessages,
  buildSinglePassOutlineMessages,
  buildTutorMessages,
  FULL_TEXT_CONTEXT_CHAR_LIMIT,
  getFormattedFullTextLength
} from '../../renderer/src/engine/prompts'
import { useReadingHistory } from '../../renderer/src/engine/useReadingHistory'
import { registerMobileBackHandler, resolveMobileAssetUrl } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileFlowReader } from './MobileFlowReader'
import { MobilePdfReader } from './MobilePdfReader'
import { MobileSelect } from './MobileSelect'
import { MobileSelectionBar, type MobileSelectionPayload } from './MobileSelectionBar'

type ActiveSheet = null | 'outline' | 'tutor' | 'notes' | 'appearance'

const READER_FONT_TILES = [
  { id: '', label: '无衬线' },
  { id: 'serif', label: '衬线' },
  { id: 'kaiti', label: '楷体' }
] as const

const UI_FONT_TILES = [
  { id: '', label: '系统' },
  { id: 'serif', label: '衬线' }
] as const

interface MobileReaderProps {
  doc: DocumentRecord
  docs: DocumentRecord[]
  settings: AppSettings
  readerFontFamily: string
  notes: NoteRecord[]
  chatMessages: ChatMessage[]
  onBack: () => void
  onSwitchDoc: (doc: DocumentRecord) => void
  onToggleFavorite: () => void
  onSavePosition: (pos: ReadingPosition) => void
  onOutlineSaved: (docId: string, outlineMd: string) => void
  onSaveNote: (params: {
    anchor: DocumentAnchor | null
    quoteText: string | null
    imagePath: string | null
    highlightColor: HighlightColor
    markStyle: NoteMarkStyle
    contentMd: string
  }) => Promise<void>
  onUpdateNote: (
    id: string,
    patch: { contentMd?: string; highlightColor?: HighlightColor; markStyle?: NoteMarkStyle }
  ) => Promise<void>
  onDeleteNote: (id: string) => Promise<void>
  onExportNotes: () => Promise<void>
  onChatSaved: (msg: ChatMessage) => void
  onClearChat: () => void
  onQuickAppearance: (patch: Partial<AppSettingsUpdate>) => void
  onSwitchProvider: (providerId: string) => void
  onNotice: (msg: string) => void
}

function runLlmOnce(
  requestId: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  useFastModel: boolean,
  signal: AbortSignal,
  onDelta?: (text: string) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    let acc = ''
    let settled = false
    const finish = (cb: () => void): void => {
      if (settled) return
      settled = true
      unsub()
      signal.removeEventListener('abort', onAbort)
      cb()
    }
    const onAbort = (): void => {
      void window.api.abortLlmStream(requestId)
      finish(() => reject(new DOMException('Aborted', 'AbortError')))
    }
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== requestId) return
      if (ev.type === 'delta') {
        acc += ev.delta
        if (!signal.aborted) onDelta?.(acc)
      } else if (ev.type === 'done') {
        finish(() => resolve(ev.fullText || acc))
      } else if (ev.type === 'error') {
        finish(() => reject(new Error(ev.error)))
      }
    })
    signal.addEventListener('abort', onAbort, { once: true })
    void window.api.startLlmStream({ requestId, messages, useFastModel })
  })
}

export const MobileReader: React.FC<MobileReaderProps> = ({
  doc,
  docs,
  settings,
  readerFontFamily,
  notes,
  chatMessages,
  onBack,
  onSwitchDoc,
  onToggleFavorite,
  onSavePosition,
  onOutlineSaved,
  onSaveNote,
  onUpdateNote,
  onDeleteNote,
  onExportNotes,
  onChatSaved,
  onClearChat,
  onQuickAppearance,
  onSwitchProvider,
  onNotice
}) => {
  useReadingHistory(doc.id)

  const [chromeVisible, setChromeVisible] = useState(true)
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null)
  const [outlineTab, setOutlineTab] = useState<'toc' | 'library'>('toc')
  const [toc, setToc] = useState<TocItem[]>([])
  const [chunks, setChunks] = useState<DocChunk[]>([])
  const [pdfPage, setPdfPage] = useState(doc.lastPdfPage || 1)
  const [pdfTotalPages, setPdfTotalPages] = useState(0)
  const [pdfZoom, setPdfZoom] = useState(1.0)
  const [pdfFitZoom, setPdfFitZoom] = useState<number | null>(null)
  const [pdfPageInput, setPdfPageInput] = useState('')
  const [pageJumpOpen, setPageJumpOpen] = useState(false)
  const [captureMode, setCaptureMode] = useState(false)
  const [captureMarquee, setCaptureMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const captureStartRef = useRef<{ x: number; y: number } | null>(null)
  const [selection, setSelection] = useState<MobileSelectionPayload | null>(null)
  const [inspectNoteId, setInspectNoteId] = useState<string | null>(null)
  const [editingNoteText, setEditingNoteText] = useState('')
  const [expandedSourcesMap, setExpandedSourcesMap] = useState<Record<string, boolean>>({})
  const [jumpTarget, setJumpTarget] = useState<{
    anchor: DocumentAnchor
    noteId?: string
    nonce: number
  } | null>(null)
  const [tocJumpTarget, setTocJumpTarget] = useState<{ headingId: string; nonce: number } | null>(null)
  const [pdfPageJump, setPdfPageJump] = useState<{ page: number; nonce: number } | null>(null)

  // Outline generation state
  const [outlineGenerating, setOutlineGenerating] = useState(false)
  const [outlineProgress, setOutlineProgress] = useState('')
  const [outlineStream, setOutlineStream] = useState('')
  const [outlineError, setOutlineError] = useState<string | null>(null)
  const outlineAbortRef = useRef<AbortController | null>(null)

  // Tutor chat state
  const [chatInput, setChatInput] = useState('')
  const [attachedQuote, setAttachedQuote] = useState<string | null>(null)
  const [attachedImage, setAttachedImage] = useState<string | null>(null)
  const [attachedExplanation, setAttachedExplanation] = useState<string | undefined>(undefined)
  const [includeFullText, setIncludeFullText] = useState(true)
  const [enableWebSearch, setEnableWebSearch] = useState(false)
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingStatus, setStreamingStatus] = useState('')
  const [streamingSources, setStreamingSources] = useState<SearchSource[]>([])
  const [chatError, setChatError] = useState<string | null>(null)

  const activeReqRef = useRef<string | null>(null)
  const sendingRef = useRef(false)
  const sendEpochRef = useRef(0)
  const streamingTextRef = useRef('')
  const streamingSourcesRef = useRef<SearchSource[]>([])
  const chatEndRef = useRef<HTMLDivElement>(null)
  const docIdRef = useRef(doc.id)
  docIdRef.current = doc.id

  // Hardware/Gesture back stack inside Reader
  useEffect(() => {
    return registerMobileBackHandler(() => {
      if (captureMode) {
        setCaptureMode(false)
        setCaptureMarquee(null)
        captureStartRef.current = null
        return true
      }
      if (pageJumpOpen) {
        setPageJumpOpen(false)
        return true
      }
      if (inspectNoteId) {
        setInspectNoteId(null)
        return true
      }
      if (activeSheet) {
        setActiveSheet(null)
        return true
      }
      if (selection) {
        window.getSelection()?.removeAllRanges()
        setSelection(null)
        return true
      }
      onBack()
      return true
    })
  }, [captureMode, pageJumpOpen, inspectNoteId, activeSheet, selection, onBack])

  // Abort active streams on unmount or doc change
  useEffect(() => {
    return () => {
      outlineAbortRef.current?.abort()
      if (activeReqRef.current) {
        void window.api.abortLlmStream(activeReqRef.current)
        activeReqRef.current = null
      }
    }
  }, [doc.id])

  useEffect(() => {
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== activeReqRef.current) return
      if (ev.type === 'status') {
        setStreamingStatus(ev.status)
      } else if (ev.type === 'sources') {
        streamingSourcesRef.current = ev.sources
        setStreamingSources(ev.sources)
        setStreamingStatus('')
      } else if (ev.type === 'delta') {
        setStreamingStatus('')
        streamingTextRef.current += ev.delta
        setStreamingText(streamingTextRef.current)
      } else if (ev.type === 'done') {
        const finalText = ev.fullText || streamingTextRef.current
        const finalSources = ev.sources ?? streamingSourcesRef.current
        const targetId = docIdRef.current
        activeReqRef.current = null
        sendingRef.current = false
        streamingTextRef.current = ''
        streamingSourcesRef.current = []
        setIsStreaming(false)
        setStreamingText('')
        setStreamingStatus('')
        setStreamingSources([])
        if (targetId && finalText.trim()) {
          void window.api
            .addChatMessage({
              docId: targetId,
              role: 'assistant',
              content: finalText,
              sources: finalSources
            })
            .then((saved) => {
              if (docIdRef.current === targetId) onChatSaved(saved)
            })
        }
      } else if (ev.type === 'error') {
        activeReqRef.current = null
        sendingRef.current = false
        streamingTextRef.current = ''
        streamingSourcesRef.current = []
        setIsStreaming(false)
        setStreamingText('')
        setStreamingStatus('')
        setStreamingSources([])
        setChatError(ev.error)
      }
    })
    return unsub
  }, [onChatSaved])

  useEffect(() => {
    if (activeSheet === 'tutor') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [activeSheet, chatMessages, streamingText])

  const handleParsed = useCallback(
    (parsedToc: TocItem[], parsedChunks: DocChunkInput[] | null, persistChunks = true) => {
      setToc(parsedToc)
      if (parsedChunks === null) return
      const materialized: DocChunk[] = parsedChunks.map((c, idx) => ({
        id: `${doc.id}-${idx}`,
        docId: doc.id,
        chunkIndex: c.chunkIndex,
        pageNumber: c.pageNumber,
        headingPath: c.headingPath,
        content: c.content
      }))
      setChunks(materialized)
      if (persistChunks && parsedChunks.length > 0) {
        void window.api.saveDocChunks(doc.id, parsedChunks)
      }
    },
    [doc.id]
  )

  const handleStopTutor = (): void => {
    sendEpochRef.current += 1
    if (activeReqRef.current) {
      void window.api.abortLlmStream(activeReqRef.current)
      activeReqRef.current = null
    }
    const partial = streamingTextRef.current.trim()
    const partialSources = streamingSourcesRef.current
    const targetId = docIdRef.current
    sendingRef.current = false
    streamingTextRef.current = ''
    streamingSourcesRef.current = []
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus('')
    setStreamingSources([])
    if (targetId && partial) {
      void window.api
        .addChatMessage({
          docId: targetId,
          role: 'assistant',
          content: partial,
          sources: partialSources
        })
        .then((saved) => {
          if (docIdRef.current === targetId) onChatSaved(saved)
        })
    }
  }

  const handleClearTutor = (): void => {
    sendEpochRef.current += 1
    if (activeReqRef.current) {
      void window.api.abortLlmStream(activeReqRef.current)
      activeReqRef.current = null
    }
    sendingRef.current = false
    streamingTextRef.current = ''
    streamingSourcesRef.current = []
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus('')
    setStreamingSources([])
    setChatError(null)
    onClearChat()
  }

  const handleSendTutor = async (): Promise<void> => {
    const question = chatInput.trim()
    if (!question || isStreaming || sendingRef.current) return
    sendingRef.current = true
    const targetId = doc.id
    const epoch = ++sendEpochRef.current
    setChatError(null)

    const quote = attachedQuote
    const imgPath = attachedImage
    const prior = attachedExplanation ? `\n\n[先前解释]\n${attachedExplanation}` : ''

    try {
      const userSaved = await window.api.addChatMessage({
        docId: targetId,
        role: 'user',
        content: question,
        quoteText: quote,
        imagePath: imgPath
      })
      if (epoch !== sendEpochRef.current || docIdRef.current !== targetId) {
        sendingRef.current = false
        return
      }
      onChatSaved(userSaved)
      setChatInput('')
      setAttachedQuote(null)
      setAttachedImage(null)
      setAttachedExplanation(undefined)

      const formattedLen = getFormattedFullTextLength(chunks)
      const canUseFullText =
        includeFullText && chunks.length > 0 && formattedLen <= FULL_TEXT_CONTEXT_CHAR_LIMIT
      const retrieved = canUseFullText
        ? []
        : await window.api.searchDocChunks(targetId, `${question} ${quote ?? ''}`.trim(), 5).catch(() => [])

      if (epoch !== sendEpochRef.current || docIdRef.current !== targetId) {
        sendingRef.current = false
        return
      }

      const messages = buildTutorMessages({
        docTitle: doc.title,
        outlineMd: doc.outlineMd,
        toc,
        allChunks: chunks,
        currentPage: doc.format === 'pdf' ? pdfPage : undefined,
        includeFullText,
        attachedQuote: quote ? `${quote}${prior}` : prior || null,
        hasImage: Boolean(imgPath),
        retrievedChunks: retrieved,
        history: chatMessages,
        userQuestion: question,
        customPrompts: settings.customPrompts
      })

      const requestId = `mtutor-${crypto.randomUUID()}`
      activeReqRef.current = requestId
      streamingTextRef.current = ''
      streamingSourcesRef.current = []
      setIsStreaming(true)
      setStreamingText('')
      setStreamingSources([])
      setStreamingStatus(enableWebSearch ? '正在准备联网检索…' : '正在思考…')

      await window.api.startLlmStream({
        requestId,
        messages,
        useFastModel: false,
        imagePath: imgPath,
        enableWebSearch,
        searchQuery: `${doc.title} ${question}`.slice(0, 180)
      })
    } catch (err) {
      if (epoch === sendEpochRef.current) {
        activeReqRef.current = null
        sendingRef.current = false
        setIsStreaming(false)
        setStreamingStatus('')
        setChatError(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const finishCaptureMarquee = async (box: { x: number; y: number; w: number; h: number }): Promise<void> => {
    setCaptureMode(false)
    setCaptureMarquee(null)
    if (box.w < 20 || box.h < 20) return
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
    try {
      const captured = await window.api.capturePageRegion({
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h
      })
      const anchor: DocumentAnchor =
        doc.format === 'pdf'
          ? {
              kind: 'pdf',
              pageNumber: pdfPage,
              rects: [{ x: 0.05, y: 0.05, w: 0.9, h: 0.2 }],
              imagePath: captured.imagePath
            }
          : {
              kind: 'flow',
              blockIndex: 0,
              startOffset: 0,
              endOffset: 0,
              quote: '',
              imagePath: captured.imagePath
            }
      setSelection({
        kind: 'capture',
        quote: '',
        imagePath: captured.imagePath,
        imageDataUrl: captured.dataUrl,
        anchor,
        surroundingTranslate: '',
        surroundingExplain: ''
      })
    } catch (err) {
      onNotice(err instanceof Error ? err.message : '截取画面失败')
    }
  }

  const handleGenerateOutline = async (): Promise<void> => {
    if (outlineGenerating) return
    if (chunks.length === 0) {
      setOutlineError('文档正在解析中，请稍候。')
      return
    }
    outlineAbortRef.current?.abort()
    const controller = new AbortController()
    outlineAbortRef.current = controller
    setOutlineGenerating(true)
    setOutlineError(null)
    setOutlineStream('')

    try {
      const totalChars = chunks.reduce((s, c) => s + c.content.length, 0)
      let result = ''
      if (totalChars <= 14000) {
        setOutlineProgress('正在提炼全文架构导读…')
        result = await runLlmOnce(
          `moutline-${crypto.randomUUID()}`,
          buildSinglePassOutlineMessages(doc.title, toc, chunks, settings.customPrompts),
          false,
          controller.signal,
          (t) => setOutlineStream(t)
        )
      } else {
        const segCount = Math.min(5, Math.max(3, Math.ceil(totalChars / 9000)))
        const perSeg = Math.ceil(chunks.length / segCount)
        const summaries: string[] = []
        for (let i = 0; i < segCount; i++) {
          if (controller.signal.aborted) return
          const slice = chunks.slice(i * perSeg, (i + 1) * perSeg)
          if (slice.length === 0) continue
          setOutlineProgress(`长文档分段摘要中 (${i + 1}/${segCount})…`)
          const segText = slice
            .map((c) => (c.headingPath ? `[${c.headingPath}]\n${c.content}` : c.content))
            .join('\n\n')
          const sum = await runLlmOnce(
            `moutline-map-${i}-${crypto.randomUUID()}`,
            buildMapOutlineSegmentMessages(doc.title, i + 1, segCount, segText),
            true,
            controller.signal
          )
          summaries.push(sum)
        }
        setOutlineProgress('正在汇总生成导读…')
        result = await runLlmOnce(
          `moutline-reduce-${crypto.randomUUID()}`,
          buildReduceOutlineMessages(doc.title, toc, summaries, settings.customPrompts),
          false,
          controller.signal,
          (t) => setOutlineStream(t)
        )
      }
      if (controller.signal.aborted) return
      await window.api.updateOutline(doc.id, result)
      onOutlineSaved(doc.id, result)
    } catch (err) {
      if (!controller.signal.aborted) {
        setOutlineError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (outlineAbortRef.current === controller) {
        outlineAbortRef.current = null
        setOutlineGenerating(false)
        setOutlineProgress('')
      }
    }
  }

  const outlineTree = useMemo(() => buildOutlineTree(toc), [toc])
  const totalFormattedChars = useMemo(() => getFormattedFullTextLength(chunks), [chunks])
  const isOverFullTextLimit = totalFormattedChars > FULL_TEXT_CONTEXT_CHAR_LIMIT

  const inspectedNote = useMemo(
    () => notes.find((n) => n.id === inspectNoteId) ?? null,
    [notes, inspectNoteId]
  )

  useEffect(() => {
    if (inspectedNote) setEditingNoteText(inspectedNote.contentMd)
  }, [inspectedNote?.id])

  const renderTocNodes = (nodes: OutlineNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => (
      <React.Fragment key={node.item.id}>
        <button
          type="button"
          className="m-toc-item"
          style={{ paddingLeft: 10 + depth * 16 }}
          onClick={() => {
            setActiveSheet(null)
            if (doc.format === 'pdf' && node.item.pageNumber) {
              setPdfPageJump({ page: node.item.pageNumber, nonce: Date.now() })
            } else {
              setTocJumpTarget({ headingId: node.item.id, nonce: Date.now() })
            }
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {node.item.title}
          </span>
          {node.item.pageNumber ? (
            <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>
              P{node.item.pageNumber}
            </span>
          ) : (
            <ChevronRight size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          )}
        </button>
        {node.children.length > 0 && renderTocNodes(node.children, depth + 1)}
      </React.Fragment>
    ))

  const subtitleText =
    doc.format === 'pdf'
      ? pdfTotalPages > 0
        ? `第 ${pdfPage} / ${pdfTotalPages} 页 · ${doc.readingPercent ?? 0}%`
        : 'PDF'
      : `阅读进度 ${doc.readingPercent ?? 0}%`

  return (
    <div className="m-reader-shell">
      {/* Immersive Auto-Hide Top Bar */}
      <header className={`m-reader-topbar ${chromeVisible ? '' : 'is-hidden'}`}>
        <div className="m-reader-topbar-inner">
          <button type="button" className="m-icon-btn" onClick={onBack} aria-label="返回书架">
            <ArrowLeft size={21} />
          </button>
          <div
            className="m-reader-title-wrap"
            onClick={() => {
              if (doc.format === 'pdf' && pdfTotalPages > 1) {
                setPdfPageInput(String(pdfPage))
                setPageJumpOpen(true)
              }
            }}
          >
            <span className="m-reader-title">{doc.title}</span>
            <span className="m-reader-subtitle">{subtitleText}</span>
          </div>
          <button
            type="button"
            className={`m-icon-btn ${captureMode ? 'active' : ''}`}
            onClick={() => {
              setSelection(null)
              setActiveSheet(null)
              setCaptureMode((v) => !v)
            }}
            aria-label="框选识别"
          >
            <ScanSearch size={19} />
          </button>
          <button
            type="button"
            className={`m-icon-btn ${doc.isFavorite ? 'active' : ''}`}
            onClick={onToggleFavorite}
            aria-label={doc.isFavorite ? '取消收藏' : '收藏'}
          >
            <Heart size={19} fill={doc.isFavorite ? 'currentColor' : 'none'} />
          </button>
        </div>
      </header>

      {/* Touch Capture Overlay for Formulas / Diagrams */}
      {captureMode && (
        <>
          <div className="m-capture-hint">
            <span>拖拽框选区域以识别或翻译公式与图表</span>
            <button
              type="button"
              style={{ color: 'inherit', fontWeight: 700 }}
              onClick={() => {
                setCaptureMode(false)
                setCaptureMarquee(null)
              }}
            >
              取消
            </button>
          </div>
          <div
            className="m-capture-overlay"
            onTouchStart={(e) => {
              const t = e.touches[0]
              if (!t) return
              captureStartRef.current = { x: t.clientX, y: t.clientY }
              setCaptureMarquee({ x: t.clientX, y: t.clientY, w: 0, h: 0 })
            }}
            onTouchMove={(e) => {
              const start = captureStartRef.current
              const t = e.touches[0]
              if (!start || !t) return
              setCaptureMarquee({
                x: Math.min(start.x, t.clientX),
                y: Math.min(start.y, t.clientY),
                w: Math.abs(t.clientX - start.x),
                h: Math.abs(t.clientY - start.y)
              })
            }}
            onTouchEnd={(e) => {
              const start = captureStartRef.current
              captureStartRef.current = null
              const t = e.changedTouches[0]
              if (!start || !t) {
                setCaptureMarquee(null)
                return
              }
              void finishCaptureMarquee({
                x: Math.min(start.x, t.clientX),
                y: Math.min(start.y, t.clientY),
                w: Math.abs(t.clientX - start.x),
                h: Math.abs(t.clientY - start.y)
              })
            }}
          />
          {captureMarquee && (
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
        </>
      )}

      {/* Document Viewport */}
      {doc.format === 'pdf' ? (
        <MobilePdfReader
          key={doc.id}
          docId={doc.id}
          zoom={pdfZoom}
          fitWidth={settings.pdfFitWidth}
          layoutMode={settings.pdfLayoutMode}
          initialScrollPos={doc.lastScrollPos}
          initialPdfPage={doc.lastPdfPage}
          initialReadingPercent={doc.readingPercent}
          notes={notes}
          jumpTarget={jumpTarget}
          pageJumpRequest={pdfPageJump}
          onZoomChange={(next) => {
            if (settings.pdfFitWidth) onQuickAppearance({ pdfFitWidth: false })
            setPdfZoom(next)
          }}
          onFitZoomChange={setPdfFitZoom}
          onParsed={(t, c, total, persist) => {
            setPdfTotalPages(total)
            handleParsed(t, c, persist)
          }}
          onCurrentPageChange={setPdfPage}
          onSelectText={setSelection}
          onNoteTap={(id) => setInspectNoteId(id)}
          onCenterTap={() => setChromeVisible((v) => !v)}
          onScrollSave={onSavePosition}
        />
      ) : (
        <MobileFlowReader
          key={doc.id}
          docId={doc.id}
          format={doc.format}
          fontSize={settings.fontSize}
          readerFontFamily={readerFontFamily}
          initialScrollPos={doc.lastScrollPos}
          initialReadingPercent={doc.readingPercent}
          notes={notes}
          jumpTarget={jumpTarget}
          tocJumpTarget={tocJumpTarget}
          onParsed={(t, c) => handleParsed(t, c, true)}
          onSelectText={setSelection}
          onNoteTap={(id) => setInspectNoteId(id)}
          onCenterTap={() => setChromeVisible((v) => !v)}
          onScrollSave={onSavePosition}
        />
      )}

      {/* One-handed Bottom Dock */}
      <nav className={`m-reader-dock ${chromeVisible && !selection ? '' : 'is-hidden'}`}>
        <div className="m-reader-dock-inner">
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'outline' ? 'active' : ''}`}
            onClick={() => setActiveSheet('outline')}
          >
            <List size={20} />
            <span>目录</span>
          </button>
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'tutor' ? 'active' : ''}`}
            onClick={() => setActiveSheet('tutor')}
          >
            <MessageSquare size={20} />
            <span>问答</span>
          </button>
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'notes' ? 'active' : ''}`}
            onClick={() => setActiveSheet('notes')}
          >
            <StickyNote size={20} />
            <span>笔记 ({notes.length})</span>
          </button>
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'appearance' ? 'active' : ''}`}
            onClick={() => setActiveSheet('appearance')}
          >
            <SlidersHorizontal size={20} />
            <span>外观</span>
          </button>
        </div>
      </nav>

      {/* Touch Selection Action Bar + AI Translate/Explain/Note Sheet */}
      {selection && (
        <MobileSelectionBar
          docTitle={doc.title}
          outlineMd={doc.outlineMd}
          customPrompts={settings.customPrompts}
          defaultMarkStyle={settings.defaultMarkStyle}
          selection={selection}
          onClose={() => setSelection(null)}
          onSaveNote={onSaveNote}
          onMoveToTutor={(ctx) => {
            setAttachedQuote(ctx.quoteText)
            setAttachedImage(ctx.imagePath ?? null)
            setAttachedExplanation(ctx.aiExplanation)
            setActiveSheet('tutor')
          }}
          onNotice={onNotice}
        />
      )}

      {/* Sheet 1: Outline & Library Quick Switch */}
      <MobileBottomSheet
        open={activeSheet === 'outline'}
        title="目录与导读"
        tall
        headerExtra={
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`m-pill ${outlineTab === 'toc' ? 'active' : ''}`}
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              onClick={() => setOutlineTab('toc')}
            >
              目录
            </button>
            <button
              type="button"
              className={`m-pill ${outlineTab === 'library' ? 'active' : ''}`}
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              onClick={() => setOutlineTab('library')}
            >
              文档 ({docs.length})
            </button>
          </div>
        }
        onClose={() => setActiveSheet(null)}
      >
        {outlineTab === 'library' ? (
          <div className="m-select-list">
            {docs.map((item) => {
              const active = item.id === doc.id
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`m-select-option ${active ? 'active' : ''}`}
                  onClick={() => {
                    setActiveSheet(null)
                    if (!active) onSwitchDoc(item)
                  }}
                >
                  <div className="m-select-option-text">
                    <span className="m-select-option-label">{item.title}</span>
                    <span className="m-select-option-sub">
                      {item.format.toUpperCase()} · 已阅读 {item.readingPercent ?? 0}%
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        ) : (
          <>
            <div className="m-card-elevated" style={{ marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <strong style={{ fontSize: 14 }}>AI 全文架构导读</strong>
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-sm"
                  disabled={outlineGenerating}
                  onClick={() => void handleGenerateOutline()}
                >
                  <Sparkles size={14} />
                  <span>{outlineGenerating ? '生成中…' : doc.outlineMd ? '重新生成' : '生成导读'}</span>
                </button>
              </div>
              {outlineProgress && (
                <div style={{ fontSize: 12.5, color: 'var(--accent)', marginBottom: 6 }}>{outlineProgress}</div>
              )}
              {outlineError && (
                <div style={{ fontSize: 12.5, color: 'var(--danger)', marginBottom: 6 }}>{outlineError}</div>
              )}
              {outlineStream || doc.outlineMd ? (
                <MarkdownView content={outlineStream || doc.outlineMd || ''} />
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  点击上方按钮可基于全文生成核心脉络导读，并同步增强 AI 问答理解。
                </div>
              )}
            </div>

            <div className="m-section-label">文档目录 ({toc.length})</div>
            {outlineTree.length === 0 ? (
              <div style={{ fontSize: 13.5, color: 'var(--text-muted)' }}>本文档未检测到章节标题</div>
            ) : (
              <div>{renderTocNodes(outlineTree)}</div>
            )}
          </>
        )}
      </MobileBottomSheet>

      {/* Sheet 2: AI Tutor Chat */}
      <MobileBottomSheet
        open={activeSheet === 'tutor'}
        title="问答"
        tall
        noPadding
        headerExtra={
          chatMessages.length > 0 || isStreaming ? (
            <button
              type="button"
              className="m-icon-btn"
              onClick={handleClearTutor}
              aria-label="清空"
            >
              <Trash2 size={18} />
            </button>
          ) : null
        }
        onClose={() => setActiveSheet(null)}
      >
        <div className="m-chat-wrap">
          <div className="m-chat-toolbar">
            <button
              type="button"
              className={`m-pill ${includeFullText ? 'active' : ''}`}
              onClick={() => setIncludeFullText((v) => !v)}
            >
              <BookOpen size={13} />
              {includeFullText ? (isOverFullTextLimit ? '分段' : '全文') : '仅检索'}
            </button>
            <button
              type="button"
              className={`m-pill ${enableWebSearch ? 'active' : ''}`}
              onClick={() => setEnableWebSearch((v) => !v)}
            >
              <Globe size={13} />
              {enableWebSearch ? '联网' : '联网搜索'}
            </button>
            <MobileSelect
              variant="pill"
              title="切换模型服务商"
              value={settings.activeProviderId}
              groups={[
                {
                  label: '可用服务商',
                  options: settings.modelProviders
                    .filter(
                      (p) =>
                        p.hasApiKey ||
                        isLocalModelEndpoint(p.baseUrl) ||
                        p.id === settings.activeProviderId
                    )
                    .map((p) => ({
                      value: p.id,
                      label: `${p.label} · ${p.model || '未填模型'}`,
                      subtitle: p.baseUrl
                    }))
                },
                {
                  label: '未配置密钥',
                  options: settings.modelProviders
                    .filter(
                      (p) =>
                        !p.hasApiKey &&
                        !isLocalModelEndpoint(p.baseUrl) &&
                        p.id !== settings.activeProviderId
                    )
                    .map((p) => ({
                      value: p.id,
                      label: `${p.label} · ${p.model || '未填模型'}`,
                      subtitle: p.baseUrl
                    }))
                }
              ]}
              onChange={onSwitchProvider}
            />
          </div>

          <div className="m-chat-messages">
            {chatMessages.length === 0 && !isStreaming && (
              <div style={{ color: 'var(--text-muted)', fontSize: 13.5, lineHeight: 1.6, padding: '16px 4px' }}>
                选中正文内容，或在此直接提问。
              </div>
            )}

            {chatMessages.map((msg) => (
              <div key={msg.id} className={`m-chat-bubble ${msg.role}`}>
                {msg.quoteText && <div className="m-chat-quote">{msg.quoteText}</div>}
                {msg.imagePath && (
                  <img
                    src={resolveMobileAssetUrl(msg.imagePath)}
                    alt="截图上下文"
                    style={{ maxWidth: '100%', maxHeight: 140, borderRadius: 8, marginBottom: 6, display: 'block' }}
                  />
                )}
                {msg.role === 'assistant' ? (
                  <>
                    {msg.sources && msg.sources.length > 0 && (
                      <div>
                        <button
                          type="button"
                          className="m-sources-toggle"
                          onClick={() =>
                            setExpandedSourcesMap((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                          }
                        >
                          {expandedSourcesMap[msg.id] ? (
                            <ChevronDown size={13} />
                          ) : (
                            <ChevronRight size={13} />
                          )}
                          <span>已检索 {msg.sources.length} 条外部资料</span>
                        </button>
                        {expandedSourcesMap[msg.id] && (
                          <div className="m-sources-list">
                            {msg.sources.map((src, sIdx) => (
                              <button
                                key={`${msg.id}-src-${sIdx}`}
                                type="button"
                                className="m-source-item"
                                onClick={() => void window.api.openExternal(src.url)}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  [{sIdx + 1}] {src.title || src.url}
                                </span>
                                <ExternalLink size={13} style={{ flexShrink: 0 }} />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <MarkdownView content={msg.content} />
                  </>
                ) : (
                  <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                )}
              </div>
            ))}

            {isStreaming && (
              <div className="m-chat-bubble assistant">
                {streamingStatus && (
                  <div style={{ fontSize: 12, color: 'var(--accent)', marginBottom: 4 }}>
                    {streamingStatus}
                  </div>
                )}
                {streamingSources.length > 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 6 }}>
                    已参考 {streamingSources.length} 条联网资料
                  </div>
                )}
                {streamingText ? <MarkdownView content={streamingText} /> : null}
              </div>
            )}

            {chatError && (
              <div style={{ color: 'var(--danger)', fontSize: 13 }}>{chatError}</div>
            )}
            <div ref={chatEndRef} />
          </div>

          {(attachedQuote || attachedImage) && (
            <div
              style={{
                padding: '6px 12px',
                background: 'var(--bg-elevated)',
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                color: 'var(--text-secondary)'
              }}
            >
              {attachedImage && (
                <img
                  src={resolveMobileAssetUrl(attachedImage)}
                  alt="截图"
                  style={{ height: 34, width: 46, objectFit: 'cover', borderRadius: 5, flexShrink: 0 }}
                />
              )}
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {attachedQuote ? `引用：${attachedQuote}` : '已附带框选截图'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setAttachedQuote(null)
                  setAttachedImage(null)
                  setAttachedExplanation(undefined)
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}

          <div className="m-chat-composer">
            <textarea
              rows={1}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="输入关于本文的问题…"
            />
            {isStreaming ? (
              <button type="button" className="m-chat-send is-stop" onClick={handleStopTutor} aria-label="停止">
                <Square size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="m-chat-send"
                onClick={() => void handleSendTutor()}
                aria-label="发送"
              >
                <Send size={17} />
              </button>
            )}
          </div>
        </div>
      </MobileBottomSheet>

      {/* Sheet 3: Notes List */}
      <MobileBottomSheet
        open={activeSheet === 'notes'}
        title={`笔记 (${notes.length})`}
        tall
        headerExtra={
          <button
            type="button"
            className="m-btn m-btn-secondary m-btn-sm"
            onClick={() => void onExportNotes()}
          >
            <Download size={14} />
            <span>导出 Markdown</span>
          </button>
        }
        onClose={() => setActiveSheet(null)}
      >
        {notes.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 13.5, padding: '24px 0', textAlign: 'center' }}>
            暂无笔记。选中正文即可记笔记。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {notes.map((note) => {
              const colorMeta = HIGHLIGHT_COLOR_MAP[note.highlightColor] ?? HIGHLIGHT_COLOR_MAP.amber
              return (
                <div
                  key={note.id}
                  className="m-card-elevated"
                  style={{ borderLeft: `3.5px solid ${colorMeta.swatch}` }}
                  onClick={() => setInspectNoteId(note.id)}
                >
                  {note.imagePath && (
                    <img
                      src={resolveMobileAssetUrl(note.imagePath)}
                      alt="笔记截图"
                      style={{ maxWidth: '100%', maxHeight: 140, borderRadius: 6, marginBottom: 8, display: 'block' }}
                    />
                  )}
                  {note.quoteText && (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--text-secondary)',
                        marginBottom: note.contentMd ? 8 : 0,
                        lineHeight: 1.5
                      }}
                    >
                      “{note.quoteText}”
                    </div>
                  )}
                  {note.contentMd && <MarkdownView content={note.contentMd} />}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                    {note.anchor && (
                      <button
                        type="button"
                        className="m-btn m-btn-secondary m-btn-sm"
                        onClick={(e) => {
                          e.stopPropagation()
                          setActiveSheet(null)
                          setJumpTarget({ anchor: note.anchor!, noteId: note.id, nonce: Date.now() })
                        }}
                      >
                        <MapPin size={13} />
                        定位原文
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </MobileBottomSheet>

      {/* Sheet 4: Reading Appearance & PDF Controls */}
      <MobileBottomSheet
        open={activeSheet === 'appearance'}
        title="外观"
        headerExtra={
          <button
            type="button"
            className="m-btn m-btn-secondary m-btn-sm"
            onClick={() =>
              onQuickAppearance({
                theme: 'light',
                paperBgPreset: DEFAULT_APPEARANCE.paperBgPreset,
                accentColor: DEFAULT_APPEARANCE.accentColor,
                fontSize: DEFAULT_APPEARANCE.fontSize,
                readerFontFamily: DEFAULT_APPEARANCE.readerFontFamily,
                uiFontFamily: DEFAULT_APPEARANCE.uiFontFamily,
                pdfFitWidth: true
              })
            }
          >
            <RotateCcw size={13} />
            恢复默认
          </button>
        }
        onClose={() => setActiveSheet(null)}
      >
        <div className="m-field">
          <label className="m-label">主题</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`m-btn m-btn-sm ${settings.theme === 'light' ? 'm-btn-primary' : 'm-btn-secondary'}`}
              style={{ flex: 1 }}
              onClick={() => onQuickAppearance({ theme: 'light' })}
            >
              浅色
            </button>
            <button
              type="button"
              className={`m-btn m-btn-sm ${settings.theme === 'dark' ? 'm-btn-primary' : 'm-btn-secondary'}`}
              style={{ flex: 1 }}
              onClick={() => onQuickAppearance({ theme: 'dark' })}
            >
              深色
            </button>
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">纸张底色</label>
          <div className="m-paper-grid">
            {PAPER_BG_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`m-paper-btn ${settings.paperBgPreset === p.id ? 'active' : ''}`}
                style={{
                  background: settings.theme === 'dark' ? p.dark.bgPaper : p.light.bgPaper,
                  color: settings.theme === 'dark' ? '#e6e3da' : '#23221e'
                }}
                onClick={() => onQuickAppearance({ paperBgPreset: p.id as PaperBgPreset })}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {doc.format === 'pdf' ? (
          <>
            <div className="m-field">
              <label className="m-label">PDF 排版</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${settings.pdfLayoutMode === 'scroll' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => onQuickAppearance({ pdfLayoutMode: 'scroll' })}
                >
                  连续
                </button>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${settings.pdfLayoutMode === 'paged' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => onQuickAppearance({ pdfLayoutMode: 'paged' })}
                >
                  单页
                </button>
              </div>
            </div>

            <div className="m-field">
              <label className="m-label">
                缩放：{Math.round(((settings.pdfFitWidth && pdfFitZoom ? pdfFitZoom : pdfZoom) || 1) * 100)}%
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  onClick={() => {
                    const cur = settings.pdfFitWidth && pdfFitZoom ? pdfFitZoom : pdfZoom
                    onQuickAppearance({ pdfFitWidth: false })
                    setPdfZoom(Math.max(0.5, Number((cur - 0.15).toFixed(2))))
                  }}
                >
                  <Minus size={16} />
                </button>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${settings.pdfFitWidth ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => onQuickAppearance({ pdfFitWidth: !settings.pdfFitWidth })}
                >
                  适应宽度
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  onClick={() => {
                    const cur = settings.pdfFitWidth && pdfFitZoom ? pdfFitZoom : pdfZoom
                    onQuickAppearance({ pdfFitWidth: false })
                    setPdfZoom(Math.min(2.6, Number((cur + 0.15).toFixed(2))))
                  }}
                >
                  <Plus size={16} />
                </button>
              </div>
            </div>
            {pdfTotalPages > 1 && (
              <div className="m-field">
                <label className="m-label">快速跳页：第 {pdfPage} / {pdfTotalPages} 页</label>
                <input
                  type="range"
                  min={1}
                  max={pdfTotalPages}
                  value={pdfPage}
                  onChange={(e) => setPdfPageJump({ page: Number(e.target.value), nonce: Date.now() })}
                />
              </div>
            )}
          </>
        ) : (
          <>
            <div className="m-field">
              <label className="m-label">正文字体</label>
              <div className="m-font-grid">
                {READER_FONT_TILES.map((f) => (
                  <button
                    key={f.id || 'default'}
                    type="button"
                    className={`m-font-tile ${settings.readerFontFamily === f.id ? 'active' : ''}`}
                    onClick={() => onQuickAppearance({ readerFontFamily: f.id })}
                  >
                    <span style={{ fontSize: 17, fontWeight: 600, fontFamily: resolveFontStack(f.id, 'reader') }}>Aa</span>
                    <span style={{ fontSize: 12 }}>{f.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="m-field">
              <label className="m-label">界面字体</label>
              <div className="m-font-grid cols-2">
                {UI_FONT_TILES.map((f) => (
                  <button
                    key={f.id || 'default'}
                    type="button"
                    className={`m-font-tile ${settings.uiFontFamily === f.id ? 'active' : ''}`}
                    onClick={() => onQuickAppearance({ uiFontFamily: f.id })}
                  >
                    <span style={{ fontSize: 17, fontWeight: 600, fontFamily: resolveFontStack(f.id, 'ui') }}>Aa</span>
                    <span style={{ fontSize: 12 }}>{f.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="m-field">
              <label className="m-label">字号：{settings.fontSize}px</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  onClick={() => onQuickAppearance({ fontSize: Math.max(13, settings.fontSize - 1) })}
                >
                  A-
                </button>
                <input
                  type="range"
                  style={{ flex: 1 }}
                  min={13}
                  max={24}
                  step={0.5}
                  value={settings.fontSize}
                  onChange={(e) => onQuickAppearance({ fontSize: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  onClick={() => onQuickAppearance({ fontSize: Math.min(24, settings.fontSize + 1) })}
                >
                  A+
                </button>
              </div>
            </div>
          </>
        )}

        <div className="m-field" style={{ marginBottom: 0 }}>
          <label className="m-label">强调色</label>
          <div className="m-color-dots">
            {ACCENT_PRESETS.map((c) => (
              <button
                key={c.id || 'default'}
                type="button"
                className={`m-color-dot ${settings.accentColor.toLowerCase() === c.id.toLowerCase() ? 'active' : ''}`}
                style={{ background: c.swatch }}
                aria-label={c.label}
                onClick={() => onQuickAppearance({ accentColor: c.id })}
              />
            ))}
          </div>
        </div>
      </MobileBottomSheet>

      {/* PDF Quick Jump-To-Page Sheet */}
      <MobileBottomSheet
        open={pageJumpOpen && doc.format === 'pdf' && pdfTotalPages > 1}
        title={`跳转页码（共 ${pdfTotalPages} 页）`}
        onClose={() => setPageJumpOpen(false)}
      >
        <div className="m-field">
          <input
            type="range"
            min={1}
            max={pdfTotalPages}
            value={Math.min(pdfTotalPages, Math.max(1, Number(pdfPageInput) || pdfPage))}
            onChange={(e) => setPdfPageInput(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="m-input"
            type="number"
            min={1}
            max={pdfTotalPages}
            value={pdfPageInput}
            onChange={(e) => setPdfPageInput(e.target.value)}
            placeholder={`1 - ${pdfTotalPages}`}
          />
          <button
            type="button"
            className="m-btn m-btn-primary"
            onClick={() => {
              const target = Math.min(pdfTotalPages, Math.max(1, Number(pdfPageInput) || pdfPage))
              setPageJumpOpen(false)
              setPdfPageJump({ page: target, nonce: Date.now() })
            }}
          >
            跳转
          </button>
        </div>
      </MobileBottomSheet>

      {/* Single Note Inspect & Edit Sheet (replaces desktop hover card) */}
      <MobileBottomSheet
        open={inspectedNote !== null}
        title="编辑笔记与高亮"
        onClose={() => setInspectNoteId(null)}
      >
        {inspectedNote && (
          <div>
            {inspectedNote.quoteText && (
              <div className="m-chat-quote" style={{ marginBottom: 12 }}>
                {inspectedNote.quoteText}
              </div>
            )}

            <div className="m-field">
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${inspectedNote.markStyle === 'highlight' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => void onUpdateNote(inspectedNote.id, { markStyle: 'highlight' })}
                >
                  <Highlighter size={15} />
                  高亮
                </button>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${inspectedNote.markStyle === 'underline' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => void onUpdateNote(inspectedNote.id, { markStyle: 'underline' })}
                >
                  <Underline size={15} />
                  下划线
                </button>
              </div>
              <div className="m-color-dots">
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`m-color-dot ${inspectedNote.highlightColor === c.id ? 'active' : ''}`}
                    style={{ background: c.swatch }}
                    aria-label={c.label}
                    onClick={() => void onUpdateNote(inspectedNote.id, { highlightColor: c.id })}
                  />
                ))}
              </div>
            </div>

            <div className="m-field">
              <textarea
                className="m-textarea"
                value={editingNoteText}
                onChange={(e) => setEditingNoteText(e.target.value)}
                placeholder="补充笔记内容…"
              />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="m-btn m-btn-danger"
                onClick={async () => {
                  const id = inspectedNote.id
                  setInspectNoteId(null)
                  await onDeleteNote(id)
                  onNotice('已删除笔记')
                }}
              >
                <Trash2 size={16} />
                删除
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                style={{ flex: 1 }}
                onClick={async () => {
                  await onUpdateNote(inspectedNote.id, { contentMd: editingNoteText.trim() })
                  setInspectNoteId(null)
                  onNotice('笔记已更新')
                }}
              >
                保存修改
              </button>
            </div>
          </div>
        )}
      </MobileBottomSheet>
    </div>
  )
}
