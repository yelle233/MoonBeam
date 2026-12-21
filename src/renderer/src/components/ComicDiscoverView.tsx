import { useRef } from 'react'
import {
  BookOpen,
  Compass,
  Download,
  Globe,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  User,
  X
} from 'lucide-react'
import { ComicSourceManagerModal } from './ComicSourceManagerModal'
import { ComicOpdsInlinePanel } from './ComicOpdsInlinePanel'
import { ComicSuwayomiPanel } from './ComicSuwayomiPanel'
import { ALL_SOURCES_VALUE, useComicDiscovery, type ComicDiscoverViewProps } from '../hooks/useComicDiscovery'
import { useComicPreview } from '../hooks/useComicPreview'
import { SelectMenu } from './SelectMenu'

export type { ComicDiscoverViewProps, DiscoverFocusTarget } from '../hooks/useComicDiscovery'

const SKELETON_CARD_COUNT = 8
const CHAPTER_SKELETON_COUNT = 5

export function ComicDiscoverView(props: ComicDiscoverViewProps) {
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
  const rootRef = useRef<HTMLDivElement>(null)

  const changePage = (nextPage: number) => {
    discovery.setPage(Math.max(1, nextPage))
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
          onChange={discovery.selectSource}
        />
        <form className="comic-discover-search" onSubmit={discovery.submitSearch}>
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
            onChange={(e) => discovery.setQueryDraft(e.target.value)}
          />
          {queryDraft && (
            <button type="button" className="icon-btn" aria-label="清空搜索" onClick={discovery.clearSearch}>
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
              onClick={discovery.refresh}
            >
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="btn-secondary btn-sm comic-discover-manage-btn"
            onClick={() => discovery.openManager('list')}
          >
            <Settings2 size={14} aria-hidden="true" />
            <span>图源</span>
            <span className="comic-discover-count-pill">{totalSourceCount}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="comic-error-banner is-error opds-error-row" role="alert">
          <p className="comic-error-banner-msg">{errorMsg}</p>
          <button type="button" className="btn-secondary btn-sm" onClick={discovery.retry}>
            重试
          </button>
        </div>
      )}

      {isSuwayomiTarget && activeSuwayomi ? (
        <ComicSuwayomiPanel
          server={activeSuwayomi}
          {...discovery.suwayomi}
          onSelectItem={(item, coverDataUrl) => void openPreview(item, activeSuwayomi.id, coverDataUrl)}
          onThumbnails={preview.onSuwayomiThumbnails}
        />
      ) : isOpdsTarget && activeOpdsLibrary ? (
        <ComicOpdsInlinePanel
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
                  onClick={() => discovery.selectTab(tab.id)}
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
            onClick={discovery.refresh}
          >
            <RefreshCw size={14} className={loading ? 'comic-spin' : ''} />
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
              onClick={() => discovery.openManager('add')}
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
                <button type="button" className="btn-secondary btn-sm" onClick={() => void cancelDownload()}>
                  取消下载
                </button>
              ) : importedResult ? (
                <>
                  {importPhase === 'error' ? (
                    <button type="button" className="btn-secondary btn-sm" onClick={() => void handleImportSeries(true)}>
                      重试下载
                    </button>
                  ) : (
                    onManageCache && (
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
                    )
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

      <ComicSourceManagerModal {...discovery.manager} />
    </div>
  )
}
