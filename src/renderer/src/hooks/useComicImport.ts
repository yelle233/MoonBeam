import { useLayoutEffect, useRef, useState } from 'react'
import type { ComicCacheProgressEvent, ComicImportUrlResult } from '../../../shared/types'

export function comicErrorMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err))
    .replace(/^Error invoking remote method '[^']+': (?:[A-Za-z0-9_]*Error: )?/, '')
    .trim()
}

type ImportState = {
  phase: 'idle' | 'importing' | 'downloading' | 'done' | 'error'
  target?: 'shelf' | 'download'
  result?: ComicImportUrlResult
  progress?: ComicCacheProgressEvent
  error?: string
}

export function useComicImport(
  key: string | null,
  onImported: (result: ComicImportUrlResult) => void | Promise<void>,
  onNotice?: (message: string) => void
) {
  const [state, setState] = useState<ImportState>({ phase: 'idle' })
  const generation = useRef(0)
  const progressOff = useRef<(() => void) | null>(null)
  const busy = state.phase === 'importing' || state.phase === 'downloading'

  useLayoutEffect(() => {
    setState({ phase: 'idle' })
    return () => {
      generation.current++
      progressOff.current?.()
      progressOff.current = null
    }
  }, [key])

  async function start(download: boolean, create: () => Promise<ComicImportUrlResult>) {
    if (!key || busy) return
    const run = ++generation.current
    const current = () => run === generation.current
    let result = state.result
    try {
      if (!result) {
        setState({ phase: 'importing', target: download ? 'download' : 'shelf' })
        result = await create()
        if (!current()) return
        await onImported(result)
        if (!current()) return
      }
      if (!download) {
        setState({ phase: 'done', result })
        return
      }
      const docId = result.doc.id
      setState({ phase: 'downloading', result, progress: undefined })
      progressOff.current = window.api.onComicCacheProgress((progress) => {
        if (current() && progress.docId === docId) setState(prev => ({ ...prev, progress }))
      })
      const cache = await window.api.downloadComicChapters(docId)
      if (!current()) return
      const error = cache.cancelled
        ? `已取消下载，已缓存 ${cache.cached} 页`
        : cache.failed > 0
          ? `已缓存 ${cache.cached} 页，失败 ${cache.failed} 页`
          : undefined
      setState(error ? { phase: 'error', result, error } : { phase: 'done', result })
      onNotice?.(error ?? '已离线下载')
    } catch (err) {
      if (current()) setState({ phase: 'error', result, error: comicErrorMessage(err) })
    } finally {
      if (current()) {
        progressOff.current?.()
        progressOff.current = null
      }
    }
  }

  return { ...state, busy, start }
}
