import React, { useEffect, useMemo, useRef } from 'react'
import { renderMarkdownWithMath } from '../engine/docParser'
import { renderMermaidInContainer, useDocumentTheme } from '../engine/mermaidRenderer'

interface MarkdownViewProps {
  content: string
  className?: string
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({ content, className }) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const theme = useDocumentTheme()
  const html = useMemo(() => renderMarkdownWithMath(content || ''), [content])

  useEffect(() => {
    let cancelled = false
    void renderMermaidInContainer(containerRef.current, theme, () => cancelled)
    return () => {
      cancelled = true
    }
  }, [html, theme])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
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
