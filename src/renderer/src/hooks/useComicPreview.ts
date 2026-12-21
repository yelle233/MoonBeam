import { useCallback, useEffect, useRef, useState } from 'react'
import { SUWAYOMI_SOURCE_ID, getSuwayomiServerAuthScopeId } from '../../../shared/comics/suwayomiClient'
import type { ComicDiscoveryItem, ComicSeriesPreview } from '../../../shared/types'
import type { ComicDiscoverViewProps } from './useComicDiscovery'
import { comicErrorMessage, useComicImport } from './useComicImport'

interface PreviewSelection {
  item: ComicDiscoveryItem
  serverId?: string
  coverDataUrl?: string
}

export function useComicPreview(
  thumbs: Record<string, string>,
  { onImported, onNotice }: Pick<ComicDiscoverViewProps, 'onImported' | 'onNotice'>
) {
  const [selection, setSelection] = useState<PreviewSelection | null>(null)
  const [previewData, setPreviewData] = useState<ComicSeriesPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [detailThumb, setDetailThumb] = useState<string>()
  const seqRef = useRef(0)

  const previewItem = selection?.item ?? null
  const serverId = selection?.serverId
  const scope = serverId
    ? { suwayomiServerId: serverId, authScopeId: getSuwayomiServerAuthScopeId(serverId) }
    : undefined
  const listThumb = serverId
    ? selection?.coverDataUrl
    : previewItem?.coverUrl
      ? thumbs[`${previewItem.sourceId}\0${previewItem.coverUrl}`]
      : undefined
  const previewThumb = detailThumb ?? listThumb
  const reuseListCover = Boolean(listThumb && previewData?.coverUrl === previewItem?.coverUrl)

  const onSuwayomiThumbnails = useCallback((batch: Record<string, string>) => {
    setSelection((prev) => {
      if (!prev?.serverId || prev.coverDataUrl || !prev.item.coverUrl) return prev
      const coverDataUrl = batch[`${prev.serverId}\0${prev.item.coverUrl}`]
      return coverDataUrl ? { ...prev, coverDataUrl } : prev
    })
  }, [])

  useEffect(() => {
    const coverUrl = previewData?.coverUrl
    if (!previewItem || !coverUrl || reuseListCover) return
    let cancelled = false
    void (serverId
      ? window.api.fetchSuwayomiThumbnail(serverId, coverUrl)
      : window.api.fetchComicSourceThumbnail(previewItem.sourceId, coverUrl))
      .then((dataUrl) => {
        if (!cancelled && dataUrl) setDetailThumb(dataUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [previewData, previewItem, serverId, reuseListCover])

  const task = useComicImport(
    previewItem ? `${serverId ?? previewItem.sourceId}\0${previewItem.url}` : null,
    onImported,
    onNotice
  )

  const closePreview = (): void => {
    seqRef.current += 1
    setSelection(null)
    setPreviewLoading(false)
  }

  const openPreview = async (item: ComicDiscoveryItem, nextServerId?: string, coverDataUrl?: string) => {
    const seq = ++seqRef.current
    setSelection({ item, serverId: nextServerId, coverDataUrl })
    setPreviewData(null)
    setPreviewError(null)
    setDetailThumb(undefined)
    setPreviewLoading(true)
    try {
      const preview = await window.api.previewComicSeries(
        item.url,
        nextServerId ? SUWAYOMI_SOURCE_ID : item.sourceId,
        nextServerId ? { authScopeId: getSuwayomiServerAuthScopeId(nextServerId) } : undefined
      )
      if (seq !== seqRef.current) return
      setPreviewData(preview)
    } catch (err) {
      if (seq === seqRef.current) setPreviewError(comicErrorMessage(err))
    } finally {
      if (seq === seqRef.current) setPreviewLoading(false)
    }
  }

  const handleImportSeries = (download: boolean) => {
    if (!previewItem) return
    const coverUrl = previewData?.coverUrl || previewItem.coverUrl
    return task.start(download, () => window.api.importComicUrl(previewItem.url, serverId ? SUWAYOMI_SOURCE_ID : previewItem.sourceId, {
      ...(coverUrl ? { coverUrl } : {}),
      ...(previewThumb ? { coverDataUrl: previewThumb } : {}),
      ...(scope ?? {})
    }))
  }

  return {
    previewItem,
    previewData,
    previewThumb,
    previewAuthor: previewData?.author || previewItem?.author,
    previewLoading,
    previewError: task.error || previewError,
    closePreview,
    openPreview,
    handleImportSeries,
    importPhase: task.phase,
    importTarget: task.target,
    importedResult: task.result,
    cacheProgress: task.progress,
    cancelDownload: task.cancel,
    onSuwayomiThumbnails
  }
}
