import React, { useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Check,
  FilePlus,
  FileText,
  Heart,
  ImagePlus,
  Moon,
  MoreVertical,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { DocFormat, DocumentRecord } from '../../shared/types'
import { getPdfCover } from '../../renderer/src/engine/bookCover'
import { MobileBottomSheet } from './MobileBottomSheet'

type ShelfScope = 'all' | 'recent' | 'favorites'
type FormatFilter = DocFormat | 'all'
type SortOption = 'recent' | 'added' | 'title'

const FORMAT_CHOICES: Array<{ value: FormatFilter; label: string }> = [
  { value: 'all', label: '全部格式' },
  { value: 'pdf', label: 'PDF' },
  { value: 'md', label: 'Markdown' },
  { value: 'docx', label: 'Word' },
  { value: 'epub', label: 'EPUB' },
  { value: 'txt', label: 'TXT' }
]

const FORMAT_LABELS: Record<DocFormat, string> = {
  pdf: 'PDF',
  md: 'Markdown',
  docx: 'Word',
  txt: 'TXT',
  epub: 'EPUB',
  html: 'DocSite'
}

const titleCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function hasBeenOpened(d: DocumentRecord): boolean {
  return d.lastOpenedAt !== null || d.lastScrollPos > 0 || d.lastPdfPage > 1
}

function getOpenedTimestamp(d: DocumentRecord): number {
  return d.lastOpenedAt ?? (d.lastScrollPos > 0 || d.lastPdfPage > 1 ? d.updatedAt : -1)
}

const SORT_CHOICES: Array<{ value: SortOption; label: string }> = [
  { value: 'recent', label: '最近阅读' },
  { value: 'added', label: '最近导入' },
  { value: 'title', label: '标题顺序' }
]

interface MobileBookshelfProps {
  docs: DocumentRecord[]
  loading: boolean
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenDoc: (doc: DocumentRecord) => void
  onImport: () => void
  onOpenSample: () => void
  onToggleFavorite: (docId: string, nextFavorite: boolean) => void
  onRenameDoc: (docId: string, title: string) => Promise<void>
  onChooseCover: (docId: string) => Promise<void>
  onResetCover: (docId: string) => Promise<void>
  onDeleteDoc: (docId: string) => void
  availableUpdateVersion?: string | null
  onOpenUpdateNotice?: () => void
}

const COVER_TINTS: Record<string, string> = {
  pdf: 'linear-gradient(155deg, rgba(190,62,72,0.11), rgba(190,62,72,0.03))',
  md: 'linear-gradient(155deg, rgba(47,94,78,0.13), rgba(47,94,78,0.03))',
  docx: 'linear-gradient(155deg, rgba(47,109,184,0.13), rgba(47,109,184,0.03))',
  txt: 'linear-gradient(155deg, rgba(164,132,74,0.13), rgba(164,132,74,0.03))',
  epub: 'linear-gradient(155deg, rgba(185,106,69,0.16), rgba(125,63,34,0.05))'
}

const MobileBookCard: React.FC<{
  doc: DocumentRecord
  onOpen: () => void
  onOpenActions: () => void
}> = React.memo(({ doc, onOpen, onOpenActions }) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setCoverUrl(null)

    if (doc.coverId) {
      void window.api
        .readDocumentCover(doc.id, doc.coverId)
        .then((url) => {
          if (active && url) setCoverUrl(url)
        })
        .catch(() => undefined)
    } else if (doc.format === 'pdf') {
      void getPdfCover(doc.id, controller.signal)
        .then((url) => {
          if (active && url) setCoverUrl(url)
        })
        .catch(() => undefined)
    }

    return () => {
      active = false
      controller.abort()
    }
  }, [doc.id, doc.coverId, doc.format])

  const pct = doc.readingPercent ?? 0

  return (
    <div className="m-book-card" onClick={onOpen}>
      <div
        className="m-book-cover"
        data-format={doc.format}
        style={{ background: COVER_TINTS[doc.format] ?? COVER_TINTS.md }}
      >
        <div className="m-book-cover-spine" />
        {coverUrl && <img src={coverUrl} alt="" loading="lazy" />}
        <span className="m-book-format-badge">{FORMAT_LABELS[doc.format]}</span>
        {!coverUrl && doc.format === 'epub' && (
          <BookOpen className="m-book-cover-mark" size={26} strokeWidth={1.35} />
        )}
        {!coverUrl && (doc.format === 'docx' || doc.format === 'pdf') && (
          <FileText className="m-book-cover-mark" size={26} strokeWidth={1.35} />
        )}
        {!coverUrl && <div className="m-book-cover-title">{doc.title}</div>}
        {doc.isFavorite && (
          <span className="m-book-fav-dot" aria-label="已收藏">
            <Heart size={14} fill="currentColor" />
          </span>
        )}
      </div>

      <div className="m-book-meta">
        <div className="m-book-meta-row">
          <div className="m-book-name">{doc.title}</div>
          <button
            type="button"
            className="m-book-more"
            aria-label="更多选项"
            onClick={(e) => {
              e.stopPropagation()
              onOpenActions()
            }}
          >
            <MoreVertical size={17} />
          </button>
        </div>

        <div className="m-book-progress-track">
          <div
            className="m-book-progress-fill"
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        </div>
        <div className="m-book-sub">
          <span>已阅读 {pct}%</span>
          <span>{doc.format === 'pdf' && doc.lastPdfPage > 1 ? `P${doc.lastPdfPage}` : ''}</span>
        </div>
      </div>
    </div>
  )
})

MobileBookCard.displayName = 'MobileBookCard'

const MobileContinueCard: React.FC<{ doc: DocumentRecord; onOpen: () => void }> = ({ doc, onOpen }) => {
  const [coverUrl, setCoverUrl] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setCoverUrl(null)
    if (doc.coverId) {
      void window.api.readDocumentCover(doc.id, doc.coverId).then((url) => {
        if (active && url) setCoverUrl(url)
      }).catch(() => undefined)
    } else if (doc.format === 'pdf') {
      void getPdfCover(doc.id, controller.signal).then((url) => {
        if (active && url) setCoverUrl(url)
      }).catch(() => undefined)
    }
    return () => {
      active = false
      controller.abort()
    }
  }, [doc.id, doc.coverId, doc.format])

  const pct = doc.readingPercent ?? 0
  return (
    <button type="button" className="m-continue-card" onClick={onOpen}>
      <div className="m-continue-cover" data-format={doc.format} style={{ background: COVER_TINTS[doc.format] ?? COVER_TINTS.md }}>
        {coverUrl ? <img src={coverUrl} alt="" loading="lazy" /> : doc.format === 'epub' ? <BookOpen size={24} strokeWidth={1.4} /> : <FileText size={24} strokeWidth={1.4} />}
      </div>
      <div className="m-continue-main">
        <div className="m-continue-label">继续阅读</div>
        <div className="m-continue-title">{doc.title}</div>
        <div className="m-continue-meta">
          <span>{FORMAT_LABELS[doc.format]}</span>
          <span>{pct}%</span>
        </div>
        <div className="m-book-progress-track">
          <div className="m-book-progress-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
        </div>
      </div>
      <ArrowRight size={18} className="m-continue-arrow" />
    </button>
  )
}

export const MobileBookshelf: React.FC<MobileBookshelfProps> = ({
  docs,
  loading,
  theme,
  onToggleTheme,
  onOpenDoc,
  onImport,
  onOpenSample,
  onToggleFavorite,
  onRenameDoc,
  onChooseCover,
  onResetCover,
  onDeleteDoc,
  availableUpdateVersion,
  onOpenUpdateNotice
}) => {
  const [scope, setScope] = useState<ShelfScope>('all')
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all')
  const [sortBy, setSortBy] = useState<SortOption>('recent')
  const [filterOpen, setFilterOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [menuDoc, setMenuDoc] = useState<DocumentRecord | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [renameDoc, setRenameDoc] = useState<DocumentRecord | null>(null)
  const [renameInput, setRenameInput] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renameSaving, setRenameSaving] = useState(false)

  const openRenameSheet = (doc: DocumentRecord): void => {
    setRenameDoc(doc)
    setRenameInput(doc.title)
    setRenameError(null)
    setRenameSaving(false)
  }

  const submitRename = async (): Promise<void> => {
    if (!renameDoc || renameSaving) return
    const trimmed = renameInput.trim()
    if (!trimmed) {
      setRenameError('文档标题不能为空')
      return
    }
    setRenameSaving(true)
    try {
      await onRenameDoc(renameDoc.id, trimmed)
      setRenameDoc(null)
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : '重命名失败')
    } finally {
      setRenameSaving(false)
    }
  }

  const hasActiveFilter = formatFilter !== 'all' || sortBy !== 'recent'

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = [...docs]
    if (scope === 'favorites') {
      list = list.filter((d) => d.isFavorite)
    } else if (scope === 'recent') {
      list = list.filter(hasBeenOpened)
    }
    if (formatFilter !== 'all') {
      list = list.filter((d) => d.format === formatFilter)
    }
    if (q) {
      list = list.filter(
        (d) => d.title.toLowerCase().includes(q) || d.format.toLowerCase().includes(q)
      )
    }
    if (sortBy === 'title') {
      list.sort((a, b) => titleCollator.compare(a.title, b.title))
    } else if (sortBy === 'added') {
      list.sort((a, b) => b.createdAt - a.createdAt)
    } else {
      list.sort(
        (a, b) =>
          getOpenedTimestamp(b) - getOpenedTimestamp(a) ||
          b.updatedAt - a.updatedAt ||
          b.createdAt - a.createdAt
      )
    }
    return list
  }, [docs, scope, formatFilter, sortBy, query])

  const continueDoc = useMemo(() => {
    if (scope !== 'all' || query.trim() || formatFilter !== 'all') return null
    return docs.filter(hasBeenOpened).sort((a, b) => getOpenedTimestamp(b) - getOpenedTimestamp(a))[0] ?? null
  }, [docs, scope, query, formatFilter])

  return (
    <div>
      <header className="m-shelf-header">
        <div className="m-shelf-title-row">
          <div className="m-brand">
            <h1>MoonBeam</h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {availableUpdateVersion && onOpenUpdateNotice && (
              <button
                type="button"
                className="m-update-pill"
                onClick={onOpenUpdateNotice}
                aria-label={`发现新版本 v${availableUpdateVersion}`}
              >
                新版本 v{availableUpdateVersion}
              </button>
            )}
            <button
              type="button"
              className={`m-icon-btn ${hasActiveFilter ? 'active' : ''}`}
              onClick={() => setFilterOpen(true)}
              aria-label="筛选与排序"
            >
              <SlidersHorizontal size={19} />
            </button>
            <button
              type="button"
              className="m-icon-btn"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? '切换浅色' : '切换深色'}
            >
              {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
            </button>
          </div>
        </div>

        <div className="m-search-box">
          <Search size={16} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文档…"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="m-pill-row">
          <button
            type="button"
            className={`m-pill ${scope === 'all' ? 'active' : ''}`}
            onClick={() => setScope('all')}
          >
            全部 ({docs.length})
          </button>
          <button
            type="button"
            className={`m-pill ${scope === 'recent' ? 'active' : ''}`}
            onClick={() => setScope('recent')}
          >
            最近
          </button>
          <button
            type="button"
            className={`m-pill ${scope === 'favorites' ? 'active' : ''}`}
            onClick={() => setScope('favorites')}
          >
            <Heart size={13} />
            收藏
          </button>
        </div>
      </header>

      {continueDoc && !loading && (
        <MobileContinueCard doc={continueDoc} onOpen={() => onOpenDoc(continueDoc)} />
      )}

      {loading ? (
        <div className="m-empty">
          <p>正在加载书架…</p>
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="m-empty">
          <BookOpen size={42} strokeWidth={1.5} color="var(--accent)" />
          <h2>{docs.length === 0 ? '书架还是空的' : '没有匹配的文档'}</h2>
          <p>
            {docs.length === 0
              ? '点击下方按钮导入本地文档，开始专注精读。'
              : '换个关键词或切换上方分组试试。'}
          </p>
          {docs.length === 0 && (
            <div className="m-btn-row">
              <button type="button" className="m-btn m-btn-primary" onClick={onImport}>
                <FilePlus size={17} />
                导入文档
              </button>
              <button type="button" className="m-btn m-btn-secondary" onClick={onOpenSample}>
                <Sparkles size={17} />
                打开示例文档
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="m-shelf-grid">
          {filteredDocs.map((doc) => (
            <MobileBookCard
              key={doc.id}
              doc={doc}
              onOpen={() => onOpenDoc(doc)}
              onOpenActions={() => {
                setConfirmDelete(false)
                setMenuDoc(doc)
              }}
            />
          ))}
        </div>
      )}

      <button type="button" className="m-fab" onClick={onImport}>
        <FilePlus size={19} />
        <span>导入文档</span>
      </button>

      <MobileBottomSheet
        open={menuDoc !== null}
        title={menuDoc?.title ?? ''}
        onClose={() => {
          setMenuDoc(null)
          setConfirmDelete(false)
        }}
      >
        {menuDoc && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                onToggleFavorite(menuDoc.id, !menuDoc.isFavorite)
                setMenuDoc(null)
              }}
            >
              <Heart size={18} fill={menuDoc.isFavorite ? 'currentColor' : 'none'} />
              <span>{menuDoc.isFavorite ? '取消收藏' : '收藏'}</span>
            </button>

            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const target = menuDoc
                setMenuDoc(null)
                openRenameSheet(target)
              }}
            >
              <Pencil size={17} />
              <span>重命名</span>
            </button>

            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const targetId = menuDoc.id
                setMenuDoc(null)
                void onChooseCover(targetId)
              }}
            >
              <ImagePlus size={18} />
              <span>更换封面</span>
            </button>

            {menuDoc.coverId && (
              <button
                type="button"
                className="m-btn m-btn-secondary"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => {
                  const targetId = menuDoc.id
                  setMenuDoc(null)
                  void onResetCover(targetId)
                }}
              >
                <RotateCcw size={17} />
                <span>恢复默认封面</span>
              </button>
            )}

            {!confirmDelete ? (
              <button
                type="button"
                className="m-btn m-btn-danger"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={18} />
                <span>删除文档</span>
              </button>
            ) : (
              <div className="m-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13.5, color: 'var(--danger)', fontWeight: 600 }}>
                  确认删除《{menuDoc.title}》？
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="m-btn m-btn-danger m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      const targetId = menuDoc.id
                      setMenuDoc(null)
                      setConfirmDelete(false)
                      onDeleteDoc(targetId)
                    }}
                  >
                    确认删除
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </MobileBottomSheet>

      <MobileBottomSheet
        open={renameDoc !== null}
        title="重命名文档"
        onClose={() => setRenameDoc(null)}
      >
        {renameDoc && (
          <div>
            <div className="m-field">
              <label className="m-label">文档标题</label>
              <input
                className="m-input"
                autoFocus
                value={renameInput}
                maxLength={160}
                onChange={(e) => {
                  setRenameInput(e.target.value)
                  setRenameError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void submitRename()
                  }
                }}
                placeholder="输入新的文档标题"
              />
              {renameError && (
                <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--danger)' }}>{renameError}</div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="m-btn m-btn-secondary"
                style={{ flex: 1 }}
                onClick={() => setRenameDoc(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary"
                style={{ flex: 1 }}
                disabled={renameSaving || !renameInput.trim()}
                onClick={() => void submitRename()}
              >
                {renameSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        )}
      </MobileBottomSheet>

      <MobileBottomSheet
        open={filterOpen}
        title="筛选与排序"
        headerExtra={
          hasActiveFilter ? (
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm"
              onClick={() => {
                setFormatFilter('all')
                setSortBy('recent')
              }}
            >
              重置
            </button>
          ) : null
        }
        onClose={() => setFilterOpen(false)}
      >
        <div className="m-select-list">
          <div className="m-select-group">
            <div className="m-select-group-title">格式</div>
            {FORMAT_CHOICES.map((opt) => {
              const active = formatFilter === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`m-select-option ${active ? 'active' : ''}`}
                  onClick={() => setFormatFilter(opt.value)}
                >
                  <span className="m-select-option-label">{opt.label}</span>
                  {active && <Check size={17} className="m-select-option-check" />}
                </button>
              )
            })}
          </div>

          <div className="m-select-group">
            <div className="m-select-group-title">排序</div>
            {SORT_CHOICES.map((opt) => {
              const active = sortBy === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`m-select-option ${active ? 'active' : ''}`}
                  onClick={() => setSortBy(opt.value)}
                >
                  <span className="m-select-option-label">{opt.label}</span>
                  {active && <Check size={17} className="m-select-option-check" />}
                </button>
              )
            })}
          </div>
        </div>
      </MobileBottomSheet>
    </div>
  )
}
