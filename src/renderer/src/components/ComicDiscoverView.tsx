import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  Code2,
  Compass,
  Download,
  FileJson,
  FolderOpen,
  Globe,
  Layers,
  Library,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  User,
  X
} from 'lucide-react'
import type {
  ComicCacheProgressEvent,
  ComicDiscoveryItem,
  ComicDiscoveryPage,
  ComicImportUrlResult,
  ComicSeriesPreview,
  ComicSourceSummary,
  CustomComicSourceRecord,
  DocumentRecord
} from '../../../shared/types'
import { SAMPLE_JSON_COMIC_SOURCE_TEMPLATE } from '../../../shared/comics/customSourceCompiler'
import { stripComicIpcErrorPrefix } from './ComicOnlineModals'
import { SelectMenu } from './SelectMenu'

export interface ComicDiscoverViewProps {
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onOpenDoc: (doc: DocumentRecord) => void
  onManageCache?: (doc: DocumentRecord) => void
  onImportComicFolder?: () => void
  onImportComicUrl?: () => void
  onBrowseOpds?: () => void
  onNotice?: (message: string) => void
}

type ImportPhase = 'idle' | 'importing' | 'downloading' | 'done' | 'error'
type ManagerTab = 'installed' | 'import'
type ImportMode = 'url' | 'code'

const ALL_SOURCES_VALUE = '__all__'
const SKELETON_CARD_COUNT = 8
const CHAPTER_SKELETON_COUNT = 5

export function ComicDiscoverView({
  onImported,
  onOpenDoc,
  onManageCache,
  onImportComicFolder,
  onImportComicUrl,
  onBrowseOpds,
  onNotice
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

  const [previewItem, setPreviewItem] = useState<ComicDiscoveryItem | null>(null)
  const [previewData, setPreviewData] = useState<ComicSeriesPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [importPhase, setImportPhase] = useState<ImportPhase>('idle')
  const [importTarget, setImportTarget] = useState<'shelf' | 'download' | null>(null)
  const [importedResult, setImportedResult] = useState<ComicImportUrlResult | null>(null)
  const [cacheProgress, setCacheProgress] = useState<ComicCacheProgressEvent | null>(null)

  const [managerOpen, setManagerOpen] = useState(false)
  const [managerTab, setManagerTab] = useState<ManagerTab>('installed')
  const [importMode, setImportMode] = useState<ImportMode>('url')
  const [subUrlDraft, setSubUrlDraft] = useState('')
  const [ruleDraft, setRuleDraft] = useState('')
  const [managerBusy, setManagerBusy] = useState(false)
  const [managerError, setManagerError] = useState<string | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  const requestSeqRef = useRef(0)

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

  const reloadSources = useCallback(async () => {
    const [allSummaries, customList] = await Promise.all([
      window.api.listComicSources(),
      window.api.listCustomComicSources()
    ])
    setSources(allSummaries)
    setCustomSources(customList)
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
    void reloadSources().catch((err) => setErrorMsg(stripComicIpcErrorPrefix(err)))
  }, [reloadSources])

  useEffect(() => {
    if (discoverSources.length === 0) return
    void runBrowseOrSearch({
      sourceId: selectedSourceId,
      tabId: activeTabId,
      query: activeQuery,
      page
    })
  }, [discoverSources, selectedSourceId, activeTabId, activeQuery, page, runBrowseOrSearch])

  const allItems = useMemo(() => pages.flatMap((p) => p.items), [pages])
  const hasNextPage = useMemo(() => pages.some((p) => p.hasNextPage), [pages])

  useEffect(() => {
    if (allItems.length === 0) return
    let cancelled = false
    for (const item of allItems) {
      if (!item.coverUrl) continue
      const key = `${item.sourceId}\0${item.coverUrl}`
      if (thumbs[key]) continue
      void window.api
        .fetchComicSourceThumbnail(item.sourceId, item.coverUrl)
        .then((dataUrl) => {
          if (!cancelled && dataUrl) {
            setThumbs((prev) => ({ ...prev, [key]: dataUrl }))
          }
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [allItems]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!previewItem || !previewData?.coverUrl) return
    const key = `${previewItem.sourceId}\0${previewData.coverUrl}`
    if (thumbs[key]) return
    let cancelled = false
    void window.api
      .fetchComicSourceThumbnail(previewItem.sourceId, previewData.coverUrl)
      .then((dataUrl) => {
        if (!cancelled && dataUrl) {
          setThumbs((prev) => ({ ...prev, [key]: dataUrl }))
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [previewData?.coverUrl, previewItem, thumbs])

  const openPreview = async (item: ComicDiscoveryItem) => {
    setPreviewItem(item)
    setPreviewData(null)
    setPreviewError(null)
    setImportPhase('idle')
    setImportedResult(null)
    setCacheProgress(null)
    setPreviewLoading(true)
    try {
      const preview = await window.api.previewComicSeries(item.url, item.sourceId)
      setPreviewData(preview)
    } catch (err) {
      setPreviewError(stripComicIpcErrorPrefix(err))
    } finally {
      setPreviewLoading(false)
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
      const result = await window.api.importComicUrl(previewItem.url, previewItem.sourceId, {
        ...(seriesCoverUrl ? { coverUrl: seriesCoverUrl } : {}),
        ...(seriesThumb ? { coverDataUrl: seriesThumb } : {})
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

  const handleImportSubscription = async () => {
    const trimmed = subUrlDraft.trim()
    if (!trimmed) return
    setManagerBusy(true)
    setManagerError(null)
    try {
      const res = await window.api.importCustomComicSourcesFromUrl(trimmed)
      await reloadSources()
      setSubUrlDraft('')
      setManagerTab('installed')
      onNotice?.(`已导入 ${res.imported.length} · 更新 ${res.updated.length}`)
    } catch (err) {
      setManagerError(stripComicIpcErrorPrefix(err))
    } finally {
      setManagerBusy(false)
    }
  }

  const handleImportJsonRule = async () => {
    const trimmed = ruleDraft.trim()
    if (!trimmed) return
    setManagerBusy(true)
    setManagerError(null)
    try {
      const res = await window.api.importCustomComicSourcesFromJson(trimmed)
      await reloadSources()
      if (res.imported.length === 0 && res.updated.length === 0 && res.skipped.length > 0) {
        setManagerError(res.skipped[0].reason)
      } else {
        setRuleDraft('')
        setManagerTab('installed')
        onNotice?.(`已保存 ${res.imported.length + res.updated.length} 个图源`)
      }
    } catch (err) {
      setManagerError(stripComicIpcErrorPrefix(err))
    } finally {
      setManagerBusy(false)
    }
  }

  const handleToggleCustom = async (src: CustomComicSourceRecord) => {
    try {
      await window.api.toggleCustomComicSource(src.id, !src.enabled)
      await reloadSources()
    } catch (err) {
      setManagerError(stripComicIpcErrorPrefix(err))
    }
  }

  const handleDeleteCustom = async (src: CustomComicSourceRecord) => {
    try {
      await window.api.deleteCustomComicSource(src.id)
      if (selectedSourceId === src.id) setSelectedSourceId(ALL_SOURCES_VALUE)
      await reloadSources()
    } catch (err) {
      setManagerError(stripComicIpcErrorPrefix(err))
    }
  }

  const sourceOptions = useMemo(
    () => [
      { value: ALL_SOURCES_VALUE, label: '全部图源' },
      ...discoverSources.map((s) => ({
        value: s.id,
        label: s.name
      }))
    ],
    [discoverSources]
  )

  const builtinDiscoverCount = discoverSources.filter((s) => s.builtin).length
  const totalSourceCount = customSources.length + builtinDiscoverCount
  const browseSource = activeSource ?? discoverSources.find((s) => s.browseTabs && s.browseTabs.length > 0) ?? null
  const previewThumb = previewItem?.coverUrl ? thumbs[`${previewItem.sourceId}\0${previewItem.coverUrl}`] : undefined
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
          disabled={loading}
          options={sourceOptions}
          onChange={(next) => {
            setSelectedSourceId(next || ALL_SOURCES_VALUE)
            setPage(1)
            const target = discoverSources.find((s) => s.id === next)
            setActiveTabId(target?.browseTabs?.[0]?.id ?? '')
          }}
        />
        <form
          className="comic-discover-search"
          onSubmit={(e) => {
            e.preventDefault()
            setPage(1)
            setActiveQuery(queryDraft.trim())
          }}
        >
          <Search size={15} className="comic-discover-search-icon" aria-hidden="true" />
          <input
            className="form-input"
            aria-label="搜索外部图源漫画"
            placeholder="搜索漫画…"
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
              }}
            >
              <X size={13} />
            </button>
          )}
          <button type="submit" className="btn-primary btn-sm" disabled={loading}>
            {loading && Boolean(activeQuery) && <Loader2 size={13} className="comic-spin" aria-hidden="true" />}
            搜索
          </button>
        </form>
        <div className="comic-discover-quick-actions">
          {onImportComicFolder && (
            <button
              type="button"
              className="comic-discover-icon-btn"
              aria-label="本地漫画目录"
              title="本地漫画目录"
              onClick={onImportComicFolder}
            >
              <FolderOpen size={15} aria-hidden="true" />
            </button>
          )}
          {onImportComicUrl && (
            <button
              type="button"
              className="comic-discover-icon-btn"
              aria-label="导入漫画网址"
              title="导入漫画网址"
              onClick={onImportComicUrl}
            >
              <Link2 size={15} aria-hidden="true" />
            </button>
          )}
          {onBrowseOpds && (
            <button
              type="button"
              className="comic-discover-icon-btn"
              aria-label="添加 OPDS 书库"
              title="添加 OPDS 书库"
              onClick={onBrowseOpds}
            >
              <Library size={15} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="btn-secondary btn-sm comic-discover-manage-btn"
            onClick={() => {
              setManagerError(null)
              setManagerOpen(true)
            }}
          >
            <Settings2 size={14} aria-hidden="true" />
            <span>图源</span>
            <span className="comic-discover-count-pill">{totalSourceCount}</span>
          </button>
        </div>
      </div>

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

      {loading && allItems.length === 0 ? (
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
              onClick={() => {
                setManagerTab('import')
                setManagerOpen(true)
              }}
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

      {previewItem && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && importPhase !== 'importing' && importPhase !== 'downloading') {
              setPreviewItem(null)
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
                onClick={() => setPreviewItem(null)}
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
                        setPreviewItem(null)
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
                      setPreviewItem(null)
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

      {managerOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !managerBusy) setManagerOpen(false)
          }}
        >
          <div className="modal-panel comic-modal-panel comic-source-manager-panel" role="dialog" aria-modal="true">
            <div className="modal-header">
              <div className="comic-modal-title-row">
                <Settings2 size={16} aria-hidden="true" />
                <h2 className="comic-modal-title">漫画图源</h2>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" disabled={managerBusy} onClick={() => setManagerOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="comic-source-manager-body">
              <div className="segmented-control comic-source-manager-tabs" role="tablist" aria-label="图源操作">
                <button
                  type="button"
                  role="tab"
                  aria-selected={managerTab === 'installed'}
                  className={`segmented-btn${managerTab === 'installed' ? ' active' : ''}`}
                  onClick={() => setManagerTab('installed')}
                >
                  已添加 ({totalSourceCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={managerTab === 'import'}
                  className={`segmented-btn${managerTab === 'import' ? ' active' : ''}`}
                  onClick={() => setManagerTab('import')}
                >
                  <Plus size={13} aria-hidden="true" /> 导入
                </button>
              </div>

              {managerBusy && <div className="comic-loading-bar" role="progressbar" aria-label="处理中" />}

              {managerError && (
                <div className="comic-error-banner is-error" role="alert">
                  <p className="comic-error-banner-msg">{managerError}</p>
                </div>
              )}

              {managerTab === 'installed' ? (
                <div className="comic-source-list">
                  <div className="comic-source-row">
                    <span className="comic-source-avatar is-builtin" aria-hidden="true">
                      <Globe size={15} />
                    </span>
                    <div className="comic-source-row-meta">
                      <div className="comic-source-row-title">
                        <strong>MangaDex</strong>
                        <span className="comic-cap is-native">内置</span>
                      </div>
                    </div>
                    <span className="comic-source-status-dot" title="已启用" aria-label="已启用">
                      <Check size={13} aria-hidden="true" />
                    </span>
                  </div>

                  {customSources.map((src) => (
                    <div key={src.id} className="comic-source-row">
                      <span className="comic-source-avatar" aria-hidden="true">
                        {src.kind === 'js' ? <Code2 size={15} /> : <FileJson size={15} />}
                      </span>
                      <div className="comic-source-row-meta">
                        <div className="comic-source-row-title">
                          <strong>{src.name}</strong>
                          <span className="comic-cap">{src.kind.toUpperCase()}</span>
                        </div>
                        <span>{src.urlPatterns[0]}</span>
                      </div>
                      <div className="comic-source-row-actions">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={src.enabled}
                          aria-label={`${src.enabled ? '停用' : '启用'}图源 ${src.name}`}
                          className={`mb-switch${src.enabled ? ' is-checked' : ''}`}
                          onClick={() => void handleToggleCustom(src)}
                        >
                          <span className="mb-switch-thumb" />
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          aria-label={`删除图源 ${src.name}`}
                          onClick={() => void handleDeleteCustom(src)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}

                  {customSources.length === 0 && (
                    <button
                      type="button"
                      className="comic-source-add-cta"
                      onClick={() => setManagerTab('import')}
                    >
                      <Plus size={15} aria-hidden="true" />
                      <span>导入自定义图源</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="comic-source-section">
                  <div className="segmented-control comic-source-import-mode" role="tablist" aria-label="导入方式">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={importMode === 'url'}
                      className={`segmented-btn${importMode === 'url' ? ' active' : ''}`}
                      onClick={() => setImportMode('url')}
                    >
                      <Link2 size={13} aria-hidden="true" /> 订阅链接
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={importMode === 'code'}
                      className={`segmented-btn${importMode === 'code' ? ' active' : ''}`}
                      onClick={() => setImportMode('code')}
                    >
                      <Code2 size={13} aria-hidden="true" /> 规则代码
                    </button>
                  </div>

                  {importMode === 'url' ? (
                    <>
                      <div className="comic-source-inline-form">
                        <div className="comic-url-input-wrap comic-source-url-wrap">
                          <Link2 size={14} className="comic-url-input-icon" aria-hidden="true" />
                          <input
                            className="form-input"
                            type="url"
                            placeholder="https://example.com/sources.json"
                            value={subUrlDraft}
                            onChange={(e) => setSubUrlDraft(e.target.value)}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          disabled={managerBusy || !subUrlDraft.trim()}
                          onClick={() => void handleImportSubscription()}
                        >
                          {managerBusy ? (
                            <Loader2 size={13} className="comic-spin" aria-hidden="true" />
                          ) : (
                            <Download size={13} aria-hidden="true" />
                          )}{' '}
                          {managerBusy ? '导入中…' : '导入'}
                        </button>
                      </div>
                      <div className="comic-caps">
                        <span className="comic-cap"><FileJson size={12} aria-hidden="true" /><span>JSON 仓库</span></span>
                        <span className="comic-cap"><Globe size={12} aria-hidden="true" /><span>直连</span></span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="comic-source-section-head">
                        <div className="comic-caps">
                          <span className="comic-cap"><FileJson size={12} aria-hidden="true" /><span>JSON</span></span>
                          <span className="comic-cap"><Code2 size={12} aria-hidden="true" /><span>JS</span></span>
                        </div>
                        <button
                          type="button"
                          className="comic-link-btn"
                          onClick={() => setRuleDraft(SAMPLE_JSON_COMIC_SOURCE_TEMPLATE)}
                        >
                          <Sparkles size={12} aria-hidden="true" /> 示例模板
                        </button>
                      </div>
                      <textarea
                        className="form-input comic-source-textarea"
                        rows={7}
                        placeholder="粘贴 JSON 或 JS 图源规则"
                        value={ruleDraft}
                        onChange={(e) => setRuleDraft(e.target.value)}
                      />
                      <div className="opds-form-actions">
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          disabled={managerBusy || !ruleDraft.trim()}
                          onClick={() => void handleImportJsonRule()}
                        >
                          {managerBusy ? (
                            <Loader2 size={13} className="comic-spin" aria-hidden="true" />
                          ) : (
                            <Plus size={13} aria-hidden="true" />
                          )}{' '}
                          {managerBusy ? '保存中…' : '保存'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
