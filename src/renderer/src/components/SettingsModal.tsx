import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  ExternalLink,
  Eye,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import {
  CONTRIBUTORS_URL,
  CORE_CONTRIBUTORS,
  ISSUES_URL,
  LICENSE_URL,
  RELEASES_URL,
  REPO_URL
} from '../../../shared/contributors'
import { DEFAULT_PROMPTS, PROMPT_META } from '../../../shared/defaultPrompts'
import { isLocalModelEndpoint } from '../../../shared/modelProviders'
import { PLUGIN_PERMISSION_META, resolvePluginHomepageUrl } from '../../../shared/plugins'
import type {
  AppSettings,
  AppSettingsUpdate,
  CloseBehavior,
  ContributorInfo,
  CustomPrompts,
  DocumentRecord,
  InstalledPluginRecord,
  MarketplacePluginEntry,
  ModelProviderProfile,
  NoteRecord,
  PluginPermission,
  PluginUpdateCheckItem,
  SearchProvider,
  TestConnectionResult,
  UpdateCheckResult
} from '../../../shared/types'
import type { RegisteredPluginPanel } from '../engine/pluginRuntime'
import { AppearanceControls } from './AppearanceControls'
import type { AppearanceSettings } from './AppearanceControls'
import { BrandLogo } from './BrandLogo'
import { PluginMarketplaceModal } from './PluginMarketplaceModal'
import { PluginPanel } from './PluginPanel'

export type SettingsTab = 'model' | 'prompts' | 'appearance' | 'general' | 'plugins' | 'about'

interface SettingsModalProps {
  open: boolean
  settings: AppSettings
  initialTab?: SettingsTab
  initialUpdateResult?: UpdateCheckResult | null
  pluginErrors?: Record<string, string>
  pluginSettingsPanels?: RegisteredPluginPanel[]
  activeDoc?: DocumentRecord | null
  notes?: NoteRecord[]
  onShowToast?: (message: string) => void
  onClose: () => void
  onSave: (patch: AppSettingsUpdate) => Promise<void>
  onPreviewChange?: (patch: Partial<AppearanceSettings> | null) => void
  onPluginsChanged?: () => Promise<void> | void
  onUpdateResultChange?: (result: UpdateCheckResult) => void
}

interface ProviderDraft {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
  visionModel: string
  hasApiKey: boolean
  apiKeyPreview: string
  builtin?: boolean
  apiKeyInput: string
  clearApiKey: boolean
}

function toProviderDraft(p: ModelProviderProfile): ProviderDraft {
  return {
    id: p.id,
    label: p.label,
    baseUrl: p.baseUrl,
    model: p.model,
    fastModel: p.fastModel,
    visionModel: p.visionModel ?? '',
    hasApiKey: p.hasApiKey,
    apiKeyPreview: p.apiKeyPreview,
    builtin: p.builtin,
    apiKeyInput: '',
    clearApiKey: false
  }
}

function isProviderReady(p: ProviderDraft): boolean {
  return (p.hasApiKey && !p.clearApiKey) || p.apiKeyInput.trim().length > 0 || isLocalModelEndpoint(p.baseUrl)
}

interface ModelComboInputProps {
  value: string
  models: string[]
  placeholder: string
  onChange: (next: string) => void
}

const ModelComboInput: React.FC<ModelComboInputProps> = ({ value, models, placeholder, onChange }) => {
  const [open, setOpen] = useState(false)
  const [filtering, setFiltering] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent): void => {
      if (e.target instanceof Node && !rootRef.current?.contains(e.target)) {
        setOpen(false)
        setFiltering(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const query = filtering ? value.trim().toLowerCase() : ''
  const visibleModels = query
    ? models.filter((m) => m.toLowerCase().includes(query))
    : models

  return (
    <div ref={rootRef} className="font-combobox">
      <input
        className={`form-input ${models.length > 0 ? 'model-combo-input' : ''}`}
        value={value}
        placeholder={placeholder}
        onFocus={() => {
          if (models.length > 0) {
            setOpen(true)
            setFiltering(false)
          }
        }}
        onChange={(e) => {
          onChange(e.target.value)
          if (models.length > 0) {
            setOpen(true)
            setFiltering(true)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false)
            setFiltering(false)
          }
        }}
      />
      {models.length > 0 && (
        <div className="font-combobox-actions">
          <button
            type="button"
            className="font-combobox-btn"
            aria-label="展开模型列表"
            title="从已获取列表选择"
            onClick={() => {
              setOpen((v) => !v)
              setFiltering(false)
            }}
          >
            <ChevronDown size={13} />
          </button>
        </div>
      )}
      {open && models.length > 0 && (
        <div className="model-dropdown" role="listbox">
          {visibleModels.length === 0 ? (
            <div className="font-dropdown-empty">未匹配到模型，可直接保留手动输入</div>
          ) : (
            visibleModels.map((item) => (
              <button
                key={item}
                type="button"
                className={`font-dropdown-item ${item === value.trim() ? 'active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault()
                  onChange(item)
                  setOpen(false)
                  setFiltering(false)
                }}
              >
                <span className="font-dropdown-name">{item}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  initialTab,
  initialUpdateResult = null,
  pluginErrors = {},
  pluginSettingsPanels = [],
  activeDoc,
  notes,
  onShowToast,
  onClose,
  onSave,
  onPreviewChange,
  onPluginsChanged,
  onUpdateResultChange
}) => {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'model')
  const [modelSubTab, setModelSubTab] = useState<'primary' | 'vision'>('primary')
  const [providerDrafts, setProviderDrafts] = useState<ProviderDraft[]>(() =>
    settings.modelProviders.map(toProviderDraft)
  )
  const [selectedProviderId, setSelectedProviderId] = useState(settings.activeProviderId)
  const [visionProviderId, setVisionProviderId] = useState(settings.visionProviderId ?? '')
  const [visionModelOverride, setVisionModelOverride] = useState(settings.visionModel ?? '')
  const [contributors, setContributors] = useState<ContributorInfo[]>(CORE_CONTRIBUTORS)
  const [addingPreset, setAddingPreset] = useState(false)
  const [newPresetLabel, setNewPresetLabel] = useState('')

  const [searchProvider, setSearchProvider] = useState<SearchProvider>(settings.searchProvider)
  const [searchApiKeyInput, setSearchApiKeyInput] = useState('')
  const [searxngUrl, setSearxngUrl] = useState(settings.searxngUrl)
  const [aiSearchBaseUrl, setAiSearchBaseUrl] = useState(settings.aiSearchBaseUrl)
  const [aiSearchModel, setAiSearchModel] = useState(settings.aiSearchModel)
  const [aiSearchApiKeyInput, setAiSearchApiKeyInput] = useState('')
  const [aiSearchExtraBody, setAiSearchExtraBody] = useState(settings.aiSearchExtraBody)

  const [appearancePatch, setAppearancePatch] = useState<Partial<AppearanceSettings>>({})
  const [closeBehavior, setCloseBehavior] = useState<CloseBehavior>(settings.closeBehavior)

  const [prompts, setPrompts] = useState<CustomPrompts>(settings.customPrompts)
  const [temperature, setTemperature] = useState(settings.temperature)
  const [maxTokensInput, setMaxTokensInput] = useState(
    settings.maxTokens ? String(settings.maxTokens) : ''
  )
  const [dataDir, setDataDir] = useState('')
  const [appVersion, setAppVersion] = useState('')

  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null)
  const [testingVision, setTestingVision] = useState(false)
  const [visionTestResult, setVisionTestResult] = useState<TestConnectionResult | null>(null)
  const [fetchedModelsMap, setFetchedModelsMap] = useState<Record<string, string[]>>({})
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchModelsMsg, setFetchModelsMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [autoCheckUpdates, setAutoCheckUpdates] = useState(settings.autoCheckUpdates ?? true)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(initialUpdateResult)
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPluginRecord[]>([])
  const [expandedPluginSettingsId, setExpandedPluginSettingsId] = useState<string | null>(null)
  const [marketEntries, setMarketEntries] = useState<MarketplacePluginEntry[]>([])
  const [marketNotice, setMarketNotice] = useState<string | null>(null)
  const [loadingMarket, setLoadingMarket] = useState(false)
  const [pluginSearch, setPluginSearch] = useState('')
  const [pluginOpMsg, setPluginOpMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pluginUpdateMap, setPluginUpdateMap] = useState<Record<string, PluginUpdateCheckItem>>({})
  const [checkingAllPluginUpdates, setCheckingAllPluginUpdates] = useState(false)
  const [checkingPluginIds, setCheckingPluginIds] = useState<Record<string, boolean>>({})
  const [pendingPluginUpdate, setPendingPluginUpdate] = useState<{
    pluginIds: string[]
    newPermissions: PluginPermission[]
  } | null>(null)
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)
  const [pluginActionBusy, setPluginActionBusy] = useState(false)
  const [marketOpen, setMarketOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const mouseDownOnBackdropRef = useRef(false)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    if (initialTab) setTab(initialTab)
    setModelSubTab('primary')
    setProviderDrafts(settings.modelProviders.map(toProviderDraft))
    setSelectedProviderId(settings.activeProviderId)
    const activeProfile =
      settings.modelProviders.find((p) => p.id === settings.activeProviderId) ??
      settings.modelProviders[0]
    const explicitVisionId = settings.visionProviderId?.trim() ?? ''
    const legacyActiveVision = activeProfile?.visionModel?.trim() ?? ''
    if (explicitVisionId) {
      setVisionProviderId(explicitVisionId)
      setVisionModelOverride(settings.visionModel ?? '')
    } else if (legacyActiveVision && activeProfile) {
      setVisionProviderId(activeProfile.id)
      setVisionModelOverride(legacyActiveVision)
    } else {
      setVisionProviderId('')
      setVisionModelOverride('')
    }
    setAddingPreset(false)
    setNewPresetLabel('')
    setSearchProvider(settings.searchProvider)
    setSearchApiKeyInput('')
    setSearxngUrl(settings.searxngUrl)
    setAiSearchBaseUrl(settings.aiSearchBaseUrl ?? '')
    setAiSearchModel(settings.aiSearchModel ?? '')
    setAiSearchApiKeyInput('')
    setAiSearchExtraBody(settings.aiSearchExtraBody ?? '')
    setAppearancePatch({})
    setCloseBehavior(settings.closeBehavior)
    setPrompts({ ...DEFAULT_PROMPTS, ...settings.customPrompts })
    setTemperature(settings.temperature)
    setMaxTokensInput(settings.maxTokens ? String(settings.maxTokens) : '')
    setAutoCheckUpdates(settings.autoCheckUpdates ?? true)
    if (initialUpdateResult) setUpdateResult(initialUpdateResult)
    setTestResult(null)
    setVisionTestResult(null)
    setFetchModelsMsg(null)
    setPluginOpMsg(null)
    setExpandedPluginSettingsId(null)
    setPluginUpdateMap({})
    setCheckingPluginIds({})
    setPendingPluginUpdate(null)
    setConfirmUninstallId(null)
    setMarketOpen(false)
    if (typeof window !== 'undefined' && window.api) {
      void window.api.getDataDir().then(setDataDir)
      void window.api.getAppVersion().then(setAppVersion)
      void window.api
        .listPlugins?.()
        .then((list) => {
          setInstalledPlugins(list)
        })
        .catch(() => undefined)
    }
  }, [open, settings, initialTab, initialUpdateResult])

  useEffect(() => {
    if (initialUpdateResult) {
      setUpdateResult(initialUpdateResult)
    }
  }, [initialUpdateResult])

  useEffect(() => {
    if (!open || tab !== 'about') return
    if (typeof window === 'undefined' || !window.api?.getContributors) return
    let cancelled = false
    void window.api
      .getContributors()
      .then((list) => {
        if (!cancelled && Array.isArray(list) && list.length > 0) {
          setContributors(list)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, tab])

  if (!open) return null

  const selectedProvider =
    providerDrafts.find((p) => p.id === selectedProviderId) ?? providerDrafts[0]

  const updateSelectedProvider = (patch: Partial<ProviderDraft>): void => {
    if (!selectedProvider) return
    setProviderDrafts((prev) =>
      prev.map((item) => (item.id === selectedProvider.id ? { ...item, ...patch } : item))
    )
  }

  const handleAddCustomPreset = (): void => {
    const customCount = providerDrafts.filter((p) => !p.builtin).length
    const label = newPresetLabel.trim() || `自定义 ${customCount + 1}`
    const id = `custom-${Date.now()}`
    const created: ProviderDraft = {
      id,
      label,
      baseUrl: 'https://api.openai.com/v1',
      model: '',
      fastModel: '',
      visionModel: '',
      hasApiKey: false,
      apiKeyPreview: '',
      builtin: false,
      apiKeyInput: '',
      clearApiKey: false
    }
    setProviderDrafts((prev) => [...prev, created])
    setSelectedProviderId(id)
    setNewPresetLabel('')
    setAddingPreset(false)
    setTestResult(null)
  }

  const handleDeleteCustomProvider = (id: string): void => {
    setProviderDrafts((prev) => {
      const next = prev.filter((item) => item.id !== id)
      if (selectedProviderId === id) {
        setSelectedProviderId(next[0]?.id ?? 'openai')
        setTestResult(null)
      }
      if (visionProviderId === id) {
        setVisionProviderId('')
        setVisionModelOverride('')
        setVisionTestResult(null)
      }
      return next
    })
  }

  const handleTest = async (): Promise<void> => {
    if (!selectedProvider) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.api.testLlmConnection({
        providerId: selectedProvider.id,
        baseUrl: selectedProvider.baseUrl,
        model: selectedProvider.model,
        ...(selectedProvider.apiKeyInput.trim()
          ? { apiKey: selectedProvider.apiKeyInput.trim() }
          : {}),
        ...(selectedProvider.clearApiKey || (!selectedProvider.hasApiKey && !selectedProvider.apiKeyInput.trim())
          ? { clearApiKey: true }
          : {})
      })
      setTestResult(res)
    } finally {
      setTesting(false)
    }
  }

  const handleFetchModels = async (targetProviderArg?: ProviderDraft): Promise<void> => {
    const target = targetProviderArg ?? selectedProvider
    if (!target) return
    setFetchingModels(true)
    setFetchModelsMsg(null)
    try {
      const res = await window.api.fetchLlmModels({
        providerId: target.id,
        baseUrl: target.baseUrl,
        ...(target.apiKeyInput.trim()
          ? { apiKey: target.apiKeyInput.trim() }
          : {}),
        ...(target.clearApiKey || (!target.hasApiKey && !target.apiKeyInput.trim())
          ? { clearApiKey: true }
          : {})
      })
      if (res.ok && res.models.length > 0) {
        setFetchedModelsMap((prev) => ({ ...prev, [target.id]: res.models }))
      }
      setFetchModelsMsg({ ok: res.ok, text: res.message })
    } catch {
      setFetchModelsMsg({ ok: false, text: '获取模型列表失败，请手动输入模型名称。' })
    } finally {
      setFetchingModels(false)
    }
  }

  const visionTargetProvider = visionProviderId
    ? providerDrafts.find((p) => p.id === visionProviderId) ?? null
    : null

  const updateVisionProvider = (patch: Partial<ProviderDraft>): void => {
    if (!visionTargetProvider) return
    setProviderDrafts((prev) =>
      prev.map((item) => (item.id === visionTargetProvider.id ? { ...item, ...patch } : item))
    )
  }

  const handleTestVision = async (): Promise<void> => {
    const target = visionTargetProvider ?? selectedProvider
    if (!target) return
    const testModel =
      (visionTargetProvider ? visionModelOverride.trim() : '') ||
      target.visionModel.trim() ||
      target.model.trim()
    setTestingVision(true)
    setVisionTestResult(null)
    try {
      const res = await window.api.testLlmConnection({
        providerId: target.id,
        baseUrl: target.baseUrl,
        model: testModel,
        ...(target.apiKeyInput.trim() ? { apiKey: target.apiKeyInput.trim() } : {}),
        ...(target.clearApiKey || (!target.hasApiKey && !target.apiKeyInput.trim())
          ? { clearApiKey: true }
          : {})
      })
      setVisionTestResult(res)
    } finally {
      setTestingVision(false)
    }
  }

  const handleCheckUpdates = async (): Promise<void> => {
    setCheckingUpdates(true)
    try {
      const res = await window.api.checkForUpdates(true)
      setUpdateResult(res)
      onUpdateResultChange?.(res)
    } finally {
      setCheckingUpdates(false)
    }
  }

  const loadMarketplace = async (): Promise<void> => {
    setLoadingMarket(true)
    setMarketNotice(null)
    try {
      const res = await window.api.fetchPluginMarketplace()
      setMarketEntries(res.entries)
      if (res.error) setMarketNotice(res.error)
    } finally {
      setLoadingMarket(false)
    }
  }

  const reloadInstalledPlugins = async (): Promise<void> => {
    const list = await window.api.listPlugins()
    setInstalledPlugins(list)
    await onPluginsChanged?.()
  }

  const handleUpdateItem = (pluginId: string, item: PluginUpdateCheckItem | null): void => {
    setPluginUpdateMap((prev) => {
      const next = { ...prev }
      if (item) {
        next[pluginId] = item
      } else {
        delete next[pluginId]
      }
      return next
    })
  }

  const handleInstallLocalPlugin = async (): Promise<void> => {
    setPluginOpMsg(null)
    try {
      const rec = await window.api.installLocalPluginDialog()
      if (!rec) return
      await reloadInstalledPlugins()
      setPluginOpMsg({
        ok: true,
        text: `已安装本地插件「${rec.manifest.name}」v${rec.manifest.version}`
      })
    } catch (err) {
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleCheckAllPluginUpdates = async (): Promise<void> => {
    if (checkingAllPluginUpdates || installedPlugins.length === 0) return
    setCheckingAllPluginUpdates(true)
    setPluginOpMsg(null)
    try {
      const res = await window.api.checkPluginUpdates()
      setPluginUpdateMap(res.items)
      const items = Object.values(res.items)
      const updatable = items.filter((item) => item.status === 'update-available').length
      const errors = items.filter((item) => item.status === 'error').length
      if (res.marketplaceFromFallback && res.marketplaceError) {
        setPluginOpMsg({ ok: false, text: res.marketplaceError })
      } else if (updatable === 0 && errors > 0) {
        setPluginOpMsg({ ok: false, text: `检查完成，${errors} 个插件检查失败` })
      } else if (updatable === 0) {
        setPluginOpMsg({ ok: true, text: '所有可检查插件均为最新版本' })
      }
    } catch (err) {
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setCheckingAllPluginUpdates(false)
    }
  }

  const handleCheckSinglePlugin = async (pluginId: string): Promise<void> => {
    if (checkingPluginIds[pluginId]) return
    setCheckingPluginIds((prev) => ({ ...prev, [pluginId]: true }))
    try {
      const res = await window.api.checkPluginUpdates(pluginId)
      setPluginUpdateMap((prev) => ({ ...prev, ...res.items }))
    } catch (err) {
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setCheckingPluginIds((prev) => ({ ...prev, [pluginId]: false }))
    }
  }

  const runPluginUpdates = async (pluginIds: string[]): Promise<void> => {
    if (pluginActionBusy || pluginIds.length === 0) return
    setPluginActionBusy(true)
    setPluginOpMsg(null)
    let updatedCount = 0
    try {
      for (const id of pluginIds) {
        await window.api.updatePlugin(id)
        updatedCount += 1
        handleUpdateItem(id, null)
      }
      setPluginOpMsg({
        ok: true,
        text: pluginIds.length > 1 ? `已更新 ${pluginIds.length} 个插件` : '插件已更新至最新版本'
      })
    } catch (err) {
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      if (updatedCount > 0) {
        await reloadInstalledPlugins()
      }
      setPluginActionBusy(false)
    }
  }

  const handleUpdatePlugin = (pluginId: string): void => {
    const newPerms = pluginUpdateMap[pluginId]?.newPermissions ?? []
    if (newPerms.length > 0) {
      setPendingPluginUpdate({ pluginIds: [pluginId], newPermissions: newPerms })
      return
    }
    void runPluginUpdates([pluginId])
  }

  const updatablePluginIds = installedPlugins
    .filter((p) => pluginUpdateMap[p.manifest.id]?.status === 'update-available')
    .map((p) => p.manifest.id)

  const filteredInstalled = installedPlugins.filter((p) => {
    const q = pluginSearch.trim().toLowerCase()
    if (!q) return true
    return (
      p.manifest.name.toLowerCase().includes(q) ||
      p.manifest.description.toLowerCase().includes(q) ||
      p.manifest.author.toLowerCase().includes(q) ||
      p.manifest.id.toLowerCase().includes(q)
    )
  })

  const handleUpdateAllPlugins = (): void => {
    if (updatablePluginIds.length === 0) return
    const allNewPerms: PluginPermission[] = []
    for (const id of updatablePluginIds) {
      for (const perm of pluginUpdateMap[id]?.newPermissions ?? []) {
        if (!allNewPerms.includes(perm)) allNewPerms.push(perm)
      }
    }
    if (allNewPerms.length > 0) {
      setPendingPluginUpdate({ pluginIds: updatablePluginIds, newPermissions: allNewPerms })
      return
    }
    void runPluginUpdates(updatablePluginIds)
  }

  const handleTogglePlugin = async (pluginId: string, nextEnabled: boolean): Promise<void> => {
    if (!nextEnabled) setExpandedPluginSettingsId((current) => current === pluginId ? null : current)
    setInstalledPlugins((prev) =>
      prev.map((p) => (p.manifest.id === pluginId ? { ...p, enabled: nextEnabled } : p))
    )
    try {
      const list = await window.api.setPluginEnabled(pluginId, nextEnabled)
      setInstalledPlugins(list)
      await onPluginsChanged?.()
    } catch (err) {
      setInstalledPlugins((prev) =>
        prev.map((p) => (p.manifest.id === pluginId ? { ...p, enabled: !nextEnabled } : p))
      )
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleUninstallPlugin = async (pluginId: string): Promise<void> => {
    try {
      const nextList = await window.api.uninstallPlugin(pluginId)
      setInstalledPlugins(nextList)
      setExpandedPluginSettingsId((current) => current === pluginId ? null : current)
      handleUpdateItem(pluginId, null)
      await onPluginsChanged?.()
      setPluginOpMsg({ ok: true, text: '已卸载插件' })
    } catch (err) {
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    }
  }

  const changeAppearance = (patch: Partial<AppearanceSettings>): void => {
    const next = { ...appearancePatch, ...patch }
    setAppearancePatch(next)
    onPreviewChange?.(next)
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    try {
      const parsedMaxTokens = maxTokensInput.trim()
        ? Number.parseInt(maxTokensInput.trim(), 10)
        : null
      const activeId = selectedProvider?.id ?? selectedProviderId
      await onSave({
        activeProviderId: activeId,
        modelProviders: providerDrafts.map((p) => ({
          id: p.id,
          label: p.label,
          baseUrl: p.baseUrl,
          model: p.model,
          fastModel: p.fastModel,
          visionModel: !visionProviderId && p.id === activeId ? '' : p.visionModel,
          builtin: p.builtin,
          ...(p.apiKeyInput.trim() ? { apiKey: p.apiKeyInput.trim() } : {}),
          ...(p.clearApiKey ? { clearApiKey: true } : {})
        })),
        visionProviderId,
        visionModelOverride: visionProviderId ? visionModelOverride : '',
        autoCheckUpdates,
        pluginSafeMode: false,
        searchProvider,
        ...(searchApiKeyInput.trim() ? { searchApiKey: searchApiKeyInput.trim() } : {}),
        searxngUrl,
        aiSearchBaseUrl,
        aiSearchModel,
        ...(aiSearchApiKeyInput.trim() ? { aiSearchApiKey: aiSearchApiKeyInput.trim() } : {}),
        aiSearchExtraBody,
        ...appearancePatch,
        closeBehavior,
        customPrompts: prompts,
        temperature,
        maxTokens:
          parsedMaxTokens && !Number.isNaN(parsedMaxTokens) ? parsedMaxTokens : null
      })

      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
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
        className="modal-panel settings-modal"
        onMouseDown={(e) => {
          mouseDownOnBackdropRef.current = false
          e.stopPropagation()
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <strong className="settings-modal-title">设置</strong>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="settings-tabs">
          <button
            className={`settings-tab-btn ${tab === 'model' ? 'active' : ''}`}
            onClick={() => setTab('model')}
          >
            模型接口
          </button>
          <button
            className={`settings-tab-btn ${tab === 'prompts' ? 'active' : ''}`}
            onClick={() => setTab('prompts')}
          >
            提示词与参数
          </button>
          <button
            className={`settings-tab-btn ${tab === 'appearance' ? 'active' : ''}`}
            onClick={() => setTab('appearance')}
          >
            外观与排版
          </button>
          <button
            className={`settings-tab-btn ${tab === 'general' ? 'active' : ''}`}
            onClick={() => setTab('general')}
          >
            联网与窗口
          </button>
          <button
            className={`settings-tab-btn ${tab === 'plugins' ? 'active' : ''}`}
            onClick={() => setTab('plugins')}
          >
            插件
          </button>
          <button
            className={`settings-tab-btn ${tab === 'about' ? 'active' : ''}`}
            onClick={() => setTab('about')}
          >
            关于月光
          </button>
        </div>

        <div className={`modal-body${tab === 'plugins' ? ' is-plugins-tab' : ''}`}>
          {tab === 'model' && selectedProvider && (
            <section>
              <div className="model-mode-bar">
                <div className="segmented-control">
                  <button
                    type="button"
                    className={`segmented-btn${modelSubTab === 'primary' ? ' active' : ''}`}
                    aria-pressed={modelSubTab === 'primary'}
                    onClick={() => {
                      setModelSubTab('primary')
                      setFetchModelsMsg(null)
                    }}
                  >
                    <Cpu size={13} aria-hidden="true" />
                    <span>主力模型</span>
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn${modelSubTab === 'vision' ? ' active' : ''}`}
                    aria-pressed={modelSubTab === 'vision'}
                    onClick={() => {
                      setModelSubTab('vision')
                      setFetchModelsMsg(null)
                    }}
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>视觉模型</span>
                  </button>
                </div>
                <span className="model-mode-hint">
                  {modelSubTab === 'primary'
                    ? '用于阅读问答与划词解析'
                    : '默认沿用主力模型，设置后识图优先使用'}
                </span>
              </div>

              {modelSubTab === 'primary' ? (
                <>
                  <div className="preset-chips">
                    {providerDrafts.map((p) => {
                      const active = p.id === selectedProvider.id
                      const ready = isProviderReady(p)
                      if (p.builtin) {
                        return (
                          <button
                            key={p.id}
                            className={`preset-chip ${active ? 'active' : ''}`}
                            onClick={() => {
                              setSelectedProviderId(p.id)
                              setTestResult(null)
                              setFetchModelsMsg(null)
                            }}
                          >
                            {ready && <span className="provider-dot" aria-hidden="true" />}
                            <span>{p.label}</span>
                          </button>
                        )
                      }
                      return (
                        <span key={p.id} className={`preset-chip ${active ? 'active' : ''}`}>
                          <button
                            onClick={() => {
                              setSelectedProviderId(p.id)
                              setTestResult(null)
                              setFetchModelsMsg(null)
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                          >
                            {ready && <span className="provider-dot" aria-hidden="true" />}
                            <span>{p.label}</span>
                          </button>
                          <button
                            className="preset-chip-del"
                            onClick={() => handleDeleteCustomProvider(p.id)}
                            title="删除此服务商"
                            aria-label="删除服务商"
                          >
                            ×
                          </button>
                        </span>
                      )
                    })}

                    <button
                      className={`preset-chip ${addingPreset ? 'active' : ''}`}
                      onClick={() => setAddingPreset((v) => !v)}
                      title="新增独立保存的自定义模型服务商"
                    >
                      <Plus size={11} />
                      <span>新增服务商</span>
                    </button>
                  </div>

                  {addingPreset && (
                    <div className="settings-inline-preset-form">
                      <input
                        className="form-input"
                        placeholder="输入服务商名称，如中转站"
                        value={newPresetLabel}
                        onChange={(e) => setNewPresetLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleAddCustomPreset()
                        }}
                      />
                      <button
                        className="btn-primary btn-sm"
                        style={{ flexShrink: 0 }}
                        onClick={handleAddCustomPreset}
                      >
                        添加
                      </button>
                    </div>
                  )}

                  <div className="provider-header-row">
                    <span className="provider-header-title">
                      当前使用：{selectedProvider.label}
                    </span>
                    <span
                      className={`provider-status-badge ${
                        isProviderReady(selectedProvider) ? 'is-ready' : 'is-empty'
                      }`}
                    >
                      {isLocalModelEndpoint(selectedProvider.baseUrl)
                        ? '本地免密钥'
                        : (selectedProvider.hasApiKey && !selectedProvider.clearApiKey) ||
                            selectedProvider.apiKeyInput.trim()
                          ? '已配置密钥'
                          : '未配置密钥'}
                    </span>
                  </div>

                  {!selectedProvider.builtin && (
                    <div className="form-field">
                      <label className="form-label">服务商名称</label>
                      <input
                        className="form-input"
                        value={selectedProvider.label}
                        onChange={(e) => updateSelectedProvider({ label: e.target.value })}
                        placeholder="例如：中转站"
                      />
                    </div>
                  )}

                  <div className="form-field">
                    <label className="form-label">Base URL</label>
                    <input
                      className="form-input"
                      value={selectedProvider.baseUrl}
                      onChange={(e) => updateSelectedProvider({ baseUrl: e.target.value })}
                      placeholder="https://api.openai.com/v1"
                    />
                  </div>

                  {((selectedProvider.id !== 'ollama' && selectedProvider.id !== 'lmstudio') ||
                    !isLocalModelEndpoint(selectedProvider.baseUrl)) && (
                    <div className="form-field">
                      <label className="form-label">API Key</label>
                      <div className="input-with-action">
                        <input
                          type="password"
                          className="form-input"
                          value={selectedProvider.apiKeyInput}
                          onChange={(e) =>
                            updateSelectedProvider({
                              apiKeyInput: e.target.value,
                              clearApiKey: false
                            })
                          }
                          placeholder={
                            selectedProvider.hasApiKey && !selectedProvider.clearApiKey
                              ? `已保存 ${selectedProvider.apiKeyPreview}，留空保持不变`
                              : '输入 API Key'
                          }
                        />
                        {((selectedProvider.hasApiKey && !selectedProvider.clearApiKey) ||
                          selectedProvider.apiKeyInput.trim()) && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() =>
                              updateSelectedProvider({ apiKeyInput: '', clearApiKey: true })
                            }
                            title="清除此服务商已保存的 API Key"
                          >
                            清除
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div className="form-field">
                      <label className="form-label">主力模型</label>
                      <ModelComboInput
                        value={selectedProvider.model}
                        models={fetchedModelsMap[selectedProvider.id] ?? []}
                        onChange={(next) => updateSelectedProvider({ model: next })}
                        placeholder="gpt-4o / gemini-2.5-flash"
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">快速模型</label>
                      <ModelComboInput
                        value={selectedProvider.fastModel}
                        models={fetchedModelsMap[selectedProvider.id] ?? []}
                        onChange={(next) => updateSelectedProvider({ fastModel: next })}
                        placeholder="gpt-4o-mini"
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void handleFetchModels()}
                      disabled={fetchingModels}
                      title="从当前服务商的 /models 接口获取可用模型列表"
                    >
                      <RefreshCw size={12} className={fetchingModels ? 'is-spinning' : ''} />
                      <span>{fetchingModels ? '正在获取' : '获取模型'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void handleTest()}
                      disabled={testing}
                    >
                      {testing ? '正在测试' : '测试连接'}
                    </button>
                    {fetchModelsMsg && (
                      <span
                        className="settings-inline-feedback"
                        style={{ color: fetchModelsMsg.ok ? 'var(--accent)' : 'var(--danger)' }}
                      >
                        {fetchModelsMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                        <span>{fetchModelsMsg.text}</span>
                      </span>
                    )}
                    {testResult && (
                      <span
                        className="settings-inline-feedback"
                        style={{ color: testResult.ok ? 'var(--accent)' : 'var(--danger)' }}
                      >
                        {testResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                        <span>{testResult.message}</span>
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="preset-chips">
                    <button
                      type="button"
                      className={`preset-chip ${!visionProviderId ? 'active' : ''}`}
                      onClick={() => {
                        setVisionProviderId('')
                        setVisionModelOverride('')
                        updateSelectedProvider({ visionModel: '' })
                        setVisionTestResult(null)
                        setFetchModelsMsg(null)
                      }}
                    >
                      <span>沿用主力模型</span>
                    </button>
                    {providerDrafts.map((p) => {
                      const active = visionProviderId === p.id
                      const ready = isProviderReady(p)
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className={`preset-chip ${active ? 'active' : ''}`}
                          onClick={() => {
                            setVisionProviderId(p.id)
                            setVisionModelOverride(p.visionModel || '')
                            setVisionTestResult(null)
                            setFetchModelsMsg(null)
                          }}
                        >
                          {ready && <span className="provider-dot" aria-hidden="true" />}
                          <span>{p.label}</span>
                        </button>
                      )
                    })}
                  </div>

                  {!visionTargetProvider ? (
                    <div className="settings-card-box">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 'var(--ui-text-13-5)' }}>当前沿用主力模型</strong>
                        <span className="plugin-badge is-accent">
                          {selectedProvider.label} · {selectedProvider.model || '未设置模型'}
                        </span>
                      </div>
                      <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-secondary)' }}>
                        点击上方服务商可单独设置视觉模型
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="provider-header-row">
                        <span className="provider-header-title">
                          视觉服务商：{visionTargetProvider.label}
                        </span>
                        <span
                          className={`provider-status-badge ${
                            isProviderReady(visionTargetProvider) ? 'is-ready' : 'is-empty'
                          }`}
                        >
                          {isLocalModelEndpoint(visionTargetProvider.baseUrl)
                            ? '本地免密钥'
                            : (visionTargetProvider.hasApiKey && !visionTargetProvider.clearApiKey) ||
                                visionTargetProvider.apiKeyInput.trim()
                              ? '已配置密钥'
                              : '未配置密钥'}
                        </span>
                      </div>

                      <div className="form-field">
                        <label className="form-label">Base URL</label>
                        <input
                          className="form-input"
                          value={visionTargetProvider.baseUrl}
                          onChange={(e) => updateVisionProvider({ baseUrl: e.target.value })}
                          placeholder="https://api.openai.com/v1"
                        />
                      </div>

                      {((visionTargetProvider.id !== 'ollama' &&
                        visionTargetProvider.id !== 'lmstudio') ||
                        !isLocalModelEndpoint(visionTargetProvider.baseUrl)) && (
                        <div className="form-field">
                          <label className="form-label">API Key</label>
                          <div className="input-with-action">
                            <input
                              type="password"
                              className="form-input"
                              value={visionTargetProvider.apiKeyInput}
                              onChange={(e) =>
                                updateVisionProvider({
                                  apiKeyInput: e.target.value,
                                  clearApiKey: false
                                })
                              }
                              placeholder={
                                visionTargetProvider.hasApiKey &&
                                !visionTargetProvider.clearApiKey
                                  ? `已保存 ${visionTargetProvider.apiKeyPreview}，留空保持不变`
                                  : '输入 API Key'
                              }
                            />
                            {((visionTargetProvider.hasApiKey &&
                              !visionTargetProvider.clearApiKey) ||
                              visionTargetProvider.apiKeyInput.trim()) && (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                onClick={() =>
                                  updateVisionProvider({ apiKeyInput: '', clearApiKey: true })
                                }
                                title="清除此服务商已保存的 API Key"
                              >
                                清除
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="form-field">
                        <label className="form-label">视觉模型</label>
                        <ModelComboInput
                          value={visionModelOverride}
                          models={fetchedModelsMap[visionTargetProvider.id] ?? []}
                          onChange={(next) => {
                            setVisionModelOverride(next)
                            updateVisionProvider({ visionModel: next })
                          }}
                          placeholder={
                            visionTargetProvider.model || 'qwen-vl-max / gpt-4o / gemini-2.5-flash'
                          }
                        />
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={fetchingModels}
                          onClick={() => void handleFetchModels(visionTargetProvider)}
                        >
                          <RefreshCw size={12} className={fetchingModels ? 'is-spinning' : ''} />
                          <span>{fetchingModels ? '正在获取' : '获取模型'}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={testingVision}
                          onClick={() => void handleTestVision()}
                        >
                          {testingVision ? '正在测试' : '测试连接'}
                        </button>
                        {fetchModelsMsg && (
                          <span
                            className="settings-inline-feedback"
                            style={{ color: fetchModelsMsg.ok ? 'var(--accent)' : 'var(--danger)' }}
                          >
                            {fetchModelsMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                            <span>{fetchModelsMsg.text}</span>
                          </span>
                        )}
                        {visionTestResult && (
                          <span
                            className="settings-inline-feedback"
                            style={{ color: visionTestResult.ok ? 'var(--accent)' : 'var(--danger)' }}
                          >
                            {visionTestResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                            <span>{visionTestResult.message}</span>
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
            </section>
          )}

          {tab === 'prompts' && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="form-field" style={{ marginBottom: 0 }}>
                  <label className="form-label">
                    采样温度 (Temperature)：{temperature.toFixed(2)}
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.05}
                    value={temperature}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                  />
                </div>
                <div className="form-field" style={{ marginBottom: 0 }}>
                  <label className="form-label">最大输出 Token（留空不限制）</label>
                  <input
                    type="number"
                    min={64}
                    max={32768}
                    className="form-input"
                    value={maxTokensInput}
                    onChange={(e) => setMaxTokensInput(e.target.value)}
                    placeholder="默认"
                  />
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingTop: 6,
                  borderTop: '1px solid var(--border-subtle)'
                }}
              >
                <span className="settings-subsection-title">
                  自定义系统提示词
                </span>
                <button
                  className="btn-secondary btn-sm"
                  onClick={() => setPrompts({ ...DEFAULT_PROMPTS })}
                >
                  <RotateCcw size={12} />
                  <span>全部恢复默认</span>
                </button>
              </div>

              {PROMPT_META.map((item) => (
                <div key={item.key} className="form-field" style={{ marginBottom: 0 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between'
                    }}
                  >
                    <label className="form-label">
                      {item.label}
                      <span className="form-label-hint">
                        {item.description}
                      </span>
                    </label>
                    {prompts[item.key] !== DEFAULT_PROMPTS[item.key] && (
                      <button
                        className="icon-btn prompt-reset-btn"
                        onClick={() =>
                          setPrompts((prev) => ({
                            ...prev,
                            [item.key]: DEFAULT_PROMPTS[item.key]
                          }))
                        }
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                  <textarea
                    className="form-textarea"
                    rows={3}
                    value={prompts[item.key]}
                    onChange={(e) =>
                      setPrompts((prev) => ({ ...prev, [item.key]: e.target.value }))
                    }
                  />
                </div>
              ))}
            </section>
          )}

          {tab === 'appearance' && (
            <AppearanceControls settings={{ ...settings, ...appearancePatch }} onChange={changeAppearance} />
          )}

          {tab === 'general' && (
            <>
              <section>
                <h3 className="form-section-title">联网搜索</h3>
                <div className="form-field">
                  <label className="form-label">搜索引擎</label>
                  <select
                    className="form-select"
                    value={searchProvider}
                    onChange={(e) => setSearchProvider(e.target.value as SearchProvider)}
                  >
                    <option value="duckduckgo">DuckDuckGo</option>
                    <option value="baidu">百度搜索</option>
                    <option value="custom-ai">自定义 AI 搜索引擎</option>
                    <option value="tavily">Tavily</option>
                    <option value="serper">Serper</option>
                    <option value="bocha">博查 (Bocha)</option>
                    <option value="searxng">SearXNG</option>
                  </select>
                </div>

                {searchProvider === 'baidu' && (
                  <div className="form-field">
                    <label className="form-label">百度千帆 AI Search Key（可选，留空走百度网页检索）</label>
                    <input
                      type="password"
                      className="form-input"
                      value={searchApiKeyInput}
                      onChange={(e) => setSearchApiKeyInput(e.target.value)}
                      placeholder={
                        settings.hasSearchApiKey
                          ? `已保存 (${settings.searchApiKeyPreview})，留空保持不变`
                          : '留空直接使用百度网页搜索，或填写千帆 Bearer Key'
                      }
                    />
                  </div>
                )}

                {searchProvider === 'custom-ai' && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: 10,
                      borderRadius: 9,
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      marginBottom: 10
                    }}
                  >
                    <div className="form-field" style={{ marginBottom: 0 }}>
                      <label className="form-label">AI 搜索接口 Base URL（留空复用主力模型地址）</label>
                      <input
                        className="form-input"
                        value={aiSearchBaseUrl}
                        onChange={(e) => setAiSearchBaseUrl(e.target.value)}
                        placeholder="https://api.perplexity.ai"
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <div className="form-field" style={{ marginBottom: 0 }}>
                        <label className="form-label">AI 搜索模型（留空复用主力模型）</label>
                        <input
                          className="form-input"
                          value={aiSearchModel}
                          onChange={(e) => setAiSearchModel(e.target.value)}
                          placeholder="sonar / qwen-plus"
                        />
                      </div>
                      <div className="form-field" style={{ marginBottom: 0 }}>
                        <label className="form-label">AI 搜索 API Key（留空复用主力 Key）</label>
                        <input
                          type="password"
                          className="form-input"
                          value={aiSearchApiKeyInput}
                          onChange={(e) => setAiSearchApiKeyInput(e.target.value)}
                          placeholder={
                            settings.hasAiSearchApiKey
                              ? `已保存 (${settings.aiSearchApiKeyPreview})`
                              : '可选独立密钥'
                          }
                        />
                      </div>
                    </div>

                    <div className="form-field" style={{ marginBottom: 0 }}>
                      <label className="form-label">附加请求参数 JSON（可选）</label>
                      <input
                        className="form-input"
                        value={aiSearchExtraBody}
                        onChange={(e) => setAiSearchExtraBody(e.target.value)}
                        placeholder='例如：{"enable_search": true}'
                      />
                    </div>
                  </div>
                )}

                {(searchProvider === 'tavily' ||
                  searchProvider === 'serper' ||
                  searchProvider === 'bocha') && (
                  <div className="form-field">
                    <label className="form-label">搜索 API Key</label>
                    <input
                      type="password"
                      className="form-input"
                      value={searchApiKeyInput}
                      onChange={(e) => setSearchApiKeyInput(e.target.value)}
                      placeholder={
                        settings.hasSearchApiKey
                          ? `已保存 (${settings.searchApiKeyPreview})，留空保持不变`
                          : '输入 API Key'
                      }
                    />
                  </div>
                )}

                {searchProvider === 'searxng' && (
                  <div className="form-field">
                    <label className="form-label">SearXNG 实例地址</label>
                    <input
                      className="form-input"
                      value={searxngUrl}
                      onChange={(e) => setSearxngUrl(e.target.value)}
                      placeholder="http://localhost:8080"
                    />
                  </div>
                )}
              </section>

              <section>
                <h3 className="form-section-title">窗口与数据存储</h3>
                <div className="form-field">
                  <label className="form-label">关闭主窗口时</label>
                  <select
                    className="form-select"
                    value={closeBehavior}
                    onChange={(e) => setCloseBehavior(e.target.value as CloseBehavior)}
                  >
                    <option value="tray">
                      {isMac ? '隐藏到菜单栏与 Dock（保留后台）' : '最小化到系统托盘'}
                    </option>
                    <option value="quit">直接退出程序</option>
                  </select>
                </div>

                <div className="settings-data-dir">
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: 'var(--text-secondary)'
                    }}
                    title={dataDir}
                  >
                    数据目录：{dataDir || '加载中…'}
                  </span>
                  <button
                    className="btn-secondary btn-sm"
                    style={{ flexShrink: 0 }}
                    onClick={() => void window.api.openDataDir()}
                  >
                    <FolderOpen size={13} />
                    <span>打开目录</span>
                  </button>
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginTop: 12,
                    fontSize: 'var(--ui-text-13-5)',
                    cursor: 'pointer'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={autoCheckUpdates}
                    onChange={(e) => setAutoCheckUpdates(e.target.checked)}
                  />
                  <span>启动时自动检查 GitHub Releases 新版本通知</span>
                </label>
              </section>
            </>
          )}

          {tab === 'plugins' && (
            <section className="settings-plugins-view">
              <div className="settings-plugins-toolbar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <strong style={{ fontSize: 'var(--ui-text-13-5)', flexShrink: 0 }}>已安装 ({installedPlugins.length})</strong>
                  <input
                    className="form-input"
                    style={{ flex: 1, minWidth: 120, height: 30, fontSize: 'var(--ui-text-13)' }}
                    placeholder="搜索已安装插件…"
                    value={pluginSearch}
                    onChange={(e) => setPluginSearch(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    onClick={() => {
                      setMarketOpen(true)
                      if (marketEntries.length === 0) void loadMarketplace()
                    }}
                  >
                    <span>浏览社区市场</span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={installedPlugins.length === 0 || checkingAllPluginUpdates}
                    onClick={() => void handleCheckAllPluginUpdates()}
                  >
                    <RefreshCw size={13} className={checkingAllPluginUpdates ? 'is-spinning' : ''} />
                    <span>{checkingAllPluginUpdates ? '正在检查' : '检查更新'}</span>
                    {updatablePluginIds.length > 0 && (
                      <span className="plugin-badge is-accent">{updatablePluginIds.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => void handleInstallLocalPlugin()}
                    title="导入本地 .zip 插件压缩包"
                  >
                    <FolderOpen size={13} />
                    <span>本地安装</span>
                  </button>
                </div>
              </div>

              {pluginOpMsg && (
                <div
                  className="settings-inline-feedback"
                  style={{ color: pluginOpMsg.ok ? 'var(--accent)' : 'var(--danger)', flexShrink: 0 }}
                >
                  {pluginOpMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  <span>{pluginOpMsg.text}</span>
                </div>
              )}

              {updatablePluginIds.length > 0 && (
                <div className="plugin-update-banner" style={{ flexShrink: 0 }}>
                  <ArrowUpCircle size={14} />
                  <span style={{ flex: 1 }}>发现 {updatablePluginIds.length} 个插件有新版本</span>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={pluginActionBusy}
                    onClick={handleUpdateAllPlugins}
                  >
                    全部更新
                  </button>
                </div>
              )}

              {pendingPluginUpdate && (
                <div className="settings-card-box" style={{ borderColor: 'var(--accent)', flexShrink: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <ShieldAlert size={15} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 'var(--ui-text-13-5)' }}>
                      确认更新{pendingPluginUpdate.pluginIds.length > 1 ? ` ${pendingPluginUpdate.pluginIds.length} 个插件` : '插件'}并授予以下新增权限：
                    </strong>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {pendingPluginUpdate.newPermissions.map((perm) => (
                      <span
                        key={perm}
                        className="plugin-badge is-accent"
                        title={PLUGIN_PERMISSION_META[perm]?.description}
                      >
                        {PLUGIN_PERMISSION_META[perm]?.label ?? perm}
                      </span>
                    ))}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => setPendingPluginUpdate(null)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      disabled={pluginActionBusy}
                      onClick={() => {
                        const ids = pendingPluginUpdate.pluginIds
                        setPendingPluginUpdate(null)
                        void runPluginUpdates(ids)
                      }}
                    >
                      确认更新
                    </button>
                  </div>
                </div>
              )}

              <div className="plugin-installed-list">
                {installedPlugins.length === 0 ? (
                  <div className="settings-card-box" style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)' }}>
                    <span>
                      暂未安装任何插件。可点击「浏览社区市场」一键安装社区插件，或点击「本地安装」导入 .zip 插件压缩包。
                    </span>
                  </div>
                ) : filteredInstalled.length === 0 ? (
                  <div className="settings-card-box" style={{ color: 'var(--text-muted)', fontSize: 'var(--ui-text-13)' }}>
                    <span>没有匹配「{pluginSearch.trim()}」的已安装插件</span>
                  </div>
                ) : (
                  filteredInstalled
                    .map((p) => {
                      const settingsPanels = p.enabled && !pluginErrors[p.manifest.id]
                        ? pluginSettingsPanels.filter((panel) => panel.pluginId === p.manifest.id)
                        : []
                      const settingsExpanded = expandedPluginSettingsId === p.manifest.id
                      const settingsPanelId = `plugin-settings-${p.manifest.id}`
                      const updateInfo = pluginUpdateMap[p.manifest.id]
                      const marketMatch = marketEntries.find((entry) => entry.id === p.manifest.id)
                      const homepageUrl = resolvePluginHomepageUrl({
                        homepage:
                          p.manifest.homepage ||
                          p.homepage ||
                          updateInfo?.homepageUrl ||
                          marketMatch?.homepage,
                        repo: p.repo || updateInfo?.githubRepo || marketMatch?.repo
                      })
                      const checkingSingle = Boolean(checkingPluginIds[p.manifest.id])
                      return (
                        <div key={p.manifest.id} className="plugin-card">
                          <div className="plugin-card-head">
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong>{p.manifest.name}</strong>
                                <span className="plugin-badge">v{p.manifest.version}</span>
                                {updateInfo?.status === 'update-available' && (
                                  <span className="plugin-badge is-accent">
                                    可更新 v{updateInfo.latestVersion}
                                  </span>
                                )}
                                {updateInfo?.status === 'up-to-date' && (
                                  <span className="plugin-badge">已是最新</span>
                                )}
                                {updateInfo?.status === 'unsupported' && (
                                  <span className="plugin-badge">本地插件</span>
                                )}
                                {updateInfo?.status === 'error' && (
                                  <span className="plugin-badge is-warn" title={updateInfo.error}>
                                    检查失败
                                  </span>
                                )}
                                <span className="plugin-badge">
                                  {p.manifest.isDesktopOnly ? '仅桌面端' : '全平台通用'}
                                </span>
                                <span className="plugin-badge">{p.manifest.author}</span>
                              </div>
                              <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-secondary)', marginTop: 4 }}>
                                {p.manifest.description}
                              </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {settingsPanels.length > 0 && (
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  aria-label={`${p.manifest.name}设置`}
                                  aria-controls={settingsPanelId}
                                  aria-expanded={settingsExpanded}
                                  onClick={() => setExpandedPluginSettingsId(settingsExpanded ? null : p.manifest.id)}
                                >
                                  设置
                                </button>
                              )}
                              {homepageUrl && (
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title="打开插件主页 / GitHub 仓库"
                                  onClick={() => void window.api.openExternal(homepageUrl)}
                                >
                                  <ExternalLink size={14} />
                                </button>
                              )}
                              {updateInfo?.status === 'update-available' && (
                                <button
                                  type="button"
                                  className="btn-primary btn-sm"
                                  disabled={pluginActionBusy}
                                  onClick={() => handleUpdatePlugin(p.manifest.id)}
                                >
                                  更新
                                </button>
                              )}
                              <button
                                type="button"
                                className="icon-btn"
                                title="检查更新"
                                disabled={checkingSingle}
                                onClick={() => void handleCheckSinglePlugin(p.manifest.id)}
                              >
                                <RefreshCw size={14} className={checkingSingle ? 'is-spinning' : ''} />
                              </button>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={p.enabled}
                                aria-label={`${p.enabled ? '停用' : '启用'}插件 ${p.manifest.name}`}
                                title={p.enabled ? '已启用' : '已禁用'}
                                className={`mb-switch${p.enabled ? ' is-checked' : ''}`}
                                onClick={() => void handleTogglePlugin(p.manifest.id, !p.enabled)}
                              >
                                <span className="mb-switch-thumb" />
                              </button>
                              <button
                                type="button"
                                className={`icon-btn${confirmUninstallId === p.manifest.id ? ' is-confirming' : ''}`}
                                title={confirmUninstallId === p.manifest.id ? '再次点击确认卸载' : '卸载插件'}
                                onClick={() => {
                                  if (confirmUninstallId === p.manifest.id) {
                                    setConfirmUninstallId(null)
                                    void handleUninstallPlugin(p.manifest.id)
                                  } else {
                                    setConfirmUninstallId(p.manifest.id)
                                  }
                                }}
                              >
                                {confirmUninstallId === p.manifest.id ? (
                                  <span style={{ fontSize: 'var(--ui-text-13)', whiteSpace: 'nowrap' }}>确认卸载</span>
                                ) : (
                                  <Trash2 size={14} />
                                )}
                              </button>
                            </div>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {p.manifest.permissions.map((perm) => (
                              <span key={perm} className="plugin-badge">
                                {PLUGIN_PERMISSION_META[perm]?.label ?? perm}
                              </span>
                            ))}
                          </div>
                          {pluginErrors[p.manifest.id] && (
                            <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--danger)' }}>
                              加载失败：{pluginErrors[p.manifest.id]}
                            </div>
                          )}
                          {settingsPanels.length > 0 && (
                            <div id={settingsPanelId} hidden={!settingsExpanded}>
                              {settingsExpanded && settingsPanels.map((panel) => (
                                <section key={panel.id} className="plugin-settings-panel">
                                  <h3>{panel.title}</h3>
                                  <PluginPanel panel={panel} activeDoc={activeDoc} notes={notes} onShowToast={onShowToast} />
                                </section>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })
                )}
              </div>
            </section>
          )}

          {tab === 'about' && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="about-hero-card">
                <BrandLogo size={42} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 'var(--ui-text-16)' }}>MoonBeam 月光阅读器</strong>
                    <span className="plugin-badge is-accent">
                      {appVersion ? `v${appVersion}` : '桌面版'}
                    </span>
                  </div>
                  <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-secondary)', marginTop: 4 }}>
                    专注离线阅读、批注摘录与大模型伴读的开源跨端学习工作台
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={checkingUpdates}
                  onClick={() => void handleCheckUpdates()}
                >
                  <RefreshCw size={13} className={checkingUpdates ? 'is-spinning' : ''} />
                  <span>{checkingUpdates ? '正在检查' : '检查更新'}</span>
                </button>
              </div>

              <div className="settings-card-box">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 'var(--ui-text-13-5)' }}>版本更新状态</strong>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--ui-text-13)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={autoCheckUpdates}
                      onChange={(e) => setAutoCheckUpdates(e.target.checked)}
                    />
                    <span>启动时自动检查</span>
                  </label>
                </div>

                {!updateResult ? (
                  <div style={{ fontSize: 'var(--ui-text-13)', color: 'var(--text-muted)' }}>
                    点击右上角「检查更新」，向 GitHub Releases 查询最新版本与更新日志。
                  </div>
                ) : updateResult.status === 'up-to-date' ? (
                  <div className="settings-inline-feedback" style={{ color: 'var(--accent)' }}>
                    <CheckCircle2 size={15} />
                    <span>
                      当前已是最新版本
                      {updateResult.latestVersion ? `（v${updateResult.latestVersion}）` : ''}
                    </span>
                  </div>
                ) : updateResult.status === 'update-available' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="settings-inline-feedback" style={{ color: 'var(--accent)' }}>
                      <ArrowUpCircle size={15} />
                      <span>
                        发现新版本 v{updateResult.latestVersion}
                        {updateResult.releaseName ? ` · ${updateResult.releaseName}` : ''}
                      </span>
                    </div>
                    {updateResult.releaseNotes && (
                      <pre
                        style={{
                          margin: 0,
                          padding: 10,
                          maxHeight: 140,
                          overflowY: 'auto',
                          borderRadius: 8,
                          background: 'var(--bg-paper)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 'var(--ui-text-13)',
                          whiteSpace: 'pre-wrap',
                          fontFamily: 'inherit'
                        }}
                      >
                        {updateResult.releaseNotes}
                      </pre>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {updateResult.asset && (
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          onClick={() => void window.api.openExternal(updateResult.asset!.url)}
                        >
                          <ExternalLink size={12} />
                          <span>下载本机安装包 ({updateResult.asset.name})</span>
                        </button>
                      )}
                      {updateResult.htmlUrl && (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => void window.api.openExternal(updateResult.htmlUrl!)}
                        >
                          <ExternalLink size={12} />
                          <span>查看 Release 详情</span>
                        </button>
                      )}
                      {updateResult.latestVersion && (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() =>
                            void onSave({ ignoredUpdateVersion: updateResult.latestVersion })
                          }
                        >
                          忽略此版本
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="settings-inline-feedback" style={{ color: 'var(--danger)' }}>
                    <XCircle size={15} />
                    <span>{updateResult.error || '检查更新失败，请检查网络连接。'}</span>
                  </div>
                )}
              </div>

              <div className="settings-card-box">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: 'var(--ui-text-13-5)' }}>核心维护与社区贡献者</strong>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => void window.api.openExternal(CONTRIBUTORS_URL)}
                  >
                    <ExternalLink size={12} />
                    <span>全部贡献者</span>
                  </button>
                </div>
                <div className="contributor-grid">
                  {contributors.map((c) => (
                    <button
                      key={c.login}
                      type="button"
                      className="contributor-card"
                      onClick={() => void window.api.openExternal(c.url)}
                    >
                      <span style={{ fontWeight: 600 }}>@{c.login}</span>
                      <ExternalLink size={12} style={{ color: 'var(--text-muted)' }} />
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => void window.api.openExternal(REPO_URL)}
                >
                  <ExternalLink size={12} />
                  <span>GitHub 仓库</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => void window.api.openExternal(RELEASES_URL)}
                >
                  <ExternalLink size={12} />
                  <span>历史发布版本</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => void window.api.openExternal(ISSUES_URL)}
                >
                  <ExternalLink size={12} />
                  <span>问题反馈 (Issues)</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => void window.api.openExternal(LICENSE_URL)}
                >
                  <ExternalLink size={12} />
                  <span>MIT 开源协议</span>
                </button>
              </div>
            </section>
          )}
        </div>

        <PluginMarketplaceModal
          open={marketOpen}
          onClose={() => setMarketOpen(false)}
          appVersion={appVersion}
          installedPlugins={installedPlugins}
          marketEntries={marketEntries}
          marketNotice={marketNotice}
          loadingMarket={loadingMarket}
          pluginUpdateMap={pluginUpdateMap}
          onRefreshMarketplace={loadMarketplace}
          onPluginsChanged={reloadInstalledPlugins}
          onUpdateItem={handleUpdateItem}
        />

        <div className="modal-footer">
          <span className="settings-version">
            MoonBeam {appVersion ? `v${appVersion}` : ''}
          </span>
          <div className="modal-footer-actions">
            <button className="btn-secondary" onClick={onClose}>
              取消
            </button>
            <button className="btn-primary" onClick={() => void handleSave()} disabled={saving}>
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
