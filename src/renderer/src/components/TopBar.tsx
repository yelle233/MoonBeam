import React, { useEffect, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  FolderOpen,
  Heart,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  MoveHorizontal,
  PanelLeft,
  PanelRight,
  Settings,
  Square,
  Sun,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { DocumentRecord } from '../../../shared/types'
import { BrandLogo } from './BrandLogo'

interface TopBarProps {
  doc: DocumentRecord | null
  leftOpen: boolean
  rightOpen: boolean
  theme: 'light' | 'dark'
  isFullscreen: boolean
  isMaximized: boolean
  pdfPage: number
  pdfTotalPages: number
  zoom: number
  minZoom: number
  maxZoom: number
  zoomStep: number
  pdfFitWidth: boolean
  captureMode: boolean
  shelfSidebarExpanded: boolean
  onBackToBookshelf: () => void
  onToggleShelfSidebar: () => void
  onToggleLeft: () => void
  onToggleRight: () => void
  onImport: () => void
  onToggleTheme: () => void
  onToggleFavorite: () => void
  onOpenSettings: () => void
  onToggleFullscreen: () => void
  onZoomChange: (nextZoom: number) => void
  onTogglePdfFitWidth: () => void
  onPdfJumpPage: (page: number) => void
  onToggleCaptureMode: () => void
  onMinimizeWindow: () => void
  onToggleMaximizeWindow: () => void
  onCloseWindow: () => void
}

export const TopBar: React.FC<TopBarProps> = ({
  doc,
  leftOpen,
  rightOpen,
  theme,
  isFullscreen,
  isMaximized,
  pdfPage,
  pdfTotalPages,
  zoom,
  minZoom,
  maxZoom,
  zoomStep,
  pdfFitWidth,
  captureMode,
  shelfSidebarExpanded,
  onBackToBookshelf,
  onToggleShelfSidebar,
  onToggleLeft,
  onToggleRight,
  onImport,
  onToggleTheme,
  onToggleFavorite,
  onOpenSettings,
  onToggleFullscreen,
  onZoomChange,
  onTogglePdfFitWidth,
  onPdfJumpPage,
  onToggleCaptureMode,
  onMinimizeWindow,
  onToggleMaximizeWindow,
  onCloseWindow
}) => {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const [pageInput, setPageInput] = useState(String(pdfPage))
  const fullscreenLabel = isFullscreen ? '退出全屏' : '全屏'

  useEffect(() => {
    setPageInput(String(pdfPage))
  }, [pdfPage])

  const commitPageJump = (): void => {
    const parsed = Number.parseInt(pageInput, 10)
    if (!Number.isNaN(parsed) && pdfTotalPages > 0) {
      const clamped = Math.min(pdfTotalPages, Math.max(1, parsed))
      onPdfJumpPage(clamped)
      setPageInput(String(clamped))
    } else {
      setPageInput(String(pdfPage))
    }
  }

  return (
    <header className="topbar">
      <div className="topbar-group">
        {doc ? (
          <>
            <button className="icon-btn" onClick={onBackToBookshelf} title="返回书架" aria-label="返回书架">
              <ChevronLeft size={17} />
              <span>书架</span>
            </button>
            <button
              className={`icon-btn ${leftOpen ? 'active' : ''}`}
              onClick={onToggleLeft}
              title={`目录与文档 (${isMac ? '⌘B' : 'Ctrl+B'})`}
            >
              <PanelLeft size={16} />
            </button>
            <div className="topbar-title-wrap">
              <span className="topbar-title">{doc.title}</span>
              <span className="format-pill">{doc.format}</span>
            </div>
          </>
        ) : (
          <button
            className="shelf-brand"
            type="button"
            aria-controls="bookshelf-navigation"
            aria-expanded={shelfSidebarExpanded}
            aria-label={shelfSidebarExpanded ? 'MoonBeam，收起侧栏' : 'MoonBeam，展开侧栏'}
            title={`${shelfSidebarExpanded ? '收起侧栏' : '展开侧栏'} (${isMac ? '⌘B' : 'Ctrl+B'})`}
            onClick={onToggleShelfSidebar}
          >
            <BrandLogo size={23} />
            <span>MoonBeam</span>
            <ChevronRight className="shelf-brand-chevron" size={13} aria-hidden="true" />
          </button>
        )}
      </div>

      {doc && (
        <div className="pdf-controls">
          {doc.format === 'pdf' && (
            <>
              <input
                className="page-jump-input"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={commitPageJump}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitPageJump()
                    ;(e.target as HTMLInputElement).blur()
                  }
                }}
                aria-label="页码跳转"
              />
              <span style={{ fontSize: 12, color: 'var(--text-muted)', paddingRight: 4 }}>
                / {pdfTotalPages || '—'}
              </span>
              <div className="divider-v" />
            </>
          )}

          <button
            className="icon-btn"
            style={{ height: 24, padding: '0 6px' }}
            disabled={zoom <= minZoom + 0.001}
            onClick={() => onZoomChange(Math.max(minZoom, Number((zoom - zoomStep).toFixed(2))))}
            title="缩小"
          >
            <ZoomOut size={14} />
          </button>
          <span className="zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            className="icon-btn"
            style={{ height: 24, padding: '0 6px' }}
            disabled={zoom >= maxZoom - 0.001}
            onClick={() => onZoomChange(Math.min(maxZoom, Number((zoom + zoomStep).toFixed(2))))}
            title="放大"
          >
            <ZoomIn size={14} />
          </button>

          {doc.format === 'pdf' && (
            <button
              className={`icon-btn ${pdfFitWidth ? 'active' : ''}`}
              style={{ height: 24, padding: '0 7px', fontSize: 12 }}
              onClick={onTogglePdfFitWidth}
              aria-pressed={pdfFitWidth}
              title="PDF 适应阅读区宽度"
            >
              <MoveHorizontal size={13} />
              <span>适应宽度</span>
            </button>
          )}

          <div className="divider-v" />

          <button
            className={`icon-btn ${captureMode ? 'active' : ''}`}
            style={{ height: 24, padding: '0 8px', fontSize: 12 }}
            onClick={onToggleCaptureMode}
            title={`框选识别 (${isMac ? '⌥+拖拽' : 'Alt+拖拽'})`}
          >
            <Crop size={13} />
            <span>框选识别</span>
          </button>
        </div>
      )}

      <div className="topbar-group topbar-actions">
        {doc && (
          <>
            <button
              className={`icon-btn ${doc.isFavorite ? 'active' : ''}`}
              onClick={onToggleFavorite}
              title={doc.isFavorite ? '取消收藏' : '收藏文档'}
              aria-label={doc.isFavorite ? '取消收藏' : '收藏文档'}
              aria-pressed={doc.isFavorite}
            >
              <Heart size={15} fill={doc.isFavorite ? 'currentColor' : 'none'} />
            </button>
            <button className="icon-btn" onClick={onImport} title={`导入文档 (${isMac ? '⌘O' : 'Ctrl+O'})`}>
              <FolderOpen size={15} />
              <span>导入</span>
            </button>
            <button
              className="icon-btn"
              onClick={onToggleTheme}
              title={theme === 'light' ? '深色模式' : '浅色模式'}
            >
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            </button>
          </>
        )}

        {(doc || isFullscreen) && (
          <button
            className="icon-btn"
            type="button"
            onClick={onToggleFullscreen}
            title={`${fullscreenLabel} (${isMac ? '⌃⌘F' : 'F11'})`}
            aria-label={fullscreenLabel}
          >
            {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            {!doc && <span>{fullscreenLabel}</span>}
          </button>
        )}

        {doc && (
          <>
            <button
              className={`icon-btn ${rightOpen ? 'active' : ''}`}
              onClick={onToggleRight}
              title={`问答与笔记 (${isMac ? '⌘L' : 'Ctrl+L'})`}
            >
              <PanelRight size={16} />
            </button>
            <button className="icon-btn" onClick={onOpenSettings} title={isMac ? '设置 (⌘,)' : '设置'}>
              <Settings size={15} />
            </button>
          </>
        )}

        {!isFullscreen && !isMac && (
          <div className="window-controls">
            <button
              className="window-ctrl-btn"
              onClick={onMinimizeWindow}
              title="最小化"
              aria-label="最小化"
            >
              <Minus size={14} />
            </button>
            <button
              className="window-ctrl-btn maximize"
              onClick={onToggleMaximizeWindow}
              title={isMaximized ? '向下还原' : '最大化'}
              aria-label={isMaximized ? '向下还原' : '最大化'}
            >
              {isMaximized ? <Copy size={12} /> : <Square size={12} />}
            </button>
            <button
              className="window-ctrl-btn close"
              onClick={onCloseWindow}
              title="关闭"
              aria-label="关闭"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
