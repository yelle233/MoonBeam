import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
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
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { DocFormat, DocumentRecord, ShelfGroup, ShelfOwner } from '../../shared/types'
import { buildGroupMembership, computeAddItemToGroup, computeRemoveItemFromGroup, filterShelfFoldersAndItems, getItemGroupIds } from '../../renderer/src/engine/shelfFolders'
import { useShelfPointerDrag } from '../../renderer/src/components/useShelfPointerDrag'
import type { ShelfDropTarget } from '../../renderer/src/components/useShelfPointerDrag'
import { getPdfCover } from '../../renderer/src/engine/bookCover'
import { shelfErrorMessage, useGroupCoverSrc, useItemCoverSrc } from '../../renderer/src/components/ShelfGroupDialogs'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { dismissNativeTextSelection } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'

const NO_GROUP_NAMES: string[] = []

interface MobileDragPayload {
  doc: DocumentRecord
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
  { value: 'comic', label: '漫画' }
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

interface MobileBookshelfProps {
  docs: DocumentRecord[]
  loading: boolean
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenDoc: (doc: DocumentRecord) => void
  onImport: () => void
  onImportComicFolder?: () => Promise<void>
  onOpenSample: () => void
  onToggleFavorite: (docId: string, nextFavorite: boolean) => void
  onRenameDoc: (docId: string, title: string) => Promise<void>
  onChooseCover: (docId: string) => Promise<void>
  onResetCover: (docId: string) => Promise<void>
  onDeleteDoc: (docId: string) => void
  availableUpdateVersion?: string | null
  onOpenUpdateNotice?: () => void
  groups: ShelfGroup[]
  onCreateGroup: (name: string) => Promise<ShelfGroup>
  onRenameGroup: (groupId: string, name: string) => Promise<void>
  onDeleteGroup: (groupId: string) => Promise<void>
  onReorderGroups: (groupIds: string[]) => Promise<void>
  onSetItemGroups: (itemId: string, groupIds: string[], owner: 'document') => Promise<void>
  onChooseGroupCover: (groupId: string) => Promise<void>
  onResetGroupCover: (groupId: string) => Promise<void>
  onNotice?: (message: string) => void
}

function MobileFolderMiniTile({ doc }: { doc: DocumentRecord }) {
  const src = useItemCoverSrc({ id: doc.id, coverId: doc.coverId, owner: 'document' })
  return (
    <span className="m-folder-mini" data-format={doc.format} aria-hidden="true">
      {src ? <img draggable={false} src={src} alt="" /> : doc.format === 'epub' ? <BookOpen size={10} strokeWidth={1.5} /> : doc.format === 'comic' ? <ImageIcon size={10} strokeWidth={1.5} /> : <FileText size={10} strokeWidth={1.5} />}
    </span>
  )
}

function MobileFolderCover({ group, members }: { group: ShelfGroup; members: DocumentRecord[] }) {
  const src = useGroupCoverSrc(group)
  return (
    <span className="m-folder-cover" aria-hidden="true">
      {src ? <img draggable={false} src={src} alt="" /> : group.coverId ? null : members.length ? (
        <span className="m-folder-mosaic">
          {members.map((doc) => <MobileFolderMiniTile key={doc.id} doc={doc} />)}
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
  members: DocumentRecord[]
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

const MobileBookCard: React.FC<{
  doc: DocumentRecord
  onOpen: () => void
  onOpenActions: () => void
  groupNames: string[]
  dragging: boolean
  onBeginDrag: (event: ReactPointerEvent<HTMLElement>, doc: DocumentRecord) => void
}> = React.memo(({ doc, onOpen, onOpenActions, groupNames, dragging, onBeginDrag }) => {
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
        <span className="m-book-format-badge">{FORMAT_LABELS[doc.format]}</span>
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
          <span>已阅读 {pct}%</span>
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
  onImportComicFolder,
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
  onNotice
}) => {
  const [scope, setScope] = useState<ShelfScope>('all')
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null)
  const [assignDoc, setAssignDoc] = useState<DocumentRecord | null>(null)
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
  const currentMobileGroup = activeGroup !== null
    ? groups.find((group) => group.id === activeGroup) ?? null
    : null

  const openAssign = (doc: DocumentRecord) => {
    setAssignDoc(doc)
    setAssignSelection((groupsForDoc.get(doc.id) ?? []).map((group) => group.id))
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
    if (!assignDoc) return Promise.resolve()
    const docId = assignDoc.id
    return runGroupAction(
      () => onSetItemGroups(docId, assignSelection, 'document'),
      () => setAssignDoc(null),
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
  const [renameDoc, setRenameDoc] = useState<DocumentRecord | null>(null)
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

  const membership = useMemo(() => buildGroupMembership(groups), [groups])
  const shelfView = useMemo(() => {
    const entries = docs
      .filter((doc) => (scope === 'favorites' ? doc.isFavorite : scope === 'recent' ? hasBeenOpened(doc) : true))
      .map((doc) => ({ id: doc.id, title: doc.title, format: doc.format, owner: 'document' as ShelfOwner, doc }))
    const result = filterShelfFoldersAndItems({
      items: entries,
      groups,
      membership,
      inAllView: scope === 'all',
      activeGroupId: activeGroup,
      format: formatFilter,
      query
    })
    const list = result.visibleItems.map((entry) => entry.doc)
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
    return { folders: result.visibleFolders, docs: list }
  }, [docs, scope, formatFilter, sortBy, query, activeGroup, groups, membership])
  const visibleFolders = shelfView.folders
  const filteredDocs = shelfView.docs

  const moveOutOfFolder = (doc: DocumentRecord, group: ShelfGroup): void => {
    const { nextGroupIds, changed } = computeRemoveItemFromGroup(getItemGroupIds(membership, doc.id, 'document'), group.id)
    if (!changed) return
    onSetItemGroups(doc.id, nextGroupIds, 'document')
      .then(() => onNotice?.(`已移出「${group.name}」`))
      .catch((error) => onNotice?.(shelfErrorMessage(error)))
  }

  const handleShelfDrop = (payload: MobileDragPayload, target: ShelfDropTarget): void => {
    const currentIds = getItemGroupIds(membership, payload.doc.id, 'document')
    if (target.kind === 'folder') {
      const group = groups.find((candidate) => candidate.id === target.groupId)
      if (!group) return
      const { nextGroupIds, changed } = computeAddItemToGroup(currentIds, group.id)
      if (!changed) {
        onNotice?.(`已在「${group.name}」中`)
        return
      }
      onSetItemGroups(payload.doc.id, nextGroupIds, 'document')
        .then(() => onNotice?.(`已移入「${group.name}」`))
        .catch((error) => onNotice?.(shelfErrorMessage(error)))
      return
    }
    if (currentMobileGroup) moveOutOfFolder(payload.doc, currentMobileGroup)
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
  const beginCardDrag = (event: ReactPointerEvent<HTMLElement>, doc: DocumentRecord): void => {
    if (groups.length === 0 && activeGroup === null) return
    if (menuDoc || assignDoc || groupManagerOpen || folderMenuGroup || renameDoc || filterOpen) return
    const card = event.currentTarget
    drag.begin(event, { doc }, () => card.querySelector<HTMLImageElement>('.m-book-cover img')?.getAttribute('src') ?? null)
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
            全部 ({docs.length})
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
          <span className="m-count-badge">{filteredDocs.length}</span>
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
      ) : visibleFolders.length === 0 && filteredDocs.length === 0 ? (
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
              <button
                type="button"
                className="m-btn m-btn-secondary"
                disabled={importingComicFolder}
                onClick={() => void handleImportComicFolder()}
              >
                <FolderOpen size={17} />
                导入漫画文件夹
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
                .map((member) => docs.find((doc) => doc.id === member.id))
                .filter((doc): doc is DocumentRecord => Boolean(doc))}
              dropActive={dropTarget?.kind === 'folder' && dropTarget.groupId === group.id}
              onOpen={() => setSelectedGroup(group.id)}
              onMore={() => openFolderMenu(group)}
            />
          ))}
          {filteredDocs.map((doc) => (
            <MobileBookCard
              key={doc.id}
              doc={doc}
              groupNames={(groupNamesByDoc.get(doc.id) ?? NO_GROUP_NAMES).filter((name) => name !== currentMobileGroup?.name)}
              dragging={dragging?.payload.doc.id === doc.id}
              onBeginDrag={beginCardDrag}
              onOpen={() => onOpenDoc(doc)}
              onOpenActions={() => {
                setConfirmDelete(false)
                setMenuDoc(doc)
              }}
            />
          ))}
        </div>
      )}

      <div className="m-fab-group" aria-label="导入操作栏">
        <button
          type="button"
          className="m-fab m-fab-secondary"
          disabled={importingComicFolder}
          onClick={() => void handleImportComicFolder()}
        >
          <FolderOpen size={18} />
          <span>导入漫画文件夹</span>
        </button>
        <button type="button" className="m-fab" onClick={onImport}>
          <FilePlus size={19} />
          <span>导入文档</span>
        </button>
      </div>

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
                openAssign(target)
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
                  moveOutOfFolder(target, currentMobileGroup)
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

      {dragging && (
        <div
          className="m-drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate3d(${dragging.x}px, ${dragging.y}px, 0) translate(-50%, -50%) rotate(-2deg)` }}
        >
          <span className="m-drag-ghost-cover" data-format={dragging.payload.doc.format}>
            {dragging.coverSrc ? <img src={dragging.coverSrc} alt="" draggable={false} /> : dragging.payload.doc.format === 'epub' ? <BookOpen size={14} strokeWidth={1.5} /> : dragging.payload.doc.format === 'comic' ? <ImageIcon size={14} strokeWidth={1.5} /> : <FileText size={14} strokeWidth={1.5} />}
          </span>
          <span className="m-drag-ghost-title">{dragging.payload.doc.title}</span>
        </div>
      )}

      <MobileBottomSheet
        open={assignDoc !== null}
        title="加入分组"
        onClose={() => setAssignDoc(null)}
      >
        {assignDoc && (
          <div className="m-group-sheet">
            <p className="m-group-sheet-sub">{assignDoc.title}</p>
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
