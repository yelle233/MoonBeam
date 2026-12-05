import React, { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'

interface FindBarProps {
  open: boolean
  focusNonce: number
  query: string
  caseSensitive: boolean
  activeIndex: number
  totalMatches: number
  onQueryChange: (next: string) => void
  onToggleCaseSensitive: () => void
  onStep: (delta: 1 | -1) => void
  onClose: () => void
}

export const FindBar: React.FC<FindBarProps> = ({
  open,
  focusNonce,
  query,
  caseSensitive,
  activeIndex,
  totalMatches,
  onQueryChange,
  onToggleCaseSensitive,
  onStep,
  onClose
}) => {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 10)
    return () => window.clearTimeout(timer)
  }, [open, focusNonce])

  if (!open) return null

  const statusText = !query.trim()
    ? ''
    : totalMatches > 0
      ? `${activeIndex + 1} / ${totalMatches}`
      : '0 / 0'

  return (
    <div className="find-bar" role="search" aria-label="文档内查找">
      <input
        ref={inputRef}
        className="find-bar-input"
        value={query}
        placeholder="在文档中查找…"
        aria-label="查找关键词"
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onStep(e.shiftKey ? -1 : 1)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          }
        }}
      />
      {statusText && (
        <span className={`find-bar-count ${totalMatches === 0 ? 'is-empty' : ''}`}>
          {statusText}
        </span>
      )}
      <button
        type="button"
        className={`icon-btn find-bar-btn ${caseSensitive ? 'active' : ''}`}
        onClick={onToggleCaseSensitive}
        title="区分大小写"
        aria-label="区分大小写"
        aria-pressed={caseSensitive}
      >
        <span style={{ fontSize: 'var(--ui-text-11-5)', fontWeight: 700, letterSpacing: '-0.02em' }}>Aa</span>
      </button>
      <button
        type="button"
        className="icon-btn find-bar-btn"
        disabled={totalMatches === 0}
        onClick={() => onStep(-1)}
        title="上一处 (Shift+Enter)"
        aria-label="上一处"
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        className="icon-btn find-bar-btn"
        disabled={totalMatches === 0}
        onClick={() => onStep(1)}
        title="下一处 (Enter)"
        aria-label="下一处"
      >
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        className="icon-btn find-bar-btn"
        onClick={onClose}
        title="关闭查找 (Esc)"
        aria-label="关闭查找"
      >
        <X size={14} />
      </button>
    </div>
  )
}
