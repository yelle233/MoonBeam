import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  Compass,
  Download,
  FileJson,
  FolderOpen,
  Globe,
  Layers,
  Library,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  User,
  X
} from 'lucide-react'
import { ComicSourceManagerModal, type SourceManagerAddKind } from './ComicSourceManagerModal'
import { ComicOpdsInlinePanel } from './ComicOpdsInlinePanel'
import { ComicSuwayomiPanel } from './ComicSuwayomiPanel'
import { SUWAYOMI_SOURCE_ID, getSuwayomiServerAuthScopeId } from '../../../shared/comics/suwayomiClient'
import { mergeThumbnailCache, runThumbnailQueue, type ThumbnailTask } from '../../../shared/comics/thumbnailQueue'
import type {
  ComicCacheProgressEvent,
  ComicDiscoveryItem,
  ComicDiscoveryPage,
  ComicImportUrlResult,
  ComicSeriesPreview,
  ComicSourceSummary,
  CustomComicSourceRecord,
  DocumentRecord,
  OpdsLibraryRecord,
  SuwayomiServerRecord
} from '../../../shared/types'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'
import { SelectMenu } from './SelectMenu'

export interface DiscoverFocusTarget {
  targetId: string
  editOpdsLibraryId?: string
  nonce: number
}

export interface ComicDiscoverViewProps {
  active?: boolean
  externalOpdsLibraries?: OpdsLibraryRecord[]
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onOpenDoc: (doc: DocumentRecord) => void
  onManageCache?: (doc: DocumentRecord) => void
  onNotice?: (message: string) => void
  focusTarget?: DiscoverFocusTarget | null
  onOpdsLibrariesChanged?: (libs: OpdsLibraryRecord[]) => void
}

type ImportPhase = 'idle' | 'importing' | 'downloading' | 'done' | 'error'

const ALL_SOURCES_VALUE = '__all__'
const SKELETON_CARD_COUNT = 8
const CHAPTER_SKELETON_COUNT = 5

export function ComicDiscoverView({
  active = true,
  externalOpdsLibraries,
  onImported,
  onOpenDoc,
  onManageCache,
  onNotice,
  focusTarget,
  onOpdsLibrariesChanged
}: ComicDiscoverViewProps) {
  const [sources, setSources] = useState<ComicSourceSummary[]>([])
  const [customSources, setCustomSources] = useState<CustomComicSourceRecord[]>([])
  const [selectedSourceId, setSelectedSourceId] = useState<string>(ALL_SOURCES_VALUE)
  const [activeTabId, setActiveTabId] = useState<string>('')
  const [queryDraft, setQueryDraft] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState<ComicDiscoveryPage[]>([])
  const [sourceErrors, setSourceErrors] = useState<Array<{ sourceId: string; sourceName: string; message: string }>>([])
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const thumbsRef = useRef(thumbs)
  thumbsRef.current = thumbs
  const previewSeqRef = useRef(0)

  const [previewItem, setPreviewItem] = useState<ComicDiscoveryItem | null>(null)
  const [previewData, setPreviewData] = useState<ComicSeriesPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [importPhase, setImportPhase] = useState<ImportPhase>('idle')
  const [importTarget, setImportTarget] = useState<'shelf' | 'download' | null>(null)
  const [importedResult, setImportedResult] = useState<ComicImportUrlResult | null>(null)
  const [cacheProgress, setCacheProgress] = useState<ComicCacheProgressEvent | null>(null)

  const [managerOpen, setManagerOpen] = useState(false)
  const [managerInitialTab, setManagerInitialTab] = useState<'list' | 'add'>('list')
  const [managerAddKind, setManagerAddKind] = useState<SourceManagerAddKind>('suwayomi')
  const [suwayomiServers, setSuwayomiServers] = useState<SuwayomiServerRecord[]>([])
  const [opdsLibraries, setOpdsLibraries] = useState<OpdsLibraryRecord[]>([])
  const [sourcesLoaded, setSourcesLoaded] = useState(false)

  const rootRef = useRef<HTMLDivElement>(null)
  const requestSeqRef = useRef(0)
  const opdsChangedRef = useRef(onOpdsLibrariesChanged)
  opdsChangedRef.current = onOpdsLibrariesChanged
  const lastFocusNonce = useRef<number | null>(null)
  const [managerEditOpds, setManagerEditOpds] = useState<OpdsLibraryRecord | null>(null)
  const [opdsSearchCap, setOpdsSearchCap] = useState<{ enabled: boolean; placeholder?: string }>({ enabled: false })
  const [opdsSearchQuery, setOpdsSearchQuery] = useState('')
  const [opdsSearchNonce, setOpdsSearchNonce] = useState(0)
  const [opdsRefreshNonce, setOpdsRefreshNonce] = useState(0)
  const [suwayomiSearchQuery, setSuwayomiSearchQuery] = useState('')
  const [suwayomiSearchNonce, setSuwayomiSearchNonce] = useState(0)
  const [suwayomiRefreshNonce, setSuwayomiRefreshNonce] = useState(0)
  const [previewScope, setPreviewScope] = useState<{ authScopeId: string; suwayomiServerId: string } | null>(null)

  const discoverSources = useMemo(
    () => sources.filter((s) => s.supportsSearch || (s.browseTabs && s.browseTabs.length > 0)),
    [sources]
  )

  const activeSource = useMemo(
    () =>
      selectedSourceId !== ALL_SOURCES_VALUE
        ? discoverSources.find((s) => s.id === selectedSourceId) ?? null
        : null,
    [discoverSources, selectedSourceId]
  )

  const reloadSources = useCallback(async (preferredTargetId?: string) => {
    const [allSummaries, customList, serverList, libraryList] = await Promise.all([
      window.api.listComicSources(),
      window.api.listCustomComicSources(),
      window.api.listSuwayomiServers(),
      window.api.listOpdsLibraries()
    ])
    setSources(allSummaries)
    setCustomSources(customList)
    setSuwayomiServers(serverList)
    setOpdsLibraries(libraryList)
    opdsChangedRef.current?.(libraryList)
    const preferredFound = preferredTargetId?.startsWith('suwayomi:')
      ? serverList.some((srv) => `suwayomi:${srv.id}` === preferredTargetId)
      : preferredTargetId?.startsWith('opds:')
        ? libraryList.some((lib) => `opds:${lib.id}` === preferredTargetId)
        : allSummaries.some((s) => s.id === preferredTargetId && (s.supportsSearch || (s.browseTabs?.length ?? 0) > 0))
    if (preferredTargetId && preferredFound) {
      setSelectedSourceId(preferredTargetId)
      setPage(1)
      setActiveTabId('')
    }
    return allSummaries
  }, [])

  const runBrowseOrSearch = useCallback(
    async (params: { sourceId: string; tabId: string; query: string; page: number }) => {
      const seq = ++requestSeqRef.current
      setLoading(true)
      setErrorMsg(null)
      setSourceErrors([])
      try {
        if (params.query.trim()) {
          const scope = params.sourceId === ALL_SOURCES_VALUE ? null : params.sourceId
          const res = await window.api.searchComicSources(params.query.trim(), scope, params.page)
          if (seq !== requestSeqRef.current) return
          setPages(res.pages)
          setSourceErrors(res.errors)
          setThumbs({})
          return
        }

        const browseTarget =
          params.sourceId !== ALL_SOURCES_VALUE
            ? discoverSources.find((s) => s.id === params.sourceId)
            : discoverSources.find((s) => s.browseTabs && s.browseTabs.length > 0)

        if (!browseTarget || !browseTarget.browseTabs?.length) {
          if (seq === requestSeqRef.current) setPages([])
          return
        }
        const chosenTab = browseTarget.browseTabs.some((t) => t.id === params.tabId)
          ? params.tabId
          : browseTarget.browseTabs[0].id
        if (chosenTab !== params.tabId) setActiveTabId(chosenTab)
        const pageRes = await window.api.browseComicSource(browseTarget.id, chosenTab, params.page)
        if (seq !== requestSeqRef.current) return
        setPages([pageRes])
        setThumbs({})
      } catch (err) {
        if (seq === requestSeqRef.current) setErrorMsg(stripComicIpcErrorPrefix(err))
      } finally {
        if (seq === requestSeqRef.current) setLoading(false)
      }
    },
    [discoverSources]
  )

  useEffect(() => {
    void reloadSources()
      .catch((err) => setErrorMsg(stripComicIpcErrorPrefix(err)))
      .finally(() => setSourcesLoaded(true))
  }, [reloadSources])

  useEffect(() => {
    if (!sourcesLoaded || !externalOpdsLibraries) return
    setOpdsLibraries((prev) => {
      if (
        prev.length === externalOpdsLibraries.length &&
        prev.every((item, idx) => {
          const next = externalOpdsLibraries[idx]
          return (
            item.id === next.id &&
            item.name === next.name &&
            item.catalogUrl === next.catalogUrl &&
            item.updatedAt === next.updatedAt &&
            item.configuredAuthKeys.join(',') === next.configuredAuthKeys.join(',')
          )
        })
      ) {
        return prev
      }
      return externalOpdsLibraries
    })
  }, [externalOpdsLibraries, sourcesLoaded])

  useEffect(() => {
    if (sourcesLoaded) {
      const fallbackTarget = suwayomiServers[0]
        ? `suwayomi:${suwayomiServers[0].id}`
        : opdsLibraries[0]
          ? `opds:${opdsLibraries[0].id}`
          : ALL_SOURCES_VALUE
      const isSpecial = selectedSourceId.startsWith('suwayomi:') || selectedSourceId.startsWith('opds:')
      const specialExists = selectedSourceId.startsWith('suwayomi:')
        ? suwayomiServers.some((srv) => `suwayomi:${srv.id}` === selectedSourceId)
        : opdsLibraries.some((lib) => `opds:${lib.id}` === selectedSourceId)
      if (isSpecial && !specialExists) {
        setSelectedSourceId(discoverSources.length > 0 ? ALL_SOURCES_VALUE : fallbackTarget)
        return
      }
      if (!isSpecial && discoverSources.length === 0 && fallbackTarget !== ALL_SOURCES_VALUE) {
        setSelectedSourceId(fallbackTarget)
        return
      }
    }
    if (selectedSourceId.startsWith('opds:') || selectedSourceId.startsWith('suwayomi:')) return
    if (discoverSources.length === 0) {
      requestSeqRef.current++
      setPages([])
      setSourceErrors([])
      setErrorMsg(null)
      setThumbs({})
      setLoading(false)
      setPage(1)
      setActiveTabId('')
      setSelectedSourceId(ALL_SOURCES_VALUE)
      return
    }
    if (selectedSourceId !== ALL_SOURCES_VALUE && !discoverSources.some((s) => s.id === selectedSourceId)) {
      setSelectedSourceId(ALL_SOURCES_VALUE)
      return
    }
    void runBrowseOrSearch({
      sourceId: selectedSourceId,
      tabId: activeTabId,
      query: activeQuery,
      page
    })
  }, [discoverSources, selectedSourceId, activeTabId, activeQuery, page, runBrowseOrSearch, opdsLibraries, suwayomiServers, sourcesLoaded])

  useEffect(() => {
    if (!focusTarget || focusTarget.nonce === lastFocusNonce.current) return
    const editLib = focusTarget.editOpdsLibraryId
      ? opdsLibraries.find((lib) => lib.id === focusTarget.editOpdsLibraryId)
      : undefined
    if (focusTarget.editOpdsLibraryId && !editLib) return
    lastFocusNonce.current = focusTarget.nonce
    setSelectedSourceId(focusTarget.targetId)
    setPage(1)
    setActiveTabId('')
    if (editLib) {
      setManagerEditOpds(editLib)
      setManagerInitialTab('add')
      setManagerAddKind('opds')
      setManagerOpen(true)
    }
  }, [focusTarget, opdsLibraries])

  const allItems = useMemo(() => pages.flatMap((p) => p.items), [pages])
  const hasNextPage = useMemo(() => pages.some((p) => p.hasNextPage), [pages])

  useEffect(() => {
    const keys = new Set<string>()
    const tasks = new Map<string, ThumbnailTask>()
    for (const item of allItems) {
      const coverUrl = item.coverUrl
      if (!coverUrl) continue
      const key = `${item.sourceId}\0${coverUrl}`
      keys.add(key)
      if (!thumbsRef.current[key] && !tasks.has(key)) tasks.set(key, { key, load: () => window.api.fetchComicSourceThumbnail(item.sourceId, coverUrl) })
    }
    return runThumbnailQueue([...tasks.values()], (batch) => setThumbs((prev) => mergeThumbnailCache(prev, batch, 120, keys)))
  }, [allItems]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!previewItem || !previewData?.coverUrl) return
    const key = `${previewItem.sourceId}\0${previewData.coverUrl}`
    if (thumbs[key]) return
    let cancelled = false
    void (previewScope
      ? window.api.fetchSuwayomiThumbnail(previewScope.suwayomiServerId, previewData.coverUrl)
      : window.api.fetchComicSourceThumbnail(previewItem.sourceId, previewData.coverUrl))
      .then((dataUrl) => {
        if (!cancelled && dataUrl) {
          setThumbs((prev) => ({ ...prev, [key]: dataUrl }))
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [previewData?.coverUrl, previewItem, previewScope, thumbs])

  const closePreview = (): void => {
    previewSeqRef.current += 1
    setPreviewItem(null)
  }
  const openPreview = async (item: ComicDiscoveryItem, scope?: { authScopeId: string; suwayomiServerId: string }) => {
    const seq = ++previewSeqRef.current
    setPreviewScope(scope ?? null)
    setPreviewItem(item)
    setPreviewData(null)
    setPreviewError(null)
    setImportPhase('idle')
    setImportedResult(null)
    setCacheProgress(null)
    setPreviewLoading(true)
    try {
      const preview = await window.api.previewComicSeries(item.url, scope ? SUWAYOMI_SOURCE_ID : item.sourceId, scope ? { authScopeId: scope.authScopeId } : undefined)
      if (seq !== previewSeqRef.current) return
      setPreviewData(preview)
    } catch (err) {
      if (seq === previewSeqRef.current) setPreviewError(stripComicIpcErrorPrefix(err))
    } finally {
      if (seq === previewSeqRef.current) setPreviewLoading(false)
    }
  }

  const handleImportSeries = async (download: boolean) => {
    if (!previewItem) return
    setImportPhase('importing')
    setImportTarget(download ? 'download' : 'shelf')
    setPreviewError(null)
    try {
      const seriesCoverUrl = previewData?.coverUrl || previewItem.coverUrl
      const seriesThumb =
        (previewData?.coverUrl ? thumbs[`${previewItem.sourceId}\0${previewData.coverUrl}`] : undefined) ??
        previewThumb
      const result = await window.api.importComicUrl(previewItem.url, previewScope ? SUWAYOMI_SOURCE_ID : previewItem.sourceId, {
        ...(seriesCoverUrl ? { coverUrl: seriesCoverUrl } : {}),
        ...(seriesThumb ? { coverDataUrl: seriesThumb } : {}),
        ...(previewScope ? { authScopeId: previewScope.authScopeId, suwayomiServerId: previewScope.suwayomiServerId } : {})
      })
      setImportedResult(result)
      await onImported(result)
      if (!download) {
        setImportPhase('done')
        return
      }
      setImportPhase('downloading')
      const unsub = window.api.onComicCacheProgress((ev) => {
        if (ev.docId === result.doc.id) setCacheProgress(ev)
      })
      try {
        await window.api.downloadComicChapters(result.doc.id)
        setImportPhase('done')
      } finally {
        unsub()
      }
    } catch (err) {
      setImportPhase('error')
      setPreviewError(stripComicIpcErrorPrefix(err))
    } finally {
      setImportTarget(null)
    }
  }

  const hasDiscoverSources = discoverSources.length > 0
  const nonCustomDiscoverSources = useMemo(() => discoverSources.filter((s) => !s.customKind), [discoverSources])
  const isOpdsTarget = selectedSourceId.startsWith('opds:')
  const isSuwayomiTarget = selectedSourceId.startsWith('suwayomi:')
  const activeSuwayomi = useMemo(
    () => (isSuwayomiTarget ? suwayomiServers.find((srv) => `suwayomi:${srv.id}` === selectedSourceId) ?? null : null),
    [isSuwayomiTarget, suwayomiServers, selectedSourceId]
  )
  const activeOpdsLibrary = useMemo(
    () => (isOpdsTarget ? opdsLibraries.find((lib) => `opds:${lib.id}` === selectedSourceId) ?? null : null),
    [isOpdsTarget, opdsLibraries, selectedSourceId]
  )
  const sourceOptions = useMemo(() => {
    const options = [
      ...(hasDiscoverSources ? [{ value: ALL_SOURCES_VALUE, label: '全部自定义源' }] : []),
      ...suwayomiServers.map((srv) => ({ value: `suwayomi:${srv.id}`, label: `${srv.name} · Suwayomi` })),
      ...opdsLibraries.map((lib) => ({ value: `opds:${lib.id}`, label: `${lib.name} · OPDS` })),
      ...discoverSources.map((s) => ({ value: s.id, label: s.name }))
    ]
    if (options.length > 0) return options
    const configured = suwayomiServers.length + customSources.length + nonCustomDiscoverSources.length
    return [{ value: ALL_SOURCES_VALUE, label: configured === 0 ? '未配置漫画源' : '暂无已启用的漫画源' }]
  }, [discoverSources, hasDiscoverSources, opdsLibraries, suwayomiServers, customSources.length, nonCustomDiscoverSources])
  const hasAnyBrowsableTarget = hasDiscoverSources || opdsLibraries.length > 0 || suwayomiServers.length > 0
  const searchDisabled = isSuwayomiTarget ? false : isOpdsTarget ? !opdsSearchCap.enabled : !hasDiscoverSources

  const totalSourceCount = suwayomiServers.length + opdsLibraries.length + customSources.length + nonCustomDiscoverSources.length

  const openManager = (tab: 'list' | 'add', kind: SourceManagerAddKind = 'suwayomi'): void => {
    setManagerEditOpds(null)
    setManagerInitialTab(tab)
    setManagerAddKind(kind)
    setManagerOpen(true)
  }
  const browseSource = isOpdsTarget || isSuwayomiTarget ? null : activeSource ?? discoverSources.find((s) => s.browseTabs && s.browseTabs.length > 0) ?? null
  const previewThumb = previewItem
    ? (previewData?.coverUrl ? thumbs[`${previewItem.sourceId}\0${previewData.coverUrl}`] : undefined) ??
      (previewItem.coverUrl ? thumbs[`${previewItem.sourceId}\0${previewItem.coverUrl}`] : undefined)
    : undefined
  const previewAuthor = previewData?.author || previewItem?.author

  const changePage = (nextPage: number) => {
    setPage(Math.max(1, nextPage))
    rootRef.current?.closest('.bookshelf-content')?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return (
    <div className="comic-discover-root" ref={rootRef}>
      <div className="comic-discover-toolbar">
        <SelectMenu
          variant="form"
          className="comic-discover-source-select"
          label="选择漫画源"
          title="选择漫画图源"
          value={selectedSourceId}
          disabled={loading || !hasAnyBrowsableTarget}
          options={sourceOptions}
          onChange={(next) => {
            setSelectedSourceId(next || ALL_SOURCES_VALUE)
            setPage(1)
            setQueryDraft('')
            setActiveQuery('')
            setSuwayomiSearchQuery('')
            setSuwayomiSearchNonce((n) => n + 1)
            setOpdsSearchQuery('')
            const target = discoverSources.find((s) => s.id === next)
            setActiveTabId(target?.browseTabs?.[0]?.id ?? '')
          }}
        />
        <form
          className="comic-discover-search"
          onSubmit={(e) => {
            e.preventDefault()
            if (isSuwayomiTarget) {
              setSuwayomiSearchQuery(queryDraft.trim())
              setSuwayomiSearchNonce((n) => n + 1)
              return
            }
            if (isOpdsTarget) {
              if (!opdsSearchCap.enabled) return
              setOpdsSearchQuery(queryDraft.trim())
              setOpdsSearchNonce((n) => n + 1)
              return
            }
            if (!hasDiscoverSources) return
            setPage(1)
            setActiveQuery(queryDraft.trim())
          }}
        >
          <Search size={15} className="comic-discover-search-icon" aria-hidden="true" />
          <input
            className="form-input"
            aria-label="搜索外部图源漫画"
            placeholder={
              isSuwayomiTarget && activeSuwayomi
                ? `在 ${activeSuwayomi.name} 中搜索漫画…`
                : isOpdsTarget && opdsSearchCap.placeholder
                  ? opdsSearchCap.placeholder
                  : '搜索漫画…'
            }
            disabled={searchDisabled}
            value={queryDraft}
            onChange={(e) => setQueryDraft(e.target.value)}
          />
          {queryDraft && (
            <button
              type="button"
              className="icon-btn"
              aria-label="清空搜索"
              onClick={() => {
                setQueryDraft('')
                setActiveQuery('')
                setPage(1)
                setSuwayomiSearchQuery('')
                setSuwayomiSearchNonce((n) => n + 1)
                setOpdsSearchQuery('')
                setOpdsSearchNonce((n) => n + 1)
              }}
            >
              <X size={13} />
            </button>
          )}
          <button type="submit" className="btn-primary btn-sm" disabled={(loading && !isOpdsTarget) || searchDisabled}>
            {loading && Boolean(activeQuery) && <Loader2 size={13} className="comic-spin" aria-hidden="true" />}
            搜索
          </button>
        </form>
        <div className="comic-discover-quick-actions">
          {(isOpdsTarget || isSuwayomiTarget) && (
            <button
              type="button"
              className="comic-discover-icon-btn"
              aria-label="刷新"
              title="刷新"
              onClick={() => (isSuwayomiTarget ? setSuwayomiRefreshNonce((n) => n + 1) : setOpdsRefreshNonce((n) => n + 1))}
            >
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="btn-secondary btn-sm comic-discover-manage-btn"
            onClick={() => openManager('list')}
          >
            <Settings2 size={14} aria-hidden="true" />
            <span>图源</span>
            <span className="comic-discover-count-pill">{totalSourceCount}</span>
          </button>
        </div>
      </div>

      {isSuwayomiTarget && activeSuwayomi ? (
        <ComicSuwayomiPanel
          server={activeSuwayomi}
          searchQuery={suwayomiSearchQuery}
          searchNonce={suwayomiSearchNonce}
          refreshNonce={suwayomiRefreshNonce}
          onSelectItem={(item, coverDataUrl) => {
            if (coverDataUrl && item.coverUrl) {
              const key = `${item.sourceId}\0${item.coverUrl}`
              setThumbs((prev) => ({ ...prev, [key]: coverDataUrl }))
            }
            void openPreview(item, { authScopeId: getSuwayomiServerAuthScopeId(activeSuwayomi.id), suwayomiServerId: activeSuwayomi.id })
          }}
        />
      ) : isOpdsTarget && activeOpdsLibrary ? (
        <ComicOpdsInlinePanel
          library={activeOpdsLibrary}
          searchQuery={opdsSearchQuery}
          searchNonce={opdsSearchNonce}
          refreshNonce={opdsRefreshNonce}
          onSearchCapabilityChange={setOpdsSearchCap}
          onImported={(result, openAfter) => {
            void onImported(result)
            if (openAfter) onOpenDoc(result.doc)
          }}
          onNotice={onNotice}
        />
      ) : (
        <>
      {!activeQuery && browseSource?.browseTabs && browseSource.browseTabs.length > 0 && (
        <div className="comic-discover-tabs">
          <div className="comic-discover-tab-pills">
            {browseSource.browseTabs.map((tab) => {
              const isCurrent = (activeTabId || browseSource.browseTabs![0].id) === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`comic-discover-tab${isCurrent ? ' is-active' : ''}`}
                  disabled={loading}
                  onClick={() => {
                    setActiveTabId(tab.id)
                    setPage(1)
                  }}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="刷新"
            title="刷新"
            disabled={loading}
            onClick={() =>
              void runBrowseOrSearch({
                sourceId: selectedSourceId,
                tabId: activeTabId,
                query: activeQuery,
                page
              })
            }
          >
            <RefreshCw size={14} className={loading ? 'comic-spin' : ''} />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="comic-error-banner is-error opds-error-row" role="alert">
          <p className="comic-error-banner-msg">{errorMsg}</p>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() =>
              void runBrowseOrSearch({
                sourceId: selectedSourceId,
                tabId: activeTabId,
                query: activeQuery,
                page
              })
            }
          >
            重试
          </button>
        </div>
      )}

      {sourceErrors.length > 0 && (
        <div className="comic-discover-partial-errors">
          {sourceErrors.map((err) => (
            <span key={err.sourceId} className="comic-discover-partial-pill" title={err.message}>
              {err.sourceName} · {err.message}
            </span>
          ))}
        </div>
      )}

      {loading && <div className="comic-loading-bar" role="progressbar" aria-label="加载中" />}

      {!sourcesLoaded ? null : !hasAnyBrowsableTarget ? (
        <div className="comic-discover-empty">
          <Compass size={28} strokeWidth={1.4} />
          <strong className="comic-discover-empty-title">
            {totalSourceCount === 0 ? '未配置漫画源' : '暂无已启用的漫画源'}
          </strong>
          <span className="comic-discover-empty-desc">
            {totalSourceCount === 0
              ? '添加 Suwayomi 服务器、OPDS 书库或自定义 JSON / JS 图源'
              : '已添加的图源当前已停用或不支持在线浏览'}
          </span>
          <div className="comic-discover-empty-actions">
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() => openManager(totalSourceCount === 0 ? 'add' : 'list')}
            >
              {totalSourceCount === 0 ? (
                <>
                  <Plus size={14} aria-hidden="true" /> 添加漫画源
                </>
              ) : (
                '管理图源'
              )}
            </button>
          </div>
        </div>
      ) : loading && allItems.length === 0 ? (
        <div className="comic-discover-grid" aria-busy="true" aria-label="加载漫画">
          {Array.from({ length: SKELETON_CARD_COUNT }, (_, idx) => (
            <div key={idx} className="comic-discover-skeleton-card" aria-hidden="true">
              <div className="comic-discover-skeleton-cover" />
              <div className="comic-discover-skeleton-line" />
            </div>
          ))}
        </div>
      ) : allItems.length === 0 ? (
        <div className="comic-discover-empty">
          {activeQuery ? <Search size={26} strokeWidth={1.4} /> : <Compass size={28} strokeWidth={1.4} />}
          <span>{activeQuery ? '无搜索结果' : '暂无漫画'}</span>
          {!activeQuery && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => openManager('add')}
            >
              <Plus size={14} aria-hidden="true" /> 导入图源
            </button>
          )}
        </div>
      ) : (
        <div className={`comic-discover-grid${loading ? ' is-loading' : ''}`}>
          {allItems.map((item) => {
            const cover = item.coverUrl ? thumbs[`${item.sourceId}\0${item.coverUrl}`] : undefined
            return (
              <button
                key={`${item.sourceId}:${item.url}`}
                type="button"
                className="comic-discover-card"
                onClick={() => void openPreview(item)}
              >
                <span className="comic-discover-cover">
                  {cover ? <img src={cover} alt="" loading="lazy" /> : <BookOpen size={24} strokeWidth={1.35} />}
                  {selectedSourceId === ALL_SOURCES_VALUE && <span className="comic-discover-source-badge">{item.sourceName}</span>}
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
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={loading || page <= 1}
            onClick={() => changePage(page - 1)}
          >
            上一页
          </button>
          <span className="comic-discover-page-num">
            {loading && <Loader2 size={13} className="comic-spin" aria-hidden="true" />}
            {page}
          </span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={loading || !hasNextPage}
            onClick={() => changePage(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
        </>
      )}

      {active && previewItem && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && importPhase !== 'importing' && importPhase !== 'downloading') {
              closePreview()
            }
          }}
        >
          <div className="modal-panel comic-modal-panel comic-discover-preview-panel" role="dialog" aria-modal="true">
            <div className="modal-header">
              <div className="comic-modal-title-row">
                <Globe size={16} aria-hidden="true" />
                <h2 className="comic-modal-title">{previewData?.title || previewItem.title}</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭"
                disabled={importPhase === 'importing' || importPhase === 'downloading'}
                onClick={() => closePreview()}
              >
                <X size={16} />
              </button>
            </div>
            <div className="comic-discover-preview-body">
              {(previewLoading || importPhase === 'importing' || (importPhase === 'downloading' && !cacheProgress)) && (
                <div className="comic-loading-bar" role="progressbar" aria-label="加载中" />
              )}
              <div className="comic-discover-preview-head">
                <div className="comic-discover-preview-cover">
                  {previewThumb ? <img src={previewThumb} alt="" /> : <BookOpen size={24} />}
                </div>
                <div className="comic-discover-preview-meta">
                  <div className="comic-discover-meta-pills">
                    <span className="comic-cap is-native">
                      <Globe size={12} aria-hidden="true" />
                      <span>{previewItem.sourceName}</span>
                    </span>
                    {previewData && (
                      <span className="comic-cap">
                        <Layers size={12} aria-hidden="true" />
                        <span>{previewData.chapterCount} 话</span>
                      </span>
                    )}
                    {previewAuthor && (
                      <span className="comic-cap">
                        <User size={12} aria-hidden="true" />
                        <span>{previewAuthor}</span>
                      </span>
                    )}
                    {previewLoading && !previewData && (
                      <span className="comic-discover-desc-skeleton is-pill" aria-hidden="true" />
                    )}
                  </div>
                  {previewLoading && !previewData ? (
                    <>
                      <span className="comic-discover-desc-skeleton is-wide" aria-hidden="true" />
                      <span className="comic-discover-desc-skeleton is-short" aria-hidden="true" />
                    </>
                  ) : previewData?.description ? (
                    <p className="comic-discover-preview-desc">{previewData.description}</p>
                  ) : null}
                </div>
              </div>

              {previewError && (
                <div className="comic-error-banner is-error" role="alert">
                  <p className="comic-error-banner-msg">{previewError}</p>
                </div>
              )}

              {importPhase === 'importing' && (
                <div className="comic-import-status-bar" role="status">
                  <div className="comic-import-status-row">
                    <Loader2 size={14} className="comic-spin" aria-hidden="true" />
                    <span>{importTarget === 'download' ? '正在准备下载…' : '正在加入书架…'}</span>
                  </div>
                  <div className="comic-loading-bar" />
                </div>
              )}

              {importPhase === 'downloading' && cacheProgress && (
                <div className="comic-cache-progress-card">
                  <div className="comic-cache-progress-head">
                    <Download size={13} aria-hidden="true" />
                    <progress
                      className="comic-discover-progress"
                      value={cacheProgress.completedPages}
                      max={Math.max(1, cacheProgress.totalPages)}
                    />
                    <span className="comic-cache-progress-count">
                      {cacheProgress.completedPages}/{cacheProgress.totalPages}
                    </span>
                  </div>
                </div>
              )}

              {previewLoading ? (
                <div className="comic-chapter-list" aria-busy="true">
                  {Array.from({ length: CHAPTER_SKELETON_COUNT }, (_, idx) => (
                    <div key={idx} className="comic-chapter-row">
                      <span className="comic-discover-chapter-skeleton" />
                    </div>
                  ))}
                </div>
              ) : previewData ? (
                <ul className="comic-chapter-list">
                  {previewData.chapters.map((ch) => (
                    <li key={ch.id} className="comic-chapter-row">
                      <span className="comic-chapter-title">{ch.title}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="modal-footer">
              {importPhase === 'downloading' && importedResult ? (
                <button type="button" className="btn-secondary btn-sm" onClick={() => void window.api.cancelComicDownload(importedResult.doc.id)}>
                  取消下载
                </button>
              ) : importPhase === 'done' && importedResult ? (
                <>
                  {onManageCache && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => {
                        const doc = importedResult.doc
                        closePreview()
                        onManageCache(doc)
                      }}
                    >
                      按话缓存
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    onClick={() => {
                      const doc = importedResult.doc
                      closePreview()
                      onOpenDoc(doc)
                    }}
                  >
                    <BookOpen size={13} aria-hidden="true" /> 立即阅读
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={previewLoading || importPhase === 'importing' || !previewData}
                    onClick={() => void handleImportSeries(false)}
                  >
                    {importPhase === 'importing' && importTarget === 'shelf' ? (
                      <Loader2 size={14} className="comic-spin" aria-hidden="true" />
                    ) : (
                      <Plus size={14} aria-hidden="true" />
                    )}
                    {importPhase === 'importing' && importTarget === 'shelf' ? '加入中…' : '加入书架'}
                  </button>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={previewLoading || importPhase === 'importing' || !previewData}
                    onClick={() => void handleImportSeries(true)}
                  >
                    {importPhase === 'importing' && importTarget === 'download' ? (
                      <Loader2 size={14} className="comic-spin" aria-hidden="true" />
                    ) : (
                      <Download size={14} aria-hidden="true" />
                    )}
                    {importPhase === 'importing' && importTarget === 'download' ? '准备中…' : '离线下载'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <ComicSourceManagerModal
        open={active && managerOpen}
        onClose={() => setManagerOpen(false)}
        initialTab={managerInitialTab}
        initialAddKind={managerAddKind}
        editingOpds={managerEditOpds}
        suwayomiServers={suwayomiServers}
        opdsLibraries={opdsLibraries}
        customSources={customSources}
        nonCustomDiscoverSources={nonCustomDiscoverSources}
        onChanged={async (selectTargetId) => {
          await reloadSources(selectTargetId)
        }}
      />
    </div>
  )
}
