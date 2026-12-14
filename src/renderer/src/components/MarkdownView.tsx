import React, { useEffect, useMemo, useRef } from 'react'
import { renderMarkdownWithMath } from '../engine/docParser'
import { renderMermaidInContainer, useDocumentTheme } from '../engine/mermaidRenderer'

interface MarkdownViewProps {
  content: string
  className?: string
  citationLabels?: Record<number, string>
  onCitationClick?: (index: number) => void
}

function escapeAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function injectInlineCitations(html: string, citationLabels?: Record<number, string>): string {
  if (!html || !citationLabels || Object.keys(citationLabels).length === 0) return html
  // Split around <pre>...</pre>, <code>...</code>, and HTML tags so we only rewrite plain text nodes.
  const parts = html.split(/(<pre\b[\s\S]*?<\/pre>|<code\b[\s\S]*?<\/code>|<[^>]+>)/gi)
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part
      return part.replace(/\[原文\s*(\d+)\]/g, (match, rawIdx) => {
        const num = Number(rawIdx)
        const label = citationLabels[num]
        if (!label) return match
        const title = escapeAttr(`定位到：${label}`)
        return `<button type="button" class="tutor-inline-cite" data-cite-index="${num}" title="${title}">原文 ${num}</button>`
      })
    })
    .join('')
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  className,
  citationLabels,
  onCitationClick
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const theme = useDocumentTheme()
  const html = useMemo(() => {
    const rendered = renderMarkdownWithMath(content || '')
    return onCitationClick ? injectInlineCitations(rendered, citationLabels) : rendered
  }, [content, citationLabels, onCitationClick])

  useEffect(() => {
    let cancelled = false
    void renderMermaidInContainer(containerRef.current, theme, () => cancelled)
    return () => {
      cancelled = true
    }
  }, [html, theme])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const citeBtn = (e.target as HTMLElement).closest('button[data-cite-index]') as HTMLElement | null
    if (citeBtn && onCitationClick) {
      const idx = Number(citeBtn.getAttribute('data-cite-index'))
      if (Number.isFinite(idx)) {
        e.preventDefault()
        e.stopPropagation()
        onCitationClick(idx)
        return
      }
    }
    const target = (e.target as HTMLElement).closest('a')
    if (target && target.href && /^https?:\/\//i.test(target.href)) {
      e.preventDefault()
      void window.api.openExternal(target.href)
    }
  }

  return (
    <div
      ref={containerRef}
      className={className ? `prose-compact ${className}` : 'prose-compact'}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
