import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, FolderPlus, Folder, ImagePlus, Pencil, Plus, RotateCcw, ShieldCheck, Trash2, X } from 'lucide-react'
import type { ShelfGroup, ShelfOwner } from '../../../shared/types'

export function shelfErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+': /, '').replace(/^Error: /, '') || '操作失败，请重试'
}

export function useGroupCoverSrc(group: Pick<ShelfGroup, 'id' | 'coverId'>): string | null {
  const { id, coverId } = group
  const key = coverId ? `${id}:${coverId}` : null
  const [loaded, setLoaded] = useState<{ key: string; src: string } | null>(null)
  useEffect(() => {
    if (!key || !coverId) return
    let active = true
    void window.api.readShelfGroupCover(id, coverId)
      .then((src) => {
        if (active && src) setLoaded({ key, src })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [key, id, coverId])
  return key && loaded?.key === key ? loaded.src : null
}

export function useItemCoverSrc(item: { id: string; coverId: string | null; owner: ShelfOwner }): string | null {
  const { id, coverId, owner } = item
  const key = coverId ? `${owner}:${id}:${coverId}` : null
  const [loaded, setLoaded] = useState<{ key: string; src: string } | null>(null)
  useEffect(() => {
    if (!key || !coverId) return
    let active = true
    void window.api.readDocumentCover(id, coverId, owner)
      .then((src) => {
        if (active && src) setLoaded({ key, src })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [key, id, coverId, owner])
  return key && loaded?.key === key ? loaded.src : null
}

export function GroupCoverThumb({ group, size = 28 }: { group: ShelfGroup; size?: 24 | 28 }) {
  const src = useGroupCoverSrc(group)
  return (
    <span className={`group-thumb${src ? ' has-cover' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      {src ? <img src={src} alt="" /> : <Folder size={Math.round(size * 0.55)} strokeWidth={1.6} />}
    </span>
  )
}

interface ShelfGroupAssignDialogProps {
  title: string
  kind: string
  itemId: string
  owner: ShelfOwner
  groups: ShelfGroup[]
  currentGroupIds: string[]
  onCreateGroup: (name: string) => Promise<ShelfGroup>
  onSetItemGroups: (itemId: string, groupIds: string[], owner: ShelfOwner) => Promise<void>
  onClose: () => void
}

export function ShelfGroupAssignDialog({
  title, kind, itemId, owner, groups, currentGroupIds, onCreateGroup, onSetItemGroups, onClose
}: ShelfGroupAssignDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState<string[]>(currentGroupIds)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  const close = (): void => {
    dialog.current?.close()
    onClose()
  }

  const toggle = (groupId: string, checked: boolean): void => {
    setSelected((prev) => checked ? [...new Set([...prev, groupId])] : prev.filter((item) => item !== groupId))
  }

  const createAndAdd = async (): Promise<void> => {
    const name = draft.trim()
    if (!name || busy) return
    setBusy(true)
    setError('')
    try {
      const group = await onCreateGroup(name)
      setSelected((prev) => [...new Set([...prev, group.id])])
      setDraft('')
    } catch (createError) {
      setError(shelfErrorMessage(createError))
    } finally {
      setBusy(false)
    }
  }

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onSetItemGroups(itemId, selected, owner)
      close()
    } catch (saveError) {
      setError(shelfErrorMessage(saveError))
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="shelf-group-dialog"
      aria-labelledby={`${id}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}>
        <h2 id={`${id}-heading`}>加入分组</h2>
        <p className="shelf-group-dialog-subtitle">{kind} · {title}</p>
        {groups.length ? (
          <ul className="shelf-group-checklist">
            {groups.map((group) => (
              <li key={group.id}>
                <label className="shelf-group-check-row">
                  <input
                    type="checkbox"
                    checked={selected.includes(group.id)}
                    disabled={busy}
                    onChange={(event) => toggle(group.id, event.target.checked)}
                  />
                  <GroupCoverThumb group={group} size={24} />
                  <span className="shelf-group-checklist-name">{group.name}</span>
                  <span className="shelf-count-badge">{group.items.length}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <div className="shelf-group-empty">
            <FolderPlus size={26} strokeWidth={1.4} aria-hidden="true" />
            <span>暂无分组</span>
          </div>
        )}
        <div className="shelf-group-create-row">
          <input
            aria-label="新分组名称"
            placeholder="新分组…"
            value={draft}
            readOnly={busy}
            maxLength={80}
            onChange={(event) => {
              setDraft(event.target.value)
              setError('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void createAndAdd()
              }
            }}
          />
          <button
            type="button"
            className="btn-secondary"
            title="创建并加入"
            disabled={busy || !draft.trim()}
            onClick={() => void createAndAdd()}
          >
            <Plus size={14} aria-hidden="true" /> 加入
          </button>
        </div>
        {error && <p className="shelf-group-error" role="alert">{error}</p>}
        <div className="shelf-group-dialog-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={close}>取消</button>
          <button type="submit" className="btn-primary" disabled={busy}>保存</button>
        </div>
      </form>
    </dialog>
  )
}

interface ShelfGroupManagerDialogProps {
  groups: ShelfGroup[]
  onCreateGroup: (name: string) => Promise<ShelfGroup>
  onRenameGroup: (groupId: string, name: string) => Promise<void>
  onDeleteGroup: (groupId: string) => Promise<void>
  onReorderGroups: (groupIds: string[]) => Promise<void>
  onChooseGroupCover: (groupId: string) => Promise<void>
  onResetGroupCover: (groupId: string) => Promise<void>
  onClose: () => void
}

export function ShelfGroupManagerDialog({
  groups, onCreateGroup, onRenameGroup, onDeleteGroup, onReorderGroups, onChooseGroupCover, onResetGroupCover, onClose
}: ShelfGroupManagerDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  const close = (): void => {
    dialog.current?.close()
    onClose()
  }

  const run = async (action: () => Promise<void>, onDone?: () => void): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      onDone?.()
    } catch (actionError) {
      setError(shelfErrorMessage(actionError))
    } finally {
      setBusy(false)
    }
  }

  const create = async (): Promise<void> => {
    const name = draft.trim()
    if (!name) return
    await run(async () => {
      await onCreateGroup(name)
    }, () => setDraft(''))
  }

  const saveRename = async (groupId: string): Promise<void> => {
    const name = editDraft.trim()
    if (!name) {
      setError('分组名称不能为空')
      return
    }
    await run(() => onRenameGroup(groupId, name), () => setEditingId(null))
  }

  const move = async (index: number, direction: -1 | 1): Promise<void> => {
    const next = groups.map((group) => group.id)
    const target = index + direction
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    await run(() => onReorderGroups(next))
  }

  const remove = async (groupId: string): Promise<void> => {
    if (confirmingId !== groupId) {
      setConfirmingId(groupId)
      return
    }
    await run(() => onDeleteGroup(groupId), () => setConfirmingId(null))
  }

  return (
    <dialog
      ref={dialog}
      className="shelf-group-dialog shelf-group-manager"
      aria-labelledby={`${id}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h2 id={`${id}-heading`}>管理分组</h2>
      <form onSubmit={(event) => {
        event.preventDefault()
        void create()
      }}>
        <div className="shelf-group-create-row">
          <input
            aria-label="新分组名称"
            placeholder="新分组…"
            value={draft}
            readOnly={busy}
            maxLength={80}
            onChange={(event) => {
              setDraft(event.target.value)
              setError('')
            }}
          />
          <button type="submit" className="btn-primary" disabled={busy || !draft.trim()}>
            <Plus size={14} aria-hidden="true" /> 新建
          </button>
        </div>
      </form>
      {error && <p className="shelf-group-error" role="alert">{error}</p>}
      {groups.length ? (
        <ul className="shelf-group-manage-list">
          {groups.map((group, index) => (
            <li key={group.id} className="shelf-group-manage-row">
              {editingId === group.id ? (
                <form className="shelf-group-rename-inline" onSubmit={(event) => {
                  event.preventDefault()
                  void saveRename(group.id)
                }}>
                  <input
                    aria-label={`重命名分组 ${group.name}`}
                    value={editDraft}
                    readOnly={busy}
                    maxLength={80}
                    onChange={(event) => setEditDraft(event.target.value)}
                  />
                  <button type="submit" className="shelf-icon-btn is-primary" title="保存" aria-label="保存" disabled={busy}>
                    <Check size={14} aria-hidden="true" />
                  </button>
                  <button type="button" className="shelf-icon-btn" title="取消" aria-label="取消" disabled={busy} onClick={() => setEditingId(null)}>
                    <X size={14} aria-hidden="true" />
                  </button>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="group-thumb-button"
                    title="更换封面"
                    aria-label={`更换 ${group.name} 的封面`}
                    disabled={busy}
                    onClick={() => void run(() => onChooseGroupCover(group.id))}
                  >
                    <GroupCoverThumb group={group} size={28} />
                  </button>
                  <span className="shelf-group-manage-name" title={group.name}>{group.name}</span>
                  <span className="shelf-count-badge">{group.items.length}</span>
                  <span className="shelf-group-manage-actions">
                    <button type="button" className="shelf-icon-btn" title="更换封面" aria-label={`更换 ${group.name} 的封面`} disabled={busy} onClick={() => void run(() => onChooseGroupCover(group.id))}>
                      <ImagePlus size={14} aria-hidden="true" />
                    </button>
                    {group.coverId && (
                      <button type="button" className="shelf-icon-btn" title="恢复默认封面" aria-label={`恢复 ${group.name} 的默认封面`} disabled={busy} onClick={() => void run(() => onResetGroupCover(group.id))}>
                        <RotateCcw size={13} aria-hidden="true" />
                      </button>
                    )}
                    <button type="button" className="shelf-icon-btn" title="重命名" aria-label={`重命名 ${group.name}`} disabled={busy} onClick={() => {
                      setEditingId(group.id)
                      setEditDraft(group.name)
                      setError('')
                    }}>
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button type="button" className="shelf-icon-btn" title="上移" aria-label={`上移 ${group.name}`} disabled={busy || index === 0} onClick={() => void move(index, -1)}>
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button type="button" className="shelf-icon-btn" title="下移" aria-label={`下移 ${group.name}`} disabled={busy || index === groups.length - 1} onClick={() => void move(index, 1)}>
                      <ArrowDown size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`shelf-icon-btn is-danger${confirmingId === group.id ? ' is-confirming' : ''}`}
                      title={confirmingId === group.id ? '确认删除' : '删除分组'}
                      aria-label={confirmingId === group.id ? `确认删除 ${group.name}` : `删除 ${group.name}`}
                      disabled={busy}
                      onClick={() => void remove(group.id)}
                    >
                      {confirmingId === group.id ? <Check size={14} aria-hidden="true" /> : <Trash2 size={14} aria-hidden="true" />}
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="shelf-group-empty">
          <FolderPlus size={26} strokeWidth={1.4} aria-hidden="true" />
          <span>暂无分组</span>
        </div>
      )}
      <p className="shelf-group-hint">
        <ShieldCheck size={13} aria-hidden="true" />
        <span>仅删除分组，保留文档</span>
      </p>
      <div className="shelf-group-dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={close}>完成</button>
      </div>
    </dialog>
  )
}
