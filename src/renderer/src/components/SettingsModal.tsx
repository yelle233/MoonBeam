import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Lock,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Store,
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
import { getPluginClassification, PLUGIN_PERMISSION_META, resolvePluginHomepageUrl } from '../../../shared/plugins'
import type {
  AppSettings,
  AppSettingsUpdate,
  CloseBehavior,
  ContributorInfo,
  CustomPrompts,
  DataDirChangeMode,
  DataDirInfo,
  DataDirInspectResult,
  DocumentRecord,
  InstalledPluginRecord,
  MarketplacePluginEntry,
  ModelProviderProfile,
  NoteRecord,
  PluginPermission,
  PluginUpdateCheckItem,
  SearchProvider,
  TestConnectionResult,
  UpdateCheckResult,
  UpdateDownloadState
} from '../../../shared/types'
import type { RegisteredPluginPanel } from '../engine/pluginRuntime'
import { AppearanceControls } from './AppearanceControls'
import type { AppearanceSettings } from './AppearanceControls'
import { BrandLogo } from './BrandLogo'
import { MarkdownView } from './MarkdownView'
import { SelectMenu } from './SelectMenu'
import { PluginMarketplaceModal } from './PluginMarketplaceModal'
import { PluginPanel } from './PluginPanel'
import { PluginCover, PluginClassification } from './PluginArtwork'
import { PluginDialog } from './PluginDialog'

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

interface DataDirPlan {
  targetDir: string
  inspect: DataDirInspectResult
  isReset: boolean
  mode: DataDirChangeMode
  cleanupOldData: boolean
}

function FileAssociationSwitch({
  enabled,
  disabled,
  onChange
}: {
  enabled: boolean
  disabled: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="form-field">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div className="form-label">文件关联</div>
          <p className="form-label-hint">在系统「打开方式」中显示月光，支持 PDF、EPUB、Markdown、Word 和 TXT。不更改默认应用。</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="文件关联"
          disabled={disabled}
          className={`mb-switch${enabled ? ' is-checked' : ''}`}
          onClick={() => onChange(!enabled)}
        >
          <span className="mb-switch-thumb" />
        </button>
      </div>
    </div>
  )
}

function formatDataDirBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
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
  onClose,
  onSave,
  onPreviewChange,
  onPluginsChanged,
  onUpdateResultChange
}) => {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const fileAssociationsSupported = settings.fileAssociationsSupported === true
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
  const [fileAssociationsEnabled, setFileAssociationsEnabled] = useState(settings.fileAssociationsEnabled ?? false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const [prompts, setPrompts] = useState<CustomPrompts>(settings.customPrompts)
  const [temperature, setTemperature] = useState(settings.temperature)
  const [maxTokensInput, setMaxTokensInput] = useState(
    settings.maxTokens ? String(settings.maxTokens) : ''
  )
  const [dataDir, setDataDir] = useState('')
  const [dataDirInfo, setDataDirInfo] = useState<DataDirInfo | null>(null)
  const [dataDirPlan, setDataDirPlan] = useState<DataDirPlan | null>(null)
  const [dataDirError, setDataDirError] = useState<string | null>(null)
  const [dataDirBusy, setDataDirBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [appVersion, setAppVersion] = useState('')

  const planDataDirTarget = async (targetDir: string, isReset = false) => {
    setDataDirError(null)
    setDataDirPlan(null)
    const inspect = await window.api.inspectDataDirTarget(targetDir)
    if (!inspect.ok) {
      setDataDirError(inspect.error ?? '该目录不可用')
      return
    }
    setDataDirPlan({
      targetDir: inspect.targetDir ?? targetDir,
      inspect,
      isReset,
      mode: inspect.hasExistingLibrary ? 'switch' : 'migrate',
      cleanupOldData: false
    })
  }

  useEffect(() => {
    if (!dataDirBusy && !saving) return
    const blockEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', blockEscape, true)
    return () => window.removeEventListener('keydown', blockEscape, true)
  }, [dataDirBusy, saving])

  const guardedClose = () => {
    if (!dataDirBusy && !saving) onClose()
  }

  const chooseDataDirTarget = async () => {
    const picked = await window.api.chooseDataDir()
    if (picked) await planDataDirTarget(picked)
  }

  const confirmDataDirPlan = async () => {
    if (!dataDirPlan) return
    const { targetDir, isReset, mode, cleanupOldData, inspect } = dataDirPlan
    const options = {
      targetDir,
      mode,
      cleanupOldData: mode === 'migrate' && cleanupOldData,
      backupExisting: mode === 'migrate' && Boolean(inspect.hasExistingLibrary)
    }
    setDataDirBusy(true)
    setDataDirError(null)
    try {
      const result = isReset
        ? await window.api.resetDataDir({
            mode: options.mode,
            cleanupOldData: options.cleanupOldData,
            backupExisting: options.backupExisting
          })
        : await window.api.changeDataDir(options)
      if (!result.ok) {
        setDataDirError(result.error ?? '数据目录切换失败')
        setDataDirBusy(false)
      } else if (!result.restarted) {
        setDataDirBusy(false)
        setDataDirPlan(null)
        void window.api.getDataDir().then(setDataDir)
        void window.api.getDataDirInfo().then(setDataDirInfo)
      }
    } catch (error) {
      setDataDirError(error instanceof Error ? error.message : String(error))
      setDataDirBusy(false)
    }
  }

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
  const [updateDownloadState, setUpdateDownloadState] = useState<UpdateDownloadState>({
    phase: 'idle',
    downloadedBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    percent: 0
  })
  const [installFeedback, setInstallFeedback] = useState<{ ok: boolean; text: string } | null>(null)
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPluginRecord[]>([])
  const [pluginEnabledDraft, setPluginEnabledDraft] = useState<Record<string, boolean>>({})
  const [settingsPluginId, setSettingsPluginId] = useState<string | null>(null)
  const [pluginSettingsNotice, setPluginSettingsNotice] = useState('')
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
  const [togglingPluginIds, setTogglingPluginIds] = useState<Record<string, boolean>>({})
  const [pluginActionBusy, setPluginActionBusy] = useState(false)
  const [marketOpen, setMarketOpen] = useState(false)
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
    setFileAssociationsEnabled(settings.fileAssociationsEnabled ?? false)
    setSaveError(null)
    setPrompts({ ...DEFAULT_PROMPTS, ...settings.customPrompts })
    setTemperature(settings.temperature)
    setMaxTokensInput(settings.maxTokens ? String(settings.maxTokens) : '')
    setAutoCheckUpdates(settings.autoCheckUpdates ?? true)
    if (initialUpdateResult) setUpdateResult(initialUpdateResult)
    setTestResult(null)
    setVisionTestResult(null)
    setFetchModelsMsg(null)
    setPluginOpMsg(null)
    setSettingsPluginId(null)
    setPluginUpdateMap({})
    setCheckingPluginIds({})
    setPendingPluginUpdate(null)
    setConfirmUninstallId(null)
    setTogglingPluginIds({})
    setMarketOpen(false)
    if (typeof window !== 'undefined' && window.api) {
      void window.api.getDataDir().then(setDataDir)
      void window.api.getDataDirInfo().then(setDataDirInfo)
      setDataDirPlan(null)
      setDataDirError(null)
      void window.api.getAppVersion().then(setAppVersion)
      void window.api
        .listPlugins?.()
        .then((list) => {
          setInstalledPlugins(list)
          setPluginEnabledDraft(Object.fromEntries(list.map((p) => [p.manifest.id, p.enabled])))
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

  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.api?.getUpdateDownloadState) return
    let cancelled = false
    void window.api
      .getUpdateDownloadState()
      .then((st) => {
        if (!cancelled && st) setUpdateDownloadState(st)
      })
      .catch(() => undefined)
    const unsub = window.api.onUpdateStateChanged?.((st) => {
      if (!cancelled) setUpdateDownloadState(st)
    })
    return () => {
      cancelled = true
      unsub?.()
    }
  }, [open])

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
    setPluginEnabledDraft(Object.fromEntries(list.map((p) => [p.manifest.id, p.enabled])))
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

  const settingsPlugin = installedPlugins.find((plugin) =>
    plugin.enabled && plugin.manifest.id === settingsPluginId && !pluginErrors[plugin.manifest.id]
  )
  const activePluginPanels = settingsPlugin
    ? pluginSettingsPanels.filter((panel) => panel.pluginId === settingsPlugin.manifest.id)
    : []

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
    if (togglingPluginIds[pluginId]) return
    if (!nextEnabled) setSettingsPluginId((current) => (current === pluginId ? null : current))
    setTogglingPluginIds((prev) => ({ ...prev, [pluginId]: true }))
    setPluginEnabledDraft((prev) => ({ ...prev, [pluginId]: nextEnabled }))
    setPluginOpMsg(null)
    try {
      const nextList = await window.api.setPluginEnabled(pluginId, nextEnabled)
      setInstalledPlugins(nextList)
      setPluginEnabledDraft(Object.fromEntries(nextList.map((p) => [p.manifest.id, p.enabled])))
      await onPluginsChanged?.()
    } catch (err) {
      setPluginEnabledDraft((prev) => ({ ...prev, [pluginId]: !nextEnabled }))
      setPluginOpMsg({ ok: false, text: err instanceof Error ? err.message : '切换插件状态失败' })
    } finally {
      setTogglingPluginIds((prev) => {
        const next = { ...prev }
        delete next[pluginId]
        return next
      })
    }
  }

  const handleUninstallPlugin = async (pluginId: string): Promise<void> => {
    try {
      const nextList = await window.api.uninstallPlugin(pluginId)
      setInstalledPlugins(nextList)
      setPluginEnabledDraft((prev) => {
        const next = { ...prev }
        delete next[pluginId]
        return next
      })
      setSettingsPluginId((current) => current === pluginId ? null : current)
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
    setSaveError(null)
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
        ...(fileAssociationsSupported && fileAssociationsEnabled !== (settings.fileAssociationsEnabled ?? false)
          ? { fileAssociationsEnabled }
          : {}),
        customPrompts: prompts,
        temperature,
        maxTokens:
          parsedMaxTokens && !Number.isNaN(parsedMaxTokens) ? parsedMaxTokens : null
      })

      let hasPluginToggleChanges = false
      for (const p of installedPlugins) {
        const nextEnabled = pluginEnabledDraft[p.manifest.id] ?? p.enabled
        if (nextEnabled !== p.enabled) {
          hasPluginToggleChanges = true
          await window.api.setPluginEnabled(p.manifest.id, nextEnabled)
        }
      }
      if (hasPluginToggleChanges) {
        await onPluginsChanged?.()
      }

      onClose()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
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
          guardedClose()
        }
        mouseDownOnBackdropRef.current = false
      }}
    >
      <div
        className={`modal-panel settings-modal${tab === 'plugins' ? ' has-plugins-tab' : ''}`}
        onMouseDown={(e) => {
          mouseDownOnBackdropRef.current = false
          e.stopPropagation()
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <strong className="settings-modal-title">设置</strong>
          <button className="icon-btn" onClick={guardedClose} disabled={dataDirBusy || saving}>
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
                  <SelectMenu
                    variant="form"
                    label="搜索引擎"
                    title="选择联网搜索提供商"
                    value={searchProvider}
                    options={[
                      { value: 'duckduckgo', label: 'DuckDuckGo' },
                      { value: 'baidu', label: '百度搜索' },
                      { value: 'custom-ai', label: '自定义 AI 搜索引擎' },
                      { value: 'tavily', label: 'Tavily' },
                      { value: 'serper', label: 'Serper' },
                      { value: 'bocha', label: '博查 (Bocha)' },
                      { value: 'searxng', label: 'SearXNG' }
                    ]}
                    onChange={(next) => setSearchProvider(next as SearchProvider)}
                  />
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
                  <SelectMenu
                    variant="form"
                    label="关闭主窗口时"
                    title="选择关闭主窗口时的行为"
                    value={closeBehavior}
                    options={[
                      {
                        value: 'tray',
                        label: isMac ? '隐藏到菜单栏与 Dock（保留后台）' : '最小化到系统托盘'
                      },
                      { value: 'quit', label: '直接退出程序' }
                    ]}
                    onChange={(next) => setCloseBehavior(next as CloseBehavior)}
                  />
                </div>

                {fileAssociationsSupported ? (
                  <FileAssociationSwitch
                    enabled={fileAssociationsEnabled}
                    disabled={saving}
                    onChange={setFileAssociationsEnabled}
                  />
                ) : isMac ? (
                  <div className="form-field">
                    <div className="form-label">文件关联</div>
                    <p className="form-label-hint">在访达中选中文件，打开「显示简介」→「打开方式」，选择应用后点击「全部更改」。</p>
                  </div>
                ) : null}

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
                  <span className="settings-data-dir-actions">
                    {dataDirInfo && (
                      <span className="settings-data-dir-tag">
                        {dataDirInfo.isEnvOverride
                          ? `环境变量 ${dataDirInfo.envVarName ?? ''}`.trim()
                          : dataDirInfo.isCustom
                            ? '自定义位置'
                            : '默认位置'}
                      </span>
                    )}
                    <button
                      className="btn-secondary btn-sm"
                      style={{ flexShrink: 0 }}
                      onClick={() => void window.api.openDataDir()}
                    >
                      <FolderOpen size={13} />
                      <span>打开目录</span>
                    </button>
                    <button
                      className="btn-secondary btn-sm"
                      disabled={!dataDirInfo || dataDirInfo.isEnvOverride || dataDirBusy}
                      onClick={() => void chooseDataDirTarget()}
                    >
                      <span>更改位置</span>
                    </button>
                    {dataDirInfo?.isCustom && !dataDirInfo.isEnvOverride && (
                      <button
                        className="btn-secondary btn-sm"
                        disabled={dataDirBusy}
                        onClick={() => void planDataDirTarget(dataDirInfo.defaultDir, true)}
                      >
                        <RotateCcw size={13} />
                        <span>恢复默认位置</span>
                      </button>
                    )}
                  </span>
                </div>

                {dataDirError && (
                  <div className="settings-data-dir-error" role="alert">
                    {dataDirError}
                  </div>
                )}

                {dataDirPlan && (
                  <div className="settings-data-dir-plan">
                    <div className="settings-data-dir-plan-row">
                      <strong>目标目录</strong>
                      <span title={dataDirPlan.targetDir}>{dataDirPlan.targetDir}</span>
                    </div>
                    <div className="settings-data-dir-plan-row">
                      <strong>预计迁移体积</strong>
                      <span>{formatDataDirBytes(dataDirPlan.inspect.estimatedBytes ?? 0)}</span>
                    </div>
                    {dataDirPlan.inspect.hasExistingLibrary && (
                      <div className="settings-data-dir-plan-options" role="radiogroup">
                        <label>
                          <input
                            type="radio"
                            name="data-dir-mode"
                            checked={dataDirPlan.mode === 'switch'}
                            disabled={dataDirBusy}
                            onChange={() => setDataDirPlan((prev) => prev && { ...prev, mode: 'switch' })}
                          />
                          <span>直接切换到该已有数据目录（保留目标目录内容）</span>
                        </label>
                        <label>
                          <input
                            type="radio"
                            name="data-dir-mode"
                            checked={dataDirPlan.mode === 'migrate'}
                            disabled={dataDirBusy}
                            onChange={() => setDataDirPlan((prev) => prev && { ...prev, mode: 'migrate' })}
                          />
                          <span>备份目标目录旧数据后，迁移当前数据过去</span>
                        </label>
                      </div>
                    )}
                    {dataDirPlan.mode === 'migrate' && (
                      <label className="settings-data-dir-plan-check">
                        <input
                          type="checkbox"
                          checked={dataDirPlan.cleanupOldData}
                          disabled={dataDirBusy}
                          onChange={(e) => setDataDirPlan((prev) => prev && { ...prev, cleanupOldData: e.target.checked })}
                        />
                        <span>迁移校验通过后清理原目录旧数据（不勾选则保留原目录备份）</span>
                      </label>
                    )}
                    <p className="settings-data-dir-plan-note">完成后应用将自动重启以加载新目录。</p>
                    <div className="settings-data-dir-plan-actions">
                      <button
                        className="btn-secondary btn-sm"
                        disabled={dataDirBusy}
                        onClick={() => setDataDirPlan(null)}
                      >
                        取消
                      </button>
                      <button
                        className="btn-primary btn-sm"
                        disabled={dataDirBusy}
                        onClick={() => void confirmDataDirPlan()}
                      >
                        {dataDirBusy
                          ? '正在迁移数据并校验完整性…'
                          : dataDirPlan.mode === 'switch'
                            ? '确认切换并重启'
                            : '确认迁移并重启'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}

          {tab === 'plugins' && (
            <section className="settings-plugins-view">
              <div className="settings-plugins-toolbar">
                <div className="plugin-section-title">
                  <span className="plugin-section-icon"><Puzzle size={21} aria-hidden="true" /></span>
                  <h2>已安装 <span>{installedPlugins.length}</span></h2>
                </div>
                <div className="plugin-toolbar-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="检查全部插件更新"
                    aria-label="检查全部插件更新"
                    disabled={installedPlugins.length === 0 || checkingAllPluginUpdates}
                    onClick={() => void handleCheckAllPluginUpdates()}
                  >
                    <RefreshCw size={17} className={checkingAllPluginUpdates ? 'is-spinning' : ''} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="本地安装 ZIP 插件"
                    aria-label="本地安装 ZIP 插件"
                    onClick={() => void handleInstallLocalPlugin()}
                  >
                    <FolderOpen size={18} />
                  </button>
                  <button type="button" className="btn-primary btn-sm" onClick={() => {
                    setMarketOpen(true)
                    if (!marketEntries.length) void loadMarketplace()
                  }}>
                    <Store size={16} aria-hidden="true" /> 浏览社区市场
                  </button>
                </div>
                {installedPlugins.length > 0 && (
                  <label className="plugin-search">
                    <Search size={16} aria-hidden="true" />
                    <input
                      className="form-input"
                      aria-label="搜索已安装插件"
                      placeholder="搜索已安装插件…"
                      value={pluginSearch}
                      onChange={(event) => setPluginSearch(event.target.value)}
                    />
                  </label>
                )}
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
                {filteredInstalled.length === 0 ? (
                  <div className="plugin-empty-state">
                    <Puzzle size={32} strokeWidth={1.3} aria-hidden="true" />
                    <strong>{installedPlugins.length === 0 ? '还没有安装插件' : '没有匹配的插件'}</strong>
                  </div>
                ) : filteredInstalled.map((plugin) => {
                  const { manifest, enabled } = plugin
                  const update = pluginUpdateMap[manifest.id]
                  const marketMatch = marketEntries.find((entry) => entry.id === manifest.id)
                  const homepage = resolvePluginHomepageUrl({
                    homepage: manifest.homepage || plugin.homepage || update?.homepageUrl || marketMatch?.homepage,
                    repo: plugin.repo || update?.githubRepo || marketMatch?.repo
                  })
                  const error = pluginErrors[manifest.id]
                  const draftEnabled = pluginEnabledDraft[manifest.id] ?? enabled
                  const toggling = Boolean(togglingPluginIds[manifest.id])
                  const hasRegisteredSettings = pluginSettingsPanels.some((panel) => panel.pluginId === manifest.id)
                  const canOpenSettings = enabled && draftEnabled && !toggling && !error && hasRegisteredSettings
                  const settingsBtnTitle = toggling
                    ? '正在切换插件状态…'
                    : !draftEnabled || !enabled
                      ? '请先启用插件后再打开设置'
                      : error
                        ? '插件加载失败，暂不可打开设置'
                        : hasRegisteredSettings
                          ? '插件设置'
                          : '该插件暂无可配置项'
                  const classification = getPluginClassification(manifest)
                  const marketClassification = marketMatch ? getPluginClassification(marketMatch) : classification
                  const categories = classification.categories.length ? classification.categories : marketClassification.categories
                  const platforms = classification.platforms.length ? classification.platforms : marketClassification.platforms
                  const checking = Boolean(checkingPluginIds[manifest.id])
                  const confirming = confirmUninstallId === manifest.id

                  return (
                    <article key={manifest.id} className="plugin-card">
                      <div className="plugin-card-head">
                        <PluginCover pluginId={manifest.id} version={plugin.updatedAt} category={categories[0]} />
                        <div className="plugin-card-identity">
                          <div className="plugin-card-title">
                            <strong>{manifest.name}</strong>
                            {update?.status === 'update-available' && <span className="plugin-badge is-accent">可更新</span>}
                            {!draftEnabled && <span className="plugin-badge">已停用</span>}
                          </div>
                          <span className="plugin-card-byline">{manifest.author} · v{manifest.version}</span>
                          <PluginClassification categories={categories} platforms={platforms} />
                        </div>
                        <div className="plugin-toolbar-actions">
                          <button
                            type="button"
                            className="icon-btn"
                            title={settingsBtnTitle}
                            aria-label={`${manifest.name}设置`}
                            aria-haspopup="dialog"
                            disabled={!canOpenSettings}
                            onClick={() => {
                              if (!canOpenSettings) return
                              setPluginSettingsNotice('')
                              setSettingsPluginId(manifest.id)
                            }}
                          >
                            <Settings2 size={17} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={draftEnabled}
                            aria-label={`${draftEnabled ? '停用' : '启用'}插件 ${manifest.name}`}
                            title={draftEnabled ? '已启用' : '已禁用'}
                            disabled={toggling}
                            className={`mb-switch${draftEnabled ? ' is-checked' : ''}`}
                            onClick={() => void handleTogglePlugin(manifest.id, !draftEnabled)}
                          >
                            <span className="mb-switch-thumb" />
                          </button>
                        </div>
                      </div>
                      {error && <p className="plugin-card-error" role="alert">加载失败：{error}</p>}
                      <details className="plugin-card-more" onToggle={(event) => {
                        if (!event.currentTarget.open && confirming) setConfirmUninstallId(null)
                      }}>
                        <summary><ChevronDown size={14} aria-hidden="true" /> 管理与权限</summary>
                        {manifest.description && <p>{manifest.description}</p>}
                        <div className="plugin-toolbar-actions">
                          {homepage && (
                            <button type="button" className="btn-secondary btn-sm" onClick={() => void window.api.openExternal(homepage)}>
                              <ExternalLink size={14} aria-hidden="true" /> 插件主页
                            </button>
                          )}
                          {update?.status === 'update-available' ? (
                            <button type="button" className="btn-primary btn-sm" disabled={pluginActionBusy} onClick={() => handleUpdatePlugin(manifest.id)}>
                              更新至 v{update.latestVersion}
                            </button>
                          ) : (
                            <button type="button" className="btn-secondary btn-sm" disabled={checking} onClick={() => void handleCheckSinglePlugin(manifest.id)}>
                              <RefreshCw size={14} className={checking ? 'is-spinning' : ''} aria-hidden="true" /> 检查更新
                            </button>
                          )}
                          <button
                            type="button"
                            className={`btn-secondary btn-sm${confirming ? ' is-danger' : ''}`}
                            onClick={() => {
                              setConfirmUninstallId(confirming ? null : manifest.id)
                              if (confirming) void handleUninstallPlugin(manifest.id)
                            }}
                          >
                            <Trash2 size={14} aria-hidden="true" /> {confirming ? '确认卸载' : '卸载'}
                          </button>
                        </div>
                        {update?.status === 'up-to-date' && <p role="status">已是最新版本</p>}
                        {update?.status === 'unsupported' && <p role="status">此插件未提供更新来源</p>}
                        {update?.status === 'error' && <p className="plugin-card-error" role="alert">{update.error || '检查更新失败'}</p>}
                        {manifest.permissions.length > 0 && (
                          <ul className="plugin-card-permissions" aria-label="权限声明">
                            {manifest.permissions.map((permission) => (
                              <li key={permission} className="plugin-badge" title={PLUGIN_PERMISSION_META[permission]?.description}>
                                {PLUGIN_PERMISSION_META[permission]?.label ?? permission}
                              </li>
                            ))}
                          </ul>
                        )}
                      </details>
                    </article>
                  )
                })}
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
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 'var(--ui-text-13)', color: 'var(--text-secondary)' }}>
                    <span>启动时自动检查</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoCheckUpdates}
                      aria-label="启动时自动检查更新"
                      title={autoCheckUpdates ? '已开启启动时自动检查更新' : '已关闭启动时自动检查更新'}
                      className={`mb-switch${autoCheckUpdates ? ' is-checked' : ''}`}
                      onClick={() => setAutoCheckUpdates((prev) => !prev)}
                    >
                      <span className="mb-switch-thumb" />
                    </button>
                  </div>
                </div>

                {!updateResult ? (
                  <div style={{ fontSize: 'var(--ui-text-12-5)', color: 'var(--text-muted)' }}>
                    点击「检查更新」获取最新版本
                  </div>
                ) : updateResult.status === 'up-to-date' ? (
                  <div className="settings-inline-feedback" style={{ color: 'var(--accent)' }}>
                    <CheckCircle2 size={15} />
                    <span>
                      已是最新
                      {updateResult.latestVersion ? ` v${updateResult.latestVersion}` : ''}
                    </span>
                  </div>
                ) : updateResult.status === 'update-available' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div className="settings-inline-feedback" style={{ color: 'var(--accent)' }}>
                        <ArrowUpCircle size={15} />
                        <strong>v{updateResult.latestVersion}</strong>
                      </div>
                      {updateResult.htmlUrl && (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          title="查看 Release 详情"
                          onClick={() => void window.api.openExternal(updateResult.htmlUrl!)}
                        >
                          <ExternalLink size={12} />
                          <span>详情</span>
                        </button>
                      )}
                    </div>
                    {updateResult.releaseNotes && (
                      <div className="about-release-notes">
                        <MarkdownView content={updateResult.releaseNotes} />
                      </div>
                    )}
                    {(() => {
                      const targetAsset = updateResult.installAsset ?? updateResult.asset ?? null
                      const dl = updateDownloadState
                      const isSameVersion = !dl.version || !updateResult.latestVersion || dl.version === updateResult.latestVersion
                      const phase = isSameVersion ? dl.phase : 'idle'
                      const fmtSize = (n: number): string =>
                        n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
                      const isUnixElev = window.api?.platform === 'linux' || window.api?.platform === 'darwin'
                      const stepIdx =
                        phase === 'downloading' ? 0 : phase === 'verifying' ? 1 : phase === 'ready' || phase === 'installing' ? 2 : -1

                      const startDownload = async (): Promise<void> => {
                        if (!targetAsset) return
                        setInstallFeedback(null)
                        const res = await window.api.downloadUpdate(targetAsset, updateResult.latestVersion)
                        setUpdateDownloadState(res)
                      }

                      const runInstall = async (): Promise<void> => {
                        setInstallFeedback(null)
                        const res = await window.api.installDownloadedUpdate()
                        if (res.message) {
                          setInstallFeedback({ ok: res.ok, text: res.message })
                        }
                      }

                      return (
                        <>
                          {phase !== 'idle' && phase !== 'error' && (
                            <div className="update-progress-box">
                              <div className="update-stepper">
                                <span className={`update-step ${stepIdx > 0 ? 'is-done' : stepIdx === 0 ? 'is-active' : ''}`}>
                                  {stepIdx > 0 ? <CheckCircle2 size={12} /> : <Download size={12} />}
                                  <span>下载</span>
                                </span>
                                <span className={`update-step-line ${stepIdx > 0 ? 'is-done' : ''}`} />
                                <span className={`update-step ${stepIdx > 1 ? 'is-done' : stepIdx === 1 ? 'is-active' : ''}`}>
                                  {stepIdx > 1 ? <CheckCircle2 size={12} /> : <ShieldCheck size={12} />}
                                  <span>校验</span>
                                </span>
                                <span className={`update-step-line ${stepIdx > 1 ? 'is-done' : ''}`} />
                                <span className={`update-step ${phase === 'installing' ? 'is-active' : phase === 'ready' ? 'is-ready' : ''}`}>
                                  {isUnixElev ? <Lock size={12} /> : <ArrowUpCircle size={12} />}
                                  <span>{phase === 'installing' ? (isUnixElev ? '授权安装' : '安装中') : '安装'}</span>
                                </span>
                                {phase === 'downloading' && (
                                  <span className="update-progress-num">
                                    {fmtSize(dl.downloadedBytes)}
                                    {dl.totalBytes > 0 ? ` / ${fmtSize(dl.totalBytes)}` : ''}
                                    {dl.bytesPerSecond > 0 ? ` · ${fmtSize(dl.bytesPerSecond)}/s` : ''}
                                  </span>
                                )}
                                {phase === 'ready' && (
                                  <span className="update-progress-num" style={{ color: 'var(--accent)' }}>
                                    {dl.totalBytes > 0 ? fmtSize(dl.totalBytes) : '就绪'}
                                  </span>
                                )}
                              </div>
                              {phase !== 'ready' && (
                                <div className="update-progress-track">
                                  <div
                                    className={`update-progress-fill${phase !== 'downloading' ? ' is-indeterminate' : ''}`}
                                    style={{ width: phase === 'downloading' ? `${Math.max(4, dl.percent)}%` : '100%' }}
                                  />
                                </div>
                              )}
                            </div>
                          )}

                          {phase === 'error' && dl.error && (
                            <div className="settings-inline-feedback" style={{ color: 'var(--danger)' }}>
                              <XCircle size={14} />
                              <span>{dl.error}</span>
                            </div>
                          )}

                          {installFeedback && (
                            <div
                              className="settings-inline-feedback"
                              style={{ color: installFeedback.ok ? 'var(--accent)' : 'var(--text-secondary)' }}
                            >
                              {installFeedback.ok ? <CheckCircle2 size={14} /> : <ArrowUpCircle size={14} />}
                              <span>{installFeedback.text}</span>
                            </div>
                          )}

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {targetAsset && (phase === 'idle' || phase === 'error') && (
                              <button
                                type="button"
                                className="btn-primary btn-sm"
                                title={targetAsset.name}
                                onClick={() => void startDownload()}
                              >
                                <Download size={12} />
                                <span>{phase === 'error' ? '重试' : '下载更新'}</span>
                              </button>
                            )}
                            {phase === 'downloading' && (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                onClick={() => void window.api.cancelUpdateDownload()}
                              >
                                <X size={12} />
                                <span>取消</span>
                              </button>
                            )}
                            {phase === 'ready' && (
                              <button
                                type="button"
                                className="btn-primary btn-sm"
                                title={isUnixElev ? '将唤起系统密码框获取安装权限' : '自动覆盖安装并重启'}
                                onClick={() => void runInstall()}
                              >
                                {isUnixElev ? <Lock size={12} /> : <ArrowUpCircle size={13} />}
                                <span>安装并重启</span>
                              </button>
                            )}
                            {updateResult.asset && (phase === 'error' || phase === 'ready') && (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                title={updateResult.asset.name}
                                onClick={() => void window.api.openExternal(updateResult.asset!.url)}
                              >
                                <ExternalLink size={12} />
                                <span>手动下载</span>
                              </button>
                            )}
                            {updateResult.latestVersion && phase !== 'installing' && (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                onClick={() =>
                                  void onSave({ ignoredUpdateVersion: updateResult.latestVersion })
                                }
                              >
                                忽略
                              </button>
                            )}
                          </div>
                        </>
                      )
                    })()}
                  </div>
                ) : (
                  <div className="settings-inline-feedback" style={{ color: 'var(--danger)' }}>
                    <XCircle size={15} />
                    <span>{updateResult.error || '检查失败'}</span>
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

        {tab === 'plugins' && settingsPlugin && activePluginPanels.length > 0 && (
          <PluginDialog
            title={`${settingsPlugin.manifest.name} · 设置`}
            className="plugin-settings-dialog"
            onClose={() => setSettingsPluginId(null)}
          >
            <div className="plugin-settings-content">
              {activePluginPanels.map((panel) => (
                <section key={panel.id} className="plugin-settings-panel">
                  <h3>{panel.title}</h3>
                  <PluginPanel panel={panel} activeDoc={activeDoc} notes={notes} onShowToast={setPluginSettingsNotice} />
                </section>
              ))}
              {pluginSettingsNotice && <div className="plugin-update-banner" role="status">{pluginSettingsNotice}</div>}
            </div>
          </PluginDialog>
        )}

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

        {saveError && (
          <p className="form-label-hint" role="alert" style={{ color: 'var(--danger)', margin: '0 16px 8px' }}>
            保存失败：{saveError}
          </p>
        )}

        <div className="modal-footer">
          <span className="settings-version">
            MoonBeam {appVersion ? `v${appVersion}` : ''}
          </span>
          <div className="modal-footer-actions">
            <button className="btn-secondary" onClick={guardedClose} disabled={dataDirBusy || saving}>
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
