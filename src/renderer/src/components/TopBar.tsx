import { shortFormatLabel } from '../engine/formatLabels'
import React, { useEffect, useState } from 'react'
import {
  ArrowUpCircle,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Download,
  FolderOpen,
  Heart,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  MoveHorizontal,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Search,
  Settings,
  Square,
  Sun,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import {
  TEXT_ENCODING_LABELS,
  TEXT_ENCODING_OPTIONS,
  type DetectedTextEncoding,
  type TextEncodingOption
} from '../../../shared/textEncoding'
import type { ComicViewPrefs, DocumentRecord } from '../../../shared/types'
import { BrandLogo } from './BrandLogo'
import { SelectMenu } from './SelectMenu'

interface TopBarProps {
  favorite?: boolean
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
  findOpen: boolean
  textEncoding?: TextEncodingOption
  detectedEncoding?: DetectedTextEncoding
  availableUpdateVersion?: string | null
  shelfSidebarExpanded: boolean
  onBackToBookshelf: () => void
  onToggleShelfSidebar: () => void
  onToggleLeft: () => void
  onToggleRight: () => void
  onImport: () => void
  onToggleTheme: () => void
  onToggleFavorite: () => void
  onOpenSettings: () => void
  onOpenUpdateNotice?: () => void
  onToggleFullscreen: () => void
  onZoomChange: (nextZoom: number) => void
  onTogglePdfFitWidth: () => void
  onPdfJumpPage: (page: number) => void
  onToggleCaptureMode: () => void
  onToggleFind: () => void
  onTextEncodingChange?: (encoding: TextEncodingOption) => void
  comicPrefs?: ComicViewPrefs | null
  comicPage?: number
  comicTotalPages?: number
  comicIsRemote?: boolean
  comicSyncing?: boolean
  onSyncComic?: () => void
  onOpenComicCache?: () => void
  onChangeComicPrefs?: (patch: Partial<ComicViewPrefs>) => void
  onComicCaptureToggle?: () => void
  comicCaptureActive?: boolean
  onZoomIn?: () => void
  onZoomOut?: () => void
  onMinimizeWindow: () => void
  onToggleMaximizeWindow: () => void
  onCloseWindow: () => void
}

export const TopBar: React.FC<TopBarProps> = ({
  doc,
  favorite = doc?.isFavorite,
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
  findOpen,
  textEncoding = 'auto',
  detectedEncoding,
  availableUpdateVersion,
  shelfSidebarExpanded,
  onBackToBookshelf,
  onToggleShelfSidebar,
  onToggleLeft,
  onToggleRight,
  onImport,
  onToggleTheme,
  onToggleFavorite,
  onOpenSettings,
  onOpenUpdateNotice,
  onToggleFullscreen,
  onZoomChange,
  onTogglePdfFitWidth,
  onPdfJumpPage,
  onToggleCaptureMode,
  onToggleFind,
  onTextEncodingChange,
  comicPrefs,
  comicPage = 1,
  comicTotalPages = 0,
  comicIsRemote = false,
  comicSyncing = false,
  onSyncComic,
  onOpenComicCache,
  onChangeComicPrefs,
  onComicCaptureToggle,
  comicCaptureActive,
  onZoomIn,
  onZoomOut,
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
              <span className="format-pill">{doc.sourceRemoved ? '来源已移除 · 离线存档' : shortFormatLabel(doc.format)}</span>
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

      {doc && doc.format === 'comic' ? (
        <div className="pdf-controls comic-controls">
          {comicPrefs && onChangeComicPrefs && (
            <>
              {(
                [
                  { mode: 'strip', label: '条漫' },
                  { mode: 'single', label: '单页' },
                  { mode: 'double', label: '双页' }
                ] as const
              ).map(({ mode, label }) => (
                <button
                  key={mode}
                  type="button"
                  className={`icon-btn ${comicPrefs.mode === mode ? 'active' : ''}`}
                  style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
                  aria-pressed={comicPrefs.mode === mode}
                  onClick={() => onChangeComicPrefs({ mode })}
                >
                  <span>{label}</span>
                </button>
              ))}

              {comicPrefs.mode !== 'strip' && (
                <>
                  <div className="divider-v" />
                  <button
                    type="button"
                    className={`icon-btn ${comicPrefs.direction === 'rtl' ? 'active' : ''}`}
                    style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
                    aria-pressed={comicPrefs.direction === 'rtl'}
                    title={comicPrefs.direction === 'rtl' ? '日漫右起左翻 (RTL)' : '左起右翻 (LTR)'}
                    onClick={() =>
                      onChangeComicPrefs({
                        direction: comicPrefs.direction === 'rtl' ? 'ltr' : 'rtl'
                      })
                    }
                  >
                    <span>{comicPrefs.direction === 'rtl' ? '日漫 RTL' : 'LTR'}</span>
                  </button>
                  <button
                    type="button"
                    className={`icon-btn ${comicPrefs.fitMode === 'width' ? 'active' : ''}`}
                    style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
                    aria-pressed={comicPrefs.fitMode === 'width'}
                    title={comicPrefs.fitMode === 'contain' ? '适应窗口' : '适应宽度'}
                    onClick={() =>
                      onChangeComicPrefs({
                        fitMode: comicPrefs.fitMode === 'contain' ? 'width' : 'contain'
                      })
                    }
                  >
                    <span>{comicPrefs.fitMode === 'contain' ? '适窗' : '适宽'}</span>
                  </button>
                  {comicPrefs.mode === 'double' && (
                    <button
                      type="button"
                      className={`icon-btn ${comicPrefs.singleCover ? 'active' : ''}`}
                      style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
                      aria-pressed={comicPrefs.singleCover}
                      title="首页封面单独显示"
                      onClick={() => onChangeComicPrefs({ singleCover: !comicPrefs.singleCover })}
                    >
                      <span>单页封面</span>
                    </button>
                  )}
                </>
              )}
              <div className="divider-v" />
            </>
          )}

          {onZoomOut && onZoomIn && (
            <>
              <button
                type="button"
                className="icon-btn"
                style={{ height: 24, padding: '0 6px' }}
                onClick={onZoomOut}
                title="缩小"
              >
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ height: 24, padding: '0 6px' }}
                onClick={onZoomIn}
                title="放大"
              >
                <ZoomIn size={14} />
              </button>
              <div className="divider-v" />
            </>
          )}

          <span
            className="zoom-label"
            style={{ minWidth: 'auto', padding: '0 6px' }}
          >
            第 {comicTotalPages > 0 ? comicPage : '—'} / {comicTotalPages || '—'} 页
          </span>

          <div className="divider-v" />

          <button
            type="button"
            className={`icon-btn ${(comicCaptureActive ?? captureMode) ? 'active' : ''}`}
            style={{ height: 24, padding: '0 8px', fontSize: 'var(--ui-text-12)' }}
            aria-pressed={comicCaptureActive ?? captureMode}
            onClick={onComicCaptureToggle ?? onToggleCaptureMode}
            title={`框选识别 (${isMac ? '⌥+拖拽' : 'Alt+拖拽'})`}
          >
            <Crop size={13} />
            <span>框选识别</span>
          </button>

          {comicIsRemote && (onSyncComic || onOpenComicCache) && (
            <>
              <div className="divider-v" />
              {onSyncComic && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
                  disabled={comicSyncing}
                  onClick={onSyncComic}
                  title="同步在线漫画目录"
                >
                  <RefreshCw size={13} className={comicSyncing ? 'comic-spin' : undefined} />
                  <span>{comicSyncing ? '同步中' : '同步'}</span>
                </button>
              )}
              {onOpenComicCache && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
                  onClick={onOpenComicCache}
                  title="管理离线缓存与章节同步"
                >
                  <Download size={13} />
                  <span>缓存</span>
                </button>
              )}
            </>
          )}
        </div>
      ) : doc && (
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
              <span style={{ fontSize: 'var(--ui-text-12)', color: 'var(--text-muted)', paddingRight: 4 }}>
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
              style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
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
            style={{ height: 24, padding: '0 8px', fontSize: 'var(--ui-text-12)' }}
            onClick={onToggleCaptureMode}
            title={`框选识别 (${isMac ? '⌥+拖拽' : 'Alt+拖拽'})`}
          >
            <Crop size={13} />
            <span>框选识别</span>
          </button>

          <button
            className={`icon-btn ${findOpen ? 'active' : ''}`}
            style={{ height: 24, padding: '0 7px', fontSize: 'var(--ui-text-12)' }}
            onClick={onToggleFind}
            title={`文档内查找 (${isMac ? '⌘F' : 'Ctrl+F'})`}
            aria-label="文档内查找"
          >
            <Search size={13} />
            <span>查找</span>
          </button>

          {(doc.format === 'txt' || (doc.format === 'md' && detectedEncoding && detectedEncoding !== 'utf-8')) &&
            onTextEncodingChange && (
              <SelectMenu
                className="encoding-select-menu"
                label="文档字符编码"
                title={
                  detectedEncoding
                    ? `当前识别编码：${TEXT_ENCODING_LABELS[detectedEncoding] ?? detectedEncoding}`
                    : '切换字符编码'
                }
                value={textEncoding}
                options={TEXT_ENCODING_OPTIONS.map((opt) => ({
                  value: opt.value,
                  label:
                    opt.value === 'auto' && detectedEncoding
                      ? `自动 (${detectedEncoding.toUpperCase()})`
                      : opt.label
                }))}
                onChange={(next) => onTextEncodingChange(next as TextEncodingOption)}
              />
            )}
        </div>
      )}

      <div className="topbar-group topbar-actions">
        {availableUpdateVersion && onOpenUpdateNotice && (
          <button
            type="button"
            className="update-pill-btn"
            onClick={onOpenUpdateNotice}
            title={`发现新版本 v${availableUpdateVersion}，点击查看更新说明与下载`}
          >
            <ArrowUpCircle size={13} />
            <span>新版本 v{availableUpdateVersion}</span>
          </button>
        )}
        {doc && (
          <>
            <button
              className={`icon-btn ${favorite ? 'active' : ''}`}
              onClick={onToggleFavorite}
              title={favorite ? '取消收藏' : doc.siteId ? '收藏文档站' : '收藏文档'}
              aria-label={favorite ? '取消收藏' : doc.siteId ? '收藏文档站' : '收藏文档'}
              aria-pressed={favorite}
            >
              <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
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
              <Minus size={18} />
            </button>
            <button
              className="window-ctrl-btn maximize"
              onClick={onToggleMaximizeWindow}
              title={isMaximized ? '向下还原' : '最大化'}
              aria-label={isMaximized ? '向下还原' : '最大化'}
            >
              {isMaximized ? <Copy size={14} /> : <Square size={14} />}
            </button>
            <button
              className="window-ctrl-btn close"
              onClick={onCloseWindow}
              title="关闭"
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
