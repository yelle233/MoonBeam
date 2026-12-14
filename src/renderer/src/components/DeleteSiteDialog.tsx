import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { SiteDeleteSummary } from '../../../shared/types'

export function DeleteSiteDialog({ title, summary, onDelete, onClose }: {
  title: string; summary: SiteDeleteSummary; onDelete: () => Promise<void>; onClose: () => void
}) {
  const id = useId(), dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  useLayoutEffect(() => { dialog.current?.showModal(); cancel.current?.focus() }, [])
  return <dialog className="shelf-rename-dialog shelf-delete-dialog" ref={dialog} aria-labelledby={id} aria-describedby={`${id}-scope`}
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }} onKeyDown={e => e.stopPropagation()}>
    <h2 id={id}>删除「{title}」？</h2>
    <p id={`${id}-scope`}>将删除本站的本地归档：{summary.pages} 个页面、{summary.notes} 条笔记、{summary.sessions} 个对话。</p>
    {error && <p role="alert">{error}</p>}
    <div className="shelf-rename-actions">
      <button ref={cancel} className="btn-secondary" disabled={busy} onClick={onClose}>取消</button>
      <button className="btn-primary delete-site-button" disabled={busy} onClick={async () => {
        setBusy(true); setError('')
        try { await onDelete() } catch { setError('无法删除文档站，请重试。'); setBusy(false) }
      }}>{busy ? '正在删除…' : '删除文档站'}</button>
    </div>
  </dialog>
}
