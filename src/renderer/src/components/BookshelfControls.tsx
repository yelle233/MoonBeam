import { useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, Paintbrush, Palette, Plus, Search, SlidersHorizontal, X } from 'lucide-react'
import type { DocFormat } from '../../../shared/types'
import { AppearanceControls } from './AppearanceControls'
import type { AppearanceSettings } from './AppearanceControls'
import '../styles/bookshelf-controls.css'

export const formatLabels = { pdf: 'PDF', md: 'Markdown', docx: 'Word', txt: 'TXT', epub: 'EPUB' }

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

interface BookshelfControlsProps {
  query: string
  filters: BookshelfFilters
  appearanceSettings: AppearanceSettings
  onQueryChange: (query: string) => void
  onFiltersChange: (filters: BookshelfFilters) => void
  onAppearanceChange: (patch: Partial<AppearanceSettings>) => void
  onImport: () => void
}

export function BookshelfControls({
  query,
  filters,
  appearanceSettings,
  onQueryChange,
  onFiltersChange,
  onAppearanceChange,
  onImport
}: BookshelfControlsProps) {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const [searchOpen, setSearchOpen] = useState(false)
  const [detail, setDetail] = useState<{ page: DetailPage; open: boolean }>({ page: 'filter', open: false })
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const detailTrigger = useRef<HTMLButtonElement>(null)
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
          <button className="shelf-toolbar-button shelf-toolbar-import" type="button" aria-label="导入文档" title={`导入文档 (${isMac ? '⌘O' : 'Ctrl+O'})`} onClick={onImport}>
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
