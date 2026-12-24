import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, CalendarDays, Clock, Compass, Download, FileText, Folder, FolderInput, FolderOpen, FolderOutput, Heart, Image as ImageIcon, ImagePlus, Library, LibraryBig, MoreHorizontal, RefreshCw, Pencil, RotateCcw, Settings, Trash2 } from 'lucide-react'
import type { ComicImportUrlResult, DocSite, DocumentRecord, OpdsLibraryRecord, ShelfGroup, SiteDeleteSummary, ShelfOwner } from '../../../shared/types'
import type { AppearanceSettings } from './AppearanceControls'
import { getPdfCover } from '../engine/bookCover'
import { formatLabels } from '../engine/formatLabels'
import { BookshelfControls } from './BookshelfControls'
import type { BookshelfFilters, ShelfLinkImport } from './BookshelfControls'
import { ReadingCalendar } from './ReadingCalendar'
import { ComicDiscoverView, type DiscoverFocusTarget } from './ComicDiscoverView'
import { DeleteSiteDialog } from './DeleteSiteDialog'
import { RenameDocumentDialog } from './RenameDocumentDialog'
import { buildGroupMembership, computeAddItemToGroup, computeRemoveItemFromGroup, filterShelfFoldersAndItems, filterVisibleOpdsLibraries, formatOpdsLibraryHost, getItemGroupIds } from '../engine/shelfFolders'
import { useShelfPointerDrag } from './useShelfPointerDrag'
import type { ShelfDropTarget } from './useShelfPointerDrag'
import {
  GroupCoverThumb,
  ShelfGroupAssignDialog,
  ShelfGroupManagerDialog,
  shelfErrorMessage,
  useGroupCoverSrc,
  useItemCoverSrc
} from './ShelfGroupDialogs'
import '../styles/bookshelf.css'

const shelfViews = [
  { id: 'all', label: '全部文档', icon: BookOpen },
  { id: 'reading', label: '最近阅读', icon: Clock },
  { id: 'favorites', label: '收藏', icon: Heart },
  { id: 'discover', label: '漫画源', icon: Compass },
  { id: 'calendar', label: '阅读日历', icon: CalendarDays }
] as const

export type BookshelfView = (typeof shelfViews)[number]['id']

const titleOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

type ShelfItem = DocumentRecord | DocSite
interface ShelfDragPayload {
  item: ShelfItem
  owner: ShelfOwner
}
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
      {current ? <img src={current.src} alt="" draggable={false} /> : (
        <>
          <span className="book-cover-title">{title}</span>
          {(format === 'docx' || format === 'pdf') && <FileText className="book-cover-mark" strokeWidth={1.35} />}
          {format === 'epub' && <BookOpen className="book-cover-mark" strokeWidth={1.35} />}
          {format === 'comic' && <ImageIcon className="book-cover-mark" strokeWidth={1.35} />}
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
  isRemoteComic?: boolean
  remoteComicNewCount?: number
  comicSyncing?: boolean
  onSyncComic?: (doc: DocumentRecord) => void
  onManageComicCache?: (doc: DocumentRecord) => void
  onNotice: (message: string) => void
  groups: ShelfGroup[]
  onCreateGroup: (name: string) => Promise<ShelfGroup>
  onSetItemGroups: (itemId: string, groupIds: string[], owner: ShelfOwner) => Promise<void>
  folderContext: { id: string; name: string } | null
  dragEnabled: boolean
  dragging: boolean
  onBeginDrag?: (event: ReactPointerEvent<HTMLElement>, doc: ShelfItem) => void
}

function BookCard({ doc, onOpen, onCoverChange, onFavoriteChange, onRename, onDelete, onNotice, syncing, onSync, caching, onCacheAssets, isRemoteComic, remoteComicNewCount, comicSyncing, onSyncComic, onManageComicCache, groups, onCreateGroup, onSetItemGroups, folderContext, dragEnabled, dragging, onBeginDrag }: BookCardProps) {
  const site = isSite(doc) ? doc : null, owner = site ? 'site' : 'document'
  const remoteComicDoc = !site && doc.format === 'comic' && (isRemoteComic || doc.fileHash.startsWith('comic-site-v1:')) ? doc : null
  const [deleteSummary, setDeleteSummary] = useState<SiteDeleteSummary | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [assigning, setAssigning] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const changing = useRef(false)
  const memberGroups = groups.filter((group) => group.items.some((member) => member.id === doc.id && member.owner === owner))
  const displayGroups = folderContext ? memberGroups.filter((group) => group.id !== folderContext.id) : memberGroups
  const moveOutOfFolder = (): void => {
    closeMenu()
    if (!folderContext) return
    const { nextGroupIds, changed } = computeRemoveItemFromGroup(memberGroups.map((group) => group.id), folderContext.id)
    if (!changed) return
    onSetItemGroups(doc.id, nextGroupIds, owner)
      .then(() => onNotice(`已移出「${folderContext.name}」`))
      .catch((error) => onNotice(shelfErrorMessage(error)))
  }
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
    <article
      className={`book-card${dragging ? ' is-dragging' : ''}`}
      onPointerDown={(event) => {
        if (!dragEnabled || (event.target as HTMLElement).closest('.book-card-actions')) return
        onBeginDrag?.(event, doc)
      }}
    >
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
            {remoteComicDoc && <span className="book-card-online-badge"> · 在线</span>}
            {remoteComicDoc && remoteComicNewCount ? <span className="book-card-new-badge"> · +{remoteComicNewCount} 话</span> : null}
            {site && site.readyCount < site.pageCount && ` · ${site.readyCount}/${site.pageCount} 页可读`}
            {(syncing || comicSyncing) && ' · 正在同步…'}
            {caching && ` · 缓存图片中${site && site.pendingAssetCount > 0 ? ` (${site.pendingAssetCount})` : '…'}`}
          </span>
          <span className="book-card-progress">已阅读 <ReadingPercent percent={getShelfReadingPercent(doc)} /></span>
          {displayGroups.length > 0 && (
            <span className="book-card-groups">
              {displayGroups.slice(0, 2).map((group) => (
                <span key={group.id} className="book-card-group-tag" title={group.name}>
                  <Folder size={10} aria-hidden="true" /> {group.name}
                </span>
              ))}
              {displayGroups.length > 2 && <span className="book-card-group-tag is-more">+{displayGroups.length - 2}</span>}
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
            {folderContext && (
              <button type="button" onClick={moveOutOfFolder}>
                <FolderOutput size={16} aria-hidden="true" /> 移出此分组
              </button>
            )}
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
            {remoteComicDoc && (onSyncComic || onManageComicCache) && <>
              <div className="book-actions-divider" role="separator" />
              {onSyncComic && (
                <button type="button" disabled={comicSyncing} onClick={() => { closeMenu(); onSyncComic(remoteComicDoc) }}>
                  <RefreshCw size={16} className={comicSyncing ? 'comic-spin' : undefined} aria-hidden="true" /> {comicSyncing ? '同步中…' : '同步更新'}
                </button>
              )}
              {onManageComicCache && (
                <button type="button" onClick={() => { closeMenu(); onManageComicCache(remoteComicDoc) }}>
                  <Download size={16} aria-hidden="true" /> 离线缓存管理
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

interface BookshelfProps extends Omit<BookCardProps, 'doc' | 'onOpen' | 'syncing' | 'caching' | 'isRemoteComic' | 'remoteComicNewCount' | 'comicSyncing' | 'folderContext' | 'dragEnabled' | 'dragging' | 'onBeginDrag'> {
  onOpen: (doc: DocumentRecord) => void
  syncingSites: ReadonlySet<string>
  cachingSites?: ReadonlySet<string>
  remoteComicIds?: ReadonlySet<string>
  remoteComicNewCounts?: Readonly<Record<string, number>>
  syncingComics?: ReadonlySet<string>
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
  onImportComicFolder?: () => void
  onComicImported?: (result: ComicImportUrlResult) => void | Promise<void>
  onImportComicUrl?: () => void
  onBrowseOpds?: () => void
  onOpenSample: () => void
  onRenameGroup: (groupId: string, name: string) => Promise<void>
  onDeleteGroup: (groupId: string) => Promise<void>
  onReorderGroups: (groupIds: string[]) => Promise<void>
  onChooseGroupCover: (groupId: string) => Promise<void>
  onResetGroupCover: (groupId: string) => Promise<void>
  opdsLibraries?: OpdsLibraryRecord[]
  onOpenOpdsLibrary?: (libraryId: string) => void
  onEditOpdsLibrary?: (libraryId: string) => void
  onDeleteOpdsLibrary?: (libraryId: string) => Promise<void>
  onComicDiscoverImported?: (result: ComicImportUrlResult) => void | Promise<void>
  discoverFocusTarget?: DiscoverFocusTarget | null
  pluginRevision?: number
  onOpdsLibrariesChanged?: (libs: OpdsLibraryRecord[]) => void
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

function FolderMiniTile({ item }: { item: ShelfItem }) {
  const src = useItemCoverSrc({ id: item.id, coverId: item.coverId, owner: isSite(item) ? 'site' : 'document' })
  return (
    <span className="folder-mini" data-format={item.format} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : item.format === 'epub' ? <BookOpen size={11} strokeWidth={1.5} /> : item.format === 'comic' ? <ImageIcon size={11} strokeWidth={1.5} /> : <FileText size={11} strokeWidth={1.5} />}
    </span>
  )
}

interface GroupFolderCardProps {
  group: ShelfGroup
  members: ShelfItem[]
  canMoveUp: boolean
  canMoveDown: boolean
  onOpen: () => void
  onChooseCover: () => Promise<void>
  onResetCover: () => Promise<void>
  onRename: (name: string) => Promise<void>
  onDelete: () => Promise<void>
  onMove: (direction: -1 | 1) => void
  onError: (error: unknown) => void
  dropActive: boolean
}

function GroupFolderCard({
  group, members, canMoveUp, canMoveDown, onOpen, onChooseCover, onResetCover, onRename, onDelete, onMove, onError, dropActive
}: GroupFolderCardProps) {
  const coverSrc = useGroupCoverSrc(group)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const count = group.items.length

  useEffect(() => {
    if (!menuOpen) return
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) {
        setMenuOpen(false)
        setConfirmDelete(false)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [menuOpen])

  const runAction = (action: () => Promise<void>): void => {
    setMenuOpen(false)
    setConfirmDelete(false)
    action().catch(onError)
  }

  return (
    <article className={`folder-card${menuOpen ? ' is-menu-open' : ''}${dropActive ? ' is-drop-target' : ''}`} data-drop-folder-id={group.id}>
      <button type="button" className="folder-card-open" onClick={onOpen} aria-label={`打开分组 ${group.name}，${count} 项`}>
        <span className="folder-tab" aria-hidden="true" />
        <span className="folder-cover">
          {coverSrc ? <img src={coverSrc} alt="" draggable={false} /> : group.coverId ? null : members.length ? (
            <span className="folder-cover-mosaic" aria-hidden="true">
              {members.map((item) => (
                <FolderMiniTile key={`${isSite(item) ? 'site' : 'document'}:${item.id}`} item={item} />
              ))}
            </span>
          ) : (
            <span className="folder-cover-empty" aria-hidden="true">
              <FolderOpen size={26} strokeWidth={1.35} />
            </span>
          )}
          {dropActive && (
            <span className="folder-drop-indicator" aria-hidden="true">
              <FolderInput size={22} strokeWidth={1.8} />
            </span>
          )}
          <span className="folder-cover-count">{count}</span>
        </span>
      </button>
      <div className="folder-card-details">
        <div className="folder-card-title-row">
        <span className="folder-card-name" title={group.name}>{group.name}</span>
        <div className="folder-card-menu" ref={menu}>
          <button
            type="button"
            className="book-actions-trigger"
            aria-label={`《${group.name}》的更多选项`}
            aria-expanded={menuOpen}
            title="更多选项"
            onClick={() => {
              setMenuOpen((open) => !open)
              setConfirmDelete(false)
            }}
          >
            <MoreHorizontal size={17} />
          </button>
          {menuOpen && (
            <div className="book-actions-panel">
              <button type="button" onClick={() => runAction(onChooseCover)}>
                <ImagePlus size={15} aria-hidden="true" /> 更换封面
              </button>
              {group.coverId && (
                <button type="button" onClick={() => runAction(onResetCover)}>
                  <RotateCcw size={14} aria-hidden="true" /> 恢复默认封面
                </button>
              )}
              <button type="button" onClick={() => {
                setMenuOpen(false)
                setRenaming(true)
              }}>
                <Pencil size={15} aria-hidden="true" /> 重命名
              </button>
              <button type="button" disabled={!canMoveUp} onClick={() => {
                setMenuOpen(false)
                onMove(-1)
              }}>
                <ArrowLeft size={15} aria-hidden="true" /> 前移
              </button>
              <button type="button" disabled={!canMoveDown} onClick={() => {
                setMenuOpen(false)
                onMove(1)
              }}>
                <ArrowRight size={15} aria-hidden="true" /> 后移
              </button>
              <div className="book-actions-divider" role="separator" />
              <button
                type="button"
                className={confirmDelete ? 'book-actions-danger is-confirming' : 'book-actions-danger'}
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true)
                    return
                  }
                  runAction(onDelete)
                }}
              >
                <Trash2 size={15} aria-hidden="true" /> {confirmDelete ? '确认删除' : '删除分组'}
              </button>
            </div>
          )}
        </div>
        </div>
        <span className="folder-card-sub">{count} 项</span>
      </div>
      {renaming && (
        <RenameDocumentDialog
          title={group.name}
          kind="分组"
          onRename={onRename}
          onClose={() => setRenaming(false)}
        />
      )}
    </article>
  )
}

function OpdsFolderCard({
  library,
  onOpen,
  onEdit,
  onDelete,
  onError
}: {
  library: OpdsLibraryRecord
  onOpen: () => void
  onEdit: () => void
  onDelete: () => Promise<void>
  onError: (error: unknown) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const hostLabel = formatOpdsLibraryHost(library.catalogUrl)

  useEffect(() => {
    if (!menuOpen) return
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) {
        setMenuOpen(false)
        setConfirmDelete(false)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [menuOpen])

  return (
    <article className={`folder-card is-opds${menuOpen ? ' is-menu-open' : ''}`}>
      <button type="button" className="folder-card-open" onClick={onOpen} aria-label={`打开 OPDS 书库 ${library.name}`}>
        <span className="folder-tab" aria-hidden="true" />
        <span className="folder-cover">
          <span className="folder-opds-glyph" aria-hidden="true">
            <Library size={28} strokeWidth={1.35} />
          </span>
          <span className="folder-cover-count is-opds">OPDS</span>
        </span>
      </button>
      <div className="folder-card-details">
        <div className="folder-card-title-row">
          <span className="folder-card-name" title={library.name}>{library.name}</span>
          <div className="folder-card-menu" ref={menu}>
            <button
              type="button"
              className="book-actions-trigger"
              aria-label={`《${library.name}》的更多选项`}
              aria-expanded={menuOpen}
              title="更多选项"
              onClick={() => {
                setMenuOpen((open) => !open)
                setConfirmDelete(false)
              }}
            >
              <MoreHorizontal size={17} />
            </button>
            {menuOpen && (
              <div className="book-actions-panel">
                <button type="button" onClick={() => { setMenuOpen(false); onOpen() }}>
                  <Library size={15} aria-hidden="true" /> 浏览书库
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); onEdit() }}>
                  <Pencil size={15} aria-hidden="true" /> 编辑书库
                </button>
                <div className="book-actions-divider" role="separator" />
                <button
                  type="button"
                  className={confirmDelete ? 'book-actions-danger is-confirming' : 'book-actions-danger'}
                  onClick={() => {
                    if (!confirmDelete) {
                      setConfirmDelete(true)
                      return
                    }
                    setMenuOpen(false)
                    setConfirmDelete(false)
                    onDelete().catch(onError)
                  }}
                >
                  <Trash2 size={15} aria-hidden="true" /> {confirmDelete ? '确认删除' : '删除书库'}
                </button>
              </div>
            )}
          </div>
        </div>
        <span className="folder-card-sub" title={library.catalogUrl}>{hostLabel}</span>
      </div>
    </article>
  )
}

export function Bookshelf({
  sites = [], syncingSites, onSync, cachingSites, onCacheAssets, remoteComicIds, remoteComicNewCounts, syncingComics, onSyncComic, onManageComicCache, onImportUrl, onCancelImport, siteImport,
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
  onImportComicFolder,
  onComicImported,
  onImportComicUrl,
  onBrowseOpds,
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
  onSetItemGroups,
  onChooseGroupCover,
  onResetGroupCover,
  opdsLibraries = [],
  onOpenOpdsLibrary,
  onEditOpdsLibrary,
  onDeleteOpdsLibrary,
  onComicDiscoverImported,
  discoverFocusTarget,
  pluginRevision,
  onOpdsLibrariesChanged
}: BookshelfProps) {
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null)
  const [managerOpen, setManagerOpen] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const isCalendar = view === 'calendar'
  const isDiscover = view === 'discover'
  const [discoverMounted, setDiscoverMounted] = useState(isDiscover)
  const discoverScrollTopRef = useRef(0)
  useEffect(() => {
    if (isDiscover) setDiscoverMounted(true)
  }, [isDiscover])
  useLayoutEffect(() => {
    if (isDiscover && content.current) {
      content.current.scrollTop = discoverScrollTopRef.current
    }
  }, [isDiscover])
  const titleQuery = query.trim().toLowerCase()
  const activeGroup = selectedGroup !== null && !groups.some((group) => group.id === selectedGroup) ? null : selectedGroup
  const currentGroup = activeGroup !== null ? groups.find((group) => group.id === activeGroup) ?? null : null
  const membership = buildGroupMembership(groups)
  const reportError = (error: unknown): void => onNotice(shelfErrorMessage(error))
  const open = (item: ShelfItem) => {
    if (!isSite(item)) onOpen(item)
    else if (item.openPageId) onOpenReadingHistoryDocument(item.openPageId)
  }

  const entries = [...docs, ...sites].map((item) => ({
    id: item.id,
    title: item.title,
    format: item.format,
    owner: (isSite(item) ? 'site' : 'document') as ShelfOwner,
    item
  }))
  const itemByKey = new Map(entries.map((entry) => [`${entry.owner}:${entry.id}`, entry.item] as const))
  const viewEntries = (isCalendar || isDiscover) ? [] : entries.filter((entry) =>
    view === 'all' || (view === 'reading' ? hasBeenOpened(entry.item) : entry.item.isFavorite))
  const { visibleFolders, visibleItems } = filterShelfFoldersAndItems({
    items: viewEntries,
    groups,
    membership,
    inAllView: view === 'all',
    activeGroupId: activeGroup,
    format: filters.format,
    query
  })
  const visibleOpdsLibraries = (isCalendar || isDiscover) ? [] : filterVisibleOpdsLibraries({
    libraries: opdsLibraries,
    inAllView: view === 'all',
    activeGroupId: activeGroup,
    format: filters.format,
    query
  })
  const recent = view === 'all' && !titleQuery && activeGroup === null
    ? entries
        .filter((entry) => filters.format === 'all' || entry.format === filters.format)
        .map((entry) => entry.item)
        .filter(hasBeenOpened)
        .sort(sortDocuments.recent)[0]
    : undefined
  const activeSort = view === 'reading' ? 'recent' : filters.sort
  const matches = visibleItems.map((entry) => entry.item).sort(sortDocuments[activeSort])
  const viewTitle = shelfViews.find((item) => item.id === view)?.label
  const sectionTitle = currentGroup?.name ?? viewTitle
  const emptyMessage = titleQuery || filters.format !== 'all'
    ? '没有找到匹配的文档'
    : activeGroup !== null ? '该分组暂无文档'
    : view === 'reading' ? '暂无最近阅读记录' : '暂无收藏文档'
  const folderContext = currentGroup ? { id: currentGroup.id, name: currentGroup.name } : null
  const dragEnabled = groups.length > 0 || activeGroup !== null

  const changeView = (nextView: BookshelfView): void => {
    if (nextView === view && activeGroup === null) return
    if (isDiscover && nextView !== 'discover') {
      discoverScrollTopRef.current = content.current?.scrollTop ?? 0
    }
    setQuery('')
    setSelectedGroup(null)
    if (nextView !== 'discover') {
      content.current?.scrollTo({ top: 0, behavior: 'instant' })
    }
    onViewChange(nextView)
  }

  const selectGroup = (groupId: string | null): void => {
    if (isDiscover) {
      discoverScrollTopRef.current = content.current?.scrollTop ?? 0
    }
    setSelectedGroup(groupId)
    if (view === 'calendar' || view === 'discover') onViewChange('all')
    content.current?.scrollTo({ top: 0, behavior: 'instant' })
  }

  const moveGroup = (index: number, direction: -1 | 1): void => {
    const next = groups.map((group) => group.id)
    const target = index + direction
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    onReorderGroups(next).catch(reportError)
  }

  const handleShelfDrop = (payload: ShelfDragPayload, target: ShelfDropTarget): void => {
    const currentIds = getItemGroupIds(membership, payload.item.id, payload.owner)
    if (target.kind === 'folder') {
      const group = groups.find((candidate) => candidate.id === target.groupId)
      if (!group) return
      const { nextGroupIds, changed } = computeAddItemToGroup(currentIds, group.id)
      if (!changed) {
        onNotice(`已在「${group.name}」中`)
        return
      }
      onSetItemGroups(payload.item.id, nextGroupIds, payload.owner)
        .then(() => onNotice(`已移入「${group.name}」`))
        .catch(reportError)
      return
    }
    if (!currentGroup) return
    const { nextGroupIds, changed } = computeRemoveItemFromGroup(currentIds, currentGroup.id)
    if (!changed) return
    onSetItemGroups(payload.item.id, nextGroupIds, payload.owner)
      .then(() => onNotice(`已移出「${currentGroup.name}」`))
      .catch(reportError)
  }

  const drag = useShelfPointerDrag<ShelfDragPayload>({
    resolveTarget: (x, y) => {
      for (const element of document.elementsFromPoint(x, y)) {
        const folder = element.closest<HTMLElement>('[data-drop-folder-id]')
        if (folder?.dataset.dropFolderId) return { kind: 'folder', groupId: folder.dataset.dropFolderId }
        if (currentGroup && element.closest('[data-drop-root="true"]')) return { kind: 'root' }
      }
      return null
    },
    onDrop: handleShelfDrop,
    scrollContainer: () => content.current
  })

  const beginCardDrag = (event: ReactPointerEvent<HTMLElement>, item: ShelfItem): void => {
    if (!dragEnabled || document.querySelector('dialog[open], .book-actions-panel')) return
    const card = event.currentTarget
    const owner: ShelfOwner = isSite(item) ? 'site' : 'document'
    drag.begin(event, { item, owner }, () => card.querySelector<HTMLImageElement>('.book-cover img')?.getAttribute('src') ?? null)
  }

  const dragging = drag.session
  const dropTarget = dragging?.target ?? null

  return (
      <main
      className={`bookshelf${sidebarExpanded ? ' is-sidebar-expanded' : ''}${dragging ? ' is-dragging-item' : ''}`}
      aria-labelledby="bookshelf-title"
      aria-busy={!isCalendar && !isDiscover && loading}
    >
      <aside className="shelf-sidebar" id="bookshelf-navigation">
        <nav className="shelf-nav" aria-label="书架视图">
          {shelfViews.map(({ id, label, icon: Icon }) => (
            <button
              className="shelf-nav-item"
              type="button"
              key={id}
              aria-label={label}
              aria-current={view === id && (id === 'calendar' || id === 'discover' || activeGroup === null) ? 'page' : undefined}
              title={!sidebarExpanded ? label : undefined}
              onClick={() => changeView(id)}
            >
              <span className="shelf-nav-icon"><Icon aria-hidden="true" strokeWidth={1.8} /></span>
              <span className="shelf-nav-label">{label}</span>
            </button>
          ))}
        </nav>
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

      <div
        className="bookshelf-content"
        ref={content}
        onScroll={(e) => {
          if (isDiscover) discoverScrollTopRef.current = e.currentTarget.scrollTop
        }}
      >
        <div className="bookshelf-heading">
          <h1 id="bookshelf-title" tabIndex={-1}>{(isCalendar || isDiscover) ? viewTitle : '书架'}</h1>
          {!isCalendar && !isDiscover && (
            <BookshelfControls
              query={query}
              filters={filters}
              appearanceSettings={appearanceSettings}
              onQueryChange={setQuery}
              onFiltersChange={onFiltersChange}
              onAppearanceChange={onAppearanceChange}
              onImport={onImport}
              onOpenComicDiscover={() => changeView('discover')}
              onImportComicFolder={onImportComicFolder}
              onComicImported={onComicImported}
              onImportUrl={onImportUrl}
              onCancelImport={onCancelImport}
              siteImport={siteImport}
              onNotice={onNotice}
              onOpenGroupManager={() => setManagerOpen(true)}
              groupManagerOpen={managerOpen}
            />
          )}
        </div>

        {(discoverMounted || isDiscover) && (
          <div style={isDiscover ? undefined : { display: 'none' }} aria-hidden={!isDiscover || undefined}>
            <ComicDiscoverView
              active={isDiscover}
              externalOpdsLibraries={opdsLibraries}
              onImported={onComicDiscoverImported ?? (() => undefined)}
              focusTarget={discoverFocusTarget}
              pluginRevision={pluginRevision}
              onOpdsLibrariesChanged={onOpdsLibrariesChanged}
              onOpenDoc={onOpen}
              onManageCache={onManageComicCache}
              onNotice={onNotice}
            />
          </div>
        )}
        {isDiscover ? null : isCalendar ? (
          <div className="shelf-calendar">
            <ReadingCalendar visible revision={readingRevision} onOpenDocument={onOpenReadingHistoryDocument} showMonthSummary />
          </div>
        ) : loading ? <p className="shelf-status" role="status">正在加载书架…</p> : !docs.length && !sites.length && !groups.length && !opdsLibraries.length ? (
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
                {activeGroup !== null ? (
                  <div
                    className={`shelf-folder-breadcrumb${dropTarget?.kind === 'root' ? ' is-drop-target' : ''}`}
                    data-drop-root="true"
                  >
                    <button type="button" className="shelf-icon-btn" aria-label="返回书架" title="返回书架" onClick={() => selectGroup(null)}>
                      <ArrowLeft size={17} aria-hidden="true" />
                    </button>
                    {currentGroup && <GroupCoverThumb group={currentGroup} size={28} />}
                    <h2 id="shelf-library-title">{sectionTitle}</h2>
                    <span className="shelf-count-badge" aria-label={`${matches.length} 项`}>{matches.length}</span>
                    {dropTarget?.kind === 'root' && <FolderOutput size={15} aria-hidden="true" />}
                  </div>
                ) : (
                  <h2 id="shelf-library-title">{sectionTitle}</h2>
                )}
                {currentGroup && (
                  <div className="shelf-group-toolbar">
                    <button type="button" className="shelf-icon-btn" title="更换封面" aria-label="更换封面" onClick={() => void onChooseGroupCover(currentGroup.id).catch(reportError)}>
                      <ImagePlus size={15} aria-hidden="true" />
                    </button>
                    {currentGroup.coverId && (
                      <button type="button" className="shelf-icon-btn" title="恢复默认封面" aria-label="恢复默认封面" onClick={() => void onResetGroupCover(currentGroup.id).catch(reportError)}>
                        <RotateCcw size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {visibleFolders.length || visibleOpdsLibraries.length || matches.length ? (
                <div className="book-grid" key={view}>
                  {visibleFolders.map((group) => {
                    const index = groups.indexOf(group)
                    return (
                      <GroupFolderCard
                        key={group.id}
                        group={group}
                        members={group.items
                          .slice(0, 4)
                          .map((member) => itemByKey.get(`${member.owner}:${member.id}`))
                          .filter((item): item is ShelfItem => Boolean(item))}
                        canMoveUp={index > 0}
                        canMoveDown={index < groups.length - 1}
                        dropActive={dropTarget?.kind === 'folder' && dropTarget.groupId === group.id}
                        onOpen={() => selectGroup(group.id)}
                        onChooseCover={() => onChooseGroupCover(group.id)}
                        onResetCover={() => onResetGroupCover(group.id)}
                        onRename={(name) => onRenameGroup(group.id, name)}
                        onDelete={() => onDeleteGroup(group.id)}
                        onMove={(direction) => moveGroup(index, direction)}
                        onError={reportError}
                      />
                    )
                  })}
                  {visibleOpdsLibraries.map((library) => (
                    <OpdsFolderCard
                      key={`opds:${library.id}`}
                      library={library}
                      onOpen={() => onOpenOpdsLibrary?.(library.id)}
                      onEdit={() => onEditOpdsLibrary?.(library.id)}
                      onDelete={() => onDeleteOpdsLibrary ? onDeleteOpdsLibrary(library.id) : Promise.resolve()}
                      onError={reportError}
                    />
                  ))}
                  {matches.map((doc) => (
                    <BookCard
                      key={doc.id}
                      doc={doc}
                      onOpen={open}
                      syncing={syncingSites.has(doc.id)}
                      onSync={onSync}
                      caching={Boolean(cachingSites?.has(doc.id))}
                      onCacheAssets={onCacheAssets}
                      isRemoteComic={Boolean(remoteComicIds?.has(doc.id))}
                      remoteComicNewCount={remoteComicNewCounts?.[doc.id]}
                      comicSyncing={Boolean(syncingComics?.has(doc.id))}
                      onSyncComic={onSyncComic}
                      onManageComicCache={onManageComicCache}
                      onCoverChange={onCoverChange}
                      onFavoriteChange={onFavoriteChange}
                      onRename={onRename}
                      onDelete={onDelete}
                      onNotice={onNotice}
                      groups={groups}
                      onCreateGroup={onCreateGroup}
                      onSetItemGroups={onSetItemGroups}
                      folderContext={folderContext}
                      dragEnabled={dragEnabled}
                      dragging={dragging?.payload.item.id === doc.id && dragging.payload.owner === (isSite(doc) ? 'site' : 'document')}
                      onBeginDrag={beginCardDrag}
                    />
                  ))}
                </div>
              ) : <p className="shelf-status" role="status" key={view}>{emptyMessage}</p>}
            </section>
          </>
        )}
      </div>
      {dragging && (
        <div
          className="shelf-drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate3d(${dragging.x}px, ${dragging.y}px, 0) translate(-50%, -50%) rotate(-2deg)` }}
        >
          <span className="shelf-drag-ghost-cover" data-format={dragging.payload.item.format}>
            {dragging.coverSrc ? <img src={dragging.coverSrc} alt="" draggable={false} /> : dragging.payload.item.format === 'epub' ? <BookOpen size={16} strokeWidth={1.5} /> : dragging.payload.item.format === 'comic' ? <ImageIcon size={16} strokeWidth={1.5} /> : <FileText size={16} strokeWidth={1.5} />}
          </span>
          <span className="shelf-drag-ghost-title">{dragging.payload.item.title}</span>
        </div>
      )}
      {managerOpen && (
        <ShelfGroupManagerDialog
          groups={groups}
          onCreateGroup={onCreateGroup}
          onRenameGroup={onRenameGroup}
          onDeleteGroup={onDeleteGroup}
          onReorderGroups={onReorderGroups}
          onChooseGroupCover={onChooseGroupCover}
          onResetGroupCover={onResetGroupCover}
          onClose={() => setManagerOpen(false)}
        />
      )}
    </main>
  )
}
