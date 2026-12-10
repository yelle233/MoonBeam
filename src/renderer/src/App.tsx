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
  DocChunk,
  DocChunkInput,
  DocSite,
  DocumentAnchor,
  DocumentEvidence,
  DocumentRecord,
  SiteNeighbors,
  HighlightColor,
  ImportResult,
  NoteMarkStyle,
  NoteRecord,
  ReadingPosition,
  TocItem,
  UpdateCheckResult
} from '../../shared/types'
import type { AppearanceSettings } from './components/AppearanceControls'
import { Bookshelf } from './components/Bookshelf'
import type { BookshelfView } from './components/Bookshelf'
import { DEFAULT_BOOKSHELF_FILTERS } from './components/BookshelfControls'
import type { BookshelfFilters, ShelfLinkImport } from './components/BookshelfControls'
import { FindBar } from './components/FindBar'
import { FlowReader } from './components/FlowReader'
import type { ZoomFocalPoint } from './engine/zoomAnchor'
import { LeftDrawer } from './components/LeftDrawer'
import type { SiteSearchHit } from './components/SiteNavigation'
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
  visionProviderId: '',
  visionModel: '',
  autoCheckUpdates: true,
  ignoredUpdateVersion: '',
  lastUpdateCheckAt: 0,
  pluginSafeMode: false,
  pluginRegistryUrl:
    'https://raw.githubusercontent.com/yelle233/MoonBeam/main/docs/plugins/registry.json'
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
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [shelfView, setShelfView] = useState<BookshelfView>('all')
  const [shelfSidebarExpanded, setShelfSidebarExpanded] = useState(false)
  const [shelfFilters, setShelfFilters] = useState<BookshelfFilters>(DEFAULT_BOOKSHELF_FILTERS)
  const [sites, setSites] = useState<DocSite[]>([])
  const [siteImport, setSiteImport] = useState<ShelfLinkImport | null>(null)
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

  // Zoom & Capture Controls (PDF + Flow documents)
  const [pdfPage, setPdfPage] = useState(1)
  const [pdfTotalPages, setPdfTotalPages] = useState(0)
  const [pdfZoom, setPdfZoom] = useState(1.2)
  const [pdfFitZoom, setPdfFitZoom] = useState<number | null>(null)
  const [flowZoom, setFlowZoom] = useState(1.0)
  const [captureMode, setCaptureMode] = useState(false)
  const [pdfPageJump, setPdfPageJump] = useState<{ page: number; nonce: number } | null>(null)

  const [jumpTarget, setJumpTarget] = useState<{
    anchor: DocumentAnchor
    noteId?: string
    nonce: number
  } | null>(null)
  const [tocJumpTarget, setTocJumpTarget] = useState<{ headingId: string; nonce: number } | null>(
    null
  )
  const [activeChunkIndex, setActiveChunkIndex] = useState<number | undefined>(undefined)
  const [siteNeighbors, setSiteNeighbors] = useState<SiteNeighbors | null>(null)
  const [evidenceJumpTarget, setEvidenceJumpTarget] = useState<{
    docId: string
    evidence: DocumentEvidence
    nonce: number
  } | null>(null)
  const evidenceNonceRef = useRef(0)
  const pendingEvidenceJumpRef = useRef<{
    docId: string
    evidence: DocumentEvidence
    nonce: number
    resolve: (result: { ok: boolean; reason?: 'removed' | 'changed' }) => void
  } | null>(null)
  const activeEvidenceResolveRef = useRef<{
    nonce: number
    resolve: (result: { ok: boolean; reason?: 'removed' | 'changed' }) => void
  } | null>(null)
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
    setJumpTarget(null)
    setTocJumpTarget(null)
    setActiveChunkIndex(undefined)
    setEvidenceJumpTarget(null)
    if (activeEvidenceResolveRef.current) {
      activeEvidenceResolveRef.current.resolve({ ok: false, reason: 'changed' })
      activeEvidenceResolveRef.current = null
    }
    setCaptureMode(false)
    setFindOpen(false)
    setFindActiveIndex(0)
    setFindTotalMatches(0)
    setDetectedEncoding(undefined)
  }, [])

  const openDoc = useCallback(
    async (doc: DocumentRecord) => {
      if (activeDocIdRef.current === doc.id) return
      if (pendingEvidenceJumpRef.current && pendingEvidenceJumpRef.current.docId !== doc.id) {
        pendingEvidenceJumpRef.current.resolve({ ok: false, reason: 'changed' })
        pendingEvidenceJumpRef.current = null
      }
      const navigation = ++navigationRef.current
      activeDocIdRef.current = doc.id
      resetReader()
      setDocEncoding(getStoredDocEncoding(doc.id))
      const freshDoc = docsRef.current.find((d) => d.id === doc.id) ?? doc
      const openedAt = Date.now()
      const openedDoc: DocumentRecord = { ...freshDoc, lastOpenedAt: openedAt }
      setActiveDoc(openedDoc)
      if (doc.siteId && !doc.sourceRemoved) setSites(prev => prev.map(s => s.id === doc.siteId ? { ...s, openPageId: doc.id, openPageTitle: doc.title, lastOpenedAt: openedAt } : s))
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
    [resetReader, showToast]
  )

  const returnToBookshelf = useCallback(() => {
    navigationRef.current += 1
    activeDocIdRef.current = null
    if (pendingEvidenceJumpRef.current) {
      pendingEvidenceJumpRef.current.resolve({ ok: false, reason: 'changed' })
      pendingEvidenceJumpRef.current = null
    }
    resetReader()
    setTopbarRevealed(false)
    setActiveDoc(null)
    if (activeDoc?.siteId) void window.api.listDocSites().then(setSites).catch(() => showToast('无法刷新文档站进度'))
    requestAnimationFrame(() => document.getElementById('bookshelf-title')?.focus())
  }, [activeDoc?.siteId, resetReader, showToast])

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
    const [list, sites] = await Promise.all([window.api.listDocuments(), window.api.listDocSites()])
    setDocs(list)
    setSites(sites)
    return list
  }, [])

  const [syncingSites, setSyncingSites] = useState<Set<string>>(() => new Set())
  const [cachingSites, setCachingSites] = useState<Set<string>>(() => new Set())
  const cacheSiteAssets = useCallback(async (site: DocSite) => {
    try {
      if (cachingSites.has(site.id)) {
        await window.api.cancelSiteAssetCache(site.id)
        return
      }
      setCachingSites(prev => new Set(prev).add(site.id))
      try {
        const res = await window.api.cacheSiteAssets(site.id)
        setSites(prev => prev.map(s => s.id === res.site.id ? res.site : s))
        if (res.cancelled) showToast(`已暂停缓存《${site.title}》，已离线保存 ${res.cached} 张图片`)
        else if (res.failed > 0) showToast(`《${site.title}》已离线缓存 ${res.cached} 张图片（${res.failed} 张远端图片不可用）`)
        else showToast(`《${site.title}》全部图片已离线缓存`)
      } finally {
        setCachingSites(prev => { const next = new Set(prev); next.delete(site.id); return next })
      }
    } catch (err) { showToast(String(err)) }
  }, [cachingSites, showToast])

  const syncSite = async (site: DocSite) => {
    try {
      if (syncingSites.has(site.id)) { await window.api.cancelSiteSync(site.id); return }
      setSyncingSites(prev => new Set(prev).add(site.id))
      try {
        const updated = await window.api.resyncSite(site.id)
        showToast(updated.revision === site.revision ? '站点已是最新版本' : '站点同步完成')
      } finally { setSyncingSites(prev => { const next = new Set(prev); next.delete(site.id); return next }) }
    } catch (err) { showToast(String(err)) }
  }

  const importSiteUrl = async (url: string) => {
    const id = crypto.randomUUID()
    setSiteImport({ id, url, cancelling: false, activity: { phase: 'queued' } })
    try {
      const site = await window.api.importSiteUrl(url, id, activity =>
        setSiteImport(current => current?.id === id && !current.cancelling ? { ...current, activity } : current))
      if (!site) {
        setSites(await window.api.listDocSites())
        showToast('已取消添加')
        return false
      }
      setSites(prev => prev.some(s => s.id === site.id) ? prev.map(s => s.id === site.id ? site : s) : [site, ...prev])
      showToast(`文档站《${site.title}》已导入`)
      return true
    } finally {
      setSiteImport(null)
    }
  }

  const cancelSiteImport = async () => {
    if (!siteImport || siteImport.cancelling) return
    const { id } = siteImport
    setSiteImport(current => current?.id === id ? { ...current, cancelling: true } : current)
    try { await window.api.cancelSiteImport(id) }
    catch (error) {
      setSiteImport(current => current?.id === id ? { ...current, cancelling: false } : current)
      showToast(String(error))
    }
  }

  const reloadPlugins = useCallback(
    async (_safeModeFlag?: boolean) => {
      if (!pluginRuntimeRef.current) {
        pluginRuntimeRef.current = new PluginRuntimeManager()
      }
      const snapshot = await pluginRuntimeRef.current.reload({
        safeMode: false,
        showToast
      })
      setPluginSnapshot(snapshot)
    },
    [showToast]
  )

  useEffect(() => {
    void reloadPlugins(false)
  }, [reloadPlugins])

  useEffect(() => {
    return () => {
      pluginRuntimeRef.current?.unloadAll()
    }
  }, [])

  const handleImported = useCallback(async (result: ImportResult, fromReader: number | null) => {
    if (result.siteCount || result.imported.length > 0) {
      await refreshLibrary()
      if (fromReader === navigationRef.current && result.imported[0]) void openDoc(result.imported[0])
      showToast(
        result.siteCount ? `已导入 ${result.siteCount} 个文档站` : result.imported.length === 1
          ? `已导入《${result.imported[0].title}》`
          : `已导入 ${result.imported.length} 份文档`
      )
    } else if (result.skipped.length > 0) {
      showToast(result.skipped[0].reason)
    }
  }, [openDoc, refreshLibrary, showToast])

  const handleImportDialog = useCallback(async (source: 'file' | 'folder' = 'file') => {
    const fromReader = activeDocIdRef.current ? navigationRef.current : null
    try {
      const result = source === 'folder' ? await window.api.openFolderDialog() : await window.api.openFileDialog()
      await handleImported(result, fromReader)
    } catch {
      showToast('无法导入文档')
    }
  }, [handleImported, showToast])

  // Initial boot
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [loadedSettings, list, maximized, sites] = await Promise.all([
          window.api.getSettings(),
          window.api.listDocuments(),
          window.api.isWindowMaximized(),
          window.api.listDocSites()
        ])
        if (cancelled) return
        setSites(sites)
        setSettings(loadedSettings)
        setDocs(list)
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

    const unsubSite = window.api.onSiteProgress(site => {
      setSites(previous => [...previous.filter(s => s.id !== site.id), site])
    })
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
      unsubSite()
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
      const pendingEv = pendingEvidenceJumpRef.current
      if (pendingEv && pendingEv.docId === docId) {
        pendingEvidenceJumpRef.current = null
        activeEvidenceResolveRef.current = { nonce: pendingEv.nonce, resolve: pendingEv.resolve }
        setEvidenceJumpTarget({ docId: pendingEv.docId, evidence: pendingEv.evidence, nonce: pendingEv.nonce })
      }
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
      showToast('已保存到笔记')
    },
    [activeDoc, effectiveSettings.defaultMarkStyle, showToast]
  )

  const handleEvidenceJumpResult = useCallback(
    (nonce: number, result: { ok: boolean; reason?: 'removed' | 'changed' }) => {
      if (activeEvidenceResolveRef.current?.nonce === nonce) {
        activeEvidenceResolveRef.current.resolve(result)
        activeEvidenceResolveRef.current = null
      }
    },
    []
  )

  const handleJumpToEvidence = useCallback(
    async (ev: DocumentEvidence): Promise<{ ok: boolean; reason?: 'removed' | 'changed' }> => {
      if (ev.pageNumber != null && !ev.docId) {
        setPdfPageJump({ page: ev.pageNumber, nonce: Date.now() })
        return { ok: true }
      }
      if (!ev.docId) return { ok: false, reason: 'removed' }

      if (pendingEvidenceJumpRef.current) {
        pendingEvidenceJumpRef.current.resolve({ ok: false, reason: 'changed' })
        pendingEvidenceJumpRef.current = null
      }
      if (activeEvidenceResolveRef.current) {
        activeEvidenceResolveRef.current.resolve({ ok: false, reason: 'changed' })
        activeEvidenceResolveRef.current = null
      }

      const targetDoc =
        (await window.api.getDocument(ev.docId)) ??
        (activeDocIdRef.current === ev.docId ? activeDoc : null)
      if (!targetDoc || targetDoc.sourceRemoved || !targetDoc.filePath) {
        return { ok: false, reason: 'removed' }
      }

      if (targetDoc.format === 'pdf') {
        if (targetDoc.id !== activeDocIdRef.current) await openDoc(targetDoc)
        if (ev.pageNumber != null) setPdfPageJump({ page: ev.pageNumber, nonce: Date.now() })
        return { ok: true }
      }

      const nonce = ++evidenceNonceRef.current
      return new Promise((resolve) => {
        if (targetDoc.id === activeDocIdRef.current) {
          activeEvidenceResolveRef.current = { nonce, resolve }
          setEvidenceJumpTarget({ docId: targetDoc.id, evidence: ev, nonce })
          return
        }
        pendingEvidenceJumpRef.current = { docId: targetDoc.id, evidence: ev, nonce, resolve }
        void openDoc(targetDoc)
          .then(() => {
            if (
              pendingEvidenceJumpRef.current?.nonce === nonce &&
              activeDocIdRef.current !== targetDoc.id
            ) {
              pendingEvidenceJumpRef.current = null
              resolve({ ok: false, reason: 'changed' })
            }
          })
          .catch(() => {
            if (pendingEvidenceJumpRef.current?.nonce === nonce) {
              pendingEvidenceJumpRef.current = null
              resolve({ ok: false, reason: 'changed' })
            }
          })
      })
    },
    [activeDoc, openDoc]
  )

  const handleOpenSiteSearchHit = useCallback(
    (hit: SiteSearchHit) => {
      void handleJumpToEvidence({
        index: 0,
        docId: hit.docId,
        docTitle: hit.docTitle,
        chunkIndex: hit.chunkIndex,
        pageNumber: hit.pageNumber,
        headingPath: hit.headingPath,
        label: hit.headingPath ? `${hit.docTitle} · ${hit.headingPath}` : hit.docTitle,
        excerpt: hit.content.slice(0, 180)
      })
    },
    [handleJumpToEvidence]
  )

  const handleUpdateNote = useCallback(
    async (
      id: string,
      patch: { contentMd?: string; highlightColor?: HighlightColor; markStyle?: NoteMarkStyle }
    ) => {
      const updated = await window.api.updateNote({ id, ...patch })
      setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)))
    },
    []
  )

  const handleDeleteNote = useCallback(async (id: string) => {
    await window.api.deleteNote(id)
    setNotes((prev) => prev.filter((n) => n.id !== id))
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

  // Ctrl + Mouse Wheel zoom in reading viewport (#11)
  useEffect(() => {
    const el = readerMainRef.current
    if (!el || !activeDoc || settingsOpen) return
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

  // Global keyboard shortcuts (disabled while Settings modal is open except Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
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
      } else if (activeDoc && mod && key === 'f') {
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
  }, [activeDoc, captureMode, closeSettings, findOpen, handleImportDialog, hoveredNote, isMac, selection, settingsOpen])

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

  const activeSite = activeDoc?.siteId ? sites.find(s => s.id === activeDoc.siteId) : undefined

  useEffect(() => {
    if (!activeDoc?.siteId) {
      setSiteNeighbors(null)
      return
    }
    let active = true
    void window.api.getSiteNeighbors(activeDoc.id).then(
      (value) => { if (active) setSiteNeighbors(value) },
      () => { if (active) setSiteNeighbors(null) }
    )
    return () => { active = false }
  }, [activeDoc?.id, activeDoc?.siteId, activeSite?.readyCount, activeSite?.revision])
  const isPdf = activeDoc?.format === 'pdf'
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
            if (activeSite) {
              const next = !activeSite.isFavorite
              void window.api.setDocumentFavorite(activeSite.id, next, 'site').then(() => {
                setSites(prev => prev.map(s => s.id === activeSite.id ? { ...s, isFavorite: next } : s))
                showToast(next ? '文档站已添加到收藏' : '已取消收藏')
              }).catch(() => showToast('无法更新收藏'))
            } else if (activeDoc) void handleToggleFavorite(activeDoc.id)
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
          siteImport={siteImport}
          onImportUrl={importSiteUrl}
          onCancelImport={cancelSiteImport}
          onImportFolder={() => void handleImportDialog('folder')}
          loading={libraryLoading}
          view={shelfView}
          sidebarExpanded={shelfSidebarExpanded}
          filters={shelfFilters}
          appearanceSettings={effectiveSettings}
          readingRevision={readingRevision}
          onOpenReadingHistoryDocument={openReadingHistoryDocument}
          onViewChange={setShelfView}
          onFiltersChange={setShelfFilters}
          onAppearanceChange={saveQuickAppearance}
          onOpenSettings={() => {
            setSettingsInitialTab('model')
            setSettingsOpen(true)
          }}
          onImport={() => void handleImportDialog()}
          onOpenSample={() => void handleImportSample()}
          onOpen={(doc) => void openDoc(doc)}
          onNotice={showToast}
          onCoverChange={(docId, coverId) => {
            setSites(prev => prev.map(s => s.id === docId ? { ...s, coverId } : s))
            setDocs((previous) => previous.map((doc) => doc.id === docId ? { ...doc, coverId } : doc))
          }}
          onFavoriteChange={(docId, isFavorite) => {
            setSites(prev => prev.map(s => s.id === docId ? { ...s, isFavorite } : s))
            setDocs((previous) => previous.map((doc) => doc.id === docId ? { ...doc, isFavorite } : doc))
            setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, isFavorite } : cur))
          }}
          onRename={async (docId, title, owner) => {
            const savedTitle = await window.api.renameDocument(docId, title, owner)
            if (owner === 'site') { setSites(prev => prev.map(s => s.id === docId ? { ...s, title: savedTitle } : s)); return }
            setDocs((previous) => previous.map((doc) => doc.id === docId ? { ...doc, title: savedTitle } : doc))
            setActiveDoc((current) => current?.id === docId ? { ...current, title: savedTitle } : current)
          }}
          onDelete={async (id, owner) => {
            if (owner !== 'site') return handleDeleteDoc(id)
            await window.api.deleteSite(id)
            setSites(prev => prev.filter(s => s.id !== id))
            showToast('已删除文档站')
            requestAnimationFrame(() => document.getElementById('bookshelf-title')?.focus())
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
            currentPdfPage={activeDoc.format === 'pdf' ? pdfPage : undefined}
            currentChunkIndex={activeDoc.format !== 'pdf' ? activeChunkIndex : undefined}
            onJumpToPage={(page) => setPdfPageJump({ page, nonce: Date.now() })}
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
                    toc={toc}
                    chunks={chunks}
                    customPrompts={settings.customPrompts}
                    onJump={(item) => {
                      if (activeDoc.format === 'pdf' && item.pageNumber) {
                        setPdfPageJump({ page: item.pageNumber, nonce: Date.now() })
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
        onPluginsChanged={() => reloadPlugins(settings.pluginSafeMode)}
        onUpdateResultChange={setUpdateCheckResult}
      />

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
