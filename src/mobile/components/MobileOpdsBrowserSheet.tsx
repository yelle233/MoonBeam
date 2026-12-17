import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, ChevronLeft, ChevronRight, Home, Library, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react'
import type {
  ComicCacheProgressEvent,
  ComicImportUrlResult,
  DocumentRecord,
  OpdsCatalogFeed,
  OpdsLibraryRecord
} from '../../shared/types'
import { expandOpenSearchTemplate, getOpdsLibraryAuthScopeId } from '../../shared/comics/opdsCatalog'
import { registerMobileBackHandler } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileSelect } from './MobileSelect'

export type OpdsBrowserMode = 'browse' | 'add' | 'edit'

export interface MobileOpdsBrowserSheetProps {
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

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function buildFormAuth(form: LibraryForm, configuredKeys: string[]): Record<string, string> {
  if (form.clearAuth) return Object.fromEntries(configuredKeys.map((key) => [key, '']))
  const auth: Record<string, string> = {}
  if (form.username.trim()) auth.username = form.username.trim()
  if (form.password) auth.password = form.password
  if (form.xApiKey.trim()) auth.xApiKey = form.xApiKey.trim()
  if (form.apiKey.trim()) auth.apiKey = form.apiKey.trim()
  return auth
}

export const MobileOpdsBrowserSheet: React.FC<MobileOpdsBrowserSheetProps> = ({
  open,
  initialLibraryId = null,
  initialMode = 'browse',
  onLibrariesChanged,
  onClose,
  onImported,
  onOpenDoc,
  onManageCache
}) => {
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
        if (req === requestRef.current) setErrorMsg(errorText(err))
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
      void reloadLibraries(null).catch((err) => setErrorMsg(errorText(err)))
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
        .catch((err) => setErrorMsg(errorText(err)))
      return
    }
    setForm(null)
    void reloadLibraries(initialLibraryId ?? undefined).catch((err) => setErrorMsg(errorText(err)))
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
    if (expanded) navigate(expanded)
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
      setErrorMsg(errorText(err))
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
      setErrorMsg(errorText(err))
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
        ...(thumbs[feed.coverUrl ?? ''] ? { coverDataUrl: thumbs[feed.coverUrl ?? ''] } : {})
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
      setErrorMsg(errorText(err))
    }
  }

  const editingLibrary = form?.id ? libraries.find((lib) => lib.id === form.id) ?? null : null
  const busy = loading || phase === 'importing' || phase === 'downloading'
  const entryThumb = (url?: string) => (url ? thumbs[url] : undefined)
  const shouldCloseOnFormDismiss = !feed && (!libraryId || initialMode !== 'browse')
  const backStateRef = useRef({ busy, hasForm: Boolean(form), shouldCloseOnFormDismiss, canGoBack: history.length > 0, goBack })
  backStateRef.current = { busy, hasForm: Boolean(form), shouldCloseOnFormDismiss, canGoBack: history.length > 0, goBack }

  useEffect(() => {
    if (!open) return
    return registerMobileBackHandler(() => {
      const state = backStateRef.current
      if (state.busy) return true
      if (state.hasForm) {
        setForm(null)
        return !state.shouldCloseOnFormDismiss
      }
      if (state.canGoBack) {
        state.goBack()
        return true
      }
      return false
    }, 40)
  }, [open])

  const sheetTitle = form ? (form.id ? '编辑 OPDS 书库' : '添加 OPDS 书库') : (library?.name || 'OPDS 书库')

  return (
    <MobileBottomSheet open={open} title={sheetTitle} tall onClose={() => { if (!busy) onClose() }}>
      <div className="m-opds-sheet">
        <div className="m-opds-toolbar">
          <div className="m-opds-library-select">
            <MobileSelect
              title="选择 OPDS 书库"
              placeholder="暂无书库"
              value={libraryId ?? ''}
              disabled={busy || libraries.length === 0}
              options={libraries.map((lib) => ({ value: lib.id, label: lib.name }))}
              onChange={(val) => setLibraryId(val || null)}
            />
          </div>
          <button type="button" className="m-btn m-btn-secondary" onClick={() => setForm({ ...EMPTY_FORM })}><Plus size={14} aria-hidden="true" /> 添加</button>
          {library && (
            <>
              <button type="button" className="m-btn m-btn-secondary" aria-label="编辑书库" onClick={() => setForm({ id: library.id, name: library.name, catalogUrl: library.catalogUrl, username: '', password: '', xApiKey: '', apiKey: '', clearAuth: false })}><Pencil size={14} aria-hidden="true" /></button>
              <button type="button" className="m-btn m-btn-secondary" aria-label="删除书库" onClick={() => void deleteLibrary()}><Trash2 size={14} aria-hidden="true" /></button>
            </>
          )}
        </div>

        {form && (
          <div className="m-opds-form">
            <label className="m-field">名称<input className="m-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="m-field">OPDS 根地址<input className="m-input" type="url" placeholder="例如 https://demo.komga.org/opds/v1.2/catalog" value={form.catalogUrl} onChange={(e) => setForm({ ...form, catalogUrl: e.target.value })} /></label>
            <label className="m-field">用户名（Basic）<input className="m-input" autoComplete="off" value={form.username} placeholder={editingLibrary?.configuredAuthKeys.includes('username') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, username: e.target.value, clearAuth: false })} /></label>
            <label className="m-field">密码（Basic）<input className="m-input" type="password" autoComplete="off" value={form.password} placeholder={editingLibrary?.configuredAuthKeys.includes('password') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, password: e.target.value, clearAuth: false })} /></label>
            <label className="m-field">X-API-Key<input className="m-input" type="password" autoComplete="off" value={form.xApiKey} placeholder={editingLibrary?.configuredAuthKeys.includes('xApiKey') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, xApiKey: e.target.value, clearAuth: false })} /></label>
            <label className="m-field">Bearer Token<input className="m-input" type="password" autoComplete="off" value={form.apiKey} placeholder={editingLibrary?.configuredAuthKeys.includes('apiKey') ? '已保存（留空保持不变）' : ''} onChange={(e) => setForm({ ...form, apiKey: e.target.value, clearAuth: false })} /></label>
            <div className="m-opds-form-actions">
              {editingLibrary && editingLibrary.configuredAuthKeys.length > 0 && (
                <button type="button" className="m-btn m-btn-secondary" onClick={() => setForm({ ...form, clearAuth: true })}>清空凭据{form.clearAuth ? '（保存后生效）' : ''}</button>
              )}
              {editingLibrary && editingLibrary.configuredAuthKeys.length > 0 && <span className="m-link-cap is-native"><Check size={12} aria-hidden="true" /><span>已保存 {editingLibrary.configuredAuthKeys.length} 项</span></span>}
              <button type="button" className="m-btn m-btn-secondary" onClick={() => { setForm(null); if (shouldCloseOnFormDismiss) onClose() }}>取消</button>
              <button type="button" className="m-btn m-btn-primary" disabled={!form.name.trim() || !form.catalogUrl.trim()} onClick={() => void saveForm()}>保存书库</button>
            </div>
          </div>
        )}

        {(loading || phase === 'importing' || (phase === 'downloading' && !progress)) && (
          <div className="m-comic-loading-bar" role="progressbar" aria-label="加载中" />
        )}

        {errorMsg && (
          <div className="m-comic-error m-opds-error-row" role="alert">
            <span>{errorMsg}</span>
            {!loading && libraryId && (
              <button type="button" className="m-btn m-btn-secondary m-btn-sm" onClick={() => void browse(feed?.url)}>重试</button>
            )}
          </div>
        )}

        {libraries.length === 0 && !form && (
          <p className="m-comic-sheet-note">添加一个 OPDS 1.2 书库（Komga、Kavita、LANraragi、Suwayomi 等）即可在此浏览并加入书架。</p>
        )}

        {feed && (
          <>
            <div className="m-opds-nav">
              <button type="button" className="m-icon-btn" disabled={busy || history.length === 0} onClick={goBack} aria-label="返回"><ChevronLeft size={16} /></button>
              <button type="button" className="m-icon-btn" disabled={busy || !library} onClick={() => { setHistory([]); void browse(undefined) }} aria-label="根目录"><Home size={15} /></button>
              <button type="button" className="m-icon-btn" disabled={busy} onClick={() => void browse(feed.url)} aria-label="刷新"><RefreshCw size={15} className={loading ? 'm-comic-spin' : ''} /></button>
              <span className="m-opds-nav-title">{feed.title}</span>
            </div>

            {feed.searchTemplate && (
              <form className="m-opds-search" onSubmit={(e) => { e.preventDefault(); runSearch() }}>
                <Search size={14} aria-hidden="true" />
                <input className="m-input" aria-label="搜索书库" placeholder="搜索" value={search} onChange={(e) => setSearch(e.target.value)} />
                {search && <button type="button" className="m-icon-btn" aria-label="清空搜索" onClick={() => { setSearch(''); setHistory([]); void browse(undefined) }}><X size={13} /></button>}
              </form>
            )}

            {feed.canImportFeed && (
              <>
                <div className="m-opds-import">
                  <div className="m-opds-import-cover">{entryThumb(feed.coverUrl) ? <img src={entryThumb(feed.coverUrl)} alt="" /> : <BookOpen size={18} aria-hidden="true" />}</div>
                  <div className="m-opds-import-meta">
                    <strong>{feed.title}</strong>
                    <span>共 {feed.importableChapterCount} 话 · {feed.importablePageCount} 页</span>
                    {phase === 'importing' && <span className="m-opds-status">正在加入书架…</span>}
                    {phase === 'downloading' && progress && <span className="m-opds-status">离线下载中 {progress.completedPages} / {progress.totalPages} 页…</span>}
                    {phase === 'done' && <span className="m-opds-status">{imported ? '已加入书架' : '已完成'}</span>}
                  </div>
                  <div className="m-opds-import-actions">
                    {phase === 'downloading' ? (
                      <button type="button" className="m-btn m-btn-secondary" onClick={() => imported && void window.api.cancelComicDownload(imported.doc.id)}>取消下载</button>
                    ) : phase === 'done' && imported ? (
                      <>
                        {onManageCache && (
                          <button type="button" className="m-btn m-btn-secondary" onClick={() => onManageCache(imported.doc)}>按话缓存</button>
                        )}
                        <button type="button" className="m-btn m-btn-primary" onClick={() => onOpenDoc(imported.doc)}><BookOpen size={14} aria-hidden="true" /> 立即阅读</button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="m-btn m-btn-secondary" disabled={busy} onClick={() => void addToShelf(false)}>加入书架</button>
                        <button type="button" className="m-btn m-btn-primary" disabled={busy} onClick={() => void addToShelf(true)}>加入并离线下载</button>
                      </>
                    )}
                  </div>
                </div>
                {feed.isMixedBookFeed && (
                  <p className="m-opds-mixed-hint">跨系列汇总目录：建议先进入「All series」选定单部作品，再加入书架。</p>
                )}
              </>
            )}

            <div className={`m-opds-body ${feed.canImportFeed ? 'is-list' : 'is-grid'}${loading ? ' is-loading' : ''}`}>
              {feed.entries.length === 0 && <p className="m-comic-sheet-note">此目录没有条目。</p>}
              {feed.entries.map((entry) =>
                entry.kind === 'navigation' ? (
                  <button key={entry.id} type="button" className="m-opds-entry" disabled={busy || !entry.href} onClick={() => entry.href && navigate(entry.href)}>
                    <span className="m-opds-entry-art">{entryThumb(entry.thumbnailUrl) ? <img src={entryThumb(entry.thumbnailUrl)} alt="" /> : <Library size={18} aria-hidden="true" />}</span>
                    <span className="m-opds-entry-title">{entry.title}</span>
                  </button>
                ) : (
                  <div key={entry.id} className="m-opds-entry is-book">
                    <span className="m-opds-entry-art">{entryThumb(entry.thumbnailUrl) ? <img src={entryThumb(entry.thumbnailUrl)} alt="" /> : <BookOpen size={16} aria-hidden="true" />}</span>
                    <span className="m-opds-entry-title">{entry.title}</span>
                    {entry.pageCount ? <span className="m-link-cap">{entry.pageCount} 页</span> : null}
                  </div>
                )
              )}
            </div>

            {(feed.prevUrl || feed.nextUrl) && (
              <div className="m-opds-pager">
                <button type="button" className="m-btn m-btn-secondary" disabled={busy || !feed.prevUrl} onClick={() => feed.prevUrl && void browse(feed.prevUrl)}><ChevronLeft size={14} aria-hidden="true" /> 上一页</button>
                <button type="button" className="m-btn m-btn-secondary" disabled={busy || !feed.nextUrl} onClick={() => feed.nextUrl && void browse(feed.nextUrl)}>下一页 <ChevronRight size={14} aria-hidden="true" /></button>
              </div>
            )}
          </>
        )}
      </div>
    </MobileBottomSheet>
  )
}
