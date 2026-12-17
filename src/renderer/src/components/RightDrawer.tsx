import React, { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Archive,
  ArchiveRestore,
  BookmarkPlus,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Globe,
  Highlighter,
  MapPin,
  Move,
  PanelRight,
  Plus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Underline,
  X
} from 'lucide-react'
import { HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_MAP } from '../../../shared/highlightColors'
import { isLocalModelEndpoint } from '../../../shared/modelProviders'
import type {
  ChatMessage,
  ChatSession,
  DocSite,
  DocumentAnchor,
  DocumentEvidence,
  DocumentRecord,
  HighlightColor,
  ModelProviderProfile,
  NoteMarkStyle,
  NoteRecord,
  SearchSource,
  ShelfOwner
} from '../../../shared/types'
import {
  clampFloatingRect,
  resizeFloatingRect,
  type FloatingDrawerRect,
  type ResizeDirection
} from '../engine/workspaceLayout'
import type {
  RegisteredNoteExporter,
  RegisteredPluginCommand,
  RegisteredPluginPanel
} from '../engine/pluginRuntime'
import { MarkdownView } from './MarkdownView'
import { PluginPanel } from './PluginPanel'
import { SelectMenu } from './SelectMenu'

const FLOATING_RESIZE_DIRS: ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

export interface AttachedTutorContext {
  quoteText: string | null
  imagePath: string | null
  aiExplanation?: string
}

interface RightDrawerProps {
  open: boolean
  activeTab: 'tutor' | 'notes'
  onTabChange: (tab: 'tutor' | 'notes') => void
  activeDoc: DocumentRecord | null
  activeSite?: DocSite
  currentPdfPage?: number
  currentChunkIndex?: number
  onJumpToPage: (page: number) => void
  onJumpToEvidence?: (ev: DocumentEvidence) => Promise<{ ok: boolean; reason?: 'removed' | 'changed' }>
  onOpenDocById?: (docId: string) => void
  activeProviderId: string
  modelProviders: ModelProviderProfile[]
  onSwitchProvider: (providerId: string) => void
  notes: NoteRecord[]
  focusedNoteId: string | null
  attachedContext: AttachedTutorContext | null
  onClearAttachedContext: () => void
  onSaveNote: (params: {
    anchor: DocumentAnchor | null
    quoteText: string | null
    imagePath: string | null
    highlightColor: HighlightColor
    markStyle?: NoteMarkStyle
    contentMd: string
  }) => Promise<void>
  onUpdateNote: (
    id: string,
    patch: { contentMd?: string; highlightColor?: HighlightColor; markStyle?: NoteMarkStyle }
  ) => Promise<void>
  onDeleteNote: (id: string) => Promise<void>
  onJumpToNote: (note: NoteRecord) => void
  onExportNotes: () => Promise<void>
  dock: ReactNode
  isFloating: boolean
  floatingRect: FloatingDrawerRect
  workspaceBounds: { width: number; height: number }
  onToggleFloating: () => void
  onFloatingRectChange: (rect: FloatingDrawerRect, commit?: boolean) => void
  onResetFloating: () => void
  onCloseDrawer: () => void
  pluginPanels?: RegisteredPluginPanel[]
  pluginNoteExporters?: RegisteredNoteExporter[]
  pluginCommands?: RegisteredPluginCommand[]
  onShowToast?: (msg: string) => void
}

export const RightDrawer: React.FC<RightDrawerProps> = ({
  open,
  activeTab,
  onTabChange,
  activeDoc,
  activeSite,
  currentPdfPage,
  currentChunkIndex,
  onJumpToPage,
  onJumpToEvidence,
  onOpenDocById,
  activeProviderId,
  modelProviders,
  onSwitchProvider,
  notes,
  focusedNoteId,
  attachedContext,
  onClearAttachedContext,
  onSaveNote,
  onUpdateNote,
  onDeleteNote,
  onJumpToNote,
  onExportNotes,
  dock,
  isFloating,
  floatingRect,
  workspaceBounds,
  onToggleFloating,
  onFloatingRectChange,
  onResetFloating,
  onCloseDrawer,
  pluginPanels = [],
  pluginNoteExporters = [],
  pluginCommands = [],
  onShowToast
}) => {
  const [activePluginTabId, setActivePluginTabId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [sessionId, setSessionId] = useState('')
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [loadingSessions, setLoadingSessions] = useState(true)
  const [changingSession, setChangingSession] = useState(false)
  const [loadedSessionId, setLoadedSessionId] = useState('')
  const session = sessions.find((item) => item.id === sessionId)
  const chatReady = !loadingSessions && !changingSession && sessionId === loadedSessionId
  const isSiteMode = Boolean(activeDoc?.siteId)
  const isComicDoc = activeDoc?.format === 'comic'
  const scopeOwner: ShelfOwner = isSiteMode ? 'site' : 'document'
  const scopeId = activeDoc?.siteId ?? activeDoc?.id ?? ''
  const versionMismatch = !isSiteMode && Boolean(session && session.documentVersion !== activeDoc?.fileHash)
  const readOnly = session?.archivedAt != null || versionMismatch
  const [enableWebSearch, setEnableWebSearch] = useState(false)
  const [includeFullText, setIncludeFullText] = useState(true)
  const [isInteracting, setIsInteracting] = useState(false)
  const [isStreaming, setIsStreaming] = useState(false)
  const canCreateSession = chatReady && (readOnly || (session ? chatMessages.length > 0 : !isStreaming))
  const [streamingText, setStreamingText] = useState('')
  const [streamingStatus, setStreamingStatus] = useState('')
  const [streamingSources, setStreamingSources] = useState<SearchSource[]>([])
  const [chatError, setChatError] = useState<string | null>(null)
  const [expandedSourcesMap, setExpandedSourcesMap] = useState<Record<string, boolean>>({})
  const [evidenceFallbackMap, setEvidenceFallbackMap] = useState<Record<string, 'removed' | 'changed'>>({})
  const [expandedEvidenceMap, setExpandedEvidenceMap] = useState<Record<string, boolean>>({})

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [editingNoteText, setEditingNoteText] = useState('')
  const [confirmDeleteSession, setConfirmDeleteSession] = useState(false)

  const activeReqRef = useRef<string | null>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const deleteSessionBtnRef = useRef<HTMLButtonElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const clearAttachmentRef = useRef(onClearAttachedContext)
  useEffect(() => { clearAttachmentRef.current = onClearAttachedContext }, [onClearAttachedContext])
  const attachedContextRef = useRef(attachedContext)
  attachedContextRef.current = attachedContext
  const mountedRef = useRef(false)
  const sessionOpRef = useRef(false)
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId
  const stickToBottomRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      dragCleanupRef.current?.()
      if (activeReqRef.current) void window.api.abortLlmStream(activeReqRef.current)
      activeReqRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!scopeId) return
    let disposed = false
    void window.api.listChatSessions(scopeId, scopeOwner).then((items) => {
      if (disposed) return
      setSessions(items)
      setSessionId(items.find((item) => item.archivedAt == null)?.id ?? '')
      setLoadingSessions(false)
    }).catch(() => {
      if (!disposed) setChatError('无法加载伴读会话。')
    })
    return () => { disposed = true }
  }, [scopeOwner, scopeId])

  useEffect(() => {
    setConfirmDeleteSession(false)
  }, [sessionId, scopeId])

  useEffect(() => {
    if (!confirmDeleteSession) return
    const timer = window.setTimeout(() => setConfirmDeleteSession(false), 4000)
    const onPointerDown = (e: PointerEvent): void => {
      if (e.target instanceof Node && !deleteSessionBtnRef.current?.contains(e.target)) {
        setConfirmDeleteSession(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setConfirmDeleteSession(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [confirmDeleteSession])

  useEffect(() => {
    if (!sessionId || sessionId === loadedSessionId) return
    let disposed = false
    void window.api.listChatMessages(sessionId).then((messages) => {
      if (disposed) return
      setChatMessages(messages)
      setLoadedSessionId(sessionId)
    }).catch(() => {
      if (!disposed) setChatError('无法加载会话记录。')
    })
    return () => { disposed = true }
  }, [sessionId, loadedSessionId])

  useEffect(() => {
    const scroller = chatEndRef.current?.closest('.drawer-content') as HTMLElement | null
    // Follow new output only while the reader is at the bottom, so scrolling up to re-read sticks.
    if (scroller && stickToBottomRef.current) scroller.scrollTop = scroller.scrollHeight
  }, [chatMessages, streamingText])

  function resetStream(): void {
    activeReqRef.current = null
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus('')
    setStreamingSources([])
  }

  useEffect(() => window.api.onLlmEvent((ev) => {
    if (ev.requestId !== activeReqRef.current) return
    if (ev.type === 'status') {
      setStreamingStatus(ev.status)
    } else if (ev.type === 'sources') {
      setStreamingSources(ev.sources)
    } else if (ev.type === 'delta') {
      setStreamingStatus('')
      setStreamingText((prev) => prev + ev.delta)
    } else if (ev.type === 'chat-message') {
      const message = ev.message
      setChatMessages((prev) => [...prev, message])
      if (message.role === 'user') {
        setInput('')
        const curAtt = attachedContextRef.current
        if (
          curAtt &&
          (curAtt.quoteText ?? null) === (message.quoteText ?? null) &&
          (curAtt.imagePath ?? null) === (message.imagePath ?? null)
        ) {
          clearAttachmentRef.current()
        }
        setSessions((prev) => prev.map((item) => item.id === message.sessionId
          ? { ...item, title: item.title || Array.from(message.content.replace(/\s+/g, ' ')).slice(0, 32).join('') }
          : item))
      }
    } else if (ev.type === 'done' || ev.type === 'error') {
      resetStream()
      if (ev.type === 'error') setChatError(ev.error)
    }
  }), [])

  function handleStop(): void {
    const requestId = activeReqRef.current
    resetStream()
    if (!requestId) return
    // The main process saves what was generated so far; show it once it is stored.
    void window.api.abortLlmStream(requestId).then((saved) => {
      if (!saved || !mountedRef.current || saved.sessionId !== sessionIdRef.current) return
      setChatMessages((prev) => prev.some((item) => item.id === saved.id) ? prev : [...prev, saved])
    }).catch(() => undefined)
  }

  function selectSession(id: string, alreadyLoaded = false): void {
    if (id === sessionId) return
    stickToBottomRef.current = true
    handleStop()
    setChatError(null)
    setChatMessages([])
    setEvidenceFallbackMap({})
    setExpandedEvidenceMap({})
    setLoadedSessionId(alreadyLoaded ? id : '')
    setSessionId(id)
  }

  const updateSessions = async (action: 'create' | 'archive' | 'delete'): Promise<void> => {
    if (!scopeId || sessionOpRef.current || (action === 'create' && !canCreateSession)) return
    setConfirmDeleteSession(false)
    handleStop()
    sessionOpRef.current = true
    setChangingSession(true)
    setChatError(null)
    try {
      if (action === 'create') {
        const created = await window.api.createChatSession(scopeId, scopeOwner)
        if (!mountedRef.current) return
        setSessions((prev) => [created, ...prev])
        selectSession(created.id, true)
      } else if (session) {
        if (action === 'archive') {
          const archived = session.archivedAt == null
          await window.api.setChatSessionArchived(session.id, archived)
          if (!mountedRef.current) return
          setSessions((prev) => prev.map((item) => item.id === session.id
            ? { ...item, archivedAt: archived ? Date.now() : null }
            : item))
        } else {
          await window.api.deleteChatSession(session.id)
          if (!mountedRef.current) return
          const remaining = sessions.filter((item) => item.id !== session.id)
          setSessions(remaining)
          const nextId = remaining.find((item) => item.archivedAt == null)?.id ?? ''
          selectSession(nextId, nextId === '')
          requestAnimationFrame(() => {
            composerRef.current?.focus()
          })
        }
      }
    } catch (error) {
      if (mountedRef.current) setChatError(String(error))
    } finally {
      sessionOpRef.current = false
      if (mountedRef.current) setChangingSession(false)
    }
  }

  const handleSend = async (): Promise<void> => {
    const question = input.trim()
    if (!activeDoc || !scopeId || !question || activeReqRef.current || sessionOpRef.current || !chatReady || readOnly) return
    const snapshotDocId = activeDoc.id
    const snapshotChunkIndex = currentChunkIndex
    const snapshotPdfPage = currentPdfPage
    const snapshotQuote = attachedContext?.quoteText
    const snapshotPrior = attachedContext?.aiExplanation
    const snapshotImage = attachedContext?.imagePath
    const snapshotIncludeFull = isComicDoc ? false : includeFullText
    const snapshotWebSearch = enableWebSearch
    const requestId = `tutor-${crypto.randomUUID()}`
    stickToBottomRef.current = true
    activeReqRef.current = requestId
    setIsStreaming(true)
    setChatError(null)
    setStreamingStatus('正在准备文档上下文…')
    try {
      let target = sessionId
      if (!target) {
        const created = await window.api.createChatSession(scopeId, scopeOwner)
        if (!mountedRef.current) return
        setSessions((prev) => [created, ...prev])
        if (activeReqRef.current !== requestId) return
        setSessionId(created.id)
        setLoadedSessionId(created.id)
        target = created.id
      }
      await window.api.startTutorChat({
        requestId,
        sessionId: target,
        question,
        activeDocId: snapshotDocId,
        currentChunkIndex: snapshotChunkIndex,
        quoteText: snapshotQuote,
        priorExplanation: snapshotPrior,
        imagePath: snapshotImage,
        currentPage: snapshotPdfPage,
        includeFullText: snapshotIncludeFull,
        enableWebSearch: snapshotWebSearch
      })
    } catch (error) {
      if (activeReqRef.current !== requestId) return
      resetStream()
      setChatError(String(error))
    }
  }

  const toggleSources = (id: string): void => {
    setExpandedSourcesMap((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const handleJumpEvidenceItem = (msgId: string, item: DocumentEvidence): void => {
    if (item.docId && onJumpToEvidence) {
      const fallbackKey = `${msgId}:${item.index}`
      void onJumpToEvidence(item).then((res) => {
        if (!mountedRef.current) return
        if (res.ok) {
          setEvidenceFallbackMap((prev) => {
            if (!(fallbackKey in prev)) return prev
            const next = { ...prev }
            delete next[fallbackKey]
            return next
          })
        } else {
          setExpandedEvidenceMap((prev) => ({ ...prev, [msgId]: true }))
          setEvidenceFallbackMap((prev) => ({
            ...prev,
            [fallbackKey]: res.reason ?? 'changed'
          }))
        }
      })
      return
    }
    if (item.pageNumber != null && !versionMismatch) {
      onJumpToPage(item.pageNumber)
    }
  }

  const isProviderConfigured = (p: ModelProviderProfile): boolean =>
    p.hasApiKey || isLocalModelEndpoint(p.baseUrl)
  const configuredProviders = modelProviders.filter(
    (p) => isProviderConfigured(p) || p.id === activeProviderId
  )
  const otherProviders = modelProviders.filter(
    (p) => !isProviderConfigured(p) && p.id !== activeProviderId
  )
  const providerOptions = (providers: ModelProviderProfile[], group: string) => providers.map((p) => ({
    value: p.id, label: `${p.label} · ${p.model || '未填模型'}`, group
  }))

  const startFloatingDrag = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!isFloating || e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, select, a')) return
    e.preventDefault()
    dragCleanupRef.current?.()

    const startX = e.clientX
    const startY = e.clientY
    const startRect = { ...floatingRect }
    let latestRect = startRect
    setIsInteracting(true)

    const onMouseMove = (ev: MouseEvent): void => {
      latestRect = clampFloatingRect(
        {
          ...startRect,
          x: startRect.x + (ev.clientX - startX),
          y: startRect.y + (ev.clientY - startY)
        },
        workspaceBounds
      )
      onFloatingRectChange(latestRect, false)
    }
    const finish = (): void => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', finish)
      window.removeEventListener('blur', finish)
      dragCleanupRef.current = null
      setIsInteracting(false)
      onFloatingRectChange(latestRect, true)
    }
    dragCleanupRef.current = finish
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', finish)
    window.addEventListener('blur', finish)
  }

  const startFloatingResize = (dir: ResizeDirection, e: React.MouseEvent<HTMLDivElement>): void => {
    if (!isFloating || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    dragCleanupRef.current?.()

    const startX = e.clientX
    const startY = e.clientY
    const startRect = { ...floatingRect }
    let latestRect = startRect
    setIsInteracting(true)

    const onMouseMove = (ev: MouseEvent): void => {
      latestRect = resizeFloatingRect(
        startRect,
        dir,
        ev.clientX - startX,
        ev.clientY - startY,
        workspaceBounds
      )
      onFloatingRectChange(latestRect, false)
    }
    const finish = (): void => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', finish)
      window.removeEventListener('blur', finish)
      dragCleanupRef.current = null
      setIsInteracting(false)
      onFloatingRectChange(latestRect, true)
    }
    dragCleanupRef.current = finish
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', finish)
    window.addEventListener('blur', finish)
  }

  const activePluginPanel = activePluginTabId
    ? pluginPanels.find((p) => p.id === activePluginTabId) ?? null
    : null

  useEffect(() => {
    if (activePluginTabId && !activePluginPanel) {
      setActivePluginTabId(null)
    }
  }, [activePluginTabId, activePluginPanel])

  const triggerCustomNoteExport = async (exporter: RegisteredNoteExporter): Promise<void> => {
    if (!activeDoc) return
    try {
      const output = await exporter.format({ doc: activeDoc, notes })
      const blob = new Blob([output], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const cleanExt = exporter.extension.replace(/^\.+/, '') || 'txt'
      a.download = `${activeDoc.title}-notes.${cleanExt}`
      a.click()
      URL.revokeObjectURL(url)
      onShowToast?.(`已导出 ${exporter.label}`)
    } catch (err) {
      onShowToast?.(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <aside
      className={`drawer drawer-right ${isFloating ? 'is-floating' : ''} ${
        isInteracting ? 'is-interacting' : ''
      } ${open ? '' : 'collapsed'}`}
      inert={!open}
      style={
        isFloating
          ? {
              left: floatingRect.x,
              top: floatingRect.y,
              width: floatingRect.width,
              height: floatingRect.height
            }
          : undefined
      }
    >
      <div className="drawer-inner">
        <div
          className={`drawer-tabs ${isFloating ? 'is-draggable' : ''}`}
          onMouseDown={startFloatingDrag}
          onDoubleClick={(e) => {
            if (!isFloating) return
            const target = e.target as HTMLElement | null
            if (!target?.closest('button')) onResetFloating()
          }}
          title={isFloating ? '拖动移动悬浮窗，双击空白处恢复默认位置与大小' : undefined}
        >
          <button
            className={`drawer-tab-btn ${activeTab === 'tutor' && !activePluginPanel ? 'active' : ''}`}
            onClick={() => {
              setActivePluginTabId(null)
              onTabChange('tutor')
            }}
          >
            问答
          </button>
          <button
            className={`drawer-tab-btn ${activeTab === 'notes' && !activePluginPanel ? 'active' : ''}`}
            onClick={() => {
              setActivePluginTabId(null)
              onTabChange('notes')
            }}
          >
            笔记 ({notes.length})
          </button>
          {pluginPanels.map((panel) => (
            <button
              key={panel.id}
              className={`drawer-tab-btn ${activePluginPanel?.id === panel.id ? 'active' : ''}`}
              onClick={() => setActivePluginTabId(panel.id)}
              title={`${panel.pluginName} · ${panel.title}`}
            >
              {panel.title}
            </button>
          ))}
          <div className="drawer-header-actions">
            {isFloating && (
              <button
                type="button"
                className="icon-btn drawer-header-icon-btn"
                onClick={onResetFloating}
                title="恢复悬浮窗默认位置与大小"
                aria-label="恢复默认位置与大小"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <button
              type="button"
              className={`icon-btn drawer-header-icon-btn ${isFloating ? 'active' : ''}`}
              onClick={onToggleFloating}
              title={isFloating ? '停靠到右侧栏' : '切换为可移动悬浮窗'}
              aria-label={isFloating ? '停靠到右侧栏' : '切换为可移动悬浮窗'}
            >
              {isFloating ? <PanelRight size={13} /> : <Move size={13} />}
            </button>
            {isFloating && (
              <button
                type="button"
                className="icon-btn drawer-header-icon-btn"
                onClick={onCloseDrawer}
                title="关闭悬浮窗"
                aria-label="关闭悬浮窗"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

      <div className="reader-side-split">
      {activePluginPanel ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
          <PluginPanel
            panel={activePluginPanel}
            className="plugin-drawer-panel"
            activeDoc={activeDoc}
            notes={notes}
            onShowToast={onShowToast}
          />
          {pluginCommands.length > 0 && (
            <div style={{ padding: '0 12px 12px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {pluginCommands.map((cmd) => (
                <button
                  key={cmd.id}
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() =>
                    void cmd.run({
                      getActiveDoc: () => activeDoc,
                      getNotes: () => notes,
                      showToast: (msg) => onShowToast?.(msg)
                    })
                  }
                >
                  {cmd.title}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === 'tutor' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div className="tutor-toolbar">
            <div className="tutor-toolbar-row">
              {!isComicDoc && (
                <button
                  className={`icon-btn ${includeFullText ? 'active' : ''}`}
                  style={{ height: 26, fontSize: 'var(--ui-text-12)', flexShrink: 0 }}
                  onClick={() => setIncludeFullText((v) => !v)}
                  title={
                    isSiteMode
                      ? '包含当前页全文（仍检索全站）'
                      : includeFullText
                        ? '短文档可使用全文，长文档自动检索原文'
                        : '使用目录、导读和相关原文片段'
                  }
                >
                  <BookOpen size={13} />
                  <span>{includeFullText ? '自动上下文' : '仅检索'}</span>
                </button>
              )}

              <button
                className={`icon-btn ${enableWebSearch ? 'active' : ''}`}
                style={{ height: 26, fontSize: 'var(--ui-text-12)', flexShrink: 0 }}
                onClick={() => setEnableWebSearch((v) => !v)}
                title="开启后将结合网络资料回答并附带来源"
              >
                <Globe size={13} />
                <span>{enableWebSearch ? '联网' : '联网搜索'}</span>
              </button>

              {open && <SelectMenu
                label="切换模型服务商"
                title="切换当前回答使用的模型服务商"
                value={activeProviderId}
                onChange={onSwitchProvider}
                options={[
                  ...providerOptions(configuredProviders, '可用服务商'),
                  ...providerOptions(otherProviders, '未配置密钥')
                ]}
              />}
            </div>
            <div className="tutor-toolbar-row">
              {open && <SelectMenu
                label="伴读会话"
                title={session?.title || '伴读会话'}
                value={sessionId}
                disabled={loadingSessions || changingSession}
                onChange={selectSession}
                placeholder={loadingSessions ? '正在加载会话…' : '未开始会话'}
                options={sessions.map((item) => ({
                  value: item.id,
                  label: `${item.archivedAt != null ? '已归档 · ' : ''}${item.title || '新会话'}`
                }))}
              />}
              <button className="icon-btn" disabled={!canCreateSession} onClick={() => void updateSessions('create')}
                title="新建会话" aria-label="新建会话">
                <Plus size={13} />
              </button>
              {session && (
                <>
                  <button className="icon-btn" disabled={changingSession} onClick={() => void updateSessions('archive')}
                    title={session.archivedAt != null ? '恢复会话' : '归档会话'}
                    aria-label={session.archivedAt != null ? '恢复会话' : '归档会话'}>
                    {session.archivedAt != null ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                  </button>
                  <button
                    ref={deleteSessionBtnRef}
                    type="button"
                    className={`icon-btn tutor-session-delete${confirmDeleteSession ? ' is-confirming' : ''}`}
                    disabled={changingSession}
                    onClick={() => {
                      if (!confirmDeleteSession) {
                        setConfirmDeleteSession(true)
                        return
                      }
                      setConfirmDeleteSession(false)
                      void updateSessions('delete')
                    }}
                    title={confirmDeleteSession ? '再次点击确认删除此会话' : '删除会话'}
                    aria-label={confirmDeleteSession ? '确认删除会话' : '删除会话'}
                  >
                    <Trash2 size={13} />
                    {confirmDeleteSession && <span>确认删除</span>}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Messages */}
          <div
            className="drawer-content"
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            onScroll={(e) => {
              const el = e.currentTarget
              stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            }}
          >
            {!activeDoc ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)' }}>
                打开文档后即可提问
              </div>
            ) : chatMessages.length === 0 && !isStreaming ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)', lineHeight: 1.65 }}>
                {isComicDoc ? '框选漫画区域附带截图，或在此直接提问。' : '选中正文内容，或在此直接提问。'}
              </div>
            ) : (
              chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  style={{
                    alignSelf: msg.role === 'user' ? 'flex-end' : 'stretch',
                    maxWidth: msg.role === 'user' ? '92%' : '100%',
                    background: msg.role === 'user' ? 'var(--accent-soft)' : 'var(--bg-paper)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 10,
                    padding: '9px 11px'
                  }}
                >
                  {isSiteMode && msg.role === 'user' && msg.docTitle && msg.docId && msg.docId !== activeDoc?.id && (
                    <button
                      type="button"
                      className="tutor-msg-origin"
                      onClick={() => onOpenDocById?.(msg.docId!)}
                      title={`打开「${msg.docTitle}」`}
                    >
                      问于：{msg.docTitle}
                    </button>
                  )}

                  {msg.role === 'user' && msg.quoteText && (
                    <div
                      style={{
                        fontSize: 'var(--ui-text-12)',
                        color: 'var(--text-secondary)',
                        borderLeft: '2px solid var(--accent)',
                        paddingLeft: 8,
                        marginBottom: 6,
                        maxHeight: 68,
                        overflow: 'hidden'
                      }}
                    >
                      {msg.quoteText}
                    </div>
                  )}

                  {msg.role === 'user' && msg.imagePath && (
                    <img
                      src={`moonbeam-asset://${msg.imagePath}`}
                      alt="截图上下文"
                      style={{
                        maxWidth: '100%',
                        maxHeight: 110,
                        borderRadius: 6,
                        marginBottom: 6,
                        display: 'block'
                      }}
                    />
                  )}

                  {msg.role === 'assistant' ? (
                    <>
                      {msg.sources && msg.sources.length > 0 && (
                        <div style={{ marginBottom: 8 }}>
                          <button
                            onClick={() => toggleSources(msg.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 'var(--ui-text-11-5)',
                              color: 'var(--accent)',
                              background: 'var(--accent-soft)',
                              padding: '3px 8px',
                              borderRadius: 6
                            }}
                          >
                            {expandedSourcesMap[msg.id] ? (
                              <ChevronDown size={12} />
                            ) : (
                              <ChevronRight size={12} />
                            )}
                            <span>已检索 {msg.sources.length} 条外部资料</span>
                          </button>

                          {expandedSourcesMap[msg.id] && (
                            <div
                              style={{
                                marginTop: 6,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                padding: 8,
                                borderRadius: 7,
                                background: 'var(--bg-elevated)',
                                border: '1px solid var(--border-subtle)'
                              }}
                            >
                              {msg.sources.map((src, i) => (
                                <button
                                  key={i}
                                  onClick={() => void window.api.openExternal(src.url)}
                                  style={{
                                    textAlign: 'left',
                                    fontSize: 'var(--ui-text-11-5)',
                                    color: 'var(--accent)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 5
                                  }}
                                >
                                  <ExternalLink size={11} style={{ flexShrink: 0 }} />
                                  <span
                                    style={{
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap'
                                    }}
                                  >
                                    {src.title}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <MarkdownView
                        content={msg.content}
                        citationLabels={
                          msg.evidence.length > 0
                            ? Object.fromEntries(msg.evidence.map((ev) => [ev.index, ev.label]))
                            : undefined
                        }
                        onCitationClick={
                          msg.evidence.length > 0
                            ? (idx) => {
                                const hit = msg.evidence.find((ev) => ev.index === idx)
                                if (hit) handleJumpEvidenceItem(msg.id, hit)
                              }
                            : undefined
                        }
                      />
                      {msg.evidence.length > 0 && (
                        <details
                          className="tutor-evidence"
                          open={expandedEvidenceMap[msg.id] || undefined}
                          onToggle={(e) => {
                            const isOpen = e.currentTarget.open
                            setExpandedEvidenceMap((prev) =>
                              prev[msg.id] === isOpen ? prev : { ...prev, [msg.id]: isOpen }
                            )
                          }}
                        >
                          <summary>原文依据 · {msg.evidence.length} 段</summary>
                          {msg.evidence.map((item) => {
                            const fallbackKey = `${msg.id}:${item.index}`
                            const fallbackReason = evidenceFallbackMap[fallbackKey]
                            return (
                              <div key={item.index}>
                                {item.docId ? (
                                  <>
                                    <div className="tutor-evidence-row">
                                      <strong>[原文 {item.index}] {item.label}</strong>
                                      {onJumpToEvidence && (
                                        <button
                                          type="button"
                                          className="btn-secondary btn-sm"
                                          onClick={() => handleJumpEvidenceItem(msg.id, item)}
                                        >
                                          定位
                                        </button>
                                      )}
                                    </div>
                                    {fallbackReason ? (
                                      <div className="tutor-evidence-fallback">
                                        <span>
                                          {fallbackReason === 'removed'
                                            ? '原页面已移除，显示当时摘录'
                                            : '原页面已更新或移除，显示当时摘录'}
                                        </span>
                                        <p>{item.excerpt}</p>
                                      </div>
                                    ) : (
                                      <p>{item.excerpt}</p>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    {item.pageNumber != null && !versionMismatch ? (
                                      <button className="btn-secondary btn-sm" onClick={() => onJumpToPage(item.pageNumber!)}>
                                        原文 {item.index} · {item.label}
                                      </button>
                                    ) : <strong>原文 {item.index} · {item.label}</strong>}
                                    <p>{item.excerpt}</p>
                                  </>
                                )}
                              </div>
                            )
                          })}
                        </details>
                      )}
                      {msg.usage && (
                        <div className="tutor-usage" title={msg.usage.model}>
                          输入 {msg.usage.inputTokens.toLocaleString()} token · 缓存 {msg.usage.cachedInputTokens?.toLocaleString() ?? '服务商未报告'}
                          {msg.usage.outputTokens != null && ` · 输出 ${msg.usage.outputTokens.toLocaleString()}`}
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                        <button
                          className="btn-secondary btn-sm"
                          onClick={() =>
                            void onSaveNote({
                              anchor: null,
                              quoteText: msg.quoteText,
                              imagePath: msg.imagePath,
                              highlightColor: 'green',
                              contentMd: msg.content
                            })
                          }
                        >
                          <BookmarkPlus size={12} />
                          <span>收进笔记</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: 'var(--ui-text-13-5)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                      {msg.content}
                    </div>
                  )}
                </div>
              ))
            )}

            {isStreaming && (
              <div
                style={{
                  background: 'var(--bg-paper)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 10,
                  padding: '9px 11px'
                }}
              >
                {streamingStatus && (
                  <div style={{ fontSize: 'var(--ui-text-12)', color: 'var(--accent)', marginBottom: 6 }}>
                    {streamingStatus}
                  </div>
                )}
                {streamingSources.length > 0 && (
                  <div style={{ fontSize: 'var(--ui-text-11-5)', color: 'var(--accent)', marginBottom: 6 }}>
                    已检索 {streamingSources.length} 条外部资料
                  </div>
                )}
                {streamingText ? (
                  <MarkdownView content={streamingText} />
                ) : (
                  <div style={{ fontSize: 'var(--ui-text-12-5)', color: 'var(--text-muted)' }}>生成中…</div>
                )}
              </div>
            )}

            {chatError && (
              <div
                style={{
                  fontSize: 'var(--ui-text-12-5)',
                  color: 'var(--danger)',
                  background: 'var(--danger-soft)',
                  padding: '8px 10px',
                  borderRadius: 8
                }}
              >
                {chatError}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Composer */}
          <div
            style={{
              padding: 10,
              borderTop: '1px solid var(--border-subtle)',
              background: 'var(--bg-paper)'
            }}
          >
            {isSiteMode && activeDoc && (
              <div
                className="tutor-composer-page"
                title={activeSite ? `${activeSite.title} · ${activeDoc.title}` : activeDoc.title}
              >
                当前页：{activeDoc.title}
              </div>
            )}

            {attachedContext && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 8px',
                  marginBottom: 8,
                  borderRadius: 7,
                  background: 'var(--accent-soft)',
                  fontSize: 'var(--ui-text-12)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  {attachedContext.imagePath && (
                    <img
                      src={`moonbeam-asset://${attachedContext.imagePath}`}
                      alt="截图"
                      style={{ width: 32, height: 24, objectFit: 'cover', borderRadius: 4 }}
                    />
                  )}
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: 'var(--text-primary)'
                    }}
                  >
                    {attachedContext.quoteText
                      ? `引用：${attachedContext.quoteText}`
                      : '已附带框选截图'}
                  </span>
                </div>
                <button onClick={onClearAttachedContext} title="移除引用">
                  <X size={13} />
                </button>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
              <textarea
                ref={composerRef}
                className="form-textarea"
                rows={2}
                placeholder={readOnly
                  ? session?.archivedAt != null ? '会话已归档，恢复后可继续' : '文档版本已变化，请开启新会话'
                  : '输入问题…'}
                disabled={!activeDoc || !chatReady || readOnly || isStreaming}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void handleSend()
                  }
                }}
                style={{ resize: 'none', padding: '7px 9px' }}
              />
              {isStreaming ? (
                <button className="btn-secondary" style={{ height: 36, padding: '0 12px' }} onClick={handleStop} aria-label="停止回答">
                  <Square size={14} />
                </button>
              ) : (
                <button
                  className="btn-primary"
                  style={{ height: 36, padding: '0 12px' }}
                  disabled={!activeDoc || !chatReady || readOnly || !input.trim()}
                  onClick={() => void handleSend()}
                  aria-label="发送问题"
                >
                  <Send size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 12px',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 'var(--ui-text-12)'
            }}
          >
            <span style={{ color: 'var(--text-muted)' }}>文档笔记</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {pluginNoteExporters.map((exp) => (
                <button
                  key={exp.id}
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={!activeDoc}
                  onClick={() => void triggerCustomNoteExport(exp)}
                  title={exp.label}
                >
                  <Download size={12} />
                  <span>{exp.extension.toUpperCase()}</span>
                </button>
              ))}
              <button
                className="btn-secondary btn-sm"
                disabled={!activeDoc}
                onClick={() => void onExportNotes()}
              >
                <Download size={13} />
                <span>导出 .md</span>
              </button>
            </div>
          </div>

          <div className="drawer-content" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {!activeDoc ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)' }}>请先打开文档。</div>
            ) : notes.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)', lineHeight: 1.65 }}>
                暂无笔记
              </div>
            ) : (
              notes.map((note) => {
                const isFocused = focusedNoteId === note.id
                const isEditing = editingNoteId === note.id
                const swatch = HIGHLIGHT_COLOR_MAP[note.highlightColor]?.swatch ?? HIGHLIGHT_COLOR_MAP.amber.swatch
                return (
                  <div
                    key={note.id}
                    style={{
                      background: 'var(--bg-paper)',
                      border: `1px solid ${isFocused ? 'var(--accent)' : 'var(--border-subtle)'}`,
                      borderLeft: `4px solid ${swatch}`,
                      borderRadius: 9,
                      padding: 10
                    }}
                  >
                    {note.quoteText && (
                      <div
                        style={{
                          fontSize: 'var(--ui-text-12)',
                          color: 'var(--text-secondary)',
                          marginBottom: 6,
                          paddingBottom: 6,
                          borderBottom: '1px dashed var(--border-subtle)',
                          lineHeight: 1.5
                        }}
                      >
                        “{note.quoteText}”
                      </div>
                    )}

                    {note.imagePath && (
                      <img
                        src={`moonbeam-asset://${note.imagePath}`}
                        alt="截图笔记"
                        style={{
                          maxWidth: '100%',
                          maxHeight: 130,
                          borderRadius: 6,
                          marginBottom: 8,
                          display: 'block'
                        }}
                      />
                    )}

                    {isEditing ? (
                      <div>
                        <textarea
                          className="form-textarea"
                          rows={4}
                          value={editingNoteText}
                          onChange={(e) => setEditingNoteText(e.target.value)}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 }}>
                          <button
                            className="btn-secondary btn-sm"
                            onClick={() => setEditingNoteId(null)}
                          >
                            取消
                          </button>
                          <button
                            className="btn-primary btn-sm"
                            onClick={async () => {
                              await onUpdateNote(note.id, { contentMd: editingNoteText })
                              setEditingNoteId(null)
                            }}
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        onDoubleClick={() => {
                          setEditingNoteId(note.id)
                          setEditingNoteText(note.contentMd)
                        }}
                        title="双击编辑笔记"
                      >
                        <MarkdownView content={note.contentMd} />
                      </div>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginTop: 8,
                        paddingTop: 6,
                        borderTop: '1px solid var(--border-subtle)',
                        fontSize: 'var(--ui-text-11-5)',
                        color: 'var(--text-muted)'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <div className="color-dots" title="更换标记颜色">
                          {HIGHLIGHT_COLORS.map((c) => (
                            <button
                              key={c.id}
                              className={`color-dot ${c.id} ${
                                note.highlightColor === c.id ? 'selected' : ''
                              }`}
                              style={{ width: 12, height: 12 }}
                              onClick={() => void onUpdateNote(note.id, { highlightColor: c.id })}
                              title={c.label}
                              aria-label={c.label}
                            />
                          ))}
                        </div>
                        {note.anchor && !note.imagePath && (
                          <div className="mark-style-toggle" title="切换高亮 / 下划线">
                            <button
                              type="button"
                              className={`mark-style-btn ${
                                note.markStyle !== 'underline' ? 'active' : ''
                              }`}
                              onClick={() => void onUpdateNote(note.id, { markStyle: 'highlight' })}
                              title="荧光高亮"
                              aria-label="荧光高亮"
                            >
                              <Highlighter size={11} />
                            </button>
                            <button
                              type="button"
                              className={`mark-style-btn ${
                                note.markStyle === 'underline' ? 'active' : ''
                              }`}
                              onClick={() => void onUpdateNote(note.id, { markStyle: 'underline' })}
                              title="下划线"
                              aria-label="下划线"
                            >
                              <Underline size={11} />
                            </button>
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {note.anchor && (
                          <button
                            className="icon-btn"
                            style={{ height: 24, fontSize: 'var(--ui-text-11-5)', padding: '0 6px' }}
                            onClick={() => onJumpToNote(note)}
                            title="跳回原文位置并高亮闪烁"
                          >
                            <MapPin size={12} />
                            <span>定位</span>
                          </button>
                        )}
                        <button
                          className="icon-btn"
                          style={{ height: 24, padding: '0 6px' }}
                          onClick={() => void onDeleteNote(note.id)}
                          title="删除笔记"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}
        {dock}
      </div>
      </div>

      {isFloating &&
        open &&
        FLOATING_RESIZE_DIRS.map((dir) => (
          <div
            key={dir}
            className={`floating-resize-handle dir-${dir}`}
            onMouseDown={(e) => startFloatingResize(dir, e)}
          />
        ))}
    </aside>
  )
}
