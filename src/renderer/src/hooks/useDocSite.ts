import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { DocSite, DocumentEvidence, DocumentRecord, SiteNeighbors } from '../../../shared/types'
import type { ShelfLinkImport } from '../components/BookshelfControls'
import type { SiteSearchHit } from '../components/SiteNavigation'

// crypto.randomUUID exists only in secure contexts; the WebView can be served without it.
function safeRandomUuid(): string {
  const native = globalThis.crypto?.randomUUID?.()
  if (native) return native
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export type EvidenceJumpResult = { ok: boolean; reason?: 'removed' | 'changed' }
export interface EvidenceJumpTarget {
  docId: string
  evidence: DocumentEvidence
  nonce: number
}
export interface UseDocSiteOptions {
  activeDoc: DocumentRecord | null
  activeDocIdRef: MutableRefObject<string | null>
  openDocRef: MutableRefObject<(doc: DocumentRecord) => Promise<void>>
  setPdfPageJump: Dispatch<SetStateAction<{ page: number; nonce: number } | null>>
  showToast: (message: string) => void
}

export function useDocSite({ activeDoc, activeDocIdRef, openDocRef, setPdfPageJump, showToast }: UseDocSiteOptions) {
  const [sites, setSites] = useState<DocSite[]>([])
  const [siteImport, setSiteImport] = useState<ShelfLinkImport | null>(null)
  const [syncingSites, setSyncingSites] = useState<Set<string>>(() => new Set())
  const [cachingSites, setCachingSites] = useState<Set<string>>(() => new Set())
  const [activeChunkIndex, setActiveChunkIndex] = useState<number | undefined>(undefined)
  const [siteNeighbors, setSiteNeighbors] = useState<SiteNeighbors | null>(null)
  const [evidenceJumpTarget, setEvidenceJumpTarget] = useState<EvidenceJumpTarget | null>(null)

  const evidenceNonceRef = useRef(0)
  const pendingEvidenceJumpRef = useRef<(EvidenceJumpTarget & { resolve: (r: EvidenceJumpResult) => void }) | null>(null)
  const activeEvidenceResolveRef = useRef<{ nonce: number; resolve: (r: EvidenceJumpResult) => void } | null>(null)
  const activeSite = activeDoc?.siteId ? sites.find((s) => s.id === activeDoc.siteId) : undefined

  const patchSite = useCallback((siteId: string, patch: Partial<DocSite>) => {
    setSites((prev) => prev.map((s) => (s.id === siteId ? { ...s, ...patch } : s)))
  }, [])

  const runToggleTask = useCallback(
    async (
      activeSet: Set<string>,
      setActiveSet: Dispatch<SetStateAction<Set<string>>>,
      siteId: string,
      onCancel: () => Promise<void>,
      onRun: () => Promise<void>
    ) => {
      try {
        if (activeSet.has(siteId)) {
          await onCancel()
          return
        }
        setActiveSet((prev) => new Set(prev).add(siteId))
        try { await onRun() } finally {
          setActiveSet((prev) => {
            const next = new Set(prev)
            next.delete(siteId)
            return next
          })
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    },
    [showToast]
  )

  useEffect(() => window.api.onSiteProgress((site) => {
    setSites((prev) => [...prev.filter((s) => s.id !== site.id), site])
  }), [])

  useEffect(() => {
    if (!activeDoc?.siteId) { setSiteNeighbors(null); return }
    let active = true
    void window.api.getSiteNeighbors(activeDoc.id).then(
      (v) => { if (active) setSiteNeighbors(v) },
      () => { if (active) setSiteNeighbors(null) }
    )
    return () => { active = false }
  }, [activeDoc?.id, activeDoc?.siteId, activeSite?.readyCount, activeSite?.revision])

  const resetSiteReader = useCallback(() => {
    setActiveChunkIndex(undefined)
    setEvidenceJumpTarget(null)
    activeEvidenceResolveRef.current?.resolve({ ok: false, reason: 'changed' })
    activeEvidenceResolveRef.current = null
  }, [])

  const abortPendingEvidenceJump = useCallback((exceptDocId?: string) => {
    const pending = pendingEvidenceJumpRef.current
    if (pending && (exceptDocId === undefined || pending.docId !== exceptDocId)) {
      pending.resolve({ ok: false, reason: 'changed' })
      pendingEvidenceJumpRef.current = null
    }
  }, [])

  const flushPendingEvidenceJump = useCallback((docId: string) => {
    const pending = pendingEvidenceJumpRef.current
    if (pending?.docId === docId) {
      pendingEvidenceJumpRef.current = null
      activeEvidenceResolveRef.current = { nonce: pending.nonce, resolve: pending.resolve }
      setEvidenceJumpTarget({ docId: pending.docId, evidence: pending.evidence, nonce: pending.nonce })
    }
  }, [])

  const markSitePageOpened = useCallback((doc: DocumentRecord, openedAt: number) => {
    if (doc.siteId && !doc.sourceRemoved) {
      patchSite(doc.siteId, { openPageId: doc.id, openPageTitle: doc.title, lastOpenedAt: openedAt })
    }
  }, [patchSite])

  const refreshSites = useCallback(async (toastOnError?: string) => {
    try {
      const list = await window.api.listDocSites()
      setSites(list)
      return list
    } catch {
      if (toastOnError) showToast(toastOnError)
      return undefined
    }
  }, [showToast])

  const cacheSiteAssets = useCallback((site: DocSite) => runToggleTask(
    cachingSites, setCachingSites, site.id,
    () => window.api.cancelSiteAssetCache(site.id),
    async () => {
      const res = await window.api.cacheSiteAssets(site.id)
      patchSite(res.site.id, res.site)
      showToast(
        res.cancelled ? `已暂停缓存《${site.title}》，已离线保存 ${res.cached} 张图片`
          : res.failed > 0 ? `《${site.title}》已离线缓存 ${res.cached} 张图片（${res.failed} 张远端图片不可用）`
            : `《${site.title}》全部图片已离线缓存`
      )
    }
  ), [cachingSites, patchSite, runToggleTask, showToast])

  const syncSite = useCallback((site: DocSite) => runToggleTask(
    syncingSites, setSyncingSites, site.id,
    () => window.api.cancelSiteSync(site.id),
    async () => {
      const updated = await window.api.resyncSite(site.id)
      showToast(updated.revision === site.revision ? '站点已是最新版本' : '站点同步完成')
    }
  ), [syncingSites, runToggleTask, showToast])

  const importSiteUrl = useCallback(async (url: string) => {
    const id = safeRandomUuid()
    setSiteImport({ id, url, cancelling: false, activity: { phase: 'queued' } })
    try {
      const site = await window.api.importSiteUrl(url, id, (activity) =>
        setSiteImport((cur) => (cur?.id === id && !cur.cancelling ? { ...cur, activity } : cur))
      )
      if (!site) {
        setSites(await window.api.listDocSites())
        showToast('已取消添加')
        return false
      }
      setSites((prev) => (prev.some((s) => s.id === site.id) ? prev.map((s) => (s.id === site.id ? site : s)) : [site, ...prev]))
      showToast(`文档站《${site.title}》已导入`)
      return true
    } finally {
      setSiteImport(null)
    }
  }, [showToast])

  const cancelSiteImport = useCallback(async () => {
    if (!siteImport || siteImport.cancelling) return
    const { id } = siteImport
    setSiteImport((cur) => (cur?.id === id ? { ...cur, cancelling: true } : cur))
    try {
      await window.api.cancelSiteImport(id)
    } catch (error) {
      setSiteImport((cur) => (cur?.id === id ? { ...cur, cancelling: false } : cur))
      showToast(String(error))
    }
  }, [siteImport, showToast])

  const toggleSiteFavorite = useCallback((site: DocSite) => {
    const next = !site.isFavorite
    void window.api.setDocumentFavorite(site.id, next, 'site').then(
      () => { patchSite(site.id, { isFavorite: next }); showToast(next ? '文档站已添加到收藏' : '已取消收藏') },
      () => showToast('无法更新收藏')
    )
  }, [patchSite, showToast])

  const deleteSite = useCallback(async (siteId: string) => {
    await window.api.deleteSite(siteId)
    setSites((prev) => prev.filter((s) => s.id !== siteId))
    showToast('已删除文档站')
    requestAnimationFrame(() => document.getElementById('bookshelf-title')?.focus())
  }, [showToast])

  const updateSiteCover = useCallback((siteId: string, coverId: string | null) => patchSite(siteId, { coverId }), [patchSite])
  const updateSiteFavorite = useCallback((siteId: string, isFavorite: boolean) => patchSite(siteId, { isFavorite }), [patchSite])
  const updateSiteTitle = useCallback((siteId: string, title: string) => patchSite(siteId, { title }), [patchSite])

  const handleEvidenceJumpResult = useCallback((nonce: number, result: EvidenceJumpResult) => {
    if (activeEvidenceResolveRef.current?.nonce === nonce) {
      activeEvidenceResolveRef.current.resolve(result)
      activeEvidenceResolveRef.current = null
    }
  }, [])

  const handleJumpToEvidence = useCallback(async (ev: DocumentEvidence): Promise<EvidenceJumpResult> => {
    if (ev.pageNumber != null && !ev.docId) {
      setPdfPageJump({ page: ev.pageNumber, nonce: Date.now() })
      return { ok: true }
    }
    if (!ev.docId) return { ok: false, reason: 'removed' }

    pendingEvidenceJumpRef.current?.resolve({ ok: false, reason: 'changed' })
    pendingEvidenceJumpRef.current = null
    activeEvidenceResolveRef.current?.resolve({ ok: false, reason: 'changed' })
    activeEvidenceResolveRef.current = null

    const targetDoc = (await window.api.getDocument(ev.docId)) ?? (activeDocIdRef.current === ev.docId ? activeDoc : null)
    if (!targetDoc || targetDoc.sourceRemoved || !targetDoc.filePath) return { ok: false, reason: 'removed' }
    if (targetDoc.format === 'pdf') {
      if (targetDoc.id !== activeDocIdRef.current) await openDocRef.current(targetDoc)
      if (ev.pageNumber != null) setPdfPageJump({ page: ev.pageNumber, nonce: Date.now() })
      return { ok: true }
    }

    const nonce = ++evidenceNonceRef.current
    return new Promise((resolve) => {
      if (targetDoc.id === activeDocIdRef.current) {
        activeEvidenceResolveRef.current = { nonce, resolve }
        setEvidenceJumpTarget({ docId: targetDoc.id, evidence: ev, nonce })
        return
      }
      pendingEvidenceJumpRef.current = { docId: targetDoc.id, evidence: ev, nonce, resolve }
      const abortIfStale = () => {
        if (pendingEvidenceJumpRef.current?.nonce === nonce) {
          pendingEvidenceJumpRef.current = null
          resolve({ ok: false, reason: 'changed' })
        }
      }
      void openDocRef.current(targetDoc).then(() => {
        if (activeDocIdRef.current !== targetDoc.id) abortIfStale()
      }, abortIfStale)
    })
  }, [activeDoc, activeDocIdRef, openDocRef, setPdfPageJump])

  const handleOpenSiteSearchHit = useCallback((hit: SiteSearchHit) => {
    void handleJumpToEvidence({
      index: 0, docId: hit.docId, docTitle: hit.docTitle, chunkIndex: hit.chunkIndex,
      pageNumber: hit.pageNumber, headingPath: hit.headingPath,
      label: hit.headingPath ? `${hit.docTitle} · ${hit.headingPath}` : hit.docTitle,
      excerpt: hit.content.slice(0, 180)
    })
  }, [handleJumpToEvidence])

  return {
    sites, setSites, activeSite, siteImport, syncingSites, cachingSites, activeChunkIndex, setActiveChunkIndex,
    siteNeighbors, evidenceJumpTarget, resetSiteReader, abortPendingEvidenceJump, flushPendingEvidenceJump,
    markSitePageOpened, refreshSites, cacheSiteAssets, syncSite, importSiteUrl, cancelSiteImport,
    toggleSiteFavorite, deleteSite, updateSiteCover, updateSiteFavorite, updateSiteTitle,
    handleEvidenceJumpResult, handleJumpToEvidence, handleOpenSiteSearchHit
  }
}
