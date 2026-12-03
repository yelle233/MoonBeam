import React, { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Calendar, Settings } from 'lucide-react'
import {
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
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  NoteMarkStyle,
  NoteRecord,
  ReadingPosition
} from '../shared/types'
import { MobileBookshelf } from './components/MobileBookshelf'
import { MobileCalendar } from './components/MobileCalendar'
import { MobileReader } from './components/MobileReader'
import { MobileSettings } from './components/MobileSettings'
import {
  importMobileFont,
  listMobileFonts,
  registerMobileBackHandler,
  syncMobileSystemBars,
  type MobileFontInventory
} from './nativeBridge'

type HomeTab = 'shelf' | 'calendar' | 'settings'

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
  pdfLayoutMode: 'scroll'
}

export const MobileApp: React.FC = () => {
  const [homeTab, setHomeTab] = useState<HomeTab>('shelf')
  const [docs, setDocs] = useState<DocumentRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null)
  const [notes, setNotes] = useState<NoteRecord[]>([])
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [fontInventory, setFontInventory] = useState<MobileFontInventory>({
    fonts: [],
    defaultSerifUrl: null,
    defaultMonoUrl: null
  })
  const [toast, setToast] = useState<string | null>(null)

  const toastTimerRef = useRef<number | null>(null)
  const navEpochRef = useRef(0)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600)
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

    for (const activeVal of [settings.uiFontFamily, settings.readerFontFamily]) {
      if (!activeVal) continue
      const match = fontInventory.fonts.find(
        (f) => f.name.toLowerCase() === activeVal.trim().toLowerCase()
      )
      if (match) addFace(match.name, match.url)
    }

    let styleEl = document.getElementById('mb-android-fonts') as HTMLStyleElement | null
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = 'mb-android-fonts'
      document.head.appendChild(styleEl)
    }
    styleEl.textContent = rules.join('\n')
  }, [fontInventory, settings.uiFontFamily, settings.readerFontFamily])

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

  // Apply theme CSS variables & sync Android status/navigation bar colors
  useEffect(() => {
    const root = document.documentElement
    const theme = settings.theme
    root.setAttribute('data-theme', theme)
    const accent = computeAccentTokens(settings.accentColor, theme)
    const palette = getPaperPalette(theme, settings.paperBgPreset)

    root.style.setProperty('--reader-font-size', `${settings.fontSize}px`)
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

    const barBg = activeDoc ? palette.bgPaper : getWindowBgColor(theme, settings.paperBgPreset)
    syncMobileSystemBars(theme === 'dark', barBg)
  }, [settings, uiStack, readerStack, activeDoc])

  // Home tab back button handler
  useEffect(() => {
    return registerMobileBackHandler(() => {
      if (!activeDoc && homeTab !== 'shelf') {
        setHomeTab('shelf')
        return true
      }
      return false
    })
  }, [activeDoc, homeTab])

  const refreshLibrary = useCallback(async () => {
    const list = await window.api.listDocuments()
    setDocs(list)
    return list
  }, [])

  const openDoc = useCallback(
    async (doc: DocumentRecord) => {
      const epoch = ++navEpochRef.current
      setNotes([])
      setChatMessages([])
      const openedAt = Date.now()
      const nextDoc = { ...doc, lastOpenedAt: openedAt }
      setActiveDoc(nextDoc)
      setDocs((prev) => prev.map((d) => (d.id === doc.id ? { ...d, lastOpenedAt: openedAt } : d)))

      void window.api.markDocumentOpened(doc.id).catch(() => undefined)
      try {
        const [noteList, chatList] = await Promise.all([
          window.api.listNotes(doc.id),
          window.api.listChatMessages(doc.id)
        ])
        if (epoch !== navEpochRef.current) return
        setNotes(noteList)
        setChatMessages(chatList)
      } catch {
        if (epoch === navEpochRef.current) showToast('无法加载笔记与对话')
      }
    },
    [showToast]
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [loadedSettings, list] = await Promise.all([
          window.api.getSettings(),
          window.api.listDocuments()
        ])
        void refreshFonts()
        if (cancelled) return
        setSettings(loadedSettings)
        setDocs(list)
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
  }, [openDoc, refreshLibrary, showToast])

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

  const handleImportSample = useCallback(async () => {
    try {
      const doc = await window.api.importSampleDocument()
      await refreshLibrary()
      void openDoc(doc)
    } catch {
      showToast('无法打开示例文档')
    }
  }, [openDoc, refreshLibrary, showToast])

  const handleToggleFavorite = useCallback(
    async (docId: string, nextFav: boolean) => {
      setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, isFavorite: nextFav } : d)))
      setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, isFavorite: nextFav } : cur))
      try {
        await window.api.setDocumentFavorite(docId, nextFav)
        showToast(nextFav ? '已收藏' : '已取消收藏')
      } catch {
        showToast('更新收藏失败')
      }
    },
    [showToast]
  )

  const handleDeleteDoc = useCallback(
    async (docId: string) => {
      try {
        await window.api.deleteDocument(docId)
        await refreshLibrary()
        if (activeDoc?.id === docId) setActiveDoc(null)
        showToast('已删除文档')
      } catch {
        showToast('删除文档失败')
      }
    },
    [activeDoc?.id, refreshLibrary, showToast]
  )

  const handleChooseCover = useCallback(
    async (docId: string) => {
      try {
        const coverId = await window.api.chooseDocumentCover(docId)
        if (!coverId) return
        setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, coverId } : d)))
        setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, coverId } : cur))
        showToast('封面已更新')
      } catch (err) {
        showToast(err instanceof Error ? err.message : '更换封面失败')
      }
    },
    [showToast]
  )

  const handleResetCover = useCallback(
    async (docId: string) => {
      try {
        await window.api.resetDocumentCover(docId)
        setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, coverId: null } : d)))
        setActiveDoc((cur) => (cur && cur.id === docId ? { ...cur, coverId: null } : cur))
        showToast('已恢复默认封面')
      } catch {
        showToast('恢复默认封面失败')
      }
    },
    [showToast]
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

  const handleSaveSettings = useCallback(
    async (patch: AppSettingsUpdate) => {
      const updated = await window.api.saveSettings(patch)
      setSettings(updated)
      showToast('设置已保存')
    },
    [showToast]
  )

  const handleQuickAppearance = useCallback((patch: Partial<AppSettingsUpdate>) => {
    setSettings((prev) => ({ ...prev, ...patch }) as AppSettings)
    void window.api.saveSettings(patch).then(setSettings).catch(() => undefined)
  }, [])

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
    },
    []
  )

  const handleDeleteNote = useCallback(async (id: string) => {
    await window.api.deleteNote(id)
    setNotes((prev) => prev.filter((n) => n.id !== id))
  }, [])

  return (
    <div className="m-app">
      {activeDoc ? (
        <MobileReader
          doc={activeDoc}
          docs={docs}
          settings={settings}
          readerFontFamily={readerStack}
          availableFonts={fontInventory.fonts}
          onImportFont={handleImportFont}
          notes={notes}
          chatMessages={chatMessages}
          onBack={() => {
            navEpochRef.current += 1
            setActiveDoc(null)
            void refreshLibrary()
          }}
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
          onChatSaved={(msg) => setChatMessages((prev) => [...prev, msg])}
          onClearChat={() => {
            void window.api.clearChatMessages(activeDoc.id).then(() => setChatMessages([]))
          }}
          onQuickAppearance={handleQuickAppearance}
          onSwitchProvider={(id) => void handleSwitchProvider(id)}
          onNotice={showToast}
        />
      ) : (
        <>
          <div className="m-home-content">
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
                onOpenSample={() => void handleImportSample()}
                onToggleFavorite={(id, fav) => void handleToggleFavorite(id, fav)}
                onChooseCover={handleChooseCover}
                onResetCover={handleResetCover}
                onDeleteDoc={(id) => void handleDeleteDoc(id)}
              />
            ) : homeTab === 'calendar' ? (
              <MobileCalendar docs={docs} onOpenDoc={(doc) => void openDoc(doc)} />
            ) : (
              <MobileSettings
                settings={settings}
                availableFonts={fontInventory.fonts}
                onImportFont={handleImportFont}
                onSave={handleSaveSettings}
                onQuickAppearance={handleQuickAppearance}
                onNotice={showToast}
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
            </button>
          </nav>
        </>
      )}

      {toast && (
        <div className="m-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
