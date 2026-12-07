import { useId, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

interface PluginDialogProps {
  title: string
  className?: string
  actions?: ReactNode
  onClose: () => void
  children: ReactNode
}

export function PluginDialog({ title, className, actions, onClose, children }: PluginDialogProps) {
  const headingId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const pointerOnBackdrop = useRef(false)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    const previousFocus = document.activeElement
    element.showModal()
    return () => {
      element.close()
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [])

  return (
    <dialog
      ref={dialog}
      className={`plugin-dialog${className ? ` ${className}` : ''}`}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        pointerOnBackdrop.current = event.target === event.currentTarget
        event.stopPropagation()
      }}
      onClick={(event) => {
        event.stopPropagation()
        if (pointerOnBackdrop.current && event.target === event.currentTarget) onClose()
        pointerOnBackdrop.current = false
      }}
    >
      <div className="plugin-dialog-surface">
        <header className="plugin-dialog-header">
          <h2 id={headingId}>{title}</h2>
          <div className="plugin-dialog-actions">
            {actions}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭" title="关闭" autoFocus>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>
        {children}
      </div>
    </dialog>
  )
}
