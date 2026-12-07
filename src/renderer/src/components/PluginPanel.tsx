import { useEffect, useRef } from 'react'
import type { DocumentRecord, NoteRecord } from '../../../shared/types'
import type { RegisteredPluginPanel } from '../engine/pluginRuntime'

interface PluginPanelProps {
  panel: RegisteredPluginPanel
  className?: string
  activeDoc?: DocumentRecord | null
  notes?: NoteRecord[]
  onShowToast?: (message: string) => void
}

export function PluginPanel({ panel, className, activeDoc, notes, onShowToast }: PluginPanelProps) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let cleanup: ReturnType<RegisteredPluginPanel['render']>
    try {
      cleanup = panel.render(container, {
        getActiveDoc: () => activeDoc ?? null,
        getNotes: () => notes ?? [],
        showToast: (message) => onShowToast?.(message)
      })
    } catch (error) {
      container.textContent = `插件面板渲染异常：${error instanceof Error ? error.message : String(error)}`
    }

    return () => {
      try {
        if (typeof cleanup === 'function') cleanup()
      } catch (error) {
        console.error(`插件面板「${panel.title}」清理失败`, error)
      } finally {
        container.replaceChildren()
      }
    }
  }, [panel, activeDoc, notes, onShowToast])

  return <div ref={containerRef} className={className} />
}
