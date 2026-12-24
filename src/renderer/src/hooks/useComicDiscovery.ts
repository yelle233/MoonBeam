import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type {
  ComicDiscoveryPage,
  ComicImportUrlResult,
  ComicSourceSummary,
  CustomComicSourceRecord,
  DocumentRecord,
  OpdsLibraryRecord,
  SuwayomiServerRecord
} from '../../../shared/types'
import { mergeThumbnailCache, runThumbnailQueue, type ThumbnailTask } from '../../../shared/comics/thumbnailQueue'
import { comicErrorMessage } from './useComicImport'

export interface DiscoverFocusTarget {
  targetId: string
  editOpdsLibraryId?: string
  nonce: number
}

export interface ComicDiscoverViewProps {
  active?: boolean
  pluginRevision?: number
  externalOpdsLibraries?: OpdsLibraryRecord[]
  onImported: (result: ComicImportUrlResult) => void | Promise<void>
  onOpenDoc: (doc: DocumentRecord) => void
  onManageCache?: (doc: DocumentRecord) => void
  onNotice?: (message: string) => void
  focusTarget?: DiscoverFocusTarget | null
  onOpdsLibrariesChanged?: (libs: OpdsLibraryRecord[]) => void
}

export type ManagerAddKind = 'suwayomi' | 'opds' | 'custom'

export const ALL_SOURCES_VALUE = '__all__'

export function useComicDiscovery({
  active = true,
  pluginRevision = 0,
  externalOpdsLibraries,
  focusTarget,
  onOpdsLibrariesChanged
}: ComicDiscoverViewProps) {
  const [sources, setSources] = useState<ComicSourceSummary[]>([])
  const [customSources, setCustomSources] = useState<CustomComicSourceRecord[]>([])
  const [selectedSourceId, setSelectedSourceId] = useState<string>(ALL_SOURCES_VALUE)
  const [requestedTabId, setActiveTabId] = useState<string>('')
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

  const [managerOpen, setManagerOpen] = useState(false)
  const [managerInitialTab, setManagerInitialTab] = useState<'list' | 'add'>('list')
  const [managerAddKind, setManagerAddKind] = useState<ManagerAddKind>('suwayomi')
  const [managerEditOpds, setManagerEditOpds] = useState<OpdsLibraryRecord | null>(null)
  const [suwayomiServers, setSuwayomiServers] = useState<SuwayomiServerRecord[]>([])
  const [opdsLibraries, setOpdsLibraries] = useState<OpdsLibraryRecord[]>([])
  const [sourcesLoaded, setSourcesLoaded] = useState(false)

  const [opdsSearchCap, setOpdsSearchCap] = useState<{ enabled: boolean; placeholder?: string }>({ enabled: false })
  const [opdsSearchQuery, setOpdsSearchQuery] = useState('')
  const [opdsSearchNonce, setOpdsSearchNonce] = useState(0)
  const [opdsRefreshNonce, setOpdsRefreshNonce] = useState(0)
  const [suwayomiSearchQuery, setSuwayomiSearchQuery] = useState('')
  const [suwayomiSearchNonce, setSuwayomiSearchNonce] = useState(0)
  const [suwayomiRefreshNonce, setSuwayomiRefreshNonce] = useState(0)
  const [catalogError, setCatalogError] = useState<string | null>(null)

  const requestSeqRef = useRef(0)
  const catalogSeq = useRef(0)
  const summarySeq = useRef(0)
  const opdsChangedRef = useRef(onOpdsLibrariesChanged)
  opdsChangedRef.current = onOpdsLibrariesChanged
  const lastFocusNonce = useRef<number | null>(null)
  const revisionRef = useRef(pluginRevision)
  revisionRef.current = pluginRevision
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null)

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
  const browseSource = isOpdsTarget || isSuwayomiTarget ? null : activeSource ?? discoverSources.find((s) => s.browseTabs && s.browseTabs.length > 0) ?? null
  const tabs = browseSource?.browseTabs ?? []
  const activeTabId = tabs.some((tab) => tab.id === requestedTabId) ? requestedTabId : tabs[0]?.id ?? ''

  const selectSource = useCallback((next: string) => {
    setSelectedSourceId(next || ALL_SOURCES_VALUE)
    setPage(1)
    setQueryDraft('')
    setActiveQuery('')
    setSuwayomiSearchQuery('')
    setSuwayomiSearchNonce((n) => n + 1)
    setOpdsSearchQuery('')
    setActiveTabId('')
  }, [])

  const reloadSources = useCallback(async (preferredTargetId?: string): Promise<void> => {
    const id = ++catalogSeq.current
    const summaryId = ++summarySeq.current
    const startedRevision = revisionRef.current
    try {
      const [allSummaries, customList, serverList, libraryList] = await Promise.all([
        window.api.listComicSources(),
        window.api.listCustomComicSources(),
        window.api.listSuwayomiServers(),
        window.api.listOpdsLibraries()
      ])
      if (id !== catalogSeq.current) return
      setCatalogError(null)
      setCustomSources(customList)
      setSuwayomiServers(serverList)
      setOpdsLibraries(libraryList)
      if (summaryId === summarySeq.current && startedRevision === revisionRef.current) {
        setSources(allSummaries)
        setLoadedRevision(startedRevision)
      }
      opdsChangedRef.current?.(libraryList)
      const preferredFound = preferredTargetId?.startsWith('suwayomi:')
        ? serverList.some((srv) => `suwayomi:${srv.id}` === preferredTargetId)
        : preferredTargetId?.startsWith('opds:')
          ? libraryList.some((lib) => `opds:${lib.id}` === preferredTargetId)
          : allSummaries.some((s) => s.id === preferredTargetId && (s.supportsSearch || (s.browseTabs?.length ?? 0) > 0))
      if (preferredTargetId && preferredFound) selectSource(preferredTargetId)
      setSourcesLoaded(true)
    } catch (err) {
      if (id === catalogSeq.current) throw err
    }
  }, [selectSource])

  const refreshCatalog = useCallback(() => {
    void reloadSources().catch((err) => setCatalogError(comicErrorMessage(err)))
  }, [reloadSources])

  const runBrowseOrSearch = useCallback(async () => {
    const seq = ++requestSeqRef.current
    setLoading(true)
    setErrorMsg(null)
    setSourceErrors([])
    try {
      if (activeQuery.trim()) {
        const scope = selectedSourceId === ALL_SOURCES_VALUE ? null : selectedSourceId
        const res = await window.api.searchComicSources(activeQuery.trim(), scope, page)
        if (seq !== requestSeqRef.current) return
        setPages(res.pages)
        setSourceErrors(res.errors)
        setThumbs({})
        return
      }

      if (!browseSource?.browseTabs?.length) {
        if (seq === requestSeqRef.current) setPages([])
        return
      }
      const pageRes = await window.api.browseComicSource(browseSource.id, activeTabId, page)
      if (seq !== requestSeqRef.current) return
      setPages([pageRes])
      setThumbs({})
    } catch (err) {
      if (seq === requestSeqRef.current) setErrorMsg(comicErrorMessage(err))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [activeQuery, selectedSourceId, page, browseSource, activeTabId])

  useEffect(() => {
    refreshCatalog()
    return () => {
      catalogSeq.current++
      summarySeq.current++
    }
  }, [refreshCatalog])

  useEffect(() => {
    if (!active || !sourcesLoaded || loadedRevision === pluginRevision) return
    const summaryId = ++summarySeq.current
    void window.api
      .listComicSources()
      .then((next) => {
        if (summaryId !== summarySeq.current) return
        setLoadedRevision(pluginRevision)
        setSources(next)
        setCatalogError(null)
      })
      .catch((err) => {
        if (summaryId === summarySeq.current) setCatalogError(comicErrorMessage(err))
      })
    return () => {
      if (summaryId === summarySeq.current) summarySeq.current++
    }
  }, [active, sourcesLoaded, pluginRevision, loadedRevision])

  useEffect(() => {
    if (!externalOpdsLibraries) return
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
  }, [externalOpdsLibraries])

  const canResolveTarget = sourcesLoaded ? loadedRevision === pluginRevision : Boolean(catalogError && opdsLibraries.length)

  useEffect(() => {
    if (!canResolveTarget) return
    const fallbackTarget = suwayomiServers[0]
      ? `suwayomi:${suwayomiServers[0].id}`
      : opdsLibraries[0]
        ? `opds:${opdsLibraries[0].id}`
        : ALL_SOURCES_VALUE
    const isSpecial = isSuwayomiTarget || isOpdsTarget
    const specialExists = isSuwayomiTarget ? activeSuwayomi !== null : isOpdsTarget ? activeOpdsLibrary !== null : false
    if (isSpecial && !specialExists) {
      selectSource(discoverSources.length > 0 ? ALL_SOURCES_VALUE : fallbackTarget)
      return
    }
    if (!isSpecial && discoverSources.length === 0 && fallbackTarget !== ALL_SOURCES_VALUE) {
      selectSource(fallbackTarget)
      return
    }
    if (isSpecial) {
      requestSeqRef.current++
      setErrorMsg(null)
      setLoading(false)
      return
    }
    if (discoverSources.length === 0) {
      requestSeqRef.current++
      setPages([])
      setSourceErrors([])
      setErrorMsg(null)
      setThumbs({})
      setLoading(false)
      selectSource(ALL_SOURCES_VALUE)
      return
    }
    if (selectedSourceId !== ALL_SOURCES_VALUE && !discoverSources.some((s) => s.id === selectedSourceId)) {
      requestSeqRef.current++
      setPages([])
      setThumbs({})
      selectSource(ALL_SOURCES_VALUE)
      return
    }
    void runBrowseOrSearch()
  }, [discoverSources, selectedSourceId, runBrowseOrSearch, opdsLibraries, suwayomiServers, canResolveTarget, isSuwayomiTarget, isOpdsTarget, activeSuwayomi, activeOpdsLibrary, selectSource])

  useEffect(() => {
    if (!focusTarget || focusTarget.nonce === lastFocusNonce.current) return
    const editLib = focusTarget.editOpdsLibraryId
      ? opdsLibraries.find((lib) => lib.id === focusTarget.editOpdsLibraryId)
      : undefined
    if (focusTarget.editOpdsLibraryId && !editLib) return
    lastFocusNonce.current = focusTarget.nonce
    selectSource(focusTarget.targetId)
    if (editLib) {
      setManagerEditOpds(editLib)
      setManagerInitialTab('add')
      setManagerAddKind('opds')
      setManagerOpen(true)
    }
  }, [focusTarget, opdsLibraries, selectSource])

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

  const hasDiscoverSources = discoverSources.length > 0
  const nonCustomDiscoverSources = useMemo(() => discoverSources.filter((s) => !s.customKind), [discoverSources])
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

  const openManager = (tab: 'list' | 'add', kind: ManagerAddKind = 'suwayomi'): void => {
    setManagerEditOpds(null)
    setManagerInitialTab(tab)
    setManagerAddKind(kind)
    setManagerOpen(true)
  }

  const selectTab = (tabId: string): void => {
    setActiveTabId(tabId)
    setPage(1)
  }

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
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
  }

  const clearSearch = (): void => {
    setQueryDraft('')
    setActiveQuery('')
    setPage(1)
    setSuwayomiSearchQuery('')
    setSuwayomiSearchNonce((n) => n + 1)
    setOpdsSearchQuery('')
    setOpdsSearchNonce((n) => n + 1)
  }

  const refresh = (): void => {
    if (isSuwayomiTarget) {
      setSuwayomiRefreshNonce((n) => n + 1)
      return
    }
    if (isOpdsTarget) {
      setOpdsRefreshNonce((n) => n + 1)
      return
    }
    void runBrowseOrSearch()
  }

  return {
    selectedSourceId,
    sourceOptions,
    selectSource,
    isOpdsTarget,
    isSuwayomiTarget,
    activeOpdsLibrary,
    activeSuwayomi,
    totalSourceCount,
    hasAnyBrowsableTarget,
    sourcesLoaded,
    browseSource,
    activeTabId,
    selectTab,
    page,
    setPage,
    hasNextPage,
    queryDraft,
    setQueryDraft,
    activeQuery,
    searchDisabled,
    submitSearch,
    clearSearch,
    refresh,
    retry: catalogError ? refreshCatalog : refresh,
    opdsSearchCap,
    loading,
    errorMsg: catalogError ?? errorMsg,
    sourceErrors,
    allItems,
    thumbs,
    openManager,
    manager: {
      open: active && managerOpen,
      onClose: () => setManagerOpen(false),
      initialTab: managerInitialTab,
      initialAddKind: managerAddKind,
      editingOpds: managerEditOpds,
      suwayomiServers,
      opdsLibraries,
      customSources,
      nonCustomDiscoverSources,
      onChanged: reloadSources
    },
    opds: {
      searchQuery: opdsSearchQuery,
      searchNonce: opdsSearchNonce,
      refreshNonce: opdsRefreshNonce,
      onSearchCapabilityChange: setOpdsSearchCap
    },
    suwayomi: {
      searchQuery: suwayomiSearchQuery,
      searchNonce: suwayomiSearchNonce,
      refreshNonce: suwayomiRefreshNonce
    }
  }
}
