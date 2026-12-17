import { useLayoutEffect, useRef, useState } from 'react'
import { AlertCircle, BookOpen, Check, ChevronLeft, ChevronRight, Compass, FileText, FolderOpen, FolderPlus, Globe, Home, Library, Link2, Paintbrush, Palette, Plus, Puzzle, Search, SlidersHorizontal, X } from 'lucide-react'
import type { DocFormat, SiteImportActivity } from '../../../shared/types'
import { formatLabels } from '../engine/formatLabels'
import { AppearanceControls } from './AppearanceControls'
import type { AppearanceSettings } from './AppearanceControls'
import '../styles/bookshelf-controls.css'

export interface BookshelfFilters {
  format: DocFormat | 'all'
  sort: 'recent' | 'added' | 'title'
}

export const DEFAULT_BOOKSHELF_FILTERS: BookshelfFilters = { format: 'all', sort: 'recent' }

const formatChoices = [
  { value: 'all', label: '全部格式' },
  ...(Object.keys(formatLabels) as DocFormat[]).map((format) => ({ value: format, label: formatLabels[format] }))
] as const

const sortChoices = [
  { value: 'recent', label: '最近阅读' },
  { value: 'added', label: '最近导入' },
  { value: 'title', label: '标题顺序' }
] as const

type DetailPage = 'appearance' | 'filter'

interface PanelChoicesProps<Value extends string> {
  title: string
  name: string
  selected: Value
  choices: readonly { value: Value; label: string }[]
  onChange: (value: Value) => void
}

function PanelChoices<Value extends string>({ title, name, selected, choices, onChange }: PanelChoicesProps<Value>) {
  return (
    <fieldset className="shelf-panel-group">
      <legend>{title}</legend>
      {choices.map(({ value, label }) => (
        <label className="shelf-panel-option" key={value}>
          <input type="radio" name={name} value={value} checked={selected === value} onChange={() => onChange(value)} />
          <span>{label}</span>
          <Check className="shelf-option-check" size={17} aria-hidden="true" />
        </label>
      ))}
    </fieldset>
  )
}

const importLabels = {
  queued: '等待中', home: '连接首页', index: '读取索引', paths: '确认路径',
  page: '读取页面', asset: '下载图片', navigation: '整理导航'
} satisfies Record<SiteImportActivity['phase'], string>

const invalidUrlHint = '请输入有效网址'

function isSiteUrl(value: string): boolean {
  if (!/^https?:\/\/[^/\\?#\s]/i.test(value)) return false
  try {
    const url = new URL(value)
    return !!url.hostname && !url.username && !url.password
  } catch { return false }
}

function ImportStatus({ activity, cancelling, onCancel }: {
  activity: SiteImportActivity; cancelling: boolean; onCancel: () => void
}) {
  const checked = activity.phase === 'paths' ? activity.checked : 'ready' in activity ? activity.ready : undefined
  const total = 'total' in activity ? activity.total : undefined
  const fraction = checked !== undefined && total !== undefined ? `${checked}/${total}` : undefined
  return (
    <div className="shelf-import-status">
      <div className="shelf-import-head">
        <Globe size={13} aria-hidden="true" />
        <p id="bookshelf-link-hint" role="status">{importLabels[activity.phase]}</p>
        {fraction && <span className="shelf-count-badge">{fraction}</span>}
      </div>
      <progress aria-label="导入进度" aria-valuetext={fraction} value={checked} max={total} />
      {'resource' in activity && <p className="shelf-import-resource" dir="auto" title={activity.resource}>{activity.resource}</p>}
      <div className="shelf-import-actions">
        <button type="button" className="btn-secondary btn-sm" disabled={cancelling} onClick={onCancel}
          title="停止导入并移除本次未完成的站点"><X size={13} aria-hidden="true" /> {cancelling ? '取消中…' : '取消'}</button>
      </div>
    </div>
  )
}

export interface ShelfLinkImport {
  id: string
  url: string
  activity: SiteImportActivity
  cancelling: boolean
}

interface BookshelfControlsProps {
  query: string
  filters: BookshelfFilters
  appearanceSettings: AppearanceSettings
  onQueryChange: (query: string) => void
  onFiltersChange: (filters: BookshelfFilters) => void
  onAppearanceChange: (patch: Partial<AppearanceSettings>) => void
  onImport: () => void
  onOpenComicDiscover?: () => void
  onImportComicFolder?: () => void
  onImportComicUrl?: () => void
  onBrowseOpds?: () => void
  onImportUrl: (url: string) => Promise<boolean>
  onCancelImport: () => void
  siteImport: ShelfLinkImport | null
  onNotice: (message: string) => void
  onOpenGroupManager: () => void
  groupManagerOpen?: boolean
}

export function BookshelfControls({
  query,
  filters,
  appearanceSettings,
  onQueryChange,
  onFiltersChange,
  onAppearanceChange,
  onImport, onOpenComicDiscover, onImportComicFolder, onImportComicUrl, onBrowseOpds, onImportUrl, onCancelImport, siteImport, onNotice, onOpenGroupManager, groupManagerOpen
}: BookshelfControlsProps) {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const [searchOpen, setSearchOpen] = useState(false)
  const [detail, setDetail] = useState<{ page: DetailPage; open: boolean }>({ page: 'filter', open: false })
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const detailTrigger = useRef<HTMLButtonElement>(null)
  const addPanel = useRef<HTMLDivElement>(null)
  const linkInput = useRef<HTMLInputElement>(null)
  const [addPanelMode, setAddPanelMode] = useState<'menu' | 'link' | 'comic'>('menu')
  const [link, setLink] = useState('')
  const [linkError, setLinkError] = useState('')
  const hasComicActions = Boolean(onOpenComicDiscover || onImportComicFolder || onImportComicUrl || onBrowseOpds)
  async function submitLink() {
    if (siteImport) return
    const url = link.trim()
    if (!isSiteUrl(url)) {
      setLinkError(invalidUrlHint)
      linkInput.current?.focus()
      return
    }
    setLinkError('')
    try {
      if (!await onImportUrl(url)) return
      setLink('')
      if (addPanel.current?.matches(':popover-open') && addPanel.current.querySelector('form')) addPanel.current.hidePopover()
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
      setLinkError(message)
      if (!addPanel.current?.matches(':popover-open') || !addPanel.current.querySelector('form')) onNotice(message)
    }
  }
  const filtered = filters.format !== 'all' || filters.sort !== 'recent'
  const appearance = detail.page === 'appearance'

  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus()
  }, [searchOpen])

  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel) return
    if (detail.open && !panel.open) {
      panel.showModal()
    } else if (!detail.open && panel.open) {
      panel.close()
      detailTrigger.current?.focus()
    }
  }, [detail.open])

  const openDetail = (page: DetailPage, trigger: HTMLButtonElement): void => {
    detailTrigger.current = trigger
    setDetail({ page, open: true })
  }

  const closeDetail = (): void => {
    setDetail((previous) => ({ ...previous, open: false }))
  }

  const closeSearch = (): void => {
    setSearchOpen(false)
    onQueryChange('')
    requestAnimationFrame(() => searchTrigger.current?.focus())
  }

  return (
    <>
      <div className={`shelf-toolbar${searchOpen ? ' is-search-open' : ''}`}>
        <div className="shelf-toolbar-actions" role="group" aria-label="书架工具" inert={searchOpen}>
          <button
            className="shelf-toolbar-button"
            ref={searchTrigger}
            type="button"
            aria-label="搜索文档"
            aria-controls="bookshelf-search"
            aria-expanded={searchOpen}
            title="搜索文档"
            onClick={() => setSearchOpen(true)}
          >
            <Search strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button
            className="shelf-toolbar-button"
            type="button"
            aria-label="外观"
            aria-controls="bookshelf-tool-panel"
            aria-expanded={detail.open && appearance}
            title="外观"
            onClick={(event) => openDetail('appearance', event.currentTarget)}
          >
            <span className="shelf-appearance-icon" aria-hidden="true">
              <Palette className="shelf-appearance-palette" strokeWidth={1.8} />
              <Paintbrush className="shelf-appearance-brush" strokeWidth={1.9} />
            </span>
          </button>
          <button
            className="shelf-toolbar-button"
            type="button"
            aria-label="筛选与排序"
            aria-controls="bookshelf-tool-panel"
            aria-expanded={detail.open && !appearance}
            title="筛选与排序"
            data-filtered={filtered || undefined}
            onClick={(event) => openDetail('filter', event.currentTarget)}
          >
            <SlidersHorizontal strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button
            className="shelf-toolbar-button"
            type="button"
            aria-label="新建或管理分组"
            aria-expanded={Boolean(groupManagerOpen)}
            title="新建或管理分组"
            onClick={onOpenGroupManager}
          >
            <FolderPlus strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button className="shelf-toolbar-button shelf-toolbar-import" type="button" aria-label="添加到书架" title="添加到书架" popoverTarget="bookshelf-add-panel">
            <Plus strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>
        <div
          className="shelf-search-inline"
          id="bookshelf-search"
          role="search"
          aria-label="搜索书架"
          inert={!searchOpen}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            closeSearch()
          }}
        >
          <Search className="shelf-search-glyph" strokeWidth={1.8} aria-hidden="true" />
          <input
            ref={searchInput}
            type="search"
            aria-label="搜索文档标题"
            placeholder="搜索标题"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
          <button className="shelf-search-close" type="button" aria-label="关闭搜索" title="关闭搜索" onClick={closeSearch}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div id="bookshelf-add-panel" className="shelf-add-panel" popover="auto" role="group" aria-label="添加到书架" ref={addPanel}
        onBeforeToggle={event => { if (event.newState === 'open') setAddPanelMode('menu') }}>
        {addPanelMode === 'link' ? (
          <form noValidate onSubmit={event => { event.preventDefault(); void submitLink() }}>
            <div className="shelf-add-header">
              <button type="button" className="shelf-add-back" aria-label="返回" title="返回" disabled={Boolean(siteImport)}
                onClick={() => { setAddPanelMode('menu'); setLinkError('') }}>
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <Globe size={15} aria-hidden="true" />
              <label htmlFor="bookshelf-add-url">文档站链接</label>
            </div>
            <div className="shelf-add-url-wrap">
              <Link2 size={14} className="shelf-add-url-icon" aria-hidden="true" />
              <input id="bookshelf-add-url" ref={linkInput} className="form-input" type="url" autoFocus required readOnly={!!siteImport}
                value={siteImport?.url ?? link} placeholder="https://docs.example.com/" aria-describedby="bookshelf-link-hint" aria-invalid={linkError === invalidUrlHint || undefined}
                onChange={event => { setLink(event.target.value); setLinkError('') }} />
            </div>
            {siteImport ? (
              <ImportStatus activity={siteImport.activity} cancelling={siteImport.cancelling} onCancel={() => {
                setLink(siteImport.url)
                onCancelImport()
              }} />
            ) : (
              <>
                {linkError ? (
                  <p id="bookshelf-link-hint" role="alert" aria-live="polite" aria-atomic="true" className="shelf-add-error">
                    <AlertCircle size={13} aria-hidden="true" />
                    <span>{linkError}</span>
                  </p>
                ) : (
                  <div id="bookshelf-link-hint" className="shelf-add-caps" aria-label="支持说明">
                    <span className="shelf-add-cap is-native" title="原生内置支持 Sphinx 文档站"><BookOpen size={12} aria-hidden="true" /><span>Sphinx</span></span>
                    <span className="shelf-add-cap" title="其他文档站框架可通过插件扩展"><Puzzle size={12} aria-hidden="true" /><span>插件扩展</span></span>
                    <span className="shelf-add-cap" title="请粘贴文档站首页网址"><Home size={12} aria-hidden="true" /><span>首页 URL</span></span>
                  </div>
                )}
                <button type="submit" className="btn-primary btn-sm" disabled={!link.trim()}><Plus size={14} aria-hidden="true" /> 导入</button>
              </>
            )}
          </form>
        ) : addPanelMode === 'comic' ? (
          <>
            <div className="shelf-add-header shelf-add-sub-header">
              <button type="button" className="shelf-add-back" aria-label="返回" title="返回" onClick={() => setAddPanelMode('menu')}>
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <Compass size={15} aria-hidden="true" />
              <span className="shelf-add-sub-title">添加漫画</span>
            </div>
            {onOpenComicDiscover && (
              <button type="button" className="shelf-add-choice" onClick={() => { addPanel.current?.hidePopover(); onOpenComicDiscover() }}><Compass /><span>浏览漫画源</span></button>
            )}
            {onImportComicFolder && (
              <button type="button" className="shelf-add-choice" onClick={() => { addPanel.current?.hidePopover(); onImportComicFolder() }}><FolderOpen /><span>本地漫画目录…</span></button>
            )}
            {onImportComicUrl && (
              <button type="button" className="shelf-add-choice" onClick={() => { addPanel.current?.hidePopover(); onImportComicUrl() }}><Link2 /><span>漫画网址…</span></button>
            )}
            {onBrowseOpds && (
              <button type="button" className="shelf-add-choice" onClick={() => { addPanel.current?.hidePopover(); onBrowseOpds() }}><Library /><span>OPDS 书库…</span></button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="shelf-add-choice" onClick={() => { addPanel.current?.hidePopover(); onImport() }}><FileText /><span>选择文件…</span><kbd>{isMac ? '⌘O' : 'Ctrl+O'}</kbd></button>
            {hasComicActions && (
              <button type="button" className="shelf-add-choice" onClick={() => setAddPanelMode('comic')}>
                <Compass /><span>添加漫画…</span><ChevronRight className="shelf-add-chevron" aria-hidden="true" />
              </button>
            )}
            <button type="button" className="shelf-add-choice" onClick={() => setAddPanelMode('link')}><Link2 /><span>{siteImport ? '查看链接导入进度…' : '粘贴链接…'}</span></button>
          </>
        )}
      </div>

      <dialog
        ref={dialog}
        id="bookshelf-tool-panel"
        className={`shelf-detail-panel${appearance ? ' is-appearance' : ''}`}
        aria-labelledby="bookshelf-tool-title"
        onCancel={(event) => {
          event.preventDefault()
          closeDetail()
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          const bounds = event.currentTarget.getBoundingClientRect()
          const outsidePanel = event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom
          if (outsidePanel) closeDetail()
        }}
      >
        <header className="shelf-panel-heading">
          <button className="shelf-panel-back" type="button" aria-label="返回书架" title="返回书架" onClick={closeDetail}>
            <ChevronLeft size={21} aria-hidden="true" />
          </button>
          <h2 id="bookshelf-tool-title">{appearance ? '外观' : '筛选与排序'}</h2>
        </header>
        <div className="shelf-panel-content">
          {appearance ? (
            <AppearanceControls settings={appearanceSettings} onChange={onAppearanceChange} />
          ) : (
            <>
              <PanelChoices<BookshelfFilters['format']>
                title="文档格式"
                name="shelf-format"
                selected={filters.format}
                choices={formatChoices}
                onChange={(format) => onFiltersChange({ ...filters, format })}
              />
              <PanelChoices<BookshelfFilters['sort']>
                title="排序方式"
                name="shelf-sort"
                selected={filters.sort}
                choices={sortChoices}
                onChange={(sort) => onFiltersChange({ ...filters, sort })}
              />
              <button className="shelf-panel-reset" type="button" disabled={!filtered} onClick={() => onFiltersChange(DEFAULT_BOOKSHELF_FILTERS)}>
                恢复默认
              </button>
            </>
          )}
        </div>
      </dialog>
    </>
  )
}
