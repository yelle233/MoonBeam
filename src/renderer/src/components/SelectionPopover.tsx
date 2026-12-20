import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookmarkPlus, Highlighter, PanelRight, Send, Square, Underline } from 'lucide-react'
import { HIGHLIGHT_COLORS } from '../../../shared/highlightColors'
import type { CustomPrompts, DocChunk, DocFormat, DocumentAnchor, DocumentEvidence, HighlightColor, NoteMarkStyle, SiteTocSummary } from '../../../shared/types'
import {
  buildExplainMessages,
  buildPopoverFollowupMessages,
  buildTranslateMessages,
  buildVisionFormulaMessages,
  buildVisionTranslateMessages
} from '../engine/prompts'
import {
  buildTranslationCacheKey,
  getCachedTranslation,
  setCachedTranslation
} from '../engine/translationCache'
import type { RegisteredPopoverAction } from '../engine/pluginRuntime'
import { MarkdownView } from './MarkdownView'

export interface PopoverSelectionPayload {
  kind: 'text' | 'capture'
  quote: string
  anchor: DocumentAnchor
  surroundingTranslate: string
  surroundingExplain: string
  imagePath?: string
  imageDataUrl?: string
  flowCaptureBox?: { left: number; top: number; width: number; height: number }
  captureAnchor?: {
    element: HTMLElement
    rect: { left: number; top: number; width: number; height: number }
    normalized?: boolean
  }
  textRange?: { range: Range; content: HTMLElement }
  rect: { left: number; top: number; right: number; bottom: number }
}

function getVisibleTextRect(range: Range, content: HTMLElement, stage: HTMLElement): PopoverSelectionPayload['rect'] | null {
  if (range.collapsed || !content.isConnected || !content.contains(range.commonAncestorContainer)) return null
  const viewport = stage.getBoundingClientRect()
  const right = Math.min(window.innerWidth, viewport.left + stage.clientWidth)
  const bottom = Math.min(window.innerHeight, viewport.top + stage.clientHeight)
  let visible: PopoverSelectionPayload['rect'] | null = null

  for (const rect of range.getClientRects()) {
    const clipped = {
      left: Math.max(0, viewport.left, rect.left),
      top: Math.max(0, viewport.top, rect.top),
      right: Math.min(right, rect.right),
      bottom: Math.min(bottom, rect.bottom)
    }
    if (clipped.right <= clipped.left || clipped.bottom <= clipped.top) continue
    visible = visible ? {
      left: Math.min(visible.left, clipped.left),
      top: Math.min(visible.top, clipped.top),
      right: Math.max(visible.right, clipped.right),
      bottom: Math.max(visible.bottom, clipped.bottom)
    } : clipped
  }
  return visible
}

function getVisibleCaptureRect(
  capture: NonNullable<PopoverSelectionPayload['captureAnchor']>,
  stage: HTMLElement
): PopoverSelectionPayload['rect'] | null {
  if (!capture.element.isConnected) return null
  const element = capture.element.getBoundingClientRect()
  const left = capture.normalized
    ? element.left + capture.rect.left * element.width
    : element.left + capture.rect.left - stage.scrollLeft
  const top = capture.normalized
    ? element.top + capture.rect.top * element.height
    : element.top + capture.rect.top - stage.scrollTop
  const width = capture.normalized ? capture.rect.width * element.width : capture.rect.width
  const height = capture.normalized ? capture.rect.height * element.height : capture.rect.height
  const viewport = stage.getBoundingClientRect()
  const right = Math.min(window.innerWidth, viewport.left + stage.clientWidth)
  const bottom = Math.min(window.innerHeight, viewport.top + stage.clientHeight)
  const visible = {
    left: Math.max(0, viewport.left, left),
    top: Math.max(0, viewport.top, top),
    right: Math.min(right, left + width),
    bottom: Math.min(bottom, top + height)
  }
  return visible.right > visible.left && visible.bottom > visible.top ? visible : null
}

interface PopoverTurn {
  role: 'user' | 'assistant'
  content: string
  evidence?: DocumentEvidence[]
}

interface SelectionPopoverProps {
  docId: string
  docTitle: string
  docFormat?: DocFormat
  siteId?: string | null
  outlineMd: string | null
  onJumpToEvidence?: (ev: DocumentEvidence) => Promise<{ ok: boolean; reason?: 'removed' | 'changed' }>
  customPrompts: CustomPrompts
  defaultMarkStyle: NoteMarkStyle
  selection: PopoverSelectionPayload
  pluginActions?: RegisteredPopoverAction[]
  onClose: () => void
  onSaveNote: (params: {
    anchor: DocumentAnchor
    quoteText: string | null
    imagePath: string | null
    highlightColor: HighlightColor
    markStyle: NoteMarkStyle
    contentMd: string
  }) => Promise<void>
  onMoveToSidebar: (params: {
    quoteText: string | null
    imagePath: string | null
    aiExplanation?: string
  }) => void
}

type PopoverMode = 'idle' | 'translate' | 'explain' | 'vision' | 'vision-translate' | 'ask' | 'note' | 'plugin'

export const SelectionPopover: React.FC<SelectionPopoverProps> = ({
  docId,
  docTitle,
  docFormat,
  siteId,
  outlineMd,
  onJumpToEvidence,
  customPrompts,
  defaultMarkStyle,
  selection,
  pluginActions = [],
  onClose,
  onSaveNote,
  onMoveToSidebar
}) => {
  const popRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const activeReqRef = useRef<string | null>(null)
  const streamingAccRef = useRef('')
  const activeEvidenceRef = useRef<DocumentEvidence[] | undefined>(undefined)
  const pendingTranslateKeyRef = useRef<{ requestId: string; cacheKey: string } | null>(null)

  const [mode, setMode] = useState<PopoverMode>('idle')
  const [activePluginActionId, setActivePluginActionId] = useState<string | null>(null)
  const [pluginRunning, setPluginRunning] = useState(false)
  const [turns, setTurns] = useState<PopoverTurn[]>([])
  const [streamingReply, setStreamingReply] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [followUpInput, setFollowUpInput] = useState('')
  const [noteInput, setNoteInput] = useState('')
  const [hlColor, setHlColor] = useState<HighlightColor>('amber')
  const [markStyle, setMarkStyle] = useState<NoteMarkStyle>(defaultMarkStyle)
  const [savedNotice, setSavedNotice] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // Abort active stream if selection changes or unmounts
  useEffect(() => {
    setMode('idle')
    setActivePluginActionId(null)
    setPluginRunning(false)
    setTurns([])
    setStreamingReply('')
    streamingAccRef.current = ''
    setIsStreaming(false)
    setErrorMsg(null)
    setFollowUpInput('')
    setMarkStyle(defaultMarkStyle)
    setNoteInput('')
    setSavedNotice(false)
    pendingTranslateKeyRef.current = null

    return () => {
      if (activeReqRef.current) {
        void window.api.abortLlmStream(activeReqRef.current)
        activeReqRef.current = null
      }
      pendingTranslateKeyRef.current = null
    }
  }, [selection])

  // Subscribe to LLM stream events for active popover request
  useEffect(() => {
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== activeReqRef.current) return
      if (ev.type === 'delta') {
        streamingAccRef.current += ev.delta
        setStreamingReply(streamingAccRef.current)
      } else if (ev.type === 'done') {
        const finalText = ev.fullText || streamingAccRef.current
        const translatePending = pendingTranslateKeyRef.current
        pendingTranslateKeyRef.current = null
        activeReqRef.current = null
        streamingAccRef.current = ''
        setIsStreaming(false)
        setStreamingReply('')
        const evList = activeEvidenceRef.current
        activeEvidenceRef.current = undefined
        if (finalText.trim()) {
          if (translatePending && translatePending.requestId === ev.requestId) {
            setCachedTranslation(translatePending.cacheKey, finalText)
          }
          setTurns((prev) => [...prev, { role: 'assistant', content: finalText, ...(evList?.length ? { evidence: evList } : {}) }])
        }
      } else if (ev.type === 'error') {
        pendingTranslateKeyRef.current = null
        activeReqRef.current = null
        streamingAccRef.current = ''
        activeEvidenceRef.current = undefined
        setIsStreaming(false)
        setStreamingReply('')
        setErrorMsg(ev.error)
      }
    })
    return unsub
  }, [])

  // Auto-scroll Q&A thread inside popover
  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
    }
  }, [turns, streamingReply])

  useLayoutEffect(() => {
    const el = popRef.current
    if (!el) return
    const textRange = selection.textRange
    const captureAnchor = selection.captureAnchor
    const trackedElement = textRange?.content ?? captureAnchor?.element
    const stage = trackedElement?.closest<HTMLElement>('.reader-stage')
    let frame = 0

    const update = (): void => {
      frame = 0
      const rect = !stage ? selection.rect
        : textRange ? getVisibleTextRect(textRange.range, textRange.content, stage)
        : captureAnchor ? getVisibleCaptureRect(captureAnchor, stage)
        : selection.rect
      if (!rect) {
        setPos(null)
        return
      }
      const margin = 12
      const width = el.offsetWidth
      const height = el.offsetHeight
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
      const below = rect.bottom + 8
      const above = rect.top - height - 8
      const bottomLimit = window.innerHeight - height - margin
      const top = below <= bottomLimit ? below : above >= margin ? above : Math.max(margin, bottomLimit)
      setPos((current) => current?.left === left && current.top === top ? current : { left, top })
    }

    const scheduleUpdate = (): void => {
      if (!frame) frame = requestAnimationFrame(update)
    }

    update()
    const resize = new ResizeObserver(scheduleUpdate)
    resize.observe(el)
    if (trackedElement && stage) {
      resize.observe(trackedElement)
      resize.observe(stage)
      stage.addEventListener('scroll', scheduleUpdate, { passive: true })
    }
    window.addEventListener('resize', scheduleUpdate)
    return () => {
      resize.disconnect()
      stage?.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
      cancelAnimationFrame(frame)
    }
  }, [selection])

  const stopActiveStream = (): void => {
    pendingTranslateKeyRef.current = null
    if (activeReqRef.current) {
      void window.api.abortLlmStream(activeReqRef.current)
      activeReqRef.current = null
    }
    if (streamingAccRef.current.trim()) {
      const partial = streamingAccRef.current
      const evList = activeEvidenceRef.current
      setTurns((prev) => [...prev, { role: 'assistant', content: partial, ...(evList?.length ? { evidence: evList } : {}) }])
    }
    streamingAccRef.current = ''
    activeEvidenceRef.current = undefined
    setStreamingReply('')
    setIsStreaming(false)
  }

  const runInitialAction = async (
    targetMode: 'translate' | 'explain' | 'vision' | 'vision-translate'
  ): Promise<void> => {
    stopActiveStream()
    const requestId = `pop-${crypto.randomUUID()}`
    activeReqRef.current = requestId
    streamingAccRef.current = ''
    setMode(targetMode)
    setTurns([])
    setStreamingReply('')
    setErrorMsg(null)
    setSavedNotice(false)
    setIsStreaming(true)

    window.dispatchEvent(
      new CustomEvent('moonbeam:popover-action', {
        detail: {
          mode: targetMode,
          quote: selection.quote,
          docId,
          docTitle
        }
      })
    )

    if (targetMode === 'translate') {
      const cacheKey = buildTranslationCacheKey({
        docId,
        quote: selection.quote,
        surrounding: selection.surroundingTranslate,
        customPrompt: customPrompts.translate
      })
      const cached = getCachedTranslation(cacheKey)
      if (cached) {
        pendingTranslateKeyRef.current = null
        activeReqRef.current = null
        setIsStreaming(false)
        setTurns([{ role: 'assistant', content: cached }])
        return
      }
      pendingTranslateKeyRef.current = { requestId, cacheKey }
      await window.api.startLlmStream({
        requestId,
        useFastModel: true,
        messages: buildMessagesTranslate()
      })
    } else if (targetMode === 'explain') {
      await window.api.startLlmStream({
        requestId,
        useFastModel: false,
        messages: buildExplainMessages(
          docTitle,
          outlineMd,
          selection.quote,
          selection.surroundingExplain,
          customPrompts
        )
      })
    } else if (targetMode === 'vision-translate') {
      await window.api.startLlmStream({
        requestId,
        useFastModel: false,
        imagePath: selection.imagePath ?? null,
        imageBase64: selection.imageDataUrl ?? null,
        messages: buildVisionTranslateMessages(docTitle, customPrompts, docFormat)
      })
    } else {
      await window.api.startLlmStream({
        requestId,
        useFastModel: false,
        imagePath: selection.imagePath ?? null,
        imageBase64: selection.imageDataUrl ?? null,
        messages: buildVisionFormulaMessages(docTitle, outlineMd, undefined, customPrompts)
      })
    }
  }

  const buildMessagesTranslate = () =>
    buildTranslateMessages(selection.quote, selection.surroundingTranslate, customPrompts)

  const handleSendFollowUp = async (): Promise<void> => {
    const question = followUpInput.trim()
    if (!question || isStreaming || activeReqRef.current) return

    const requestId = `pop-ask-${crypto.randomUUID()}`
    activeReqRef.current = requestId
    streamingAccRef.current = ''
    setStreamingReply('')
    setIsStreaming(true)

    const priorTurns = [...turns]
    const alreadyDescribedImage = priorTurns.some((t) => t.role === 'assistant' && t.content.trim().length > 0)
    setFollowUpInput('')
    setErrorMsg(null)
    setSavedNotice(false)
    setTurns((prev) => [...prev, { role: 'user', content: question }])

    const querySeed = `${question} ${selection.quote}`.trim()
    let retrievedChunks: Array<DocChunk & { docTitle?: string }> = []
    let siteToc: SiteTocSummary | null = null
    if (siteId) {
      const [hits, toc] = await Promise.all([
        window.api.searchSiteChunks(siteId, querySeed, 5).catch(() => []),
        window.api.getSiteTocSummary(siteId, querySeed).catch(() => null)
      ])
      if (activeReqRef.current !== requestId) return
      retrievedChunks = hits
      siteToc = toc
      activeEvidenceRef.current = hits.map((hit, idx) => ({
        index: idx + 1,
        chunkIndex: hit.chunkIndex,
        pageNumber: hit.pageNumber ?? null,
        label: hit.headingPath ? `${hit.docTitle} · ${hit.headingPath}` : hit.docTitle,
        excerpt: hit.content.slice(0, 240),
        docId: hit.docId,
        docTitle: hit.docTitle,
        headingPath: hit.headingPath ?? null
      }))
    } else {
      const hits = await window.api.searchDocChunks(docId, querySeed, 3).catch(() => [])
      if (activeReqRef.current !== requestId) return
      activeEvidenceRef.current = undefined
      retrievedChunks = hits
    }

    const messages = buildPopoverFollowupMessages({
      docTitle,
      outlineMd,
      quote: selection.quote,
      surroundingText: selection.surroundingExplain || selection.surroundingTranslate,
      hasImage: Boolean(selection.imagePath || selection.imageDataUrl),
      retrievedChunks,
      turns: priorTurns,
      userQuestion: question,
      customPrompts,
      siteMode: Boolean(siteId),
      siteToc
    })

    await window.api.startLlmStream({
      requestId,
      useFastModel: false,
      imagePath: alreadyDescribedImage ? null : selection.imagePath ?? null,
      imageBase64: alreadyDescribedImage ? null : selection.imageDataUrl ?? null,
      messages
    })
  }

  const latestAssistantAnswer = (): string => {
    if (streamingReply.trim()) return streamingReply.trim()
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].role === 'assistant') return turns[i].content.trim()
    }
    return ''
  }

  const buildNoteDigest = (): string => {
    if (turns.length === 0) return streamingReply.trim() || '（高亮摘录）'
    if (turns.length === 1 && turns[0].role === 'assistant') {
      return turns[0].content.trim()
    }
    return turns
      .map((t) => (t.role === 'user' ? `**追问**：${t.content}` : t.content))
      .join('\n\n')
  }

  const handleSaveFromAi = async (): Promise<void> => {
    await onSaveNote({
      anchor: selection.anchor,
      quoteText: selection.quote || null,
      imagePath: selection.imagePath ?? null,
      highlightColor: hlColor,
      markStyle,
      contentMd: buildNoteDigest()
    })
    setSavedNotice(true)
  }

  const handleSaveManualNote = async (): Promise<void> => {
    await onSaveNote({
      anchor: selection.anchor,
      quoteText: selection.quote || null,
      imagePath: selection.imagePath ?? null,
      highlightColor: hlColor,
      markStyle,
      contentMd: noteInput.trim() || '（高亮摘录）'
    })
    onClose()
  }

  const handleMoveSidebar = (): void => {
    stopActiveStream()
    onMoveToSidebar({
      quoteText: selection.quote || null,
      imagePath: selection.imagePath ?? null,
      aiExplanation: latestAssistantAnswer() || undefined
    })
    onClose()
  }

  const runPluginAction = async (action: RegisteredPopoverAction): Promise<void> => {
    stopActiveStream()
    setMode('plugin')
    setActivePluginActionId(action.id)
    setTurns([])
    setStreamingReply('')
    setErrorMsg(null)
    setSavedNotice(false)
    setPluginRunning(true)
    try {
      const result = await action.onTrigger({
        kind: selection.kind,
        quote: selection.quote,
        docId,
        docTitle,
        surroundingText: selection.surroundingExplain || selection.surroundingTranslate,
        pageNumber:
          selection.anchor.kind === 'pdf' || selection.anchor.kind === 'comic'
            ? selection.anchor.pageNumber
            : undefined,
        imageDataUrl: selection.imageDataUrl
      })
      if (typeof result === 'string' && result.trim()) {
        setTurns([{ role: 'assistant', content: result }])
      } else if (result && typeof result === 'object' && result.markdown?.trim()) {
        const heading = result.title ? `**${result.title}**\n\n` : ''
        setTurns([{ role: 'assistant', content: `${heading}${result.markdown}` }])
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setPluginRunning(false)
    }
  }

  const visiblePluginActions = pluginActions.filter((act) => {
    if (!act.when) return true
    try {
      return act.when({
        kind: selection.kind,
        quote: selection.quote,
        docId,
        docTitle,
        surroundingText: selection.surroundingExplain || selection.surroundingTranslate,
        pageNumber:
          selection.anchor.kind === 'pdf' || selection.anchor.kind === 'comic'
            ? selection.anchor.pageNumber
            : undefined,
        imageDataUrl: selection.imageDataUrl
      })
    } catch {
      return false
    }
  })

  const isAiPanelOpen =
    mode === 'translate' ||
    mode === 'explain' ||
    mode === 'vision' ||
    mode === 'vision-translate' ||
    mode === 'ask' ||
    mode === 'plugin'

  return (
    <div
      ref={popRef}
      className="selection-popover"
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="popover-actions">
        {selection.kind === 'text' ? (
          <>
            <button
              className={`popover-action-btn ${mode === 'translate' ? 'active' : ''}`}
              onClick={() => void runInitialAction('translate')}
              title="翻译"
            >
              <span className="popover-action-badge">译</span>
              <span>翻译</span>
            </button>
            <button
              className={`popover-action-btn ${mode === 'explain' ? 'active' : ''}`}
              onClick={() => void runInitialAction('explain')}
              title="解释"
            >
              <span className="popover-action-badge">释</span>
              <span>解释</span>
            </button>
          </>
        ) : (
          <>
            <button
              className={`popover-action-btn ${mode === 'vision-translate' ? 'active' : ''}`}
              onClick={() => void runInitialAction('vision-translate')}
              title="识别并翻译截图中的文字或公式"
            >
              <span className="popover-action-badge">译</span>
              <span>翻译</span>
            </button>
            <button
              className={`popover-action-btn ${mode === 'vision' ? 'active' : ''}`}
              onClick={() => void runInitialAction('vision')}
              title="识别并解释截图内容"
            >
              <span className="popover-action-badge">释</span>
              <span>解释</span>
            </button>
          </>
        )}

        <button
          className={`popover-action-btn ${mode === 'note' ? 'active' : ''}`}
          onClick={() => {
            stopActiveStream()
            setMode('note')
          }}
          title="记笔记"
        >
          <span className="popover-action-badge">记</span>
          <span>记笔记</span>
        </button>

        <button
          className={`popover-action-btn ${mode === 'ask' ? 'active' : ''}`}
          onClick={() => {
            if (mode !== 'ask') {
              stopActiveStream()
              setMode('ask')
              setErrorMsg(null)
            }
          }}
          title="在悬浮窗内直接追问"
        >
          <span className="popover-action-badge">问</span>
          <span>追问</span>
        </button>

        {visiblePluginActions.map((act) => (
          <button
            key={act.id}
            className={`popover-action-btn ${
              mode === 'plugin' && activePluginActionId === act.id ? 'active' : ''
            }`}
            onClick={() => void runPluginAction(act)}
            title={act.label}
          >
            <span className="popover-action-badge">{act.badge || '插'}</span>
            <span>{act.label}</span>
          </button>
        ))}
      </div>

      {isAiPanelOpen && (
        <div className="popover-card">
          {selection.imagePath &&
            (mode === 'vision' || mode === 'vision-translate' || mode === 'ask') && (
            <img
              className="popover-capture-preview"
              src={`moonbeam-asset://${selection.imagePath}`}
              alt="选区截图"
            />
          )}

          {(turns.length > 0 || isStreaming || pluginRunning || errorMsg) && (
            <div ref={bodyRef} className="popover-card-body">
              <div className="popover-thread">
                {turns.map((turn, idx) =>
                  turn.role === 'user' ? (
                    <div key={idx} className="popover-msg-user">
                      {turn.content}
                    </div>
                  ) : (
                    <div key={idx} className="popover-msg-assistant">
                      <MarkdownView
                        content={turn.content}
                        citationLabels={
                          turn.evidence?.length
                            ? Object.fromEntries(turn.evidence.map((ev) => [ev.index, ev.label]))
                            : undefined
                        }
                        onCitationClick={
                          turn.evidence?.length && onJumpToEvidence
                            ? (citeIdx) => {
                                const target = turn.evidence?.find((ev) => ev.index === citeIdx)
                                if (target) {
                                  void onJumpToEvidence(target)
                                  onClose()
                                }
                              }
                            : undefined
                        }
                      />
                    </div>
                  )
                )}

                {(isStreaming || pluginRunning) && (
                  <div className="popover-msg-assistant">
                    {streamingReply ? (
                      <MarkdownView content={streamingReply} />
                    ) : (
                      <div style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)' }}>正在生成…</div>
                    )}
                  </div>
                )}

                {errorMsg && (
                  <div style={{ color: 'var(--danger)', fontSize: 'var(--ui-text-12-5)' }}>{errorMsg}</div>
                )}
              </div>
            </div>
          )}

          {/* Direct inline question / follow-up input inside the floating popover */}
          <div className="popover-ask-bar">
            <textarea
              className="popover-ask-input"
              rows={1}
              autoFocus={mode === 'ask'}
              placeholder={
                turns.length > 0
                  ? '继续追问（Enter 发送）…'
                  : '输入想问的问题（Enter 发送，Shift+Enter 换行）…'
              }
              value={followUpInput}
              onChange={(e) => setFollowUpInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void handleSendFollowUp()
                }
              }}
            />
            {isStreaming ? (
              <button
                className="btn-secondary btn-sm"
                style={{ height: 34, padding: '0 10px' }}
                onClick={stopActiveStream}
                title="停止生成"
              >
                <Square size={12} />
              </button>
            ) : (
              <button
                className="btn-primary btn-sm"
                style={{ height: 34, padding: '0 10px' }}
                disabled={!followUpInput.trim()}
                onClick={() => void handleSendFollowUp()}
                title="发送问题"
              >
                <Send size={13} />
              </button>
            )}
          </div>

          <div className="popover-card-footer">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div className="color-dots" title="选择标记颜色">
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    className={`color-dot ${c.id} ${hlColor === c.id ? 'selected' : ''}`}
                    onClick={() => setHlColor(c.id)}
                    title={c.label}
                    aria-label={c.label}
                  />
                ))}
              </div>
              {selection.kind === 'text' && (
                <div className="mark-style-toggle" title="标记样式">
                  <button
                    type="button"
                    className={`mark-style-btn ${markStyle === 'highlight' ? 'active' : ''}`}
                    onClick={() => setMarkStyle('highlight')}
                    title="荧光高亮"
                    aria-label="荧光高亮"
                  >
                    <Highlighter size={12} />
                  </button>
                  <button
                    type="button"
                    className={`mark-style-btn ${markStyle === 'underline' ? 'active' : ''}`}
                    onClick={() => setMarkStyle('underline')}
                    title="下划线"
                    aria-label="下划线"
                  >
                    <Underline size={12} />
                  </button>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                className="btn-secondary btn-sm"
                onClick={() => void handleSaveFromAi()}
                disabled={!latestAssistantAnswer() && !errorMsg}
              >
                <BookmarkPlus size={13} />
                <span>{savedNotice ? '已存入笔记' : '收进笔记'}</span>
              </button>
              <button
                className="icon-btn"
                style={{ height: 28, padding: '0 7px' }}
                onClick={handleMoveSidebar}
                title="移至右侧问答面板继续长对话"
              >
                <PanelRight size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === 'note' && (
        <div className="popover-card">
          {selection.imagePath && (
            <img
              className="popover-capture-preview"
              src={`moonbeam-asset://${selection.imagePath}`}
              alt="选区截图"
            />
          )}
          <textarea
            className="form-textarea"
            rows={3}
            autoFocus
            placeholder="添加批注…"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void handleSaveManualNote()
              }
            }}
          />
          <div className="popover-card-footer">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div className="color-dots" title="选择标记颜色">
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    className={`color-dot ${c.id} ${hlColor === c.id ? 'selected' : ''}`}
                    onClick={() => setHlColor(c.id)}
                    title={c.label}
                    aria-label={c.label}
                  />
                ))}
              </div>
              {selection.kind === 'text' && (
                <div className="mark-style-toggle" title="标记样式">
                  <button
                    type="button"
                    className={`mark-style-btn ${markStyle === 'highlight' ? 'active' : ''}`}
                    onClick={() => setMarkStyle('highlight')}
                    title="荧光高亮"
                    aria-label="荧光高亮"
                  >
                    <Highlighter size={12} />
                  </button>
                  <button
                    type="button"
                    className={`mark-style-btn ${markStyle === 'underline' ? 'active' : ''}`}
                    onClick={() => setMarkStyle('underline')}
                    title="下划线"
                    aria-label="下划线"
                  >
                    <Underline size={12} />
                  </button>
                </div>
              )}
            </div>
            <button className="btn-primary btn-sm" onClick={() => void handleSaveManualNote()}>
              保存
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
