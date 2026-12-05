import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Edit3, Highlighter, PanelRight, Trash2, Underline, X } from 'lucide-react'
import { HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_MAP } from '../../../shared/highlightColors'
import type { HighlightColor, NoteMarkStyle, NoteRecord } from '../../../shared/types'
import { MarkdownView } from './MarkdownView'

interface NoteHoverCardProps {
  note: NoteRecord
  anchorRect: { left: number; top: number; right: number; bottom: number }
  onMouseEnter: () => void
  onMouseLeave: () => void
  onUpdateNote: (
    id: string,
    patch: { contentMd?: string; highlightColor?: HighlightColor; markStyle?: NoteMarkStyle }
  ) => Promise<void>
  onDeleteNote: (id: string) => Promise<void>
  onOpenInSidebar: (noteId: string) => void
  onClose: () => void
}

export const NoteHoverCard: React.FC<NoteHoverCardProps> = ({
  note,
  anchorRect,
  onMouseEnter,
  onMouseLeave,
  onUpdateNote,
  onDeleteNote,
  onOpenInSidebar,
  onClose
}) => {
  const cardRef = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(note.contentMd)
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: anchorRect.left,
    top: anchorRect.bottom + 8
  })

  useEffect(() => {
    setEditing(false)
    setDraft(note.contentMd)
  }, [note.id, note.contentMd])

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return
    const margin = 12
    const box = el.getBoundingClientRect()
    let left = anchorRect.left
    if (left + box.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - box.width - margin)
    }
    if (left < margin) left = margin

    // Prefer placing above the hovered highlight; flip below if near top edge
    const above = anchorRect.top - box.height - 8
    let top = above >= margin ? above : anchorRect.bottom + 8
    if (top + box.height > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - box.height - margin)
    }

    setPos({ left, top })
  }, [anchorRect, editing, draft, note.id])

  const swatch = HIGHLIGHT_COLOR_MAP[note.highlightColor]?.swatch ?? HIGHLIGHT_COLOR_MAP.amber.swatch

  return (
    <div
      ref={cardRef}
      className="note-hover-card"
      style={{
        left: pos.left,
        top: pos.top,
        borderLeftColor: swatch
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 6
        }}
      >
        <span style={{ fontSize: 'var(--ui-text-11-5)', fontWeight: 600, color: 'var(--text-muted)' }}>
          {HIGHLIGHT_COLOR_MAP[note.highlightColor]?.label ?? '笔记'}
        </span>
        <button
          className="icon-btn"
          style={{ height: 22, padding: '0 4px' }}
          onClick={onClose}
          title="关闭"
        >
          <X size={13} />
        </button>
      </div>

      {note.imagePath && (
        <img
          src={`moonbeam-asset://${note.imagePath}`}
          alt="截图笔记"
          style={{
            maxWidth: '100%',
            maxHeight: 110,
            borderRadius: 6,
            marginBottom: 8,
            display: 'block'
          }}
        />
      )}

      {editing ? (
        <div>
          <textarea
            className="form-textarea"
            rows={4}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void onUpdateNote(note.id, { contentMd: draft }).then(() => setEditing(false))
              }
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 }}>
            <button className="btn-secondary btn-sm" onClick={() => setEditing(false)}>
              取消
            </button>
            <button
              className="btn-primary btn-sm"
              onClick={() =>
                void onUpdateNote(note.id, { contentMd: draft }).then(() => setEditing(false))
              }
            >
              保存
            </button>
          </div>
        </div>
      ) : (
        <div className="note-hover-body">
          <MarkdownView content={note.contentMd} />
        </div>
      )}

      <div className="note-hover-footer">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div className="color-dots" title="更换标记颜色">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.id}
                className={`color-dot ${c.id} ${note.highlightColor === c.id ? 'selected' : ''}`}
                style={{ width: 13, height: 13 }}
                onClick={() => void onUpdateNote(note.id, { highlightColor: c.id })}
                title={c.label}
                aria-label={c.label}
              />
            ))}
          </div>

          {!note.imagePath && (
            <div className="mark-style-toggle" title="切换高亮 / 下划线">
              <button
                type="button"
                className={`mark-style-btn ${note.markStyle !== 'underline' ? 'active' : ''}`}
                onClick={() => void onUpdateNote(note.id, { markStyle: 'highlight' })}
                title="荧光高亮"
                aria-label="荧光高亮"
              >
                <Highlighter size={11} />
              </button>
              <button
                type="button"
                className={`mark-style-btn ${note.markStyle === 'underline' ? 'active' : ''}`}
                onClick={() => void onUpdateNote(note.id, { markStyle: 'underline' })}
                title="下划线"
                aria-label="下划线"
              >
                <Underline size={11} />
              </button>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            className="icon-btn"
            style={{ height: 24, padding: '0 5px' }}
            onClick={() => {
              setDraft(note.contentMd)
              setEditing(true)
            }}
            title="编辑笔记"
          >
            <Edit3 size={12} />
          </button>
          <button
            className="icon-btn"
            style={{ height: 24, padding: '0 5px' }}
            onClick={() => onOpenInSidebar(note.id)}
            title="在右侧笔记栏中查看"
          >
            <PanelRight size={12} />
          </button>
          <button
            className="icon-btn"
            style={{ height: 24, padding: '0 5px' }}
            onClick={() => {
              void onDeleteNote(note.id)
              onClose()
            }}
            title="删除笔记"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
    </div>
  )
}
