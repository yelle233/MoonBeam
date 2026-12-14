import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ShelfGroup, ShelfOwner } from '../../../shared/types'

export function shelfErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+': /, '').replace(/^Error: /, '') || '操作失败，请重试'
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
        <h2 id={`${id}-heading`}>管理分组</h2>
        <p className="shelf-group-dialog-subtitle">{kind} · {title}</p>
        {groups.length ? (
          <ul className="shelf-group-checklist">
            {groups.map((group) => (
              <li key={group.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(group.id)}
                    disabled={busy}
                    onChange={(event) => toggle(group.id, event.target.checked)}
                  />
                  <span className="shelf-group-checklist-name">{group.name}</span>
                  <small>{group.items.length}</small>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="shelf-group-empty-hint">还没有分组，在下方新建一个。</p>
        )}
        <div className="shelf-group-create-row">
          <input
            aria-label="新建分组名称"
            placeholder="新建分组名称…"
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
          <button type="button" className="btn-secondary" disabled={busy || !draft.trim()} onClick={() => void createAndAdd()}>
            + 创建并加入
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
  onClose: () => void
}

export function ShelfGroupManagerDialog({
  groups, onCreateGroup, onRenameGroup, onDeleteGroup, onReorderGroups, onClose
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

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      return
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
      setDraft('')
    })
  }

  const saveRename = async (groupId: string): Promise<void> => {
    const name = editDraft.trim()
    if (!name) {
      setError('分组名称不能为空')
      return
    }
    await run(async () => {
      await onRenameGroup(groupId, name)
      setEditingId(null)
    })
  }

  const move = async (index: number, direction: -1 | 1): Promise<void> => {
    const next = [...groups.map((group) => group.id)]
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
    await run(async () => {
      await onDeleteGroup(groupId)
      setConfirmingId(null)
    })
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
            placeholder="新分组名称"
            value={draft}
            readOnly={busy}
            maxLength={80}
            onChange={(event) => {
              setDraft(event.target.value)
              setError('')
            }}
          />
          <button type="submit" className="btn-primary" disabled={busy || !draft.trim()}>创建分组</button>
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
                  <button type="submit" className="btn-primary btn-sm" disabled={busy}>保存</button>
                  <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => setEditingId(null)}>取消</button>
                </form>
              ) : (
                <>
                  <span className="shelf-group-manage-name" title={group.name}>{group.name}</span>
                  <small>{group.items.length} 项</small>
                  <span className="shelf-group-manage-actions">
                    <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => {
                      setEditingId(group.id)
                      setEditDraft(group.name)
                      setError('')
                    }}>重命名</button>
                    <button type="button" className="btn-secondary btn-sm" aria-label={`上移 ${group.name}`} disabled={busy || index === 0} onClick={() => void move(index, -1)}>上移</button>
                    <button type="button" className="btn-secondary btn-sm" aria-label={`下移 ${group.name}`} disabled={busy || index === groups.length - 1} onClick={() => void move(index, 1)}>下移</button>
                    <button
                      type="button"
                      className={confirmingId === group.id ? 'btn-danger btn-sm is-confirming' : 'btn-secondary btn-sm'}
                      disabled={busy}
                      onClick={() => void remove(group.id)}
                    >
                      {confirmingId === group.id ? '确认删除' : '删除'}
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="shelf-group-empty-hint">还没有分组。输入名称后点击「创建分组」。</p>
      )}
      <p className="shelf-group-delete-note">删除分组时仅移除分组，不会删除组内文档和笔记。</p>
      <div className="shelf-group-dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={close}>完成</button>
      </div>
    </dialog>
  )
}
