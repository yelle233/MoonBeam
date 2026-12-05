import { useId, useLayoutEffect, useRef, useState } from 'react'

interface RenameDocumentDialogProps {
  kind?: string
  title: string
  onRename: (title: string) => Promise<void>
  onClose: () => void
}

export function RenameDocumentDialog({ title, kind = '文档', onRename, onClose }: RenameDocumentDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(title)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    input.current?.focus()
    input.current?.select()
  }, [])

  const close = (): void => {
    dialog.current?.close()
    onClose()
  }

  const save = async (): Promise<void> => {
    if (saving) return
    const nextTitle = draft.trim()
    if (!nextTitle) {
      setError('标题不能为空。')
      input.current?.focus()
      return
    }
    if (nextTitle === title) {
      close()
      return
    }
    setSaving(true)
    setError('')
    try {
      await onRename(nextTitle)
      close()
    } catch {
      setError('无法保存标题，请重试。')
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="shelf-rename-dialog"
      aria-labelledby={`${id}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}>
        <h2 id={`${id}-heading`}>重命名{kind}</h2>
        <label htmlFor={`${id}-title`}>{kind}标题</label>
        <input
          id={`${id}-title`}
          ref={input}
          value={draft}
          readOnly={saving}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            setDraft(event.target.value)
            setError('')
          }}
        />
        {error && <p id={`${id}-error`} role="alert">{error}</p>}
        <div className="shelf-rename-actions">
          <button type="button" className="btn-secondary" disabled={saving} onClick={close}>取消</button>
          <button type="submit" className="btn-primary" disabled={saving}>保存</button>
        </div>
      </form>
    </dialog>
  )
}
