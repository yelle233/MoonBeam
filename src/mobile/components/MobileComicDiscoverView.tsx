import React, { useEffect, useRef } from 'react'
import { BookOpen, Compass, Download, Globe, Layers, Loader2, Plus, RefreshCw, Search, Settings2, User, X } from 'lucide-react'
import { registerMobileBackHandler } from '../nativeBridge'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileSelect } from './MobileSelect'
import { MobileComicSourceManagerSheet } from './MobileComicSourceManagerSheet'
import { MobileComicSuwayomiPanel } from './MobileComicSuwayomiPanel'
import { MobileComicOpdsInlinePanel } from './MobileComicOpdsInlinePanel'
import { ALL_SOURCES_VALUE, useComicDiscovery, type ComicDiscoverViewProps } from '../../renderer/src/hooks/useComicDiscovery'
import { useComicPreview } from '../../renderer/src/hooks/useComicPreview'

export type MobileComicDiscoverViewProps = ComicDiscoverViewProps

const SKELETON_CARD_COUNT = 6
const CHAPTER_SKELETON_COUNT = 4

export const MobileComicDiscoverView: React.FC<MobileComicDiscoverViewProps> = (props) => {
  const { active = true, onImported, onOpenDoc, onManageCache, onNotice } = props
  const discovery = useComicDiscovery(props)
  const preview = useComicPreview(discovery.thumbs, props)
  const {
    selectedSourceId,
    sourceOptions,
    isOpdsTarget,
    isSuwayomiTarget,
    activeSuwayomi,
    activeOpdsLibrary,
    hasAnyBrowsableTarget,
    totalSourceCount,
    browseSource,
    activeTabId,
    activeQuery,
    queryDraft,
    searchDisabled,
    loading,
    errorMsg,
    sourceErrors,
    allItems,
    thumbs,
    page,
    hasNextPage,
    sourcesLoaded,
    opdsSearchCap
  } = discovery
  const {
    previewItem,
    previewData,
    previewThumb,
    previewAuthor,
    previewLoading,
    previewError,
    closePreview,
    openPreview,
    handleImportSeries,
    importPhase,
    importTarget,
    importedResult,
    cacheProgress,
    cancelDownload
  } = preview
  const importBusy = importPhase === 'importing' || importPhase === 'downloading'
  const rootRef = useRef<HTMLDivElement>(null)

  const backRef = useRef({
    hasPreview: Boolean(previewItem),
    hasManager: discovery.manager.open,
    busy: importBusy
  })
  backRef.current = {
    hasPreview: Boolean(previewItem),
    hasManager: discovery.manager.open,
    busy: importBusy
  }

  useEffect(() => {
    if (!active || (!previewItem && !discovery.manager.open)) return
    return registerMobileBackHandler(() => {
      const state = backRef.current
      if (state.busy) return true
      if (state.hasPreview) {
        closePreview()
        return true
      }
      if (state.hasManager) {
        discovery.manager.onClose()
        return true
      }
      return false
    }, 45)
  }, [active, previewItem, discovery.manager.open])

  const changePage = (nextPage: number) => {
    discovery.setPage(Math.max(1, nextPage))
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
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm m-discover-manage-btn"
              onClick={() => discovery.openManager('list')}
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
            disabled={loading || !hasAnyBrowsableTarget}
            options={sourceOptions}
            onChange={discovery.selectSource}
          />
          <button
            type="button"
            className="m-icon-btn"
            aria-label="刷新"
            disabled={(loading && !isOpdsTarget && !isSuwayomiTarget) || !hasAnyBrowsableTarget}
            onClick={discovery.refresh}
          >
            <RefreshCw size={16} className={loading ? 'm-comic-spin' : ''} />
          </button>
        </div>

        <form className="m-search-box" onSubmit={discovery.submitSearch}>
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={queryDraft}
            disabled={searchDisabled}
            onChange={(e) => discovery.setQueryDraft(e.target.value)}
            placeholder={
              isSuwayomiTarget && activeSuwayomi
                ? `在 ${activeSuwayomi.name} 中搜索漫画…`
                : isOpdsTarget && opdsSearchCap.placeholder
                  ? opdsSearchCap.placeholder
                  : '搜索漫画…'
            }
          />
          {queryDraft && (
            <button type="button" onClick={discovery.clearSearch} aria-label="清空搜索">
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
                  onClick={() => discovery.selectTab(tab.id)}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
        )}
      </header>

      {errorMsg && (
        <div className="m-comic-error m-opds-error-row" role="alert" style={{ margin: '10px 14px 0' }}>
          <span>{errorMsg}</span>
          <button type="button" className="m-btn m-btn-secondary m-btn-sm" onClick={discovery.retry}>
            重试
          </button>
        </div>
      )}

      {isSuwayomiTarget && activeSuwayomi ? (
        <MobileComicSuwayomiPanel
          server={activeSuwayomi}
          {...discovery.suwayomi}
          onSelectItem={(item, coverDataUrl) => void openPreview(item, activeSuwayomi.id, coverDataUrl)}
          onThumbnails={preview.onSuwayomiThumbnails}
        />
      ) : isOpdsTarget && activeOpdsLibrary ? (
        <MobileComicOpdsInlinePanel
          library={activeOpdsLibrary}
          {...discovery.opds}
          onImported={(result, openAfter) => {
            if (openAfter) return onOpenDoc(result.doc)
            return onImported(result)
          }}
          onNotice={onNotice}
        />
      ) : (
        <>
      {loading && <div className="m-comic-loading-bar" role="progressbar" aria-label="加载中" />}

      {sourceErrors.length > 0 && (
        <div className="m-discover-partial-errors">
          {sourceErrors.map((err) => (
            <span key={err.sourceId} className="m-link-cap" title={err.message}><span className="m-discover-partial-text">{err.sourceName} · {err.message}</span></span>
          ))}
        </div>
      )}

      {!sourcesLoaded ? null : !hasAnyBrowsableTarget ? (
        <div className="m-empty">
          <Compass size={32} strokeWidth={1.4} color="var(--accent)" />
          <p className="m-discover-empty-title">{totalSourceCount === 0 ? '未配置漫画源' : '暂无已启用的漫画源'}</p>
          <span className="m-discover-empty-desc">
            {totalSourceCount === 0
              ? '添加 Suwayomi 服务器、OPDS 书库或自定义 JSON / JS 图源'
              : '已添加的图源当前已停用或不支持在线浏览'}
          </span>
          <div className="m-discover-empty-actions">
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              onClick={() => discovery.openManager(totalSourceCount === 0 ? 'add' : 'list')}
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
                discovery.openManager('add')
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
                  {selectedSourceId === ALL_SOURCES_VALUE && <span className="m-discover-source-badge">{item.sourceName}</span>}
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

        </>
      )}

      <MobileBottomSheet
        open={active && previewItem !== null}
        title={previewData?.title || previewItem?.title || ''}
        tall
        onClose={() => {
          if (!importBusy) closePreview()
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
                  <button type="button" className="m-btn m-btn-secondary" onClick={() => void cancelDownload()}>
                    取消下载
                  </button>
                ) : importedResult ? (
                  <>
                    {importPhase === 'error' ? (
                      <button type="button" className="m-btn m-btn-secondary" onClick={() => void handleImportSeries(true)}>
                        重试下载
                      </button>
                    ) : (
                      onManageCache && (
                        <button
                          type="button"
                          className="m-btn m-btn-secondary"
                          onClick={() => {
                            const doc = importedResult.doc
                            closePreview()
                            onManageCache(doc)
                          }}
                        >
                          按话缓存
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      className="m-btn m-btn-primary"
                      onClick={() => {
                        const doc = importedResult.doc
                        closePreview()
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

            {previewError && <div className="m-comic-error" role="alert">{previewError}</div>}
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

      <MobileComicSourceManagerSheet {...discovery.manager} />
    </div>
  )
}
