import { useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react'
import type { ComicDiscoveryItem, SuwayomiServerRecord, SuwayomiSourceInfo } from '../../../shared/types'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'
import { SelectMenu } from './SelectMenu'

export interface ComicSuwayomiPanelProps {
  server: SuwayomiServerRecord
  searchQuery?: string
  searchNonce?: number
  refreshNonce?: number
  onSelectItem: (item: ComicDiscoveryItem, coverDataUrl?: string) => void
}

const ALL_SUB_VALUE = '__all_sub__'
const ALL_LANG_VALUE = 'all'

export function ComicSuwayomiPanel({ server, searchQuery, searchNonce, refreshNonce, onSelectItem }: ComicSuwayomiPanelProps) {
  const [subSources, setSubSources] = useState<SuwayomiSourceInfo[]>([])
  const [subLoading, setSubLoading] = useState(true)
  const [subError, setSubError] = useState<string | null>(null)
  const [langFilter, setLangFilter] = useState(ALL_LANG_VALUE)
  const [activeSub, setActiveSub] = useState(ALL_SUB_VALUE)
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
  const requestSeq = useRef(0)
  const lastSearchNonce = useRef(searchNonce)

  const availableLangs = Array.from(new Set(subSources.map((src) => src.lang).filter(Boolean))).sort()
  const filteredSubs = langFilter === ALL_LANG_VALUE ? subSources : subSources.filter((src) => src.lang === langFilter)
  const activeInfo = subSources.find((src) => src.id === activeSub) ?? null
  const isSearching = appliedQuery.trim() !== ''
  const effectiveTab = tab === 'latest' && activeInfo?.supportsLatest === false ? 'popular' : tab

  useEffect(() => {
    let cancelled = false
    setSubSources([])
    setSubError(null)
    setSubLoading(true)
    setItems([])
    setErrors([])
    setActiveSub(ALL_SUB_VALUE)
    setLangFilter(ALL_LANG_VALUE)
    setPage(1)
    void window.api
      .listSuwayomiServerSources(server.id)
      .then((list) => {
        if (cancelled) return
        const langs = Array.from(new Set(list.map((src) => src.lang).filter(Boolean)))
        const preferred = (server.defaultLangs ?? []).find((lang) => langs.includes(lang))
        const lang = preferred ?? ALL_LANG_VALUE
        const firstInLang = (lang === ALL_LANG_VALUE ? list : list.filter((src) => src.lang === lang))[0]
        setSubSources(list)
        setLangFilter(lang)
        setActiveSub(firstInLang?.id ?? ALL_SUB_VALUE)
      })
      .catch((err) => {
        if (!cancelled) setSubError(stripComicIpcErrorPrefix(err))
      })
      .finally(() => {
        if (!cancelled) setSubLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [server.id, server.defaultLangs])

  useEffect(() => {
    if (searchNonce === lastSearchNonce.current) return
    lastSearchNonce.current = searchNonce
    setAppliedQuery(searchQuery ?? '')
    setPage(1)
    // A nonce change is the only signal that a new search was submitted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchNonce])

  useEffect(() => {
    if (subLoading) return
    const seq = ++requestSeq.current
    const query = appliedQuery.trim()
    if (activeSub === ALL_SUB_VALUE && !query) {
      setItems([])
      setHasNextPage(false)
      setErrors([])
      setError(null)
      return
    }
    if (activeSub === ALL_SUB_VALUE || !activeSub) return
    setLoading(true)
    setError(null)
    const request = query
      ? window.api.searchSuwayomiServer(server.id, query, activeSub, page)
      : window.api.browseSuwayomiServer(server.id, activeSub, effectiveTab, page)
    void request
      .then((res) => {
        if (seq !== requestSeq.current) return
        if ('pages' in res) {
          setItems(res.pages.flatMap((p) => p.items))
          setHasNextPage(res.pages.some((p) => p.hasNextPage))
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
  }, [server.id, subLoading, activeSub, effectiveTab, appliedQuery, page, refreshNonce, retryNonce])

  useEffect(() => {
    let cancelled = false
    for (const item of items) {
      if (!item.coverUrl) continue
      const key = `${server.id}\0${item.coverUrl}`
      if (thumbs[key]) continue
      void window.api
        .fetchSuwayomiThumbnail(server.id, item.coverUrl)
        .then((dataUrl) => {
          if (!cancelled && dataUrl) setThumbs((prev) => ({ ...prev, [key]: dataUrl }))
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
    // thumbs is read as a cache check only; re-running on each thumb write would refetch in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, server.id])

  const pickLang = (lang: string): void => {
    setLangFilter(lang)
    setPage(1)
    const next = lang === ALL_LANG_VALUE ? subSources : subSources.filter((src) => src.lang === lang)
    if (!next.some((src) => src.id === activeSub)) setActiveSub(next[0]?.id ?? ALL_SUB_VALUE)
  }

  const subOptions = [
    { value: ALL_SUB_VALUE, label: '全部子源' },
    ...filteredSubs.map((src) => ({ value: src.id, label: src.displayName }))
  ]

  const showTabs = !isSearching && activeSub !== ALL_SUB_VALUE
  const showLatest = activeInfo?.supportsLatest !== false

  return (
    <div className="comic-suwayomi-panel">
      <div className="comic-discover-subbar">
        <SelectMenu
          variant="form"
          className="comic-discover-source-select"
          label="选择子源"
          title="选择 Suwayomi 子源"
          value={activeSub}
          disabled={subLoading || loading}
          options={subOptions}
          onChange={(next) => {
            setActiveSub(next || ALL_SUB_VALUE)
            setPage(1)
          }}
        />
        <div className="comic-discover-lang-pills" role="group" aria-label="语言筛选">
          {[ALL_LANG_VALUE, ...availableLangs].map((lang) => (
            <button
              key={lang}
              type="button"
              className={`comic-discover-tab${langFilter === lang ? ' is-active' : ''}`}
              aria-pressed={langFilter === lang}
              disabled={loading}
              onClick={() => pickLang(lang)}
            >
              {lang === ALL_LANG_VALUE ? '全部' : lang}
            </button>
          ))}
        </div>
        {showTabs && (
          <div className="comic-discover-tab-pills" role="group" aria-label="浏览方式">
            <button type="button" className={`comic-discover-tab${effectiveTab === 'popular' ? ' is-active' : ''}`} disabled={loading} onClick={() => { setTab('popular'); setPage(1) }}>
              热门
            </button>
            {showLatest && (
              <button type="button" className={`comic-discover-tab${effectiveTab === 'latest' ? ' is-active' : ''}`} disabled={loading} onClick={() => { setTab('latest'); setPage(1) }}>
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
          {errors.map((err) => (
            <span key={err.sourceId} className="comic-discover-partial-pill" title={err.message}>
              {err.sourceName} · {err.message}
            </span>
          ))}
        </div>
      )}
      {loading && <div className="comic-loading-bar" role="progressbar" aria-label="加载中" />}

      {!subLoading && subSources.length === 0 && !subError && (
        <div className="comic-discover-empty"><span>该服务器没有可用子源</span></div>
      )}
      {!subLoading && subSources.length > 0 && activeSub === ALL_SUB_VALUE && !isSearching && (
        <div className="comic-discover-empty"><span>输入关键词搜索全部子源，或选择单个子源浏览</span></div>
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
                  <span className="comic-discover-source-badge">{item.sourceName}</span>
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
          <button type="button" className="btn-secondary btn-sm" disabled={loading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            <ChevronLeft size={13} aria-hidden="true" /> 上一页
          </button>
          <button type="button" className="btn-secondary btn-sm" disabled={loading || !hasNextPage} onClick={() => setPage((p) => p + 1)}>
            下一页 <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
