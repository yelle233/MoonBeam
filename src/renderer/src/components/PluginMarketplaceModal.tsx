import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, RefreshCw, ShieldAlert, X } from 'lucide-react'
import {
  comparePluginSemver,
  resolvePluginHomepageUrl,
  PLUGIN_PERMISSION_META
} from '../../../shared/plugins'
import type {
  InstalledPluginRecord,
  MarketplacePluginEntry,
  PluginUpdateCheckItem
} from '../../../shared/types'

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
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [githubBarOpen, setGithubBarOpen] = useState(false)
  const [githubInput, setGithubInput] = useState('')
  const [githubBusy, setGithubBusy] = useState(false)
  const [actionBusyId, setActionBusyId] = useState<string | null>(null)
  const [checkingIds, setCheckingIds] = useState<Record<string, boolean>>({})
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)
  const [opMsg, setOpMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const mouseDownOnBackdropRef = useRef(false)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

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
      if (q) {
        const haystack = [entry.name, entry.description, entry.author, entry.id, ...(entry.tags ?? [])]
          .join('\n')
          .toLowerCase()
        if (!haystack.includes(q)) return false
      }
      if (activeTag && !(entry.tags ?? []).includes(activeTag)) return false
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
  }, [marketEntries, search, activeTag, statusFilter, sortMode, installedById, pluginUpdateMap])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const clampedPage = Math.min(Math.max(1, page), totalPages)

  useEffect(() => {
    setPage(1)
  }, [search, statusFilter, sortMode, activeTag])

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const pageItems = filtered.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE)

  useEffect(() => {
    if (filtered.length === 0) {
      if (selectedId !== null) setSelectedId(null)
      return
    }
    if (!selectedId || !filtered.some((e) => e.id === selectedId)) {
      setSelectedId(filtered[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered])

  const tagChips = useMemo(() => {
    const freq = new Map<string, number>()
    for (const entry of marketEntries) {
      for (const tag of entry.tags ?? []) {
        freq.set(tag, (freq.get(tag) ?? 0) + 1)
      }
    }
    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag)
  }, [marketEntries])

  const selected = selectedId ? (marketEntries.find((e) => e.id === selectedId) ?? null) : null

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

  if (!open || typeof document === 'undefined') return null

  const renderDetail = (): React.ReactNode => {
    if (!selected) {
      return (
        <div className="plugin-market-detail is-empty">
          <span>{filtered.length === 0 ? '没有匹配当前筛选条件的插件' : '从左侧列表选择一个插件查看详情'}</span>
        </div>
      )
    }
    const entry = selected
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
        <div className="plugin-market-detail-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 'var(--ui-text-15)' }}>{entry.name}</strong>
              <span className="plugin-badge">v{entry.version}</span>
              <span className="plugin-badge">{entry.isDesktopOnly ? '仅桌面端' : '全平台通用'}</span>
              {typeof entry.stars === 'number' && entry.stars > 0 && (
                <span className="plugin-badge">★ {entry.stars}</span>
              )}
            </div>
            <div className="plugin-market-detail-meta">
              <span>{entry.author}</span>
              {entry.updatedAt && <span>更新于 {entry.updatedAt}</span>}
              {!installed && <span className="plugin-badge is-accent">最新版本 v{entry.version}</span>}
              {installed && updatable && (
                <span className="plugin-badge is-accent">
                  当前 v{installed.manifest.version} → 最新 v{latestVer}
                </span>
              )}
              {installed && !updatable && (
                <span className="plugin-badge">已安装当前版本 v{installed.manifest.version}</span>
              )}
            </div>
          </div>
        </div>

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

        {(entry.tags ?? []).length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {(entry.tags ?? []).map((tag) => (
              <span key={tag} className="plugin-badge is-accent">
                {tag}
              </span>
            ))}
          </div>
        )}

        <div className="plugin-market-detail-id">插件 ID：{entry.id}</div>

        <div className="plugin-perm-list">
          <strong style={{ fontSize: 'var(--ui-text-13-5)' }}>权限声明</strong>
          {entry.permissions.length === 0 ? (
            <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-muted)' }}>该插件无需额外敏感权限</div>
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
        </div>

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

  return createPortal(
    <div
      className="modal-backdrop plugin-market-backdrop"
      onMouseDown={(e) => {
        mouseDownOnBackdropRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (mouseDownOnBackdropRef.current && e.target === e.currentTarget) {
          onClose()
        }
        mouseDownOnBackdropRef.current = false
      }}
    >
      <div
        className="plugin-market-modal"
        onMouseDown={(e) => {
          mouseDownOnBackdropRef.current = false
          e.stopPropagation()
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="plugin-market-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <strong style={{ fontSize: 'var(--ui-text-15-5)' }}>社区插件市场</strong>
            <span className="plugin-badge is-accent">共 {marketEntries.length} 个插件</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={loadingMarket}
              onClick={() => void onRefreshMarketplace()}
            >
              <RefreshCw size={13} className={loadingMarket ? 'is-spinning' : ''} />
              <span>刷新索引</span>
            </button>
            <button
              type="button"
              className={`btn-secondary btn-sm${githubBarOpen ? ' is-active' : ''}`}
              onClick={() => setGithubBarOpen((v) => !v)}
            >
              GitHub 直装
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() =>
                void window.api.openExternal(
                  'https://github.com/yelle233/MoonBeam-Plugins/issues/new?template=submit-plugin.yml'
                )
              }
            >
              <ExternalLink size={13} />
              <span>提交插件</span>
            </button>
            <button type="button" className="icon-btn" onClick={onClose} title="关闭">
              <X size={16} />
            </button>
          </div>
        </div>

        {githubBarOpen && (
          <div className="plugin-market-github-bar">
            <input
              className="form-input"
              placeholder="输入 owner/repo 或 GitHub 仓库链接"
              value={githubInput}
              onChange={(e) => setGithubInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleInstallGithubRepo()
                }
              }}
            />
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={githubBusy || !githubInput.trim()}
              onClick={() => void handleInstallGithubRepo()}
            >
              {githubBusy ? '安装中' : '仓库安装'}
            </button>
          </div>
        )}

        <div className="plugin-market-toolbar">
          <input
            className="form-input"
            style={{ maxWidth: 220 }}
            placeholder="搜索插件…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 4 }}>
            {(
              [
                ['all', '全部'],
                ['not-installed', '未安装'],
                ['installed', '已安装'],
                ['updatable', '可更新']
              ] as Array<[StatusFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`preset-chip${statusFilter === key ? ' active' : ''}`}
                onClick={() => setStatusFilter(key)}
              >
                <span>{label}</span>
                {key === 'updatable' && updatableCount > 0 && (
                  <span className="plugin-badge is-accent">{updatableCount}</span>
                )}
              </button>
            ))}
          </div>
          <select
            className="form-select"
            style={{ width: 'auto' }}
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
          >
            <option value="default">默认排序</option>
            <option value="stars">最多 Star</option>
            <option value="updated">最近更新</option>
            <option value="name">名称排序</option>
          </select>
        </div>

        {tagChips.length > 0 && (
          <div className="plugin-market-tags">
            <button
              type="button"
              className={`preset-chip${activeTag === null ? ' active' : ''}`}
              onClick={() => setActiveTag(null)}
            >
              全部标签
            </button>
            {tagChips.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`preset-chip${activeTag === tag ? ' active' : ''}`}
                onClick={() => setActiveTag(activeTag === tag ? null : tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        {(marketNotice || opMsg) && (
          <div className="plugin-market-notices">
            {marketNotice && (
              <div className="plugin-update-banner">
                <span>{marketNotice}</span>
              </div>
            )}
            {opMsg && (
              <div className={`plugin-update-banner${opMsg.ok ? '' : ' is-warn'}`}>
                <span>{opMsg.text}</span>
              </div>
            )}
          </div>
        )}

        <div className="plugin-market-body">
          <div className="plugin-market-sidebar">
            <div className="plugin-market-list">
              {loadingMarket && marketEntries.length === 0 ? (
                <div style={{ padding: 16, fontSize: 'var(--ui-text-13)', color: 'var(--text-muted)' }}>
                  正在获取插件索引…
                </div>
              ) : pageItems.length === 0 ? (
                <div style={{ padding: 16, fontSize: 'var(--ui-text-13)', color: 'var(--text-muted)' }}>
                  暂无匹配的插件
                </div>
              ) : (
                pageItems.map((entry) => {
                  const installed = installedById.get(entry.id)
                  const updatable = isUpdatable(entry)
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`plugin-market-row${selectedId === entry.id ? ' is-active' : ''}`}
                      onClick={() => {
                        setConfirmUninstallId(null)
                        setSelectedId(entry.id)
                      }}
                    >
                      <div className="plugin-market-row-head">
                        <strong>{entry.name}</strong>
                        <span className="plugin-badge">v{entry.version}</span>
                        {updatable && <span className="plugin-badge is-accent">可更新</span>}
                        {installed && !updatable && <span className="plugin-badge">已安装</span>}
                      </div>
                      <div className="plugin-market-row-meta">
                        <span>{entry.author}</span>
                        {typeof entry.stars === 'number' && entry.stars > 0 && (
                          <span>★ {entry.stars}</span>
                        )}
                        <span>{entry.isDesktopOnly ? '仅桌面端' : '全平台'}</span>
                      </div>
                      {entry.description && (
                        <div className="plugin-market-row-desc">{entry.description}</div>
                      )}
                      {(entry.tags ?? []).length > 0 && (
                        <div className="plugin-market-row-tags">
                          {(entry.tags ?? []).slice(0, 3).map((tag) => (
                            <span key={tag} className="plugin-badge">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  )
                })
              )}
            </div>
            <div className="plugin-market-pagination">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={clampedPage <= 1}
                onClick={() => setPage(clampedPage - 1)}
              >
                上一页
              </button>
              <span>
                第 {clampedPage} / {totalPages} 页 · 共 {filtered.length} 个
              </span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={clampedPage >= totalPages}
                onClick={() => setPage(clampedPage + 1)}
              >
                下一页
              </button>
            </div>
          </div>
          {renderDetail()}
        </div>
      </div>
    </div>,
    document.body
  )
}
