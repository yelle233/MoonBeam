import React, { useEffect, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Copy,
  Highlighter,
  Languages,
  MessageSquare,
  Puzzle,
  Send,
  Sparkles,
  Square,
  Underline,
  X
} from 'lucide-react'
import { HIGHLIGHT_COLORS } from '../../shared/highlightColors'
import type {
  CustomPrompts,
  DocFormat,
  DocumentAnchor,
  HighlightColor,
  NoteMarkStyle
} from '../../shared/types'
import { MarkdownView } from '../../renderer/src/components/MarkdownView'
import type { RegisteredPopoverAction } from '../../renderer/src/engine/pluginRuntime'
import {
  buildExplainMessages,
  buildPopoverFollowupMessages,
  buildTranslateMessages,
  buildVisionFormulaMessages,
  buildVisionTranslateMessages
} from '../../renderer/src/engine/prompts'
import {
  buildTranslationCacheKey,
  getCachedTranslation,
  setCachedTranslation
} from '../../renderer/src/engine/translationCache'
import { dismissNativeTextSelection, resolveMobileAssetUrl } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'
import type { MobileTextSelection } from './MobileFlowReader'

export interface MobileSelectionPayload extends MobileTextSelection {
  kind?: 'text' | 'capture'
  imagePath?: string | null
  imageDataUrl?: string
}

interface MobileSelectionBarProps {
  docId: string
  docTitle: string
  docFormat?: DocFormat
  outlineMd: string | null
  customPrompts: CustomPrompts
  defaultMarkStyle: NoteMarkStyle
  pluginActions?: RegisteredPopoverAction[]
  selection: MobileSelectionPayload
  onSheetOpenChange?: (open: boolean) => void
  onClose: () => void
  onSaveNote: (params: {
    anchor: DocumentAnchor | null
    quoteText: string | null
    imagePath: string | null
    highlightColor: HighlightColor
    markStyle: NoteMarkStyle
    contentMd: string
  }) => Promise<void>
  onMoveToTutor: (ctx: { quoteText: string | null; imagePath?: string | null; aiExplanation?: string }) => void
  onNotice?: (msg: string) => void
}

type SheetMode = 'closed' | 'translate' | 'explain' | 'note'

export const MobileSelectionBar: React.FC<MobileSelectionBarProps> = ({
  docId,
  docTitle,
  docFormat,
  outlineMd,
  customPrompts,
  defaultMarkStyle,
  pluginActions,
  selection,
  onSheetOpenChange,
  onClose,
  onSaveNote,
  onMoveToTutor,
  onNotice
}) => {
  const isCapture = selection.kind === 'capture' && Boolean(selection.imagePath)
  const [mode, setMode] = useState<SheetMode>('closed')
  const [aiText, setAiText] = useState('')
  const [aiError, setAiError] = useState<string | null>(null)
  const [statusText, setStatusText] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [turns, setTurns] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([])
  const [followup, setFollowup] = useState('')

  const [noteText, setNoteText] = useState('')
  const [color, setColor] = useState<HighlightColor>('amber')
  const [markStyle, setMarkStyle] = useState<NoteMarkStyle>(defaultMarkStyle)
  const [pluginResult, setPluginResult] = useState<{ title: string; markdown: string } | null>(null)
  const [pluginBusy, setPluginBusy] = useState<string | null>(null)

  const pluginInput = {
    kind: isCapture ? ('capture' as const) : ('text' as const),
    quote: selection.quote,
    docId,
    docTitle,
    surroundingText: selection.surroundingExplain || selection.surroundingTranslate || '',
    pageNumber:
      selection.anchor?.kind === 'pdf' || selection.anchor?.kind === 'comic'
        ? selection.anchor.pageNumber
        : undefined,
    imageDataUrl: selection.imageDataUrl
  }
  const visiblePluginActions = (pluginActions ?? []).filter((action) => {
    try {
      return action.when ? action.when(pluginInput) : true
    } catch {
      return false
    }
  })

  const sheetOpen = mode !== 'closed' || Boolean(pluginResult)

  useEffect(() => {
    onSheetOpenChange?.(sheetOpen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetOpen])

  useEffect(() => {
    return () => onSheetOpenChange?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const runPluginAction = async (action: RegisteredPopoverAction): Promise<void> => {
    if (pluginBusy) return
    onSheetOpenChange?.(true)
    dismissNativeTextSelection()
    setPluginBusy(action.id)
    let openedSheet = false
    try {
      const result = await action.onTrigger(pluginInput)
      if (typeof result === 'string') {
        if (result.trim()) {
          openedSheet = true
          setPluginResult({ title: action.label, markdown: result })
        }
      } else if (result && (result.markdown || result.title)) {
        openedSheet = true
        setPluginResult({
          title: result.title?.trim() || action.label,
          markdown: result.markdown ?? ''
        })
      }
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : '插件操作失败')
    } finally {
      if (!openedSheet && mode === 'closed') {
        onSheetOpenChange?.(false)
      }
      setPluginBusy(null)
    }
  }

  const reqRef = useRef<string | null>(null)
  const aiTextRef = useRef('')
  const pendingTranslateKeyRef = useRef<{ requestId: string; cacheKey: string } | null>(null)

  useEffect(() => {
    pendingTranslateKeyRef.current = null
    if (reqRef.current) {
      void window.api.abortLlmStream(reqRef.current)
      reqRef.current = null
    }
    setMode('closed')
    setTurns([])
    setAiText('')
    aiTextRef.current = ''
    setAiError(null)
    setStatusText('')
    setStreaming(false)
    setFollowup('')
    setNoteText('')
    setMarkStyle(defaultMarkStyle)
    setPluginResult(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection])

  useEffect(() => {
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== reqRef.current) return
      if (ev.type === 'status') {
        setStatusText(ev.status)
      } else if (ev.type === 'delta') {
        setStatusText('')
        aiTextRef.current += ev.delta
        setAiText(aiTextRef.current)
      } else if (ev.type === 'done') {
        const finalText = ev.fullText || aiTextRef.current
        const translatePending = pendingTranslateKeyRef.current
        pendingTranslateKeyRef.current = null
        reqRef.current = null
        setStreaming(false)
        setStatusText('')
        if (finalText.trim()) {
          if (translatePending && translatePending.requestId === ev.requestId) {
            setCachedTranslation(translatePending.cacheKey, finalText)
          }
          setTurns((prev) => [...prev, { role: 'assistant', content: finalText }])
        }
        aiTextRef.current = ''
        setAiText('')
      } else if (ev.type === 'error') {
        pendingTranslateKeyRef.current = null
        reqRef.current = null
        setStreaming(false)
        setStatusText('')
        setAiError(ev.error)
      }
    })
    return () => {
      unsub()
      if (reqRef.current) {
        void window.api.abortLlmStream(reqRef.current)
        reqRef.current = null
      }
    }
  }, [])

  const stopStream = (): void => {
    if (reqRef.current) {
      void window.api.abortLlmStream(reqRef.current)
      reqRef.current = null
    }
    if (aiTextRef.current.trim()) {
      const partial = aiTextRef.current
      setTurns((prev) => [...prev, { role: 'assistant', content: partial }])
    }
    aiTextRef.current = ''
    setAiText('')
    setStatusText('')
    setStreaming(false)
  }

  const runAction = (kind: 'translate' | 'explain'): void => {
    stopStream()
    onSheetOpenChange?.(true)
    dismissNativeTextSelection()
    setMode(kind)
    window.dispatchEvent(
      new CustomEvent('moonbeam:popover-action', {
        detail: {
          mode: isCapture ? (kind === 'translate' ? 'vision-translate' : 'vision') : kind,
          quote: selection.quote,
          docId,
          docTitle
        }
      })
    )
    setAiText('')
    aiTextRef.current = ''
    setAiError(null)
    setTurns([])
    if (!isCapture && kind === 'translate') {
      const cacheKey = buildTranslationCacheKey({
        docId,
        quote: selection.quote,
        surrounding: selection.surroundingTranslate,
        customPrompt: customPrompts.translate
      })
      const cached = getCachedTranslation(cacheKey)
      if (cached) {
        pendingTranslateKeyRef.current = null
        reqRef.current = null
        setStreaming(false)
        setTurns([{ role: 'assistant', content: cached }])
        return
      }
      const reqId = `msel-${crypto.randomUUID()}`
      pendingTranslateKeyRef.current = { requestId: reqId, cacheKey }
      reqRef.current = reqId
      setStreaming(true)
      void window.api.startLlmStream({
        requestId: reqId,
        messages: buildTranslateMessages(selection.quote, selection.surroundingTranslate, customPrompts),
        useFastModel: true,
        imagePath: null
      })
      return
    }
    pendingTranslateKeyRef.current = null
    const reqId = `msel-${crypto.randomUUID()}`
    reqRef.current = reqId
    setStreaming(true)
    const messages = isCapture
      ? kind === 'translate'
        ? buildVisionTranslateMessages(docTitle, customPrompts, docFormat)
        : buildVisionFormulaMessages(docTitle, outlineMd, undefined, customPrompts)
      : buildExplainMessages(
          docTitle,
          outlineMd,
          selection.quote,
          selection.surroundingExplain,
          customPrompts
        )
    void window.api.startLlmStream({
      requestId: reqId,
      messages,
      useFastModel: false,
      imagePath: isCapture ? selection.imagePath : null
    })
  }

  const sendFollowup = async (): Promise<void> => {
    const q = followup.trim()
    if (!q || streaming) return
    const alreadyDescribedImage = turns.some((t) => t.role === 'assistant' && t.content.trim().length > 0)
    setFollowup('')
    const nextTurns = [...turns, { role: 'user' as const, content: q }]
    setTurns(nextTurns)
    setAiText('')
    aiTextRef.current = ''
    setAiError(null)
    const reqId = `msel-f-${crypto.randomUUID()}`
    reqRef.current = reqId
    setStreaming(true)
    const retrievedChunks = await window.api
      .searchDocChunks(docId, `${q} ${selection.quote}`.trim(), 3)
      .catch(() => [])
    if (reqRef.current !== reqId) return
    const messages = buildPopoverFollowupMessages({
      docTitle,
      outlineMd,
      quote: selection.quote,
      surroundingText: selection.surroundingExplain,
      hasImage: isCapture,
      retrievedChunks,
      turns,
      userQuestion: q,
      customPrompts
    })
    void window.api.startLlmStream({
      requestId: reqId,
      messages,
      useFastModel: false,
      imagePath: isCapture && !alreadyDescribedImage ? selection.imagePath : null
    })
  }

  const handleCopy = async (): Promise<void> => {
    if (!selection.quote) return
    try {
      await navigator.clipboard.writeText(selection.quote)
      onNotice?.('已复制到剪贴板')
    } catch {
      onNotice?.('复制失败')
    }
    dismissNativeTextSelection()
    onClose()
  }

  const buildNoteDigest = (): string => {
    if (turns.length === 0) return aiText.trim() || '（高亮摘录）'
    if (turns.length === 1 && turns[0].role === 'assistant') return turns[0].content.trim()
    return turns.map((t) => (t.role === 'user' ? `**追问**：${t.content}` : t.content)).join('\n\n')
  }

  const handleQuickHighlight = async (): Promise<void> => {
    try {
      await onSaveNote({
        anchor: selection.anchor,
        quoteText: selection.quote || null,
        imagePath: selection.imagePath ?? null,
        highlightColor: color,
        markStyle: defaultMarkStyle,
        contentMd: isCapture ? '（截图摘录）' : '（高亮摘录）'
      })
      dismissNativeTextSelection()
      onClose()
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : '保存笔记失败')
    }
  }

  const handleSaveNoteSubmit = async (): Promise<void> => {
    try {
      await onSaveNote({
        anchor: selection.anchor,
        quoteText: selection.quote || null,
        imagePath: selection.imagePath ?? null,
        highlightColor: color,
        markStyle,
        contentMd: noteText.trim() || (isCapture ? '（截图摘录）' : '（高亮摘录）')
      })
      dismissNativeTextSelection()
      onClose()
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : '保存笔记失败')
    }
  }

  const capturePreviewUrl =
    selection.imageDataUrl || (selection.imagePath ? resolveMobileAssetUrl(selection.imagePath) : '')

  if (mode === 'closed') {
    return (
      <>
      <div className="m-selection-bar" role="toolbar" aria-label="划词操作">
        <button type="button" className="m-sel-action is-primary" onClick={() => runAction('translate')}>
          <Languages size={17} />
          <span>翻译</span>
        </button>
        <button type="button" className="m-sel-action is-primary" onClick={() => runAction('explain')}>
          <Sparkles size={17} />
          <span>解释</span>
        </button>
        {!isCapture ? (
          <>
            <button type="button" className="m-sel-action" onClick={() => void handleQuickHighlight()}>
              <Highlighter size={17} />
              <span>高亮</span>
            </button>
            <button type="button" className="m-sel-action" onClick={() => void handleCopy()}>
              <Copy size={16} />
              <span>复制</span>
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="m-sel-action"
          onClick={() => {
            onSheetOpenChange?.(true)
            dismissNativeTextSelection()
            setNoteText('')
            setMode('note')
          }}
        >
          <BookmarkPlus size={17} />
          <span>记笔记</span>
        </button>
        <button
          type="button"
          className="m-sel-action"
          onClick={() => {
            dismissNativeTextSelection()
            onMoveToTutor({ quoteText: selection.quote || null, imagePath: selection.imagePath ?? null })
            onClose()
          }}
        >
          <MessageSquare size={17} />
          <span>追问</span>
        </button>
        {visiblePluginActions.map((action) => (
          <button
            key={action.id}
            type="button"
            className="m-sel-action"
            disabled={pluginBusy === action.id}
            onClick={() => void runPluginAction(action)}
          >
            <Puzzle size={16} />
            <span>{pluginBusy === action.id ? '执行中…' : action.label}</span>
            {action.badge && <span className="m-sel-badge">{action.badge}</span>}
          </button>
        ))}
        <button
          type="button"
          className="m-sel-close"
          aria-label="关闭"
          onClick={() => {
            dismissNativeTextSelection()
            onClose()
          }}
        >
          <X size={18} />
        </button>
      </div>
      {pluginResult && (
        <MobileBottomSheet
          open
          title={pluginResult.title || '插件结果'}
          headerExtra={
            pluginResult.markdown ? (
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                onClick={() => {
                  setNoteText(pluginResult.markdown)
                  setPluginResult(null)
                  setMode('note')
                }}
              >
                收进笔记
              </button>
            ) : null
          }
          onClose={() => setPluginResult(null)}
        >
          {pluginResult.markdown ? (
            <>
              <MarkdownView content={pluginResult.markdown} />
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(pluginResult.markdown)
                      .then(() => onNotice?.('已复制到剪贴板'))
                      .catch(() => onNotice?.('复制失败'))
                  }}
                >
                  <Copy size={14} />
                  复制
                </button>
              </div>
            </>
          ) : (
            <div style={{ color: 'var(--text-muted)', fontSize: 13.5 }}>插件未返回内容。</div>
          )}
        </MobileBottomSheet>
      )}
    </>
    )
  }

  if (mode === 'note') {
    return (
      <MobileBottomSheet
        open
        title="记笔记"
        onClose={() => setMode('closed')}
      >
        {isCapture && capturePreviewUrl && (
          <img
            src={capturePreviewUrl}
            alt="选区截图"
            style={{ maxWidth: '100%', maxHeight: 150, borderRadius: 8, marginBottom: 12, display: 'block' }}
          />
        )}
        {selection.quote && (
          <div className="m-chat-quote" style={{ marginBottom: 12 }}>
            {selection.quote}
          </div>
        )}

        <div className="m-field">
          <label className="m-label">标记样式</label>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <button
              type="button"
              className={`m-btn m-btn-sm ${markStyle === 'highlight' ? 'm-btn-primary' : 'm-btn-secondary'}`}
              style={{ flex: 1 }}
              onClick={() => setMarkStyle('highlight')}
            >
              <Highlighter size={15} />
              荧光高亮
            </button>
            <button
              type="button"
              className={`m-btn m-btn-sm ${markStyle === 'underline' ? 'm-btn-primary' : 'm-btn-secondary'}`}
              style={{ flex: 1 }}
              onClick={() => setMarkStyle('underline')}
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
                className={`m-color-dot ${color === c.id ? 'active' : ''}`}
                style={{ background: c.swatch }}
                aria-label={c.label}
                onClick={() => setColor(c.id)}
              />
            ))}
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">笔记内容</label>
          <textarea
            className="m-textarea"
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="输入笔记内容（支持 Markdown）…"
          />
        </div>

        <button
          type="button"
          className="m-btn m-btn-primary"
          style={{ width: '100%' }}
          onClick={() => void handleSaveNoteSubmit()}
        >
          保存笔记
        </button>
      </MobileBottomSheet>
    )
  }

  const latestAssistant =
    aiText || [...turns].reverse().find((t) => t.role === 'assistant')?.content || ''

  return (
    <MobileBottomSheet
      open
      tall
      noPadding
      title={mode === 'translate' ? '翻译' : '解释'}
      headerExtra={
        latestAssistant ? (
          <button
            type="button"
            className="m-btn m-btn-secondary m-btn-sm"
            onClick={() => {
              setNoteText(buildNoteDigest())
              setMode('note')
            }}
          >
            收进笔记
          </button>
        ) : null
      }
      onClose={() => {
        stopStream()
        setMode('closed')
      }}
    >
      <div className="m-chat-wrap">
        <div className="m-chat-messages">
          {isCapture && capturePreviewUrl && (
            <img
              src={capturePreviewUrl}
              alt="选区截图"
              style={{ maxWidth: '100%', maxHeight: 160, borderRadius: 8, marginBottom: 6, display: 'block' }}
            />
          )}
          {selection.quote && <div className="m-chat-quote">{selection.quote}</div>}

          {turns.map((t, i) => (
            <div key={i} className={`m-chat-bubble ${t.role}`}>
              {t.role === 'assistant' ? <MarkdownView content={t.content} /> : t.content}
            </div>
          ))}

          {streaming && (
            <div className="m-chat-bubble assistant">
              {aiText ? (
                <MarkdownView content={aiText} />
              ) : (
                <span style={{ color: 'var(--text-muted)' }}>{statusText || '正在生成…'}</span>
              )}
            </div>
          )}

          {aiError && (
            <div style={{ color: 'var(--danger)', fontSize: 13 }}>{aiError}</div>
          )}

          {!streaming && latestAssistant && (
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  stopStream()
                  onMoveToTutor({
                    quoteText: selection.quote || null,
                    imagePath: selection.imagePath ?? null,
                    aiExplanation: latestAssistant
                  })
                  dismissNativeTextSelection()
                  onClose()
                }}
              >
                移至问答面板继续对话
              </button>
            </div>
          )}
        </div>

        <div className="m-chat-composer">
          <textarea
            rows={1}
            value={followup}
            onChange={(e) => setFollowup(e.target.value)}
            placeholder={turns.length > 0 ? '继续追问…' : '输入想问的问题…'}
          />
          {streaming ? (
            <button type="button" className="m-chat-send is-stop" onClick={stopStream} aria-label="停止">
              <Square size={16} />
            </button>
          ) : (
            <button type="button" className="m-chat-send" onClick={() => void sendFollowup()} aria-label="发送">
              <Send size={17} />
            </button>
          )}
        </div>
      </div>
    </MobileBottomSheet>
  )
}
