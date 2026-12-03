import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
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
  CustomPrompts,
  DocChunk,
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  ModelProviderProfile,
  NoteMarkStyle,
  NoteRecord,
  SearchSource,
  TocItem
} from '../../../shared/types'
import {
  buildTutorMessages,
  FULL_TEXT_CONTEXT_CHAR_LIMIT,
  getFormattedFullTextLength
} from '../engine/prompts'
import {
  clampFloatingRect,
  resizeFloatingRect,
  type FloatingDrawerRect,
  type ResizeDirection
} from '../engine/workspaceLayout'
import { MarkdownView } from './MarkdownView'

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
  toc: TocItem[]
  chunks: DocChunk[]
  currentPdfPage?: number
  customPrompts: CustomPrompts
  activeProviderId: string
  modelProviders: ModelProviderProfile[]
  onSwitchProvider: (providerId: string) => void
  notes: NoteRecord[]
  focusedNoteId: string | null
  chatMessages: ChatMessage[]
  attachedContext: AttachedTutorContext | null
  onClearAttachedContext: () => void
  onChatSaved: (msg: ChatMessage) => void
  onClearChat: () => void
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
}

export const RightDrawer: React.FC<RightDrawerProps> = ({
  open,
  activeTab,
  onTabChange,
  activeDoc,
  toc,
  chunks,
  currentPdfPage,
  customPrompts,
  activeProviderId,
  modelProviders,
  onSwitchProvider,
  notes,
  focusedNoteId,
  chatMessages,
  attachedContext,
  onClearAttachedContext,
  onChatSaved,
  onClearChat,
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
  onCloseDrawer
}) => {
  const [input, setInput] = useState('')
  const [enableWebSearch, setEnableWebSearch] = useState(false)
  const [includeFullText, setIncludeFullText] = useState(true)
  const [isInteracting, setIsInteracting] = useState(false)
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingStatus, setStreamingStatus] = useState('')
  const [streamingSources, setStreamingSources] = useState<SearchSource[]>([])
  const [chatError, setChatError] = useState<string | null>(null)
  const [expandedSourcesMap, setExpandedSourcesMap] = useState<Record<string, boolean>>({})

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [editingNoteText, setEditingNoteText] = useState('')

  const activeReqRef = useRef<string | null>(null)
  const sendingRef = useRef(false)
  const sendEpochRef = useRef(0)
  const streamingTextRef = useRef('')
  const streamingSourcesRef = useRef<SearchSource[]>([])
  const chatEndRef = useRef<HTMLDivElement>(null)
  const activeDocIdRef = useRef<string | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const pendingSaveMetaRef = useRef<{
    docId: string | null
    quoteText: string | null
    imagePath: string | null
  }>({
    docId: null,
    quoteText: null,
    imagePath: null
  })

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      if (activeReqRef.current) {
        void window.api.abortLlmStream(activeReqRef.current)
        activeReqRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    activeDocIdRef.current = activeDoc?.id ?? null
    sendEpochRef.current += 1
    sendingRef.current = false
    if (activeReqRef.current) {
      void window.api.abortLlmStream(activeReqRef.current)
      activeReqRef.current = null
    }
    streamingTextRef.current = ''
    streamingSourcesRef.current = []
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus('')
    setStreamingSources([])
    setChatError(null)
  }, [activeDoc?.id])

  useEffect(() => {
    const scroller = chatEndRef.current?.closest('.drawer-content') as HTMLElement | null
    if (scroller) {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' })
    }
  }, [chatMessages, streamingText])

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
        const meta = pendingSaveMetaRef.current
        const docId = meta.docId ?? activeDocIdRef.current
        const finalContent = ev.fullText || streamingTextRef.current
        const finalSources = ev.sources ?? streamingSourcesRef.current
        activeReqRef.current = null
        sendingRef.current = false
        streamingTextRef.current = ''
        streamingSourcesRef.current = []
        setIsStreaming(false)
        setStreamingText('')
        setStreamingStatus('')
        setStreamingSources([])

        if (docId && finalContent.trim()) {
          void window.api
            .addChatMessage({
              docId,
              role: 'assistant',
              content: finalContent,
              quoteText: meta.quoteText,
              imagePath: meta.imagePath,
              sources: finalSources
            })
            .then((saved) => {
              if (activeDocIdRef.current === docId) onChatSaved(saved)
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

  const handleStop = (): void => {
    sendEpochRef.current += 1
    if (activeReqRef.current) {
      void window.api.abortLlmStream(activeReqRef.current)
      activeReqRef.current = null
    }
    const partial = streamingTextRef.current.trim()
    const partialSources = streamingSourcesRef.current
    const meta = pendingSaveMetaRef.current
    const docId = meta.docId ?? activeDocIdRef.current

    sendingRef.current = false
    streamingTextRef.current = ''
    streamingSourcesRef.current = []
    setIsStreaming(false)
    setStreamingText('')
    setStreamingStatus('')
    setStreamingSources([])

    if (docId && partial) {
      void window.api
        .addChatMessage({
          docId,
          role: 'assistant',
          content: partial,
          quoteText: meta.quoteText,
          imagePath: meta.imagePath,
          sources: partialSources
        })
        .then((saved) => {
          if (activeDocIdRef.current === docId) onChatSaved(saved)
        })
    }
  }

  const handleClearChatClick = (): void => {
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

  const handleSend = async (): Promise<void> => {
    const question = input.trim()
    if (!activeDoc || !question || isStreaming || sendingRef.current) return

    sendingRef.current = true
    const targetDocId = activeDoc.id
    const epoch = ++sendEpochRef.current

    setChatError(null)
    const attachedQuote = attachedContext?.quoteText ?? null
    const attachedImage = attachedContext?.imagePath ?? null
    const priorExplanation = attachedContext?.aiExplanation
      ? `\n\n[先前解释]\n${attachedContext.aiExplanation}`
      : ''

    try {
      // Persist user message first
      const userSaved = await window.api.addChatMessage({
        docId: targetDocId,
        role: 'user',
        content: question,
        quoteText: attachedQuote,
        imagePath: attachedImage
      })
      if (epoch !== sendEpochRef.current || activeDocIdRef.current !== targetDocId) {
        sendingRef.current = false
        return
      }
      onChatSaved(userSaved)
      setInput('')
      onClearAttachedContext()

      const formattedDocChars = getFormattedFullTextLength(chunks)
      const canUseFullTextDirect =
        includeFullText && chunks.length > 0 && formattedDocChars <= FULL_TEXT_CONTEXT_CHAR_LIMIT

      // Local FTS5 retrieval (skipped when the whole document fits cleanly into prompt context)
      const querySeed = `${question} ${attachedQuote ?? ''}`.trim()
      const retrievedChunks = canUseFullTextDirect
        ? []
        : await window.api.searchDocChunks(targetDocId, querySeed, 5).catch(() => [])

      if (epoch !== sendEpochRef.current || activeDocIdRef.current !== targetDocId) {
        sendingRef.current = false
        return
      }

      const messages = buildTutorMessages({
        docTitle: activeDoc.title,
        outlineMd: activeDoc.outlineMd,
        toc,
        allChunks: chunks,
        currentPage: currentPdfPage,
        includeFullText,
        attachedQuote: attachedQuote ? `${attachedQuote}${priorExplanation}` : priorExplanation || null,
        hasImage: Boolean(attachedImage),
        retrievedChunks,
        history: chatMessages,
        userQuestion: question,
        customPrompts
      })

      const requestId = `tutor-${crypto.randomUUID()}`
      activeReqRef.current = requestId
      pendingSaveMetaRef.current = {
        docId: targetDocId,
        quoteText: attachedQuote,
        imagePath: attachedImage
      }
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
        imagePath: attachedImage,
        enableWebSearch,
        searchQuery: `${activeDoc.title} ${question}`.slice(0, 180)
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

  const toggleSources = (id: string): void => {
    setExpandedSourcesMap((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const isProviderConfigured = (p: ModelProviderProfile): boolean =>
    p.hasApiKey || isLocalModelEndpoint(p.baseUrl)
  const configuredProviders = modelProviders.filter(
    (p) => isProviderConfigured(p) || p.id === activeProviderId
  )
  const otherProviders = modelProviders.filter(
    (p) => !isProviderConfigured(p) && p.id !== activeProviderId
  )
  const totalDocChars = useMemo(() => getFormattedFullTextLength(chunks), [chunks])
  const isOverFullTextLimit = totalDocChars > FULL_TEXT_CONTEXT_CHAR_LIMIT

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
            className={`drawer-tab-btn ${activeTab === 'tutor' ? 'active' : ''}`}
            onClick={() => onTabChange('tutor')}
          >
            问答
          </button>
          <button
            className={`drawer-tab-btn ${activeTab === 'notes' ? 'active' : ''}`}
            onClick={() => onTabChange('notes')}
          >
            笔记 ({notes.length})
          </button>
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
      {activeTab === 'tutor' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {/* Chat Header Toolbar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
              padding: '8px 12px',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 12
            }}
          >
            <button
              className={`icon-btn ${includeFullText ? 'active' : ''}`}
              style={{ height: 26, fontSize: 12, flexShrink: 0 }}
              onClick={() => setIncludeFullText((v) => !v)}
              title={
                includeFullText
                  ? isOverFullTextLimit
                    ? '文档较长，当前自动降级为「目录 + 导读 + 当前页周边 + 检索片段」'
                    : '已开启：将完整文档作为上下文发送给模型（短中篇可完整理解全文）'
                  : '当前仅使用导读与本地关键词检索片段，点击开启全文上下文'
              }
            >
              <BookOpen size={13} />
              <span>{includeFullText ? (isOverFullTextLimit ? '分段' : '全文') : '仅检索'}</span>
            </button>

            <button
              className={`icon-btn ${enableWebSearch ? 'active' : ''}`}
              style={{ height: 26, fontSize: 12, flexShrink: 0 }}
              onClick={() => setEnableWebSearch((v) => !v)}
              title="开启后将结合网络资料回答并附带来源"
            >
              <Globe size={13} />
              <span>{enableWebSearch ? '联网' : '联网搜索'}</span>
            </button>

            <select
              className="tutor-provider-select"
              value={activeProviderId}
              onChange={(e) => onSwitchProvider(e.target.value)}
              aria-label="切换模型服务商"
              title="切换当前回答使用的模型服务商"
            >
              <optgroup label="可用服务商">
                {configuredProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} · {p.model || '未填模型'}
                  </option>
                ))}
              </optgroup>
              {otherProviders.length > 0 && (
                <optgroup label="未配置密钥">
                  {otherProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} · {p.model || '未填模型'}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            {(chatMessages.length > 0 || isStreaming) && (
              <button
                className="icon-btn"
                style={{ height: 26, fontSize: 12, flexShrink: 0 }}
                onClick={handleClearChatClick}
                title="清空当前文档对话历史"
              >
                <Trash2 size={13} />
                <span>清空</span>
              </button>
            )}
          </div>

          {/* Messages */}
          <div className="drawer-content" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {!activeDoc ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                打开文档后即可提问
              </div>
            ) : chatMessages.length === 0 && !isStreaming ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.65 }}>
                选中正文内容，或在此直接提问。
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
                  {msg.quoteText && (
                    <div
                      style={{
                        fontSize: 12,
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

                  {msg.imagePath && (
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
                              fontSize: 11.5,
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
                                    fontSize: 11.5,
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

                      <MarkdownView content={msg.content} />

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
                    <div style={{ fontSize: 13.5, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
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
                  <div style={{ fontSize: 12, color: 'var(--accent)', marginBottom: 6 }}>
                    {streamingStatus}
                  </div>
                )}
                {streamingSources.length > 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--accent)', marginBottom: 6 }}>
                    已检索 {streamingSources.length} 条外部资料
                  </div>
                )}
                {streamingText ? (
                  <MarkdownView content={streamingText} />
                ) : (
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>生成中…</div>
                )}
              </div>
            )}

            {chatError && (
              <div
                style={{
                  fontSize: 12.5,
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
                  fontSize: 12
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
                className="form-textarea"
                rows={2}
                placeholder={activeDoc ? '输入问题…' : '请先打开文档'}
                disabled={!activeDoc}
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
                <button className="btn-secondary" style={{ height: 36, padding: '0 12px' }} onClick={handleStop}>
                  <Square size={14} />
                </button>
              ) : (
                <button
                  className="btn-primary"
                  style={{ height: 36, padding: '0 12px' }}
                  disabled={!activeDoc || !input.trim()}
                  onClick={() => void handleSend()}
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
              fontSize: 12
            }}
          >
            <span style={{ color: 'var(--text-muted)' }}>文档笔记</span>
            <button
              className="btn-secondary btn-sm"
              disabled={!activeDoc}
              onClick={() => void onExportNotes()}
            >
              <Download size={13} />
              <span>导出 .md</span>
            </button>
          </div>

          <div className="drawer-content" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {!activeDoc ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>请先打开文档。</div>
            ) : notes.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.65 }}>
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
                          fontSize: 12,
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
                        fontSize: 11.5,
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
                            style={{ height: 24, fontSize: 11.5, padding: '0 6px' }}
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
