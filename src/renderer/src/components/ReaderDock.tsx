import { useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { CalendarDays, ChevronDown, FolderTree } from 'lucide-react'
import { useReadingHistory } from '../engine/useReadingHistory'
import { getReaderDockSizes } from '../engine/workspaceLayout'
import { ReadingCalendar } from './ReadingCalendar'

interface ReaderDockProps {
  open: boolean
  outline: ReactNode
  docId: string
  share: number | null
  onShareChange: (share: number | null) => void
  onOpenDocument: (docId: string) => void
}

export function ReaderDock({ open, outline, docId, share, onShareChange, onOpenDocument }: ReaderDockProps): React.JSX.Element {
  const [active, setActive] = useState<'outline' | 'calendar'>('outline')
  const [collapsed, setCollapsed] = useState(false)
  const readingRevision = useReadingHistory(docId)
  const dockRef = useRef<HTMLElement>(null)
  const dragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null)
  const [availableHeight, setAvailableHeight] = useState(0)
  const [draftShare, setDraftShare] = useState<number | null>(null)
  const sizes = getReaderDockSizes(availableHeight, draftShare ?? share)

  useLayoutEffect(() => {
    const split = dockRef.current?.parentElement
    if (!split) return
    const measure = (): void => setAvailableHeight(split.clientHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(split)
    measure()
    return () => observer.disconnect()
  }, [])

  const startDrag = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || dragRef.current || !availableHeight) return
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startHeight: sizes.height }
    setDraftShare(sizes.height / availableHeight)
  }

  const dragShare = (event: PointerEvent<HTMLDivElement>): number | null => {
    const drag = dragRef.current
    if (drag?.pointerId !== event.pointerId || !availableHeight) return null
    const height = drag.startHeight + drag.startY - event.clientY
    return getReaderDockSizes(availableHeight, height / availableHeight).height / availableHeight
  }

  const cancelDrag = (event: PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setDraftShare(null)
  }

  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const next = dragShare(event)
    if (next !== null && dragRef.current?.startY !== event.clientY) onShareChange(next)
    cancelDrag(event)
  }

  const resizeWithKeyboard = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!availableHeight) return
    let height: number
    switch (event.key) {
      case 'ArrowUp': height = sizes.height + 24; break
      case 'ArrowDown': height = sizes.height - 24; break
      case 'Home': height = sizes.min; break
      case 'End': height = sizes.max; break
      default: return
    }
    event.preventDefault()
    onShareChange(getReaderDockSizes(availableHeight, height / availableHeight).height / availableHeight)
  }

  const select = (tab: 'outline' | 'calendar'): void => {
    setActive(tab)
    setCollapsed(false)
  }

  return (
    <section
      ref={dockRef}
      className={`reader-dock${collapsed ? ' is-collapsed' : ''}`}
      style={!collapsed && availableHeight ? { flexBasis: sizes.height } : undefined}
      aria-label="阅读工具"
    >
      {!collapsed && (
        <div
          className={`reader-dock-resizer${draftShare !== null ? ' is-active' : ''}`}
          role="separator"
          aria-label="调整阅读工具高度"
          aria-orientation="horizontal"
          aria-valuemin={sizes.min}
          aria-valuemax={sizes.max}
          aria-valuenow={sizes.height}
          tabIndex={0}
          title="上下拖动调整高度，双击恢复默认"
          onPointerDown={startDrag}
          onPointerMove={(event) => {
            const next = dragShare(event)
            if (next !== null) setDraftShare(next)
          }}
          onPointerUp={endDrag}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
          onKeyDown={resizeWithKeyboard}
          onDoubleClick={() => onShareChange(null)}
        />
      )}
      <div className="reader-dock-tabs" role="group" aria-label="脉络或日历">
        <button className="reader-dock-tab" type="button" aria-pressed={!collapsed && active === 'outline'} onClick={() => select('outline')}>
          <FolderTree size={14} />脉络
        </button>
        <button className="reader-dock-tab" type="button" aria-pressed={!collapsed && active === 'calendar'} onClick={() => select('calendar')}>
          <CalendarDays size={14} />日历
        </button>
        <button
          className="icon-btn reader-dock-toggle"
          type="button"
          aria-label={collapsed ? '展开阅读工具' : '收起阅读工具'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((current) => !current)}
        >
          <ChevronDown size={14} />
        </button>
      </div>
      <div className="reader-dock-panel" hidden={collapsed || active !== 'outline'}>{outline}</div>
      <div className="reader-dock-panel" hidden={collapsed || active !== 'calendar'}>
        <ReadingCalendar visible={open && !collapsed && active === 'calendar'} revision={readingRevision} onOpenDocument={onOpenDocument} />
      </div>
    </section>
  )
}
