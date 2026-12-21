import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  computeAccentTokens,
  DEFAULT_APPEARANCE,
  getPaperPalette,
  resolveFontStack
} from '../../shared/appearance'
import { DEFAULT_PROMPTS } from '../../shared/defaultPrompts'
import { BUILTIN_MODEL_PROVIDERS } from '../../shared/modelProviders'
import type { DetectedTextEncoding, TextEncodingOption } from '../../shared/textEncoding'
import type {
  AppSettings,
  AppSettingsUpdate,
  ComicImportUrlResult,
  ComicManifest,
  ComicViewPrefs,
  DocChunk,
  DocChunkInput,
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  ImportResult,
  NoteMarkStyle,
  NoteRecord,
  ReadingPosition,
  TocItem,
  UpdateCheckResult
} from '../../shared/types'
import type { OpdsLibraryRecord, ShelfGroup, ShelfOwner } from '../../shared/types'
import type { AppearanceSettings } from './components/AppearanceControls'
import { Bookshelf } from './components/Bookshelf'
import type { BookshelfView } from './components/Bookshelf'
import type { DiscoverFocusTarget } from './components/ComicDiscoverView'
import { DEFAULT_BOOKSHELF_FILTERS } from './components/BookshelfControls'
import { OpdsBrowserModal, type OpdsBrowserMode } from './components/OpdsBrowserModal'
import type { BookshelfFilters } from './components/BookshelfControls'
import { ComicReader, type ComicReaderHandle } from './components/ComicReader'
import {
  ComicCacheSyncModal,
  ComicUrlImportModal,
  stripComicIpcErrorPrefix
} from './components/ComicOnlineModals'
import { FindBar } from './components/FindBar'
import { FlowReader } from './components/FlowReader'
import type { ZoomFocalPoint } from './engine/zoomAnchor'
import { LeftDrawer } from './components/LeftDrawer'
import { useDocSite } from './hooks/useDocSite'
import { NoteHoverCard } from './components/NoteHoverCard'
import { PdfReader } from './components/PdfReader'
import { ReaderDock } from './components/ReaderDock'
import { ReaderOutline } from './components/ReaderOutline'
import { RightDrawer } from './components/RightDrawer'
import type { AttachedTutorContext } from './components/RightDrawer'
import { SelectionPopover } from './components/SelectionPopover'
import type { PopoverSelectionPayload } from './components/SelectionPopover'
import { SettingsModal, type SettingsTab } from './components/SettingsModal'
import { TopBar } from './components/TopBar'
import { PluginRuntimeManager, type LoadedPluginSnapshot } from './engine/pluginRuntime'
import { useReadingHistory } from './engine/useReadingHistory'
import { saveComicPrefs, saveDefaultComicPrefs } from './engine/comicPrefs'
import {
  clampDrawerWidths,
  clampFloatingRect,
  clampLeftDrawerWidth,
  clampRightDrawerWidth,
  DEFAULT_FLOATING_RECT,
  DEFAULT_LEFT_DRAWER_WIDTH,
  DEFAULT_RIGHT_DRAWER_WIDTH,
  loadWorkspaceLayout,
  saveWorkspaceLayout,
  type FloatingDrawerRect,
  type WorkspaceLayoutState
} from './engine/workspaceLayout'

const DEFAULT_SETTINGS: AppSettings = {
  activeProviderId: 'openai',
  modelProviders: BUILTIN_MODEL_PROVIDERS.map((p) => ({
    ...p,
    hasApiKey: false,
    apiKeyPreview: '',
    builtin: true
  })),
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o',
  fastModel: 'gpt-4o-mini',
  hasApiKey: false,
  apiKeyPreview: '',
  customModelPresets: [],
  theme: 'light',
  searchProvider: 'duckduckgo',
  hasSearchApiKey: false,
  searchApiKeyPreview: '',
  searxngUrl: 'http://localhost:8080',
  aiSearchBaseUrl: '',
  aiSearchModel: '',
  hasAiSearchApiKey: false,
  aiSearchApiKeyPreview: '',
  aiSearchExtraBody: '',
  ...DEFAULT_APPEARANCE,
  customPrompts: { ...DEFAULT_PROMPTS },
  temperature: 0.35,
  maxTokens: null,
  closeBehavior:
    typeof navigator !== 'undefined' && navigator.userAgent.includes('Linux') ? 'quit' : 'tray',
  pdfLayoutMode: 'scroll',
  flowLayoutMode: 'scroll',
  visionProviderId: '',
  visionModel: '',
  autoCheckUpdates: true,
  ignoredUpdateVersion: '',
  lastUpdateCheckAt: 0,
  pluginSafeMode: false,
  pluginRegistryUrl:
    'https://raw.githubusercontent.com/yelle233/MoonBeam/main/docs/plugins/registry.json'
}

function withRemoteComicNewCount(
  counts: Record<string, number>,
  docId: string,
  newCount: number
): Record<string, number> {
  if (newCount > 0) return counts[docId] === newCount ? counts : { ...counts, [docId]: newCount }
  if (!(docId in counts)) return counts
  const next = { ...counts }
  delete next[docId]
  return next
}

function getStoredDocEncoding(docId: string): TextEncodingOption {
  try {
    const val = localStorage.getItem(`moonbeam:doc-encoding:${docId}`)
    if (
      val === 'auto' ||
      val === 'utf-8' ||
      val === 'gb18030' ||
      val === 'utf-16le' ||
      val === 'utf-16be' ||
      val === 'big5' ||
      val === 'shift_jis' ||
      val === 'euc-kr' ||
      val === 'windows-1252'
    ) {
      return val
    }
  } catch {
    // ignore storage access issues
  }
  return 'auto'
}

const EMPTY_PLUGIN_SNAPSHOT: LoadedPluginSnapshot = {
  safeMode: false,
  installed: [],
  errors: {},
  popoverActions: [],
  drawerPanels: [],
  settingsPanels: [],
  noteExporters: [],
  commands: [],
  markdownHooks: {}
}

export const App: React.FC = () => {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const [docs, setDocs] = useState<DocumentRecord[]>([])
  const [shelfGroups, setShelfGroups] = useState<ShelfGroup[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [shelfView, setShelfView] = useState<BookshelfView>('all')
  const [discoverFocusTarget, setDiscoverFocusTarget] = useState<DiscoverFocusTarget | null>(null)
  const [pluginRevision, setPluginRevision] = useState(0)
  const [shelfSidebarExpanded, setShelfSidebarExpanded] = useState(false)
  const [shelfFilters, setShelfFilters] = useState<BookshelfFilters>(DEFAULT_BOOKSHELF_FILTERS)
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null)
  const readingRevision = useReadingHistory(activeDoc?.id ?? null)
  const [notes, setNotes] = useState<NoteRecord[]>([])
  const [toc, setToc] = useState<TocItem[]>([])
  const [chunks, setChunks] = useState<DocChunk[]>([])
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)

  const [leftOpen, setLeftOpen] = useState(true)
  const [rightOpen, setRightOpen] = useState(true)
  const [rightTab, setRightTab] = useState<'tutor' | 'notes'>('tutor')
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayoutState>(() =>
    loadWorkspaceLayout()
  )
  const [workspaceBounds, setWorkspaceBounds] = useState<{ width: number; height: number }>({
    width: 1280,
    height: 780
  })
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null)
  const workspaceBodyRef = useRef<HTMLDivElement>(null)
  const drawerResizeCleanupRef = useRef<(() => void) | null>(null)

  const [selection, setSelection] = useState<PopoverSelectionPayload | null>(null)
  const [attachedTutorContext, setAttachedTutorContext] = useState<AttachedTutorContext | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('model')
  const [updateCheckResult, setUpdateCheckResult] = useState<UpdateCheckResult | null>(null)
  const [pluginSnapshot, setPluginSnapshot] = useState<LoadedPluginSnapshot>(EMPTY_PLUGIN_SNAPSHOT)
  const pluginRuntimeRef = useRef<PluginRuntimeManager | null>(null)

  const [docEncoding, setDocEncoding] = useState<TextEncodingOption>('auto')
  const [detectedEncoding, setDetectedEncoding] = useState<DetectedTextEncoding | undefined>(undefined)

  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findCaseSensitive, setFindCaseSensitive] = useState(false)
  const [findActiveIndex, setFindActiveIndex] = useState(0)
  const [findTotalMatches, setFindTotalMatches] = useState(0)
  const [findNavNonce, setFindNavNonce] = useState(0)
  const [findFocusNonce, setFindFocusNonce] = useState(0)
  const pendingLinkedHeadingRef = useRef<{ docId: string; headingTarget: string } | null>(null)
  const [previewAppearance, setPreviewAppearance] = useState<Partial<AppearanceSettings> | null>(null)
  const [quickAppearance, setQuickAppearance] = useState<Partial<AppearanceSettings> | null>(null)
  const appearanceQueue = useRef<{
    pending: Partial<AppearanceSettings> | null
    saving: Promise<void> | null
  }>({ pending: null, saving: null })
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isMaximized, setIsMaximized] = useState(false)
  const [topbarRevealed, setTopbarRevealed] = useState(false)

  // Zoom & Capture Controls (PDF + Flow + Comic documents)
  const [pdfPage, setPdfPage] = useState(1)
  const [pdfTotalPages, setPdfTotalPages] = useState(0)
  const [pdfZoom, setPdfZoom] = useState(1.2)
  const [pdfFitZoom, setPdfFitZoom] = useState<number | null>(null)
  const [flowZoom, setFlowZoom] = useState(1.0)
  const [captureMode, setCaptureMode] = useState(false)
  const [pdfPageJump, setPdfPageJump] = useState<{ page: number; nonce: number } | null>(null)
  const [comicPrefs, setComicPrefs] = useState<ComicViewPrefs | null>(null)
  const [comicPrefsNonce, setComicPrefsNonce] = useState(0)
  const [comicManifest, setComicManifest] = useState<ComicManifest | null>(null)
  const [comicPage, setComicPage] = useState(1)
  const [comicTotalPages, setComicTotalPages] = useState(0)
  const [comicPageJump, setComicPageJump] = useState<{
    page?: number
    chapterId?: string
    nonce: number
  } | null>(null)
  const [comicLoadingChapterId, setComicLoadingChapterId] = useState<string | null>(null)
  const [comicUrlImportOpen, setComicUrlImportOpen] = useState(false)
  const [opdsLibraries, setOpdsLibraries] = useState<OpdsLibraryRecord[]>([])
  const [opdsModalState, setOpdsModalState] = useState<{ open: boolean; mode: OpdsBrowserMode; libraryId: string | null }>({
    open: false,
    mode: 'browse',
    libraryId: null
  })
  const opdsBrowserOpen = opdsModalState.open
  const closeOpdsBrowser = useCallback(() => setOpdsModalState((prev) => ({ ...prev, open: false })), [])
  const [comicCacheModalDoc, setComicCacheModalDoc] = useState<{ id: string; title: string } | null>(
    null
  )
  const [remoteComicIds, setRemoteComicIds] = useState<Set<string>>(() => new Set())
  const [remoteComicNewCounts, setRemoteComicNewCounts] = useState<Record<string, number>>({})
  const [syncingComics, setSyncingComics] = useState<Set<string>>(() => new Set())
  const probedComicIdsRef = useRef<Set<string>>(new Set())
  const syncingComicsRef = useRef<Set<string>>(new Set())
  const isMountedRef = useRef(true)
  const comicActionsRef = useRef<ComicReaderHandle | null>(null)

  const [jumpTarget, setJumpTarget] = useState<{
    anchor: DocumentAnchor
    noteId?: string
    nonce: number
  } | null>(null)
  const [tocJumpTarget, setTocJumpTarget] = useState<{ headingId: string; nonce: number } | null>(
    null
  )
  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null)
  const [hoveredNote, setHoveredNote] = useState<{
    noteId: string
    rect: { left: number; top: number; right: number; bottom: number }
  } | null>(null)

  const [toast, setToast] = useState<string | null>(null)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const toastTimerRef = useRef<number | null>(null)
  const hoverCloseTimerRef = useRef<number | null>(null)
  const dragCounterRef = useRef(0)
  const activeDocIdRef = useRef<string | null>(null)
  const docsRef = useRef<DocumentRecord[]>([])
  const navigationRef = useRef(0)
  const readerMainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    docsRef.current = docs
  }, [docs])

  const handleNoteHoverStart = useCallback((noteId: string, rect: DOMRect) => {
    if (hoverCloseTimerRef.current) {
      window.clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
    setHoveredNote({
      noteId,
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    })
  }, [])

  const handleNoteHoverEnd = useCallback(() => {
    if (hoverCloseTimerRef.current) window.clearTimeout(hoverCloseTimerRef.current)
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoveredNote(null)
    }, 180)
  }, [])

  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimerRef.current) {
      window.clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }, [])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200)
  }, [])

  const openDocRef = useRef<(doc: DocumentRecord) => Promise<void>>(async () => {})
  const {
    sites,
    setSites,
    activeSite,
    siteImport,
    syncingSites,
    cachingSites,
    activeChunkIndex,
    setActiveChunkIndex,
    siteNeighbors,
    evidenceJumpTarget,
    resetSiteReader,
    abortPendingEvidenceJump,
    flushPendingEvidenceJump,
    markSitePageOpened,
    refreshSites,
    cacheSiteAssets,
    syncSite,
    importSiteUrl,
    cancelSiteImport,
    toggleSiteFavorite,
    deleteSite,
    updateSiteCover,
    updateSiteFavorite,
    updateSiteTitle,
    handleEvidenceJumpResult,
    handleJumpToEvidence,
    handleOpenSiteSearchHit
  } = useDocSite({ activeDoc, activeDocIdRef, openDocRef, setPdfPageJump, showToast })

  const effectiveSettings = useMemo<AppSettings>(
    () => ({ ...settings, ...quickAppearance, ...previewAppearance }),
    [settings, quickAppearance, previewAppearance]
  )

  const uiStack = resolveFontStack(effectiveSettings.uiFontFamily, 'ui')
  const readerStack = resolveFontStack(effectiveSettings.readerFontFamily, 'reader', uiStack)

  useLayoutEffect(() => {
    const body = workspaceBodyRef.current
    if (!body) return
    const updateBounds = (): void => {
      setWorkspaceBounds({ width: body.clientWidth, height: body.clientHeight })
    }
    updateBounds()
    const observer = new ResizeObserver(updateBounds)
    observer.observe(body)
    return () => observer.disconnect()
  }, [activeDoc])

  useEffect(() => {
    return () => {
      drawerResizeCleanupRef.current?.()
    }
  }, [])

  const effectiveDrawerWidths = useMemo(
    () =>
      clampDrawerWidths({
        leftWidth: workspaceLayout.leftWidth,
        rightWidth: workspaceLayout.rightWidth,
        leftOpen,
        rightOpen,
        rightFloating: workspaceLayout.rightFloating,
        containerWidth: workspaceBounds.width
      }),
    [
      workspaceLayout.leftWidth,
      workspaceLayout.rightWidth,
      workspaceLayout.rightFloating,
      leftOpen,
      rightOpen,
      workspaceBounds.width
    ]
  )

  const effectiveFloatingRect = useMemo(
    () => clampFloatingRect(workspaceLayout.floatingRect, workspaceBounds),
    [workspaceLayout.floatingRect, workspaceBounds]
  )

  const startDrawerResize = (side: 'left' | 'right', e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    drawerResizeCleanupRef.current?.()

    const startX = e.clientX
    const startWidth =
      side === 'left' ? effectiveDrawerWidths.leftWidth : effectiveDrawerWidths.rightWidth
    const oppositeWidth =
      side === 'left'
        ? rightOpen && !workspaceLayout.rightFloating
          ? effectiveDrawerWidths.rightWidth
          : 0
        : leftOpen
          ? effectiveDrawerWidths.leftWidth
          : 0
    const containerWidth = workspaceBodyRef.current?.clientWidth ?? workspaceBounds.width
    let latestState = workspaceLayout
    setResizingSide(side)

    const onMouseMove = (ev: MouseEvent): void => {
      const dx = ev.clientX - startX
      const nextWidth =
        side === 'left'
          ? clampLeftDrawerWidth(startWidth + dx, containerWidth, oppositeWidth)
          : clampRightDrawerWidth(startWidth - dx, containerWidth, oppositeWidth)
      setWorkspaceLayout((prev) => {
        const next: WorkspaceLayoutState =
          side === 'left' ? { ...prev, leftWidth: nextWidth } : { ...prev, rightWidth: nextWidth }
        latestState = next
        return next
      })
    }
    const finish = (): void => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', finish)
      window.removeEventListener('blur', finish)
      drawerResizeCleanupRef.current = null
      setResizingSide(null)
      saveWorkspaceLayout(latestState)
    }
    drawerResizeCleanupRef.current = finish
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', finish)
    window.addEventListener('blur', finish)
  }

  const saveReaderDockShare = useCallback((readerDockShare: number | null): void => {
    setWorkspaceLayout((previous) => {
      const next = { ...previous, readerDockShare }
      saveWorkspaceLayout(next)
      return next
    })
  }, [])

  const resetLeftDrawerWidth = (): void => {
    setWorkspaceLayout((prev) => {
      const next = { ...prev, leftWidth: DEFAULT_LEFT_DRAWER_WIDTH }
      saveWorkspaceLayout(next)
      return next
    })
  }

  const resetRightDrawerWidth = (): void => {
    setWorkspaceLayout((prev) => {
      const next = { ...prev, rightWidth: DEFAULT_RIGHT_DRAWER_WIDTH }
      saveWorkspaceLayout(next)
      return next
    })
  }

  const handleToggleRightFloating = (): void => {
    setWorkspaceLayout((prev) => {
      const nextFloating = !prev.rightFloating
      const next: WorkspaceLayoutState = {
        ...prev,
        rightFloating: nextFloating,
        floatingRect: nextFloating ? clampFloatingRect(prev.floatingRect, workspaceBounds) : prev.floatingRect
      }
      saveWorkspaceLayout(next)
      return next
    })
    setRightOpen(true)
  }

  const handleFloatingRectChange = (rect: FloatingDrawerRect, commit = false): void => {
    setWorkspaceLayout((prev) => {
      const next = { ...prev, floatingRect: rect }
      if (commit) saveWorkspaceLayout(next)
      return next
    })
  }

  const handleResetFloating = (): void => {
    setWorkspaceLayout((prev) => {
      const next = {
        ...prev,
        floatingRect: clampFloatingRect(DEFAULT_FLOATING_RECT, workspaceBounds)
      }
      saveWorkspaceLayout(next)
      return next
    })
  }

  useEffect(() => {
    const root = document.documentElement
    const activeTheme = effectiveSettings.theme
    root.setAttribute('data-theme', activeTheme)

    const accentTokens = computeAccentTokens(effectiveSettings.accentColor, activeTheme)
    const palette = getPaperPalette(activeTheme, effectiveSettings.paperBgPreset)

    root.style.setProperty('--ui-font-scale', String(effectiveSettings.uiFontScale / 100))
    root.style.setProperty('--reader-font-size', `${effectiveSettings.fontSize}px`)
    root.style.setProperty('--paper-max-width', `${effectiveSettings.paperWidth}px`)
    root.style.setProperty('--paper-padding-x', `${effectiveSettings.paperMarginX}px`)
    root.style.setProperty('--font-ui', uiStack)
    root.style.setProperty('--font-reader', readerStack)

    root.style.setProperty('--accent', accentTokens.accent)
    root.style.setProperty('--accent-hover', accentTokens.accentHover)
    root.style.setProperty('--accent-soft', accentTokens.accentSoft)
    root.style.setProperty('--accent-text', accentTokens.accentText)
    root.style.setProperty('--accent-ring', accentTokens.accentRing)
    root.style.setProperty('--accent-marquee', accentTokens.accentMarquee)
    root.style.setProperty('--accent-drop', accentTokens.accentDrop)
    root.style.setProperty('--accent-flash', accentTokens.accentFlash)

    root.style.setProperty('--bg-app', palette.bgApp)
    root.style.setProperty('--bg-paper', palette.bgPaper)
    root.style.setProperty('--bg-elevated', palette.bgElevated)
    root.style.setProperty('--bg-muted', palette.bgMuted)
    root.style.setProperty('--bg-hover', palette.bgHover)
  }, [effectiveSettings, readerStack, uiStack])

  useEffect(() => {
    document.title = activeDoc ? `${activeDoc.title} - MoonBeam` : 'MoonBeam'
  }, [activeDoc])

  const resetReader = useCallback(() => {
    setNotes([])
    setSelection(null)
    setHoveredNote(null)
    setAttachedTutorContext(null)
    setFocusedNoteId(null)
    setToc([])
    setChunks([])
    setPdfPage(1)
    setPdfTotalPages(0)
    setPdfFitZoom(null)
    setPdfPageJump(null)
    setComicPrefs(null)
    setComicPrefsNonce(0)
    setComicManifest(null)
    setComicPage(1)
    setComicTotalPages(0)
    setComicPageJump(null)
    setComicLoadingChapterId(null)
    setJumpTarget(null)
    setTocJumpTarget(null)
    resetSiteReader()
    setCaptureMode(false)
    setFindOpen(false)
    setFindActiveIndex(0)
    setFindTotalMatches(0)
    setDetectedEncoding(undefined)
  }, [resetSiteReader])

  const openDoc = useCallback(
    async (doc: DocumentRecord) => {
      if (activeDocIdRef.current === doc.id) return
      abortPendingEvidenceJump(doc.id)
      const navigation = ++navigationRef.current
      activeDocIdRef.current = doc.id
      resetReader()
      setDocEncoding(getStoredDocEncoding(doc.id))
      const freshDoc = docsRef.current.find((d) => d.id === doc.id) ?? doc
      const openedAt = Date.now()
      const openedDoc: DocumentRecord = { ...freshDoc, lastOpenedAt: openedAt }
      setActiveDoc(openedDoc)
      markSitePageOpened(doc, openedAt)
      setDocs((prev) => prev.map((d) => (d.id === doc.id ? { ...d, lastOpenedAt: openedAt } : d)))

      void window.api
        .markDocumentOpened(doc.id)
        .then((persistedTs) => {
          setDocs((prev) =>
            prev.map((d) => (d.id === doc.id ? { ...d, lastOpenedAt: persistedTs } : d))
          )
          setActiveDoc((cur) =>
            cur && cur.id === doc.id ? { ...cur, lastOpenedAt: persistedTs } : cur
          )
        })
        .catch(() => undefined)

      try {
        const noteList = await window.api.listNotes(doc.id)
        if (navigation !== navigationRef.current) return
        setNotes(noteList)
      } catch {
        if (navigation === navigationRef.current) showToast('无法加载笔记')
      }
    },
    [abortPendingEvidenceJump, markSitePageOpened, resetReader, showToast]
  )
  openDocRef.current = openDoc

  const returnToBookshelf = useCallback(() => {
    navigationRef.current += 1
    activeDocIdRef.current = null
    abortPendingEvidenceJump()
    resetReader()
    setTopbarRevealed(false)
    setActiveDoc(null)
    if (activeDoc?.siteId) void refreshSites('无法刷新文档站进度')
    requestAnimationFrame(() => document.getElementById('bookshelf-title')?.focus())
  }, [abortPendingEvidenceJump, activeDoc?.siteId, refreshSites, resetReader])

  const getDocumentById = useCallback((docId: string) =>
    docsRef.current.find(item => item.id === docId) ?? window.api.getDocument(docId), [])

  const openReadingHistoryDocument = useCallback(async (docId: string) => {
    const navigation = navigationRef.current
    try {
      const doc = await getDocumentById(docId)
      if (navigation !== navigationRef.current) return
      if (doc) await openDoc(doc)
      else showToast('文档尚未导入或已移除')
    } catch { showToast('无法打开文档') }
  }, [getDocumentById, openDoc, showToast])

  const refreshLibrary = useCallback(async (): Promise<DocumentRecord[]> => {
    const [list, sites, groups, libs] = await Promise.all([
      window.api.listDocuments(),
      window.api.listDocSites(),
      window.api.listShelfGroups(),
      window.api.listOpdsLibraries().catch(() => [] as OpdsLibraryRecord[])
    ])
    setDocs(list)
    setSites(sites)
    setShelfGroups(groups)
    setOpdsLibraries(libs)
    return list
  }, [])

  const handleDeleteOpdsLibrary = useCallback(
    async (libraryId: string): Promise<void> => {
      const target = opdsLibraries.find((lib) => lib.id === libraryId)
      await window.api.deleteOpdsLibrary(libraryId)
      setOpdsLibraries(await window.api.listOpdsLibraries().catch(() => [] as OpdsLibraryRecord[]))
      showToast(target ? `已删除书库「${target.name}」` : '已删除 OPDS 书库')
    },
    [opdsLibraries, showToast]
  )

  const createShelfGroup = useCallback(async (name: string): Promise<ShelfGroup> => {
    const group = await window.api.createShelfGroup(name)
    setShelfGroups(await window.api.listShelfGroups())
    return group
  }, [])

  const renameShelfGroup = useCallback(async (groupId: string, name: string): Promise<void> => {
    await window.api.renameShelfGroup(groupId, name)
    setShelfGroups(await window.api.listShelfGroups())
  }, [])

  const deleteShelfGroup = useCallback(async (groupId: string): Promise<void> => {
    await window.api.deleteShelfGroup(groupId)
    setShelfGroups(await window.api.listShelfGroups())
  }, [])

  const reorderShelfGroups = useCallback(async (groupIds: string[]): Promise<void> => {
    setShelfGroups(await window.api.reorderShelfGroups(groupIds))
  }, [])

  const setItemShelfGroups = useCallback(async (itemId: string, groupIds: string[], owner: ShelfOwner): Promise<void> => {
    setShelfGroups(await window.api.setItemShelfGroups(itemId, groupIds, owner))
  }, [])

  const chooseShelfGroupCover = useCallback(async (groupId: string): Promise<void> => {
    const coverId = await window.api.chooseShelfGroupCover(groupId)
    if (!coverId) return
    setShelfGroups(await window.api.listShelfGroups())
    showToast('已更新分组封面')
  }, [showToast])

  const resetShelfGroupCover = useCallback(async (groupId: string): Promise<void> => {
    await window.api.resetShelfGroupCover(groupId)
    setShelfGroups(await window.api.listShelfGroups())
    showToast('已恢复默认封面')
  }, [showToast])

  const activeDocRef = useRef<DocumentRecord | null>(null)
  const notesRef = useRef<NoteRecord[]>([])
  const pdfPageRef = useRef<number>(1)
  const pdfTotalPagesRef = useRef<number>(0)
  const comicPageRef = useRef<number>(1)
  const comicTotalPagesRef = useRef<number>(0)
  activeDocRef.current = activeDoc
  notesRef.current = notes
  pdfPageRef.current = pdfPage
  pdfTotalPagesRef.current = pdfTotalPages
  comicPageRef.current = comicPage
  comicTotalPagesRef.current = comicTotalPages

  const syncPluginHostBridge = useCallback(() => {
    if (!pluginRuntimeRef.current) {
      pluginRuntimeRef.current = new PluginRuntimeManager()
    }
    pluginRuntimeRef.current.setHostBridge({
      getActiveDoc: () => activeDocRef.current,
      getNotes: () => notesRef.current,
      getReaderState: () => {
        const cur = activeDocRef.current
        return {
          docId: cur?.id ?? null,
          title: cur?.title ?? '',
          format: cur?.format ?? null,
          currentPage:
            cur?.format === 'pdf'
              ? pdfPageRef.current
              : cur?.format === 'comic'
                ? comicPageRef.current
                : cur?.lastPdfPage ?? 1,
          totalPages:
            cur?.format === 'pdf'
              ? pdfTotalPagesRef.current
              : cur?.format === 'comic'
                ? comicTotalPagesRef.current
                : 0
        }
      },
      openDocument: async (docId: string) => {
        const target =
          docsRef.current.find((d) => d.id === docId) ??
          (await window.api.listDocuments()).find((d) => d.id === docId)
        if (!target) return false
        await openDoc(target)
        return true
      },
      jumpToPage: (page: number) => {
        if (activeDocRef.current?.format === 'pdf') {
          setPdfPageJump({ page, nonce: Date.now() })
        } else if (activeDocRef.current?.format === 'comic') {
          setComicPageJump({ page, nonce: Date.now() })
        }
      },
      jumpToNote: (noteId: string) => {
        const target = notesRef.current.find((n) => n.id === noteId)
        if (!target?.anchor) return false
        setFocusedNoteId(target.id)
        setJumpTarget({ anchor: target.anchor, noteId: target.id, nonce: Date.now() })
        return true
      },
      scrollToText: (query: string) => {
        if (!activeDocRef.current || activeDocRef.current.format === 'comic') return false
        setFindOpen(true)
        setFindQuery(query)
        setFindActiveIndex(0)
        setFindNavNonce((n) => n + 1)
        return true
      },
      onNotesMutated: async (docId: string) => {
        if (activeDocRef.current?.id === docId) {
          const fresh = await window.api.listNotes(docId)
          setNotes(fresh)
        }
      }
    })
  }, [openDoc])

  const reloadPlugins = useCallback(
    async (_safeModeFlag?: boolean) => {
      syncPluginHostBridge()
      const snapshot = await pluginRuntimeRef.current!.reload({
        safeMode: false,
        showToast
      })
      setPluginSnapshot(snapshot)
    },
    [showToast, syncPluginHostBridge]
  )

  useEffect(() => {
    syncPluginHostBridge()
  }, [syncPluginHostBridge])

  const prevPluginDocIdRef = useRef<string | null>(null)
  useEffect(() => {
    const prevId = prevPluginDocIdRef.current
    const nextId = activeDoc?.id ?? null
    if (prevId === nextId) return
    if (prevId) {
      pluginRuntimeRef.current?.emitEvent('document:close', { docId: prevId })
    }
    if (activeDoc) {
      pluginRuntimeRef.current?.emitEvent('document:open', { doc: activeDoc })
    }
    prevPluginDocIdRef.current = nextId
  }, [activeDoc])

  useEffect(() => {
    if (!activeDoc || (activeDoc.format !== 'pdf' && activeDoc.format !== 'comic')) return
    pluginRuntimeRef.current?.emitEvent('page:change', {
      docId: activeDoc.id,
      page: activeDoc.format === 'comic' ? comicPage : pdfPage,
      totalPages: activeDoc.format === 'comic' ? comicTotalPages : pdfTotalPages
    })
  }, [activeDoc, comicPage, comicTotalPages, pdfPage, pdfTotalPages])

  useEffect(() => {
    if (!activeDoc) return
    if (!selection) {
      pluginRuntimeRef.current?.emitEvent('selection:change', null)
      return
    }
    pluginRuntimeRef.current?.emitEvent('selection:change', {
      kind: selection.kind,
      quote: selection.quote,
      docId: activeDoc.id,
      docTitle: activeDoc.title,
      surroundingText: selection.surroundingExplain || selection.surroundingTranslate,
      pageNumber:
        selection.anchor.kind === 'pdf' || selection.anchor.kind === 'comic'
          ? selection.anchor.pageNumber
          : undefined,
      imageDataUrl: selection.imageDataUrl
    })
  }, [activeDoc, selection])

  useEffect(() => {
    void reloadPlugins(false)
  }, [reloadPlugins])

  useEffect(() => {
    return () => {
      pluginRuntimeRef.current?.unloadAll()
    }
  }, [])

  const handleImported = useCallback(async (result: ImportResult, fromReader: number | null) => {
    if (result.imported.length > 0) {
      await refreshLibrary()
      if (fromReader === navigationRef.current && result.imported[0]) void openDoc(result.imported[0])
      showToast(
        result.imported.length === 1
          ? `已导入《${result.imported[0].title}》`
          : `已导入 ${result.imported.length} 份文档`
      )
    } else if (result.skipped.length > 0) {
      showToast(result.skipped[0].reason)
    }
  }, [openDoc, refreshLibrary, showToast])

  const handleImportDialog = useCallback(async () => {
    const fromReader = activeDocIdRef.current ? navigationRef.current : null
    try {
      await handleImported(await window.api.openFileDialog(), fromReader)
    } catch {
      showToast('无法导入文档')
    }
  }, [handleImported, showToast])

  const handleImportComicFolder = useCallback(async () => {
    const fromReader = activeDocIdRef.current ? navigationRef.current : null
    try {
      await handleImported(await window.api.importComicFolder(), fromReader)
    } catch {
      showToast('无法导入漫画目录')
    }
  }, [handleImported, showToast])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // Probe comic.json manifests lazily once per doc to mark remote ('site') comics on the bookshelf
  useEffect(() => {
    const docIds = new Set(docs.map((d) => d.id))
    for (const probedId of Array.from(probedComicIdsRef.current)) {
      if (!docIds.has(probedId)) probedComicIdsRef.current.delete(probedId)
    }
    const candidates = docs.filter(
      (d) =>
        d.format === 'comic' &&
        d.filePath.endsWith('comic.json') &&
        !probedComicIdsRef.current.has(d.id)
    )
    if (candidates.length === 0) return
    for (const doc of candidates) {
      probedComicIdsRef.current.add(doc.id)
    }
    void Promise.all(
      candidates.map(async (doc) => {
        const manifest = await window.api.readComicManifest(doc.id).catch(() => null)
        return manifest?.sourceKind === 'site'
          ? { id: doc.id, newCount: manifest.sourceMeta?.newChapterCount ?? 0 }
          : null
      })
    ).then((probed) => {
      if (!isMountedRef.current) return
      const hits = probed.filter((hit): hit is { id: string; newCount: number } => Boolean(hit))
      setRemoteComicNewCounts((prev) =>
        hits.reduce((acc, hit) => withRemoteComicNewCount(acc, hit.id, hit.newCount), prev)
      )
      const found = hits.map((hit) => hit.id)
      if (found.length === 0) return
      setRemoteComicIds((prev) => {
        let changed = false
        const next = new Set(prev)
        for (const id of found) {
          if (!next.has(id)) {
            next.add(id)
            changed = true
          }
        }
        return changed ? next : prev
      })
    })
  }, [docs])

  const handleOpdsLibraryImported = useCallback(
    async (result: ComicImportUrlResult) => {
      if (result.manifest.sourceKind === 'site') {
        probedComicIdsRef.current.add(result.doc.id)
        setRemoteComicIds((prev) => {
          if (prev.has(result.doc.id)) return prev
          const next = new Set(prev)
          next.add(result.doc.id)
          return next
        })
      }
      await refreshLibrary()
    },
    [refreshLibrary]
  )

  const handleComicUrlImported = useCallback(
    async (result: ComicImportUrlResult) => {
      if (result.manifest.sourceKind === 'site') {
        probedComicIdsRef.current.add(result.doc.id)
        setRemoteComicIds((prev) => {
          if (prev.has(result.doc.id)) return prev
          const next = new Set(prev)
          next.add(result.doc.id)
          return next
        })
      }
      await refreshLibrary()
      await openDoc(result.doc)
      showToast(`已导入《${result.doc.title}》`)
    },
    [openDoc, refreshLibrary, showToast]
  )

  const handleComicManifestUpdated = useCallback((docId: string, manifest: ComicManifest) => {
    if (manifest.sourceKind === 'site') {
      probedComicIdsRef.current.add(docId)
      setRemoteComicIds((prev) => {
        if (prev.has(docId)) return prev
        const next = new Set(prev)
        next.add(docId)
        return next
      })
    }
    const newCount = manifest.sourceKind === 'site' ? manifest.sourceMeta?.newChapterCount ?? 0 : 0
    setRemoteComicNewCounts((prev) => withRemoteComicNewCount(prev, docId, newCount))
    if (activeDocIdRef.current === docId) {
      setComicManifest(manifest)
      void window.api
        .listNotes(docId)
        .then((fresh) => {
          if (activeDocIdRef.current === docId) setNotes(fresh)
        })
        .catch(() => undefined)
    }
  }, [])

  const handleSyncComic = useCallback(
    async (docId: string) => {
      if (syncingComicsRef.current.has(docId)) return
      syncingComicsRef.current.add(docId)
      setSyncingComics(new Set(syncingComicsRef.current))
      try {
        const res = await window.api.syncComicSource(docId)
        handleComicManifestUpdated(docId, res.manifest)
        void refreshLibrary()
          .then((list) => {
            if (!isMountedRef.current) return
            const updatedDoc = list.find((d) => d.id === docId)
            if (updatedDoc && activeDocIdRef.current === docId) {
              setActiveDoc((cur) =>
                cur && cur.id === docId && cur.title !== updatedDoc.title
                  ? { ...cur, title: updatedDoc.title }
                  : cur
              )
            }
          })
          .catch(() => undefined)
        showToast(
          res.addedChapters > 0
            ? `已同步目录 · 新增 ${res.addedChapters} 话 · 共 ${res.totalChapters} 话`
            : `目录已是最新 · 共 ${res.totalChapters} 话`
        )
      } catch (err) {
        showToast(`同步失败：${stripComicIpcErrorPrefix(err)}`)
      } finally {
        syncingComicsRef.current.delete(docId)
        if (isMountedRef.current) {
          setSyncingComics(new Set(syncingComicsRef.current))
        }
      }
    },
    [handleComicManifestUpdated, refreshLibrary, showToast]
  )

  // Initial boot
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [loadedSettings, list, maximized, sites, groups, libs] = await Promise.all([
          window.api.getSettings(),
          window.api.listDocuments(),
          window.api.isWindowMaximized(),
          window.api.listDocSites(),
          window.api.listShelfGroups(),
          window.api.listOpdsLibraries().catch(() => [] as OpdsLibraryRecord[])
        ])
        if (cancelled) return
        setSites(sites)
        setSettings(loadedSettings)
        setDocs(list)
        setShelfGroups(groups)
        setOpdsLibraries(libs)
        setIsMaximized(maximized)
      } catch {
        if (!cancelled) showToast('无法加载书架')
      } finally {
        if (!cancelled) {
          setLibraryLoading(false)
          await window.api.notifyRendererReady()
        }
      }
    })()

    const unsubOpen = window.api.onOpenDocumentFromOS((doc) => {
      void refreshLibrary()
      void openDoc(doc)
    })
    const unsubFs = window.api.onFullscreenChanged((fs) => {
      setIsFullscreen(fs)
      if (!fs) setTopbarRevealed(false)
    })
    const unsubMax = window.api.onMaximizeChanged((max) => {
      setIsMaximized(max)
    })
    const unsubImport = window.api.onTriggerImport(() => {
      void handleImportDialog()
    })
    const unsubSettings = window.api.onOpenSettings(() => {
      setSettingsInitialTab('model')
      setSettingsOpen(true)
    })

    // #69: silent delayed startup check — never blocks rendering, never surfaces
    // offline/error noise, and never touches state when already up-to-date with fresher info.
    const updateTimer = window.setTimeout(() => {
      void window.api
        .checkForUpdates(false)
        .then((res) => {
          if (!cancelled && !res.skippedByCooldown && res.status !== 'error') {
            setUpdateCheckResult(previous => previous && previous.checkedAt > res.checkedAt ? previous : res)
          }
        })
        .catch(() => undefined)
    }, 3000)

    return () => {
      cancelled = true
      window.clearTimeout(updateTimer)
      unsubOpen()
      unsubFs()
      unsubMax()
      unsubImport()
      unsubSettings()
    }
  }, [handleImportDialog, openDoc, refreshLibrary, showToast])

  const handleImportSample = useCallback(async () => {
    const navigation = navigationRef.current
    try {
      const doc = await window.api.importSampleDocument()
      await refreshLibrary()
      if (navigation === navigationRef.current) void openDoc(doc)
    } catch {
      showToast('无法打开示例文档')
    }
  }, [openDoc, refreshLibrary, showToast])

  const handleDeleteDoc = useCallback(
    async (docId: string) => {
      await window.api.deleteDocument(docId)
      const list = await refreshLibrary()
      if (activeDocIdRef.current === docId) {
        if (list.length) void openDoc(list[0])
        else returnToBookshelf()
      }
      showToast('已移除文档')
    },
    [openDoc, refreshLibrary, returnToBookshelf, showToast]
  )

  const activeDocId = activeDoc?.id
  const saveActivePosition = useCallback(({ scrollPos, pdfPage, readingPercent }: ReadingPosition) => {
    if (!activeDocId) return
    const updatedAt = Date.now()
    setDocs((previous) => previous.map((doc) => doc.id === activeDocId ? {
      ...doc,
      updatedAt,
      lastScrollPos: scrollPos,
      lastPdfPage: pdfPage ?? doc.lastPdfPage,
      readingPercent
    } : doc))
    setActiveDoc((current) => current && current.id === activeDocId ? {
      ...current,
      updatedAt,
      lastScrollPos: scrollPos,
      lastPdfPage: pdfPage ?? current.lastPdfPage,
      readingPercent
    } : current)
    void window.api.updateScrollPos(activeDocId, scrollPos, pdfPage, readingPercent)
      .catch(() => showToast('无法保存阅读位置'))
  }, [activeDocId, showToast])

  const handleToggleFavorite = useCallback(
    async (docId: string, nextFavorite?: boolean) => {
      const targetDoc =
        docsRef.current.find((d) => d.id === docId) ??
        (activeDocIdRef.current === docId ? activeDoc : null)
      const isFavorite = nextFavorite ?? !(targetDoc?.isFavorite ?? false)
      setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, isFavorite } : d)))
      setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, isFavorite } : cur))
      try {
        await window.api.setDocumentFavorite(docId, isFavorite)
        showToast(isFavorite ? '已添加到收藏' : '已取消收藏')
      } catch {
        const rollback = !isFavorite
        setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, isFavorite: rollback } : d)))
        setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, isFavorite: rollback } : cur))
        showToast('无法更新收藏')
      }
    },
    [activeDoc, showToast]
  )

  const handleParsed = useCallback(
    (
      docId: string,
      parsedToc: TocItem[],
      parsedChunks: DocChunkInput[] | null,
      persistChunks = true
    ) => {
      if (activeDocIdRef.current !== docId) return
      setToc(parsedToc)
      const pendingLink = pendingLinkedHeadingRef.current
      if (pendingLink && pendingLink.docId === docId) {
        pendingLinkedHeadingRef.current = null
        const targetLower = pendingLink.headingTarget.trim().toLowerCase()
        const hit =
          parsedToc.find((t) => t.title.trim().toLowerCase() === targetLower) ??
          parsedToc.find((t) =>
            t.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') ===
            targetLower.replace(/[^\p{L}\p{N}]+/gu, '')
          )
        if (pendingLink.headingTarget.startsWith('site-anchor-') || hit) {
          setTocJumpTarget({ headingId: hit?.id ?? pendingLink.headingTarget, nonce: Date.now() })
        }
      }
      flushPendingEvidenceJump(docId)
      if (parsedChunks === null) return
      const materialized: DocChunk[] = parsedChunks.map((c, idx) => ({
        id: `${docId}-${idx}`,
        docId,
        chunkIndex: c.chunkIndex,
        pageNumber: c.pageNumber,
        headingPath: c.headingPath,
        content: c.content
      }))
      setChunks(materialized)
      if (persistChunks && parsedChunks.length > 0) {
        void window.api.saveDocChunks(docId, parsedChunks)
      }
    },
    []
  )

  const handleOpenLinkedDoc = useCallback(
    async (req: { docId?: string; headingTarget?: string; rawHref?: string; siteUrl?: string }) => {
      if (req.docId) {
        if (req.docId === activeDocIdRef.current) {
          if (req.headingTarget) {
            if (activeDoc?.siteId) { setTocJumpTarget({ headingId: req.headingTarget, nonce: Date.now() }); return }
            const targetLower = req.headingTarget.trim().toLowerCase()
            const hit = toc.find((t) => t.title.trim().toLowerCase() === targetLower)
            if (hit) setTocJumpTarget({ headingId: hit.id, nonce: Date.now() })
          }
          return
        }
        const navigation = navigationRef.current
        const targetDoc = await getDocumentById(req.docId)
        if (navigation !== navigationRef.current) return
        if ((!targetDoc || targetDoc.sourceRemoved) && activeDoc?.siteId && req.siteUrl && /^https?:\/\//i.test(req.siteUrl)) {
          await window.api.openExternal(req.siteUrl)
          return
        }
        if (targetDoc) {
          if (req.headingTarget) {
            pendingLinkedHeadingRef.current = {
              docId: targetDoc.id,
              headingTarget: req.headingTarget
            }
          }
          await openDoc(targetDoc)
        } else {
          showToast('关联文档已不在书架中')
        }
        return
      }

      if (req.rawHref) {
        const cleanHref = req.rawHref.split('?')[0].trim()
        const hashIdx = cleanHref.indexOf('#')
        const pathPart = hashIdx >= 0 ? cleanHref.slice(0, hashIdx) : cleanHref
        const fragment = hashIdx >= 0 ? cleanHref.slice(hashIdx + 1) : ''
        const rawBase = pathPart.split(/[/\\]/).pop() ?? pathPart
        let decodedBase = rawBase
        try {
          decodedBase = decodeURIComponent(rawBase)
        } catch {
          // ignore
        }
        const strippedTitle = decodedBase.replace(/\.(md|markdown)$/i, '').trim()
        const matchDoc = strippedTitle
          ? docsRef.current.find((d) => d.title.trim().toLowerCase() === strippedTitle.toLowerCase())
          : undefined
        if (matchDoc) {
          if (fragment) {
            let decodedFrag = fragment
            try {
              decodedFrag = decodeURIComponent(fragment)
            } catch {
              // ignore
            }
            pendingLinkedHeadingRef.current = { docId: matchDoc.id, headingTarget: decodedFrag }
          }
          await openDoc(matchDoc)
        } else {
          showToast(
            strippedTitle
              ? `无法直接打开本地链接「${strippedTitle}」：请重新导入该 Markdown 文档（将自动关联同目录引用文件）或先将该文档导入书架`
              : '该本地链接无法打开'
          )
        }
      }
    },
    [activeDoc?.siteId, getDocumentById, openDoc, showToast, toc]
  )

  const handleSaveNote = useCallback(
    async (params: {
      anchor: DocumentAnchor | null
      quoteText: string | null
      imagePath: string | null
      highlightColor: HighlightColor
      markStyle?: NoteMarkStyle
      contentMd: string
    }) => {
      if (!activeDoc) return
      const created = await window.api.createNote({
        docId: activeDoc.id,
        anchor: params.anchor,
        quoteText: params.quoteText,
        imagePath: params.imagePath,
        highlightColor: params.highlightColor,
        markStyle: params.markStyle ?? effectiveSettings.defaultMarkStyle,
        contentMd: params.contentMd
      })
      setNotes((prev) => [created, ...prev])
      setFocusedNoteId(created.id)
      pluginRuntimeRef.current?.emitEvent('note:create', { note: created })
      showToast('已保存到笔记')
    },
    [activeDoc, effectiveSettings.defaultMarkStyle, showToast]
  )

  const handleUpdateNote = useCallback(
    async (
      id: string,
      patch: { contentMd?: string; highlightColor?: HighlightColor; markStyle?: NoteMarkStyle }
    ) => {
      const updated = await window.api.updateNote({ id, ...patch })
      setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)))
      pluginRuntimeRef.current?.emitEvent('note:update', { note: updated })
    },
    []
  )

  const handleDeleteNote = useCallback(async (id: string) => {
    const docId = activeDocRef.current?.id ?? null
    await window.api.deleteNote(id)
    setNotes((prev) => prev.filter((n) => n.id !== id))
    pluginRuntimeRef.current?.emitEvent('note:delete', { noteId: id, docId })
  }, [])

  const handleExportNotes = useCallback(async () => {
    if (!activeDoc) return
    const res = await window.api.exportNotes(activeDoc.id)
    if (!res.canceled && res.filePath) {
      showToast(`笔记已导出至 ${res.filePath}`)
    }
  }, [activeDoc, showToast])

  const handleSaveSettings = useCallback(
    async (patch: AppSettingsUpdate) => {
      await appearanceQueue.current.saving
      const updated = await window.api.saveSettings(patch)
      setSettings(updated)
      showToast('设置已保存')
    },
    [showToast]
  )

  const handleSwitchProvider = useCallback(
    async (providerId: string) => {
      try {
        const updated = await window.api.saveSettings({ activeProviderId: providerId })
        setSettings(updated)
        const active = updated.modelProviders.find((p) => p.id === updated.activeProviderId)
        if (active) {
          showToast(`已切换至 ${active.label}${active.model ? `（${active.model}）` : ''}`)
        }
      } catch {
        showToast('切换模型服务商失败')
      }
    },
    [showToast]
  )

  const saveQuickAppearance = useCallback((patch: Partial<AppearanceSettings>): void => {
    const queue = appearanceQueue.current
    queue.pending = { ...queue.pending, ...patch }
    setQuickAppearance((current) => ({ ...current, ...patch }))
    if (queue.saving) return

    // Keep the preview responsive while coalescing changes made during an IPC save.
    queue.saving = (async () => {
      while (queue.pending) {
        const pending = queue.pending
        queue.pending = null
        try {
          setSettings(await window.api.saveSettings(pending))
        } catch {
          showToast('无法保存外观设置')
        }
        setQuickAppearance(queue.pending)
      }
    })().finally(() => {
      queue.saving = null
    })
  }, [showToast])

  const handleTogglePdfFitWidth = (): void => {
    const next = !effectiveSettings.pdfFitWidth
    if (!next && pdfFitZoom !== null) {
      setPdfZoom(Number(Math.min(2.4, Math.max(0.6, pdfFitZoom)).toFixed(2)))
    }
    saveQuickAppearance({ pdfFitWidth: next })
  }

  // #71: focal point for anchor-preserving zoom. Ctrl+wheel records the cursor
  // position; TopBar +/- buttons null it so readers anchor to viewport center.
  const zoomFocalPointRef = useRef<ZoomFocalPoint | null>(null)
  const wheelZoomRef = useRef({ acc: 0, at: 0 })

  const applyZoom = useCallback(
    (next: number) => {
      if (activeDoc?.format === 'pdf') {
        if (effectiveSettings.pdfFitWidth) {
          saveQuickAppearance({ pdfFitWidth: false })
        }
        setPdfZoom(next)
      } else {
        setFlowZoom(next)
      }
    },
    [activeDoc?.format, effectiveSettings.pdfFitWidth, saveQuickAppearance]
  )

  const handleChangeComicPrefs = useCallback(
    (patch: Partial<ComicViewPrefs>) => {
      if (!activeDoc?.id || activeDoc.format !== 'comic') return
      const docId = activeDoc.id
      setComicPrefs((prev) => {
        if (!prev) return prev
        const next = { ...prev, ...patch }
        saveComicPrefs(docId, next)
        saveDefaultComicPrefs(next)
        return next
      })
      setComicPrefsNonce((n) => n + 1)
    },
    [activeDoc?.id, activeDoc?.format]
  )

  // Ctrl + Mouse Wheel zoom in reading viewport (#11)
  useEffect(() => {
    const el = readerMainRef.current
    if (!el || !activeDoc || activeDoc.format === 'comic' || settingsOpen) return
    const isPdfDoc = activeDoc.format === 'pdf'
    const minZoom = isPdfDoc ? 0.6 : 0.75
    const maxZoom = isPdfDoc ? 2.4 : 1.65
    const step = isPdfDoc ? 0.15 : 0.1

    const onWheel = (e: WheelEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return
      e.preventDefault()
      // A trackpad pinch arrives as a stream of small deltas; step once per wheel-notch-sized amount.
      const wheel = wheelZoomRef.current
      const now = performance.now()
      if (now - wheel.at > 250 || Math.sign(wheel.acc) !== Math.sign(e.deltaY)) wheel.acc = 0
      wheel.at = now
      wheel.acc += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40
      if (Math.abs(wheel.acc) < 40) return
      wheel.acc = 0
      const currentZoom = isPdfDoc
        ? effectiveSettings.pdfFitWidth && pdfFitZoom !== null
          ? pdfFitZoom
          : pdfZoom
        : flowZoom
      const direction = e.deltaY < 0 ? 1 : -1
      const next = Math.min(maxZoom, Math.max(minZoom, Number((currentZoom + direction * step).toFixed(2))))
      zoomFocalPointRef.current = { clientX: e.clientX, clientY: e.clientY, nonce: Date.now() }
      applyZoom(next)
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [activeDoc, applyZoom, effectiveSettings.pdfFitWidth, flowZoom, pdfFitZoom, pdfZoom, settingsOpen])

  const closeSettings = useCallback(() => {
    setPreviewAppearance(null)
    setSettingsOpen(false)
  }, [])

  // Global keyboard shortcuts (disabled while modals are open except Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (comicUrlImportOpen || comicCacheModalDoc || opdsBrowserOpen) {
        return
      }
      if (settingsOpen) {
        if (e.key === 'Escape' && !document.querySelector('dialog:modal')) {
          e.preventDefault()
          closeSettings()
        }
        return
      }
      const mod = isMac ? e.metaKey : e.ctrlKey
      const key = e.key.toLowerCase()
      if (mod && key === 'b') {
        e.preventDefault()
        if (activeDoc) setLeftOpen((v) => !v)
        else setShelfSidebarExpanded((expanded) => !expanded)
      } else if (activeDoc && activeDoc.format !== 'comic' && mod && key === 'f') {
        e.preventDefault()
        setFindOpen(true)
        setFindFocusNonce((n) => n + 1)
      } else if (activeDoc && mod && key === 'l') {
        e.preventDefault()
        setRightOpen((v) => !v)
      } else if (!isMac && mod && key === 'o') {
        e.preventDefault()
        void handleImportDialog()
      } else if (e.key === 'F11') {
        e.preventDefault()
        void window.api.toggleFullscreen()
      } else if (e.key === 'Escape') {
        if (findOpen) {
          setFindOpen(false)
        } else if (selection) {
          setSelection(null)
        } else if (hoveredNote) {
          setHoveredNote(null)
        } else if (captureMode) {
          setCaptureMode(false)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeDoc, captureMode, closeSettings, comicCacheModalDoc, comicUrlImportOpen, findOpen, handleImportDialog, hoveredNote, isMac, opdsBrowserOpen, selection, settingsOpen])

  // Drag & drop files or folders from Finder / Windows Explorer
  const handleDragEnter = (e: React.DragEvent): void => {
    e.preventDefault()
    dragCounterRef.current += 1
    if (e.dataTransfer.types.includes('Files')) {
      setIsDraggingFiles(true)
    }
  }

  const handleDragLeave = (e: React.DragEvent): void => {
    e.preventDefault()
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1)
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false)
    }
  }

  const handleDragOver = (e: React.DragEvent): void => {
    e.preventDefault()
  }

  const handleDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    dragCounterRef.current = 0
    setIsDraggingFiles(false)

    const droppedFiles = Array.from(e.dataTransfer.files)
    const filePaths = droppedFiles
      .map((f) => window.api.getPathForFile(f))
      .filter((p) => Boolean(p))
    if (filePaths.length === 0) return

    const fromReader = activeDocIdRef.current ? navigationRef.current : null
    try {
      await handleImported(await window.api.importPaths(filePaths), fromReader)
    } catch {
      showToast('无法导入文档')
    }
  }

  const isPdf = activeDoc?.format === 'pdf'
  const isComic = activeDoc?.format === 'comic'
  const isRemoteActiveComic = Boolean(isComic && comicManifest?.sourceKind === 'site')
  const comicTocItems = useMemo<TocItem[]>(() => {
    if (!comicManifest) return []
    const hasLazy = comicManifest.chapters.some((ch) => ch.pagesLoaded === false)
    if (comicManifest.chapters.length <= 1 && !hasLazy) return []
    return comicManifest.chapters.map((chapter) => ({
      id: `comic-chapter-${chapter.id}`,
      title: chapter.title,
      level: 1,
      pageNumber: chapter.pagesLoaded === false ? undefined : chapter.startPage
    }))
  }, [comicManifest])
  const comicUnloadedTocIds = useMemo<ReadonlySet<string>>(() => {
    const set = new Set<string>()
    if (!comicManifest) return set
    for (const chapter of comicManifest.chapters) {
      if (chapter.pagesLoaded === false) {
        set.add(`comic-chapter-${chapter.id}`)
      }
    }
    return set
  }, [comicManifest])
  const isFullscreenReading = isFullscreen && activeDoc !== null
  const availableUpdateVersion =
    updateCheckResult?.status === 'update-available' &&
    updateCheckResult.latestVersion &&
    updateCheckResult.latestVersion !== settings.ignoredUpdateVersion
      ? updateCheckResult.latestVersion
      : null
  const findState = useMemo(
    () => ({
      open: findOpen,
      query: findQuery,
      caseSensitive: findCaseSensitive,
      activeIndex: findActiveIndex,
      navNonce: findNavNonce
    }),
    [findOpen, findQuery, findCaseSensitive, findActiveIndex, findNavNonce]
  )

  const handleStepFind = useCallback(
    (delta: 1 | -1) => {
      if (findTotalMatches <= 0) return
      setFindActiveIndex((prev) => (prev + delta + findTotalMatches) % findTotalMatches)
      setFindNavNonce((n) => n + 1)
    },
    [findTotalMatches]
  )

  const handleTextEncodingChange = useCallback(
    (next: TextEncodingOption) => {
      setDocEncoding(next)
      if (activeDoc?.id) {
        try {
          localStorage.setItem(`moonbeam:doc-encoding:${activeDoc.id}`, next)
        } catch {
          // ignore
        }
      }
    },
    [activeDoc?.id]
  )

  return (
    <div
      className={`app-shell ${isMac ? 'is-mac' : ''} ${activeDoc ? '' : 'is-bookshelf'} ${
        isFullscreen ? 'is-fullscreen' : ''
      } ${isFullscreenReading ? 'is-reading-fullscreen' : ''} ${
        topbarRevealed ? 'topbar-revealed' : ''
      }`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={(e) => void handleDrop(e)}
      onMouseDown={() => {
        if (selection) setSelection(null)
        if (hoveredNote) setHoveredNote(null)
      }}
    >
      {isFullscreenReading && (
        <div
          className="topbar-hover-zone"
          onMouseEnter={() => setTopbarRevealed(true)}
        />
      )}

      <div onMouseLeave={() => isFullscreenReading && setTopbarRevealed(false)}>
        <TopBar
          doc={activeDoc}
          favorite={activeSite?.isFavorite ?? activeDoc?.isFavorite}
          leftOpen={leftOpen}
          rightOpen={rightOpen}
          theme={effectiveSettings.theme}
          isFullscreen={isFullscreen}
          isMaximized={isMaximized}
          pdfPage={pdfPage}
          pdfTotalPages={pdfTotalPages}
          zoom={
            isPdf
              ? effectiveSettings.pdfFitWidth && pdfFitZoom !== null
                ? pdfFitZoom
                : pdfZoom
              : flowZoom
          }
          minZoom={isPdf ? 0.6 : 0.75}
          maxZoom={isPdf ? 2.4 : 1.65}
          zoomStep={isPdf ? 0.15 : 0.1}
          pdfFitWidth={effectiveSettings.pdfFitWidth}
          captureMode={captureMode}
          findOpen={findOpen}
          textEncoding={docEncoding}
          detectedEncoding={detectedEncoding}
          availableUpdateVersion={availableUpdateVersion}
          shelfSidebarExpanded={shelfSidebarExpanded}
          onBackToBookshelf={returnToBookshelf}
          onToggleShelfSidebar={() => setShelfSidebarExpanded((expanded) => !expanded)}
          onToggleLeft={() => setLeftOpen((v) => !v)}
          onToggleRight={() => setRightOpen((v) => !v)}
          onImport={() => void handleImportDialog()}
          onToggleTheme={() => saveQuickAppearance({ theme: effectiveSettings.theme === 'light' ? 'dark' : 'light' })}
          onToggleFavorite={() => {
            if (activeSite) toggleSiteFavorite(activeSite)
            else if (activeDoc) void handleToggleFavorite(activeDoc.id)
          }}
          onOpenSettings={() => {
            setSettingsInitialTab('model')
            setSettingsOpen(true)
          }}
          onOpenUpdateNotice={() => {
            setSettingsInitialTab('about')
            setSettingsOpen(true)
          }}
          onToggleFullscreen={() => void window.api.toggleFullscreen()}
          onZoomChange={(next) => {
            zoomFocalPointRef.current = null
            applyZoom(next)
          }}
          onTogglePdfFitWidth={handleTogglePdfFitWidth}
          onPdfJumpPage={(page) => setPdfPageJump({ page, nonce: Date.now() })}
          onToggleCaptureMode={() => setCaptureMode((v) => !v)}
          onToggleFind={() => {
            setFindOpen((prev) => {
              const next = !prev
              if (next) setFindFocusNonce((n) => n + 1)
              return next
            })
          }}
          onTextEncodingChange={handleTextEncodingChange}
          comicPrefs={comicPrefs}
          comicPage={comicPage}
          comicTotalPages={comicTotalPages}
          comicIsRemote={isRemoteActiveComic}
          comicSyncing={Boolean(activeDoc && syncingComics.has(activeDoc.id))}
          onSyncComic={
            isRemoteActiveComic && activeDoc ? () => void handleSyncComic(activeDoc.id) : undefined
          }
          onOpenComicCache={
            isRemoteActiveComic && activeDoc
              ? () => setComicCacheModalDoc({ id: activeDoc.id, title: activeDoc.title })
              : undefined
          }
          onChangeComicPrefs={handleChangeComicPrefs}
          onComicCaptureToggle={() => setCaptureMode((v) => !v)}
          comicCaptureActive={captureMode}
          onZoomIn={isComic ? () => comicActionsRef.current?.zoomIn() : undefined}
          onZoomOut={isComic ? () => comicActionsRef.current?.zoomOut() : undefined}
          onMinimizeWindow={() => void window.api.minimizeWindow()}
          onToggleMaximizeWindow={() => void window.api.toggleMaximizeWindow()}
          onCloseWindow={() => void window.api.closeWindow()}
        />
      </div>

      {!activeDoc ? (
        <Bookshelf
          docs={docs}
          sites={sites}
          syncingSites={syncingSites}
          onSync={syncSite}
          cachingSites={cachingSites}
          onCacheAssets={cacheSiteAssets}
          remoteComicIds={remoteComicIds}
          remoteComicNewCounts={remoteComicNewCounts}
          syncingComics={syncingComics}
          onSyncComic={(doc) => void handleSyncComic(doc.id)}
          onManageComicCache={(doc) => setComicCacheModalDoc({ id: doc.id, title: doc.title })}
          siteImport={siteImport}
          onImportUrl={importSiteUrl}
          onCancelImport={cancelSiteImport}
          loading={libraryLoading}
          view={shelfView}
          sidebarExpanded={shelfSidebarExpanded}
          filters={shelfFilters}
          appearanceSettings={effectiveSettings}
          readingRevision={readingRevision}
          onOpenReadingHistoryDocument={openReadingHistoryDocument}
          groups={shelfGroups}
          onCreateGroup={createShelfGroup}
          onRenameGroup={renameShelfGroup}
          onDeleteGroup={deleteShelfGroup}
          onReorderGroups={reorderShelfGroups}
          onSetItemGroups={setItemShelfGroups}
          onChooseGroupCover={chooseShelfGroupCover}
          onResetGroupCover={resetShelfGroupCover}
          onViewChange={setShelfView}
          onFiltersChange={setShelfFilters}
          onAppearanceChange={saveQuickAppearance}
          onOpenSettings={() => {
            setSettingsInitialTab('model')
            setSettingsOpen(true)
          }}
          onImport={() => void handleImportDialog()}
          onImportComicFolder={() => void handleImportComicFolder()}
          onComicImported={handleComicUrlImported}
          onImportComicUrl={() => setComicUrlImportOpen(true)}
          onBrowseOpds={() => setOpdsModalState({ open: true, mode: 'add', libraryId: null })}
          opdsLibraries={opdsLibraries}
          onOpenOpdsLibrary={(libraryId) => {
            setDiscoverFocusTarget({ targetId: `opds:${libraryId}`, nonce: Date.now() })
            setShelfView('discover')
          }}
          onEditOpdsLibrary={(libraryId) => {
            setDiscoverFocusTarget({ targetId: `opds:${libraryId}`, editOpdsLibraryId: libraryId, nonce: Date.now() })
            setShelfView('discover')
          }}
          discoverFocusTarget={discoverFocusTarget}
          pluginRevision={pluginRevision}
          onOpdsLibrariesChanged={setOpdsLibraries}
          onDeleteOpdsLibrary={handleDeleteOpdsLibrary}
          onComicDiscoverImported={handleOpdsLibraryImported}
          onOpenSample={() => void handleImportSample()}
          onOpen={(doc) => void openDoc(doc)}
          onNotice={showToast}
          onCoverChange={(docId, coverId) => {
            updateSiteCover(docId, coverId)
            setDocs((previous) => previous.map((doc) => doc.id === docId ? { ...doc, coverId } : doc))
          }}
          onFavoriteChange={(docId, isFavorite) => {
            updateSiteFavorite(docId, isFavorite)
            setDocs((previous) => previous.map((doc) => doc.id === docId ? { ...doc, isFavorite } : doc))
            setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, isFavorite } : cur))
          }}
          onRename={async (docId, title, owner) => {
            const savedTitle = await window.api.renameDocument(docId, title, owner)
            if (owner === 'site') { updateSiteTitle(docId, savedTitle); return }
            setDocs((previous) => previous.map((doc) => doc.id === docId ? { ...doc, title: savedTitle } : doc))
            setActiveDoc((current) => current?.id === docId ? { ...current, title: savedTitle } : current)
          }}
          onDelete={async (id, owner) => {
            if (owner === 'site') {
              await deleteSite(id)
              setShelfGroups(await window.api.listShelfGroups())
            } else {
              await handleDeleteDoc(id)
            }
          }}
        />
      ) : (
        <div
          ref={workspaceBodyRef}
          className={`workspace-body ${resizingSide ? 'is-resizing' : ''}`}
          style={
            {
              '--left-drawer-width': `${effectiveDrawerWidths.leftWidth}px`,
              '--right-drawer-width': `${effectiveDrawerWidths.rightWidth}px`
            } as React.CSSProperties
          }
        >
          <LeftDrawer
            site={activeSite}
            siteFragment={tocJumpTarget?.headingId.startsWith('site-anchor-') ? tocJumpTarget.headingId.slice('site-anchor-'.length) : ''}
            onOpenPage={(docId, fragment) => {
              if (!fragment) setTocJumpTarget(null)
              void handleOpenLinkedDoc({ docId, headingTarget: fragment ? `site-anchor-${fragment}` : undefined })
            }}
            onOpenSiteSearchHit={handleOpenSiteSearchHit}
            open={leftOpen}
            docs={docs}
            activeDoc={activeDoc}
            onSelectDoc={(doc) => void openDoc(doc)}
            onImport={() => void handleImportDialog()}
            onDeleteDoc={(docId) => void handleDeleteDoc(docId)}
            onToggleFavorite={(docId, nextFavorite) => void handleToggleFavorite(docId, nextFavorite)}
          />

          {leftOpen && (
            <div
              className={`drawer-resizer ${resizingSide === 'left' ? 'is-active' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="调整左侧面板宽度"
              title="拖动调整宽度，双击恢复默认"
              onMouseDown={(e) => startDrawerResize('left', e)}
              onDoubleClick={resetLeftDrawerWidth}
            />
          )}

          <main ref={readerMainRef} data-docsite={activeDoc.siteId ? true : undefined} style={{ flex: 1, minWidth: 0, height: '100%', position: 'relative' }}>
            {!isComic && (
              <FindBar
                open={findOpen}
                focusNonce={findFocusNonce}
                query={findQuery}
                caseSensitive={findCaseSensitive}
                activeIndex={findActiveIndex}
                totalMatches={findTotalMatches}
                onQueryChange={(next) => {
                  setFindQuery(next)
                  setFindActiveIndex(0)
                  setFindNavNonce((n) => n + 1)
                }}
                onToggleCaseSensitive={() => {
                  setFindCaseSensitive((v) => !v)
                  setFindActiveIndex(0)
                  setFindNavNonce((n) => n + 1)
                }}
                onStep={handleStepFind}
                onClose={() => setFindOpen(false)}
              />
            )}
            {activeDoc.format === 'pdf' ? (
              <PdfReader
                key={activeDoc.id}
                zoomFocalPointRef={zoomFocalPointRef}
                docId={activeDoc.id}
                zoom={pdfZoom}
                fitWidth={effectiveSettings.pdfFitWidth}
                layoutMode={effectiveSettings.pdfLayoutMode}
                captureMode={captureMode}
                shortcutsDisabled={settingsOpen}
                initialScrollPos={activeDoc.lastScrollPos}
                initialPdfPage={activeDoc.lastPdfPage}
                initialReadingPercent={activeDoc.readingPercent}
                notes={notes}
                activeCapture={
                  selection?.kind === 'capture' && selection.anchor.kind === 'pdf'
                    ? selection.anchor
                    : null
                }
                jumpTarget={jumpTarget}
                pageJumpRequest={pdfPageJump}
                findState={findState}
                onFindMatchCount={(count) => {
                  setFindTotalMatches(count)
                  setFindActiveIndex((idx) => (count > 0 ? Math.min(idx, count - 1) : 0))
                }}
                onFitZoomChange={setPdfFitZoom}
                onParsed={(parsedToc, totalPages) => {
                  if (activeDocIdRef.current !== activeDoc.id) return
                  setPdfTotalPages(totalPages)
                  setToc(parsedToc)
                }}
                onCurrentPageChange={setPdfPage}
                onSelect={(payload) => {
                  setHoveredNote(null)
                  setSelection(payload)
                  if (payload.kind === 'capture') {
                    setCaptureMode(false)
                  }
                }}
                onNoteClick={(noteId) => {
                  setFocusedNoteId(noteId)
                  setRightTab('notes')
                  setRightOpen(true)
                }}
                onNoteHoverStart={handleNoteHoverStart}
                onNoteHoverEnd={handleNoteHoverEnd}
                onScrollSave={saveActivePosition}
              />
            ) : activeDoc.format === 'comic' ? (
              <ComicReader
                key={activeDoc.id}
                docId={activeDoc.id}
                initialPage={activeDoc.lastPdfPage}
                initialScrollPos={activeDoc.lastScrollPos}
                notes={notes}
                captureMode={captureMode}
                prefsNonce={comicPrefsNonce}
                prefs={comicPrefs}
                externalManifest={comicManifest}
                actionsRef={comicActionsRef}
                onNotice={showToast}
                onPrefsInit={(resolved) => {
                  if (activeDocIdRef.current !== activeDoc.id) return
                  setComicPrefs(resolved)
                }}
                onManifestLoaded={(manifest) => {
                  if (activeDocIdRef.current !== activeDoc.id) return
                  setComicManifest(manifest)
                  if (manifest.sourceKind === 'site') {
                    probedComicIdsRef.current.add(activeDoc.id)
                    setRemoteComicIds((prev) => {
                      if (prev.has(activeDoc.id)) return prev
                      const next = new Set(prev)
                      next.add(activeDoc.id)
                      return next
                    })
                  }
                }}
                onPageRemap={(pageRemap) => {
                  if (activeDocIdRef.current !== activeDoc.id || Object.keys(pageRemap).length === 0) {
                    return
                  }
                  void window.api
                    .listNotes(activeDoc.id)
                    .then((fresh) => {
                      if (activeDocIdRef.current === activeDoc.id) setNotes(fresh)
                    })
                    .catch(() => undefined)
                }}
                onChapterLoadingChange={(chId) => {
                  if (activeDocIdRef.current !== activeDoc.id) return
                  setComicLoadingChapterId(chId)
                }}
                onPageChange={(page, totalPages) => {
                  if (activeDocIdRef.current !== activeDoc.id) return
                  setComicPage(page)
                  setComicTotalPages(totalPages)
                }}
                onSaveScroll={saveActivePosition}
                onCancelCapture={() => setCaptureMode(false)}
                onSelection={(payload) => {
                  setHoveredNote(null)
                  setSelection(payload)
                  if (payload.kind === 'capture') {
                    setCaptureMode(false)
                  }
                }}
                onHoverNote={(note, rect) => handleNoteHoverStart(note.id, rect)}
                onLeaveNote={handleNoteHoverEnd}
                jumpTarget={
                  jumpTarget && jumpTarget.anchor.kind === 'comic' && jumpTarget.noteId
                    ? {
                        noteId: jumpTarget.noteId,
                        anchor: jumpTarget.anchor,
                        nonce: jumpTarget.nonce
                      }
                    : null
                }
                pageJumpRequest={comicPageJump}
                onToggleChrome={
                  isFullscreen ? () => setTopbarRevealed((revealed) => !revealed) : undefined
                }
              />
            ) : (
              <FlowReader
                key={activeDoc.id}
                zoomFocalPointRef={zoomFocalPointRef}
                docId={activeDoc.id}
                format={activeDoc.format}
                zoom={flowZoom}
                paperWidth={effectiveSettings.paperWidth}
                paperMarginX={effectiveSettings.paperMarginX}
                fontSize={effectiveSettings.fontSize}
                readerFontFamily={readerStack}
                layoutMode={effectiveSettings.flowLayoutMode}
                encoding={docEncoding}
                markdownHooks={pluginSnapshot.markdownHooks}
                captureMode={captureMode}
                shortcutsDisabled={settingsOpen}
                activeCaptureBox={
                  selection?.kind === 'capture' ? (selection.flowCaptureBox ?? null) : null
                }
                initialScrollPos={activeDoc.lastScrollPos}
                initialReadingPercent={activeDoc.readingPercent}
                notes={notes}
                jumpTarget={jumpTarget}
                tocJumpTarget={tocJumpTarget}
                evidenceJumpTarget={evidenceJumpTarget}
                onEvidenceJumpResult={handleEvidenceJumpResult}
                onCurrentChunkChange={setActiveChunkIndex}
                siteNeighbors={activeDoc.siteId ? siteNeighbors : null}
                onOpenSitePage={(docId) => {
                  setTocJumpTarget(null)
                  void handleOpenLinkedDoc({ docId })
                }}
                findState={findState}
                onFindMatchCount={(count) => {
                  setFindTotalMatches(count)
                  setFindActiveIndex((idx) => (count > 0 ? Math.min(idx, count - 1) : 0))
                }}
                onEncodingDetected={setDetectedEncoding}
                onOpenLinkedDoc={(req) => void handleOpenLinkedDoc(req)}
                onParsed={(parsedToc, parsedChunks) =>
                  handleParsed(activeDoc.id, parsedToc, parsedChunks, !activeDoc.siteId)
                }
                onSelect={(payload) => {
                  setHoveredNote(null)
                  setSelection(payload)
                  if (payload.kind === 'capture') {
                    setCaptureMode(false)
                  }
                }}
                onNoteClick={(noteId) => {
                  setFocusedNoteId(noteId)
                  setRightTab('notes')
                  setRightOpen(true)
                }}
                onNoteHoverStart={handleNoteHoverStart}
                onNoteHoverEnd={handleNoteHoverEnd}
                onScrollSave={saveActivePosition}
              />
            )}
          </main>

          {rightOpen && !workspaceLayout.rightFloating && (
            <div
              className={`drawer-resizer ${resizingSide === 'right' ? 'is-active' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="调整右侧面板宽度"
              title="拖动调整宽度，双击恢复默认"
              onMouseDown={(e) => startDrawerResize('right', e)}
              onDoubleClick={resetRightDrawerWidth}
            />
          )}

          <RightDrawer
            key={activeDoc.siteId ? `site:${activeDoc.siteId}` : activeDoc.id}
            open={rightOpen}
            activeTab={rightTab}
            onTabChange={setRightTab}
            activeDoc={activeDoc}
            activeSite={activeSite}
            currentPdfPage={
              activeDoc.format === 'pdf'
                ? pdfPage
                : activeDoc.format === 'comic'
                  ? comicPage
                  : undefined
            }
            currentChunkIndex={
              activeDoc.format !== 'pdf' && activeDoc.format !== 'comic'
                ? activeChunkIndex
                : undefined
            }
            onJumpToPage={(page) => {
              if (activeDoc.format === 'comic') {
                setComicPageJump({ page, nonce: Date.now() })
              } else {
                setPdfPageJump({ page, nonce: Date.now() })
              }
            }}
            onJumpToEvidence={handleJumpToEvidence}
            onOpenDocById={(docId) => void openReadingHistoryDocument(docId)}
            activeProviderId={settings.activeProviderId}
            modelProviders={settings.modelProviders}
            onSwitchProvider={(providerId) => void handleSwitchProvider(providerId)}
            notes={notes}
            focusedNoteId={focusedNoteId}
            attachedContext={attachedTutorContext}
            onClearAttachedContext={() => setAttachedTutorContext(null)}
            onSaveNote={handleSaveNote}
            onUpdateNote={handleUpdateNote}
            onDeleteNote={handleDeleteNote}
            onJumpToNote={(note) => {
              if (!note.anchor) return
              setFocusedNoteId(note.id)
              setJumpTarget({ anchor: note.anchor, noteId: note.id, nonce: Date.now() })
            }}
            onExportNotes={handleExportNotes}
            dock={
              <ReaderDock
                open={rightOpen}
                readingRevision={readingRevision}
                share={workspaceLayout.readerDockShare}
                onShareChange={saveReaderDockShare}
                onOpenDocument={openReadingHistoryDocument}
                outline={
                  <ReaderOutline
                    key={activeDoc.id}
                    activeDoc={activeDoc}
                    toc={activeDoc.format === 'comic' ? comicTocItems : toc}
                    chunks={chunks}
                    customPrompts={settings.customPrompts}
                    unloadedItemIds={activeDoc.format === 'comic' ? comicUnloadedTocIds : undefined}
                    loadingItemId={
                      activeDoc.format === 'comic' && comicLoadingChapterId
                        ? `comic-chapter-${comicLoadingChapterId}`
                        : null
                    }
                    onJump={(item) => {
                      if (activeDoc.format === 'pdf' && item.pageNumber) {
                        setPdfPageJump({ page: item.pageNumber, nonce: Date.now() })
                      } else if (activeDoc.format === 'comic') {
                        const chapterId = item.id.startsWith('comic-chapter-')
                          ? item.id.slice('comic-chapter-'.length)
                          : undefined
                        if (chapterId) {
                          setComicPageJump({ chapterId, page: item.pageNumber, nonce: Date.now() })
                        } else if (item.pageNumber) {
                          setComicPageJump({ page: item.pageNumber, nonce: Date.now() })
                        }
                      } else {
                        setTocJumpTarget({ headingId: item.id, nonce: Date.now() })
                      }
                    }}
                    onOutlineSaved={(docId, outlineMd) => {
                      setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, outlineMd } : d)))
                      setActiveDoc((prev) => (prev?.id === docId ? { ...prev, outlineMd } : prev))
                    }}
                  />
                }
              />
            }
            isFloating={workspaceLayout.rightFloating}
            floatingRect={effectiveFloatingRect}
            workspaceBounds={workspaceBounds}
            onToggleFloating={handleToggleRightFloating}
            onFloatingRectChange={handleFloatingRectChange}
            onResetFloating={handleResetFloating}
            onCloseDrawer={() => setRightOpen(false)}
            pluginPanels={pluginSnapshot.drawerPanels}
            pluginNoteExporters={pluginSnapshot.noteExporters}
            pluginCommands={pluginSnapshot.commands}
            onShowToast={showToast}
          />
        </div>
      )}

      {activeDoc && selection && (
        <SelectionPopover
          docId={activeDoc.id}
          docTitle={activeDoc.title}
          docFormat={activeDoc.format}
          siteId={activeDoc.siteId ?? null}
          outlineMd={activeDoc.outlineMd}
          onJumpToEvidence={handleJumpToEvidence}
          customPrompts={settings.customPrompts}
          defaultMarkStyle={effectiveSettings.defaultMarkStyle}
          selection={selection}
          pluginActions={pluginSnapshot.popoverActions}
          onClose={() => setSelection(null)}
          onSaveNote={handleSaveNote}
          onMoveToSidebar={(ctx) => {
            setAttachedTutorContext(ctx)
            setRightTab('tutor')
            setRightOpen(true)
          }}
        />
      )}

      {activeDoc && !selection && hoveredNote && (() => {
        const matchedNote = notes.find((n) => n.id === hoveredNote.noteId)
        if (!matchedNote) return null
        return (
          <NoteHoverCard
            note={matchedNote}
            anchorRect={hoveredNote.rect}
            onMouseEnter={cancelHoverClose}
            onMouseLeave={handleNoteHoverEnd}
            onUpdateNote={handleUpdateNote}
            onDeleteNote={handleDeleteNote}
            onOpenInSidebar={(noteId) => {
              setFocusedNoteId(noteId)
              setRightTab('notes')
              setRightOpen(true)
              setHoveredNote(null)
            }}
            onClose={() => setHoveredNote(null)}
          />
        )
      })()}

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        initialTab={settingsInitialTab}
        initialUpdateResult={updateCheckResult}
        pluginErrors={pluginSnapshot.errors}
        pluginSettingsPanels={pluginSnapshot.settingsPanels}
        activeDoc={activeDoc}
        notes={notes}
        onClose={closeSettings}
        onSave={handleSaveSettings}
        onPreviewChange={setPreviewAppearance}
        onPluginsChanged={async () => {
          await reloadPlugins(settings.pluginSafeMode)
          setPluginRevision((n) => n + 1)
        }}
        onUpdateResultChange={setUpdateCheckResult}
      />

      <ComicUrlImportModal
        open={comicUrlImportOpen}
        onClose={() => setComicUrlImportOpen(false)}
        onImported={handleComicUrlImported}
        onNotice={showToast}
      />
      <OpdsBrowserModal
        open={opdsBrowserOpen}
        initialLibraryId={opdsModalState.libraryId}
        initialMode={opdsModalState.mode}
        onLibrariesChanged={setOpdsLibraries}
        onClose={closeOpdsBrowser}
        onImported={handleOpdsLibraryImported}
        onOpenDoc={(doc) => {
          closeOpdsBrowser()
          void openDoc(doc)
        }}
        onManageCache={(doc) => {
          closeOpdsBrowser()
          setComicCacheModalDoc({ id: doc.id, title: doc.title })
        }}
      />

      {comicCacheModalDoc && (
        <ComicCacheSyncModal
          open={Boolean(comicCacheModalDoc)}
          docId={comicCacheModalDoc.id}
          docTitle={comicCacheModalDoc.title}
          initialManifest={activeDoc?.id === comicCacheModalDoc.id ? comicManifest : null}
          onClose={() => setComicCacheModalDoc(null)}
          onManifestUpdated={handleComicManifestUpdated}
          onNotice={showToast}
        />
      )}

      {isDraggingFiles && (
        <div className="drop-overlay">
          <strong style={{ fontSize: 'var(--ui-text-18)', color: 'var(--accent)' }}>
            {activeDoc ? '松开鼠标以打开文档' : '松开鼠标以添加到书架'}
          </strong>
        </div>
      )}

      {toast && <div className="toast-banner" role="status">{toast}</div>}
    </div>
  )
}
