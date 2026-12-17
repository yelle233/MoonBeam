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
} from '../../shared/types'
import { SAMPLE_JSON_COMIC_SOURCE_TEMPLATE } from '../../shared/comics/customSourceCompiler'
import { registerMobileBackHandler } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileSelect } from './MobileSelect'

export interface MobileComicDiscoverViewProps {
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onOpenDoc: (doc: DocumentRecord) => void
  onManageCache?: (doc: DocumentRecord) => void
  onImportComicFolder?: () => void
  onOpenComicUrlImport?: () => void
  onOpenOpdsBrowser?: () => void
  onNotice?: (message: string) => void
}

type ImportPhase = 'idle' | 'importing' | 'downloading' | 'done' | 'error'
type ManagerTab = 'installed' | 'import'
type ImportMode = 'url' | 'code'

const ALL_SOURCES_VALUE = '__all__'
const SKELETON_CARD_COUNT = 6
const CHAPTER_SKELETON_COUNT = 4

function errText(err: unknown): string {
  return err instanceof Error ? err.message.replace(/^Error:\s*/i, '').trim() : String(err)
}

export const MobileComicDiscoverView: React.FC<MobileComicDiscoverViewProps> = ({
  onImported,
  onOpenDoc,
  onManageCache,
  onImportComicFolder,
  onOpenComicUrlImport,
  onOpenOpdsBrowser,
  onNotice
}) => {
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
        if (seq === requestSeqRef.current) setErrorMsg(errText(err))
      } finally {
        if (seq === requestSeqRef.current) setLoading(false)
      }
    },
    [discoverSources]
  )

  useEffect(() => {
    void reloadSources().catch((err) => setErrorMsg(errText(err)))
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

  const backRef = useRef({
    hasPreview: Boolean(previewItem),
    hasManager: managerOpen,
    busy: importPhase === 'importing' || importPhase === 'downloading'
  })
  backRef.current = {
    hasPreview: Boolean(previewItem),
    hasManager: managerOpen,
    busy: importPhase === 'importing' || importPhase === 'downloading'
  }

  useEffect(() => {
    if (!previewItem && !managerOpen) return
    return registerMobileBackHandler(() => {
      const state = backRef.current
      if (state.busy) return true
      if (state.hasPreview) {
        setPreviewItem(null)
        return true
      }
      if (state.hasManager) {
        setManagerOpen(false)
        return true
      }
      return false
    }, 45)
  }, [previewItem, managerOpen])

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
      setPreviewError(errText(err))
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
      setPreviewError(errText(err))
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
      setManagerError(errText(err))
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
      setManagerError(errText(err))
    } finally {
      setManagerBusy(false)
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
    rootRef.current?.closest('.m-home-content')?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return (
    <div className="m-discover-root" ref={rootRef}>
      <header className="m-shelf-header">
        <div className="m-shelf-title-row">
          <div className="m-brand">
            <h1>漫画源</h1>
          </div>
          <div className="m-discover-header-actions">
            {onImportComicFolder && (
              <button
                type="button"
                className="m-icon-btn"
                aria-label="本地漫画目录"
                onClick={onImportComicFolder}
              >
                <FolderOpen size={17} />
              </button>
            )}
            {onOpenComicUrlImport && (
              <button
                type="button"
                className="m-icon-btn"
                aria-label="漫画网址"
                onClick={onOpenComicUrlImport}
              >
                <Link2 size={17} />
              </button>
            )}
            {onOpenOpdsBrowser && (
              <button
                type="button"
                className="m-icon-btn"
                aria-label="OPDS 书库"
                onClick={onOpenOpdsBrowser}
              >
                <Library size={17} />
              </button>
            )}
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm m-discover-manage-btn"
              onClick={() => {
                setManagerError(null)
                setManagerOpen(true)
              }}
            >
              <Settings2 size={15} aria-hidden="true" />
              <span>图源</span>
              <span className="m-discover-count-pill">{totalSourceCount}</span>
            </button>
          </div>
        </div>

        <div className="m-discover-source-row">
          <MobileSelect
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
          <button
            type="button"
            className="m-icon-btn"
            aria-label="刷新"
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
            <RefreshCw size={16} className={loading ? 'm-comic-spin' : ''} />
          </button>
        </div>

        <form
          className="m-search-box"
          onSubmit={(e) => {
            e.preventDefault()
            setPage(1)
            setActiveQuery(queryDraft.trim())
          }}
        >
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={queryDraft}
            onChange={(e) => setQueryDraft(e.target.value)}
            placeholder="搜索漫画…"
          />
          {queryDraft && (
            <button
              type="button"
              onClick={() => {
                setQueryDraft('')
                setActiveQuery('')
                setPage(1)
              }}
              aria-label="清空搜索"
            >
              <X size={16} />
            </button>
          )}
        </form>

        {!activeQuery && browseSource?.browseTabs && browseSource.browseTabs.length > 0 && (
          <div className="m-pill-row">
            {browseSource.browseTabs.map((tab) => {
              const isCurrent = (activeTabId || browseSource.browseTabs![0].id) === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`m-pill ${isCurrent ? 'active' : ''}`}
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
        )}
      </header>

      {loading && <div className="m-comic-loading-bar" role="progressbar" aria-label="加载中" />}

      {errorMsg && (
        <div className="m-comic-error m-opds-error-row" role="alert" style={{ margin: '10px 14px 0' }}>
          <span>{errorMsg}</span>
          <button
            type="button"
            className="m-btn m-btn-secondary m-btn-sm"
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
        <div className="m-discover-partial-errors">
          {sourceErrors.map((err) => (
            <span key={err.sourceId} className="m-link-cap">{err.sourceName} · {err.message}</span>
          ))}
        </div>
      )}

      {loading && allItems.length === 0 ? (
        <div className="m-discover-grid" aria-busy="true">
          {Array.from({ length: SKELETON_CARD_COUNT }, (_, idx) => (
            <div key={idx} className="m-discover-skeleton-card" aria-hidden="true">
              <div className="m-discover-skeleton-cover" />
              <div className="m-discover-skeleton-line" />
            </div>
          ))}
        </div>
      ) : allItems.length === 0 ? (
        <div className="m-empty">
          {activeQuery ? <Search size={30} strokeWidth={1.4} color="var(--accent)" /> : <Compass size={32} strokeWidth={1.4} color="var(--accent)" />}
          <p>{activeQuery ? '无搜索结果' : '暂无漫画'}</p>
          {!activeQuery && (
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm"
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
        <div className={`m-discover-grid${loading ? ' is-loading' : ''}`}>
          {allItems.map((item) => {
            const cover = item.coverUrl ? thumbs[`${item.sourceId}\0${item.coverUrl}`] : undefined
            return (
              <button
                key={`${item.sourceId}:${item.url}`}
                type="button"
                className="m-discover-card"
                onClick={() => void openPreview(item)}
              >
                <span className="m-discover-cover">
                  {cover ? <img src={cover} alt="" loading="lazy" /> : <BookOpen size={22} strokeWidth={1.35} />}
                  <span className="m-discover-source-badge">{item.sourceName}</span>
                </span>
                <span className="m-discover-title">{item.title}</span>
                {(item.author || item.subtitle) && (
                  <span className="m-discover-sub">{item.author || item.subtitle}</span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {(page > 1 || hasNextPage) && (
        <div className="m-opds-pager" style={{ padding: '8px 14px 18px' }}>
          <button type="button" className="m-btn m-btn-secondary" disabled={loading || page <= 1} onClick={() => changePage(page - 1)}>
            上一页
          </button>
          <span className="m-discover-page-num">
            {loading && <Loader2 size={13} className="m-comic-spin" aria-hidden="true" />}
            {page}
          </span>
          <button type="button" className="m-btn m-btn-secondary" disabled={loading || !hasNextPage} onClick={() => changePage(page + 1)}>
            下一页
          </button>
        </div>
      )}

      <MobileBottomSheet
        open={previewItem !== null}
        title={previewData?.title || previewItem?.title || ''}
        tall
        onClose={() => {
          if (importPhase !== 'importing' && importPhase !== 'downloading') setPreviewItem(null)
        }}
      >
        {previewItem && (
          <div className="m-opds-sheet">
            {(previewLoading || importPhase === 'importing' || (importPhase === 'downloading' && !cacheProgress)) && (
              <div className="m-comic-loading-bar" role="progressbar" aria-label="加载中" />
            )}
            <div className="m-opds-import">
              <div className="m-opds-import-cover">{previewThumb ? <img src={previewThumb} alt="" /> : <BookOpen size={18} />}</div>
              <div className="m-opds-import-meta">
                <strong>{previewData?.title || previewItem.title}</strong>
                <div className="m-discover-meta-pills">
                  <span className="m-link-cap is-native">
                    <Globe size={11} aria-hidden="true" />
                    <span>{previewItem.sourceName}</span>
                  </span>
                  {previewData && (
                    <span className="m-link-cap">
                      <Layers size={11} aria-hidden="true" />
                      <span>{previewData.chapterCount} 话</span>
                    </span>
                  )}
                  {previewAuthor && (
                    <span className="m-link-cap">
                      <User size={11} aria-hidden="true" />
                      <span>{previewAuthor}</span>
                    </span>
                  )}
                  {previewLoading && !previewData && (
                    <span className="m-discover-desc-skeleton is-pill" aria-hidden="true" />
                  )}
                </div>
                {importPhase === 'downloading' && cacheProgress && (
                  <div className="m-discover-progress-row">
                    <progress
                      className="m-discover-progress"
                      value={cacheProgress.completedPages}
                      max={Math.max(1, cacheProgress.totalPages)}
                    />
                    <span className="m-opds-status">{cacheProgress.completedPages}/{cacheProgress.totalPages}</span>
                  </div>
                )}
                {importPhase === 'done' && <span className="m-opds-status">已加入书架</span>}
              </div>
              <div className="m-opds-import-actions">
                {importPhase === 'downloading' && importedResult ? (
                  <button type="button" className="m-btn m-btn-secondary" onClick={() => void window.api.cancelComicDownload(importedResult.doc.id)}>
                    取消下载
                  </button>
                ) : importPhase === 'done' && importedResult ? (
                  <>
                    {onManageCache && (
                      <button
                        type="button"
                        className="m-btn m-btn-secondary"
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
                      className="m-btn m-btn-primary"
                      onClick={() => {
                        const doc = importedResult.doc
                        setPreviewItem(null)
                        onOpenDoc(doc)
                      }}
                    >
                      <BookOpen size={14} aria-hidden="true" /> 立即阅读
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="m-btn m-btn-secondary"
                      disabled={previewLoading || importPhase === 'importing' || !previewData}
                      onClick={() => void handleImportSeries(false)}
                    >
                      {importPhase === 'importing' && importTarget === 'shelf' ? (
                        <Loader2 size={14} className="m-comic-spin" aria-hidden="true" />
                      ) : (
                        <Plus size={14} aria-hidden="true" />
                      )}
                      {importPhase === 'importing' && importTarget === 'shelf' ? '加入中…' : '加入书架'}
                    </button>
                    <button
                      type="button"
                      className="m-btn m-btn-primary"
                      disabled={previewLoading || importPhase === 'importing' || !previewData}
                      onClick={() => void handleImportSeries(true)}
                    >
                      {importPhase === 'importing' && importTarget === 'download' ? (
                        <Loader2 size={14} className="m-comic-spin" aria-hidden="true" />
                      ) : (
                        <Download size={14} aria-hidden="true" />
                      )}
                      {importPhase === 'importing' && importTarget === 'download' ? '准备中…' : '离线下载'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {importPhase === 'importing' && (
              <div className="m-comic-import-status" role="status">
                <div className="m-comic-import-status-row">
                  <Loader2 size={14} className="m-comic-spin" aria-hidden="true" />
                  <span>{importTarget === 'download' ? '正在准备下载…' : '正在加入书架…'}</span>
                </div>
                <div className="m-comic-loading-bar" />
              </div>
            )}

            {previewError && <div className="m-comic-error">{previewError}</div>}
            {previewLoading && !previewData ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} aria-hidden="true">
                <span className="m-discover-desc-skeleton is-wide" />
                <span className="m-discover-desc-skeleton is-short" />
              </div>
            ) : previewData?.description ? (
              <p className="m-discover-preview-desc">{previewData.description}</p>
            ) : null}

            {previewLoading ? (
              <div className="m-discover-chapter-list" aria-busy="true">
                {Array.from({ length: CHAPTER_SKELETON_COUNT }, (_, idx) => (
                  <div key={idx} className="m-discover-chapter-row">
                    <span className="m-discover-chapter-skeleton" />
                  </div>
                ))}
              </div>
            ) : previewData ? (
              <div className="m-discover-chapter-list">
                {previewData.chapters.map((ch) => (
                  <div key={ch.id} className="m-discover-chapter-row">{ch.title}</div>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </MobileBottomSheet>

      <MobileBottomSheet
        open={managerOpen}
        title="漫画图源"
        tall
        onClose={() => { if (!managerBusy) setManagerOpen(false) }}
      >
        <div className="m-opds-sheet">
          <div className="m-segmented" role="tablist" aria-label="图源管理">
            <button
              type="button"
              role="tab"
              aria-selected={managerTab === 'installed'}
              className={`m-segmented-btn ${managerTab === 'installed' ? 'active' : ''}`}
              onClick={() => setManagerTab('installed')}
            >
              已添加 ({totalSourceCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={managerTab === 'import'}
              className={`m-segmented-btn ${managerTab === 'import' ? 'active' : ''}`}
              onClick={() => setManagerTab('import')}
            >
              导入
            </button>
          </div>

          {managerBusy && <div className="m-comic-loading-bar" role="progressbar" aria-label="处理中" />}

          {managerError && <div className="m-comic-error">{managerError}</div>}

          {managerTab === 'installed' ? (
            <div className="m-opds-form">
              <div className="m-discover-source-item">
                <div className="m-discover-source-left">
                  <span className="m-source-avatar is-builtin" aria-hidden="true">
                    <Globe size={16} />
                  </span>
                  <div className="m-discover-source-meta">
                    <strong>MangaDex</strong>
                    <span className="m-link-cap is-native">内置</span>
                  </div>
                </div>
                <span className="m-source-status-dot" title="已启用" aria-label="已启用">
                  <Check size={14} aria-hidden="true" />
                </span>
              </div>

              {customSources.map((src) => (
                <div key={src.id} className="m-discover-source-item">
                  <div className="m-discover-source-left">
                    <span className="m-source-avatar" aria-hidden="true">
                      {src.kind === 'js' ? <Code2 size={16} /> : <FileJson size={16} />}
                    </span>
                    <div className="m-discover-source-meta">
                      <strong>{src.name}</strong>
                      <small>{src.kind.toUpperCase()} · {src.urlPatterns[0]}</small>
                    </div>
                  </div>
                  <div className="m-discover-source-actions">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={src.enabled}
                      aria-label={`${src.enabled ? '停用' : '启用'}图源 ${src.name}`}
                      className={`m-switch ${src.enabled ? 'active' : ''}`}
                      onClick={() => void window.api.toggleCustomComicSource(src.id, !src.enabled).then(reloadSources)}
                    >
                      <span className="m-switch-knob" />
                    </button>
                    <button
                      type="button"
                      className="m-btn m-btn-secondary m-btn-sm"
                      aria-label={`删除图源 ${src.name}`}
                      onClick={() => void window.api.deleteCustomComicSource(src.id).then(reloadSources)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}

              {customSources.length === 0 && (
                <button
                  type="button"
                  className="m-source-add-cta"
                  onClick={() => setManagerTab('import')}
                >
                  <Plus size={15} aria-hidden="true" />
                  <span>导入自定义图源</span>
                </button>
              )}
            </div>
          ) : (
            <div className="m-opds-form">
              <div className="m-segmented" role="tablist" aria-label="导入方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={importMode === 'url'}
                  className={`m-segmented-btn ${importMode === 'url' ? 'active' : ''}`}
                  onClick={() => setImportMode('url')}
                >
                  订阅链接
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={importMode === 'code'}
                  className={`m-segmented-btn ${importMode === 'code' ? 'active' : ''}`}
                  onClick={() => setImportMode('code')}
                >
                  规则代码
                </button>
              </div>

              {importMode === 'url' ? (
                <>
                  <input
                    className="m-input"
                    type="url"
                    placeholder="https://example.com/sources.json"
                    value={subUrlDraft}
                    onChange={(e) => setSubUrlDraft(e.target.value)}
                  />
                  <div className="m-link-caps">
                    <span className="m-link-cap"><FileJson size={12} aria-hidden="true" /><span>JSON 仓库</span></span>
                    <span className="m-link-cap"><Globe size={12} aria-hidden="true" /><span>直连</span></span>
                  </div>
                  <button
                    type="button"
                    className="m-btn m-btn-primary"
                    disabled={managerBusy || !subUrlDraft.trim()}
                    onClick={() => void handleImportSubscription()}
                  >
                    {managerBusy ? (
                      <Loader2 size={14} className="m-comic-spin" aria-hidden="true" />
                    ) : (
                      <Download size={14} aria-hidden="true" />
                    )}{' '}
                    {managerBusy ? '导入中…' : '导入'}
                  </button>
                </>
              ) : (
                <>
                  <div className="m-discover-form-head">
                    <div className="m-link-caps">
                      <span className="m-link-cap"><FileJson size={12} aria-hidden="true" /><span>JSON</span></span>
                      <span className="m-link-cap"><Code2 size={12} aria-hidden="true" /><span>JS</span></span>
                    </div>
                    <button
                      type="button"
                      className="m-btn m-btn-secondary m-btn-sm"
                      onClick={() => setRuleDraft(SAMPLE_JSON_COMIC_SOURCE_TEMPLATE)}
                    >
                      <Sparkles size={13} aria-hidden="true" /> 示例模板
                    </button>
                  </div>
                  <textarea
                    className="m-input m-discover-textarea"
                    rows={6}
                    placeholder="粘贴 JSON 或 JS 图源规则"
                    value={ruleDraft}
                    onChange={(e) => setRuleDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="m-btn m-btn-primary"
                    disabled={managerBusy || !ruleDraft.trim()}
                    onClick={() => void handleImportJsonRule()}
                  >
                    {managerBusy ? (
                      <Loader2 size={14} className="m-comic-spin" aria-hidden="true" />
                    ) : (
                      <Plus size={14} aria-hidden="true" />
                    )}{' '}
                    {managerBusy ? '保存中…' : '保存'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </MobileBottomSheet>
    </div>
  )
}
