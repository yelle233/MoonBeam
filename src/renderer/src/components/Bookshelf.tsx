import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ArrowRight, BookOpen, CalendarDays, Clock, Download, FileText, Folder, FolderCog, FolderPlus, Heart, ImagePlus, LibraryBig, MoreHorizontal, Plus, RefreshCw, Pencil, RotateCcw, Settings, Trash2 } from 'lucide-react'
import type { DocSite, DocumentRecord, ShelfGroup, SiteDeleteSummary, ShelfOwner } from '../../../shared/types'
import type { AppearanceSettings } from './AppearanceControls'
import { getPdfCover } from '../engine/bookCover'
import { formatLabels } from '../engine/formatLabels'
import { BookshelfControls } from './BookshelfControls'
import type { BookshelfFilters, ShelfLinkImport } from './BookshelfControls'
import { ReadingCalendar } from './ReadingCalendar'
import { DeleteSiteDialog } from './DeleteSiteDialog'
import { RenameDocumentDialog } from './RenameDocumentDialog'
import { ShelfGroupAssignDialog, ShelfGroupManagerDialog } from './ShelfGroupDialogs'
import '../styles/bookshelf.css'

const shelfViews = [
  { id: 'all', label: '全部文档', icon: BookOpen },
  { id: 'reading', label: '最近阅读', icon: Clock },
  { id: 'favorites', label: '收藏', icon: Heart },
  { id: 'calendar', label: '阅读日历', icon: CalendarDays }
] as const

export type BookshelfView = (typeof shelfViews)[number]['id']

const titleOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

type ShelfItem = DocumentRecord | DocSite
const isSite = (item: ShelfItem): item is DocSite => 'pageCount' in item
const updated = (item: ShelfItem) => isSite(item) ? item.createdAt : item.updatedAt

function hasReadingPosition(doc: ShelfItem): boolean {
  return !isSite(doc) && (doc.lastScrollPos > 0 || doc.lastPdfPage > 1)
}

function hasBeenOpened(doc: ShelfItem): boolean {
  return doc.lastOpenedAt !== null || hasReadingPosition(doc)
}

function getOpenedTimestamp(doc: ShelfItem): number {
  return doc.lastOpenedAt ?? (hasReadingPosition(doc) ? updated(doc) : -1)
}

const sortDocuments = {
  recent: (first: ShelfItem, second: ShelfItem) =>
    getOpenedTimestamp(second) - getOpenedTimestamp(first) ||
    updated(second) - updated(first) ||
    second.createdAt - first.createdAt,
  added: (first: ShelfItem, second: ShelfItem) => second.createdAt - first.createdAt,
  title: (first: ShelfItem, second: ShelfItem) => titleOrder.compare(first.title, second.title)
}

function getShelfReadingPercent(doc: ShelfItem): number | null {
  if (isSite(doc)) return doc.pageCount ? Math.round(100 * doc.readPages / doc.pageCount) : 0
  return doc.readingPercent ?? (hasReadingPosition(doc) ? null : 0)
}

function ReadingPercent({ percent }: { percent: number | null }) {
  return (
    <span className="shelf-reading-percent" title={percent === null ? '打开文档后计算阅读进度' : '阅读进度'}>
      {percent === null ? '—' : `${percent}%`}
    </span>
  )
}

function BookCover({ doc }: { doc: ShelfItem }) {
  const { id, title, format, coverId } = doc
  const owner = isSite(doc) ? 'site' : 'document'
  const element = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [image, setImage] = useState<{ coverId: string | null; src: string; custom: boolean } | null>(null)

  useEffect(() => {
    if (visible || !element.current || (!coverId && format !== 'pdf')) return
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      setVisible(true)
      observer.disconnect()
    })
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [coverId, format, visible])

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const { signal } = controller

    void (async () => {
      const custom = coverId ? await window.api.readDocumentCover(id, coverId, owner).catch(() => null) : null
      signal.throwIfAborted()
      const src = custom ?? (format === 'pdf' ? await getPdfCover(id, signal) : null)
      if (!signal.aborted) setImage(src ? { coverId, src, custom: Boolean(custom) } : null)
    })().catch(() => undefined)

    return () => controller.abort()
  }, [coverId, format, id, owner, visible])

  const current = image?.coverId === coverId ? image : null
  const coverClass = current ? (current.custom ? 'is-custom' : 'is-pdf') : 'is-placeholder'
  return (
    <span className={`book-cover ${coverClass}`} data-format={format} ref={element} aria-hidden="true">
      {current ? <img src={current.src} alt="" /> : (
        <>
          <span className="book-cover-title">{title}</span>
          {(format === 'docx' || format === 'pdf') && <FileText className="book-cover-mark" strokeWidth={1.35} />}
          {format === 'epub' && <BookOpen className="book-cover-mark" strokeWidth={1.35} />}
        </>
      )}
    </span>
  )
}

interface BookCardProps {
  doc: ShelfItem
  onOpen: (doc: ShelfItem) => void
  onCoverChange: (docId: string, coverId: string | null) => void
  onFavoriteChange: (docId: string, isFavorite: boolean) => void
  onRename: (docId: string, title: string, owner?: ShelfOwner) => Promise<void>
  onDelete: (docId: string, owner?: ShelfOwner) => Promise<void> | void
  syncing?: boolean
  onSync?: (site: DocSite) => void
  caching?: boolean
  onCacheAssets?: (site: DocSite) => void
  onNotice: (message: string) => void
  groups: ShelfGroup[]
  onCreateGroup: (name: string) => Promise<ShelfGroup>
  onSetItemGroups: (itemId: string, groupIds: string[], owner: ShelfOwner) => Promise<void>
}

function BookCard({ doc, onOpen, onCoverChange, onFavoriteChange, onRename, onDelete, onNotice, syncing, onSync, caching, onCacheAssets, groups, onCreateGroup, onSetItemGroups }: BookCardProps) {
  const site = isSite(doc) ? doc : null, owner = site ? 'site' : 'document'
  const [deleteSummary, setDeleteSummary] = useState<SiteDeleteSummary | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [assigning, setAssigning] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const changing = useRef(false)
  const memberGroups = groups.filter((group) => group.items.some((member) => member.id === doc.id && member.owner === owner))
  const actions = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && !actions.current?.contains(event.target)) {
        setMenuOpen(false)
        setConfirmDelete(false)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [menuOpen])

  const closeMenu = (): void => {
    trigger.current?.focus()
    setMenuOpen(false)
    setConfirmDelete(false)
  }

  const changeCover = async (reset: boolean): Promise<void> => {
    closeMenu()
    if (changing.current) return
    changing.current = true
    try {
      if (reset) {
        await window.api.resetDocumentCover(doc.id, owner)
        onCoverChange(doc.id, null)
        onNotice('已恢复默认封面')
      } else {
        const id = await window.api.chooseDocumentCover(doc.id, owner)
        if (id) {
          onCoverChange(doc.id, id)
          onNotice('已更新封面')
        }
      }
    } catch (error) {
      onNotice(error instanceof Error ? error.message.split('Error: ').at(-1) || '无法更新封面' : '无法更新封面')
    } finally {
      changing.current = false
    }
  }

  const toggleFavorite = async (): Promise<void> => {
    closeMenu()
    if (changing.current) return
    changing.current = true
    const isFavorite = !doc.isFavorite
    try {
      await window.api.setDocumentFavorite(doc.id, isFavorite, owner)
      onFavoriteChange(doc.id, isFavorite)
      onNotice(isFavorite ? '已添加到收藏' : '已取消收藏')
    } catch {
      onNotice('无法更新收藏')
    } finally {
      changing.current = false
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (site) {
      closeMenu()
      try { setDeleteSummary(await window.api.getSiteDeleteSummary(site.id)) } catch { onNotice('无法读取文档站信息') }
      return
    }
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    closeMenu()
    if (changing.current) return
    changing.current = true
    try {
      await onDelete(doc.id)
    } catch {
      onNotice('无法删除文档')
    } finally {
      changing.current = false
    }
  }

  return (
    <article className="book-card">
      <button className="book-card-open" type="button" disabled={!!site && !site.openPageId} onClick={() => onOpen(doc)} title={doc.title}>
        <BookCover doc={doc} />
        <span className="book-card-details">
          <span className="book-card-title">
            <span className="shelf-book-name">{doc.title}</span>
            {doc.isFavorite && (
              <Heart
                className="book-card-fav-icon"
                size={12}
                fill="currentColor"
                aria-label="已收藏"
              />
            )}
          </span>
          <span className="book-card-format">
            {formatLabels[doc.format]}
            {site && site.readyCount < site.pageCount && ` · ${site.readyCount}/${site.pageCount} 页可读`}
            {syncing && ' · 正在同步…'}
            {caching && ` · 缓存图片中${site && site.pendingAssetCount > 0 ? ` (${site.pendingAssetCount})` : '…'}`}
          </span>
          <span className="book-card-progress">已阅读 <ReadingPercent percent={getShelfReadingPercent(doc)} /></span>
          {memberGroups.length > 0 && (
            <span className="book-card-groups">
              {memberGroups.slice(0, 2).map((group) => (
                <span key={group.id} className="book-card-group-tag" title={group.name}>{group.name}</span>
              ))}
              {memberGroups.length > 2 && <span className="book-card-group-tag is-more">+{memberGroups.length - 2}</span>}
            </span>
          )}
        </span>
      </button>
      <div
        className="book-card-actions"
        ref={actions}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setMenuOpen(false)
            setConfirmDelete(false)
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            event.stopPropagation()
            closeMenu()
          }
        }}
      >
        <button
          className="book-actions-trigger"
          type="button"
          ref={trigger}
          aria-label={`《${doc.title}》的更多选项`}
          aria-expanded={menuOpen}
          title="更多选项"
          onClick={() => {
            setMenuOpen((prev) => {
              if (prev) setConfirmDelete(false)
              return !prev
            })
          }}
        >
          <MoreHorizontal size={17} />
        </button>
        {menuOpen && (
          <div className="book-actions-panel">
            <button type="button" onClick={() => void toggleFavorite()}>
              <Heart size={16} fill={doc.isFavorite ? 'currentColor' : 'none'} aria-hidden="true" />
              {doc.isFavorite ? '取消收藏' : '收藏'}
            </button>
            <button type="button" onClick={() => {
              closeMenu()
              setAssigning(true)
            }}>
              <Folder size={16} aria-hidden="true" /> 分组…
            </button>
            <button type="button" onClick={() => void changeCover(false)}><ImagePlus size={16} /> 更换封面</button>
            {doc.coverId && (
              <button type="button" onClick={() => void changeCover(true)}><RotateCcw size={15} /> 恢复默认封面</button>
            )}
            <button type="button" onClick={() => {
              closeMenu()
              setRenaming(true)
            }}>
              <Pencil size={16} aria-hidden="true" /> 重命名
            </button>
            {site && <>
              <div className="book-actions-divider" role="separator" />
              <button type="button" disabled={site.readyCount !== site.pageCount || caching} onClick={() => { closeMenu(); onSync?.(site) }}>
                <RefreshCw size={16} aria-hidden="true" /> {syncing ? '取消同步' : '重新同步'}
              </button>
              {(site.pendingAssetCount > 0 || caching) && (
                <button type="button" disabled={site.readyCount !== site.pageCount || syncing} onClick={() => { closeMenu(); onCacheAssets?.(site) }}>
                  <Download size={16} aria-hidden="true" /> {caching ? '取消全量缓存' : `全量缓存图片 (${site.pendingAssetCount})`}
                </button>
              )}
            </>}
            <div className="book-actions-divider" role="separator" />
            <button
              type="button"
              className={confirmDelete ? 'book-actions-danger is-confirming' : 'book-actions-danger'}
              onClick={() => void handleDelete()}
            >
              <Trash2 size={15} /> {site ? '删除文档站…' : confirmDelete ? '确认删除' : '删除文档'}
            </button>
          </div>
        )}
      </div>
      {deleteSummary && <DeleteSiteDialog title={doc.title} summary={deleteSummary}
        onClose={() => { setDeleteSummary(null); trigger.current?.focus() }} onDelete={async () => { await onDelete(doc.id, 'site') }} />}
      {assigning && (
        <ShelfGroupAssignDialog
          title={doc.title}
          kind={site ? '文档站' : '文档'}
          itemId={doc.id}
          owner={owner}
          groups={groups}
          currentGroupIds={memberGroups.map((group) => group.id)}
          onCreateGroup={onCreateGroup}
          onSetItemGroups={onSetItemGroups}
          onClose={() => setAssigning(false)}
        />
      )}
      {renaming && (
        <RenameDocumentDialog
          title={doc.title}
          kind={site ? '文档站' : '文档'}
          onRename={(title) => onRename(doc.id, title, owner)}
          onClose={() => setRenaming(false)}
        />
      )}
    </article>
  )
}

interface BookshelfProps extends Omit<BookCardProps, 'doc' | 'onOpen' | 'syncing' | 'caching'> {
  onOpen: (doc: DocumentRecord) => void
  syncingSites: ReadonlySet<string>
  cachingSites?: ReadonlySet<string>
  sites: DocSite[]
  onImportUrl: (url: string) => Promise<boolean>
  onCancelImport: () => void
  siteImport: ShelfLinkImport | null
  docs: DocumentRecord[]
  loading: boolean
  view: BookshelfView
  sidebarExpanded: boolean
  filters: BookshelfFilters
  appearanceSettings: AppearanceSettings
  readingRevision: number
  onOpenReadingHistoryDocument: (docId: string) => void
  onViewChange: (view: BookshelfView) => void
  onFiltersChange: (filters: BookshelfFilters) => void
  onAppearanceChange: (patch: Partial<AppearanceSettings>) => void
  onOpenSettings: () => void
  onImport: () => void
  onOpenSample: () => void
  onRenameGroup: (groupId: string, name: string) => Promise<void>
  onDeleteGroup: (groupId: string) => Promise<void>
  onReorderGroups: (groupIds: string[]) => Promise<void>
}

function ContinueReadingCard({ doc, onOpen }: Pick<BookCardProps, 'doc' | 'onOpen'>) {
  const percent = getShelfReadingPercent(doc)
  return (
    <button
      type="button"
      className="shelf-continue"
      aria-label={`继续阅读《${doc.title}》`}
      aria-describedby="shelf-continue-meta"
      onClick={() => onOpen(doc)}
    >
      <BookCover doc={doc} />
      <span className="shelf-continue-copy">
        <span className="shelf-continue-label">继续阅读</span>
        <span className="shelf-continue-title shelf-book-name" title={doc.title}>{doc.title}</span>
        <span className="shelf-continue-meta" id="shelf-continue-meta">
          {formatLabels[doc.format]}
          <span aria-hidden="true">·</span>
          {isSite(doc) ? (
            <>
              <span>已读 {doc.readPages}/{doc.pageCount} 页</span>
              {doc.openPageTitle && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="shelf-continue-last-page" title={doc.openPageTitle}>上次：{doc.openPageTitle}</span>
                </>
              )}
            </>
          ) : (
            <span>已阅读 <ReadingPercent percent={percent} /></span>
          )}
        </span>
        <span
          className="shelf-continue-progress"
          style={{ '--shelf-progress': (percent ?? 0) / 100 } as CSSProperties}
          aria-hidden="true"
        />
      </span>
      <span className="shelf-continue-action" aria-hidden="true">
        <span>继续阅读</span>
        <ArrowRight size={23} strokeWidth={1.8} />
      </span>
    </button>
  )
}

export function Bookshelf({
  sites = [], syncingSites, onSync, cachingSites, onCacheAssets, onImportUrl, onCancelImport, siteImport,
  docs,
  loading,
  view,
  sidebarExpanded,
  filters,
  appearanceSettings,
  readingRevision,
  onOpenReadingHistoryDocument,
  onViewChange,
  onFiltersChange,
  onAppearanceChange,
  onOpenSettings,
  onImport,
  onOpenSample,
  onOpen,
  onCoverChange,
  onFavoriteChange,
  onRename,
  onDelete,
  onNotice,
  groups = [],
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onReorderGroups,
  onSetItemGroups
}: BookshelfProps) {
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<string | 'ungrouped' | null>(null)
  const [managerOpen, setManagerOpen] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const isCalendar = view === 'calendar'
  const titleQuery = query.trim().toLowerCase()
  const activeGroup = selectedGroup !== null && selectedGroup !== 'ungrouped' && !groups.some((group) => group.id === selectedGroup)
    ? null
    : selectedGroup
  const groupMembership = new Map<string, Set<string>>()
  for (const group of groups) {
    for (const member of group.items) {
      const key = `${member.owner}:${member.id}`
      const memberOf = groupMembership.get(key) ?? new Set<string>()
      memberOf.add(group.id)
      groupMembership.set(key, memberOf)
    }
  }
  const memberGroupIds = (item: ShelfItem): Set<string> =>
    groupMembership.get(`${isSite(item) ? 'site' : 'document'}:${item.id}`) ?? new Set<string>()
  const inActiveGroup = (item: ShelfItem): boolean => {
    if (activeGroup === null) return true
    if (activeGroup === 'ungrouped') return memberGroupIds(item).size === 0
    return memberGroupIds(item).has(activeGroup)
  }
  const ungroupedCount = [...docs, ...sites].filter((item) => memberGroupIds(item).size === 0).length
  const open = (item: ShelfItem) => {
    if (!isSite(item)) onOpen(item)
    else if (item.openPageId) onOpenReadingHistoryDocument(item.openPageId)
  }
  const visible = isCalendar ? [] : [...docs, ...sites].filter(doc =>
    (filters.format === 'all' || doc.format === filters.format) &&
    (view === 'all' || (view === 'reading' ? hasBeenOpened(doc) : doc.isFavorite)) &&
    inActiveGroup(doc))
  const recent = view === 'all' && !titleQuery && activeGroup === null ? visible.filter(hasBeenOpened).sort(sortDocuments.recent)[0] : undefined
  const activeSort = view === 'reading' ? 'recent' : filters.sort
  const matches = visible.filter(doc => doc.title.toLowerCase().includes(titleQuery)).sort(sortDocuments[activeSort])
  const viewTitle = shelfViews.find((item) => item.id === view)?.label
  const activeGroupName = activeGroup === null
    ? null
    : activeGroup === 'ungrouped' ? '未分组' : groups.find((group) => group.id === activeGroup)?.name ?? null
  const sectionTitle = activeGroupName ?? viewTitle
  const emptyMessage = titleQuery || filters.format !== 'all'
    ? '没有找到匹配的文档'
    : activeGroup === 'ungrouped' ? '暂无未分组文档'
    : activeGroup !== null ? '该分组暂无文档'
    : view === 'reading' ? '暂无最近阅读记录' : '暂无收藏文档'

  const changeView = (nextView: BookshelfView): void => {
    if (nextView === view && activeGroup === null) return
    setQuery('')
    setSelectedGroup(null)
    content.current?.scrollTo({ top: 0, behavior: 'instant' })
    onViewChange(nextView)
  }

  const selectGroup = (groupId: string | 'ungrouped' | null): void => {
    setSelectedGroup(groupId)
    if (view === 'calendar') onViewChange('all')
    content.current?.scrollTo({ top: 0, behavior: 'instant' })
  }

  return (
    <main
      className={`bookshelf${sidebarExpanded ? ' is-sidebar-expanded' : ''}`}
      aria-labelledby="bookshelf-title"
      aria-busy={!isCalendar && loading}
    >
      <aside className="shelf-sidebar" id="bookshelf-navigation">
        <nav className="shelf-nav" aria-label="书架视图">
          {shelfViews.map(({ id, label, icon: Icon }) => (
            <button
              className="shelf-nav-item"
              type="button"
              key={id}
              aria-label={label}
              aria-current={view === id && (id === 'calendar' || activeGroup === null) ? 'page' : undefined}
              title={!sidebarExpanded ? label : undefined}
              onClick={() => changeView(id)}
            >
              <span className="shelf-nav-icon"><Icon aria-hidden="true" strokeWidth={1.8} /></span>
              <span className="shelf-nav-label">{label}</span>
            </button>
          ))}
        </nav>
        <section className="shelf-groups-nav" aria-label="分组">
          <div className="shelf-groups-header">
            {sidebarExpanded && <span className="shelf-groups-title">分组</span>}
            <button type="button" className="shelf-groups-add" aria-label="管理分组" title="管理分组" onClick={() => setManagerOpen(true)}>
              {sidebarExpanded ? <Plus size={14} aria-hidden="true" /> : <FolderPlus size={16} aria-hidden="true" />}
            </button>
          </div>
          {groups.length > 0 && (
            <div className="shelf-groups-list">
              <button
                className="shelf-nav-item shelf-group-item"
                type="button"
                aria-label={`未分组 ${ungroupedCount}`}
                aria-current={activeGroup === 'ungrouped' ? 'page' : undefined}
                title={!sidebarExpanded ? `未分组 (${ungroupedCount})` : undefined}
                onClick={() => selectGroup('ungrouped')}
              >
                <span className="shelf-nav-icon"><Folder aria-hidden="true" strokeWidth={1.8} /></span>
                <span className="shelf-nav-label">未分组</span>
                <span className="shelf-group-count">{ungroupedCount}</span>
              </button>
              {groups.map((group) => (
                <button
                  className="shelf-nav-item shelf-group-item"
                  type="button"
                  key={group.id}
                  aria-label={`${group.name} ${group.items.length}`}
                  aria-current={activeGroup === group.id ? 'page' : undefined}
                  title={group.name}
                  onClick={() => selectGroup(group.id)}
                >
                  <span className="shelf-nav-icon"><Folder aria-hidden="true" strokeWidth={1.8} /></span>
                  <span className="shelf-nav-label shelf-group-name">{group.name}</span>
                  <span className="shelf-group-count">{group.items.length}</span>
                </button>
              ))}
            </div>
          )}
        </section>
        <button
          className="shelf-nav-item"
          type="button"
          aria-label="设置"
          title={!sidebarExpanded ? '设置' : undefined}
          onClick={onOpenSettings}
        >
          <span className="shelf-nav-icon"><Settings aria-hidden="true" strokeWidth={1.8} /></span>
          <span className="shelf-nav-label">设置</span>
        </button>
      </aside>

      <div className="bookshelf-content" ref={content}>
        <div className="bookshelf-heading">
          <h1 id="bookshelf-title" tabIndex={-1}>{isCalendar ? viewTitle : '书架'}</h1>
          {!isCalendar && (
            <BookshelfControls
              query={query}
              filters={filters}
              appearanceSettings={appearanceSettings}
              onQueryChange={setQuery}
              onFiltersChange={onFiltersChange}
              onAppearanceChange={onAppearanceChange}
              onImport={onImport}
              onImportUrl={onImportUrl}
              onCancelImport={onCancelImport}
              siteImport={siteImport}
              onNotice={onNotice}
            />
          )}
        </div>

        {isCalendar ? (
          <div className="shelf-calendar">
            <ReadingCalendar visible revision={readingRevision} onOpenDocument={onOpenReadingHistoryDocument} showMonthSummary />
          </div>
        ) : loading ? <p className="shelf-status" role="status">正在加载书架…</p> : !docs.length && !sites.length ? (
          <section className="shelf-empty" aria-labelledby="shelf-empty-title">
            <div className="shelf-empty-icon" aria-hidden="true"><LibraryBig size={32} strokeWidth={1.4} /></div>
            <h2 id="shelf-empty-title">书架还是空的</h2>
            <p>拖入文件或文件夹，或点右上角的「＋」添加资料。</p>
            <button className="shelf-action shelf-secondary" type="button" onClick={onOpenSample}>阅读示例</button>
          </section>
        ) : (
          <>
            {recent && <ContinueReadingCard key={recent.id} doc={recent} onOpen={open} />}

            <section className="shelf-library" aria-labelledby="shelf-library-title">
              <div className="shelf-library-heading">
                <h2 id="shelf-library-title">{sectionTitle}</h2>
                <div className="shelf-group-strip" role="group" aria-label="分组筛选">
                  {groups.length === 0 ? (
                    <button type="button" className="shelf-group-pill is-add" onClick={() => setManagerOpen(true)}>
                      <Plus size={13} aria-hidden="true" /> 新建分组
                    </button>
                  ) : (
                    <>
                      <button type="button" className="shelf-group-pill" aria-pressed={activeGroup === null} onClick={() => selectGroup(null)}>全部分组</button>
                      <button type="button" className="shelf-group-pill" aria-pressed={activeGroup === 'ungrouped'} onClick={() => selectGroup('ungrouped')}>未分组 ({ungroupedCount})</button>
                      {groups.map((group) => (
                        <button
                          key={group.id}
                          type="button"
                          className="shelf-group-pill"
                          title={group.name}
                          aria-pressed={activeGroup === group.id}
                          onClick={() => selectGroup(group.id)}
                        >
                          <span className="shelf-group-pill-name">{group.name}</span> ({group.items.length})
                        </button>
                      ))}
                      <button type="button" className="shelf-group-pill is-manage" onClick={() => setManagerOpen(true)}>
                        <FolderCog size={13} aria-hidden="true" /> 管理分组
                      </button>
                    </>
                  )}
                </div>
              </div>
              {matches.length ? (
                <div className="book-grid" key={view}>
                  {matches.map((doc) => (
                    <BookCard
                      key={doc.id}
                      doc={doc}
                      onOpen={open}
                      syncing={syncingSites.has(doc.id)}
                      onSync={onSync}
                      caching={Boolean(cachingSites?.has(doc.id))}
                      onCacheAssets={onCacheAssets}
                      onCoverChange={onCoverChange}
                      onFavoriteChange={onFavoriteChange}
                      onRename={onRename}
                      onDelete={onDelete}
                      onNotice={onNotice}
                      groups={groups}
                      onCreateGroup={onCreateGroup}
                      onSetItemGroups={onSetItemGroups}
                    />
                  ))}
                </div>
              ) : <p className="shelf-status" role="status" key={view}>{emptyMessage}</p>}
            </section>
          </>
        )}
      </div>
      {managerOpen && (
        <ShelfGroupManagerDialog
          groups={groups}
          onCreateGroup={onCreateGroup}
          onRenameGroup={onRenameGroup}
          onDeleteGroup={onDeleteGroup}
          onReorderGroups={onReorderGroups}
          onClose={() => setManagerOpen(false)}
        />
      )}
    </main>
  )
}
