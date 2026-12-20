import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronRight, Home, Library } from 'lucide-react'
import { expandOpenSearchTemplate, getOpdsLibraryAuthScopeId } from '../../shared/comics/opdsCatalog'
import type {
  ComicCacheProgressEvent,
  ComicImportUrlResult,
  OpdsCatalogEntry,
  OpdsCatalogFeed,
  OpdsLibraryRecord
} from '../../shared/types'

export interface MobileComicOpdsInlinePanelProps {
  library: OpdsLibraryRecord
  searchQuery?: string
  searchNonce?: number
  refreshNonce?: number
  onSearchCapabilityChange?: (capability: { enabled: boolean; placeholder?: string }) => void
  onImported: (result: ComicImportUrlResult, openAfter?: boolean) => void
  onNotice?: (message: string) => void
}

type ImportPhase = 'idle' | 'importing' | 'downloading' | 'done' | 'error'

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .trim()
}

export function MobileComicOpdsInlinePanel({
  library,
  searchQuery,
  searchNonce,
  refreshNonce,
  onSearchCapabilityChange,
  onImported,
  onNotice
}: MobileComicOpdsInlinePanelProps) {
  const [feed, setFeed] = useState<OpdsCatalogFeed | null>(null)
  const [currentUrl, setCurrentUrl] = useState(library.catalogUrl)
  const [stack, setStack] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [importPhase, setImportPhase] = useState<ImportPhase>('idle')
  const [importedResult, setImportedResult] = useState<ComicImportUrlResult | null>(null)
  const [progress, setProgress] = useState<ComicCacheProgressEvent | null>(null)
  const requestSeq = useRef(0)
  const capabilityRef = useRef(onSearchCapabilityChange)
  capabilityRef.current = onSearchCapabilityChange
  const lastSearchNonce = useRef(searchNonce)
  const lastRefreshNonce = useRef(refreshNonce)

  const busy = loading || importPhase === 'importing' || importPhase === 'downloading'

  const load = useCallback(
    async (url: string) => {
      const seq = ++requestSeq.current
      setLoading(true)
      setError(null)
      try {
        const next = await window.api.browseOpdsCatalog(library.id, url)
        if (seq !== requestSeq.current) return
        setFeed(next)
        capabilityRef.current?.({
          enabled: Boolean(next.searchTemplate),
          placeholder: next.searchTemplate ? `在 ${library.name} 中搜索…` : '当前目录不支持搜索'
        })
      } catch (err) {
        if (seq === requestSeq.current) setError(errorText(err))
      } finally {
        if (seq === requestSeq.current) setLoading(false)
      }
    },
    [library.id, library.name]
  )

  useEffect(() => {
    requestSeq.current++
    setFeed(null)
    setStack([])
    setCurrentUrl(library.catalogUrl)
    setThumbs({})
    setImportPhase('idle')
    setImportedResult(null)
    setProgress(null)
    void load(library.catalogUrl)
  }, [library.id, library.catalogUrl, load])

  useEffect(() => {
    if (refreshNonce === lastRefreshNonce.current) return
    lastRefreshNonce.current = refreshNonce
    void load(currentUrl)
    // Refresh re-fetches the current feed only; the navigation stack is intentionally kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce])

  useEffect(() => {
    if (searchNonce === lastSearchNonce.current) return
    lastSearchNonce.current = searchNonce
    const query = searchQuery?.trim()
    if (!query || !feed?.searchTemplate) return
    const target = expandOpenSearchTemplate(feed.searchTemplate, query)
    if (!target) return
    setStack((prev) => [...prev, currentUrl])
    setCurrentUrl(target)
    void load(target)
    // Only a new search submission (nonce change) should trigger navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchNonce])

  useEffect(() => {
    if (!feed) return
    let cancelled = false
    const urls = new Set<string>()
    if (feed.coverUrl) urls.add(feed.coverUrl)
    for (const entry of feed.entries) if (entry.thumbnailUrl) urls.add(entry.thumbnailUrl)
    for (const url of urls) {
      if (thumbs[url]) continue
      void window.api
        .fetchOpdsThumbnail(library.id, url)
        .then((dataUrl) => {
          if (!cancelled && dataUrl) setThumbs((prev) => ({ ...prev, [url]: dataUrl }))
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
    // thumbs is read as a cache check only; re-running on every thumb write would refetch in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, library.id])

  const navigate = (url: string): void => {
    setStack((prev) => [...prev, currentUrl])
    setCurrentUrl(url)
    void load(url)
  }

  const goBack = (): void => {
    const previous = stack[stack.length - 1]
    if (!previous) return
    setStack((prev) => prev.slice(0, -1))
    setCurrentUrl(previous)
    void load(previous)
  }

  const goRoot = (): void => {
    setStack([])
    setCurrentUrl(library.catalogUrl)
    void load(library.catalogUrl)
  }

  const addToShelf = async (download: boolean): Promise<void> => {
    if (!feed) return
    setImportPhase('importing')
    setError(null)
    setProgress(null)
    try {
      const result = await window.api.importComicUrl(feed.url, 'builtin:opds-pse', {
        authScopeId: getOpdsLibraryAuthScopeId(library.id),
        opdsLibraryId: library.id,
        ...(feed.coverUrl ? { coverUrl: feed.coverUrl } : {}),
        ...(feed.coverUrl && thumbs[feed.coverUrl] ? { coverDataUrl: thumbs[feed.coverUrl] } : {})
      })
      setImportedResult(result)
      onImported(result, false)
      if (!download) {
        setImportPhase('done')
        return
      }
      setImportPhase('downloading')
      const unsubscribe = window.api.onComicCacheProgress((event) => {
        if (event.docId === result.doc.id) setProgress(event)
      })
      try {
        await window.api.downloadComicChapters(result.doc.id)
        setImportPhase('done')
        onNotice?.('已离线下载')
      } finally {
        unsubscribe()
      }
    } catch (err) {
      setImportPhase('error')
      setError(errorText(err))
    }
  }

  const coverSrc = feed?.coverUrl ? thumbs[feed.coverUrl] : undefined
  const thumbOf = (url?: string): string | undefined => (url ? thumbs[url] : undefined)

  return (
    <div>
      <div className="m-opds-nav">
        <button type="button" className="m-icon-btn" aria-label="返回上一级" disabled={stack.length === 0 || busy} onClick={goBack}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <button type="button" className="m-btn m-btn-secondary m-btn-sm" disabled={stack.length === 0 || busy} onClick={goRoot}>
          <Home size={13} aria-hidden="true" /> 根目录
        </button>
        <span className="m-opds-nav-title" title={feed?.url ?? library.catalogUrl}>{feed?.title || library.name}</span>
      </div>

      {error && (
        <div className="m-comic-error m-opds-error-row" role="alert">
          <span>{error}</span>
          <button type="button" className="m-btn m-btn-secondary m-btn-sm" onClick={() => void load(currentUrl)}>重试</button>
        </div>
      )}

      {feed && feed.canImportFeed && !feed.isMixedBookFeed && (
        <div className="m-opds-import">
          <div className="m-opds-import-cover">
            {coverSrc ? <img src={coverSrc} alt="" /> : <BookOpen size={18} aria-hidden="true" />}
          </div>
          <div className="m-opds-import-meta">
            <strong>{feed.title}</strong>
            <span>共 {feed.importableChapterCount} 话 · {feed.importablePageCount} 页</span>
            {importPhase === 'importing' && <span className="m-opds-status">正在加入书架…</span>}
            {importPhase === 'downloading' && progress && (
              <span className="m-opds-status">离线下载中 {progress.completedPages} / {progress.totalPages} 页…</span>
            )}
            {importPhase === 'done' && <span className="m-opds-status">已完成</span>}
          </div>
          <div className="m-opds-import-actions">
            {importPhase === 'downloading' ? (
              <button type="button" className="m-btn m-btn-secondary" onClick={() => void window.api.cancelComicDownload(importedResult?.doc.id ?? '')}>取消下载</button>
            ) : importPhase === 'done' && importedResult ? (
              <button type="button" className="m-btn m-btn-primary" onClick={() => onImported(importedResult, true)}>
                <BookOpen size={14} aria-hidden="true" /> 立即阅读
              </button>
            ) : (
              <>
                <button type="button" className="m-btn m-btn-secondary" disabled={busy} onClick={() => void addToShelf(false)}>加入书架</button>
                <button type="button" className="m-btn m-btn-primary" disabled={busy} onClick={() => void addToShelf(true)}>加入并离线下载</button>
              </>
            )}
          </div>
        </div>
      )}

      {feed?.isMixedBookFeed && (
        <p className="m-opds-mixed-hint">当前为多部漫画混合列表，请点击下方系列进入后再加入书架。</p>
      )}

      {!feed && loading && <div className="m-comic-loading-bar" role="progressbar" aria-label="加载中" />}
      {feed && feed.entries.length === 0 && <div className="m-opds-status">此目录没有条目。</div>}

      {feed?.entries.map((entry: OpdsCatalogEntry) => {
        const art = thumbOf(entry.thumbnailUrl)
        const body = (
          <>
            <span className="m-opds-entry-art">
              {art ? <img src={art} alt="" /> : entry.kind === 'navigation' ? <Library size={18} aria-hidden="true" /> : <BookOpen size={16} aria-hidden="true" />}
            </span>
            <span className="m-opds-entry-title">{entry.title}</span>
            {entry.subtitle && <span className="m-opds-entry-sub">{entry.subtitle}</span>}
            {entry.pageCount ? <span className="m-opds-page-pill">{entry.pageCount} 页</span> : null}
          </>
        )
        return entry.href ? (
          <button
            key={entry.id}
            type="button"
            className={`m-opds-entry ${entry.kind === 'navigation' ? 'is-nav' : 'is-book'}`}
            disabled={busy}
            onClick={() => entry.href && navigate(entry.href)}
          >
            {body}
          </button>
        ) : (
          <div key={entry.id} className="m-opds-entry is-book">{body}</div>
        )
      })}

      {feed && (feed.prevUrl || feed.nextUrl) && (
        <div className="m-opds-pager">
          <button type="button" className="m-btn m-btn-secondary" disabled={busy || !feed.prevUrl} onClick={() => feed.prevUrl && navigate(feed.prevUrl)}>
            <ChevronLeft size={14} aria-hidden="true" /> 上一页
          </button>
          <button type="button" className="m-btn m-btn-secondary" disabled={busy || !feed.nextUrl} onClick={() => feed.nextUrl && navigate(feed.nextUrl)}>
            下一页 <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
