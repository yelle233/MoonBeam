import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import type { ComicDiscoveryItem, SuwayomiServerRecord, SuwayomiSourceInfo } from '../../../shared/types'
import {
  SUWAYOMI_ALL_SUB_VALUE,
  buildSuwayomiSubSourceGroups,
  interleaveDiscoveryItems,
  isSuwayomiAggregateSelector
} from '../../../shared/comics/suwayomiSourceGrouping'
import { mergeThumbnailCache, runThumbnailQueue, type ThumbnailTask } from '../../../shared/comics/thumbnailQueue'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'
import { SelectMenu } from './SelectMenu'

export interface ComicSuwayomiPanelProps {
  server: SuwayomiServerRecord
  searchQuery?: string
  searchNonce?: number
  refreshNonce?: number
  onSelectItem: (item: ComicDiscoveryItem, coverDataUrl?: string) => void
  onThumbnails?: (batch: Record<string, string>) => void
}

export function ComicSuwayomiPanel({ server, searchQuery, searchNonce, refreshNonce, onSelectItem, onThumbnails }: ComicSuwayomiPanelProps) {
  const [subSources, setSubSources] = useState<SuwayomiSourceInfo[]>([])
  const [subLoading, setSubLoading] = useState(true)
  const [subError, setSubError] = useState<string | null>(null)
  const [activeSub, setActiveSub] = useState(SUWAYOMI_ALL_SUB_VALUE)
  const [tab, setTab] = useState<'popular' | 'latest'>('popular')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<ComicDiscoveryItem[]>([])
  const [hasNextPage, setHasNextPage] = useState(false)
  const [errors, setErrors] = useState<Array<{ sourceId: string; sourceName: string; message: string }>>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [retryNonce, setRetryNonce] = useState(0)
  const [sourcesVersion, setSourcesVersion] = useState(0)
  const requestSeq = useRef(0)
  const sourcesSeqRef = useRef(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const thumbsRef = useRef(thumbs)
  thumbsRef.current = thumbs
  const activeSubRef = useRef(activeSub)
  activeSubRef.current = activeSub
  const lastSearchNonce = useRef(searchNonce)
  const lastRefreshNonce = useRef(refreshNonce)
  const serverKey = `${server.id}\0${(server.defaultLangs ?? []).join(',')}`

  const grouping = useMemo(() => buildSuwayomiSubSourceGroups(subSources, server.defaultLangs), [subSources, server.defaultLangs])
  const selectOptions = useMemo(() => grouping.groups.flatMap((group) => group.options), [grouping])
  const activeInfo = subSources.find((src) => src.id === activeSub) ?? null
  const isSearching = appliedQuery.trim() !== ''
  const showLatest = activeInfo?.supportsLatest !== false
  const effectiveTab = tab === 'latest' && !showLatest ? 'popular' : tab
  const showBadge = isSuwayomiAggregateSelector(activeSub)

  useEffect(() => {
    const seq = ++sourcesSeqRef.current
    setSubSources([])
    setSubError(null)
    setSubLoading(true)
    setItems([])
    setErrors([])
    setError(null)
    setPage(1)
    let loadedCount = 0
    void window.api
      .listSuwayomiServerSources(server.id, false)
      .then((list) => {
        if (seq !== sourcesSeqRef.current) return
        loadedCount = list.length
        setSubSources(list)
        setActiveSub(buildSuwayomiSubSourceGroups(list, server.defaultLangs).defaultValue)
        setSourcesVersion((v) => v + 1)
      })
      .catch((err) => {
        if (seq === sourcesSeqRef.current) setSubError(stripComicIpcErrorPrefix(err))
      })
      .finally(() => {
        if (seq === sourcesSeqRef.current) {
          if (loadedCount > 0) setLoading(true)
          setSubLoading(false)
        }
      })
    return () => {
      if (sourcesSeqRef.current === seq) sourcesSeqRef.current += 1
    }
    // serverKey covers server.id and the default language list; the effect re-runs only when either changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey])

  useEffect(() => {
    if (refreshNonce === lastRefreshNonce.current) return
    lastRefreshNonce.current = refreshNonce
    const seq = ++sourcesSeqRef.current
    setSubError(null)
    setLoading(true)
    void window.api
      .listSuwayomiServerSources(server.id, true)
      .then((list) => {
        if (seq !== sourcesSeqRef.current) return
        const nextGrouping = buildSuwayomiSubSourceGroups(list, server.defaultLangs)
        const keep = nextGrouping.groups.some((group) => group.options.some((option) => option.value === activeSubRef.current))
        setSubSources(list)
        if (!keep) {
          setActiveSub(nextGrouping.defaultValue)
          setPage(1)
        }
        setSourcesVersion((v) => v + 1)
        if (list.length === 0) setLoading(false)
      })
      .catch((err) => {
        if (seq !== sourcesSeqRef.current) return
        setSubError(stripComicIpcErrorPrefix(err))
        setLoading(false)
      })
    return () => {
      if (sourcesSeqRef.current === seq) sourcesSeqRef.current += 1
    }
    // Refresh keeps the current page and selection unless the selection disappeared.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce])

  useEffect(() => {
    if (searchNonce === lastSearchNonce.current) return
    lastSearchNonce.current = searchNonce
    setAppliedQuery(searchQuery ?? '')
    setPage(1)
    // A nonce change is the only signal that a new search was submitted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchNonce])

  useEffect(() => {
    if (subLoading || subSources.length === 0 || !activeSub) return
    const seq = ++requestSeq.current
    const query = appliedQuery.trim()
    setLoading(true)
    setError(null)
    const request = query
      ? window.api.searchSuwayomiServer(server.id, query, activeSub, page)
      : window.api.browseSuwayomiServer(server.id, activeSub, effectiveTab, page)
    void request
      .then((res) => {
        if (seq !== requestSeq.current) return
        if ('pages' in res) {
          setItems(interleaveDiscoveryItems(res.pages, res.pages.length > 1 ? 6 : undefined))
          setHasNextPage(Boolean(res.hasNextPage || res.pages.some((p) => p.hasNextPage)))
          setErrors(res.errors)
        } else {
          setItems(res.items)
          setHasNextPage(res.hasNextPage)
          setErrors([])
        }
      })
      .catch((err) => {
        if (seq === requestSeq.current) setError(stripComicIpcErrorPrefix(err))
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false)
      })
  }, [server.id, subLoading, subSources.length, activeSub, effectiveTab, appliedQuery, page, sourcesVersion, retryNonce])

  useEffect(() => {
    const keys = new Set<string>()
    const tasks = new Map<string, ThumbnailTask>()
    for (const item of items) {
      const coverUrl = item.coverUrl
      if (!coverUrl) continue
      const key = `${server.id}\0${coverUrl}`
      keys.add(key)
      if (!thumbsRef.current[key] && !tasks.has(key)) tasks.set(key, { key, load: () => window.api.fetchSuwayomiThumbnail(server.id, coverUrl) })
    }
    return runThumbnailQueue([...tasks.values()], (batch) => {
      setThumbs((prev) => mergeThumbnailCache(prev, batch, 120, keys))
      onThumbnails?.(batch)
    })
  }, [items, server.id, onThumbnails])

  const changePage = (nextPage: number): void => {
    setPage(Math.max(1, nextPage))
    panelRef.current?.closest('.bookshelf-content')?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const visibleErrors = errors.length > 3 ? errors.slice(0, 2) : errors

  return (
    <div className="comic-suwayomi-panel" ref={panelRef}>
      <div className="comic-discover-subbar">
        <SelectMenu
          variant="form"
          className="comic-discover-source-select"
          label="选择子源"
          title="选择 Suwayomi 子源"
          value={activeSub}
          disabled={subLoading || selectOptions.length === 0}
          options={selectOptions}
          searchable={selectOptions.length > 8}
          searchPlaceholder="搜索子源或语言…"
          onChange={(next) => {
            setActiveSub(next || SUWAYOMI_ALL_SUB_VALUE)
            setPage(1)
          }}
        />
        {!isSearching && subSources.length > 0 && (
          <div className="comic-discover-tab-pills" role="group" aria-label="浏览方式">
            <button type="button" className={`comic-discover-tab${effectiveTab === 'popular' ? ' is-active' : ''}`} disabled={subLoading} onClick={() => { setTab('popular'); setPage(1) }}>
              热门
            </button>
            {showLatest && (
              <button type="button" className={`comic-discover-tab${effectiveTab === 'latest' ? ' is-active' : ''}`} disabled={subLoading} onClick={() => { setTab('latest'); setPage(1) }}>
                最新
              </button>
            )}
          </div>
        )}
      </div>

      {subError && (
        <div className="comic-error-banner is-error" role="alert">
          <p className="comic-error-banner-msg">{subError}</p>
        </div>
      )}
      {error && (
        <div className="comic-error-banner is-error" role="alert">
          <p className="comic-error-banner-msg">{error}</p>
          <button type="button" className="btn-secondary btn-sm" onClick={() => setRetryNonce((n) => n + 1)}>重试</button>
        </div>
      )}
      {errors.length > 0 && (
        <div className="comic-discover-partial-errors">
          {visibleErrors.map((err) => (
            <span key={err.sourceId} className="comic-discover-partial-pill" title={err.message}>
              {err.sourceName} · {err.message}
            </span>
          ))}
          {errors.length > 3 && (
            <span className="comic-discover-partial-pill" title={errors.map((err) => `${err.sourceName}：${err.message}`).join('\n')}>
              +{errors.length - 2} 个子源暂不可用
            </span>
          )}
        </div>
      )}
      {loading && <div className="comic-loading-bar" role="progressbar" aria-label="加载中" />}

      {!subLoading && subSources.length === 0 && !subError && (
        <div className="comic-discover-empty"><span>该服务器没有可用子源</span></div>
      )}
      {(subLoading || loading) && items.length === 0 && !error && !subError && (
        <div className="comic-discover-grid" aria-busy="true">
          {Array.from({ length: 8 }, (_, idx) => (
            <div key={idx} className="comic-discover-skeleton-card" aria-hidden="true">
              <div className="comic-discover-skeleton-cover" />
              <div className="comic-discover-skeleton-line" />
            </div>
          ))}
        </div>
      )}
      {!subLoading && !loading && subSources.length > 0 && items.length === 0 && !error && (
        <div className="comic-discover-empty"><span>{isSearching ? '无搜索结果' : '暂无内容'}</span></div>
      )}

      {items.length > 0 && (
        <div className={`comic-discover-grid${loading ? ' is-loading' : ''}`}>
          {items.map((item) => {
            const cover = item.coverUrl ? thumbs[`${server.id}\0${item.coverUrl}`] : undefined
            return (
              <button
                key={`${item.sourceId}:${item.url}`}
                type="button"
                className="comic-discover-card"
                onClick={() => onSelectItem(item, cover)}
              >
                <span className="comic-discover-cover">
                  {cover ? <img src={cover} alt="" loading="lazy" /> : <BookOpen size={24} strokeWidth={1.35} />}
                  {showBadge && <span className="comic-discover-source-badge">{item.sourceName}</span>}
                </span>
                <span className="comic-discover-title" title={item.title}>{item.title}</span>
                {(item.author || item.subtitle) && (
                  <span className="comic-discover-sub" title={item.author || item.subtitle}>
                    {item.author || item.subtitle}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {(page > 1 || hasNextPage) && (
        <div className="comic-discover-pager">
          <button type="button" className="btn-secondary btn-sm" disabled={loading || page <= 1} onClick={() => changePage(page - 1)}>
            <ChevronLeft size={13} aria-hidden="true" /> 上一页
          </button>
          <span className="comic-discover-page-num">
            {loading && <Loader2 size={13} className="comic-spin" aria-hidden="true" />}
            {page}
          </span>
          <button type="button" className="btn-secondary btn-sm" disabled={loading || !hasNextPage} onClick={() => changePage(page + 1)}>
            下一页 <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
