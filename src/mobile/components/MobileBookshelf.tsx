import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Folder,
  FolderInput,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  FilePlus,
  FileText,
  Heart,
  Image as ImageIcon,
  ImagePlus,
  Inbox,
  Moon,
  MoreVertical,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  AlertCircle,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X,
  Download,
  Globe,
  Home,
  Link2,
  Pause,
  Puzzle,
  RefreshCw,
  Library,
  ExternalLink
} from 'lucide-react'
import { MOONBEAM_COMICS_TUTORIAL_URL, MOONBEAM_DOCSITE_TUTORIAL_URL, MOONBEAM_IMPORT_TUTORIAL_URL } from '../../shared/docsLinks'
import type { ComicImportUrlResult, DocFormat, DocSite, DocumentRecord, OpdsLibraryRecord, ShelfGroup, ShelfOwner, SiteDeleteSummary, SiteImportActivity } from '../../shared/types'
import { detectUrlImportKind } from '../../shared/comics/suwayomiClient'
import type { ShelfLinkImport } from '../../renderer/src/components/BookshelfControls'
import { buildGroupMembership, computeAddItemToGroup, computeRemoveItemFromGroup, filterShelfFoldersAndItems, filterVisibleOpdsLibraries, formatOpdsLibraryHost, getItemGroupIds } from '../../renderer/src/engine/shelfFolders'
import { useShelfPointerDrag } from '../../renderer/src/components/useShelfPointerDrag'
import type { ShelfDropTarget } from '../../renderer/src/components/useShelfPointerDrag'
import { getPdfCover } from '../../renderer/src/engine/bookCover'
import { shelfErrorMessage, useGroupCoverSrc, useItemCoverSrc } from '../../renderer/src/components/ShelfGroupDialogs'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { dismissNativeTextSelection } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'

const NO_GROUP_NAMES: string[] = []

interface MobileDragPayload {
  id: string
  title: string
  format: DocFormat
  owner: ShelfOwner
}

type ShelfScope = 'all' | 'recent' | 'favorites'
type FormatFilter = DocFormat | 'all'
type SortOption = 'recent' | 'added' | 'title'

const FORMAT_CHOICES: Array<{ value: FormatFilter; label: string }> = [
  { value: 'all', label: '全部格式' },
  { value: 'pdf', label: 'PDF' },
  { value: 'md', label: 'Markdown' },
  { value: 'docx', label: 'Word' },
  { value: 'epub', label: 'EPUB' },
  { value: 'txt', label: 'TXT' },
  { value: 'comic', label: '漫画' },
  { value: 'html', label: '文档站' }
]

const FORMAT_LABELS: Record<DocFormat, string> = {
  pdf: 'PDF',
  md: 'Markdown',
  docx: 'Word',
  txt: 'TXT',
  epub: 'EPUB',
  html: 'DocSite',
  comic: '漫画'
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

type PasteMode = 'auto' | 'site' | 'comic'
const pasteModeChoices: Array<{ value: PasteMode; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'site', label: '文档站' },
  { value: 'comic', label: '漫画' }
]

interface MobileBookshelfProps {
  docs: DocumentRecord[]
  loading: boolean
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenDoc: (doc: DocumentRecord) => void
  onImport: () => void
  onOpenComicDiscover?: () => void
  onImportComicFolder?: () => Promise<void>
  onComicImported?: (result: ComicImportUrlResult) => void
  remoteComicIds?: Set<string>
  remoteComicNewCounts?: Record<string, number>
  syncingComics?: Set<string>
  onSyncComic?: (docId: string) => void
  onOpenComicCache?: (doc: DocumentRecord) => void
  onOpenSample: () => void
  onToggleFavorite: (docId: string, nextFavorite: boolean, owner?: ShelfOwner) => void
  onRenameDoc: (docId: string, title: string, owner?: ShelfOwner) => Promise<void>
  onChooseCover: (docId: string, owner?: ShelfOwner) => Promise<void>
  onResetCover: (docId: string, owner?: ShelfOwner) => Promise<void>
  onDeleteDoc: (docId: string) => void
  availableUpdateVersion?: string | null
  onOpenUpdateNotice?: () => void
  groups: ShelfGroup[]
  onCreateGroup: (name: string) => Promise<ShelfGroup>
  onRenameGroup: (groupId: string, name: string) => Promise<void>
  onDeleteGroup: (groupId: string) => Promise<void>
  onReorderGroups: (groupIds: string[]) => Promise<void>
  onSetItemGroups: (itemId: string, groupIds: string[], owner: ShelfOwner) => Promise<void>
  onChooseGroupCover: (groupId: string) => Promise<void>
  onResetGroupCover: (groupId: string) => Promise<void>
  onNotice?: (message: string) => void
  sites: DocSite[]
  siteImport: ShelfLinkImport | null
  syncingSites: Set<string>
  cachingSites: Set<string>
  onOpenSite: (site: DocSite) => void
  onImportUrl: (url: string) => Promise<boolean>
  onCancelImport: () => void
  onSyncSite: (site: DocSite) => void
  onCacheSiteAssets: (site: DocSite) => void
  onDeleteSite: (siteId: string) => void
  opdsLibraries?: OpdsLibraryRecord[]
  onOpenOpdsLibrary?: (libraryId: string) => void
  onEditOpdsLibrary?: (libraryId: string) => void
  onDeleteOpdsLibrary?: (libraryId: string) => Promise<void>
}

type ShelfEntry = { id: string; title: string; format: DocFormat } & (
  | { owner: 'document'; doc: DocumentRecord }
  | { owner: 'site'; site: DocSite }
)

function entryInScope(entry: ShelfEntry, scope: ShelfScope): boolean {
  if (scope === 'favorites') return entry.owner === 'document' ? entry.doc.isFavorite : entry.site.isFavorite
  if (scope === 'recent') return entry.owner === 'document' ? hasBeenOpened(entry.doc) : entry.site.lastOpenedAt !== null
  return true
}

function entryCreatedAt(entry: ShelfEntry): number {
  return entry.owner === 'document' ? entry.doc.createdAt : entry.site.createdAt
}

function entryUpdatedAt(entry: ShelfEntry): number {
  return entry.owner === 'document' ? entry.doc.updatedAt : entry.site.createdAt
}

function entryOpenedAt(entry: ShelfEntry): number {
  return entry.owner === 'document' ? getOpenedTimestamp(entry.doc) : entry.site.lastOpenedAt ?? -1
}

const IMPORT_PHASE_LABELS: Record<SiteImportActivity['phase'], string> = {
  queued: '等待中',
  home: '连接首页',
  index: '读取索引',
  paths: '确认路径',
  page: '读取页面',
  asset: '下载图片',
  navigation: '整理导航'
}

function importActivityLabel(activity: SiteImportActivity): string {
  return IMPORT_PHASE_LABELS[activity.phase]
}

function importActivityProgress(activity: SiteImportActivity): { value: number; max: number } | null {
  if (activity.phase === 'paths') return { value: activity.checked, max: Math.max(1, activity.total) }
  if (activity.phase === 'page' || activity.phase === 'asset') return { value: activity.ready, max: Math.max(1, activity.total) }
  if (activity.phase === 'navigation') return { value: activity.ready, max: Math.max(1, activity.total) }
  return null
}

const MobileSiteCard: React.FC<{
  site: DocSite
  groupNames: string[]
  dragging: boolean
  busy: string | null
  onBeginDrag: (event: ReactPointerEvent<HTMLElement>, site: DocSite) => void
  onOpen: () => void
  onOpenActions: () => void
}> = React.memo(({ site, groupNames, dragging, busy, onBeginDrag, onOpen, onOpenActions }) => {
  const coverUrl = useItemCoverSrc({ id: site.id, coverId: site.coverId, owner: 'site' })
  const importing = site.readyCount < site.pageCount
  const status = busy ?? (importing
    ? `导入中 ${site.readyCount}/${site.pageCount} 页`
    : `${site.readyCount} 页 · 已读 ${site.readPages}`)

  return (
    <div
      className={`m-book-card m-site-card${dragging ? ' is-dragging' : ''}`}
      data-format="html"
      onClick={onOpen}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('.m-book-more')) return
        onBeginDrag(event, site)
      }}
    >
      <div className="m-book-cover m-site-cover" data-format="html">
        <div className="m-book-cover-spine" />
        {coverUrl ? (
          <img draggable={false} src={coverUrl} alt="" loading="lazy" />
        ) : (
          <span className="m-site-art" aria-hidden="true">
            <Globe size={34} strokeWidth={1.3} />
          </span>
        )}
        <span className="m-book-format-badge">文档站</span>
        {!coverUrl && <div className="m-book-cover-title">{site.title}</div>}
        {site.isFavorite && (
          <span className="m-book-fav-dot" aria-label="已收藏">
            <Heart size={14} fill="currentColor" />
          </span>
        )}
      </div>

      <div className="m-book-meta">
        <div className="m-book-meta-row">
          <div className="m-book-name">{site.title}</div>
          <button
            type="button"
            className="m-book-more"
            aria-label="文档站操作"
            onClick={(e) => {
              e.stopPropagation()
              onOpenActions()
            }}
          >
            <MoreVertical size={17} />
          </button>
        </div>

        {groupNames.length > 0 && (
          <div className="m-book-group-row">
            <span className="m-book-group-pill">{groupNames[0]}</span>
            {groupNames.length > 1 && <span className="m-book-group-pill is-more">+{groupNames.length - 1}</span>}
          </div>
        )}

        <div className="m-book-sub">
          <span>{status}</span>
          {site.pendingAssetCount > 0 && <span>待缓存 {site.pendingAssetCount} 图</span>}
        </div>
      </div>
    </div>
  )
})
MobileSiteCard.displayName = 'MobileSiteCard'

function MobileFolderMiniTile({ entry }: { entry: ShelfEntry }) {
  const src = useItemCoverSrc({
    id: entry.id,
    coverId: entry.owner === 'document' ? entry.doc.coverId : entry.site.coverId,
    owner: entry.owner
  })
  if (entry.owner === 'site') {
    return (
      <span className="m-folder-mini" data-format="html" aria-hidden="true">
        {src ? <img draggable={false} src={src} alt="" /> : <Globe size={10} strokeWidth={1.5} />}
      </span>
    )
  }
  const doc = entry.doc
  return (
    <span className="m-folder-mini" data-format={doc.format} aria-hidden="true">
      {src ? <img draggable={false} src={src} alt="" /> : doc.format === 'epub' ? <BookOpen size={10} strokeWidth={1.5} /> : doc.format === 'comic' ? <ImageIcon size={10} strokeWidth={1.5} /> : <FileText size={10} strokeWidth={1.5} />}
    </span>
  )
}

function MobileFolderCover({ group, members }: { group: ShelfGroup; members: ShelfEntry[] }) {
  const src = useGroupCoverSrc(group)
  return (
    <span className="m-folder-cover" aria-hidden="true">
      {src ? <img draggable={false} src={src} alt="" /> : group.coverId ? null : members.length ? (
        <span className="m-folder-mosaic">
          {members.map((entry) => <MobileFolderMiniTile key={`${entry.owner}:${entry.id}`} entry={entry} />)}
        </span>
      ) : (
        <span className="m-folder-empty"><FolderOpen size={24} strokeWidth={1.35} /></span>
      )}
      <span className="m-folder-count">{group.items.length}</span>
    </span>
  )
}

function MobileGroupThumb({ group }: { group: ShelfGroup }) {
  const src = useGroupCoverSrc(group)
  return (
    <span className="m-folder-thumb" aria-hidden="true">
      {src ? <img draggable={false} src={src} alt="" /> : <Folder size={15} strokeWidth={1.6} />}
    </span>
  )
}

const COVER_TINTS: Record<string, string> = {
  pdf: 'linear-gradient(155deg, rgba(190,62,72,0.11), rgba(190,62,72,0.03))',
  md: 'linear-gradient(155deg, rgba(47,94,78,0.13), rgba(47,94,78,0.03))',
  docx: 'linear-gradient(155deg, rgba(47,109,184,0.13), rgba(47,109,184,0.03))',
  txt: 'linear-gradient(155deg, rgba(164,132,74,0.13), rgba(164,132,74,0.03))',
  epub: 'linear-gradient(155deg, rgba(185,106,69,0.16), rgba(125,63,34,0.05))',
  comic: 'linear-gradient(155deg, rgba(147,51,234,0.13), rgba(147,51,234,0.03))'
}

function MobileFolderCard({ group, members, dropActive, onOpen, onMore }: {
  group: ShelfGroup
  members: ShelfEntry[]
  dropActive: boolean
  onOpen: () => void
  onMore: () => void
}) {
  const count = group.items.length
  return (
    <div className={`m-book-card m-folder-card${dropActive ? ' is-drop-target' : ''}`} data-drop-folder-id={group.id} onContextMenu={(event) => event.preventDefault()}>
      <button type="button" className="m-folder-open" onClick={onOpen} aria-label={`打开分组 ${group.name}，${count} 项`}>
        <span className="m-folder-tab" aria-hidden="true" />
        <MobileFolderCover group={group} members={members} />
        {dropActive && (
          <span className="m-folder-drop-indicator" aria-hidden="true">
            <FolderInput size={22} strokeWidth={1.8} />
          </span>
        )}
      </button>
      <div className="m-book-meta">
        <div className="m-book-meta-row">
          <div className="m-book-name">{group.name}</div>
          <button type="button" className="m-book-more" aria-label={`《${group.name}》的操作`} onClick={onMore}>
            <MoreVertical size={17} />
          </button>
        </div>
        <div className="m-book-sub"><span>{count} 项</span></div>
      </div>
    </div>
  )
}

function MobileOpdsFolderCard({ library, onOpen, onMore }: {
  library: OpdsLibraryRecord
  onOpen: () => void
  onMore: () => void
}) {
  const hostLabel = formatOpdsLibraryHost(library.catalogUrl)
  return (
    <div className="m-book-card m-folder-card is-opds" onContextMenu={(event) => event.preventDefault()}>
      <button type="button" className="m-folder-open" onClick={onOpen} aria-label={`打开 OPDS 书库 ${library.name}`}>
        <span className="m-folder-tab" aria-hidden="true" />
        <span className="m-folder-cover" aria-hidden="true">
          <span className="m-folder-opds-glyph">
            <Library size={26} strokeWidth={1.35} />
          </span>
          <span className="m-folder-count is-opds">OPDS</span>
        </span>
      </button>
      <div className="m-book-meta">
        <div className="m-book-meta-row">
          <div className="m-book-name">{library.name}</div>
          <button type="button" className="m-book-more" aria-label={`《${library.name}》的操作`} onClick={onMore}>
            <MoreVertical size={17} />
          </button>
        </div>
        <div className="m-book-sub"><span title={library.catalogUrl}>{hostLabel}</span></div>
      </div>
    </div>
  )
}

const MobileBookCard: React.FC<{
  doc: DocumentRecord
  isRemoteComic?: boolean
  remoteComicNewCount?: number
  comicSyncing?: boolean
  onOpen: () => void
  onOpenActions: () => void
  groupNames: string[]
  dragging: boolean
  onBeginDrag: (event: ReactPointerEvent<HTMLElement>, doc: DocumentRecord) => void
}> = React.memo(({ doc, isRemoteComic, remoteComicNewCount, comicSyncing, onOpen, onOpenActions, groupNames, dragging, onBeginDrag }) => {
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
    <div
      className={`m-book-card${dragging ? ' is-dragging' : ''}`}
      onClick={onOpen}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('.m-book-more')) return
        onBeginDrag(event, doc)
      }}
    >
      <div
        className="m-book-cover"
        data-format={doc.format}
        style={{ background: COVER_TINTS[doc.format] ?? COVER_TINTS.md }}
      >
        <div className="m-book-cover-spine" />
        {coverUrl && <img draggable={false} src={coverUrl} alt="" loading="lazy" />}
        <span className="m-book-format-badge">
          {FORMAT_LABELS[doc.format]}
          {isRemoteComic && <span className="m-book-online-badge"> · 在线</span>}
          {isRemoteComic && remoteComicNewCount ? <span className="m-shelf-new-badge"> · +{remoteComicNewCount} 话</span> : null}
        </span>
        {!coverUrl && doc.format === 'epub' && (
          <BookOpen className="m-book-cover-mark" size={26} strokeWidth={1.35} />
        )}
        {!coverUrl && doc.format === 'comic' && (
          <ImageIcon className="m-book-cover-mark" size={26} strokeWidth={1.35} />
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

        {groupNames.length > 0 && (
          <div className="m-book-group-row">
            <span className="m-book-group-pill">{groupNames[0]}</span>
            {groupNames.length > 1 && <span className="m-book-group-pill is-more">+{groupNames.length - 1}</span>}
          </div>
        )}

        <div className="m-book-progress-track">
          <div
            className="m-book-progress-fill"
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        </div>
        <div className="m-book-sub">
          <span>{comicSyncing ? '同步中…' : `已阅读 ${pct}%`}</span>
          <span>{(doc.format === 'pdf' || doc.format === 'comic') && doc.lastPdfPage > 1 ? `P${doc.lastPdfPage}` : ''}</span>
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
        {coverUrl ? <img draggable={false} src={coverUrl} alt="" loading="lazy" /> : doc.format === 'epub' ? <BookOpen size={24} strokeWidth={1.4} /> : doc.format === 'comic' ? <ImageIcon size={24} strokeWidth={1.4} /> : <FileText size={24} strokeWidth={1.4} />}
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
  onOpenComicDiscover,
  onImportComicFolder,
  onComicImported,
  remoteComicIds,
  remoteComicNewCounts,
  syncingComics,
  onSyncComic,
  onOpenComicCache,
  onOpenSample,
  onToggleFavorite,
  onRenameDoc,
  onChooseCover,
  onResetCover,
  onDeleteDoc,
  availableUpdateVersion,
  onOpenUpdateNotice,
  groups,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onReorderGroups,
  onSetItemGroups,
  onChooseGroupCover,
  onResetGroupCover,
  onNotice,
  sites,
  siteImport,
  syncingSites,
  cachingSites,
  onOpenSite,
  onImportUrl,
  onCancelImport,
  onSyncSite,
  onCacheSiteAssets,
  onDeleteSite,
  opdsLibraries = [],
  onOpenOpdsLibrary,
  onEditOpdsLibrary,
  onDeleteOpdsLibrary
}) => {
  const [scope, setScope] = useState<ShelfScope>('all')
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null)
  const [assignTarget, setAssignTarget] = useState<{ id: string; title: string; owner: ShelfOwner } | null>(null)
  const [importChooserOpen, setImportChooserOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteDraft, setPasteDraft] = useState('')
  const pasteInputRef = useRef<HTMLInputElement>(null)
  const [pasteError, setPasteError] = useState<string | null>(null)
  const [pasteMode, setPasteMode] = useState<PasteMode>('auto')
  const [pasteNeedsAuth, setPasteNeedsAuth] = useState(false)
  const [comicBusy, setComicBusy] = useState(false)
  const [customRules, setCustomRules] = useState<Array<{ urlPatterns: string[]; enabled?: boolean }>>([])
  useEffect(() => {
    if (!pasteOpen) return
    setPasteMode('auto')
    setPasteNeedsAuth(false)
    void window.api.listCustomComicSources().then(setCustomRules).catch(() => undefined)
  }, [pasteOpen])
  const pasteOpenRef = useRef(false)
  pasteOpenRef.current = pasteOpen
  const [siteMenuId, setSiteMenuId] = useState<string | null>(null)
  const [siteDeleteTarget, setSiteDeleteTarget] = useState<DocSite | null>(null)
  const [siteDeleteSummary, setSiteDeleteSummary] = useState<SiteDeleteSummary | null>(null)
  const [assignSelection, setAssignSelection] = useState<string[]>([])
  const [assignDraft, setAssignDraft] = useState('')
  const [assignError, setAssignError] = useState<string | null>(null)
  const [groupManagerOpen, setGroupManagerOpen] = useState(false)
  const [groupDraft, setGroupDraft] = useState('')
  const [groupError, setGroupError] = useState<string | null>(null)
  const [groupBusy, setGroupBusy] = useState(false)
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null)
  const [editingGroupName, setEditingGroupName] = useState('')
  const [confirmingGroupId, setConfirmingGroupId] = useState<string | null>(null)
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null)
  const [folderRenameDraft, setFolderRenameDraft] = useState<string | null>(null)
  const [folderConfirmDelete, setFolderConfirmDelete] = useState(false)
  const folderMenuGroup = groups.find((group) => group.id === folderMenuId) ?? null
  const folderIndex = folderMenuGroup ? groups.indexOf(folderMenuGroup) : -1
  const activeGroup = selectedGroup !== null && !groups.some((group) => group.id === selectedGroup)
    ? null
    : selectedGroup
  const groupsForDoc = useMemo(() => {
    const map = new Map<string, ShelfGroup[]>()
    for (const group of groups) {
      for (const member of group.items) {
        if (member.owner !== 'document') continue
        map.set(member.id, [...(map.get(member.id) ?? []), group])
      }
    }
    return map
  }, [groups])
  const groupNamesByDoc = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const [docId, list] of groupsForDoc) map.set(docId, list.map((group) => group.name))
    return map
  }, [groupsForDoc])
  const groupNameById = useMemo(() => new Map(groups.map((group) => [group.id, group.name] as const)), [groups])
  const siteMenuSite = sites.find((site) => site.id === siteMenuId) ?? null
  const openSiteDelete = (site: DocSite): void => {
    setSiteMenuId(null)
    setSiteDeleteSummary(null)
    setSiteDeleteTarget(site)
    window.api
      .getSiteDeleteSummary(site.id)
      .then((summary) => setSiteDeleteSummary(summary))
      .catch(() => setSiteDeleteSummary({ pages: 0, notes: 0, sessions: 0 }))
  }
  const currentMobileGroup = activeGroup !== null
    ? groups.find((group) => group.id === activeGroup) ?? null
    : null

  const openAssign = (target: { id: string; title: string; owner: ShelfOwner }) => {
    setAssignTarget(target)
    setAssignSelection(getItemGroupIds(membership, target.id, target.owner))
    setAssignDraft('')
    setAssignError(null)
  }

  const runGroupAction = async (
    action: () => Promise<unknown>,
    onDone?: () => void,
    report: (message: string | null) => void = setGroupError
  ): Promise<void> => {
    if (groupBusy) return
    setGroupBusy(true)
    report(null)
    try {
      await action()
      onDone?.()
    } catch (error) {
      report(shelfErrorMessage(error))
    } finally {
      setGroupBusy(false)
    }
  }

  const createGroupFromAssign = (): Promise<void> => {
    const name = assignDraft.trim()
    if (!name) return Promise.resolve()
    return runGroupAction(async () => {
      const group = await onCreateGroup(name)
      setAssignSelection((prev) => [...new Set([...prev, group.id])])
    }, () => setAssignDraft(''), setAssignError)
  }

  const saveAssign = (): Promise<void> => {
    if (!assignTarget) return Promise.resolve()
    const { id, owner } = assignTarget
    return runGroupAction(
      () => onSetItemGroups(id, assignSelection, owner),
      () => setAssignTarget(null),
      setAssignError
    )
  }

  const createGroupFromManager = (): Promise<void> => {
    const name = groupDraft.trim()
    if (!name) return Promise.resolve()
    return runGroupAction(() => onCreateGroup(name), () => setGroupDraft(''))
  }

  const saveGroupRename = (groupId: string): Promise<void> => {
    const name = editingGroupName.trim()
    if (!name) {
      setGroupError('分组名称不能为空')
      return Promise.resolve()
    }
    return runGroupAction(() => onRenameGroup(groupId, name), () => setEditingGroupId(null))
  }

  const moveGroup = (index: number, direction: -1 | 1): Promise<void> => {
    const next = groups.map((group) => group.id)
    const target = index + direction
    if (target < 0 || target >= next.length) return Promise.resolve()
    ;[next[index], next[target]] = [next[target], next[index]]
    return runGroupAction(() => onReorderGroups(next))
  }

  const closeFolderMenu = (): void => {
    setFolderMenuId(null)
    setFolderRenameDraft(null)
    setFolderConfirmDelete(false)
    setGroupError(null)
  }

  const openFolderMenu = (group: ShelfGroup): void => {
    setFolderMenuId(group.id)
    setFolderRenameDraft(null)
    setFolderConfirmDelete(false)
    setGroupError(null)
  }

  const saveFolderRename = (group: ShelfGroup): Promise<void> => {
    const name = (folderRenameDraft ?? '').trim()
    if (!name) {
      setGroupError('分组名称不能为空')
      return Promise.resolve()
    }
    return runGroupAction(() => onRenameGroup(group.id, name), closeFolderMenu)
  }

  const deleteFolder = (group: ShelfGroup): Promise<void> => {
    if (!folderConfirmDelete) {
      setFolderConfirmDelete(true)
      return Promise.resolve()
    }
    return runGroupAction(() => onDeleteGroup(group.id), () => {
      closeFolderMenu()
      if (activeGroup === group.id) setSelectedGroup(null)
    })
  }

  const deleteGroup = (groupId: string): Promise<void> => {
    if (confirmingGroupId !== groupId) {
      setConfirmingGroupId(groupId)
      return Promise.resolve()
    }
    return runGroupAction(() => onDeleteGroup(groupId), () => setConfirmingGroupId(null))
  }
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all')
  const [sortBy, setSortBy] = useState<SortOption>('recent')
  const [filterOpen, setFilterOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [menuDoc, setMenuDoc] = useState<DocumentRecord | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [opdsMenuLibrary, setOpdsMenuLibrary] = useState<OpdsLibraryRecord | null>(null)
  const [confirmDeleteOpds, setConfirmDeleteOpds] = useState(false)
  const [renameDoc, setRenameDoc] = useState<{ id: string; title: string; owner: ShelfOwner } | null>(null)
  const [renameInput, setRenameInput] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renameSaving, setRenameSaving] = useState(false)
  const [importingComicFolder, setImportingComicFolder] = useState(false)

  const handleImportComicFolder = async (): Promise<void> => {
    if (importingComicFolder) return
    setImportingComicFolder(true)
    try {
      if (onImportComicFolder) {
        await onImportComicFolder()
      } else {
        const result = await window.api.importComicFolder()
        if (result.imported.length > 0) {
          onNotice?.(
            result.imported.length === 1
              ? `已导入《${result.imported[0].title}》`
              : `已导入 ${result.imported.length} 份漫画`
          )
          onOpenDoc(result.imported[0])
        } else if (result.skipped.length > 0) {
          onNotice?.(result.skipped[0].reason)
        }
      }
    } catch {
      onNotice?.('无法导入漫画文件夹')
    } finally {
      setImportingComicFolder(false)
    }
  }

  const openRenameSheet = (target: { id: string; title: string; owner: ShelfOwner }): void => {
    setRenameDoc(target)
    setRenameInput(target.title)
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
      await onRenameDoc(renameDoc.id, trimmed, renameDoc.owner)
      setRenameDoc(null)
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : '重命名失败')
    } finally {
      setRenameSaving(false)
    }
  }

  const hasActiveFilter = formatFilter !== 'all' || sortBy !== 'recent'

  const membership = useMemo(() => buildGroupMembership(groups), [groups])
  const totalShelfCount = docs.length + sites.length
  const shelfView = useMemo(() => {
    const entries: ShelfEntry[] = [
      ...docs.map((doc): ShelfEntry => ({ owner: 'document', id: doc.id, title: doc.title, format: doc.format, doc })),
      ...sites.map((site): ShelfEntry => ({ owner: 'site', id: site.id, title: site.title, format: 'html', site }))
    ].filter((entry) => entryInScope(entry, scope))
    const result = filterShelfFoldersAndItems({
      items: entries,
      groups,
      membership,
      inAllView: scope === 'all',
      activeGroupId: activeGroup,
      format: formatFilter,
      query
    })
    const list = [...result.visibleItems]
    if (sortBy === 'title') {
      list.sort((a, b) => titleCollator.compare(a.title, b.title))
    } else if (sortBy === 'added') {
      list.sort((a, b) => entryCreatedAt(b) - entryCreatedAt(a))
    } else {
      list.sort(
        (a, b) =>
          entryOpenedAt(b) - entryOpenedAt(a) ||
          entryUpdatedAt(b) - entryUpdatedAt(a) ||
          entryCreatedAt(b) - entryCreatedAt(a)
      )
    }
    return { folders: result.visibleFolders, entries: list }
  }, [docs, sites, scope, formatFilter, sortBy, query, activeGroup, groups, membership])
  const visibleFolders = shelfView.folders
  const filteredEntries = shelfView.entries
  const visibleOpdsLibraries = useMemo(
    () =>
      filterVisibleOpdsLibraries({
        libraries: opdsLibraries,
        inAllView: scope === 'all',
        activeGroupId: activeGroup,
        format: formatFilter,
        query
      }),
    [opdsLibraries, scope, activeGroup, formatFilter, query]
  )

  const moveOutOfFolder = (target: { id: string; owner: ShelfOwner }, group: ShelfGroup): void => {
    const { nextGroupIds, changed } = computeRemoveItemFromGroup(getItemGroupIds(membership, target.id, target.owner), group.id)
    if (!changed) return
    onSetItemGroups(target.id, nextGroupIds, target.owner)
      .then(() => onNotice?.(`已移出「${group.name}」`))
      .catch((error) => onNotice?.(shelfErrorMessage(error)))
  }

  const handleShelfDrop = (payload: MobileDragPayload, target: ShelfDropTarget): void => {
    const currentIds = getItemGroupIds(membership, payload.id, payload.owner)
    if (target.kind === 'folder') {
      const group = groups.find((candidate) => candidate.id === target.groupId)
      if (!group) return
      const { nextGroupIds, changed } = computeAddItemToGroup(currentIds, group.id)
      if (!changed) {
        onNotice?.(`已在「${group.name}」中`)
        return
      }
      onSetItemGroups(payload.id, nextGroupIds, payload.owner)
        .then(() => onNotice?.(`已移入「${group.name}」`))
        .catch((error) => onNotice?.(shelfErrorMessage(error)))
      return
    }
    if (currentMobileGroup) moveOutOfFolder(payload, currentMobileGroup)
  }

  const pasteLinkKind: 'comic' | 'site' | null = pasteDraft.trim()
    ? pasteMode === 'auto'
      ? detectUrlImportKind(pasteDraft.trim(), customRules)
      : pasteMode
    : null

  const submitComicPaste = async (url: string): Promise<void> => {
    if (!/^https?:\/\//i.test(url)) {
      setPasteError('请输入 HTTP(S) 漫画地址')
      return
    }
    setPasteError(null)
    setPasteNeedsAuth(false)
    setComicBusy(true)
    try {
      const result = await window.api.importComicUrl(url)
      setPasteDraft('')
      setPasteOpen(false)
      onComicImported?.(result)
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
      const needsAuth = /认证|凭据|401|403/.test(message)
      setPasteNeedsAuth(needsAuth)
      setPasteError(needsAuth ? `${message}。请先在「漫画源」中添加该服务器或书库并保存凭据。` : message || '导入漫画失败')
    } finally {
      setComicBusy(false)
    }
  }

  const submitPasteUrl = async (): Promise<void> => {
    if (siteImport || comicBusy) return
    const url = pasteDraft.trim()
    if (!url) {
      setPasteError('请先粘贴网址')
      pasteInputRef.current?.focus()
      return
    }
    if (pasteLinkKind === 'comic') {
      await submitComicPaste(url)
      return
    }
    let valid = /^https?:\/\//i.test(url)
    if (valid) {
      try {
        const parsed = new URL(url)
        valid = !parsed.username && !parsed.password
      } catch {
        valid = false
      }
    }
    if (!valid) {
      setPasteError('请输入 HTTP(S) 文档站地址')
      return
    }
    setPasteError(null)
    try {
      const ok = await onImportUrl(url)
      if (ok) {
        setPasteDraft('')
        setPasteError(null)
        setPasteOpen(false)
      }
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/i, '').trim() || '导入文档站失败'
      setPasteError(message)
      if (!pasteOpenRef.current) onNotice?.(message)
    }
  }
  const shelfRootRef = useRef<HTMLDivElement>(null)
  const drag = useShelfPointerDrag<MobileDragPayload>({
    resolveTarget: (x, y) => {
      for (const element of document.elementsFromPoint(x, y)) {
        const folder = element.closest<HTMLElement>('[data-drop-folder-id]')
        if (folder?.dataset.dropFolderId) return { kind: 'folder', groupId: folder.dataset.dropFolderId }
        if (currentMobileGroup && element.closest('[data-drop-root="true"]')) return { kind: 'root' }
      }
      return null
    },
    onDrop: handleShelfDrop,
    scrollContainer: () => shelfRootRef.current?.closest<HTMLElement>('.m-home-content') ?? null,
    onDragStart: () => {
      dismissNativeTextSelection()
      try {
        navigator.vibrate?.(18)
      } catch {
        // vibration unsupported
      }
    }
  })
  const beginEntryDrag = (event: ReactPointerEvent<HTMLElement>, payload: MobileDragPayload): void => {
    if (groups.length === 0 && activeGroup === null) return
    if (
      menuDoc || assignTarget || groupManagerOpen || folderMenuGroup || renameDoc || filterOpen ||
      siteMenuId || siteDeleteTarget || importChooserOpen || pasteOpen || opdsMenuLibrary
    ) return
    const card = event.currentTarget
    drag.begin(event, payload, () => card.querySelector<HTMLImageElement>('.m-book-cover img')?.getAttribute('src') ?? null)
  }
  const beginCardDrag = (event: ReactPointerEvent<HTMLElement>, doc: DocumentRecord): void => {
    beginEntryDrag(event, { id: doc.id, title: doc.title, format: doc.format, owner: 'document' })
  }
  const beginSiteDrag = (event: ReactPointerEvent<HTMLElement>, site: DocSite): void => {
    beginEntryDrag(event, { id: site.id, title: site.title, format: 'html', owner: 'site' })
  }
  const dragging = drag.session
  const dropTarget = dragging?.target ?? null

  const continueDoc = useMemo(() => {
    if (scope !== 'all' || activeGroup !== null || query.trim() || formatFilter !== 'all') return null
    return docs.filter(hasBeenOpened).sort((a, b) => getOpenedTimestamp(b) - getOpenedTimestamp(a))[0] ?? null
  }, [docs, scope, query, formatFilter, activeGroup])

  return (
    <div ref={shelfRootRef} className={`m-shelf-root${dragging ? ' is-dragging-item' : ''}`}>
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
              className="m-icon-btn"
              onClick={() => setGroupManagerOpen(true)}
              aria-label="管理分组"
              title="管理分组"
            >
              <FolderPlus size={19} />
            </button>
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
            onClick={() => {
              setScope('all')
              setSelectedGroup(null)
            }}
          >
            全部 ({totalShelfCount})
          </button>
          <button
            type="button"
            className={`m-pill ${scope === 'recent' ? 'active' : ''}`}
            onClick={() => {
              setScope('recent')
              setSelectedGroup(null)
            }}
          >
            最近
          </button>
          <button
            type="button"
            className={`m-pill ${scope === 'favorites' ? 'active' : ''}`}
            onClick={() => {
              setScope('favorites')
              setSelectedGroup(null)
            }}
          >
            <Heart size={13} />
            收藏
          </button>
        </div>

      </header>

      {siteImport && !loading && (
        <button type="button" className="m-site-import-banner" onClick={() => setPasteOpen(true)}>
          <Globe size={14} aria-hidden="true" />
          <span>正在导入文档站 · {importActivityLabel(siteImport.activity)}</span>
        </button>
      )}

      {continueDoc && !loading && (
        <MobileContinueCard doc={continueDoc} onOpen={() => onOpenDoc(continueDoc)} />
      )}

      {activeGroup !== null && !loading && (
        <div className={`m-folder-bar${dropTarget?.kind === 'root' ? ' is-drop-target' : ''}`} data-drop-root="true">
          <button type="button" className="m-icon-btn" aria-label="返回书架" onClick={() => setSelectedGroup(null)}>
            <ArrowLeft size={18} />
          </button>
          {currentMobileGroup ? <MobileGroupThumb group={currentMobileGroup} /> : (
            <span className="m-folder-thumb" aria-hidden="true"><Inbox size={15} /></span>
          )}
          <span className="m-folder-bar-title">{currentMobileGroup?.name}</span>
          <span className="m-count-badge">{filteredEntries.length}</span>
          {dropTarget?.kind === 'root' && <FolderOutput size={15} aria-hidden="true" />}
          {currentMobileGroup && (
            <button type="button" className="m-icon-btn" aria-label="分组操作" onClick={() => openFolderMenu(currentMobileGroup)}>
              <MoreVertical size={17} />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="m-empty">
          <p>正在加载书架…</p>
        </div>
      ) : visibleFolders.length === 0 && visibleOpdsLibraries.length === 0 && filteredEntries.length === 0 ? (
        <div className="m-empty">
          <BookOpen size={42} strokeWidth={1.5} color="var(--accent)" />
          <h2>{totalShelfCount === 0 ? '书架还是空的' : '没有匹配的文档'}</h2>
          <p>
            {totalShelfCount === 0
              ? '点击下方按钮导入本地文档，开始专注精读。'
              : '换个关键词或切换上方分组试试。'}
          </p>
          {totalShelfCount === 0 && (
            <div className="m-btn-row">
              <button type="button" className="m-btn m-btn-primary" onClick={() => setImportChooserOpen(true)}>
                <FilePlus size={17} />
                导入文档
              </button>
              <button
                type="button"
                className="m-btn m-btn-secondary"
                onClick={() => onOpenComicDiscover?.()}
              >
                <Compass size={17} />
                浏览漫画源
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
          {visibleFolders.map((group) => (
            <MobileFolderCard
              key={group.id}
              group={group}
              members={group.items
                .slice(0, 4)
                .map((member): ShelfEntry | null => {
                  if (member.owner === 'site') {
                    const site = sites.find((candidate) => candidate.id === member.id)
                    return site ? { owner: 'site', id: site.id, title: site.title, format: 'html', site } : null
                  }
                  const doc = docs.find((candidate) => candidate.id === member.id)
                  return doc ? { owner: 'document', id: doc.id, title: doc.title, format: doc.format, doc } : null
                })
                .filter((entry): entry is ShelfEntry => entry !== null)}
              dropActive={dropTarget?.kind === 'folder' && dropTarget.groupId === group.id}
              onOpen={() => setSelectedGroup(group.id)}
              onMore={() => openFolderMenu(group)}
            />
          ))}
          {visibleOpdsLibraries.map((library) => (
            <MobileOpdsFolderCard
              key={`opds:${library.id}`}
              library={library}
              onOpen={() => onOpenOpdsLibrary?.(library.id)}
              onMore={() => {
                setConfirmDeleteOpds(false)
                setOpdsMenuLibrary(library)
              }}
            />
          ))}
          {filteredEntries.map((entry) => {
            const groupNames = getItemGroupIds(membership, entry.id, entry.owner)
              .map((groupId) => groupNameById.get(groupId))
              .filter((name): name is string => Boolean(name) && name !== currentMobileGroup?.name)
            if (entry.owner === 'site') {
              return (
                <MobileSiteCard
                  key={`site:${entry.id}`}
                  site={entry.site}
                  groupNames={groupNames}
                  dragging={dragging?.payload.owner === 'site' && dragging.payload.id === entry.id}
                  busy={syncingSites.has(entry.id) ? '同步中…' : cachingSites.has(entry.id) ? '缓存中…' : null}
                  onBeginDrag={beginSiteDrag}
                  onOpen={() => onOpenSite(entry.site)}
                  onOpenActions={() => setSiteMenuId(entry.id)}
                />
              )
            }
            return (
              <MobileBookCard
                key={entry.id}
                doc={entry.doc}
                isRemoteComic={entry.doc.format === 'comic' && Boolean(remoteComicIds?.has(entry.doc.id))}
                remoteComicNewCount={remoteComicNewCounts?.[entry.doc.id]}
                comicSyncing={Boolean(syncingComics?.has(entry.doc.id))}
                groupNames={groupNames}
                dragging={dragging?.payload.owner === 'document' && dragging.payload.id === entry.id}
                onBeginDrag={beginCardDrag}
                onOpen={() => onOpenDoc(entry.doc)}
                onOpenActions={() => {
                  setConfirmDelete(false)
                  setMenuDoc(entry.doc)
                }}
              />
            )
          })}
        </div>
      )}

      <button type="button" className="m-fab" onClick={() => setImportChooserOpen(true)}>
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
            {menuDoc.format === 'comic' && remoteComicIds?.has(menuDoc.id) && (
              <>
                <button
                  type="button"
                  className="m-btn m-btn-secondary"
                  style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                  disabled={Boolean(syncingComics?.has(menuDoc.id))}
                  onClick={() => {
                    const targetId = menuDoc.id
                    setMenuDoc(null)
                    onSyncComic?.(targetId)
                  }}
                >
                  <RefreshCw
                    size={17}
                    className={syncingComics?.has(menuDoc.id) ? 'm-comic-spin' : undefined}
                  />
                  <span>{syncingComics?.has(menuDoc.id) ? '同步中…' : '同步更新'}</span>
                </button>
                <button
                  type="button"
                  className="m-btn m-btn-secondary"
                  style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                  onClick={() => {
                    const target = menuDoc
                    setMenuDoc(null)
                    onOpenComicCache?.(target)
                  }}
                >
                  <Download size={17} />
                  <span>离线缓存管理</span>
                </button>
              </>
            )}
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
                openAssign({ id: target.id, title: target.title, owner: 'document' })
              }}
            >
              <Folder size={18} />
              <span>管理分组</span>
            </button>
            {currentMobileGroup && (
              <button
                type="button"
                className="m-btn m-btn-secondary"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => {
                  const target = menuDoc
                  setMenuDoc(null)
                  moveOutOfFolder({ id: target.id, owner: 'document' }, currentMobileGroup)
                }}
              >
                <FolderOutput size={18} />
                <span>移出此分组</span>
              </button>
            )}

            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const target = menuDoc
                setMenuDoc(null)
                openRenameSheet({ id: target.id, title: target.title, owner: 'document' })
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

      {dragging && (
        <div
          className="m-drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate3d(${dragging.x}px, ${dragging.y}px, 0) translate(-50%, -50%) rotate(-2deg)` }}
        >
          <span className="m-drag-ghost-cover" data-format={dragging.payload.format}>
            {dragging.coverSrc ? <img src={dragging.coverSrc} alt="" draggable={false} /> : dragging.payload.format === 'html' ? <Globe size={14} strokeWidth={1.5} /> : dragging.payload.format === 'epub' ? <BookOpen size={14} strokeWidth={1.5} /> : dragging.payload.format === 'comic' ? <ImageIcon size={14} strokeWidth={1.5} /> : <FileText size={14} strokeWidth={1.5} />}
          </span>
          <span className="m-drag-ghost-title">{dragging.payload.title}</span>
        </div>
      )}

      <MobileBottomSheet
        open={importChooserOpen}
        title="导入内容"
        onClose={() => setImportChooserOpen(false)}
      >
        <div className="m-import-options">
          <button
            type="button"
            className="m-import-option"
            onClick={() => {
              setImportChooserOpen(false)
              onImport()
            }}
          >
            <span className="m-import-option-icon"><FilePlus size={18} /></span>
            <span className="m-import-option-text">
              <strong>导入本地文件</strong>
              <small>PDF / MD / EPUB / DOCX / TXT / CBZ</small>
            </span>
          </button>
          <button
            type="button"
            className="m-import-option"
            disabled={importingComicFolder}
            onClick={() => {
              setImportChooserOpen(false)
              void handleImportComicFolder()
            }}
          >
            <span className="m-import-option-icon"><FolderOpen size={18} /></span>
            <span className="m-import-option-text">
              <strong>本地漫画目录</strong>
              <small>含图片的本地文件夹</small>
            </span>
          </button>
          <button
            type="button"
            className="m-import-option"
            onClick={() => {
              setImportChooserOpen(false)
              setPasteError(null)
              setPasteOpen(true)
            }}
          >
            <span className="m-import-option-icon"><Globe size={18} /></span>
            <span className="m-import-option-text">
              <strong>粘贴链接</strong>
              <small>文档站 · 漫画网址</small>
            </span>
          </button>
          {onOpenComicDiscover && (
            <button
              type="button"
              className="m-import-option"
              onClick={() => {
                setImportChooserOpen(false)
                onOpenComicDiscover()
              }}
            >
              <span className="m-import-option-icon"><Compass size={18} /></span>
              <span className="m-import-option-text">
                <strong>浏览漫画源</strong>
                <small>Suwayomi · OPDS · 自定义图源</small>
              </span>
            </button>
          )}
          <button
            type="button"
            className="m-import-option"
            onClick={() => {
              setImportChooserOpen(false)
              void window.api.openExternal(MOONBEAM_IMPORT_TUTORIAL_URL)
            }}
          >
            <span className="m-import-option-icon"><ExternalLink size={18} /></span>
            <span className="m-import-option-text">
              <strong>查看教程</strong>
              <small>文档导入 · 文档站 · 漫画源</small>
            </span>
          </button>
        </div>
      </MobileBottomSheet>

      <MobileBottomSheet open={pasteOpen} title="粘贴链接" onClose={() => setPasteOpen(false)}>
        <div className="m-site-paste">
          <div className="m-paste-modes" role="group" aria-label="链接类型">
            {pasteModeChoices.map((choice) => (
              <button
                key={choice.value}
                type="button"
                aria-pressed={pasteMode === choice.value}
                disabled={Boolean(siteImport) || comicBusy}
                className={`m-paste-mode${pasteMode === choice.value ? ' is-active' : ''}`}
                onClick={() => {
                  setPasteMode(choice.value)
                  setPasteError(null)
                }}
              >
                {choice.label}
              </button>
            ))}
          </div>
          <div className="m-tutorial-link-row">
            <button
              type="button"
              className="m-comic-link-btn"
              onClick={() =>
                void window.api.openExternal(
                  pasteMode === 'comic' || pasteLinkKind === 'comic'
                    ? MOONBEAM_COMICS_TUTORIAL_URL
                    : MOONBEAM_DOCSITE_TUTORIAL_URL
                )
              }
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>查看教程</span>
            </button>
          </div>
          {pasteLinkKind && (
            <div className="m-link-caps">
              <span className="m-link-cap is-native">
                {pasteLinkKind === 'comic' ? <Library size={12} aria-hidden="true" /> : <Globe size={12} aria-hidden="true" />}
                <span>{pasteLinkKind === 'comic' ? '漫画' : '文档站'}</span>
              </span>
            </div>
          )}
          <div className="m-link-input-row">
            <Link2 size={15} aria-hidden="true" />
            <input
              ref={pasteInputRef}
              className={`m-input${pasteError ? ' is-invalid' : ''}`}
              type="url"
              inputMode="url"
              aria-invalid={Boolean(pasteError) || undefined}
              placeholder="文档站或漫画网址"
              value={pasteDraft}
              disabled={Boolean(siteImport) || comicBusy}
              onChange={(event) => {
                setPasteDraft(event.target.value)
                setPasteError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void submitPasteUrl()
                }
              }}
            />
            {pasteDraft && !siteImport && (
              <button type="button" className="m-icon-btn" aria-label="清空链接" onClick={() => setPasteDraft('')}>
                <X size={15} />
              </button>
            )}
          </div>
          {pasteError && (
            <p className="m-form-error" role="alert">
              <AlertCircle size={13} aria-hidden="true" />
              <span>{pasteError}</span>
            </p>
          )}
          {pasteNeedsAuth && onOpenComicDiscover && (
            <button
              type="button"
              className="m-btn m-btn-secondary"
              onClick={() => {
                setPasteOpen(false)
                onOpenComicDiscover()
              }}
            >
              前往漫画源
            </button>
          )}
          {siteImport ? (
            <div className="m-site-import-progress">
              <div className="m-site-import-head">
                <Globe size={13} aria-hidden="true" />
                <span>{siteImport.cancelling ? '正在取消…' : importActivityLabel(siteImport.activity)}</span>
              </div>
              {(() => {
                const progress = importActivityProgress(siteImport.activity)
                return progress ? (
                  <progress value={progress.value} max={progress.max} />
                ) : (
                  <progress />
                )
              })()}
              <button
                type="button"
                className="m-btn m-btn-secondary"
                disabled={siteImport.cancelling}
                onClick={() => onCancelImport()}
              >
                <X size={15} />
                取消导入
              </button>
              <p className="m-site-import-hint">可关闭弹窗在后台继续导入</p>
            </div>
          ) : (
            <button
              type="button"
              className="m-btn m-btn-primary"
              disabled={comicBusy}
              onClick={() => void submitPasteUrl()}
            >
              <Plus size={15} />
              {comicBusy ? '正在导入漫画…' : pasteLinkKind === 'comic' ? '导入漫画' : '导入'}
            </button>
          )}
        </div>
      </MobileBottomSheet>

      <MobileBottomSheet
        open={siteMenuSite !== null}
        title={siteMenuSite?.title ?? ''}
        onClose={() => setSiteMenuId(null)}
      >
        {siteMenuSite && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const site = siteMenuSite
                setSiteMenuId(null)
                onSyncSite(site)
              }}
            >
              <RefreshCw size={17} />
              <span>{syncingSites.has(siteMenuSite.id) ? '取消同步' : '同步更新'}</span>
            </button>
            {(siteMenuSite.pendingAssetCount > 0 || cachingSites.has(siteMenuSite.id)) && (
              <button
                type="button"
                className="m-btn m-btn-secondary"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => {
                  const site = siteMenuSite
                  setSiteMenuId(null)
                  onCacheSiteAssets(site)
                }}
              >
                {cachingSites.has(siteMenuSite.id) ? <Pause size={17} /> : <Download size={17} />}
                <span>
                  {cachingSites.has(siteMenuSite.id)
                    ? '暂停缓存'
                    : `缓存离线图片（待缓存 ${siteMenuSite.pendingAssetCount} 张）`}
                </span>
              </button>
            )}
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const target = { id: siteMenuSite.id, title: siteMenuSite.title, owner: 'site' as ShelfOwner }
                setSiteMenuId(null)
                openAssign(target)
              }}
            >
              <Folder size={18} />
              <span>管理分组</span>
            </button>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const site = siteMenuSite
                setSiteMenuId(null)
                onToggleFavorite(site.id, !site.isFavorite, 'site')
              }}
            >
              <Heart size={18} fill={siteMenuSite.isFavorite ? 'currentColor' : 'none'} />
              <span>{siteMenuSite.isFavorite ? '取消收藏' : '收藏'}</span>
            </button>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const target = { id: siteMenuSite.id, title: siteMenuSite.title, owner: 'site' as ShelfOwner }
                setSiteMenuId(null)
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
                const targetId = siteMenuSite.id
                setSiteMenuId(null)
                void onChooseCover(targetId, 'site')
              }}
            >
              <ImagePlus size={17} />
              <span>更换封面</span>
            </button>
            {siteMenuSite.coverId && (
              <button
                type="button"
                className="m-btn m-btn-secondary"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => {
                  const targetId = siteMenuSite.id
                  setSiteMenuId(null)
                  void onResetCover(targetId, 'site')
                }}
              >
                <RotateCcw size={17} />
                <span>恢复默认封面</span>
              </button>
            )}
            <button
              type="button"
              className="m-btn m-btn-danger"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => openSiteDelete(siteMenuSite)}
            >
              <Trash2 size={17} />
              <span>删除文档站</span>
            </button>
          </div>
        )}
      </MobileBottomSheet>

      <MobileBottomSheet
        open={siteDeleteTarget !== null}
        title="删除文档站"
        onClose={() => setSiteDeleteTarget(null)}
      >
        {siteDeleteTarget && (
          <div className="m-site-delete">
            <p>从书架移除「{siteDeleteTarget.title}」。</p>
            <p className="m-site-delete-summary">
              {siteDeleteSummary
                ? `将删除 ${siteDeleteSummary.pages} 个页面、${siteDeleteSummary.notes} 条笔记和 ${siteDeleteSummary.sessions} 个 AI 对话`
                : '正在统计将删除的内容…'}
            </p>
            <button
              type="button"
              className="m-btn m-btn-danger"
              disabled={!siteDeleteSummary}
              onClick={() => {
                const siteId = siteDeleteTarget.id
                setSiteDeleteTarget(null)
                onDeleteSite(siteId)
              }}
            >
              <Trash2 size={16} />
              确认删除
            </button>
          </div>
        )}
      </MobileBottomSheet>

      <MobileBottomSheet
        open={assignTarget !== null}
        title="加入分组"
        onClose={() => setAssignTarget(null)}
      >
        {assignTarget && (
          <div className="m-group-sheet">
            <p className="m-group-sheet-sub">{assignTarget.title}</p>
            {groups.length ? (
              <div className="m-group-check-list">
                {groups.map((group) => (
                  <label key={group.id} className="m-group-check-row">
                    <input
                      type="checkbox"
                      checked={assignSelection.includes(group.id)}
                      disabled={groupBusy}
                      onChange={(e) => setAssignSelection((prev) =>
                        e.target.checked
                          ? [...new Set([...prev, group.id])]
                          : prev.filter((id) => id !== group.id)
                      )}
                    />
                    <MobileGroupThumb group={group} />
                    <span className="m-group-check-name">{group.name}</span>
                    <span className="m-count-badge">{group.items.length}</span>
                  </label>
                ))}
              </div>
            ) : (
              <div className="m-group-empty">
                <FolderPlus size={26} strokeWidth={1.4} />
                <span>暂无分组</span>
              </div>
            )}
            <div className="m-group-create-row">
              <input
                className="m-input"
                value={assignDraft}
                maxLength={80}
                placeholder="新分组…"
                aria-label="新分组名称"
                onChange={(e) => {
                  setAssignDraft(e.target.value)
                  setAssignError(null)
                }}
              />
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                disabled={groupBusy || !assignDraft.trim()}
                onClick={() => void createGroupFromAssign()}
              >
                <Plus size={14} /> 加入
              </button>
            </div>
            {assignError && <p className="m-group-error" role="alert">{assignError}</p>}
            <button type="button" className="m-btn m-btn-primary" disabled={groupBusy} onClick={() => void saveAssign()}>
              保存
            </button>
          </div>
        )}
      </MobileBottomSheet>

      <MobileBottomSheet
        open={groupManagerOpen}
        title="管理分组"
        onClose={() => {
          setGroupManagerOpen(false)
          setEditingGroupId(null)
          setConfirmingGroupId(null)
          setGroupError(null)
        }}
      >
        <div className="m-group-sheet">
          <div className="m-group-create-row">
            <input
              className="m-input"
              value={groupDraft}
              maxLength={80}
              placeholder="新分组…"
              aria-label="新分组名称"
              onChange={(e) => {
                setGroupDraft(e.target.value)
                setGroupError(null)
              }}
            />
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              disabled={groupBusy || !groupDraft.trim()}
              onClick={() => void createGroupFromManager()}
            >
              <Plus size={14} /> 新建
            </button>
          </div>
          {groupError && <p className="m-group-error" role="alert">{groupError}</p>}
          {groups.length ? groups.map((group, index) => (
            <div key={group.id} className="m-group-manage-row">
              {editingGroupId === group.id ? (
                <div className="m-group-create-row">
                  <input
                    className="m-input"
                    aria-label={`重命名分组 ${group.name}`}
                    value={editingGroupName}
                    maxLength={80}
                    onChange={(e) => setEditingGroupName(e.target.value)}
                  />
                  <button type="button" className="m-group-icon-btn" title="保存" aria-label="保存" disabled={groupBusy} onClick={() => void saveGroupRename(group.id)}>
                    <Check size={15} />
                  </button>
                  <button type="button" className="m-group-icon-btn" title="取消" aria-label="取消" disabled={groupBusy} onClick={() => setEditingGroupId(null)}>
                    <X size={15} />
                  </button>
                </div>
              ) : (
                <>
                  <div className="m-group-manage-head">
                    <MobileGroupThumb group={group} />
                    <span className="m-group-manage-name">{group.name}</span>
                    <span className="m-count-badge">{group.items.length}</span>
                  </div>
                  <div className="m-group-manage-actions">
                    <button type="button" className="m-group-icon-btn" title="更换封面" aria-label={`更换 ${group.name} 的封面`} disabled={groupBusy} onClick={() => void runGroupAction(() => onChooseGroupCover(group.id))}>
                      <ImagePlus size={15} />
                    </button>
                    {group.coverId && (
                      <button type="button" className="m-group-icon-btn" title="恢复默认封面" aria-label={`恢复 ${group.name} 的默认封面`} disabled={groupBusy} onClick={() => void runGroupAction(() => onResetGroupCover(group.id))}>
                        <RotateCcw size={14} />
                      </button>
                    )}
                    <button type="button" className="m-group-icon-btn" title="重命名" aria-label={`重命名 ${group.name}`} disabled={groupBusy} onClick={() => {
                      setEditingGroupId(group.id)
                      setEditingGroupName(group.name)
                      setGroupError(null)
                    }}>
                      <Pencil size={14} />
                    </button>
                    <button type="button" className="m-group-icon-btn" title="上移" aria-label={`上移 ${group.name}`} disabled={groupBusy || index === 0} onClick={() => void moveGroup(index, -1)}>
                      <ArrowUp size={15} />
                    </button>
                    <button type="button" className="m-group-icon-btn" title="下移" aria-label={`下移 ${group.name}`} disabled={groupBusy || index === groups.length - 1} onClick={() => void moveGroup(index, 1)}>
                      <ArrowDown size={15} />
                    </button>
                    <button
                      type="button"
                      className={`m-group-icon-btn ${confirmingGroupId === group.id ? 'is-danger is-confirming' : 'is-danger'}`}
                      title={confirmingGroupId === group.id ? '确认删除' : '删除分组'}
                      aria-label={confirmingGroupId === group.id ? `确认删除 ${group.name}` : `删除 ${group.name}`}
                      disabled={groupBusy}
                      onClick={() => void deleteGroup(group.id)}
                    >
                      {confirmingGroupId === group.id ? <Check size={15} /> : <Trash2 size={14} />}
                    </button>
                  </div>
                </>
              )}
            </div>
          )) : (
            <div className="m-group-empty">
              <FolderPlus size={26} strokeWidth={1.4} />
              <span>暂无分组</span>
            </div>
          )}
          <p className="m-group-hint">
            <ShieldCheck size={13} />
            <span>仅删除分组，保留文档</span>
          </p>
        </div>
      </MobileBottomSheet>

      <MobileBottomSheet
        open={folderMenuGroup !== null}
        title={folderMenuGroup?.name ?? '分组'}
        onClose={closeFolderMenu}
      >
        {folderMenuGroup && (
          <div className="m-group-sheet">
            {folderRenameDraft !== null ? (
              <div className="m-group-create-row">
                <input
                  className="m-input"
                  aria-label="分组名称"
                  value={folderRenameDraft}
                  maxLength={80}
                  onChange={(e) => setFolderRenameDraft(e.target.value)}
                />
                <button type="button" className="m-btn m-btn-primary m-btn-sm" disabled={groupBusy} onClick={() => void saveFolderRename(folderMenuGroup)}>
                  保存
                </button>
              </div>
            ) : (
              <div className="m-folder-menu-list">
                <button type="button" className="m-btn m-btn-secondary" disabled={groupBusy} onClick={() => void runGroupAction(() => onChooseGroupCover(folderMenuGroup.id), closeFolderMenu)}>
                  <ImagePlus size={17} /><span>更换封面</span>
                </button>
                {folderMenuGroup.coverId && (
                  <button type="button" className="m-btn m-btn-secondary" disabled={groupBusy} onClick={() => void runGroupAction(() => onResetGroupCover(folderMenuGroup.id), closeFolderMenu)}>
                    <RotateCcw size={16} /><span>恢复默认封面</span>
                  </button>
                )}
                <button type="button" className="m-btn m-btn-secondary" disabled={groupBusy} onClick={() => setFolderRenameDraft(folderMenuGroup.name)}>
                  <Pencil size={16} /><span>重命名</span>
                </button>
                <button type="button" className="m-btn m-btn-secondary" disabled={groupBusy || folderIndex <= 0} onClick={() => {
                  void moveGroup(folderIndex, -1)
                  closeFolderMenu()
                }}>
                  <ArrowUp size={17} /><span>前移</span>
                </button>
                <button type="button" className="m-btn m-btn-secondary" disabled={groupBusy || folderIndex >= groups.length - 1} onClick={() => {
                  void moveGroup(folderIndex, 1)
                  closeFolderMenu()
                }}>
                  <ArrowDown size={17} /><span>后移</span>
                </button>
                <button type="button" className={`m-btn ${folderConfirmDelete ? 'm-btn-danger' : 'm-btn-secondary'}`} disabled={groupBusy} onClick={() => void deleteFolder(folderMenuGroup)}>
                  <Trash2 size={16} /><span>{folderConfirmDelete ? '确认删除' : '删除分组'}</span>
                </button>
              </div>
            )}
            {groupError && <p className="m-group-error" role="alert">{groupError}</p>}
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
        open={opdsMenuLibrary !== null}
        title={opdsMenuLibrary?.name ?? ''}
        onClose={() => {
          setOpdsMenuLibrary(null)
          setConfirmDeleteOpds(false)
        }}
      >
        {opdsMenuLibrary && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const targetId = opdsMenuLibrary.id
                setOpdsMenuLibrary(null)
                onOpenOpdsLibrary?.(targetId)
              }}
            >
              <Library size={17} />
              <span>浏览书库</span>
            </button>
            <button
              type="button"
              className="m-btn m-btn-secondary"
              style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
              onClick={() => {
                const targetId = opdsMenuLibrary.id
                setOpdsMenuLibrary(null)
                onEditOpdsLibrary?.(targetId)
              }}
            >
              <Pencil size={17} />
              <span>编辑书库</span>
            </button>
            {!confirmDeleteOpds ? (
              <button
                type="button"
                className="m-btn m-btn-danger"
                style={{ justifyContent: 'flex-start', paddingLeft: 16 }}
                onClick={() => setConfirmDeleteOpds(true)}
              >
                <Trash2 size={17} />
                <span>删除书库</span>
              </button>
            ) : (
              <div className="m-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13.5, color: 'var(--danger)', fontWeight: 600 }}>
                  确认删除书库「{opdsMenuLibrary.name}」？已导入的漫画不受影响
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => setConfirmDeleteOpds(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="m-btn m-btn-danger m-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      const targetId = opdsMenuLibrary.id
                      setOpdsMenuLibrary(null)
                      setConfirmDeleteOpds(false)
                      void onDeleteOpdsLibrary?.(targetId)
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
