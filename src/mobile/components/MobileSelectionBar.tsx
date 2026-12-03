import React, { useEffect, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Highlighter,
  Languages,
  MessageSquare,
  Send,
  Sparkles,
  Square,
  Underline,
  X
} from 'lucide-react'
import { HIGHLIGHT_COLORS } from '../../shared/highlightColors'
import type {
  CustomPrompts,
  DocumentAnchor,
  HighlightColor,
  NoteMarkStyle
} from '../../shared/types'
import { MarkdownView } from '../../renderer/src/components/MarkdownView'
import {
  buildExplainMessages,
  buildPopoverFollowupMessages,
  buildTranslateMessages
} from '../../renderer/src/engine/prompts'
import { MobileBottomSheet } from './MobileBottomSheet'
import type { MobileTextSelection } from './MobileFlowReader'

interface MobileSelectionBarProps {
  docTitle: string
  outlineMd: string | null
  customPrompts: CustomPrompts
  defaultMarkStyle: NoteMarkStyle
  selection: MobileTextSelection
  onClose: () => void
  onSaveNote: (params: {
    anchor: DocumentAnchor | null
    quoteText: string | null
    imagePath: string | null
    highlightColor: HighlightColor
    markStyle: NoteMarkStyle
    contentMd: string
  }) => Promise<void>
  onMoveToTutor: (ctx: { quoteText: string; aiExplanation?: string }) => void
}

type SheetMode = 'closed' | 'translate' | 'explain' | 'note'

export const MobileSelectionBar: React.FC<MobileSelectionBarProps> = ({
  docTitle,
  outlineMd,
  customPrompts,
  defaultMarkStyle,
  selection,
  onClose,
  onSaveNote,
  onMoveToTutor
}) => {
  const [mode, setMode] = useState<SheetMode>('closed')
  const [aiText, setAiText] = useState('')
  const [aiError, setAiError] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [turns, setTurns] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([])
  const [followup, setFollowup] = useState('')

  const [noteText, setNoteText] = useState('')
  const [color, setColor] = useState<HighlightColor>('amber')
  const [markStyle, setMarkStyle] = useState<NoteMarkStyle>(defaultMarkStyle)

  const reqRef = useRef<string | null>(null)
  const aiTextRef = useRef('')

  useEffect(() => {
    const unsub = window.api.onLlmEvent((ev) => {
      if (ev.requestId !== reqRef.current) return
      if (ev.type === 'delta') {
        aiTextRef.current += ev.delta
        setAiText(aiTextRef.current)
      } else if (ev.type === 'done') {
        const finalText = ev.fullText || aiTextRef.current
        reqRef.current = null
        setStreaming(false)
        setAiText(finalText)
        setTurns((prev) => [...prev, { role: 'assistant', content: finalText }])
      } else if (ev.type === 'error') {
        reqRef.current = null
        setStreaming(false)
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
    setStreaming(false)
  }

  const runAction = (kind: 'translate' | 'explain'): void => {
    stopStream()
    setMode(kind)
    setAiText('')
    aiTextRef.current = ''
    setAiError(null)
    setTurns([])
    const reqId = `msel-${crypto.randomUUID()}`
    reqRef.current = reqId
    setStreaming(true)
    const messages =
      kind === 'translate'
        ? buildTranslateMessages(selection.quote, selection.surroundingTranslate, customPrompts)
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
      useFastModel: kind === 'translate'
    })
  }

  const sendFollowup = (): void => {
    const q = followup.trim()
    if (!q || streaming) return
    setFollowup('')
    const nextTurns = [...turns, { role: 'user' as const, content: q }]
    setTurns(nextTurns)
    setAiText('')
    aiTextRef.current = ''
    setAiError(null)
    const reqId = `msel-f-${crypto.randomUUID()}`
    reqRef.current = reqId
    setStreaming(true)
    const messages = buildPopoverFollowupMessages({
      docTitle,
      outlineMd,
      quote: selection.quote,
      surroundingText: selection.surroundingExplain,
      hasImage: false,
      retrievedChunks: [],
      turns,
      userQuestion: q,
      customPrompts
    })
    void window.api.startLlmStream({ requestId: reqId, messages, useFastModel: false })
  }

  const handleQuickHighlight = async (): Promise<void> => {
    await onSaveNote({
      anchor: selection.anchor,
      quoteText: selection.quote,
      imagePath: null,
      highlightColor: color,
      markStyle: defaultMarkStyle,
      contentMd: '（高亮摘录）'
    })
    window.getSelection()?.removeAllRanges()
    onClose()
  }

  const handleSaveNoteSubmit = async (): Promise<void> => {
    await onSaveNote({
      anchor: selection.anchor,
      quoteText: selection.quote,
      imagePath: null,
      highlightColor: color,
      markStyle,
      contentMd: noteText.trim() || '（高亮摘录）'
    })
    window.getSelection()?.removeAllRanges()
    onClose()
  }

  if (mode === 'closed') {
    return (
      <div className="m-selection-bar" role="toolbar" aria-label="划词操作">
        <button type="button" className="m-sel-action is-primary" onClick={() => runAction('translate')}>
          <Languages size={17} />
          <span>翻译</span>
        </button>
        <button type="button" className="m-sel-action is-primary" onClick={() => runAction('explain')}>
          <Sparkles size={17} />
          <span>解释</span>
        </button>
        <button type="button" className="m-sel-action" onClick={() => void handleQuickHighlight()}>
          <Highlighter size={17} />
          <span>高亮</span>
        </button>
        <button
          type="button"
          className="m-sel-action"
          onClick={() => {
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
            onMoveToTutor({ quoteText: selection.quote })
            window.getSelection()?.removeAllRanges()
            onClose()
          }}
        >
          <MessageSquare size={17} />
          <span>追问</span>
        </button>
        <button
          type="button"
          className="m-sel-close"
          aria-label="关闭"
          onClick={() => {
            window.getSelection()?.removeAllRanges()
            onClose()
          }}
        >
          <X size={18} />
        </button>
      </div>
    )
  }

  if (mode === 'note') {
    return (
      <MobileBottomSheet
        open
        title="记笔记"
        onClose={() => setMode('closed')}
      >
        <div className="m-chat-quote" style={{ marginBottom: 12 }}>
          {selection.quote}
        </div>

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
              setNoteText(latestAssistant)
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
          <div className="m-chat-quote">{selection.quote}</div>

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
                <span style={{ color: 'var(--text-muted)' }}>正在生成…</span>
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
                  onMoveToTutor({ quoteText: selection.quote, aiExplanation: latestAssistant })
                  window.getSelection()?.removeAllRanges()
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
            <button type="button" className="m-chat-send" onClick={sendFollowup} aria-label="发送">
              <Send size={17} />
            </button>
          )}
        </div>
      </div>
    </MobileBottomSheet>
  )
}
