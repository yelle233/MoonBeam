import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  BookmarkPlus,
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
  Archive,
  ArchiveRestore,
  CaseSensitive,
  ChevronUp,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Search,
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
  clampUiFontScale,
  DEFAULT_APPEARANCE,
  PAPER_BG_PRESETS
} from '../../shared/appearance'
import { HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_MAP } from '../../shared/highlightColors'
import { isLocalModelEndpoint } from '../../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  ChatMessage,
  ChatSession,
  ComicManifest,
  ComicViewPrefs,
  DocChunk,
  DocChunkInput,
  DocSite,
  DocumentAnchor,
  DocumentEvidence,
  DocumentRecord,
  HighlightColor,
  NoteMarkStyle,
  NoteRecord,
  PaperBgPreset,
  ReadingPosition,
  SearchSource,
  SiteNeighbors,
  TocItem
} from '../../shared/types'
import type { SiteSearchHit } from '../../renderer/src/components/SiteNavigation'
import { TEXT_ENCODING_OPTIONS, type TextEncodingOption } from '../../shared/textEncoding'
import { MarkdownView } from '../../renderer/src/components/MarkdownView'
import { saveComicPrefs, saveDefaultComicPrefs } from '../../renderer/src/engine/comicPrefs'
import { SiteNavigation } from '../../renderer/src/components/SiteNavigation'
import { extractSurroundingContext, type MarkdownRenderHooks } from '../../renderer/src/engine/docParser'
import { PluginPanel } from '../../renderer/src/components/PluginPanel'
import type {
  RegisteredNoteExporter,
  RegisteredPluginCommand,
  RegisteredPluginPanel,
  RegisteredPopoverAction
} from '../../renderer/src/engine/pluginRuntime'
import { buildOutlineTree, type OutlineNode } from '../../renderer/src/engine/outlineTree'
import {
  buildMapOutlineSegmentMessages,
  buildReduceOutlineMessages,
  buildSinglePassOutlineMessages,
  OUTLINE_SAMPLED_NOTICE,
  sampleOutlineSegment
} from '../../renderer/src/engine/prompts'
import { useReadingHistory } from '../../renderer/src/engine/useReadingHistory'
import { dismissNativeTextSelection, registerMobileBackHandler, resolveMobileAssetUrl, saveMobileTextFile, setMobileCaptureMode, type MobileFontItem } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileComicReader } from './MobileComicReader'
import { MobileFlowReader } from './MobileFlowReader'
import { MobileFontPicker } from './MobileFontPicker'
import { MobilePdfReader } from './MobilePdfReader'
import { MobileSelect } from './MobileSelect'
import { MobileSelectionBar, type MobileSelectionPayload } from './MobileSelectionBar'

type ActiveSheet = null | 'outline' | 'tutor' | 'notes' | 'appearance'

interface MobileReaderProps {
  doc: DocumentRecord
  site?: DocSite
  siteNeighbors?: SiteNeighbors | null
  activeChunkIndex?: number
  onCurrentChunkChange?: (chunkIndex: number) => void
  evidenceJumpTarget?: { docId: string; evidence: DocumentEvidence; nonce: number } | null
  onEvidenceJumpResult?: (nonce: number, result: { ok: boolean; reason?: 'removed' | 'changed' }) => void
  pendingSiteFragment?: { docId: string; fragment: string; nonce: number } | null
  onOpenSitePage?: (docId: string, fragment?: string, siteUrl?: string) => void
  onOpenSiteSearchHit?: (hit: SiteSearchHit) => void
  onJumpToEvidence?: (ev: DocumentEvidence) => Promise<{ ok: boolean; reason?: 'removed' | 'changed' }>
  syncingSite?: boolean
  onSyncSite?: (site: DocSite) => void
  onSiteLinkMissing?: (siteUrl: string | null) => void
  docs: DocumentRecord[]
  settings: AppSettings
  readerFontFamily: string
  availableFonts: MobileFontItem[]
  onImportFont: () => Promise<string | null>
  notes: NoteRecord[]
  chatSessions: ChatSession[]
  activeSessionId: string | null
  chatMessages: ChatMessage[]
  onSelectSession: (sessionId: string) => void
  onCreateSession: () => Promise<ChatSession | null>
  onArchiveSession: (sessionId: string, archived: boolean) => void
  onDeleteSession: (sessionId: string) => void
  onAppendChatMessage: (msg: ChatMessage) => void
  pluginPanels?: RegisteredPluginPanel[]
  pluginCommands?: RegisteredPluginCommand[]
  pluginNoteExporters?: RegisteredNoteExporter[]
  pluginActions?: RegisteredPopoverAction[]
  markdownHooks?: MarkdownRenderHooks
  pluginReaderControlRef?: React.MutableRefObject<{
    getCurrentPage: () => number
    getTotalPages: () => number
    jumpToPage: (page: number) => void
    jumpToNote: (noteId: string) => boolean
    scrollToText: (query: string) => boolean
  } | null>
  onPluginPageChange?: (page: number, totalPages: number) => void
  onPluginSelectionChange?: (selection: {
    kind: 'text' | 'capture'
    quote: string
    docId: string
    docTitle: string
    surroundingText: string
    pageNumber?: number
    imageDataUrl?: string
  } | null) => void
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
  onQuickAppearance: (patch: Partial<AppSettingsUpdate>) => void
  onSwitchProvider: (providerId: string) => void
  onNotice: (msg: string) => void
  availableUpdateVersion?: string | null
  onOpenUpdateNotice?: () => void
  externalComicManifest?: ComicManifest | null
  syncingComic?: boolean
  onComicManifestChange?: (docId: string, manifest: ComicManifest) => void
  onComicPageRemap?: (docId: string, pageRemap: Record<number, number>) => void
  onSyncComic?: (docId: string) => void
  onOpenComicCache?: (doc: DocumentRecord) => void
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
  availableFonts,
  onImportFont,
  notes,
  chatSessions,
  activeSessionId,
  chatMessages,
  onSelectSession,
  onCreateSession,
  onArchiveSession,
  onDeleteSession,
  onAppendChatMessage,
  pluginPanels,
  pluginCommands,
  pluginNoteExporters,
  pluginActions,
  markdownHooks,
  pluginReaderControlRef,
  onPluginPageChange,
  onPluginSelectionChange,
  onBack,
  onSwitchDoc,
  onToggleFavorite,
  onSavePosition,
  onOutlineSaved,
  onSaveNote,
  onUpdateNote,
  onDeleteNote,
  onExportNotes,
  onQuickAppearance,
  onSwitchProvider,
  onNotice,
  availableUpdateVersion,
  onOpenUpdateNotice,
  site,
  siteNeighbors,
  activeChunkIndex,
  onCurrentChunkChange,
  evidenceJumpTarget,
  onEvidenceJumpResult,
  pendingSiteFragment,
  onOpenSitePage,
  onOpenSiteSearchHit,
  onJumpToEvidence,
  syncingSite,
  onSyncSite,
  onSiteLinkMissing,
  externalComicManifest,
  syncingComic,
  onComicManifestChange,
  onComicPageRemap,
  onSyncComic,
  onOpenComicCache
}) => {
  useReadingHistory(doc.id)

  const activeSession = chatSessions.find((sess) => sess.id === activeSessionId) ?? null
  const sessionReadOnly = Boolean(
    activeSession &&
      (activeSession.archivedAt !== null ||
        (!doc.siteId && activeSession.documentVersion && activeSession.documentVersion !== doc.fileHash))
  )

  const handleEvidenceClick = async (messageId: string, ev: DocumentEvidence): Promise<void> => {
    if (!onJumpToEvidence) return
    const res = await onJumpToEvidence(ev)
    if (res.ok) {
      setActiveSheet(null)
      return
    }
    setEvidenceStripOpen((cur) => ({ ...cur, [messageId]: true }))
    onNotice(res.reason === 'removed' ? '引用所在页面已在最近同步中移除' : '原文内容已变化，无法定位该引用')
  }

  const handleCreateSession = (): void => {
    const active = chatSessions.find((sess) => sess.id === activeSessionId)
    if (active && !active.archivedAt && chatMessages.length === 0) {
      onNotice('当前已是空白会话')
      return
    }
    void onCreateSession()
  }

  const [chromeVisible, setChromeVisible] = useState(true)
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null)
  const [outlineTab, setOutlineTab] = useState<'toc' | 'library' | 'plugins'>('toc')
  const [toc, setToc] = useState<TocItem[]>([])
  const [chunks, setChunks] = useState<DocChunk[]>([])
  const [pdfPage, setPdfPage] = useState(doc.lastPdfPage || 1)
  const [pdfTotalPages, setPdfTotalPages] = useState(0)
  const [pdfZoom, setPdfZoom] = useState(1.0)
  const [pdfFitZoom, setPdfFitZoom] = useState<number | null>(null)
  const [pdfPageInput, setPdfPageInput] = useState('')
  const [pageJumpOpen, setPageJumpOpen] = useState(false)
  const [captureMode, setCaptureMode] = useState(false)
  const [captureStage, setCaptureStage] = useState<'draw' | 'adjust'>('draw')
  const [capturingShot, setCapturingShot] = useState(false)
  const [captureMarquee, setCaptureMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const captureStartRef = useRef<{ x: number; y: number } | null>(null)
  const captureDragRef = useRef<{
    mode: 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
    startX: number
    startY: number
    orig: { x: number; y: number; w: number; h: number }
  } | null>(null)
  const [selection, setSelection] = useState<MobileSelectionPayload | null>(null)
  const [selectionSheetOpen, setSelectionSheetOpenState] = useState(false)
  const selectionSheetOpenRef = useRef(false)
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
  const [comicPrefs, setComicPrefs] = useState<ComicViewPrefs | null>(null)
  const [comicPrefsNonce, setComicPrefsNonce] = useState(0)
  const [comicManifest, setComicManifest] = useState<ComicManifest | null>(null)
  const [comicPage, setComicPage] = useState(doc.lastPdfPage || 1)
  const [comicTotalPages, setComicTotalPages] = useState(0)
  const [comicPageJump, setComicPageJump] = useState<{ page?: number; chapterId?: string; nonce: number } | null>(null)
  const [comicLoadingChapterId, setComicLoadingChapterId] = useState<string | null>(null)

  // Outline generation state
  const [outlineGenerating, setOutlineGenerating] = useState(false)
  const [outlineProgress, setOutlineProgress] = useState('')
  const [outlineStream, setOutlineStream] = useState('')
  const [outlineError, setOutlineError] = useState<string | null>(null)
  const outlineAbortRef = useRef<AbortController | null>(null)
  const [siteTab, setSiteTab] = useState<'site' | 'toc' | 'ai'>(doc.siteId ? 'site' : 'toc')
  const [evidenceStripOpen, setEvidenceStripOpen] = useState<Record<string, boolean>>({})

  // Same-site page switches keep this component mounted, so reset only page-local state here.
  useEffect(() => {
    outlineAbortRef.current?.abort()
    outlineAbortRef.current = null
    setToc([])
    setChunks([])
    setJumpTarget(null)
    setTocJumpTarget(null)
    setSelection(null)
    setOutlineStream('')
    setOutlineError(null)
    setOutlineProgress('')
    setOutlineGenerating(false)
    setFindOpen(false)
    setFindQuery('')
    setFindTotal(0)
    setFindActiveIndex(0)
    setComicPrefs(null)
    setComicPrefsNonce(0)
    setComicManifest(null)
    setComicLoadingChapterId(null)
  }, [doc.id])

  useEffect(() => {
    if (doc.format === 'comic' && externalComicManifest) {
      setComicManifest(externalComicManifest)
    }
  }, [doc.format, externalComicManifest])

  useEffect(() => {
    if (!pendingSiteFragment || pendingSiteFragment.docId !== doc.id) return
    setTocJumpTarget({ headingId: pendingSiteFragment.fragment, nonce: pendingSiteFragment.nonce })
  }, [pendingSiteFragment, doc.id])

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
  const [sessionMenuId, setSessionMenuId] = useState<string | null>(null)
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null)

  // In-document find state (#42)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findCaseSensitive, setFindCaseSensitive] = useState(false)
  const [findTotal, setFindTotal] = useState(0)
  const [findActiveIndex, setFindActiveIndex] = useState(0)
  const [findJumpNonce, setFindJumpNonce] = useState(0)

  // TXT/MD encoding override (#41)
  const [encodingOverride, setEncodingOverride] = useState<TextEncodingOption>(() => {
    try {
      const stored = localStorage.getItem(`moonbeam:doc-encoding:${doc.id}`) ?? 'auto'
      return TEXT_ENCODING_OPTIONS.some((o) => o.value === stored) ? (stored as TextEncodingOption) : 'auto'
    } catch {
      return 'auto'
    }
  })
  const [detectedEncoding, setDetectedEncoding] = useState<string>('')

  const activeReqRef = useRef<string | null>(null)
  const sendingRef = useRef(false)
  const sendEpochRef = useRef(0)
  const streamingTextRef = useRef('')
  const streamingSourcesRef = useRef<SearchSource[]>([])
  const chatEndRef = useRef<HTMLDivElement>(null)
  const chatStickRef = useRef(true)
  const docIdRef = useRef(doc.id)
  docIdRef.current = doc.id
  const pdfPageRef = useRef(pdfPage)
  pdfPageRef.current = pdfPage
  const pdfTotalPagesRef = useRef(pdfTotalPages)
  pdfTotalPagesRef.current = pdfTotalPages
  const comicPageRef = useRef(comicPage)
  comicPageRef.current = comicPage
  const comicTotalPagesRef = useRef(comicTotalPages)
  comicTotalPagesRef.current = comicTotalPages
  const notesListRef = useRef(notes)
  notesListRef.current = notes

  const handleChangeComicPrefs = useCallback(
    (patch: Partial<ComicViewPrefs>) => {
      setComicPrefs((prev) => {
        if (!prev) return prev
        const next = { ...prev, ...patch }
        saveComicPrefs(doc.id, next)
        saveDefaultComicPrefs(next)
        return next
      })
      setComicPrefsNonce((n) => n + 1)
    },
    [doc.id]
  )

  useEffect(() => {
    if (!pluginReaderControlRef) return
    pluginReaderControlRef.current = {
      getCurrentPage: () => (doc.format === 'comic' ? comicPageRef.current : pdfPageRef.current),
      getTotalPages: () => (doc.format === 'comic' ? comicTotalPagesRef.current : pdfTotalPagesRef.current),
      jumpToPage: (page: number) => {
        if (doc.format === 'pdf') {
          setPdfPageJump({ page, nonce: Date.now() })
        } else if (doc.format === 'comic') {
          setComicPageJump({ page, nonce: Date.now() })
        }
      },
      jumpToNote: (noteId: string) => {
        const target = notesListRef.current.find((n) => n.id === noteId)
        if (!target?.anchor) return false
        setJumpTarget({ anchor: target.anchor, noteId: target.id, nonce: Date.now() })
        return true
      },
      scrollToText: (query: string) => {
        if (doc.format === 'comic') return false
        setFindOpen(true)
        setFindQuery(query)
        setFindActiveIndex(0)
        setFindJumpNonce((n) => n + 1)
        return true
      }
    }
    return () => {
      pluginReaderControlRef.current = null
    }
  }, [doc.format, pluginReaderControlRef])

  useEffect(() => {
    if (doc.format === 'pdf') {
      onPluginPageChange?.(pdfPage, pdfTotalPages)
    } else if (doc.format === 'comic') {
      onPluginPageChange?.(comicPage, comicTotalPages)
    }
  }, [comicPage, comicTotalPages, doc.format, onPluginPageChange, pdfPage, pdfTotalPages])

  useEffect(() => {
    if (!selection) {
      onPluginSelectionChange?.(null)
      return
    }
    onPluginSelectionChange?.({
      kind: selection.kind ?? 'text',
      quote: selection.quote,
      docId: doc.id,
      docTitle: doc.title,
      surroundingText: selection.surroundingExplain || selection.surroundingTranslate || '',
      pageNumber:
        selection.anchor?.kind === 'pdf' || selection.anchor?.kind === 'comic'
          ? selection.anchor.pageNumber
          : undefined,
      imageDataUrl: selection.imageDataUrl
    })
  }, [doc.id, doc.title, onPluginSelectionChange, selection])

  // Hardware/Gesture back stack inside Reader
  const readerBackActionRef = useRef<() => boolean>(() => false)
  readerBackActionRef.current = () => {
    if (captureMode) {
      if (capturingShot) return true
      if (captureStage === 'adjust') {
        setCaptureStage('draw')
        setCaptureMarquee(null)
        captureDragRef.current = null
        return true
      }
      setCaptureMode(false)
      setCaptureMarquee(null)
      captureStartRef.current = null
      return true
    }
    if (findOpen) {
      setFindOpen(false)
      return true
    }
    if (selection) {
      window.getSelection()?.removeAllRanges()
      setSelection(null)
      return true
    }
    onBack()
    return true
  }

  useEffect(() => {
    return registerMobileBackHandler(() => readerBackActionRef.current(), 10)
  }, [])

  // Edge-swipe gesture exclusion while capture mode is active
  useEffect(() => {
    setMobileCaptureMode(captureMode)
    return () => setMobileCaptureMode(false)
  }, [captureMode])

  // Reset capture stage whenever capture mode is toggled
  useEffect(() => {
    if (!captureMode) {
      setCaptureStage('draw')
      setCapturingShot(false)
      captureDragRef.current = null
    }
  }, [captureMode])

  // Keep selection sheet-open ref in sync; reset when selection is dismissed
  const setSelectionSheetOpen = useCallback((open: boolean) => {
    selectionSheetOpenRef.current = open
    setSelectionSheetOpenState(open)
  }, [])

  useEffect(() => {
    if (!selection) {
      selectionSheetOpenRef.current = false
      setSelectionSheetOpenState(false)
    }
  }, [selection])

  // Guarded selection setter: never unmount an open note/translate/explain/plugin sheet
  void selectionSheetOpen
  const handleReaderSelectText = useCallback((next: MobileSelectionPayload | null) => {
    if (selectionSheetOpenRef.current) return
    setSelection((cur) => {
      if (next === null && cur?.kind === 'capture') return cur
      return next
    })
  }, [])

  // Abort active streams on unmount or doc change
  useEffect(() => {
    return () => {
      outlineAbortRef.current?.abort()
      if (activeReqRef.current) {
        void window.api.abortLlmStream(activeReqRef.current)
        activeReqRef.current = null
      }
      sendingRef.current = false
      setIsStreaming(false)
    }
  }, [doc.id])

  useEffect(() => {
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== activeReqRef.current) return
      if (ev.type === 'chat-message') {
        onAppendChatMessage(ev.message)
        if (ev.message.role === 'user') {
          setChatInput('')
          setAttachedQuote(null)
          setAttachedImage(null)
          setAttachedExplanation(undefined)
        }
      } else if (ev.type === 'status') {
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
        activeReqRef.current = null
        sendingRef.current = false
        streamingTextRef.current = ''
        streamingSourcesRef.current = []
        setIsStreaming(false)
        setStreamingText('')
        setStreamingStatus('')
        setStreamingSources([])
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
  }, [onAppendChatMessage])

  useEffect(() => {
    if (activeSheet === 'tutor') chatStickRef.current = true
  }, [activeSheet, activeSessionId])

  // Follow new output only while the reader is at the bottom, so scrolling up to re-read sticks.
  useEffect(() => {
    const scroller = chatEndRef.current?.parentElement
    if (activeSheet === 'tutor' && scroller && chatStickRef.current) scroller.scrollTop = scroller.scrollHeight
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
    const requestId = activeReqRef.current
    if (requestId) {
      activeReqRef.current = null
      // The native side saves what was generated so far; show it once it is stored.
      void window.api.abortLlmStream(requestId)
        .then((saved) => {
          if (saved) onAppendChatMessage(saved)
        })
        .catch(() => undefined)
    }
    sendingRef.current = false
    streamingTextRef.current = ''
    streamingSourcesRef.current = []
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus('')
    setStreamingSources([])
  }

  const handleSendTutor = async (): Promise<void> => {
    const question = chatInput.trim()
    if (!question || isStreaming || sendingRef.current) return
    if (sessionReadOnly) {
      setChatError(activeSession?.archivedAt != null ? '会话已归档，恢复后可继续' : '文档版本已变化，请开启新会话')
      return
    }
    sendingRef.current = true
    const targetSessionId = activeSessionId ?? (await onCreateSession())?.id
    if (!targetSessionId) {
      sendingRef.current = false
      setChatError('暂无可用会话，请先新建对话。')
      return
    }
    const epoch = ++sendEpochRef.current
    chatStickRef.current = true
    setChatError(null)

    const quote = attachedQuote
    const imgPath = attachedImage
    const prior = attachedExplanation

    try {
      const requestId = `mtutor-${crypto.randomUUID()}`
      activeReqRef.current = requestId
      streamingTextRef.current = ''
      streamingSourcesRef.current = []
      setIsStreaming(true)
      setStreamingText('')
      setStreamingSources([])
      setStreamingStatus(enableWebSearch ? '正在准备联网检索…' : '正在思考…')
      await window.api.startTutorChat({
        requestId,
        sessionId: targetSessionId,
        question,
        quoteText: quote,
        priorExplanation: prior,
        imagePath: imgPath,
        currentPage: doc.format === 'pdf' ? pdfPage : doc.format === 'comic' ? comicPage : undefined,
        activeDocId: doc.id,
        currentChunkIndex: activeChunkIndex,
        includeFullText: doc.format === 'comic' ? false : includeFullText,
        enableWebSearch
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

  const clampNum = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), Math.max(min, max))

  const spawnDefaultCaptureBox = (): void => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    setCaptureMarquee({
      x: 16,
      y: Math.round(vh * 0.28),
      w: vw - 32,
      h: Math.round(vh * 0.3)
    })
    setCaptureStage('adjust')
  }

  const exitCaptureMode = (): void => {
    setCaptureMode(false)
    setCaptureMarquee(null)
    captureStartRef.current = null
    captureDragRef.current = null
  }

  const handleCaptureTouchStart = (e: React.TouchEvent<HTMLDivElement>): void => {
    if (captureStage !== 'draw') return
    const t = e.touches[0]
    if (!t) return
    captureStartRef.current = { x: t.clientX, y: t.clientY }
    setCaptureMarquee({ x: t.clientX, y: t.clientY, w: 0, h: 0 })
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
      x = clampNum(o.x + dx, 0, Math.max(0, vw - o.w))
      y = clampNum(o.y + dy, 0, Math.max(0, vh - o.h))
    } else {
      if (drag.mode.includes('e')) w = Math.max(44, o.w + dx)
      if (drag.mode.includes('s')) h = Math.max(44, o.h + dy)
      if (drag.mode.includes('w')) {
        const maxDx = o.w - 44
        const effDx = clampNum(dx, -o.x, maxDx)
        x = o.x + effDx
        w = o.w - effDx
      }
      if (drag.mode.includes('n')) {
        const maxDy = o.h - 44
        const effDy = clampNum(dy, -o.y, maxDy)
        y = o.y + effDy
        h = o.h - effDy
      }
      w = Math.min(w, vw - x)
      h = Math.min(h, vh - y)
    }
    setCaptureMarquee({ x, y, w, h })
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
    x = clampNum(x, 0, Math.max(0, vw - w))
    y = clampNum(y, 0, Math.max(0, vh - h))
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
    const box = captureMarquee
    if (!t || !box) return
    captureDragRef.current = { mode, startX: t.clientX, startY: t.clientY, orig: { ...box } }
  }

  const confirmCaptureBox = async (): Promise<void> => {
    const box = captureMarquee
    if (!box) return
    captureDragRef.current = null
    captureStartRef.current = null
    setCapturingShot(true)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
    await finishCaptureMarquee(box)
    setCapturingShot(false)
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
      const centerX = box.x + box.w / 2
      const centerY = box.y + box.h / 2
      let anchor: DocumentAnchor
      let surroundingTranslate = ''
      let surroundingExplain = ''
      if (doc.format === 'pdf') {
        const shells = Array.from(document.querySelectorAll<HTMLElement>('.m-pdf-stage .pdf-page-shell'))
        let best: HTMLElement | null = null
        let bestDist = Number.POSITIVE_INFINITY
        for (const shell of shells) {
          const rect = shell.getBoundingClientRect()
          const inside = centerX >= rect.left && centerX <= rect.right && centerY >= rect.top && centerY <= rect.bottom
          const dx = centerX < rect.left ? rect.left - centerX : centerX > rect.right ? centerX - rect.right : 0
          const dy = centerY < rect.top ? rect.top - centerY : centerY > rect.bottom ? centerY - rect.bottom : 0
          const dist = inside ? 0 : Math.hypot(dx, dy)
          if (dist < bestDist) {
            bestDist = dist
            best = shell
          }
        }
        const shellRect = best?.getBoundingClientRect()
        const pageNumber = Number(best?.getAttribute('data-page-number') ?? pdfPage) || pdfPage
        const nx = shellRect ? Math.min(1, Math.max(0, (box.x - shellRect.left) / shellRect.width)) : 0.05
        const ny = shellRect ? Math.min(1, Math.max(0, (box.y - shellRect.top) / shellRect.height)) : 0.05
        const nw = shellRect ? Math.min(1 - nx, Math.max(0.01, box.w / shellRect.width)) : 0.9
        const nh = shellRect ? Math.min(1 - ny, Math.max(0.01, box.h / shellRect.height)) : 0.2
        anchor = {
          kind: 'pdf',
          pageNumber,
          rects: [{ x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)), w: Number(nw.toFixed(4)), h: Number(nh.toFixed(4)) }],
          imagePath: captured.imagePath
        }
      } else {
        const blocks = Array.from(document.querySelectorAll<HTMLElement>('.m-flow-stage .prose-paper [data-block-index]'))
        let best: HTMLElement | null = null
        let bestDist = Number.POSITIVE_INFINITY
        for (const block of blocks) {
          const rect = block.getBoundingClientRect()
          const inside = centerX >= rect.left && centerX <= rect.right && centerY >= rect.top && centerY <= rect.bottom
          const dx = centerX < rect.left ? rect.left - centerX : centerX > rect.right ? centerX - rect.right : 0
          const dy = centerY < rect.top ? rect.top - centerY : centerY > rect.bottom ? centerY - rect.bottom : 0
          const dist = inside ? 0 : Math.hypot(dx, dy)
          if (dist < bestDist) {
            bestDist = dist
            best = block
          }
        }
        const blockIndex = Number(best?.getAttribute('data-block-index') ?? '0') || 0
        const blockText = best?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
        const surrounding = blockText ? extractSurroundingContext(chunks, blockText, 'explain') : ''
        surroundingTranslate = surrounding
        surroundingExplain = surrounding
        anchor = {
          kind: 'flow',
          blockIndex,
          startOffset: 0,
          endOffset: 0,
          quote: '',
          imagePath: captured.imagePath
        }
      }
      setSelection({
        kind: 'capture',
        quote: '',
        imagePath: captured.imagePath,
        imageDataUrl: captured.dataUrl,
        anchor,
        surroundingTranslate,
        surroundingExplain
      })
    } catch (err) {
      onNotice(err instanceof Error ? err.message : '截取画面失败')
    }
  }

  const handleGenerateOutline = async (): Promise<void> => {
    if (outlineGenerating) return
    outlineAbortRef.current?.abort()
    const controller = new AbortController()
    outlineAbortRef.current = controller
    setOutlineGenerating(true)
    setOutlineError(null)
    setOutlineStream('')

    try {
      const pdfCtx = doc.format === 'pdf' ? await window.api.getPdfOutlineContext(doc.id) : null
      if (controller.signal.aborted) return
      const outlineChunks = pdfCtx?.chunks ?? chunks
      if (outlineChunks.length === 0) {
        setOutlineError(
          doc.format === 'pdf'
            ? '暂未索引到文本，请稍候；扫描版 PDF 可能没有可提取文字。'
            : '文档正在解析中，请稍候。'
        )
        return
      }
      if (pdfCtx) {
        const sampled = !pdfCtx.allowFullText
        const pdfNotice = '**覆盖范围：** 仅依据当前索引中的部分页面，不代表全文。'
        const withPdfNotice = (t: string): string => (sampled ? `${pdfNotice}\n\n${t}` : t)
        const limitedToc = toc.slice(0, 16).map((item) => ({ ...item, title: item.title.slice(0, 40) }))
        const evidence = sampled
          ? outlineChunks.map((c) => ({ ...c, content: c.content.slice(0, 140) }))
          : outlineChunks
        const messages = buildSinglePassOutlineMessages(doc.title.slice(0, 80), limitedToc, evidence, settings.customPrompts)
        if (sampled) {
          messages[0].content += '\n只根据抽样原文写导读，不能声称覆盖全文或推断未提供页面。'
        }
        setOutlineProgress(sampled ? '正在生成抽样导读…' : '正在生成 PDF 导读…')
        const raw = await runLlmOnce(
          `moutline-${crypto.randomUUID()}`,
          messages,
          false,
          controller.signal,
          (t) => setOutlineStream(withPdfNotice(t))
        )
        if (controller.signal.aborted) return
        const result = withPdfNotice(raw)
        await window.api.updateOutline(doc.id, result)
        onOutlineSaved(doc.id, result)
        return
      }

      const totalChars = outlineChunks.reduce((s, c) => s + c.content.length, 0)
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
        let sampled = false
        const withNotice = (text: string): string => sampled ? `${OUTLINE_SAMPLED_NOTICE}\n\n${text}` : text
        for (let i = 0; i < segCount; i++) {
          if (controller.signal.aborted) return
          const slice = chunks.slice(i * perSeg, (i + 1) * perSeg)
          if (slice.length === 0) continue
          setOutlineProgress(`长文档分段摘要中 (${i + 1}/${segCount})…`)
          const segment = sampleOutlineSegment(slice)
          sampled = sampled || segment.truncated
          const segText = segment.text
          const sum = await runLlmOnce(
            `moutline-map-${i}-${crypto.randomUUID()}`,
            buildMapOutlineSegmentMessages(doc.title, i + 1, segCount, segText),
            true,
            controller.signal
          )
          summaries.push(sum)
        }
        setOutlineProgress('正在汇总生成导读…')
        const reduced = await runLlmOnce(
          `moutline-reduce-${crypto.randomUUID()}`,
          buildReduceOutlineMessages(doc.title, toc, summaries, settings.customPrompts),
          false,
          controller.signal,
          (t) => setOutlineStream(withNotice(t))
        )
        result = withNotice(reduced)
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

  useEffect(() => {
    if (outlineTab === 'plugins' && (pluginPanels ?? []).length === 0 && (pluginCommands ?? []).length === 0) {
      setOutlineTab('toc')
    }
  }, [outlineTab, pluginPanels, pluginCommands])

  const comicTocItems = useMemo<TocItem[]>(() => {
    if (!comicManifest) return []
    if (comicManifest.chapters.length <= 1 && comicManifest.sourceKind !== 'site') return []
    return comicManifest.chapters.map((chapter) => ({
      id: `comic-chapter-${chapter.id}`,
      title: chapter.title,
      level: 1,
      pageNumber: chapter.pagesLoaded === false ? undefined : chapter.startPage
    }))
  }, [comicManifest])

  const comicChapterByTocId = useMemo(() => {
    const map = new Map<string, ComicManifest['chapters'][number]>()
    if (!comicManifest) return map
    for (const ch of comicManifest.chapters) {
      map.set(`comic-chapter-${ch.id}`, ch)
    }
    return map
  }, [comicManifest])

  const activeToc = doc.format === 'comic' ? comicTocItems : toc
  const outlineTree = useMemo(() => buildOutlineTree(activeToc), [activeToc])

  const inspectedNote = useMemo(
    () => notes.find((n) => n.id === inspectNoteId) ?? null,
    [notes, inspectNoteId]
  )

  useEffect(() => {
    if (inspectedNote) setEditingNoteText(inspectedNote.contentMd)
  }, [inspectedNote?.id])

  const renderTocNodes = (nodes: OutlineNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const comicChapter = doc.format === 'comic' ? comicChapterByTocId.get(node.item.id) : undefined
      const isUnloadedComicChapter = comicChapter?.pagesLoaded === false
      const isLoadingComicChapter = Boolean(comicChapter && comicLoadingChapterId === comicChapter.id)
      return (
        <React.Fragment key={node.item.id}>
          <button
            type="button"
            className="m-toc-item"
            style={{ paddingLeft: 10 + depth * 16 }}
            onClick={() => {
              setActiveSheet(null)
              if (doc.format === 'pdf' && node.item.pageNumber) {
                setPdfPageJump({ page: node.item.pageNumber, nonce: Date.now() })
              } else if (doc.format === 'comic' && comicChapter) {
                setComicPageJump({
                  page: comicChapter.pagesLoaded === false ? undefined : comicChapter.startPage,
                  chapterId: comicChapter.id,
                  nonce: Date.now()
                })
              } else if (doc.format === 'comic' && node.item.pageNumber) {
                setComicPageJump({ page: node.item.pageNumber, nonce: Date.now() })
              } else {
                setTocJumpTarget({ headingId: node.item.id, nonce: Date.now() })
              }
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {node.item.title}
            </span>
            {isLoadingComicChapter ? (
              <span style={{ fontSize: 12, color: 'var(--accent)', flexShrink: 0 }}>加载中…</span>
            ) : isUnloadedComicChapter ? (
              <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>未展开</span>
            ) : node.item.pageNumber ? (
              <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>
                P{node.item.pageNumber}
              </span>
            ) : (
              <ChevronRight size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />
            )}
          </button>
          {node.children.length > 0 && renderTocNodes(node.children, depth + 1)}
        </React.Fragment>
      )
    })

  // Clamp active index when totals shift
  useEffect(() => {
    if (findActiveIndex >= findTotal && findTotal > 0) setFindActiveIndex(0)
    if (findTotal === 0 && findActiveIndex !== 0) setFindActiveIndex(0)
  }, [findTotal, findActiveIndex])

  const findState = {
    open: findOpen,
    query: findQuery,
    caseSensitive: findCaseSensitive,
    activeIndex: findActiveIndex,
    jumpNonce: findJumpNonce
  }

  const activeTotalPages = doc.format === 'comic' ? comicTotalPages : pdfTotalPages
  const activeCurrentPage = doc.format === 'comic' ? comicPage : pdfPage

  const subtitleText =
    doc.format === 'pdf'
      ? pdfTotalPages > 0
        ? `第 ${pdfPage} / ${pdfTotalPages} 页 · ${doc.readingPercent ?? 0}%`
        : 'PDF'
      : doc.format === 'comic'
        ? comicTotalPages > 0
          ? `第 ${comicPage} / ${comicTotalPages} 页 · ${doc.readingPercent ?? 0}%`
          : '漫画'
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
              if ((doc.format === 'pdf' || doc.format === 'comic') && activeTotalPages > 1) {
                setPdfPageInput(String(activeCurrentPage))
                setPageJumpOpen(true)
              }
            }}
          >
            <span className="m-reader-title">{doc.title}</span>
            <span className="m-reader-subtitle">{subtitleText}</span>
          </div>
          {availableUpdateVersion && onOpenUpdateNotice && (
            <button
              type="button"
              className="m-icon-btn m-update-dot-btn"
              onClick={onOpenUpdateNotice}
              aria-label={`发现新版本 v${availableUpdateVersion}`}
            >
              <span className="m-update-dot" aria-hidden="true" />
              <Sparkles size={19} />
            </button>
          )}
          {doc.format !== 'comic' && (
            <button
              type="button"
              className={`m-icon-btn ${findOpen ? 'active' : ''}`}
              onClick={() => {
                dismissNativeTextSelection()
                setActiveSheet(null)
                setFindOpen((v) => !v)
              }}
              aria-label="文档内搜索"
            >
              <Search size={19} />
            </button>
          )}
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

      {/* In-document Find Bar (#42) */}
      {findOpen && (
        <div className="m-find-bar">
          <div className="m-find-input-wrap">
            <Search size={15} />
            <input
              autoFocus
              type="search"
              value={findQuery}
              placeholder="在文档中查找…"
              onChange={(e) => {
                setFindQuery(e.target.value)
                setFindActiveIndex(0)
                setFindJumpNonce((n) => n + 1)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (findTotal > 0) {
                    setFindActiveIndex((i) => (i + 1) % Math.max(1, findTotal))
                    setFindJumpNonce((n) => n + 1)
                  }
                }
              }}
            />
            {findQuery && (
              <button type="button" onClick={() => setFindQuery('')} aria-label="清空">
                <X size={14} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={`m-find-case ${findCaseSensitive ? 'active' : ''}`}
            aria-label="区分大小写"
            aria-pressed={findCaseSensitive}
            onClick={() => {
              setFindCaseSensitive((v) => !v)
              setFindActiveIndex(0)
              setFindJumpNonce((n) => n + 1)
            }}
          >
            <CaseSensitive size={17} />
          </button>
          <span className="m-find-count">
            {findQuery ? `${findTotal > 0 ? findActiveIndex + 1 : 0} / ${findTotal}` : '0 / 0'}
          </span>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="上一个"
            disabled={findTotal === 0}
            onClick={() => {
              setFindActiveIndex((i) => (i - 1 + Math.max(1, findTotal)) % Math.max(1, findTotal))
              setFindJumpNonce((n) => n + 1)
            }}
          >
            <ChevronUp size={17} />
          </button>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="下一个"
            disabled={findTotal === 0}
            onClick={() => {
              setFindActiveIndex((i) => (i + 1) % Math.max(1, findTotal))
              setFindJumpNonce((n) => n + 1)
            }}
          >
            <ChevronDown size={17} />
          </button>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="关闭搜索"
            onClick={() => setFindOpen(false)}
          >
            <X size={17} />
          </button>
        </div>
      )}

      {/* Touch Capture Overlay for Formulas / Diagrams — 2-stage draw/adjust marquee */}
      {doc.format !== 'comic' && captureMode && !capturingShot && (
        <>
          <div className="m-capture-hint">
            <span className="m-capture-hint-text">
              {captureStage === 'draw' ? '拖拽框选，松手可微调' : '拖动边角或框内微调选区'}
            </span>
            <span className="m-capture-hint-actions">
            {captureStage === 'draw' && (
              <button
                type="button"
                style={{ color: 'inherit', fontWeight: 700, background: 'rgba(255, 255, 255, 0.2)', padding: '2px 8px', borderRadius: 999 }}
                onClick={spawnDefaultCaptureBox}
              >
                默认选区
              </button>
            )}
            <button
              type="button"
              style={{ color: 'inherit', fontWeight: 700 }}
              onClick={exitCaptureMode}
            >
              取消
            </button>
          </span>
          </div>
          <div
            className="m-capture-overlay"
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
                  const centerX = clampNum(box.x + box.w / 2, 100, Math.max(100, vw - 100))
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
                        onClick={exitCaptureMode}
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
          findState={findState}
          onFindMatchesChange={setFindTotal}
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
          onSelectText={handleReaderSelectText}
          onNoteTap={(id) => {
            dismissNativeTextSelection()
            setInspectNoteId(id)
          }}
          onCenterTap={() => setChromeVisible((v) => !v)}
          onScrollSave={onSavePosition}
        />
      ) : doc.format === 'comic' ? (
        <MobileComicReader
          key={doc.id}
          docId={doc.id}
          initialPage={doc.lastPdfPage}
          initialScrollPos={doc.lastScrollPos}
          notes={notes}
          captureMode={captureMode}
          chromeVisible={chromeVisible}
          prefsNonce={comicPrefsNonce}
          prefs={comicPrefs}
          externalManifest={externalComicManifest}
          onPrefsInit={setComicPrefs}
          onManifestLoaded={(loaded) => {
            setComicManifest(loaded)
            onComicManifestChange?.(doc.id, loaded)
          }}
          onPageRemap={(remap) => onComicPageRemap?.(doc.id, remap)}
          onChapterLoadingChange={setComicLoadingChapterId}
          onPageChange={(page, total) => {
            setComicPage(page)
            setComicTotalPages(total)
          }}
          onSaveScroll={onSavePosition}
          onCancelCapture={() => setCaptureMode(false)}
          onSelection={(payload) => {
            setCaptureMode(false)
            handleReaderSelectText(payload)
          }}
          onNoteTap={(id) => {
            dismissNativeTextSelection()
            setInspectNoteId(id)
          }}
          onCenterTap={() => setChromeVisible((v) => !v)}
          jumpTarget={jumpTarget}
          pageJumpRequest={comicPageJump}
          onNotice={onNotice}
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
          evidenceJumpTarget={evidenceJumpTarget}
          onEvidenceJumpResult={onEvidenceJumpResult}
          onCurrentChunkChange={onCurrentChunkChange}
          siteNeighbors={siteNeighbors}
          onOpenSitePage={onOpenSitePage}
          sourceRemoved={doc.sourceRemoved}
          onSiteLinkMissing={onSiteLinkMissing}
          encoding={encodingOverride}
          markdownHooks={markdownHooks}
          findState={findState}
          onFindMatchesChange={setFindTotal}
          onEncodingDetected={setDetectedEncoding}
          onParsed={(t, c) => handleParsed(t, c, true)}
          onSelectText={handleReaderSelectText}
          onNoteTap={(id) => {
            dismissNativeTextSelection()
            setInspectNoteId(id)
          }}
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
            onClick={() => {
              dismissNativeTextSelection()
              setActiveSheet('outline')
            }}
          >
            <List size={20} />
            <span>目录</span>
          </button>
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'tutor' ? 'active' : ''}`}
            onClick={() => {
              dismissNativeTextSelection()
              setActiveSheet('tutor')
            }}
          >
            <MessageSquare size={20} />
            <span>问答</span>
          </button>
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'notes' ? 'active' : ''}`}
            onClick={() => {
              dismissNativeTextSelection()
              setActiveSheet('notes')
            }}
          >
            <StickyNote size={20} />
            <span>笔记 ({notes.length})</span>
          </button>
          <button
            type="button"
            className={`m-dock-btn ${activeSheet === 'appearance' ? 'active' : ''}`}
            onClick={() => {
              dismissNativeTextSelection()
              setActiveSheet('appearance')
            }}
          >
            <SlidersHorizontal size={20} />
            <span>外观</span>
          </button>
        </div>
      </nav>

      {/* Touch Selection Action Bar + AI Translate/Explain/Note Sheet */}
      {selection && (
        <MobileSelectionBar
          docId={doc.id}
          docTitle={doc.title}
          docFormat={doc.format}
          pluginActions={pluginActions}
          outlineMd={doc.outlineMd}
          customPrompts={settings.customPrompts}
          defaultMarkStyle={settings.defaultMarkStyle}
          selection={selection}
          onSheetOpenChange={setSelectionSheetOpen}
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
          doc.siteId && site ? (
          <div style={{ display: 'flex', gap: 6 }}>
            {(['site', 'toc', 'ai'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                className={`m-pill ${siteTab === tab ? 'active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setSiteTab(tab)}
              >
                {tab === 'site' ? '站点目录' : tab === 'toc' ? '本页标题' : 'AI 导读'}
              </button>
            ))}
          </div>
          ) : (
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
            {((pluginPanels?.length ?? 0) > 0 || (pluginCommands?.length ?? 0) > 0) && (
              <button
                type="button"
                className={`m-pill ${outlineTab === 'plugins' ? 'active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setOutlineTab('plugins')}
              >
                扩展
              </button>
            )}
          </div>
          )
        }
        onClose={() => setActiveSheet(null)}
      >
        {doc.siteId && site && siteTab === 'site' ? (
          <div className="m-site-nav-sheet">
            <div className="m-site-nav-head">
              <span>{site.title}</span>
              {onSyncSite && (
                <button type="button" className="m-pill" disabled={syncingSite} onClick={() => onSyncSite(site)}>
                  {syncingSite ? '同步中…' : '同步'}
                </button>
              )}
            </div>
            <SiteNavigation
              siteId={site.id}
              title={site.title}
              current={doc.id}
              fragment={pendingSiteFragment?.docId === doc.id ? pendingSiteFragment.fragment : ''}
              readyCount={site.readyCount}
              onOpen={(docId, fragment) => {
                setActiveSheet(null)
                onOpenSitePage?.(docId, fragment)
              }}
              onOpenSearchHit={(hit) => {
                setActiveSheet(null)
                onOpenSiteSearchHit?.(hit)
              }}
            />
          </div>
        ) : outlineTab === 'plugins' && !(doc.siteId && site) ? (
          <div>
            {(pluginCommands ?? []).length > 0 && (
              <>
                <div className="m-section-label">快捷命令</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
                  {(pluginCommands ?? []).map((cmd) => (
                    <button
                      key={cmd.id}
                      type="button"
                      className="m-btn m-btn-secondary"
                      style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                      onClick={() => {
                        try {
                          void cmd.run({
                            getActiveDoc: () => doc,
                            getNotes: () => notes,
                            showToast: onNotice
                          })
                        } catch (err) {
                          onNotice(err instanceof Error ? err.message : '命令执行失败')
                        }
                      }}
                    >
                      <Puzzle size={16} />
                      <span>{cmd.title}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
            {(pluginPanels ?? []).length > 0 && (
              <>
                <div className="m-section-label">插件面板</div>
                {(pluginPanels ?? []).map((panel) => (
                  <div key={panel.id} className="m-card-elevated" style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>{panel.title}</div>
                    <PluginPanel panel={panel} activeDoc={doc} notes={notes} onShowToast={onNotice} />
                  </div>
                ))}
              </>
            )}
          </div>
        ) : outlineTab === 'library' && !(doc.siteId && site) ? (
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
            {doc.format !== 'comic' && (
              <>
                {!(doc.siteId && site && siteTab === 'toc') && (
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
                )}
              </>
            )}

            {!(doc.siteId && site && siteTab === 'ai') && (
            <>
            <div className="m-section-label">
              {doc.format === 'comic' ? `章节目录 (${activeToc.length})` : `文档目录 (${activeToc.length})`}
            </div>
            {outlineTree.length === 0 ? (
              <div style={{ fontSize: 13.5, color: 'var(--text-muted)' }}>
                {doc.format === 'comic' ? '本漫画为单章节，无分话目录' : '本文档未检测到章节标题'}
              </div>
            ) : (
              <div>{renderTocNodes(outlineTree)}</div>
            )}
            </>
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
        onClose={() => setActiveSheet(null)}
      >
        <div className="m-chat-wrap">
          {/* Multi-session strip */}
          <div className="m-session-strip">
            <div className="m-session-strip-scroll">
              {chatSessions.map((s) => {
                const active = s.id === activeSessionId
                return (
                  <div key={s.id} className={`m-session-chip-wrap ${active ? 'active' : ''}`}>
                    <button
                      type="button"
                      className={`m-session-chip ${active ? 'active' : ''} ${s.archivedAt ? 'is-archived' : ''}`}
                      onClick={() => {
                        setSessionMenuId(null)
                        setConfirmDeleteSessionId(null)
                        handleStopTutor()
                        onSelectSession(s.id)
                      }}
                    >
                      {s.archivedAt ? <Archive size={11} /> : null}
                      <span>{s.title || '新对话'}</span>
                    </button>
                    {active && (
                      <button
                        type="button"
                        className="m-session-chip-menu"
                        aria-label="会话操作"
                        onClick={() => {
                          setConfirmDeleteSessionId(null)
                          setSessionMenuId((cur) => (cur === s.id ? null : s.id))
                        }}
                      >
                        <ChevronDown size={13} />
                      </button>
                    )}
                  </div>
                )
              })}
              <button
                type="button"
                className="m-session-chip is-new"
                onClick={() => {
                  setSessionMenuId(null)
                  setConfirmDeleteSessionId(null)
                  handleStopTutor()
                  handleCreateSession()
                }}
              >
                <Plus size={13} />
                <span>新对话</span>
              </button>
            </div>
            {sessionMenuId && (
              <div className="m-session-menu">
                {(() => {
                  const target = chatSessions.find((s) => s.id === sessionMenuId)
                  if (!target) return null
                  return (
                    <>
                      <button
                        type="button"
                        className="m-session-menu-item"
                        onClick={() => {
                          handleStopTutor()
                          onArchiveSession(target.id, !target.archivedAt)
                          setSessionMenuId(null)
                        }}
                      >
                        {target.archivedAt ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                        <span>{target.archivedAt ? '恢复会话' : '归档会话'}</span>
                      </button>
                      {confirmDeleteSessionId === target.id ? (
                        <button
                          type="button"
                          className="m-session-menu-item is-danger"
                          onClick={() => {
                            handleStopTutor()
                            onDeleteSession(target.id)
                            setSessionMenuId(null)
                            setConfirmDeleteSessionId(null)
                          }}
                        >
                          <Trash2 size={14} />
                          <span>确认删除</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="m-session-menu-item is-danger"
                          onClick={() => setConfirmDeleteSessionId(target.id)}
                        >
                          <Trash2 size={14} />
                          <span>删除会话</span>
                        </button>
                      )}
                    </>
                  )
                })()}
              </div>
            )}
          </div>
          <div className="m-chat-toolbar">
            {doc.format !== 'comic' && (
              <button
                type="button"
                className={`m-pill ${includeFullText ? 'active' : ''}`}
                onClick={() => setIncludeFullText((v) => !v)}
              >
                <BookOpen size={13} />
                {includeFullText ? '自动上下文' : '仅检索'}
              </button>
            )}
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

          <div
            className="m-chat-messages"
            onScroll={(e) => {
              const el = e.currentTarget
              chatStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            }}
          >
            {chatMessages.length === 0 && !isStreaming && (
              <div style={{ color: 'var(--text-muted)', fontSize: 13.5, lineHeight: 1.6, padding: '16px 4px' }}>
                选中正文内容，或在此直接提问。
              </div>
            )}

            {chatMessages.map((msg) => (
              <div key={msg.id} className={`m-chat-bubble ${msg.role}`}>
                {msg.role === 'user' && msg.quoteText && <div className="m-chat-quote">{msg.quoteText}</div>}
                {msg.role === 'user' && msg.imagePath && (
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
                    {msg.docTitle && (
                      <span className="m-msg-page-badge">来自：《{msg.docTitle}》</span>
                    )}
                    <MarkdownView
                      content={msg.content}
                      citationLabels={Object.fromEntries((msg.evidence ?? []).map((ev) => [ev.index, ev.label || `原文 ${ev.index}`]))}
                      onCitationClick={(index) => {
                        const ev = (msg.evidence ?? []).find((item) => item.index === index)
                        if (ev) void handleEvidenceClick(msg.id, ev)
                      }}
                    />
                    {msg.evidence && msg.evidence.length > 0 && (
                      <div className="m-evidence-strip">
                        <button
                          type="button"
                          className="m-evidence-toggle"
                          onClick={() => setEvidenceStripOpen((cur) => ({ ...cur, [msg.id]: !cur[msg.id] }))}
                        >
                          原文依据 · {msg.evidence.length} 段
                        </button>
                        <div className="m-evidence-chips">
                          {msg.evidence.map((ev) => (
                            <button
                              key={`${msg.id}-chip-${ev.index}`}
                              type="button"
                              className="m-evidence-chip"
                              onClick={() => void handleEvidenceClick(msg.id, ev)}
                            >
                              [原文 {ev.index}] {ev.label}
                            </button>
                          ))}
                        </div>
                        {evidenceStripOpen[msg.id] && msg.evidence.map((ev) => (
                          <div key={`${msg.id}-ex-${ev.index}`} className="m-evidence-excerpt">
                            <strong>[原文 {ev.index}] {ev.label}</strong>
                            <p>{ev.excerpt}</p>
                          </div>
                        ))}
                      </div>
                    )}
                    {msg.usage && (
                      <div className="m-tutor-usage">
                        输入 {msg.usage.inputTokens.toLocaleString()} token · 缓存{' '}
                        {msg.usage.cachedInputTokens?.toLocaleString() ?? '服务商未报告'}
                        {msg.usage.outputTokens != null ? ` · 输出 ${msg.usage.outputTokens.toLocaleString()}` : ''}
                      </div>
                    )}
                    <div className="m-tutor-msg-actions">
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            try {
                              await onSaveNote({
                                anchor: null,
                                quoteText: msg.quoteText,
                                imagePath: msg.imagePath,
                                highlightColor: 'green',
                                markStyle: settings.defaultMarkStyle,
                                contentMd: msg.content
                              })
                            } catch (err) {
                              onNotice(err instanceof Error ? err.message : '保存笔记失败')
                            }
                          })()
                        }}
                      >
                        <BookmarkPlus size={13} />
                        收进笔记
                      </button>
                    </div>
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
              disabled={sessionReadOnly}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={sessionReadOnly ? (activeSession?.archivedAt != null ? '会话已归档，恢复后可继续' : '文档版本已变化，请开启新会话') : '输入关于本文的问题…'}
            />
            {isStreaming ? (
              <button type="button" className="m-chat-send is-stop" onClick={handleStopTutor} aria-label="停止">
                <Square size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="m-chat-send"
                disabled={sessionReadOnly}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm"
              onClick={() => void onExportNotes()}
            >
              <Download size={14} />
              <span>导出 Markdown</span>
            </button>
            {(pluginNoteExporters ?? []).map((exporter) => (
              <button
                key={exporter.id}
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                onClick={() => {
                  void (async () => {
                    try {
                      const text = await exporter.format({ doc, notes })
                      const base = doc.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'notes'
                      await saveMobileTextFile(`${base}-notes.${exporter.extension}`, text)
                      onNotice(`已通过「${exporter.label}」导出笔记`)
                    } catch (err) {
                      onNotice(err instanceof Error ? err.message : '导出笔记失败')
                    }
                  })()
                }}
              >
                <Download size={14} />
                <span>{exporter.label}</span>
              </button>
            ))}
          </div>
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
                uiFontScale: DEFAULT_APPEARANCE.uiFontScale,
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
              <label className="m-label">翻页模式</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${settings.pdfLayoutMode === 'scroll' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => onQuickAppearance({ pdfLayoutMode: 'scroll' })}
                >
                  连续滚动
                </button>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${settings.pdfLayoutMode === 'paged' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => onQuickAppearance({ pdfLayoutMode: 'paged' })}
                >
                  左右翻页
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
                  onClick={() => {
                    if (settings.pdfFitWidth && pdfFitZoom) setPdfZoom(Number(pdfFitZoom.toFixed(2)))
                    onQuickAppearance({ pdfFitWidth: !settings.pdfFitWidth })
                  }}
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

            <MobileFontPicker
              role="ui"
              label="界面字体"
              value={settings.uiFontFamily}
              fonts={availableFonts}
              onChange={(font) => onQuickAppearance({ uiFontFamily: font })}
              onImportFont={onImportFont}
            />
          </>
        ) : doc.format === 'comic' ? (
          <>
            {comicPrefs && (
              <>
                <div className="m-field">
                  <label className="m-label">阅读模式</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {(
                      [
                        { mode: 'strip', label: '条漫' },
                        { mode: 'single', label: '单页' },
                        { mode: 'double', label: '双页' }
                      ] as const
                    ).map(({ mode, label }) => (
                      <button
                        key={mode}
                        type="button"
                        className={`m-btn m-btn-sm ${comicPrefs.mode === mode ? 'm-btn-primary' : 'm-btn-secondary'}`}
                        style={{ flex: 1 }}
                        onClick={() => handleChangeComicPrefs({ mode })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="m-field">
                  <label className="m-label">翻页方向</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className={`m-btn m-btn-sm ${comicPrefs.direction === 'rtl' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => handleChangeComicPrefs({ direction: 'rtl' })}
                    >
                      RTL
                    </button>
                    <button
                      type="button"
                      className={`m-btn m-btn-sm ${comicPrefs.direction === 'ltr' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => handleChangeComicPrefs({ direction: 'ltr' })}
                    >
                      LTR
                    </button>
                  </div>
                </div>

                <div className="m-field">
                  <label className="m-label">适应方式与排版</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className={`m-btn m-btn-sm ${comicPrefs.fitMode === 'contain' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => handleChangeComicPrefs({ fitMode: 'contain' })}
                    >
                      适窗
                    </button>
                    <button
                      type="button"
                      className={`m-btn m-btn-sm ${comicPrefs.fitMode === 'width' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => handleChangeComicPrefs({ fitMode: 'width' })}
                    >
                      适宽
                    </button>
                    <button
                      type="button"
                      className={`m-btn m-btn-sm ${comicPrefs.singleCover ? 'm-btn-primary' : 'm-btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => handleChangeComicPrefs({ singleCover: !comicPrefs.singleCover })}
                    >
                      单页封面
                    </button>
                  </div>
                </div>
              </>
            )}

            <div className="m-field">
              <label className="m-label">图像工具</label>
              <button
                type="button"
                className={`m-btn m-btn-sm ${captureMode ? 'm-btn-primary' : 'm-btn-secondary'}`}
                style={{ width: '100%' }}
                onClick={() => {
                  setSelection(null)
                  setActiveSheet(null)
                  setCaptureMode((v) => !v)
                }}
              >
                <ScanSearch size={16} />
                <span>{captureMode ? '关闭框选识图' : '框选识图'}</span>
              </button>
            </div>

            {comicManifest?.sourceKind === 'site' && (
              <div className="m-field">
                <label className="m-label">在线漫画</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    style={{ flex: 1 }}
                    disabled={Boolean(syncingComic)}
                    onClick={() => onSyncComic?.(doc.id)}
                  >
                    <RefreshCw size={15} className={syncingComic ? 'm-comic-spin' : undefined} />
                    <span>{syncingComic ? '同步中…' : '同步目录'}</span>
                  </button>
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setActiveSheet(null)
                      onOpenComicCache?.(doc)
                    }}
                  >
                    <Download size={15} />
                    <span>离线缓存管理</span>
                  </button>
                </div>
              </div>
            )}

            {comicTotalPages > 1 && (
              <div className="m-field">
                <label className="m-label">快速跳页：第 {comicPage} / {comicTotalPages} 页</label>
                <input
                  type="range"
                  min={1}
                  max={comicTotalPages}
                  value={comicPage}
                  onChange={(e) => setComicPageJump({ page: Number(e.target.value), nonce: Date.now() })}
                />
              </div>
            )}

            <MobileFontPicker
              role="ui"
              label="界面字体"
              value={settings.uiFontFamily}
              fonts={availableFonts}
              onChange={(font) => onQuickAppearance({ uiFontFamily: font })}
              onImportFont={onImportFont}
            />
          </>
        ) : (
          <>
            {(doc.format === 'txt' || doc.format === 'md') && (
              <div className="m-field">
                <label className="m-label">
                  文本编码
                  {detectedEncoding && (
                    <span className="m-encoding-pill">检测到：{detectedEncoding.toUpperCase()}</span>
                  )}
                </label>
                <MobileSelect
                  title="文本编码"
                  value={encodingOverride}
                  options={TEXT_ENCODING_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                  onChange={(val) => {
                    const next = val as TextEncodingOption
                    setEncodingOverride(next)
                    try {
                      localStorage.setItem(`moonbeam:doc-encoding:${doc.id}`, next)
                    } catch {
                      // ignore storage failures
                    }
                  }}
                />
              </div>
            )}

            <MobileFontPicker
              role="reader"
              label="正文字体"
              value={settings.readerFontFamily}
              fonts={availableFonts}
              onChange={(font) => onQuickAppearance({ readerFontFamily: font })}
              onImportFont={onImportFont}
            />

            <MobileFontPicker
              role="ui"
              label="界面字体"
              value={settings.uiFontFamily}
              fonts={availableFonts}
              onChange={(font) => onQuickAppearance({ uiFontFamily: font })}
              onImportFont={onImportFont}
            />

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

        <div className="m-field">
          <label className="m-label">界面字号缩放：{clampUiFontScale(settings.uiFontScale)}%</label>
          <input
            type="range"
            min={80}
            max={130}
            step={5}
            value={clampUiFontScale(settings.uiFontScale)}
            onChange={(e) => onQuickAppearance({ uiFontScale: Number(e.target.value) })}
          />
        </div>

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

      {/* PDF / Comic Quick Jump-To-Page Sheet */}
      <MobileBottomSheet
        open={pageJumpOpen && (doc.format === 'pdf' || doc.format === 'comic') && activeTotalPages > 1}
        title={`跳转页码 · 共 ${activeTotalPages} 页`}
        onClose={() => setPageJumpOpen(false)}
      >
        <div className="m-field">
          <input
            type="range"
            min={1}
            max={activeTotalPages}
            value={Math.min(activeTotalPages, Math.max(1, Number(pdfPageInput) || activeCurrentPage))}
            onChange={(e) => setPdfPageInput(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="m-input"
            type="number"
            min={1}
            max={activeTotalPages}
            value={pdfPageInput}
            onChange={(e) => setPdfPageInput(e.target.value)}
            placeholder={`1 - ${activeTotalPages}`}
          />
          <button
            type="button"
            className="m-btn m-btn-primary"
            onClick={() => {
              const target = Math.min(activeTotalPages, Math.max(1, Number(pdfPageInput) || activeCurrentPage))
              setPageJumpOpen(false)
              if (doc.format === 'comic') {
                setComicPageJump({ page: target, nonce: Date.now() })
              } else {
                setPdfPageJump({ page: target, nonce: Date.now() })
              }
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
            {inspectedNote.imagePath && (
              <img
                src={resolveMobileAssetUrl(inspectedNote.imagePath)}
                alt="笔记截图"
                style={{ maxWidth: '100%', maxHeight: 180, borderRadius: 8, marginBottom: 12, display: 'block' }}
              />
            )}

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
                  onClick={() => {
                    void onUpdateNote(inspectedNote.id, { markStyle: 'highlight' }).catch((err) =>
                      onNotice(err instanceof Error ? err.message : '更新笔记失败')
                    )
                  }}
                >
                  <Highlighter size={15} />
                  高亮
                </button>
                <button
                  type="button"
                  className={`m-btn m-btn-sm ${inspectedNote.markStyle === 'underline' ? 'm-btn-primary' : 'm-btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => {
                    void onUpdateNote(inspectedNote.id, { markStyle: 'underline' }).catch((err) =>
                      onNotice(err instanceof Error ? err.message : '更新笔记失败')
                    )
                  }}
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
                    onClick={() => {
                      void onUpdateNote(inspectedNote.id, { highlightColor: c.id }).catch((err) =>
                        onNotice(err instanceof Error ? err.message : '更新笔记失败')
                      )
                    }}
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
                  try {
                    await onDeleteNote(id)
                    onNotice('已删除笔记')
                  } catch (err) {
                    onNotice(err instanceof Error ? err.message : '删除笔记失败')
                  }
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
                  try {
                    await onUpdateNote(inspectedNote.id, { contentMd: editingNoteText.trim() })
                    setInspectNoteId(null)
                    onNotice('笔记已更新')
                  } catch (err) {
                    onNotice(err instanceof Error ? err.message : '更新笔记失败')
                  }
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
