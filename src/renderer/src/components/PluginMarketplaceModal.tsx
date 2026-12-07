import React, { useEffect, useMemo, useState } from 'react'
import { ArrowDownWideNarrow, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Github, ListFilter, Plus, Puzzle, RefreshCw, Search, ShieldAlert } from 'lucide-react'
import {
  comparePluginSemver,
  getPluginClassification,
  PLUGIN_CATEGORIES,
  PLUGIN_PLATFORMS,
  resolvePluginHomepageUrl,
  PLUGIN_PERMISSION_META
} from '../../../shared/plugins'
import type {
  InstalledPluginRecord,
  MarketplacePluginEntry,
  PluginUpdateCheckItem
} from '../../../shared/types'

import type { PluginCategory, PluginPlatform } from '../../../shared/plugins'
import { PluginClassification, PluginCover, pluginCategoryIcons, pluginPlatformIcons } from './PluginArtwork'
import { PluginDialog } from './PluginDialog'
import { SelectMenu } from './SelectMenu'

const PAGE_SIZE = 12

type StatusFilter = 'all' | 'not-installed' | 'installed' | 'updatable'
type SortMode = 'default' | 'stars' | 'updated' | 'name'

interface PluginMarketplaceModalProps {
  open: boolean
  onClose: () => void
  appVersion: string
  installedPlugins: InstalledPluginRecord[]
  marketEntries: MarketplacePluginEntry[]
  marketNotice: string | null
  loadingMarket: boolean
  pluginUpdateMap: Record<string, PluginUpdateCheckItem>
  onRefreshMarketplace: () => Promise<void>
  onPluginsChanged: () => Promise<void>
  onUpdateItem: (pluginId: string, item: PluginUpdateCheckItem | null) => void
}

export const PluginMarketplaceModal: React.FC<PluginMarketplaceModalProps> = ({
  open,
  onClose,
  appVersion,
  installedPlugins,
  marketEntries,
  marketNotice,
  loadingMarket,
  pluginUpdateMap,
  onRefreshMarketplace,
  onPluginsChanged,
  onUpdateItem
}) => {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sortMode, setSortMode] = useState<SortMode>('default')
  const [categoryFilter, setCategoryFilter] = useState<PluginCategory | ''>('')
  const [platformFilter, setPlatformFilter] = useState<PluginPlatform | ''>('')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [githubBarOpen, setGithubBarOpen] = useState(false)
  const [githubInput, setGithubInput] = useState('')
  const [githubBusy, setGithubBusy] = useState(false)
  const [actionBusyId, setActionBusyId] = useState<string | null>(null)
  const [checkingIds, setCheckingIds] = useState<Record<string, boolean>>({})
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)
  const [opMsg, setOpMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const installedById = useMemo(
    () => new Map(installedPlugins.map((p) => [p.manifest.id, p])),
    [installedPlugins]
  )

  const isUpdatable = (entry: MarketplacePluginEntry): boolean => {
    const installed = installedById.get(entry.id)
    if (!installed) return false
    const updateInfo = pluginUpdateMap[entry.id]
    if (updateInfo?.status === 'update-available') return true
    return comparePluginSemver(entry.version, installed.manifest.version) > 0
  }

  const updatableCount = useMemo(
    () => marketEntries.filter((entry) => isUpdatable(entry)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [marketEntries, installedById, pluginUpdateMap]
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = marketEntries.filter((entry) => {
      const { categories, platforms } = getPluginClassification(entry)
      if (categoryFilter && !categories.includes(categoryFilter)) return false
      if (platformFilter && !platforms.includes(platformFilter)) return false
      if (q) {
        const haystack = [
          entry.name, entry.description, entry.author, entry.id,
          ...categories.map((category) => PLUGIN_CATEGORIES[category]),
          ...platforms.map((platform) => PLUGIN_PLATFORMS[platform])
        ]
          .join('\n')
          .toLowerCase()
        if (!haystack.includes(q)) return false
      }
      const installed = installedById.has(entry.id)
      if (statusFilter === 'installed' && !installed) return false
      if (statusFilter === 'not-installed' && installed) return false
      if (statusFilter === 'updatable' && !isUpdatable(entry)) return false
      return true
    })
    if (sortMode === 'stars') {
      list = [...list].sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0))
    } else if (sortMode === 'updated') {
      list = [...list].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    } else if (sortMode === 'name') {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name))
    }
    return list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketEntries, search, categoryFilter, platformFilter, statusFilter, sortMode, installedById, pluginUpdateMap])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const clampedPage = Math.min(Math.max(1, page), totalPages)

  useEffect(() => {
    setPage(1)
    setConfirmUninstallId(null)
  }, [search, statusFilter, sortMode, categoryFilter, platformFilter])

  useEffect(() => {
    setConfirmUninstallId(null)
  }, [clampedPage, open])

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const pageItems = filtered.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE)

  const selected = pageItems.find((entry) => entry.id === selectedId) ?? pageItems[0]

  const runAction = async (pluginId: string, action: () => Promise<void>): Promise<void> => {
    if (actionBusyId) return
    setActionBusyId(pluginId)
    setOpMsg(null)
    try {
      await action()
    } catch (err) {
      setOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setActionBusyId(null)
    }
  }

  const afterMutation = async (pluginId: string): Promise<void> => {
    await onPluginsChanged()
    onUpdateItem(pluginId, null)
  }

  const handleInstall = (entry: MarketplacePluginEntry): void => {
    void runAction(entry.id, async () => {
      const rec = await window.api.installMarketplacePlugin(entry)
      await afterMutation(entry.id)
      setOpMsg({ ok: true, text: `已安装「${rec.manifest.name}」v${rec.manifest.version}` })
    })
  }

  const handleUpdate = (entry: MarketplacePluginEntry): void => {
    void runAction(entry.id, async () => {
      const rec = await window.api.updatePlugin(entry.id)
      await afterMutation(entry.id)
      setOpMsg({ ok: true, text: `已更新「${rec.manifest.name}」至 v${rec.manifest.version}` })
    })
  }

  const handleReinstall = (entry: MarketplacePluginEntry): void => {
    void runAction(entry.id, async () => {
      const rec = await window.api.installMarketplacePlugin(entry)
      await afterMutation(entry.id)
      setOpMsg({ ok: true, text: `已重新安装「${rec.manifest.name}」v${rec.manifest.version}` })
    })
  }

  const handleUninstall = (entry: MarketplacePluginEntry): void => {
    if (confirmUninstallId !== entry.id) {
      setConfirmUninstallId(entry.id)
      return
    }
    setConfirmUninstallId(null)
    void runAction(entry.id, async () => {
      await window.api.uninstallPlugin(entry.id)
      await afterMutation(entry.id)
      setOpMsg({ ok: true, text: `已卸载「${entry.name}」` })
    })
  }

  const handleCheckSingle = async (pluginId: string): Promise<void> => {
    if (checkingIds[pluginId]) return
    setCheckingIds((prev) => ({ ...prev, [pluginId]: true }))
    try {
      const res = await window.api.checkPluginUpdates(pluginId)
      const item = res.items[pluginId]
      if (item) onUpdateItem(pluginId, item)
    } catch (err) {
      setOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setCheckingIds((prev) => ({ ...prev, [pluginId]: false }))
    }
  }

  const handleInstallGithubRepo = async (): Promise<void> => {
    const target = githubInput.trim()
    if (!target || githubBusy) return
    setGithubBusy(true)
    setOpMsg(null)
    try {
      const rec = await window.api.installGithubPlugin(target)
      setGithubInput('')
      await afterMutation(rec.manifest.id)
      setOpMsg({ ok: true, text: `已从 GitHub 安装「${rec.manifest.name}」v${rec.manifest.version}` })
    } catch (err) {
      setOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setGithubBusy(false)
    }
  }

  if (!open) return null

  const renderDetail = (): React.ReactNode => {
    if (!selected) {
      return (
        <div className="plugin-market-detail is-empty">
          <Puzzle size={32} strokeWidth={1.3} aria-hidden="true" />
          <span>{loadingMarket ? '正在载入插件' : '没有匹配的插件'}</span>
        </div>
      )
    }
    const entry = selected
    const { categories, platforms } = getPluginClassification(entry)
    const installed = installedById.get(entry.id)
    const updateInfo = pluginUpdateMap[entry.id]
    const updatable = isUpdatable(entry)
    const latestVer =
      updateInfo?.status === 'update-available' && updateInfo.latestVersion
        ? updateInfo.latestVersion
        : entry.version
    const homepageUrl = resolvePluginHomepageUrl({ homepage: entry.homepage, repo: entry.repo })
    const newPerms =
      installed && updatable
        ? (updateInfo?.newPermissions ??
          entry.permissions.filter((perm) => !installed.manifest.permissions.includes(perm)))
        : []
    const incompatible = Boolean(
      entry.minAppVersion && appVersion && comparePluginSemver(entry.minAppVersion, appVersion) > 0
    )
    const busy = actionBusyId === entry.id
    const checking = Boolean(checkingIds[entry.id])

    return (
      <div className="plugin-market-detail">
        <PluginCover pluginId={entry.id} version={`${entry.version}:${entry.coverUrl ?? ''}`} category={categories[0]} marketplace />
        <div className="plugin-market-detail-head">
          <div>
            <h3>{entry.name}</h3>
            <div className="plugin-market-detail-meta">
              <span>{entry.author} · v{entry.version}</span>
              {entry.updatedAt && <span>更新于 {entry.updatedAt}</span>}
              {typeof entry.stars === 'number' && entry.stars > 0 && <span>★ {entry.stars}</span>}
            </div>
          </div>
          {installed && <span className="plugin-badge is-accent">已安装 v{installed.manifest.version}</span>}
        </div>
        <PluginClassification categories={categories} platforms={platforms} />

        <div className="plugin-market-detail-links">
          {homepageUrl && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => void window.api.openExternal(homepageUrl)}
            >
              <ExternalLink size={13} />
              <span>GitHub 主页</span>
            </button>
          )}
          {installed && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={checking}
              onClick={() => void handleCheckSingle(entry.id)}
            >
              <RefreshCw size={13} className={checking ? 'is-spinning' : ''} />
              <span>{checking ? '正在检查' : '检查更新'}</span>
            </button>
          )}
          {installed && updateInfo && (
            <span
              className={`plugin-badge ${updateInfo.status === 'update-available' ? 'is-accent' : updateInfo.status === 'error' ? 'is-warn' : ''}`}
              title={updateInfo.error}
            >
              {updateInfo.status === 'update-available'
                ? `可更新 v${updateInfo.latestVersion}`
                : updateInfo.status === 'up-to-date'
                  ? '已是最新'
                  : updateInfo.status === 'error'
                    ? '检查失败'
                    : '本地插件'}
            </span>
          )}
        </div>

        {incompatible && (
          <div className="plugin-update-banner is-warn">
            <ShieldAlert size={14} />
            <span>
              该插件要求 MoonBeam v{entry.minAppVersion} 及以上版本，当前 v{appVersion} 可能不兼容。
            </span>
          </div>
        )}

        <div className="plugin-market-detail-desc">{entry.description}</div>

        <details className="plugin-perm-list" key={entry.id} open={!installed || newPerms.length > 0}>
          <summary><ChevronDown size={15} aria-hidden="true" /> 权限声明 <span>{entry.permissions.length}</span></summary>
          {entry.permissions.length === 0 ? (
            <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-muted)' }}>未声明额外权限</div>
          ) : (
            entry.permissions.map((perm) => {
              const isNew = newPerms.includes(perm)
              return (
                <div key={perm} className={`plugin-perm-item${isNew ? ' is-new' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 'var(--ui-text-13)' }}>
                      {PLUGIN_PERMISSION_META[perm]?.label ?? perm}
                    </span>
                    {isNew && <span className="plugin-badge is-warn">新增权限</span>}
                  </div>
                  <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-secondary)' }}>
                    {PLUGIN_PERMISSION_META[perm]?.description ?? ''}
                  </div>
                </div>
              )
            })
          )}
        </details>

        <div className="plugin-market-detail-actions">
          {busy && <span style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-muted)' }}>正在处理…</span>}
          {!installed && (
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy || Boolean(actionBusyId)}
              onClick={() => handleInstall(entry)}
            >
              同意权限并安装
            </button>
          )}
          {installed && updatable && (
            <>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={busy || Boolean(actionBusyId)}
                onClick={() => handleUpdate(entry)}
              >
                更新至 v{latestVer}
              </button>
              <button
                type="button"
                className={`btn-secondary btn-sm${confirmUninstallId === entry.id ? ' is-danger' : ''}`}
                disabled={busy || Boolean(actionBusyId)}
                onClick={() => handleUninstall(entry)}
              >
                {confirmUninstallId === entry.id ? '确认卸载' : '卸载'}
              </button>
            </>
          )}
          {installed && !updatable && (
            <>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={busy || Boolean(actionBusyId)}
                onClick={() => handleReinstall(entry)}
              >
                重新安装
              </button>
              <button
                type="button"
                className={`btn-secondary btn-sm${confirmUninstallId === entry.id ? ' is-danger' : ''}`}
                disabled={busy || Boolean(actionBusyId)}
                onClick={() => handleUninstall(entry)}
              >
                {confirmUninstallId === entry.id ? '确认卸载' : '卸载'}
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <PluginDialog
      title="社区插件市场"
      className="plugin-market-modal"
      onClose={onClose}
      actions={(
        <>
          <button
            type="button"
            className="icon-btn"
            title="刷新索引"
            aria-label="刷新索引"
            disabled={loadingMarket}
            onClick={() => void onRefreshMarketplace()}
          >
            <RefreshCw size={17} className={loadingMarket ? 'is-spinning' : ''} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="GitHub 直装"
            aria-label="GitHub 直装"
            aria-expanded={githubBarOpen}
            onClick={() => setGithubBarOpen((current) => !current)}
          >
            <Github size={18} />
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => void window.api.openExternal(
              'https://github.com/yelle233/MoonBeam-Plugins/issues/new?template=submit-plugin.yml'
            )}
          >
            <Plus size={15} aria-hidden="true" /> 提交插件
          </button>
        </>
      )}
    >
      <div className="plugin-market-safety">
        <ShieldAlert size={16} aria-hidden="true" />
        <span>社区插件可能存在稳定性或安全风险。即使经过官方审核，MoonBeam 也无法保证插件始终稳定运行或完全安全。安装前请查看来源和权限。</span>
      </div>

      {githubBarOpen && (
        <form className="plugin-market-github-bar" onSubmit={(event) => {
          event.preventDefault()
          void handleInstallGithubRepo()
        }}>
          <input
            className="form-input"
            aria-label="GitHub 插件仓库"
            placeholder="输入 owner/repo 或 GitHub 仓库链接"
            value={githubInput}
            onChange={(event) => setGithubInput(event.target.value)}
          />
          <button type="submit" className="btn-primary btn-sm" disabled={githubBusy || !githubInput.trim()}>
            {githubBusy ? '安装中' : '仓库安装'}
          </button>
        </form>
      )}

      <div className="plugin-market-body">
        <div className="plugin-market-sidebar">
          <div className="plugin-market-filters">
            <label className="plugin-search">
              <Search size={16} aria-hidden="true" />
              <input
                className="form-input"
                aria-label="搜索插件"
                placeholder="搜索插件…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <div className="plugin-market-category" role="group" aria-label="按用途筛选">
              <button type="button" className="preset-chip" aria-pressed={!categoryFilter} onClick={() => setCategoryFilter('')}>全部用途</button>
              {(Object.keys(PLUGIN_CATEGORIES) as PluginCategory[]).map((category) => {
                const Icon = pluginCategoryIcons[category]
                return (
                  <button type="button" className="preset-chip" key={category} aria-pressed={categoryFilter === category}
                    onClick={() => setCategoryFilter(categoryFilter === category ? '' : category)}>
                    <Icon size={14} aria-hidden="true" /> {PLUGIN_CATEGORIES[category]}
                  </button>
                )
              })}
            </div>
            <div className="plugin-market-platform" role="group" aria-label="按平台筛选">
              <button type="button" className="preset-chip" aria-pressed={!platformFilter} onClick={() => setPlatformFilter('')}>全部平台</button>
              {(Object.keys(PLUGIN_PLATFORMS) as PluginPlatform[]).map((platform) => {
                const Icon = pluginPlatformIcons[platform]
                const label = platform === 'android' ? 'Android（开发中）' : PLUGIN_PLATFORMS[platform]
                return (
                  <button type="button" className="preset-chip" key={platform} title={label} aria-label={label}
                    aria-pressed={platformFilter === platform} onClick={() => setPlatformFilter(platformFilter === platform ? '' : platform)}>
                    <Icon size={16} aria-hidden="true" /><span>{label}</span>
                  </button>
                )
              })}
            </div>
            <div className="plugin-market-options">
              <SelectMenu<StatusFilter>
                label="安装状态"
                title="按安装状态筛选"
                icon={<ListFilter size={15} aria-hidden="true" />}
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { value: 'all', label: '所有状态' },
                  { value: 'not-installed', label: '未安装' },
                  { value: 'installed', label: '已安装' },
                  { value: 'updatable', label: updatableCount > 0 ? `可更新（${updatableCount}）` : '可更新' }
                ]}
              />
              <SelectMenu<SortMode>
                label="排序方式"
                title="调整插件排序"
                icon={<ArrowDownWideNarrow size={15} aria-hidden="true" />}
                value={sortMode}
                onChange={setSortMode}
                options={[
                  { value: 'default', label: '默认排序' },
                  { value: 'stars', label: '最多 Star' },
                  { value: 'updated', label: '最近更新' },
                  { value: 'name', label: '名称排序' }
                ]}
              />
            </div>
          </div>

          {(marketNotice || opMsg) && (
            <div className="plugin-market-notices">
              {marketNotice && <p role="status">{marketNotice}</p>}
              {opMsg && <p role={opMsg.ok ? 'status' : 'alert'} className={opMsg.ok ? '' : 'plugin-card-error'}>{opMsg.text}</p>}
            </div>
          )}

          <div className="plugin-market-list">
            {pageItems.map((entry) => {
              const { categories } = getPluginClassification(entry)
              const installed = installedById.has(entry.id)
              const updatable = isUpdatable(entry)
              return (
                <button
                  key={entry.id}
                  type="button"
                  className="plugin-market-row"
                  aria-pressed={selected?.id === entry.id}
                  onClick={() => {
                    setConfirmUninstallId(null)
                    setSelectedId(entry.id)
                  }}
                >
                  <PluginCover pluginId={entry.id} version={`${entry.version}:${entry.coverUrl ?? ''}`} category={categories[0]} marketplace />
                  <span className="plugin-market-row-copy">
                    <strong>{entry.name}</strong>
                    <span>{entry.author}</span>
                  </span>
                  {updatable ? <span className="plugin-badge is-accent">可更新</span> : installed && <span className="plugin-badge">已安装</span>}
                </button>
              )
            })}
          </div>
          <div className="plugin-market-pagination">
            <span role="status">{filtered.length} 个插件</span>
            {totalPages > 1 && (
              <div className="plugin-toolbar-actions">
                <button type="button" className="icon-btn" aria-label="上一页" disabled={clampedPage <= 1} onClick={() => setPage(clampedPage - 1)}>
                  <ChevronLeft size={17} />
                </button>
                <span>{clampedPage} / {totalPages}</span>
                <button type="button" className="icon-btn" aria-label="下一页" disabled={clampedPage >= totalPages} onClick={() => setPage(clampedPage + 1)}>
                  <ChevronRight size={17} />
                </button>
              </div>
            )}
          </div>
        </div>
        {renderDetail()}
      </div>
    </PluginDialog>
  )
}
