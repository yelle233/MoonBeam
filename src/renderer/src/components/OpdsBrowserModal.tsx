import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, ChevronLeft, ChevronRight, Home, Library, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react'
import type {
  ComicCacheProgressEvent,
  ComicImportUrlResult,
  DocumentRecord,
  OpdsCatalogFeed,
  OpdsLibraryRecord
} from '../../../shared/types'
import { expandOpenSearchTemplate, getOpdsLibraryAuthScopeId } from '../../../shared/comics/opdsCatalog'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'
import { SelectMenu } from './SelectMenu'

export type OpdsBrowserMode = 'browse' | 'add' | 'edit'

export interface OpdsBrowserModalProps {
  open: boolean
  initialLibraryId?: string | null
  initialMode?: OpdsBrowserMode
  onLibrariesChanged?: (libraries: OpdsLibraryRecord[]) => void
  onClose: () => void
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onOpenDoc: (doc: DocumentRecord) => void
  onManageCache?: (doc: DocumentRecord) => void
}

type ImportPhase = 'idle' | 'importing' | 'downloading' | 'done' | 'error'

interface LibraryForm {
  id?: string
  name: string
  catalogUrl: string
  username: string
  password: string
  xApiKey: string
  apiKey: string
  clearAuth: boolean
}

const EMPTY_FORM: LibraryForm = { name: '', catalogUrl: '', username: '', password: '', xApiKey: '', apiKey: '', clearAuth: false }

function buildFormAuth(form: LibraryForm, configuredKeys: string[]): Record<string, string> {
  if (form.clearAuth) return Object.fromEntries(configuredKeys.map((key) => [key, '']))
  const auth: Record<string, string> = {}
  if (form.username.trim()) auth.username = form.username.trim()
  if (form.password) auth.password = form.password
  if (form.xApiKey.trim()) auth.xApiKey = form.xApiKey.trim()
  if (form.apiKey.trim()) auth.apiKey = form.apiKey.trim()
  return auth
}

export function OpdsBrowserModal({
  open,
  initialLibraryId = null,
  initialMode = 'browse',
  onLibrariesChanged,
  onClose,
  onImported,
  onOpenDoc,
  onManageCache
}: OpdsBrowserModalProps) {
  const [libraries, setLibraries] = useState<OpdsLibraryRecord[]>([])
  const [libraryId, setLibraryId] = useState<string | null>(null)
  const [form, setForm] = useState<LibraryForm | null>(null)
  const [feed, setFeed] = useState<OpdsCatalogFeed | null>(null)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [history, setHistory] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [phase, setPhase] = useState<ImportPhase>('idle')
  const [imported, setImported] = useState<ComicImportUrlResult | null>(null)
  const [progress, setProgress] = useState<ComicCacheProgressEvent | null>(null)
  const requestRef = useRef(0)

  const library = useMemo(() => libraries.find((lib) => lib.id === libraryId) ?? null, [libraries, libraryId])

  const reloadLibraries = useCallback(
    async (selectId?: string | null) => {
      const list = await window.api.listOpdsLibraries()
      setLibraries(list)
      onLibrariesChanged?.(list)
      if (selectId === null) {
        setLibraryId(null)
      } else {
        setLibraryId((prev) => selectId ?? (prev && list.some((lib) => lib.id === prev) ? prev : (list[0]?.id ?? null)))
      }
      return list
    },
    [onLibrariesChanged]
  )

  const browse = useCallback(
    async (url?: string) => {
      if (!libraryId) return
      const req = ++requestRef.current
      setLoading(true)
      setErrorMsg(null)
      setPhase('idle')
      setImported(null)
      setProgress(null)
      try {
        const next = await window.api.browseOpdsCatalog(libraryId, url)
        if (req !== requestRef.current) return
        setFeed(next)
        setThumbs({})
      } catch (err) {
        if (req === requestRef.current) setErrorMsg(stripComicIpcErrorPrefix(err))
      } finally {
        if (req === requestRef.current) setLoading(false)
      }
    },
    [libraryId]
  )

  useEffect(() => {
    if (!open) return
    setErrorMsg(null)
    setPhase('idle')
    setImported(null)
    setProgress(null)
    setHistory([])
    setSearch('')
    setFeed(null)
    if (initialMode === 'add') {
      setLibraryId(null)
      setForm({ ...EMPTY_FORM })
      void reloadLibraries(null).catch((err) => setErrorMsg(stripComicIpcErrorPrefix(err)))
      return
    }
    if (initialMode === 'edit') {
      setForm(null)
      void reloadLibraries(initialLibraryId ?? undefined)
        .then((list) => {
          const target = list.find((lib) => lib.id === initialLibraryId) ?? list[0]
          if (target) {
            setForm({
              id: target.id,
              name: target.name,
              catalogUrl: target.catalogUrl,
              username: '',
              password: '',
              xApiKey: '',
              apiKey: '',
              clearAuth: false
            })
          }
        })
        .catch((err) => setErrorMsg(stripComicIpcErrorPrefix(err)))
      return
    }
    setForm(null)
    void reloadLibraries(initialLibraryId ?? undefined).catch((err) => setErrorMsg(stripComicIpcErrorPrefix(err)))
  }, [open, initialLibraryId, initialMode, reloadLibraries])

  useEffect(() => {
    if (!open || !libraryId) return
    setHistory([])
    setSearch('')
    setFeed(null)
    void browse(undefined)
  }, [open, libraryId, browse])

  useEffect(() => {
    if (!feed || !libraryId) return
    let cancelled = false
    const urls = Array.from(new Set([feed.coverUrl, ...feed.entries.map((entry) => entry.thumbnailUrl)].filter((u): u is string => Boolean(u))))
    for (const url of urls) {
      void window.api
        .fetchOpdsThumbnail(libraryId, url)
        .then((dataUrl) => {
          if (!cancelled && dataUrl) setThumbs((prev) => ({ ...prev, [url]: dataUrl }))
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [feed, libraryId])

  const navigate = (url: string) => {
    if (feed) setHistory((prev) => [...prev, feed.url])
    void browse(url)
  }

  const goBack = () => {
    const prev = history[history.length - 1]
    setHistory((list) => list.slice(0, -1))
    void browse(prev)
  }

  const runSearch = () => {
    if (!feed?.searchTemplate) return
    const expanded = expandOpenSearchTemplate(feed.searchTemplate, search)
    if (!expanded) return
    navigate(expanded)
  }

  const saveForm = async () => {
    if (!form) return
    try {
      const configured = libraries.find((lib) => lib.id === form.id)?.configuredAuthKeys ?? []
      const saved = await window.api.saveOpdsLibrary({
        id: form.id,
        name: form.name,
        catalogUrl: form.catalogUrl,
        auth: buildFormAuth(form, configured)
      })
      setForm(null)
      await reloadLibraries(saved.id)
      if (saved.id === libraryId) {
        setHistory([])
        void browse(undefined)
      }
    } catch (err) {
      setErrorMsg(stripComicIpcErrorPrefix(err))
    }
  }

  const deleteLibrary = async () => {
    if (!library) return
    if (!window.confirm(`删除书库「${library.name}」及其保存的凭据？已加入书架的漫画不受影响。`)) return
    try {
      await window.api.deleteOpdsLibrary(library.id)
      const list = await reloadLibraries()
      if (list.length === 0) setFeed(null)
    } catch (err) {
      setErrorMsg(stripComicIpcErrorPrefix(err))
    }
  }

  const addToShelf = async (download: boolean) => {
    if (!feed || !libraryId) return
    setPhase('importing')
    setErrorMsg(null)
    try {
      const result = await window.api.importComicUrl(feed.url, 'builtin:opds-pse', {
        authScopeId: getOpdsLibraryAuthScopeId(libraryId),
        opdsLibraryId: libraryId,
        ...(feed.coverUrl ? { coverUrl: feed.coverUrl } : {}),
        ...(coverSrc ? { coverDataUrl: coverSrc } : {})
      })
      setImported(result)
      await onImported(result)
      if (!download) {
        setPhase('done')
        return
      }
      setPhase('downloading')
      const unsubscribe = window.api.onComicCacheProgress((event) => {
        if (event.docId === result.doc.id) setProgress(event)
      })
      try {
        await window.api.downloadComicChapters(result.doc.id)
        setPhase('done')
      } finally {
        unsubscribe()
      }
    } catch (err) {
      setPhase('error')
      setErrorMsg(stripComicIpcErrorPrefix(err))
    }
  }

  const cancelDownload = () => {
    if (imported) void window.api.cancelComicDownload(imported.doc.id)
  }

  if (!open) return null

  const editingLibrary = form?.id ? libraries.find((lib) => lib.id === form.id) ?? null : null
  const entryThumb = (url?: string) => (url ? thumbs[url] : undefined)
  const coverSrc = entryThumb(feed?.coverUrl)
  const busy = loading || phase === 'importing' || phase === 'downloading'

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="modal-panel comic-modal-panel opds-browser-panel" role="dialog" aria-modal="true" aria-labelledby="opds-browser-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="comic-modal-title-row">
            <Library size={17} aria-hidden="true" />
            <h2 id="opds-browser-title" className="comic-modal-title">
              {form ? (form.id ? '编辑 OPDS 书库' : '添加 OPDS 书库') : (library?.name || 'OPDS 书库')}
            </h2>
          </div>
          <button type="button" className="icon-btn" disabled={busy} onClick={onClose} aria-label="关闭" title="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="opds-toolbar">
          <SelectMenu
            variant="form"
            className="opds-library-select"
            label="选择书库"
            title="选择 OPDS 书库"
            value={libraryId ?? ''}
            disabled={busy || libraries.length === 0}
            options={libraries.length === 0 ? [{ value: '', label: '暂无书库' }] : libraries.map((lib) => ({ value: lib.id, label: lib.name }))}
            onChange={(nextValue) => setLibraryId(nextValue || null)}
          />
          <button type="button" className="btn-secondary btn-sm" onClick={() => setForm({ ...EMPTY_FORM })}><Plus size={13} aria-hidden="true" /> 添加书库</button>
          {library && (
            <>
              <button type="button" className="btn-secondary btn-sm" onClick={() => setForm({ id: library.id, name: library.name, catalogUrl: library.catalogUrl, username: '', password: '', xApiKey: '', apiKey: '', clearAuth: false })}><Pencil size={13} aria-hidden="true" /> 编辑</button>
              <button type="button" className="btn-secondary btn-sm" onClick={() => void deleteLibrary()}><Trash2 size={13} aria-hidden="true" /> 删除</button>
            </>
          )}
        </div>

        {form && (
          <div className="opds-library-form">
            <label className="opds-field">名称<input className="form-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="opds-field">OPDS 根地址<input className="form-input" type="url" placeholder="例如 https://demo.komga.org/opds/v1.2/catalog" value={form.catalogUrl} onChange={(e) => setForm({ ...form, catalogUrl: e.target.value })} /></label>
            <div className="opds-auth-grid">
              <label className="opds-field">用户名（Basic）<input className="form-input" autoComplete="off" value={form.username} placeholder={editingLibrary?.configuredAuthKeys.includes('username') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, username: e.target.value, clearAuth: false })} /></label>
              <label className="opds-field">密码（Basic）<input className="form-input" type="password" autoComplete="off" value={form.password} placeholder={editingLibrary?.configuredAuthKeys.includes('password') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, password: e.target.value, clearAuth: false })} /></label>
              <label className="opds-field">X-API-Key<input className="form-input" type="password" autoComplete="off" value={form.xApiKey} placeholder={editingLibrary?.configuredAuthKeys.includes('xApiKey') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, xApiKey: e.target.value, clearAuth: false })} /></label>
              <label className="opds-field">Bearer Token<input className="form-input" type="password" autoComplete="off" value={form.apiKey} placeholder={editingLibrary?.configuredAuthKeys.includes('apiKey') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, apiKey: e.target.value, clearAuth: false })} /></label>
            </div>
            <div className="opds-form-actions">
              {editingLibrary && editingLibrary.configuredAuthKeys.length > 0 && (
                <button type="button" className="comic-link-btn is-danger" onClick={() => setForm({ ...form, clearAuth: true })}>清空凭据</button>
              )}
              {form.clearAuth && <span className="comic-auth-badge">保存后清空</span>}
              <span className="comic-caps">
                {editingLibrary && editingLibrary.configuredAuthKeys.length > 0 && <span className="comic-cap is-native"><Check size={12} aria-hidden="true" /><span>已保存 {editingLibrary.configuredAuthKeys.length} 项</span></span>}
              </span>
              <button type="button" className="btn-secondary btn-sm" onClick={() => { setForm(null); if (!feed && (!libraryId || initialMode !== 'browse')) onClose() }}>取消</button>
              <button type="button" className="btn-primary btn-sm" disabled={!form.name.trim() || !form.catalogUrl.trim()} onClick={() => void saveForm()}>保存书库</button>
            </div>
          </div>
        )}

        {(loading || phase === 'importing' || (phase === 'downloading' && !progress)) && (
          <div className="comic-loading-bar" role="progressbar" aria-label="加载中" />
        )}

        {errorMsg && (
          <div className="comic-error-banner is-error opds-error-row" role="alert">
            <p className="comic-error-banner-msg">{errorMsg}</p>
            {!loading && libraryId && (
              <button type="button" className="btn-secondary btn-sm" onClick={() => void browse(feed?.url)}>重试</button>
            )}
          </div>
        )}

        {libraries.length === 0 && !form && (
          <div className="opds-empty">添加一个 OPDS 1.2 书库（Komga、Kavita、LANraragi、Suwayomi 等）即可在此浏览并加入书架。</div>
        )}

        {feed && (
          <>
            <div className="opds-nav">
              <button type="button" className="icon-btn" disabled={busy || history.length === 0} onClick={goBack} aria-label="返回" title="返回"><ChevronLeft size={16} /></button>
              <button type="button" className="icon-btn" disabled={busy || !library} onClick={() => { setHistory([]); void browse(undefined) }} aria-label="根目录" title="根目录"><Home size={15} /></button>
              <button type="button" className="icon-btn" disabled={busy} onClick={() => void browse(feed.url)} aria-label="刷新" title="刷新"><RefreshCw size={15} className={loading ? 'comic-spin' : ''} /></button>
              <span className="opds-nav-title" title={feed.url}>{feed.title}</span>
              {feed.searchTemplate && (
                <form className="opds-search" onSubmit={(e) => { e.preventDefault(); runSearch() }}>
                  <Search size={13} aria-hidden="true" />
                  <input className="form-input" aria-label="搜索书库" placeholder="搜索" value={search} onChange={(e) => setSearch(e.target.value)} />
                  {search && <button type="button" className="icon-btn" aria-label="清空搜索" onClick={() => { setSearch(''); setHistory([]); void browse(undefined) }}><X size={12} /></button>}
                </form>
              )}
            </div>

            {feed.canImportFeed && (
              <>
                <div className="opds-import-bar">
                  <div className="opds-import-cover">{coverSrc ? <img src={coverSrc} alt="" /> : <BookOpen size={20} aria-hidden="true" />}</div>
                  <div className="opds-import-meta">
                    <strong>{feed.title}</strong>
                    <span>共 {feed.importableChapterCount} 话 · {feed.importablePageCount} 页</span>
                    {phase === 'importing' && <span className="opds-import-status">正在加入书架…</span>}
                    {phase === 'downloading' && progress && <span className="opds-import-status">离线下载中 {progress.completedPages} / {progress.totalPages} 页…</span>}
                    {phase === 'done' && <span className="opds-import-status">{imported ? '已加入书架' : '已完成'}</span>}
                    {phase === 'error' && <span className="opds-import-status is-error">加入失败</span>}
                  </div>
                  <div className="opds-import-actions">
                    {phase === 'downloading' ? (
                      <button type="button" className="btn-secondary btn-sm" onClick={cancelDownload}>取消下载</button>
                    ) : phase === 'done' && imported ? (
                      <>
                        {onManageCache && (
                          <button type="button" className="btn-secondary btn-sm" onClick={() => onManageCache(imported.doc)}>按话缓存</button>
                        )}
                        <button type="button" className="btn-primary btn-sm" onClick={() => onOpenDoc(imported.doc)}><BookOpen size={13} aria-hidden="true" /> 立即阅读</button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void addToShelf(false)}>加入书架</button>
                        <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void addToShelf(true)}>加入并离线下载</button>
                      </>
                    )}
                  </div>
                </div>
                {feed.isMixedBookFeed && (
                  <p className="opds-mixed-hint">跨系列汇总目录：建议先进入「All series」选定单部作品，再加入书架。</p>
                )}
              </>
            )}

            <div className={`opds-body ${feed.canImportFeed ? 'is-list' : 'is-grid'}${loading ? ' is-loading' : ''}`}>
              {feed.entries.length === 0 && <div className="opds-empty">此目录没有条目。</div>}
              {feed.entries.map((entry) =>
                entry.kind === 'navigation' ? (
                  <button key={entry.id} type="button" className="opds-entry is-nav" disabled={busy || !entry.href} onClick={() => entry.href && navigate(entry.href)}>
                    <span className="opds-entry-art">{entryThumb(entry.thumbnailUrl) ? <img src={entryThumb(entry.thumbnailUrl)} alt="" /> : <Library size={18} aria-hidden="true" />}</span>
                    <span className="opds-entry-title">{entry.title}</span>
                    {entry.subtitle && <span className="opds-entry-sub">{entry.subtitle}</span>}
                  </button>
                ) : (
                  <div key={entry.id} className="opds-entry is-book">
                    <span className="opds-entry-art">{entryThumb(entry.thumbnailUrl) ? <img src={entryThumb(entry.thumbnailUrl)} alt="" /> : <BookOpen size={16} aria-hidden="true" />}</span>
                    <span className="opds-entry-title">{entry.title}</span>
                    {entry.pageCount ? <span className="opds-page-pill">{entry.pageCount} 页</span> : null}
                  </div>
                )
              )}
            </div>

            {(feed.prevUrl || feed.nextUrl) && (
              <div className="opds-pager">
                <button type="button" className="btn-secondary btn-sm" disabled={busy || !feed.prevUrl} onClick={() => feed.prevUrl && void browse(feed.prevUrl)}><ChevronLeft size={13} aria-hidden="true" /> 上一页</button>
                <button type="button" className="btn-secondary btn-sm" disabled={busy || !feed.nextUrl} onClick={() => feed.nextUrl && void browse(feed.nextUrl)}>下一页 <ChevronRight size={13} aria-hidden="true" /></button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
