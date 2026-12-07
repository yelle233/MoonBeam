import React, { useEffect, useRef } from 'react'
import { registerMobileBackHandler } from '../nativeBridge'
import { X } from 'lucide-react'

interface MobileBottomSheetProps {
  open: boolean
  title: string
  tall?: boolean
  headerExtra?: React.ReactNode
  noPadding?: boolean
  onClose: () => void
  children: React.ReactNode
}

export const MobileBottomSheet: React.FC<MobileBottomSheetProps> = ({
  open,
  title,
  tall = false,
  headerExtra,
  noPadding = false,
  onClose,
  children
}) => {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    return registerMobileBackHandler(() => {
      onCloseRef.current()
      return true
    }, 30)
  }, [open])

  if (!open) return null

  return (
    <div
      className="m-sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={`m-sheet-panel ${tall ? 'is-tall' : ''}`}>
        <div className="m-sheet-handle" />
        <div className="m-sheet-header">
          <span className="m-sheet-title">{title}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {headerExtra}
            <button
              type="button"
              className="m-icon-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={20} />
            </button>
          </div>
        </div>
        {noPadding ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {children}
          </div>
        ) : (
          <div className="m-sheet-body">{children}</div>
        )}
      </div>
    </div>
  )
}
