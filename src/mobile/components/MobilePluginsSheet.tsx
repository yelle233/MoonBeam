import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Github,
  Loader2,
  Puzzle,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import {
  comparePluginSemver,
  extractGithubRepoFromUrl,
  getPluginClassification,
  PLUGIN_CATEGORIES,
  PLUGIN_PERMISSION_META,
  PLUGIN_PLATFORMS,
  resolvePluginHomepageUrl
} from '../../shared/plugins'
import type { PluginCategory } from '../../shared/plugins'
import { PluginPanel } from '../../renderer/src/components/PluginPanel'
import type { RegisteredPluginPanel } from '../../renderer/src/engine/pluginRuntime'
import type { DocumentRecord, NoteRecord } from '../../shared/types'
import { MobileBottomSheet } from './MobileBottomSheet'
import { Settings2 } from 'lucide-react'
import type {
  InstalledPluginRecord,
  MarketplacePluginEntry,
  PluginPermission,
  PluginUpdateCheckItem
} from '../../shared/types'
import { registerMobileBackHandler } from '../nativeBridge'
import { MobileSelect } from './MobileSelect'

type SubView = 'installed' | 'market'
type StatusFilter = 'all' | 'not-installed' | 'installed' | 'updatable'
type SortMode = 'default' | 'stars' | 'updated' | 'name'

const PAGE_SIZE = 12

const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'default', label: '默认排序' },
  { value: 'stars', label: '最多 Star' },
  { value: 'updated', label: '最近更新' },
  { value: 'name', label: '名称排序' }
]

function permissionLabel(perm: PluginPermission): string {
  return PLUGIN_PERMISSION_META[perm]?.label ?? perm
}

function permissionDesc(perm: PluginPermission): string {
  return PLUGIN_PERMISSION_META[perm]?.description ?? ''
}

interface MobilePluginsSheetProps {
  open: boolean
  onClose: () => void
  onNotice: (msg: string) => void
  onPluginsChanged: () => void
  appVersion: string
  pluginSettingsPanels?: RegisteredPluginPanel[]
  activeDoc?: DocumentRecord | null
  notes?: NoteRecord[]
}

export const MobilePluginsSheet: React.FC<MobilePluginsSheetProps> = ({
  open,
  onClose,
  onNotice,
  onPluginsChanged,
  appVersion,
  pluginSettingsPanels = [],
  activeDoc = null,
  notes = []
}) => {
  const [view, setView] = useState<SubView>('installed')
  const [categoryFilter, setCategoryFilter] = useState<'all' | PluginCategory>('all')
  const [settingsPanelPluginId, setSettingsPanelPluginId] = useState<string | null>(null)
  const coverCacheRef = useRef<Map<string, string>>(new Map())
  const inflightCoversRef = useRef<Set<string>>(new Set())
  const [, forceCoverTick] = useState(0)

  useEffect(() => {
    if (open) {
      coverCacheRef.current.clear()
      inflightCoversRef.current.clear()
    }
  }, [open])

  const pluginCoverUrl = useCallback((pluginId: string, marketplace: boolean): string | null | undefined => {
    const key = `${marketplace ? 'm' : 'i'}:${pluginId}`
    if (coverCacheRef.current.has(key)) return coverCacheRef.current.get(key)
    if (inflightCoversRef.current.has(key)) return undefined
    inflightCoversRef.current.add(key)
    void window.api.readPluginCover(pluginId, marketplace).then((url) => {
      if (url) {
        coverCacheRef.current.set(key, url)
        forceCoverTick((v) => v + 1)
      }
    }).catch(() => undefined).finally(() => {
      inflightCoversRef.current.delete(key)
    })
    return undefined
  }, [])

  const renderCover = (pluginId: string, marketplace: boolean): React.ReactNode => {
    const url = pluginCoverUrl(pluginId, marketplace)
    if (!url) {
      return (
        <div className="m-plugin-cover is-placeholder">
          <Puzzle size={18} />
        </div>
      )
    }
    return (
      <div className="m-plugin-cover">
        <img src={url} alt="" loading="lazy" />
      </div>
    )
  }

  const platformBadges = (plugin: { categories?: PluginCategory[]; platforms?: Array<keyof typeof PLUGIN_PLATFORMS>; isDesktopOnly?: boolean; tags?: string[] }): React.ReactNode => {
    const cls = getPluginClassification(plugin)
    return (
      <>
        {cls.platforms.map((pf) => (
          <span key={pf} className="m-plugin-platform-badge">{PLUGIN_PLATFORMS[pf]}</span>
        ))}
      </>
    )
  }
  const [installed, setInstalled] = useState<InstalledPluginRecord[]>([])
  const [marketEntries, setMarketEntries] = useState<MarketplacePluginEntry[]>([])
  const [marketError, setMarketError] = useState<string | null>(null)
  const [marketLoaded, setMarketLoaded] = useState(false)
  const [updateMap, setUpdateMap] = useState<Record<string, PluginUpdateCheckItem>>({})
  const [checkingAll, setCheckingAll] = useState(false)
  const [checkingId, setCheckingId] = useState<string | null>(null)
  const [updatingIds, setUpdatingIds] = useState<Set<string>>(new Set())
  const [updatingAll, setUpdatingAll] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [opMsg, setOpMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [installSearch, setInstallSearch] = useState('')
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)
  const [pendingPerms, setPendingPerms] = useState<{ pluginId: string; pluginName: string; newPermissions: PluginPermission[] } | null>(null)

  const [marketSearch, setMarketSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sortMode, setSortMode] = useState<SortMode>('default')
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [showDesktopOnly, setShowDesktopOnly] = useState(false)
  const [page, setPage] = useState(0)
  const [detailEntry, setDetailEntry] = useState<MarketplacePluginEntry | null>(null)
  const [githubInput, setGithubInput] = useState('')
  const [githubOpen, setGithubOpen] = useState(false)
  const [githubBusy, setGithubBusy] = useState(false)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!open) return
    return registerMobileBackHandler(() => {
      if (detailEntry) {
        setDetailEntry(null)
        return true
      }
      onClose()
      return true
    })
  }, [open, detailEntry, onClose])

  const reloadInstalled = useCallback(async () => {
    const list = await window.api.listPlugins().catch(() => [])
    if (mountedRef.current) setInstalled(list)
    return list
  }, [])

  const loadMarketplace = useCallback(async () => {
    const res = await window.api.fetchPluginMarketplace().catch(() => null)
    if (!mountedRef.current) return
    if (res) {
      setMarketEntries(res.entries)
      setMarketError(res.error ?? null)
    } else {
      setMarketError('无法加载插件市场')
    }
    setMarketLoaded(true)
  }, [])

  useEffect(() => {
    if (!open) return
    setOpMsg(null)
    void reloadInstalled()
    if (!marketLoaded) void loadMarketplace()
  }, [open, reloadInstalled, loadMarketplace, marketLoaded])

  const homepageFor = useCallback(
    (rec: InstalledPluginRecord): string | null => {
      const direct = resolvePluginHomepageUrl({ homepage: rec.homepage, repo: rec.repo })
      if (direct) return direct
      const match = marketEntries.find((e) => e.id === rec.manifest.id)
      if (match) return resolvePluginHomepageUrl({ homepage: match.homepage, repo: match.repo })
      return null
    },
    [marketEntries]
  )

  const applyUpdateMap = useCallback((items: Record<string, PluginUpdateCheckItem>) => {
    setUpdateMap(items)
  }, [])

  const handleCheckAll = useCallback(async () => {
    if (checkingAll) return
    setCheckingAll(true)
    setOpMsg(null)
    try {
      const res = await window.api.checkPluginUpdates()
      if (!mountedRef.current) return
      applyUpdateMap(res.items)
      const values = Object.values(res.items)
      const updatable = values.filter((i) => i.status === 'update-available').length
      const errors = values.filter((i) => i.status === 'error').length
      if (res.marketplaceFromFallback && res.marketplaceError) {
        setOpMsg({ ok: false, text: res.marketplaceError })
      } else if (updatable === 0 && errors > 0) {
        setOpMsg({ ok: false, text: `检查完成，${errors} 个插件检查失败` })
      } else if (updatable === 0) {
        setOpMsg({ ok: true, text: '所有可检查插件均为最新版本' })
      } else {
        setOpMsg({ ok: true, text: `发现 ${updatable} 个插件有新版本` })
      }
    } catch (err) {
      if (mountedRef.current) {
        setOpMsg({ ok: false, text: err instanceof Error ? err.message : '检查更新失败' })
      }
    } finally {
      if (mountedRef.current) setCheckingAll(false)
    }
  }, [checkingAll, applyUpdateMap])

  const handleCheckOne = useCallback(
    async (pluginId: string) => {
      if (checkingId) return
      setCheckingId(pluginId)
      try {
        const res = await window.api.checkPluginUpdates(pluginId)
        if (!mountedRef.current) return
        setUpdateMap((prev) => ({ ...prev, ...res.items }))
        const item = res.items[pluginId]
        if (item?.status === 'up-to-date') onNotice('已是最新版本')
        else if (item?.status === 'update-available') onNotice(`发现新版本 v${item.latestVersion}`)
        else if (item?.status === 'error') onNotice(item.error || '检查失败')
      } catch (err) {
        onNotice(err instanceof Error ? err.message : '检查更新失败')
      } finally {
        if (mountedRef.current) setCheckingId(null)
      }
    },
    [checkingId, onNotice]
  )

  const doUpdate = useCallback(
    async (pluginId: string): Promise<boolean> => {
      try {
        await window.api.updatePlugin(pluginId)
        return true
      } catch (err) {
        onNotice(err instanceof Error ? err.message : '更新失败')
        return false
      }
    },
    [onNotice]
  )

  const handleUpdateOne = useCallback(
    async (pluginId: string) => {
      if (updatingIds.has(pluginId)) return
      setUpdatingIds((prev) => new Set(prev).add(pluginId))
      try {
        const item = updateMap[pluginId]
        if (item?.newPermissions && item.newPermissions.length > 0) {
          const pluginName =
            item.marketEntry?.name ??
            installed.find((r) => r.manifest.id === pluginId)?.manifest.name ??
            pluginId
          setPendingPerms({ pluginId, pluginName, newPermissions: item.newPermissions })
          return
        }
        const ok = await doUpdate(pluginId)
        if (ok && mountedRef.current) {
          onNotice('插件已更新')
          await reloadInstalled()
          onPluginsChanged()
          setUpdateMap((prev) => {
            const next = { ...prev }
            delete next[pluginId]
            return next
          })
        }
      } finally {
        if (mountedRef.current) {
          setUpdatingIds((prev) => {
            const next = new Set(prev)
            next.delete(pluginId)
            return next
          })
        }
      }
    },
    [updatingIds, updateMap, installed, doUpdate, reloadInstalled, onPluginsChanged, onNotice]
  )

  const updatableIds = useMemo(
    () =>
      Object.values(updateMap)
        .filter((i) => i.status === 'update-available')
        .map((i) => i.pluginId),
    [updateMap]
  )

  const handleUpdateAll = useCallback(async () => {
    if (updatingAll || updatableIds.length === 0) return
    setUpdatingAll(true)
    let updatedCount = 0
    try {
      for (const id of updatableIds) {
        const item = updateMap[id]
        if (item?.newPermissions && item.newPermissions.length > 0) continue
        const ok = await doUpdate(id)
        if (ok) {
          updatedCount += 1
          setUpdateMap((prev) => {
            const next = { ...prev }
            delete next[id]
            return next
          })
        }
      }
      if (updatedCount > 0) {
        onNotice(`已更新 ${updatedCount} 个插件`)
        onPluginsChanged()
      }
    } finally {
      if (updatedCount > 0) await reloadInstalled()
      if (mountedRef.current) setUpdatingAll(false)
    }
  }, [updatingAll, updatableIds, updateMap, doUpdate, reloadInstalled, onPluginsChanged, onNotice])

  const handleToggleEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      try {
        const list = await window.api.setPluginEnabled(pluginId, enabled)
        if (mountedRef.current) setInstalled(list)
        onPluginsChanged()
      } catch (err) {
        onNotice(err instanceof Error ? err.message : '切换插件状态失败')
      }
    },
    [onPluginsChanged, onNotice]
  )

  const handleUninstall = useCallback(
    async (pluginId: string) => {
      setBusyId(pluginId)
      try {
        const list = await window.api.uninstallPlugin(pluginId)
        if (mountedRef.current) setInstalled(list)
        setConfirmUninstallId(null)
        onPluginsChanged()
        onNotice('已卸载插件')
      } catch (err) {
        onNotice(err instanceof Error ? err.message : '卸载失败')
      } finally {
        if (mountedRef.current) setBusyId(null)
      }
    },
    [onPluginsChanged, onNotice]
  )

  const handleInstallLocal = useCallback(async () => {
    try {
      const rec = await window.api.installLocalPluginDialog()
      if (rec) {
        await reloadInstalled()
        onPluginsChanged()
        onNotice(`已安装插件「${rec.manifest.name}」`)
      }
    } catch (err) {
      onNotice(err instanceof Error ? err.message : '安装失败')
    }
  }, [reloadInstalled, onPluginsChanged, onNotice])

  const installEntry = useCallback(
    async (entry: MarketplacePluginEntry) => {
      setBusyId(entry.id)
      try {
        await window.api.installMarketplacePlugin(entry)
        await reloadInstalled()
        onPluginsChanged()
        onNotice(`已安装插件「${entry.name}」`)
        setDetailEntry(null)
      } catch (err) {
        onNotice(err instanceof Error ? err.message : '安装失败')
      } finally {
        if (mountedRef.current) setBusyId(null)
      }
    },
    [reloadInstalled, onPluginsChanged, onNotice]
  )

  const handleInstallGithub = useCallback(async () => {
    const input = githubInput.trim()
    if (!input || githubBusy) return
    setGithubBusy(true)
    try {
      const rec = await window.api.installGithubPlugin(input)
      await reloadInstalled()
      onPluginsChanged()
      onNotice(`已安装插件「${rec.manifest.name}」`)
      setGithubInput('')
      setGithubOpen(false)
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'GitHub 安装失败')
    } finally {
      if (mountedRef.current) setGithubBusy(false)
    }
  }, [githubInput, githubBusy, reloadInstalled, onPluginsChanged, onNotice])

  // ---------- installed view data ----------
  const filteredInstalled = useMemo(() => {
    const q = installSearch.trim().toLowerCase()
    if (!q) return installed
    return installed.filter(
      (rec) =>
        rec.manifest.name.toLowerCase().includes(q) ||
        rec.manifest.id.toLowerCase().includes(q) ||
        (rec.manifest.description ?? '').toLowerCase().includes(q)
    )
  }, [installed, installSearch])

  // ---------- market view data ----------
  const allTags = useMemo(() => {
    const tags = new Set<string>()
    for (const e of marketEntries) for (const t of e.tags ?? []) tags.add(t)
    return Array.from(tags).slice(0, 12)
  }, [marketEntries])

  const installedIds = useMemo(() => new Set(installed.map((r) => r.manifest.id)), [installed])

  const filteredMarket = useMemo(() => {
    const q = marketSearch.trim().toLowerCase()
    let list = marketEntries.filter((e) => {
      if (!showDesktopOnly && e.isDesktopOnly) return false
      if (activeTag && !(e.tags ?? []).includes(activeTag)) return false
      if (categoryFilter !== 'all' && !getPluginClassification(e).categories.includes(categoryFilter)) return false
      if (q) {
        const hay = `${e.name} ${e.description} ${e.author} ${(e.tags ?? []).join(' ')} ${e.id}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (statusFilter === 'installed' && !installedIds.has(e.id)) return false
      if (statusFilter === 'not-installed' && installedIds.has(e.id)) return false
      if (statusFilter === 'updatable') {
        const item = updateMap[e.id]
        const rec = installed.find((r) => r.manifest.id === e.id)
        const updatable =
          item?.status === 'update-available' ||
          (rec ? comparePluginSemver(e.version, rec.manifest.version) > 0 : false)
        if (!updatable) return false
      }
      return true
    })
    if (sortMode === 'stars') {
      list = [...list].sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0))
    } else if (sortMode === 'updated') {
      list = [...list].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    } else if (sortMode === 'name') {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    }
    return list
  }, [marketEntries, marketSearch, statusFilter, sortMode, activeTag, categoryFilter, showDesktopOnly, installedIds, updateMap, installed])

  const pageCount = Math.max(1, Math.ceil(filteredMarket.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageEntries = filteredMarket.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)

  useEffect(() => {
    setPage(0)
  }, [marketSearch, statusFilter, sortMode, activeTag, showDesktopOnly])

  const updateStatusBadge = (pluginId: string, currentVersion: string): React.ReactNode => {
    const item = updateMap[pluginId]
    if (item) {
      if (item.status === 'update-available') {
        return <span className="m-plugin-badge is-updatable">可更新 v{item.latestVersion}</span>
      }
      if (item.status === 'up-to-date') return <span className="m-plugin-badge is-latest">已是最新</span>
      if (item.status === 'error') return <span className="m-plugin-badge is-error">检查失败</span>
      if (item.status === 'unsupported') return <span className="m-plugin-badge">本地插件</span>
    }
    const market = marketEntries.find((e) => e.id === pluginId)
    if (!market) return <span className="m-plugin-badge">本地插件</span>
    if (comparePluginSemver(market.version, currentVersion) > 0) {
      return <span className="m-plugin-badge is-updatable">可更新 v{market.version}</span>
    }
    return null
  }

  if (!open) return null

  const renderUpdateSummary = (): React.ReactNode => {
    if (updatableIds.length === 0) return null
    return (
      <div className="m-plugin-update-banner">
        <span>发现 {updatableIds.length} 个插件有新版本</span>
        <button
          type="button"
          className="m-btn m-btn-primary m-btn-sm"
          disabled={updatingAll}
          onClick={() => void handleUpdateAll()}
        >
          {updatingAll ? '更新中…' : '全部更新'}
        </button>
      </div>
    )
  }

  const renderPermConfirm = (): React.ReactNode => {
    if (!pendingPerms) return null
    const rec = installed.find((r) => r.manifest.id === pendingPerms.pluginId)
    return (
      <div className="m-card-elevated" style={{ marginBottom: 12, borderLeft: '3.5px solid var(--accent)' }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>「{pendingPerms.pluginName}」新版本请求新增权限</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
          {pendingPerms.newPermissions.map((perm) => (
            <div key={perm} className="m-perm-item">
              <span className="m-perm-label">{permissionLabel(perm)}</span>
              <span className="m-perm-desc">{permissionDesc(perm)}</span>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="m-btn m-btn-secondary m-btn-sm"
            style={{ flex: 1 }}
            onClick={() => setPendingPerms(null)}
          >
            取消
          </button>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-sm"
            style={{ flex: 1 }}
            disabled={!rec}
            onClick={() => {
              const id = pendingPerms.pluginId
              setPendingPerms(null)
              void (async () => {
                const ok = await doUpdate(id)
                if (ok) {
                  onNotice('插件已更新')
                  await reloadInstalled()
                  onPluginsChanged()
                  setUpdateMap((prev) => {
                    const next = { ...prev }
                    delete next[id]
                    return next
                  })
                }
              })()
            }}
          >
            同意并更新
          </button>
        </div>
      </div>
    )
  }

  const renderInstalledCard = (rec: InstalledPluginRecord): React.ReactNode => {
    const item = updateMap[rec.manifest.id]
    const homepage = homepageFor(rec)
    const busy = busyId === rec.manifest.id || updatingIds.has(rec.manifest.id)
    return (
      <div key={rec.manifest.id} className="m-plugin-card">
        <div className="m-plugin-card-head">
          {renderCover(rec.manifest.id, false)}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="m-plugin-card-title-row">
              <span className="m-plugin-name">{rec.manifest.name}</span>
              <span className="m-plugin-version">v{rec.manifest.version}</span>
              {updateStatusBadge(rec.manifest.id, rec.manifest.version)}
            </div>
            <div className="m-plugin-sub">
              {rec.manifest.author || 'Community'}
              {rec.manifest.isDesktopOnly ? ' · 仅桌面端' : ''}
            </div>
            <div className="m-plugin-platforms">{platformBadges(rec.manifest)}</div>
          </div>
        </div>
        {rec.manifest.description && <div className="m-plugin-desc">{rec.manifest.description}</div>}
        {rec.manifest.permissions.length > 0 && (
          <div className="m-plugin-perms">
            {rec.manifest.permissions.map((perm) => (
              <span key={perm} className="m-plugin-perm-tag" title={permissionDesc(perm)}>
                {permissionLabel(perm)}
              </span>
            ))}
          </div>
        )}
        {item?.newPermissions && item.newPermissions.length > 0 && item.status === 'update-available' && (
          <div style={{ fontSize: 12, color: 'var(--accent)', marginTop: 6 }}>
            新版本新增权限：{item.newPermissions.map(permissionLabel).join('、')}
          </div>
        )}
        <div className="m-plugin-actions">
          {homepage && (
            <button
              type="button"
              className="m-icon-btn"
              aria-label="GitHub 主页"
              onClick={() => void window.api.openExternal(homepage)}
            >
              <Github size={17} />
            </button>
          )}
          {pluginSettingsPanels.some((panel) => panel.pluginId === rec.manifest.id) && (
            <button
              type="button"
              className="m-icon-btn"
              aria-label="插件设置"
              onClick={() => setSettingsPanelPluginId(rec.manifest.id)}
            >
              <Settings2 size={17} />
            </button>
          )}
          {item?.status === 'update-available' ? (
            <button
              type="button"
              className="m-btn m-btn-primary m-btn-sm"
              disabled={busy}
              onClick={() => void handleUpdateOne(rec.manifest.id)}
            >
              {updatingIds.has(rec.manifest.id) ? '更新中…' : `更新至 v${item.latestVersion}`}
            </button>
          ) : (
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm"
              disabled={busy || checkingId === rec.manifest.id}
              onClick={() => void handleCheckOne(rec.manifest.id)}
            >
              {checkingId === rec.manifest.id ? '检查中…' : '检查更新'}
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button
            type="button"
            role="switch"
            aria-checked={rec.enabled}
            aria-label={`${rec.manifest.name} 启用开关`}
            className={`m-switch ${rec.enabled ? 'active' : ''}`}
            onClick={() => void handleToggleEnabled(rec.manifest.id, !rec.enabled)}
          >
            <span className="m-switch-knob" />
          </button>
          {confirmUninstallId === rec.manifest.id ? (
            <button
              type="button"
              className="m-btn m-btn-danger m-btn-sm"
              disabled={busy}
              onClick={() => void handleUninstall(rec.manifest.id)}
            >
              确认卸载
            </button>
          ) : (
            <button
              type="button"
              className="m-icon-btn"
              aria-label="卸载"
              onClick={() => setConfirmUninstallId(rec.manifest.id)}
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
        {confirmUninstallId === rec.manifest.id && (
          <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 4 }}>
            再次点击「确认卸载」将删除该插件及其全部文件。
          </div>
        )}
      </div>
    )
  }

  const renderDetail = (): React.ReactNode => {
    const entry = detailEntry
    if (!entry) return null
    const rec = installed.find((r) => r.manifest.id === entry.id)
    const updateInfo = updateMap[entry.id]
    const latestVer =
      updateInfo?.status === 'update-available' && updateInfo.latestVersion
        ? updateInfo.latestVersion
        : entry.version
    const homepage = resolvePluginHomepageUrl({ homepage: entry.homepage, repo: entry.repo })
    const incompatible = Boolean(
      entry.minAppVersion && appVersion && comparePluginSemver(entry.minAppVersion, appVersion) > 0
    )
    const updatable = Boolean(
      rec && (updateInfo?.status === 'update-available' || comparePluginSemver(latestVer, rec.manifest.version) > 0)
    )
    const busy = busyId === entry.id
    return (
      <div className="m-plugin-detail">
        <div className="m-plugin-detail-head">
          <button type="button" className="m-icon-btn" aria-label="返回列表" onClick={() => setDetailEntry(null)}>
            <ArrowLeft size={19} />
          </button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{entry.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {entry.author || 'Community'} · v{entry.version}
              {entry.isDesktopOnly ? ' · 仅桌面端' : ''}
            </div>
          </div>
        </div>
        {rec && (
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '8px 0' }}>
            已安装 v{rec.manifest.version}
            {comparePluginSemver(latestVer, rec.manifest.version) > 0 ? ` · 最新 v${latestVer}` : ' · 已是最新'}
          </div>
        )}
        {entry.description && <div className="m-plugin-desc" style={{ margin: '10px 0' }}>{entry.description}</div>}
        {entry.minAppVersion && (
          <div style={{ fontSize: 12, color: incompatible ? 'var(--danger)' : 'var(--text-muted)', marginBottom: 8 }}>
            需要 MoonBeam v{entry.minAppVersion} 或更高版本
          </div>
        )}
        {entry.permissions.length > 0 && (
          <>
            <div className="m-section-label">权限声明</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 12 }}>
              {entry.permissions.map((perm) => {
                const isNew = Boolean(rec && !rec.manifest.permissions.includes(perm))
                return (
                  <div key={perm} className="m-perm-item">
                    <span className="m-perm-label">
                      {permissionLabel(perm)}
                      {isNew && <span className="m-plugin-badge is-updatable" style={{ marginLeft: 6 }}>新增权限</span>}
                    </span>
                    <span className="m-perm-desc">{permissionDesc(perm)}</span>
                  </div>
                )
              })}
            </div>
          </>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {homepage && (
            <button
              type="button"
              className="m-btn m-btn-secondary"
              onClick={() => void window.api.openExternal(homepage)}
            >
              <Github size={16} />
              GitHub 主页
            </button>
          )}
          {rec && (
            <button
              type="button"
              className="m-btn m-btn-secondary"
              disabled={checkingId === entry.id}
              onClick={() => void handleCheckOne(entry.id)}
            >
              {checkingId === entry.id ? '检查中…' : '检查更新'}
            </button>
          )}
          {entry.isDesktopOnly ? (
            <button type="button" className="m-btn m-btn-secondary" disabled>
              仅支持桌面端
            </button>
          ) : rec && updatable ? (
            <button
              type="button"
              className="m-btn m-btn-primary"
              disabled={busy || updatingIds.has(entry.id)}
              onClick={() => void handleUpdateOne(entry.id)}
            >
              更新至 v{latestVer}
            </button>
          ) : rec ? (
            <button
              type="button"
              className="m-btn m-btn-secondary"
              disabled={busy}
              onClick={() => void installEntry(entry)}
            >
              {busy ? '安装中…' : '重新安装'}
            </button>
          ) : (
            <button
              type="button"
              className="m-btn m-btn-primary"
              disabled={busy}
              onClick={() => void installEntry(entry)}
            >
              {busy ? '安装中…' : '同意权限并安装'}
            </button>
          )}
          {rec && (
            confirmUninstallId === entry.id ? (
              <button
                type="button"
                className="m-btn m-btn-danger"
                disabled={busy}
                onClick={() => void handleUninstall(entry.id).then(() => setDetailEntry(null))}
              >
                确认卸载
              </button>
            ) : (
              <button
                type="button"
                className="m-btn m-btn-danger"
                onClick={() => setConfirmUninstallId(entry.id)}
              >
                <Trash2 size={15} />
                卸载
              </button>
            )
          )}
        </div>
      </div>
    )
  }

  const renderMarketCard = (entry: MarketplacePluginEntry): React.ReactNode => {
    const isInstalled = installedIds.has(entry.id)
    const updateInfo = updateMap[entry.id]
    const rec = installed.find((r) => r.manifest.id === entry.id)
    const hasUpdate =
      updateInfo?.status === 'update-available' ||
      (rec ? comparePluginSemver(entry.version, rec.manifest.version) > 0 : false)
    return (
      <button
        key={entry.id}
        type="button"
        className="m-plugin-card is-clickable"
        onClick={() => {
          setConfirmUninstallId(null)
          setDetailEntry(entry)
        }}
      >
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          {renderCover(entry.id, true)}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="m-plugin-card-title-row">
              <span className="m-plugin-name">{entry.name}</span>
              <span className="m-plugin-version">v{entry.version}</span>
              {entry.isDesktopOnly && <span className="m-plugin-badge">仅桌面端</span>}
              {isInstalled && <span className="m-plugin-badge is-latest">已安装</span>}
              {isInstalled && hasUpdate && <span className="m-plugin-badge is-updatable">可更新</span>}
            </div>
            <div className="m-plugin-sub">
              {entry.author || 'Community'}
              {typeof entry.stars === 'number' && entry.stars > 0 ? ` · ★ ${entry.stars}` : ''}
            </div>
            <div className="m-plugin-platforms">{platformBadges(entry)}</div>
          </div>
        </div>
        {entry.description && <div className="m-plugin-desc">{entry.description}</div>}
        {(entry.tags ?? []).length > 0 && (
          <div className="m-plugin-perms">
            {(entry.tags ?? []).slice(0, 4).map((tag) => (
              <span key={tag} className="m-plugin-perm-tag">{tag}</span>
            ))}
          </div>
        )}
      </button>
    )
  }

  return (
    <div className="m-plugins-page" role="dialog" aria-modal="true" aria-label="插件管理">
      <header className="m-plugins-topbar">
        <button type="button" className="m-icon-btn" aria-label="返回" onClick={onClose}>
          <ArrowLeft size={20} />
        </button>
        <span className="m-plugins-title">插件</span>
        <span className="m-plugin-badge">{installed.length}</span>
      </header>

      <div className="m-pill-row" style={{ padding: '0 16px', marginBottom: 10 }}>
        <button
          type="button"
          className={`m-pill ${view === 'installed' ? 'active' : ''}`}
          onClick={() => setView('installed')}
        >
          已安装 ({installed.length})
        </button>
        <button
          type="button"
          className={`m-pill ${view === 'market' ? 'active' : ''}`}
          onClick={() => setView('market')}
        >
          社区市场
        </button>
      </div>

      <div className="m-plugins-body">
        {detailEntry ? (
          renderDetail()
        ) : view === 'installed' ? (
          <>
            <div className="m-plugins-action-row">
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                disabled={checkingAll || installed.length === 0}
                onClick={() => void handleCheckAll()}
              >
                <RefreshCw size={14} className={checkingAll ? 'is-spinning' : ''} />
                <span>{checkingAll ? '正在检查' : '检查更新'}</span>
              </button>
              <button
                type="button"
                className="m-btn m-btn-primary m-btn-sm"
                onClick={() => void handleInstallLocal()}
              >
                <Download size={14} />
                <span>本地安装 (.zip)</span>
              </button>
            </div>
            <div className="m-search-box" style={{ marginBottom: 12 }}>
              <Search size={15} />
              <input
                type="search"
                value={installSearch}
                onChange={(e) => setInstallSearch(e.target.value)}
                placeholder="搜索已安装插件…"
              />
              {installSearch && (
                <button type="button" onClick={() => setInstallSearch('')} aria-label="清空搜索">
                  <X size={14} />
                </button>
              )}
            </div>
            {renderUpdateSummary()}
            {renderPermConfirm()}
            {opMsg && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12.5,
                  marginBottom: 10,
                  color: opMsg.ok ? 'var(--accent)' : 'var(--danger)'
                }}
              >
                {opMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                <span>{opMsg.text}</span>
              </div>
            )}
            {installed.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '36px 0', color: 'var(--text-muted)' }}>
                <Puzzle size={40} strokeWidth={1.5} color="var(--accent)" />
                <p style={{ marginTop: 8, fontSize: 13.5 }}>
                  尚未安装任何插件。前往「社区市场」发现扩展能力。
                </p>
              </div>
            ) : filteredInstalled.length === 0 ? (
              <div className="m-card" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13.5 }}>
                没有匹配「{installSearch.trim()}」的已安装插件
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {filteredInstalled.map(renderInstalledCard)}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="m-search-box" style={{ marginBottom: 10 }}>
              <Search size={15} />
              <input
                type="search"
                value={marketSearch}
                onChange={(e) => setMarketSearch(e.target.value)}
                placeholder="搜索插件名称、作者或标签…"
              />
              {marketSearch && (
                <button type="button" onClick={() => setMarketSearch('')} aria-label="清空搜索">
                  <X size={14} />
                </button>
              )}
            </div>

            <div className="m-pill-row" style={{ marginBottom: 8 }}>
              {(
                [
                  ['all', '全部'],
                  ['not-installed', '未安装'],
                  ['installed', '已安装'],
                  ['updatable', '可更新']
                ] as Array<[StatusFilter, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`m-pill ${statusFilter === val ? 'active' : ''}`}
                  onClick={() => setStatusFilter(val)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className={`m-pill ${showDesktopOnly ? 'active' : ''}`}
                onClick={() => setShowDesktopOnly((v) => !v)}
              >
                显示仅桌面端插件
              </button>
            </div>

            <div className="m-pill-row" style={{ marginBottom: 8 }}>
              <button
                type="button"
                className={`m-pill ${categoryFilter === 'all' ? 'active' : ''}`}
                onClick={() => setCategoryFilter('all')}
              >
                全部
              </button>
              {(Object.keys(PLUGIN_CATEGORIES) as PluginCategory[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`m-pill ${categoryFilter === cat ? 'active' : ''}`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {PLUGIN_CATEGORIES[cat]}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <MobileSelect
                variant="pill"
                title="排序方式"
                value={sortMode}
                options={SORT_OPTIONS}
                onChange={(val) => setSortMode(val as SortMode)}
              />
            </div>

            {allTags.length > 0 && (
              <div className="m-pill-row" style={{ marginBottom: 8 }}>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`m-pill ${activeTag === tag ? 'active' : ''}`}
                    onClick={() => setActiveTag((cur) => (cur === tag ? null : tag))}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}

            <div className="m-card" style={{ marginBottom: 10 }}>
              <button
                type="button"
                style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                onClick={() => setGithubOpen((v) => !v)}
              >
                <span style={{ fontSize: 13.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Github size={15} />
                  GitHub 直装
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{githubOpen ? '收起' : '展开'}</span>
              </button>
              {githubOpen && (
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <input
                    className="m-input"
                    style={{ flex: 1 }}
                    value={githubInput}
                    onChange={(e) => setGithubInput(e.target.value)}
                    placeholder="owner/repo 或 GitHub 链接"
                  />
                  <button
                    type="button"
                    className="m-btn m-btn-primary m-btn-sm"
                    disabled={githubBusy || !githubInput.trim()}
                    onClick={() => void handleInstallGithub()}
                  >
                    {githubBusy ? '安装中…' : '安装'}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              style={{ fontSize: 12.5, color: 'var(--accent)', marginBottom: 10, alignSelf: 'flex-start' }}
              onClick={() =>
                void window.api.openExternal(
                  'https://github.com/yelle233/MoonBeam-Plugins/issues/new?template=submit-plugin.yml'
                )
              }
            >
              提交插件到社区市场 →
            </button>

            {marketError && (
              <div style={{ fontSize: 12.5, color: 'var(--danger)', marginBottom: 8 }}>{marketError}</div>
            )}

            {!marketLoaded ? (
              <div style={{ textAlign: 'center', padding: '28px 0', color: 'var(--text-muted)' }}>
                <Loader2 size={22} className="is-spinning" />
                <p style={{ marginTop: 8, fontSize: 13 }}>正在加载插件市场…</p>
              </div>
            ) : pageEntries.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '28px 0', color: 'var(--text-muted)', fontSize: 13.5 }}>
                没有匹配的插件
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {pageEntries.map(renderMarketCard)}
                </div>
                {pageCount > 1 && (
                  <div className="m-market-pagination">
                    <button
                      type="button"
                      className="m-btn m-btn-secondary m-btn-sm"
                      disabled={safePage <= 0}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                    >
                      <ChevronLeft size={14} />
                      上一页
                    </button>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      第 {safePage + 1} / {pageCount} 页 · 共 {filteredMarket.length} 个
                    </span>
                    <button
                      type="button"
                      className="m-btn m-btn-secondary m-btn-sm"
                      disabled={safePage >= pageCount - 1}
                      onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                    >
                      下一页
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      <MobileBottomSheet
        open={settingsPanelPluginId !== null}
        onClose={() => setSettingsPanelPluginId(null)}
        title="插件设置"
      >
        <div style={{ padding: '4px 2px 12px' }}>
          {pluginSettingsPanels
            .filter((panel) => panel.pluginId === settingsPanelPluginId)
            .map((panel) => (
              <PluginPanel
                key={panel.id}
                panel={panel}
                activeDoc={activeDoc}
                notes={notes}
                onShowToast={onNotice}
              />
            ))}
        </div>
      </MobileBottomSheet>
    </div>
  )
}
