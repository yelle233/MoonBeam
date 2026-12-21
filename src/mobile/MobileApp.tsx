import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Calendar, Compass, Settings } from 'lucide-react'
import {
  clampUiFontScale,
  computeAccentTokens,
  DEFAULT_APPEARANCE,
  getPaperPalette,
  getWindowBgColor,
  resolveFontStack
} from '../shared/appearance'
import { DEFAULT_PROMPTS } from '../shared/defaultPrompts'
import { BUILTIN_MODEL_PROVIDERS } from '../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  ChatMessage,
  ChatSession,
  ComicImportUrlResult,
  ComicManifest,
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  NoteMarkStyle,
  NoteRecord,
  OpdsLibraryRecord,
  ReadingPosition,
  DocSite,
  ShelfGroup,
  ShelfOwner,
  UpdateCheckResult
} from '../shared/types'
import { useDocSite } from '../renderer/src/hooks/useDocSite'
import { stripComicIpcErrorPrefix } from '../renderer/src/components/ComicOnlineModals'
import { PluginRuntimeManager } from '../renderer/src/engine/pluginRuntime'
import { MobileBookshelf } from './components/MobileBookshelf'
import { MobileCalendar } from './components/MobileCalendar'
import { MobileComicDiscoverView } from './components/MobileComicDiscoverView'
import { MobileComicCacheSyncSheet, MobileComicUrlImportSheet } from './components/MobileComicOnlineSheets'
import { MobileOpdsBrowserSheet, type OpdsBrowserMode } from './components/MobileOpdsBrowserSheet'
import { MobileReader } from './components/MobileReader'
import { MobileSettings } from './components/MobileSettings'
import {
  importMobileFont,
  listMobileFonts,
  registerMobileBackHandler,
  syncMobileSystemBars,
  type MobileFontInventory
} from './nativeBridge'

type HomeTab = 'shelf' | 'discover' | 'calendar' | 'settings'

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
  fontSize: 16.5,
  paperMarginX: 18,
  pdfFitWidth: true,
  customPrompts: { ...DEFAULT_PROMPTS },
  temperature: 0.35,
  maxTokens: null,
  closeBehavior: 'quit',
  pdfLayoutMode: 'scroll',
  flowLayoutMode: 'scroll',
  visionProviderId: '',
  visionModel: '',
  autoCheckUpdates: true,
  ignoredUpdateVersion: '',
  lastUpdateCheckAt: 0,
  pluginSafeMode: false,
  pluginRegistryUrl: 'https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json'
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

function pluginRuntimeRefInit(): PluginRuntimeManager {
  if (!(globalThis as { __mbMobilePluginRuntime?: PluginRuntimeManager }).__mbMobilePluginRuntime) {
    ;(globalThis as { __mbMobilePluginRuntime?: PluginRuntimeManager }).__mbMobilePluginRuntime =
      new PluginRuntimeManager()
  }
  return (globalThis as { __mbMobilePluginRuntime?: PluginRuntimeManager }).__mbMobilePluginRuntime!
}

// Site pages share one conversation per site; plain documents keep their own.
function chatTarget(doc: DocumentRecord): [string, ShelfOwner] {
  return doc.siteId ? [doc.siteId, 'site'] : [doc.id, 'document']
}

export const MobileApp: React.FC = () => {
  const [homeTab, setHomeTab] = useState<HomeTab>('shelf')
  const [discoverMounted, setDiscoverMounted] = useState(homeTab === 'discover')
  const homeContentRef = useRef<HTMLDivElement>(null)
  const discoverScrollTopRef = useRef(0)
  useEffect(() => {
    if (homeTab === 'discover') setDiscoverMounted(true)
  }, [homeTab])
  useLayoutEffect(() => {
    const el = homeContentRef.current
    if (!el) return
    el.scrollTop = homeTab === 'discover' ? discoverScrollTopRef.current : 0
  }, [homeTab])
  const [docs, setDocs] = useState<DocumentRecord[]>([])
  const [shelfGroups, setShelfGroups] = useState<ShelfGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null)
  const [notes, setNotes] = useState<NoteRecord[]>([])
  const [chatSessions, setChatSessions] = useState<ChatSession[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const activeSessionIdRef = useRef<string | null>(null)
  const setActiveSessionIdSynced = useCallback((id: string | null) => {
    activeSessionIdRef.current = id
    setActiveSessionId(id)
  }, [])
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [pluginSnapshot, setPluginSnapshot] = useState(() => pluginRuntimeRefInit().getSnapshot())
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [fontInventory, setFontInventory] = useState<MobileFontInventory>({
    fonts: [],
    defaultSerifUrl: null,
    defaultMonoUrl: null
  })
  const [toast, setToast] = useState<string | null>(null)
  const [updateCheckResult, setUpdateCheckResult] = useState<UpdateCheckResult | null>(null)
  const [updateNoticeNonce, setUpdateNoticeNonce] = useState(0)
  const [comicUrlImportOpen, setComicUrlImportOpen] = useState(false)
  const [discoverFocusTarget, setDiscoverFocusTarget] = useState<{ targetId: string; editOpdsLibraryId?: string; nonce: number } | null>(null)
  const [pluginRevision, setPluginRevision] = useState(0)
  const [opdsLibraries, setOpdsLibraries] = useState<OpdsLibraryRecord[]>([])
  const [opdsModalState, setOpdsModalState] = useState<{ open: boolean; mode: OpdsBrowserMode; libraryId: string | null }>({
    open: false,
    mode: 'browse',
    libraryId: null
  })
  const opdsBrowserOpen = opdsModalState.open
  const closeOpdsBrowser = useCallback(() => setOpdsModalState((prev) => ({ ...prev, open: false })), [])
  const [comicCacheSheetDoc, setComicCacheSheetDoc] = useState<{ id: string; title: string } | null>(null)
  const [activeComicManifest, setActiveComicManifest] = useState<ComicManifest | null>(null)
  const [remoteComicIds, setRemoteComicIds] = useState<Set<string>>(() => new Set())
  const [remoteComicNewCounts, setRemoteComicNewCounts] = useState<Record<string, number>>({})
  const [syncingComics, setSyncingComics] = useState<Set<string>>(() => new Set())
  const probedComicIdsRef = useRef<Set<string>>(new Set())
  const syncingComicsRef = useRef<Set<string>>(new Set())
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const toastTimerRef = useRef<number | null>(null)
  const navEpochRef = useRef(0)
  const sessionEpochRef = useRef(0)
  const appearanceQueueRef = useRef<{
    pending: Partial<AppSettingsUpdate> | null
    saving: Promise<void> | null
  }>({ pending: null, saving: null })
  const pluginRuntimeRef = useRef<PluginRuntimeManager | null>(null)
  if (!pluginRuntimeRef.current) {
    pluginRuntimeRef.current = pluginRuntimeRefInit()
  }

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600)
  }, [])

  const reloadPlugins = useCallback(
    async (safeMode: boolean) => {
      const runtime = pluginRuntimeRef.current
      if (!runtime) return
      try {
        const snap = await runtime.reload({ safeMode, showToast })
        setPluginSnapshot(snap)
        const errCount = Object.keys(snap.errors).length
        if (errCount > 0 && !safeMode) {
          showToast(`${errCount} 个插件加载失败，可在插件管理中查看`)
        }
      } catch {
        // plugin reload must never break the app shell
      }
    },
    [showToast]
  )

  useEffect(() => {
    void reloadPlugins(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refreshFonts = useCallback(async () => {
    const inv = await listMobileFonts().catch(() => ({
      fonts: [],
      defaultSerifUrl: null,
      defaultMonoUrl: null
    }))
    setFontInventory(inv)
    return inv
  }, [])

  const handleImportFont = useCallback(async (): Promise<string | null> => {
    try {
      const added = await importMobileFont()
      if (!added) return null
      await refreshFonts()
      showToast(`已导入字体「${added.name}」`)
      return added.name
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入字体失败')
      return null
    }
  }, [refreshFonts, showToast])

  // Dynamically register real Android system/imported @font-face rules so WebView renders chosen fonts
  useEffect(() => {
    const rules: string[] = []
    const addedNames = new Set<string>()
    const addFace = (family: string, url: string | null): void => {
      if (!url || addedNames.has(family)) return
      addedNames.add(family)
      const safeFamily = family.replace(/["\\]/g, '')
      rules.push(
        `@font-face { font-family: "${safeFamily}"; src: url("${url}"); font-weight: 100 900; font-style: normal; font-display: swap; }`
      )
    }

    addFace('MoonBeamAndroidSerif', fontInventory.defaultSerifUrl)
    addFace('MoonBeamAndroidMono', fontInventory.defaultMonoUrl)

    const kaitiCandidate = fontInventory.fonts.find((f) => /wenkai|kaiti|kai|楷/i.test(f.name))
    if (kaitiCandidate) addFace('MoonBeamAndroidKaiti', kaitiCandidate.url)

    // Register every curated/imported font so pickers can render live previews.
    // Browsers lazy-fetch each font file only when it is actually rendered.
    for (const font of fontInventory.fonts) {
      addFace(font.name, font.url)
    }

    let styleEl = document.getElementById('mb-android-fonts') as HTMLStyleElement | null
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = 'mb-android-fonts'
      document.head.appendChild(styleEl)
    }
    const nextCss = rules.join('\n')
    if (styleEl.textContent !== nextCss) {
      styleEl.textContent = nextCss
    }
  }, [fontInventory])

  const resolveMobileFont = (value: string, role: 'reader' | 'ui', uiOverrideStack?: string): string => {
    const base = resolveFontStack(value, role, uiOverrideStack)
    if (value === 'serif' && fontInventory.defaultSerifUrl) {
      return `"MoonBeamAndroidSerif", ${base}`
    }
    if (value === 'kaiti' && fontInventory.fonts.some((f) => /wenkai|kaiti|kai|楷/i.test(f.name))) {
      return `"MoonBeamAndroidKaiti", ${base}`
    }
    return base
  }

  const uiStack = resolveMobileFont(settings.uiFontFamily, 'ui')
  const readerStack = resolveMobileFont(settings.readerFontFamily, 'reader', uiStack)
  const hasActiveDoc = Boolean(activeDoc)

  // Apply theme CSS variables & sync Android status/navigation bar colors
  useEffect(() => {
    const root = document.documentElement
    const theme = settings.theme
    root.setAttribute('data-theme', theme)
    const accent = computeAccentTokens(settings.accentColor, theme)
    const palette = getPaperPalette(theme, settings.paperBgPreset)

    root.style.setProperty('--reader-font-size', `${settings.fontSize}px`)
    root.style.setProperty('--ui-font-scale', String(clampUiFontScale(settings.uiFontScale) / 100))
    root.style.setProperty('--font-ui', uiStack)
    root.style.setProperty('--font-reader', readerStack)

    root.style.setProperty('--accent', accent.accent)
    root.style.setProperty('--accent-hover', accent.accentHover)
    root.style.setProperty('--accent-soft', accent.accentSoft)
    root.style.setProperty('--accent-text', accent.accentText)
    root.style.setProperty('--accent-ring', accent.accentRing)
    root.style.setProperty('--accent-marquee', accent.accentMarquee)
    root.style.setProperty('--accent-drop', accent.accentDrop)
    root.style.setProperty('--accent-flash', accent.accentFlash)

    root.style.setProperty('--bg-app', palette.bgApp)
    root.style.setProperty('--bg-paper', palette.bgPaper)
    root.style.setProperty('--bg-elevated', palette.bgElevated)
    root.style.setProperty('--bg-muted', palette.bgMuted)
    root.style.setProperty('--bg-hover', palette.bgHover)

    const barBg = hasActiveDoc ? palette.bgPaper : getWindowBgColor(theme, settings.paperBgPreset)
    syncMobileSystemBars(theme === 'dark', barBg)
  }, [settings, uiStack, readerStack, hasActiveDoc])

  // #69: silent background startup update check — never blocks rendering and
  // stays completely silent on network errors or when already up-to-date.
  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      window.api
        .checkForUpdates(false)
        .then((res) => {
          if (!cancelled && !res.skippedByCooldown && res.status !== 'error') {
            setUpdateCheckResult(res)
          }
        })
        .catch(() => undefined)
    }, 3000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])

  const availableUpdateVersion =
    updateCheckResult?.status === 'update-available' &&
    updateCheckResult.latestVersion &&
    updateCheckResult.latestVersion !== settings.ignoredUpdateVersion
      ? updateCheckResult.latestVersion
      : null

  const openUpdateNotice = useCallback(() => {
    setActiveDoc(null)
    setHomeTab('settings')
    setUpdateNoticeNonce((n) => n + 1)
  }, [])

  // Home tab back button handler
  const homeBackStateRef = useRef({ activeDoc, homeTab })
  homeBackStateRef.current = { activeDoc, homeTab }
  useEffect(() => {
    return registerMobileBackHandler(() => {
      const { activeDoc: curDoc, homeTab: curTab } = homeBackStateRef.current
      if (!curDoc && curTab !== 'shelf') {
        setHomeTab('shelf')
        return true
      }
      return false
    }, 0)
  }, [])

  const activeDocIdRef = useRef<string | null>(null)
  const activeDocRef = useRef<DocumentRecord | null>(null)
  const [pendingSiteFragment, setPendingSiteFragment] = useState<{ docId: string; fragment: string; nonce: number } | null>(null)
  const openDocRef = useRef<(doc: DocumentRecord) => Promise<void>>(async () => undefined)
  const [, setPdfPageJump] = useState<{ page: number; nonce: number } | null>(null)
  const {
    sites,
    activeSite,
    siteImport,
    syncingSites,
    cachingSites,
    activeChunkIndex,
    setActiveChunkIndex,
    siteNeighbors,
    evidenceJumpTarget,
    abortPendingEvidenceJump,
    flushPendingEvidenceJump,
    markSitePageOpened,
    setSites,
    cacheSiteAssets,
    syncSite,
    importSiteUrl,
    cancelSiteImport,
    deleteSite,
    updateSiteCover,
    updateSiteFavorite,
    updateSiteTitle,
    handleEvidenceJumpResult,
    handleJumpToEvidence,
    handleOpenSiteSearchHit
  } = useDocSite({ activeDoc, activeDocIdRef, openDocRef, setPdfPageJump, showToast })
  useEffect(() => {
    activeDocIdRef.current = activeDoc?.id ?? null
    activeDocRef.current = activeDoc
  }, [activeDoc])

  const refreshLibrary = useCallback(async () => {
    const [list, siteList, groups, libs] = await Promise.all([
      window.api.listDocuments(),
      window.api.listDocSites(),
      window.api.listShelfGroups(),
      window.api.listOpdsLibraries().catch(() => [] as OpdsLibraryRecord[])
    ])
    setDocs(list)
    setSites(siteList)
    setShelfGroups(groups)
    setOpdsLibraries(libs)
    return list
  }, [setSites])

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

  const handleCloseReader = useCallback(() => {
    navEpochRef.current += 1
    sessionEpochRef.current += 1
    setActiveDoc(null)
    setActiveComicManifest(null)
    setNotes([])
    setChatSessions([])
    setActiveSessionIdSynced(null)
    setChatMessages([])
    void refreshLibrary()
  }, [refreshLibrary, setActiveSessionIdSynced])

  const openDoc = useCallback(
    async (doc: DocumentRecord) => {
      const prevSiteId = activeDocRef.current?.siteId ?? null
      const sameSite = Boolean(prevSiteId && doc.siteId && prevSiteId === doc.siteId)
      const epoch = ++navEpochRef.current
      const openedAt = Date.now()
      const nextDoc = { ...doc, lastOpenedAt: openedAt }
      if (!sameSite) {
        setNotes([])
        setChatSessions([])
        setActiveSessionIdSynced(null)
        setChatMessages([])
      }
      abortPendingEvidenceJump(doc.id)
      setActiveComicManifest(null)
      setActiveDoc(nextDoc)
      setDocs((prev) => prev.map((d) => (d.id === doc.id ? { ...d, lastOpenedAt: openedAt } : d)))

      void window.api.markDocumentOpened(doc.id).catch(() => undefined)
      markSitePageOpened(doc, openedAt)
      if (sameSite) {
        // The site conversation and any live stream carry over, but notes belong to the page.
        setNotes([])
        try {
          const noteList = await window.api.listNotes(doc.id)
          if (epoch === navEpochRef.current) setNotes(noteList)
        } catch {
          if (epoch === navEpochRef.current) showToast('无法加载笔记')
        }
        flushPendingEvidenceJump(doc.id)
        return
      }
      try {
        const [target, owner] = chatTarget(doc)
        const [noteList, sessionList] = await Promise.all([
          window.api.listNotes(doc.id),
          window.api.listChatSessions(target, owner)
        ])
        if (epoch !== navEpochRef.current) return
        setNotes(noteList)

        setChatSessions(sessionList)
        const firstWritable = sessionList.find((s) => !s.archivedAt) ?? null
        setActiveSessionIdSynced(firstWritable?.id ?? null)
        if (firstWritable) {
          const msgs = await window.api.listChatMessages(firstWritable.id)
          if (epoch !== navEpochRef.current) return
          setChatMessages(msgs)
        } else {
          setChatMessages([])
        }
        flushPendingEvidenceJump(doc.id)
      } catch {
        if (epoch === navEpochRef.current) showToast('无法加载笔记与对话')
      }
    },
    [abortPendingEvidenceJump, flushPendingEvidenceJump, markSitePageOpened, setActiveSessionIdSynced, showToast]
  )

  // A link to a page that is not synced yet falls back to the original site URL in the browser.
  const handleSiteLinkMissing = useCallback(
    (siteUrl: string | null) => {
      if (siteUrl && /^https?:\/\//i.test(siteUrl)) {
        void window.api.openExternal(siteUrl)
        showToast('该页面尚未同步，已在浏览器中打开')
        return
      }
      showToast('该页面尚未同步到本地')
    },
    [showToast]
  )

  // Opens a page for an internal link. A same-page fragment only re-scrolls the open reader.
  const handleOpenSitePage = useCallback(
    async (docId: string, fragment?: string, siteUrl?: string) => {
      if (docId === activeDocRef.current?.id && fragment) {
        setPendingSiteFragment({ docId, fragment, nonce: Date.now() })
        return
      }
      const nextDoc = await window.api.getDocument(docId)
      if (!nextDoc) {
        handleSiteLinkMissing(siteUrl ?? null)
        return
      }
      if (fragment) setPendingSiteFragment({ docId, fragment, nonce: Date.now() })
      await openDoc(nextDoc)
    },
    [handleSiteLinkMissing, openDoc]
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const opdsPromise = window.api.listOpdsLibraries().catch(() => [] as OpdsLibraryRecord[])
        const [loadedSettings, list, siteList, groups] = await Promise.all([
          window.api.getSettings(),
          window.api.listDocuments(),
          window.api.listDocSites(),
          window.api.listShelfGroups()
        ])
        const libs = await opdsPromise
        void refreshFonts()
        if (cancelled) return
        setSettings(loadedSettings)
        setDocs(list)
        setSites(siteList)
        setShelfGroups(groups)
        setOpdsLibraries(libs)
      } catch {
        if (!cancelled) showToast('加载本地数据失败')
      } finally {
        if (!cancelled) {
          setLoading(false)
          void window.api.notifyRendererReady()
        }
      }
    })()

    const unsubOpen = window.api.onOpenDocumentFromOS((doc) => {
      void refreshLibrary()
      void openDoc(doc)
    })
    return () => {
      cancelled = true
      unsubOpen()
    }
  }, [openDoc, refreshLibrary, setSites, showToast])

  const handleImport = useCallback(async () => {
    try {
      const result = await window.api.openFileDialog()
      if (result.imported.length > 0) {
        await refreshLibrary()
        showToast(
          result.imported.length === 1
            ? `已导入《${result.imported[0].title}》`
            : `已导入 ${result.imported.length} 份文档`
        )
        void openDoc(result.imported[0])
      } else if (result.skipped.length > 0) {
        showToast(result.skipped[0].reason)
      }
    } catch {
      showToast('无法导入文档')
    }
  }, [openDoc, refreshLibrary, showToast])

  const handleImportComicFolder = useCallback(async () => {
    try {
      const result = await window.api.importComicFolder()
      if (result.imported.length > 0) {
        await refreshLibrary()
        showToast(
          result.imported.length === 1
            ? `已导入《${result.imported[0].title}》`
            : `已导入 ${result.imported.length} 份漫画`
        )
        void openDoc(result.imported[0])
      } else if (result.skipped.length > 0) {
        showToast(result.skipped[0].reason)
      }
    } catch {
      showToast('无法导入漫画文件夹')
    }
  }, [openDoc, refreshLibrary, showToast])

  const handleImportSample = useCallback(async () => {
    try {
      const doc = await window.api.importSampleDocument()
      await refreshLibrary()
      void openDoc(doc)
    } catch {
      showToast('无法打开示例文档')
    }
  }, [openDoc, refreshLibrary, showToast])

  // Probe comic manifests once per comic doc to flag online comics (`sourceKind === 'site'`)
  useEffect(() => {
    const comicDocs = docs.filter((d) => d.format === 'comic')
    const liveIds = new Set(comicDocs.map((d) => d.id))
    for (const id of [...probedComicIdsRef.current]) {
      if (!liveIds.has(id)) probedComicIdsRef.current.delete(id)
    }
    setRemoteComicIds((prev) => {
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (liveIds.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })

    const unprobed = comicDocs.filter((d) => !probedComicIdsRef.current.has(d.id))
    if (unprobed.length === 0) return
    for (const d of unprobed) probedComicIdsRef.current.add(d.id)

    let cancelled = false
    let settled = false
    void Promise.all(
      unprobed.map(async (d) => {
        try {
          const manifest = await window.api.readComicManifest(d.id)
          return manifest.sourceKind === 'site'
            ? { id: d.id, newCount: manifest.sourceMeta?.newChapterCount ?? 0 }
            : null
        } catch {
          return null
        }
      })
    ).then((probed) => {
      if (cancelled || !isMountedRef.current) return
      settled = true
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

    return () => {
      cancelled = true
      if (!settled) {
        for (const d of unprobed) probedComicIdsRef.current.delete(d.id)
      }
    }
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
      showToast(`已加入书架《${result.doc.title}》`)
    },
    [refreshLibrary, showToast]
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

  const syncRemoteComicFlag = useCallback((docId: string, manifest: ComicManifest) => {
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
  }, [])

  const handleComicManifestLoaded = useCallback(
    (docId: string, manifest: ComicManifest) => {
      syncRemoteComicFlag(docId, manifest)
      if (activeDocIdRef.current === docId) {
        setActiveComicManifest(manifest)
      }
    },
    [syncRemoteComicFlag]
  )

  const handleComicManifestUpdated = useCallback(
    (docId: string, manifest: ComicManifest) => {
      syncRemoteComicFlag(docId, manifest)
      if (activeDocIdRef.current === docId) {
        setActiveComicManifest(manifest)
        void window.api
          .listNotes(docId)
          .then((fresh) => {
            if (activeDocIdRef.current === docId) setNotes(fresh)
          })
          .catch(() => undefined)
      }
    },
    [syncRemoteComicFlag]
  )

  const handleComicPageRemap = useCallback((docId: string) => {
    if (activeDocIdRef.current === docId) {
      void window.api
        .listNotes(docId)
        .then((fresh) => {
          if (activeDocIdRef.current === docId) setNotes(fresh)
        })
        .catch(() => undefined)
    }
  }, [])

  const refreshSyncedComicTitle = useCallback(
    async (docId: string) => {
      const list = await refreshLibrary().catch(() => null)
      if (!list || !isMountedRef.current) return
      const updatedDoc = list.find((d) => d.id === docId)
      if (!updatedDoc) return
      if (activeDocIdRef.current === docId) {
        setActiveDoc((cur) =>
          cur && cur.id === docId && cur.title !== updatedDoc.title
            ? { ...cur, title: updatedDoc.title }
            : cur
        )
      }
      setComicCacheSheetDoc((cur) =>
        cur && cur.id === docId && cur.title !== updatedDoc.title
          ? { ...cur, title: updatedDoc.title }
          : cur
      )
    },
    [refreshLibrary]
  )

  const handleSyncComic = useCallback(
    async (docId: string) => {
      if (syncingComicsRef.current.has(docId)) return
      syncingComicsRef.current.add(docId)
      setSyncingComics(new Set(syncingComicsRef.current))
      try {
        const res = await window.api.syncComicSource(docId)
        handleComicManifestUpdated(docId, res.manifest)
        void refreshSyncedComicTitle(docId)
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
    [handleComicManifestUpdated, refreshSyncedComicTitle, showToast]
  )

  useEffect(() => {
    openDocRef.current = openDoc
  }, [openDoc])

  const handleToggleFavorite = useCallback(
    async (docId: string, nextFav: boolean, owner: ShelfOwner = 'document') => {
      if (owner === 'site') {
        updateSiteFavorite(docId, nextFav)
        try {
          await window.api.setDocumentFavorite(docId, nextFav, 'site')
          showToast(nextFav ? '文档站已添加到收藏' : '已取消收藏')
        } catch {
          updateSiteFavorite(docId, !nextFav)
          showToast('更新收藏失败')
        }
        return
      }
      setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, isFavorite: nextFav } : d)))
      setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, isFavorite: nextFav } : cur))
      try {
        await window.api.setDocumentFavorite(docId, nextFav)
        showToast(nextFav ? '已收藏' : '已取消收藏')
      } catch {
        showToast('更新收藏失败')
      }
    },
    [showToast, updateSiteFavorite]
  )

  const handleDeleteDoc = useCallback(
    async (docId: string) => {
      try {
        await window.api.deleteDocument(docId)
        await refreshLibrary()
        if (activeDoc?.id === docId) {
          setActiveDoc(null)
          setActiveComicManifest(null)
        }
        setComicCacheSheetDoc((cur) => (cur?.id === docId ? null : cur))
        showToast('已删除文档')
      } catch {
        showToast('删除文档失败')
      }
    },
    [activeDoc?.id, refreshLibrary, showToast]
  )

  const handleChooseCover = useCallback(
    async (docId: string, owner: ShelfOwner = 'document') => {
      try {
        const coverId = await window.api.chooseDocumentCover(docId, owner)
        if (!coverId) return
        if (owner === 'site') {
          updateSiteCover(docId, coverId)
        } else {
          setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, coverId } : d)))
          setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, coverId } : cur))
        }
        showToast('封面已更新')
      } catch (err) {
        showToast(err instanceof Error ? err.message : '更换封面失败')
      }
    },
    [showToast, updateSiteCover]
  )

  const handleResetCover = useCallback(
    async (docId: string, owner: ShelfOwner = 'document') => {
      try {
        await window.api.resetDocumentCover(docId, owner)
        if (owner === 'site') {
          updateSiteCover(docId, null)
        } else {
          setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, coverId: null } : d)))
          setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, coverId: null } : cur))
        }
        showToast('已恢复默认封面')
      } catch {
        showToast('恢复默认封面失败')
      }
    },
    [showToast, updateSiteCover]
  )

  const handleRenameDoc = useCallback(
    async (docId: string, nextTitle: string, owner: ShelfOwner = 'document') => {
      try {
        const saved = await window.api.renameDocument(docId, nextTitle, owner)
        if (owner === 'site') {
          updateSiteTitle(docId, saved)
          showToast('已重命名文档站')
          return
        }
        setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, title: saved } : d)))
        setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, title: saved } : cur))
        showToast('已重命名文档')
      } catch (err) {
        showToast(err instanceof Error ? err.message : '重命名失败')
        throw err
      }
    },
    [showToast, updateSiteTitle]
  )

  // A DocSite card opens its current page, or the first ready page when the site has no recorded position.
  const handleOpenSite = useCallback(
    async (site: DocSite) => {
      try {
        let pageId = site.openPageId
        if (!pageId) {
          const pages = await window.api.listSitePages(site.id)
          pageId = pages.find((page) => page.ready)?.id ?? null
        }
        if (!pageId) {
          showToast('文档站还没有可阅读的页面')
          return
        }
        const doc = await window.api.getDocument(pageId)
        if (!doc) {
          showToast('找不到该页面')
          return
        }
        await openDoc(doc)
      } catch (err) {
        showToast(err instanceof Error ? err.message : '打开文档站失败')
      }
    },
    [openDoc, showToast]
  )

  const handleDeleteSite = useCallback(
    async (siteId: string) => {
      try {
        await deleteSite(siteId)
        if (activeDoc?.siteId === siteId) setActiveDoc(null)
        await refreshLibrary()
      } catch (err) {
        showToast(err instanceof Error ? err.message : '删除文档站失败')
      }
    },
    [activeDoc?.siteId, deleteSite, refreshLibrary, showToast]
  )

  const refreshChatSessions = useCallback(async (docId: string, owner: ShelfOwner = 'document') => {
    const list = await window.api.listChatSessions(docId, owner).catch(() => null)
    if (list) setChatSessions(list)
    return list
  }, [])

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (sessionId === activeSessionId) return
      const epoch = ++sessionEpochRef.current
      setActiveSessionIdSynced(sessionId)
      setChatMessages([])
      try {
        const msgs = await window.api.listChatMessages(sessionId)
        if (epoch !== sessionEpochRef.current) return
        setChatMessages(msgs)
      } catch {
        if (epoch === sessionEpochRef.current) showToast('无法加载会话消息')
      }
    },
    [activeSessionId, setActiveSessionIdSynced, showToast]
  )

  const handleCreateSession = useCallback(async (): Promise<ChatSession | null> => {
    if (!activeDoc) return null
    try {
      const [target, owner] = chatTarget(activeDoc)
      const created = await window.api.createChatSession(target, owner)
      await refreshChatSessions(target, owner)
      sessionEpochRef.current += 1
      setActiveSessionIdSynced(created.id)
      setChatMessages([])
      return created
    } catch {
      showToast('无法创建新会话')
      return null
    }
  }, [activeDoc, refreshChatSessions, setActiveSessionIdSynced, showToast])

  const handleArchiveSession = useCallback(
    async (sessionId: string, archived: boolean) => {
      if (!activeDoc) return
      try {
        await window.api.setChatSessionArchived(sessionId, archived)
        await refreshChatSessions(...chatTarget(activeDoc))

        showToast(archived ? '已归档会话' : '已恢复会话')
      } catch {
        showToast('归档操作失败')
      }
    },
    [activeDoc, refreshChatSessions, showToast]
  )

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (!activeDoc) return
      try {
        await window.api.deleteChatSession(sessionId)
        const list = await refreshChatSessions(...chatTarget(activeDoc))
        if (sessionId === activeSessionId) {
          const next = list?.find((s) => !s.archivedAt)
          if (next) {
            const epoch = ++sessionEpochRef.current
            setActiveSessionIdSynced(next.id)
            const msgs = await window.api.listChatMessages(next.id).catch(() => [])
            if (epoch === sessionEpochRef.current) setChatMessages(msgs)
          } else {
            sessionEpochRef.current += 1
            setActiveSessionIdSynced(null)
            setChatMessages([])
          }
        }
        showToast('已删除会话')
      } catch {
        showToast('删除会话失败')
      }
    },
    [activeDoc, activeSessionId, refreshChatSessions, setActiveSessionIdSynced, showToast]
  )

  const handleAppendChatMessage = useCallback(
    (msg: ChatMessage) => {
      if (msg.sessionId === activeSessionIdRef.current) {
        setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
      }
      if (activeDoc) void refreshChatSessions(...chatTarget(activeDoc))
    },
    [activeDoc, refreshChatSessions, setActiveSessionIdSynced]
  )

  const handleExportNotes = useCallback(async () => {
    if (!activeDoc) return
    try {
      const res = await window.api.exportNotes(activeDoc.id)
      if (!res.canceled && res.filePath) {
        showToast(`笔记已导出至 ${res.filePath}`)
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出笔记失败')
    }
  }, [activeDoc, showToast])

  const handleSavePosition = useCallback(
    ({ scrollPos, pdfPage, readingPercent }: ReadingPosition) => {
      if (!activeDoc) return
      const id = activeDoc.id
      const updatedAt = Date.now()
      setDocs((prev) =>
        prev.map((d) =>
          d.id === id
            ? { ...d, updatedAt, lastScrollPos: scrollPos, lastPdfPage: pdfPage ?? d.lastPdfPage, readingPercent }
            : d
        )
      )
      setActiveDoc((cur) =>
        cur && cur.id === id
          ? { ...cur, updatedAt, lastScrollPos: scrollPos, lastPdfPage: pdfPage ?? cur.lastPdfPage, readingPercent }
          : cur
      )
      void window.api.updateScrollPos(id, scrollPos, pdfPage, readingPercent).catch(() => undefined)
    },
    [activeDoc]
  )

  const settingsSaveChainRef = useRef<Promise<void>>(Promise.resolve())

  const handleSaveSettings = useCallback(
    async (patch: AppSettingsUpdate) => {
      const run = settingsSaveChainRef.current.then(async () => {
        await appearanceQueueRef.current.saving
        const updated = await window.api.saveSettings(patch)
        setSettings(updated)
      })
      settingsSaveChainRef.current = run.catch(() => undefined)
      await run
    },
    []
  )

  const handleQuickAppearance = useCallback((patch: Partial<AppSettingsUpdate>) => {
    const queue = appearanceQueueRef.current
    queue.pending = { ...queue.pending, ...patch }
    setSettings((prev) => ({ ...prev, ...patch }) as AppSettings)
    if (queue.saving) return
    queue.saving = (async () => {
      while (queue.pending) {
        const pending = queue.pending
        queue.pending = null
        try {
          setSettings(await window.api.saveSettings(pending))
        } catch {
          showToast('无法保存外观设置')
        }
        if (queue.pending) setSettings((prev) => ({ ...prev, ...queue.pending }) as AppSettings)
      }
    })().finally(() => {
      queue.saving = null
    })
  }, [showToast])

  const handleSwitchProvider = useCallback(
    async (providerId: string) => {
      try {
        const updated = await window.api.saveSettings({ activeProviderId: providerId })
        setSettings(updated)
        const active = updated.modelProviders.find((p) => p.id === updated.activeProviderId)
        if (active) showToast(`已切换至 ${active.label}`)
      } catch {
        showToast('切换模型失败')
      }
    },
    [showToast]
  )

  const handleSaveNote = useCallback(
    async (params: {
      anchor: DocumentAnchor | null
      quoteText: string | null
      imagePath: string | null
      highlightColor: HighlightColor
      markStyle: NoteMarkStyle
      contentMd: string
    }) => {
      if (!activeDoc) return
      const created = await window.api.createNote({
        docId: activeDoc.id,
        anchor: params.anchor,
        quoteText: params.quoteText,
        imagePath: params.imagePath,
        highlightColor: params.highlightColor,
        markStyle: params.markStyle,
        contentMd: params.contentMd
      })
      setNotes((prev) => [created, ...prev])
      pluginRuntimeRef.current?.emitEvent('note:create', { note: created })
      showToast('已保存到笔记')
    },
    [activeDoc, showToast]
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
    const docId = activeDoc?.id ?? null
    await window.api.deleteNote(id)
    setNotes((prev) => prev.filter((n) => n.id !== id))
    pluginRuntimeRef.current?.emitEvent('note:delete', { noteId: id, docId })
  }, [activeDoc])

  const mobileDocsRef = useRef(docs)
  const mobileActiveDocRef = useRef(activeDoc)
  const mobileNotesRef = useRef(notes)
  const mobileReaderControlRef = useRef<{
    getCurrentPage: () => number
    getTotalPages: () => number
    jumpToPage: (page: number) => void
    jumpToNote: (noteId: string) => boolean
    scrollToText: (query: string) => boolean
  } | null>(null)
  mobileDocsRef.current = docs
  mobileActiveDocRef.current = activeDoc
  mobileNotesRef.current = notes

  useEffect(() => {
    pluginRuntimeRef.current?.setHostBridge({
      getActiveDoc: () => mobileActiveDocRef.current,
      getNotes: () => mobileNotesRef.current,
      getReaderState: () => {
        const cur = mobileActiveDocRef.current
        const isPaged = cur?.format === 'pdf' || cur?.format === 'comic'
        return {
          docId: cur?.id ?? null,
          title: cur?.title ?? '',
          format: cur?.format ?? null,
          currentPage: isPaged
            ? (mobileReaderControlRef.current?.getCurrentPage() ?? cur?.lastPdfPage ?? 1)
            : (cur?.lastPdfPage ?? 1),
          totalPages: isPaged ? (mobileReaderControlRef.current?.getTotalPages() ?? 0) : 0
        }
      },
      openDocument: async (docId: string) => {
        const target =
          mobileDocsRef.current.find((d) => d.id === docId) ??
          (await window.api.listDocuments()).find((d) => d.id === docId)
        if (!target) return false
        await openDoc(target)
        return true
      },
      jumpToPage: (page: number) => {
        mobileReaderControlRef.current?.jumpToPage(page)
      },
      jumpToNote: (noteId: string) => mobileReaderControlRef.current?.jumpToNote(noteId) ?? false,
      scrollToText: (query: string) => mobileReaderControlRef.current?.scrollToText(query) ?? false,
      onNotesMutated: async (docId: string) => {
        if (mobileActiveDocRef.current?.id === docId) {
          const fresh = await window.api.listNotes(docId)
          setNotes(fresh)
        }
      }
    })
  }, [openDoc])

  const prevMobilePluginDocIdRef = useRef<string | null>(null)
  useEffect(() => {
    const prevId = prevMobilePluginDocIdRef.current
    const nextId = activeDoc?.id ?? null
    if (prevId === nextId) return
    if (prevId) {
      pluginRuntimeRef.current?.emitEvent('document:close', { docId: prevId })
    }
    if (activeDoc) {
      pluginRuntimeRef.current?.emitEvent('document:open', { doc: activeDoc })
    }
    prevMobilePluginDocIdRef.current = nextId
  }, [activeDoc])

  return (
    <div className="m-app">
      {activeDoc ? (
        <MobileReader
          site={activeSite ?? undefined}
          siteNeighbors={siteNeighbors}
          activeChunkIndex={activeChunkIndex}
          onCurrentChunkChange={setActiveChunkIndex}
          evidenceJumpTarget={evidenceJumpTarget}
          onEvidenceJumpResult={handleEvidenceJumpResult}
          pendingSiteFragment={pendingSiteFragment}
          onOpenSitePage={(docId, fragment, siteUrl) => void handleOpenSitePage(docId, fragment, siteUrl)}
          onOpenSiteSearchHit={(hit) => void handleOpenSiteSearchHit(hit)}
          onJumpToEvidence={handleJumpToEvidence}
          onSiteLinkMissing={handleSiteLinkMissing}
          syncingSite={Boolean(activeSite && syncingSites.has(activeSite.id))}
          onSyncSite={(site) => void syncSite(site)}
          key={activeDoc.siteId ? `site:${activeDoc.siteId}` : activeDoc.id}
          doc={activeDoc}
          docs={docs}
          settings={settings}
          readerFontFamily={readerStack}
          availableFonts={fontInventory.fonts}
          onImportFont={handleImportFont}
          notes={notes}
          chatSessions={chatSessions}
          activeSessionId={activeSessionId}
          chatMessages={chatMessages}
          onSelectSession={(id) => void handleSelectSession(id)}
          onCreateSession={handleCreateSession}
          onArchiveSession={(id, archived) => void handleArchiveSession(id, archived)}
          onDeleteSession={(id) => void handleDeleteSession(id)}
          onAppendChatMessage={handleAppendChatMessage}
          pluginPanels={pluginSnapshot.drawerPanels}
          pluginCommands={pluginSnapshot.commands}
          pluginNoteExporters={pluginSnapshot.noteExporters}
          pluginActions={pluginSnapshot.popoverActions}
          markdownHooks={pluginSnapshot.markdownHooks}
          pluginReaderControlRef={mobileReaderControlRef}
          onPluginPageChange={(page, totalPages) => {
            if (activeDoc) {
              pluginRuntimeRef.current?.emitEvent('page:change', {
                docId: activeDoc.id,
                page,
                totalPages
              })
            }
          }}
          onPluginSelectionChange={(sel) => {
            pluginRuntimeRef.current?.emitEvent('selection:change', sel)
          }}
          onBack={handleCloseReader}
          onSwitchDoc={(nextDoc) => void openDoc(nextDoc)}
          onToggleFavorite={() => void handleToggleFavorite(activeDoc.id, !activeDoc.isFavorite)}
          onSavePosition={handleSavePosition}
          onOutlineSaved={(docId, outlineMd) => {
            setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, outlineMd } : d)))
            setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, outlineMd } : cur))
          }}
          onSaveNote={handleSaveNote}
          onUpdateNote={handleUpdateNote}
          onDeleteNote={handleDeleteNote}
          onExportNotes={handleExportNotes}
          onQuickAppearance={handleQuickAppearance}
          onSwitchProvider={(id) => void handleSwitchProvider(id)}
          onNotice={showToast}
          availableUpdateVersion={availableUpdateVersion}
          onOpenUpdateNotice={openUpdateNotice}
          externalComicManifest={activeDoc.format === 'comic' ? activeComicManifest : null}
          syncingComic={syncingComics.has(activeDoc.id)}
          onComicManifestChange={handleComicManifestLoaded}
          onComicPageRemap={(docId) => handleComicPageRemap(docId)}
          onSyncComic={(docId) => void handleSyncComic(docId)}
          onOpenComicCache={(doc) => setComicCacheSheetDoc({ id: doc.id, title: doc.title })}
        />
      ) : (
        <>
          <div
            className="m-home-content"
            ref={homeContentRef}
            onScroll={(e) => {
              if (homeTab === 'discover') discoverScrollTopRef.current = e.currentTarget.scrollTop
            }}
          >
            {(discoverMounted || homeTab === 'discover') && (
              <div style={homeTab === 'discover' ? undefined : { display: 'none' }} aria-hidden={homeTab !== 'discover' || undefined}>
                <MobileComicDiscoverView
                  active={homeTab === 'discover'}
                  externalOpdsLibraries={opdsLibraries}
                  onImported={handleOpdsLibraryImported}
                  onOpenDoc={(doc) => void openDoc(doc)}
                  onManageCache={(doc) => setComicCacheSheetDoc({ id: doc.id, title: doc.title })}
                  focusTarget={discoverFocusTarget}
                  pluginRevision={pluginRevision}
                  onOpdsLibrariesChanged={setOpdsLibraries}
                  onNotice={showToast}
                />
              </div>
            )}
            {homeTab === 'shelf' ? (
              <MobileBookshelf
                docs={docs}
                loading={loading}
                theme={settings.theme}
                onToggleTheme={() =>
                  handleQuickAppearance({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
                }
                onOpenDoc={(doc) => void openDoc(doc)}
                onImport={() => void handleImport()}
                onOpenComicDiscover={() => setHomeTab('discover')}
                onImportComicFolder={handleImportComicFolder}
                onComicImported={handleComicUrlImported}
                opdsLibraries={opdsLibraries}
                onOpenOpdsLibrary={(libraryId) => {
                  setDiscoverFocusTarget({ targetId: `opds:${libraryId}`, nonce: Date.now() })
                  setHomeTab('discover')
                }}
                onEditOpdsLibrary={(libraryId) => {
                  setDiscoverFocusTarget({ targetId: `opds:${libraryId}`, editOpdsLibraryId: libraryId, nonce: Date.now() })
                  setHomeTab('discover')
                }}
                onDeleteOpdsLibrary={handleDeleteOpdsLibrary}
                remoteComicIds={remoteComicIds}
                remoteComicNewCounts={remoteComicNewCounts}
                syncingComics={syncingComics}
                onSyncComic={(docId) => void handleSyncComic(docId)}
                onOpenComicCache={(doc) => setComicCacheSheetDoc({ id: doc.id, title: doc.title })}
                onOpenSample={() => void handleImportSample()}
                onToggleFavorite={(id, fav, owner) => void handleToggleFavorite(id, fav, owner)}
                onRenameDoc={handleRenameDoc}
                onChooseCover={handleChooseCover}
                onResetCover={handleResetCover}
                onDeleteDoc={(id) => void handleDeleteDoc(id)}
                availableUpdateVersion={availableUpdateVersion}
                onOpenUpdateNotice={openUpdateNotice}
                groups={shelfGroups}
                onCreateGroup={createShelfGroup}
                onRenameGroup={renameShelfGroup}
                onDeleteGroup={deleteShelfGroup}
                onReorderGroups={reorderShelfGroups}
                onSetItemGroups={setItemShelfGroups}
                onChooseGroupCover={chooseShelfGroupCover}
                onResetGroupCover={resetShelfGroupCover}
                onNotice={showToast}
                sites={sites}
                siteImport={siteImport}
                syncingSites={syncingSites}
                cachingSites={cachingSites}
                onOpenSite={(site) => void handleOpenSite(site)}
                onImportUrl={importSiteUrl}
                onCancelImport={() => void cancelSiteImport()}
                onSyncSite={(site) => void syncSite(site)}
                onCacheSiteAssets={(site) => void cacheSiteAssets(site)}
                onDeleteSite={(siteId) => void handleDeleteSite(siteId)}
              />
            ) : homeTab === 'discover' ? null : homeTab === 'calendar' ? (
              <MobileCalendar docs={docs} onOpenDoc={(doc) => void openDoc(doc)} />
            ) : (
              <MobileSettings
                settings={settings}
                availableFonts={fontInventory.fonts}
                onImportFont={handleImportFont}
                onSave={handleSaveSettings}
                onQuickAppearance={handleQuickAppearance}
                onNotice={showToast}
                pluginSnapshot={pluginSnapshot}
                onPluginsChanged={() => {
                  void reloadPlugins(false).then(() => setPluginRevision((n) => n + 1))
                }}
                initialUpdateResult={updateCheckResult}
                onUpdateResultChange={setUpdateCheckResult}
                updateNoticeNonce={updateNoticeNonce}
                activeDoc={activeDoc}
                notes={notes}
              />
            )}
          </div>

          <nav className="m-tabbar" aria-label="主导航">
            <button
              type="button"
              className={`m-tab-btn ${homeTab === 'shelf' ? 'active' : ''}`}
              onClick={() => setHomeTab('shelf')}
            >
              <BookOpen size={21} />
              <span>书架</span>
            </button>
            <button
              type="button"
              className={`m-tab-btn ${homeTab === 'discover' ? 'active' : ''}`}
              onClick={() => setHomeTab('discover')}
            >
              <Compass size={21} />
              <span>漫画</span>
            </button>
            <button
              type="button"
              className={`m-tab-btn ${homeTab === 'calendar' ? 'active' : ''}`}
              onClick={() => setHomeTab('calendar')}
            >
              <Calendar size={21} />
              <span>日历</span>
            </button>
            <button
              type="button"
              className={`m-tab-btn ${homeTab === 'settings' ? 'active' : ''}`}
              onClick={() => setHomeTab('settings')}
            >
              <Settings size={21} />
              <span>设置</span>
              {availableUpdateVersion && <span className="m-tab-update-dot" aria-hidden="true" />}
            </button>
          </nav>
        </>
      )}

      <MobileOpdsBrowserSheet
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
          setComicCacheSheetDoc({ id: doc.id, title: doc.title })
        }}
      />
      <MobileComicUrlImportSheet
        open={comicUrlImportOpen}
        onClose={() => setComicUrlImportOpen(false)}
        onImported={handleComicUrlImported}
        onNotice={showToast}
      />

      {comicCacheSheetDoc && (
        <MobileComicCacheSyncSheet
          open={Boolean(comicCacheSheetDoc)}
          docId={comicCacheSheetDoc.id}
          docTitle={comicCacheSheetDoc.title}
          initialManifest={activeDoc?.id === comicCacheSheetDoc.id ? activeComicManifest : null}
          onClose={() => setComicCacheSheetDoc(null)}
          onManifestUpdated={handleComicManifestUpdated}
          onSynced={refreshSyncedComicTitle}
          onNotice={showToast}
        />
      )}

      {toast && (
        <div className="m-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
