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
import type { PluginCategory, PluginPlatform } from '../../shared/plugins'
import { PluginPanel } from '../../renderer/src/components/PluginPanel'
import {
  PluginClassification,
  PluginCover,
  pluginCategoryIcons,
  pluginPlatformIcons
} from '../../renderer/src/components/PluginArtwork'
import type { RegisteredPluginPanel } from '../../renderer/src/engine/pluginRuntime'
import type { DocumentRecord, NoteRecord } from '../../shared/types'
import { MobileBottomSheet } from './MobileBottomSheet'
import { Settings2, ShieldAlert, Plus } from 'lucide-react'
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
  pluginErrors?: Record<string, string>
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
  pluginErrors = {},
  activeDoc = null,
  notes = []
}) => {
  const [view, setView] = useState<SubView>('installed')
  const [categoryFilter, setCategoryFilter] = useState<'all' | PluginCategory>('all')
  const [settingsPanelPluginId, setSettingsPanelPluginId] = useState<string | null>(null)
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
  const [platformFilter, setPlatformFilter] = useState<'' | PluginPlatform>('android')
  const [page, setPage] = useState(0)
  const [detailEntry, setDetailEntry] = useState<MarketplacePluginEntry | null>(null)
  const [githubInput, setGithubInput] = useState('')
  const [githubOpen, setGithubOpen] = useState(false)
  const [githubBusy, setGithubBusy] = useState(false)
  const [marketRefreshNonce, setMarketRefreshNonce] = useState(0)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const pluginsBackActionRef = useRef<() => boolean>(() => false)
  pluginsBackActionRef.current = () => {
    if (settingsPanelPluginId) {
      setSettingsPanelPluginId(null)
      return true
    }
    if (detailEntry) {
      setDetailEntry(null)
      return true
    }
    onClose()
    return true
  }

  useEffect(() => {
    if (!open) return
    return registerMobileBackHandler(() => pluginsBackActionRef.current(), 20)
  }, [open])

  const reloadInstalled = useCallback(async () => {
    const list = await window.api.listPlugins().catch(() => [])
    if (mountedRef.current) setInstalled(list)
    return list
  }, [])

  const [loadingMarket, setLoadingMarket] = useState(false)

  const loadMarketplace = useCallback(async (force = false) => {
    if (loadingMarket && force) return
    if (force) setLoadingMarket(true)
    const res = await window.api.fetchPluginMarketplace().catch(() => null)
    if (!mountedRef.current) return
    if (res) {
      setMarketEntries(res.entries)
      setMarketError(res.error ?? null)
    } else {
      setMarketError('无法加载插件市场')
    }
    setMarketLoaded(true)
    setLoadingMarket(false)
    if (force) {
      setMarketRefreshNonce((n) => n + 1)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingMarket])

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
    let skippedPermCount = 0
    try {
      for (const id of updatableIds) {
        const item = updateMap[id]
        if (item?.newPermissions && item.newPermissions.length > 0) {
          skippedPermCount += 1
          continue
        }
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
        onNotice(
          skippedPermCount > 0
            ? `已更新 ${updatedCount} 个插件，另有 ${skippedPermCount} 个含新增权限需单独确认`
            : `已更新 ${updatedCount} 个插件`
        )
        onPluginsChanged()
      } else if (skippedPermCount > 0) {
        onNotice(`有 ${skippedPermCount} 个插件包含新增权限，请单独点击更新确认`)
      }
    } finally {
      if (updatedCount > 0) await reloadInstalled()
      if (mountedRef.current) setUpdatingAll(false)
    }
  }, [updatingAll, updatableIds, updateMap, doUpdate, reloadInstalled, onPluginsChanged, onNotice])

  const handleToggleEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      if (!enabled) setSettingsPanelPluginId((cur) => (cur === pluginId ? null : cur))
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
  const installedIds = useMemo(() => new Set(installed.map((r) => r.manifest.id)), [installed])

  const updatableCount = useMemo(() => {
    let count = 0
    for (const rec of installed) {
      const item = updateMap[rec.manifest.id]
      const entry = marketEntries.find((e) => e.id === rec.manifest.id)
      if (
        item?.status === 'update-available' ||
        (entry ? comparePluginSemver(entry.version, rec.manifest.version) > 0 : false)
      ) count += 1
    }
    return count
  }, [installed, updateMap, marketEntries])

  const filteredMarket = useMemo(() => {
    const q = marketSearch.trim().toLowerCase()
    let list = marketEntries.filter((e) => {
      const cls = getPluginClassification(e)
      if (
        platformFilter &&
        !cls.platforms.includes(platformFilter) &&
        !(platformFilter === 'android' && cls.platforms.length === 0 && !e.isDesktopOnly)
      ) return false
      if (categoryFilter !== 'all' && !cls.categories.includes(categoryFilter)) return false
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
  }, [marketEntries, marketSearch, statusFilter, sortMode, platformFilter, categoryFilter, installedIds, updateMap, installed])

  const pageCount = Math.max(1, Math.ceil(filteredMarket.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageEntries = filteredMarket.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)

  useEffect(() => {
    setPage(0)
  }, [marketSearch, statusFilter, sortMode, platformFilter, categoryFilter])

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
    const error = pluginErrors[rec.manifest.id]
    const hasRegisteredSettings = pluginSettingsPanels.some((panel) => panel.pluginId === rec.manifest.id)
    const canOpenSettings = rec.enabled && !error && hasRegisteredSettings
    const settingsBtnTitle = !rec.enabled
      ? '请先启用插件后再打开设置'
      : error
        ? '插件加载失败，暂不可打开设置'
        : hasRegisteredSettings
          ? '插件设置'
          : '该插件暂无可配置项'
    const marketMatch = marketEntries.find((entry) => entry.id === rec.manifest.id)
    const manifestCls = getPluginClassification(rec.manifest)
    const marketCls = marketMatch ? getPluginClassification(marketMatch) : null
    const cls = {
      categories: manifestCls.categories.length > 0 ? manifestCls.categories : (marketCls?.categories ?? []),
      platforms: manifestCls.platforms.length > 0 ? manifestCls.platforms : (marketCls?.platforms ?? [])
    }
    return (
      <div key={rec.manifest.id} className="m-plugin-card">
        <div className="m-plugin-card-head">
          <PluginCover
            pluginId={rec.manifest.id}
            version={rec.updatedAt}
            category={cls.categories[0]}
            marketplace={false}
          />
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
            <PluginClassification categories={cls.categories} platforms={cls.platforms} />
          </div>
        </div>
        {rec.manifest.description && <div className="m-plugin-desc">{rec.manifest.description}</div>}
        {pluginErrors[rec.manifest.id] && (
          <div className="m-plugin-error" role="alert">加载失败：{pluginErrors[rec.manifest.id]}</div>
        )}
        {rec.manifest.permissions.includes('sites:profile') && (
          <span className="m-plugin-badge is-site-adapter">文档站适配器</span>
        )}
        {rec.manifest.permissions.includes('comics:source') && (
          <span className="m-plugin-badge is-comic-source">漫画图源</span>
        )}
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
          <button
            type="button"
            className="m-icon-btn"
            title={settingsBtnTitle}
            aria-label="插件设置"
            disabled={!canOpenSettings}
            onClick={() => {
              if (canOpenSettings) setSettingsPanelPluginId(rec.manifest.id)
            }}
          >
            <Settings2 size={17} />
          </button>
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
    const cls = getPluginClassification(entry)
    const desktopOnly = Boolean(entry.isDesktopOnly || (cls.platforms.length > 0 && !cls.platforms.includes('android')))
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
              {desktopOnly ? ' · 仅桌面端' : ''}
            </div>
          </div>
        </div>
        <div className="m-plugin-detail-cover">
          <PluginCover
            pluginId={entry.id}
            version={`${entry.version}:${marketRefreshNonce}`}
            category={cls.categories[0]}
            marketplace
          />
        </div>
        <div className="m-plugin-detail-meta">
          {typeof entry.stars === 'number' && entry.stars > 0 && <span>★ {entry.stars}</span>}
          {entry.updatedAt && <span>更新于 {entry.updatedAt}</span>}
        </div>
        <div style={{ margin: '6px 0 10px' }}>
          <PluginClassification categories={cls.categories} platforms={cls.platforms} />
        </div>
        {rec && (
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '8px 0' }}>
            已安装 v{rec.manifest.version}
            {comparePluginSemver(latestVer, rec.manifest.version) > 0 ? ` · 最新 v${latestVer}` : ' · 已是最新'}
          </div>
        )}
        {entry.description && <div className="m-plugin-detail-desc" style={{ margin: '10px 0' }}>{entry.description}</div>}
        {entry.minAppVersion && (
          <div style={{ fontSize: 12, color: incompatible ? 'var(--danger)' : 'var(--text-muted)', marginBottom: 8 }}>
            需要 MoonBeam v{entry.minAppVersion} 或更高版本
          </div>
        )}
        {entry.permissions.includes('sites:profile') && (
          <span className="m-plugin-badge is-site-adapter">文档站适配器</span>
        )}
        {entry.permissions.includes('comics:source') && (
          <span className="m-plugin-badge is-comic-source">漫画图源</span>
        )}
        {entry.permissions.length > 0 && (
          <details
            className="m-perm-details"
            open={!rec || entry.permissions.some((perm) => rec && !rec.manifest.permissions.includes(perm))}
          >
            <summary>
              权限声明
              <span className="m-plugin-badge">{entry.permissions.length}</span>
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '8px 0 12px' }}>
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
          </details>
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
          {desktopOnly ? (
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
    const cls = getPluginClassification(entry)
    const desktopOnly = Boolean(entry.isDesktopOnly || (cls.platforms.length > 0 && !cls.platforms.includes('android')))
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
          <PluginCover
            pluginId={entry.id}
            version={`${entry.version}:${marketRefreshNonce}`}
            category={cls.categories[0]}
            marketplace
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="m-plugin-card-title-row">
              <span className="m-plugin-name">{entry.name}</span>
              <span className="m-plugin-version">v{entry.version}</span>
              {desktopOnly && <span className="m-plugin-badge">仅桌面端</span>}
              {isInstalled && <span className="m-plugin-badge is-latest">已安装</span>}
              {isInstalled && hasUpdate && <span className="m-plugin-badge is-updatable">可更新</span>}
            </div>
            <div className="m-plugin-sub">
              {entry.author || 'Community'}
              {typeof entry.stars === 'number' && entry.stars > 0 ? ` · ★ ${entry.stars}` : ''}
            </div>
            <PluginClassification categories={cls.categories} platforms={cls.platforms} />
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
        <span style={{ flex: 1 }} />
        {view === 'market' && !detailEntry && (
          <>
            <button
              type="button"
              className="m-icon-btn"
              aria-label="刷新索引"
              title="刷新索引"
              disabled={loadingMarket}
              onClick={() => void loadMarketplace(true)}
            >
              <RefreshCw size={18} className={loadingMarket ? 'is-spinning' : ''} />
            </button>
            <button
              type="button"
              className={`m-icon-btn ${githubOpen ? 'active' : ''}`}
              aria-label="GitHub 直装"
              aria-expanded={githubOpen}
              onClick={() => setGithubOpen((v) => !v)}
            >
              <Github size={18} />
            </button>
            <button
              type="button"
              className="m-market-submit-btn"
              onClick={() =>
                void window.api.openExternal(
                  'https://github.com/yelle233/MoonBeam-Plugins/issues/new?template=submit-plugin.yml'
                )
              }
            >
              <Plus size={14} />
              提交插件
            </button>
          </>
        )}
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
        {renderPermConfirm()}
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
                placeholder="搜索插件…"
              />
              {marketSearch && (
                <button type="button" onClick={() => setMarketSearch('')} aria-label="清空搜索">
                  <X size={14} />
                </button>
              )}
            </div>

            <div className="m-market-safety">
              <ShieldAlert size={15} />
              <span>
                社区插件可能存在稳定性或安全风险。即使经过官方审核，MoonBeam
                也无法保证插件始终稳定运行或完全安全。安装前请查看来源和权限。
              </span>
            </div>

            {githubOpen && (
              <div className="m-market-github-bar">
                <input
                  className="m-input"
                  style={{ flex: 1 }}
                  value={githubInput}
                  onChange={(e) => setGithubInput(e.target.value)}
                  placeholder="输入 owner/repo 或 GitHub 仓库链接"
                />
                <button
                  type="button"
                  className="m-btn m-btn-primary m-btn-sm"
                  disabled={githubBusy || !githubInput.trim()}
                  onClick={() => void handleInstallGithub()}
                >
                  {githubBusy ? '安装中…' : '仓库安装'}
                </button>
              </div>
            )}

            <div className="m-pill-row" role="group" aria-label="按用途筛选" style={{ marginBottom: 8 }}>
              <button
                type="button"
                className={`m-pill ${categoryFilter === 'all' ? 'active' : ''}`}
                onClick={() => setCategoryFilter('all')}
              >
                全部用途
              </button>
              {(Object.keys(PLUGIN_CATEGORIES) as PluginCategory[]).map((cat) => {
                const Icon = pluginCategoryIcons[cat]
                return (
                  <button
                    key={cat}
                    type="button"
                    className={`m-pill ${categoryFilter === cat ? 'active' : ''}`}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    <Icon size={13} />
                    {PLUGIN_CATEGORIES[cat]}
                  </button>
                )
              })}
            </div>

            <div className="m-pill-row" role="group" aria-label="按平台筛选" style={{ marginBottom: 8 }}>
              <button
                type="button"
                className={`m-pill ${platformFilter === '' ? 'active' : ''}`}
                onClick={() => setPlatformFilter('')}
              >
                全部平台
              </button>
              {(Object.keys(PLUGIN_PLATFORMS) as PluginPlatform[]).map((pf) => {
                const Icon = pluginPlatformIcons[pf]
                return (
                  <button
                    key={pf}
                    type="button"
                    className={`m-pill ${platformFilter === pf ? 'active' : ''}`}
                    onClick={() => setPlatformFilter(pf)}
                  >
                    <Icon size={14} />
                    {PLUGIN_PLATFORMS[pf]}
                  </button>
                )
              })}
            </div>

            <div className="m-market-select-row">
              <MobileSelect
                variant="pill"
                title="安装状态"
                value={statusFilter}
                options={[
                  { value: 'all', label: '所有状态' },
                  { value: 'not-installed', label: '未安装' },
                  { value: 'installed', label: '已安装' },
                  {
                    value: 'updatable',
                    label: `可更新${updatableCount > 0 ? ` (${updatableCount})` : ''}`
                  }
                ]}
                onChange={(val) => setStatusFilter(val as StatusFilter)}
              />
              <MobileSelect
                variant="pill"
                title="排序方式"
                value={sortMode}
                options={SORT_OPTIONS}
                onChange={(val) => setSortMode(val as SortMode)}
              />
            </div>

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
