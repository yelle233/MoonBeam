import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Github,
  Pipette,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import {
  ACCENT_PRESETS,
  clampUiFontScale,
  DEFAULT_APPEARANCE,
  PAPER_BG_PRESETS
} from '../../shared/appearance'
import { MarkdownView } from '../../renderer/src/components/MarkdownView'
import { CONTRIBUTORS_URL, ISSUES_URL, LICENSE_URL, RELEASES_URL, REPO_URL } from '../../shared/contributors'
import { DEFAULT_PROMPTS } from '../../shared/defaultPrompts'
import { isLocalModelEndpoint } from '../../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  ContributorInfo,
  DocumentRecord,
  NoteRecord,
  CustomPrompts,
  ModelProviderProfile,
  NoteMarkStyle,
  PaperBgPreset,
  SearchProvider,
  UpdateCheckResult,
  UpdateDownloadState
} from '../../shared/types'
import type { LoadedPluginSnapshot } from '../../renderer/src/engine/pluginRuntime'
import type { MobileFontItem } from '../nativeBridge'
import { MobileFontPicker } from './MobileFontPicker'
import { MobilePluginsSheet } from './MobilePluginsSheet'
import { MobileSelect } from './MobileSelect'
import { BrandLogo } from '../../renderer/src/components/BrandLogo'

interface ProviderDraft {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
  visionModel?: string
  hasApiKey: boolean
  apiKeyPreview: string
  apiKeyInput: string
  clearApiKey: boolean
  builtin?: boolean
}

function toDrafts(list: ModelProviderProfile[]): ProviderDraft[] {
  return list.map((p) => ({
    ...p,
    apiKeyInput: '',
    clearApiKey: false
  }))
}

interface MobileSettingsProps {
  settings: AppSettings
  availableFonts: MobileFontItem[]
  onImportFont: () => Promise<string | null>
  onSave: (patch: AppSettingsUpdate) => Promise<void>
  onQuickAppearance: (patch: Partial<AppSettingsUpdate>) => void
  onNotice: (msg: string) => void
  pluginSnapshot?: LoadedPluginSnapshot
  onPluginsChanged?: () => void
  initialUpdateResult?: UpdateCheckResult | null
  onUpdateResultChange?: (res: UpdateCheckResult | null) => void
  activeDoc?: DocumentRecord | null
  notes?: NoteRecord[]
  updateNoticeNonce?: number
}

const DEFAULT_PLUGIN_REGISTRY_URL =
  'https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json'

const PROMPT_FIELDS: Array<{ key: keyof CustomPrompts; label: string }> = [
  { key: 'translate', label: '划词翻译' },
  { key: 'explain', label: '划词解释' },
  { key: 'vision', label: '公式/图表识图' },
  { key: 'ask', label: '问答' },
  { key: 'outline', label: '全文脉络导读' }
]

const SEARCH_PROVIDER_OPTIONS: Array<{ value: SearchProvider; label: string; subtitle: string }> = [
  { value: 'duckduckgo', label: 'DuckDuckGo', subtitle: '免密钥' },
  { value: 'baidu', label: '百度搜索', subtitle: '免密钥 / 可选千帆 Key' },
  { value: 'tavily', label: 'Tavily', subtitle: '需要 API Key' },
  { value: 'serper', label: 'Serper (Google)', subtitle: '需要 API Key' },
  { value: 'bocha', label: '博查 AI 搜索', subtitle: '需要 API Key' },
  { value: 'searxng', label: '自建 SearXNG', subtitle: '本地 / 私有实例' },
  { value: 'custom-ai', label: '自定义 AI 搜索引擎', subtitle: 'OpenAI 兼容联网模型' }
]

export const MobileSettings: React.FC<MobileSettingsProps> = ({
  settings,
  availableFonts,
  onImportFont,
  onSave,
  onQuickAppearance,
  onNotice,
  pluginSnapshot,
  onPluginsChanged,
  initialUpdateResult = null,
  onUpdateResultChange,
  activeDoc = null,
  notes = [],
  updateNoticeNonce = 0
}) => {
  const [providers, setProviders] = useState<ProviderDraft[]>(() => toDrafts(settings.modelProviders))
  const [activeProviderId, setActiveProviderId] = useState(settings.activeProviderId)
  const [showKey, setShowKey] = useState(false)
  const [addingCustom, setAddingCustom] = useState(false)
  const [customName, setCustomName] = useState('')
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchMsg, setFetchMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const [searchProvider, setSearchProvider] = useState<SearchProvider>(settings.searchProvider)
  const [searchApiKey, setSearchApiKey] = useState('')
  const [clearSearchKey, setClearSearchKey] = useState(false)
  const [searxngUrl, setSearxngUrl] = useState(settings.searxngUrl)
  const [aiSearchBaseUrl, setAiSearchBaseUrl] = useState(settings.aiSearchBaseUrl ?? '')
  const [aiSearchModel, setAiSearchModel] = useState(settings.aiSearchModel ?? '')
  const [aiSearchApiKey, setAiSearchApiKey] = useState('')
  const [clearAiSearchApiKey, setClearAiSearchApiKey] = useState(false)
  const [aiSearchExtraBody, setAiSearchExtraBody] = useState(settings.aiSearchExtraBody ?? '')
  const [prompts, setPrompts] = useState<CustomPrompts>({ ...DEFAULT_PROMPTS, ...settings.customPrompts })
  const [temperature, setTemperature] = useState(settings.temperature)
  const [maxTokensInput, setMaxTokensInput] = useState(settings.maxTokens ? String(settings.maxTokens) : '')
  const [showPrompts, setShowPrompts] = useState(false)
  const [appVersion, setAppVersion] = useState('1.1.1')
  const [modelMode, setModelMode] = useState<'primary' | 'vision'>('primary')
  const [visionProviderId, setVisionProviderId] = useState(settings.visionProviderId ?? '')
  const [visionModelOverride, setVisionModelOverride] = useState(settings.visionModel ?? '')
  const [testingVision, setTestingVision] = useState(false)
  const [visionTestMsg, setVisionTestMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateResult, setUpdateResultState] = useState<UpdateCheckResult | null>(initialUpdateResult)
  const [updateDownloadState, setUpdateDownloadState] = useState<UpdateDownloadState>({
    phase: 'idle',
    downloadedBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    percent: 0
  })
  const [installFeedback, setInstallFeedback] = useState<{ ok: boolean; text: string } | null>(null)
  const setUpdateResult = (res: UpdateCheckResult | null): void => {
    setUpdateResultState(res)
    onUpdateResultChange?.(res)
  }

  useEffect(() => {
    if (initialUpdateResult) setUpdateResultState(initialUpdateResult)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUpdateResult])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.api?.getUpdateDownloadState) return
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
  }, [])
  const [contributors, setContributors] = useState<ContributorInfo[]>([])
  const [registryUrlDraft, setRegistryUrlDraft] = useState(settings.pluginRegistryUrl ?? '')

  const providersRef = useRef<ProviderDraft[]>(providers)
  providersRef.current = providers
  const promptsRef = useRef<CustomPrompts>(prompts)
  promptsRef.current = prompts
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const onNoticeRef = useRef(onNotice)
  onNoticeRef.current = onNotice

  const pendingPatchRef = useRef<AppSettingsUpdate | null>(null)
  const saveLoopRef = useRef<Promise<void> | null>(null)
  const debounceTimersRef = useRef<Map<string, { timer: number; flush: () => void }>>(new Map())

  const serializeProviders = (list: ProviderDraft[]): NonNullable<AppSettingsUpdate['modelProviders']> =>
    list.map((p) => ({
      id: p.id,
      label: p.label,
      baseUrl: p.baseUrl.trim(),
      model: p.model.trim(),
      fastModel: p.fastModel.trim(),
      visionModel: (p.visionModel ?? '').trim(),
      apiKey: p.apiKeyInput.trim() || undefined,
      clearApiKey: p.clearApiKey,
      builtin: p.builtin
    }))

  const parseMaxTokens = (raw: string): number | null => {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null
  }

  const persistPatch = useCallback((patch: AppSettingsUpdate) => {
    pendingPatchRef.current = { ...(pendingPatchRef.current ?? {}), ...patch }
    if (saveLoopRef.current) return
    saveLoopRef.current = (async () => {
      while (pendingPatchRef.current) {
        const next = pendingPatchRef.current
        pendingPatchRef.current = null
        try {
          await onSaveRef.current(next)
        } catch (err) {
          onNoticeRef.current(err instanceof Error ? err.message : '保存设置失败')
        }
      }
    })().finally(() => {
      saveLoopRef.current = null
    })
  }, [])

  const scheduleSave = useCallback(
    (key: string, buildPatch: () => AppSettingsUpdate, delayMs = 380) => {
      const existing = debounceTimersRef.current.get(key)
      if (existing) window.clearTimeout(existing.timer)
      const flush = (): void => {
        const entry = debounceTimersRef.current.get(key)
        if (entry) {
          window.clearTimeout(entry.timer)
          debounceTimersRef.current.delete(key)
        }
        persistPatch(buildPatch())
      }
      const timer = window.setTimeout(flush, delayMs)
      debounceTimersRef.current.set(key, { timer, flush })
    },
    [persistPatch]
  )

  const flushKey = useCallback((key: string) => {
    const entry = debounceTimersRef.current.get(key)
    if (entry) entry.flush()
  }, [])

  const flushAllPending = useCallback(() => {
    const entries = Array.from(debounceTimersRef.current.values())
    for (const entry of entries) entry.flush()
  }, [])

  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') flushAllPending()
    }
    window.addEventListener('pagehide', flushAllPending)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('pagehide', flushAllPending)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      flushAllPending()
    }
  }, [flushAllPending])

  useEffect(() => {
    if (!debounceTimersRef.current.has('plugin-registry-url')) {
      setRegistryUrlDraft(settings.pluginRegistryUrl ?? '')
    }
  }, [settings.pluginRegistryUrl])

  useEffect(() => {
    if (updateNoticeNonce > 0) {
      window.setTimeout(() => {
        document.querySelector('.m-about-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 60)
    }
  }, [updateNoticeNonce])

  const lastSyncedFormKeyRef = useRef<string | null>(null)
  const formSettingsKey = JSON.stringify({
    activeProviderId: settings.activeProviderId,
    modelProviders: settings.modelProviders,
    visionProviderId: settings.visionProviderId,
    visionModel: settings.visionModel,
    searchProvider: settings.searchProvider,
    searxngUrl: settings.searxngUrl,
    aiSearchBaseUrl: settings.aiSearchBaseUrl,
    aiSearchModel: settings.aiSearchModel,
    aiSearchExtraBody: settings.aiSearchExtraBody,
    hasSearchApiKey: settings.hasSearchApiKey,
    hasAiSearchApiKey: settings.hasAiSearchApiKey,
    customPrompts: settings.customPrompts,
    temperature: settings.temperature,
    maxTokens: settings.maxTokens
  })

  useEffect(() => {
    if (lastSyncedFormKeyRef.current === formSettingsKey) return
    lastSyncedFormKeyRef.current = formSettingsKey

    // Always keep masked API key preview fresh without interrupting active editing.
    const metaById = new Map(settings.modelProviders.map((p) => [p.id, p]))
    const hasPendingLocalEdit =
      debounceTimersRef.current.size > 0 || Boolean(saveLoopRef.current) || Boolean(pendingPatchRef.current)
    if (hasPendingLocalEdit) {
      setProviders((prev) =>
        prev.map((p) => {
          const remote = metaById.get(p.id)
          if (!remote) return p
          return {
            ...p,
            hasApiKey: remote.hasApiKey,
            apiKeyPreview: remote.apiKeyPreview,
            clearApiKey: remote.hasApiKey ? false : p.clearApiKey
          }
        })
      )
      return
    }

    setProviders((prev) => {
      const prevById = new Map(prev.map((p) => [p.id, p]))
      return toDrafts(settings.modelProviders).map((fresh) => {
        const prevItem = prevById.get(fresh.id)
        return prevItem && prevItem.apiKeyInput ? { ...fresh, apiKeyInput: prevItem.apiKeyInput } : fresh
      })
    })
    setActiveProviderId(settings.activeProviderId)
    setSearchProvider(settings.searchProvider)
    setSearxngUrl(settings.searxngUrl)
    setAiSearchBaseUrl(settings.aiSearchBaseUrl ?? '')
    setAiSearchModel(settings.aiSearchModel ?? '')
    setAiSearchExtraBody(settings.aiSearchExtraBody ?? '')
    setPrompts({ ...DEFAULT_PROMPTS, ...settings.customPrompts })
    setTemperature(settings.temperature)
    setMaxTokensInput(settings.maxTokens ? String(settings.maxTokens) : '')
    setVisionProviderId(settings.visionProviderId ?? '')
    setVisionModelOverride(settings.visionModel ?? '')
  }, [settings, formSettingsKey])

  useEffect(() => {
    void window.api.getAppVersion().then((v) => v && setAppVersion(v)).catch(() => undefined)
    void window.api.getContributors().then((list) => setContributors(list)).catch(() => undefined)
  }, [])

  const selected = providers.find((p) => p.id === activeProviderId) ?? providers[0]
  const showApiKeyInput =
    selected &&
    ((selected.id !== 'ollama' && selected.id !== 'lmstudio') ||
      !isLocalModelEndpoint(selected.baseUrl) ||
      selected.hasApiKey)

  const updateSelected = (
    patch: Partial<ProviderDraft>,
    saveMode: 'immediate' | 'debounced' | 'none' = 'debounced',
    debounceKey = 'provider-fields',
    delayMs = 380
  ): void => {
    if (!selected) return
    const next = providersRef.current.map((p) => (p.id === selected.id ? { ...p, ...patch } : p))
    providersRef.current = next
    setProviders(next)
    if (saveMode === 'immediate') {
      persistPatch({ modelProviders: serializeProviders(next) })
    } else if (saveMode === 'debounced') {
      scheduleSave(debounceKey, () => ({ modelProviders: serializeProviders(providersRef.current) }), delayMs)
    }
  }

  const handleAddCustom = (): void => {
    const label = customName.trim()
    if (!label) return
    const id = `custom-${Date.now()}`
    const next: ProviderDraft[] = [
      ...providersRef.current,
      {
        id,
        label,
        baseUrl: '',
        model: '',
        fastModel: '',
        hasApiKey: false,
        apiKeyPreview: '',
        apiKeyInput: '',
        clearApiKey: false,
        builtin: false
      }
    ]
    providersRef.current = next
    setProviders(next)
    setActiveProviderId(id)
    setCustomName('')
    setAddingCustom(false)
    setFetchedModels([])
    setFetchMsg(null)
    setTestMsg(null)
    persistPatch({ activeProviderId: id, modelProviders: serializeProviders(next) })
  }

  const handleFetchModels = async (): Promise<void> => {
    if (!selected) return
    setFetchingModels(true)
    setFetchMsg(null)
    try {
      const shouldClear = selected.clearApiKey || (!selected.hasApiKey && !selected.apiKeyInput.trim())
      const res = await window.api.fetchLlmModels({
        providerId: selected.id,
        baseUrl: selected.baseUrl,
        apiKey: selected.apiKeyInput.trim() || undefined,
        clearApiKey: shouldClear
      })
      if (res.ok) {
        setFetchedModels(res.models)
        setFetchMsg({ ok: true, text: res.message })
      } else {
        setFetchMsg({ ok: false, text: res.message })
      }
    } catch (err) {
      setFetchMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setFetchingModels(false)
    }
  }

  const handleTest = async (): Promise<void> => {
    if (!selected) return
    setTesting(true)
    setTestMsg(null)
    try {
      const shouldClear = selected.clearApiKey || (!selected.hasApiKey && !selected.apiKeyInput.trim())
      const res = await window.api.testLlmConnection({
        providerId: selected.id,
        baseUrl: selected.baseUrl,
        model: selected.model,
        apiKey: selected.apiKeyInput.trim() || undefined,
        clearApiKey: shouldClear
      })
      setTestMsg({ ok: res.ok, text: res.message })
    } catch (err) {
      setTestMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setTesting(false)
    }
  }

  const visionTargetProvider = visionProviderId
    ? providers.find((p) => p.id === visionProviderId) ?? null
    : null

  const handleTestVision = async (): Promise<void> => {
    const target = visionTargetProvider ?? selected
    if (!target) return
    const testModel =
      (visionTargetProvider ? visionModelOverride.trim() : '') ||
      (target.visionModel ?? '').trim() ||
      target.model.trim()
    setTestingVision(true)
    setVisionTestMsg(null)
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
      setVisionTestMsg({ ok: res.ok, text: res.message })
    } catch (err) {
      setVisionTestMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setTestingVision(false)
    }
  }

  const handleCheckUpdates = async (): Promise<void> => {
    if (updateChecking) return
    setUpdateChecking(true)
    try {
      const res = await window.api.checkForUpdates(true)
      setUpdateResult(res)
    } catch (err) {
      setUpdateResult({
        status: 'error',
        currentVersion: appVersion,
        checkedAt: Date.now(),
        error: err instanceof Error ? err.message : '检查更新失败'
      })
    } finally {
      setUpdateChecking(false)
    }
  }

  return (
    <div style={{ padding: 'calc(var(--safe-top) + 12px) 16px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <h1 className="m-settings-title">设置</h1>
      </div>

      {/* Model Provider Config */}
      <section className="m-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div className="m-section-label" style={{ margin: 0 }}>AI 模型服务商</div>
          {modelMode === 'primary' && (
            <button
              type="button"
              className="m-pill"
              onClick={() => setAddingCustom((v) => !v)}
            >
              <Plus size={14} />
              新增服务商
            </button>
          )}
        </div>

        <div className="m-segmented" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`m-segmented-btn ${modelMode === 'primary' ? 'active' : ''}`}
            onClick={() => setModelMode('primary')}
          >
            主力模型
          </button>
          <button
            type="button"
            className={`m-segmented-btn ${modelMode === 'vision' ? 'active' : ''}`}
            onClick={() => setModelMode('vision')}
          >
            视觉模型
          </button>
        </div>

        {modelMode === 'vision' ? (
          <div>
            <div className="m-settings-sub" style={{ marginBottom: 12 }}>
              默认沿用主力模型，设置后识图优先使用
            </div>
            <div className="m-field">
              <label className="m-label">视觉服务商</label>
              <MobileSelect
                title="视觉服务商"
                value={visionProviderId}
                options={[
                  { value: '', label: '沿用主力模型', subtitle: '使用当前主力模型的视觉能力' },
                  ...providers
                    .filter(
                      (p) =>
                        (p.hasApiKey && !p.clearApiKey) ||
                        p.apiKeyInput.trim().length > 0 ||
                        isLocalModelEndpoint(p.baseUrl) ||
                        p.id === visionProviderId
                    )
                    .map((p) => ({
                      value: p.id,
                      label: p.label,
                      subtitle: p.visionModel?.trim() || p.model || '未填模型'
                    }))
                ]}
                onChange={(val) => {
                  const target = providersRef.current.find((p) => p.id === val)
                  const nextOverride = target?.visionModel ?? ''
                  setVisionProviderId(val)
                  setVisionModelOverride(nextOverride)
                  setVisionTestMsg(null)
                  persistPatch({
                    visionProviderId: val,
                    visionModelOverride: val ? nextOverride.trim() : ''
                  })
                }}
              />
            </div>
            {visionProviderId && (
              <div className="m-field">
                <label className="m-label">视觉模型 ID（可选覆盖）</label>
                <input
                  className="m-input"
                  value={visionModelOverride}
                  onChange={(e) => {
                    const nextVal = e.target.value
                    setVisionModelOverride(nextVal)
                    scheduleSave('vision-model', () => ({
                      visionProviderId,
                      visionModelOverride: nextVal.trim()
                    }))
                  }}
                  onBlur={() => flushKey('vision-model')}
                  placeholder="留空使用服务商视觉模型或主力模型"
                />
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                style={{ flex: 1 }}
                disabled={testingVision}
                onClick={() => void handleTestVision()}
              >
                <span>{testingVision ? '测试中…' : '测试视觉连接'}</span>
              </button>
            </div>
            {visionTestMsg && (
              <div
                className="m-fs-12-5"
                style={{
                  marginTop: 8,
                  color: visionTestMsg.ok ? 'var(--accent)' : 'var(--danger)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                {visionTestMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                <span>{visionTestMsg.text}</span>
              </div>
            )}
            {!visionProviderId && (
              <div
                className="m-card-elevated m-settings-sub"
                style={{ marginTop: 12 }}
              >
                <strong className="m-settings-strong">当前沿用主力模型</strong>
                <div style={{ marginTop: 4 }}>点击上方服务商可单独设置视觉模型</div>
              </div>
            )}
          </div>
        ) : (
          <>
        <div className="m-pill-row" style={{ marginBottom: 12 }}>
          {providers.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`m-pill ${p.id === activeProviderId ? 'active' : ''}`}
              onClick={() => {
                setActiveProviderId(p.id)
                setFetchedModels([])
                setFetchMsg(null)
                setTestMsg(null)
                persistPatch({ activeProviderId: p.id })
              }}
            >
              {p.label}
            </button>
          ))}
        </div>

        {addingCustom && (
          <div className="m-card-elevated" style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input
              className="m-input"
              placeholder="输入服务商名称（如：公司网关 / 中转站）"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
            />
            <button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={handleAddCustom}>
              添加
            </button>
          </div>
        )}

        {selected && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <strong className="m-settings-strong">当前使用：{selected.label}</strong>
              {!selected.builtin && (
                <button
                  type="button"
                  className="m-btn m-btn-danger m-btn-sm"
                  onClick={() => {
                    const next = providersRef.current.filter((p) => p.id !== selected.id)
                    const nextActive = next[0]?.id ?? activeProviderId
                    providersRef.current = next
                    setProviders(next)
                    if (next[0]) setActiveProviderId(next[0].id)
                    const clearVision = visionProviderId === selected.id
                    if (clearVision) {
                      setVisionProviderId('')
                      setVisionModelOverride('')
                    }
                    persistPatch({
                      activeProviderId: nextActive,
                      modelProviders: serializeProviders(next),
                      ...(clearVision ? { visionProviderId: '', visionModelOverride: '' } : {})
                    })
                  }}
                >
                  <Trash2 size={14} />
                  删除
                </button>
              )}
            </div>

            <div className="m-field">
              <label className="m-label">API Base URL</label>
              <input
                className="m-input"
                type="url"
                value={selected.baseUrl}
                onChange={(e) => updateSelected({ baseUrl: e.target.value }, 'debounced', 'provider-base-url')}
                onBlur={() => flushKey('provider-base-url')}
                placeholder="https://api.openai.com/v1"
              />
            </div>

            {showApiKeyInput && (
              <div className="m-field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label className="m-label">
                    API Key {selected.hasApiKey && !selected.clearApiKey ? `（已保存 ${selected.apiKeyPreview}）` : ''}
                  </label>
                  {selected.hasApiKey && !selected.clearApiKey && (
                    <button
                      type="button"
                      className="m-fs-12"
                      style={{ color: 'var(--danger)' }}
                      onClick={() => updateSelected({ clearApiKey: true, apiKeyInput: '' }, 'immediate')}
                    >
                      清除
                    </button>
                  )}
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    className="m-input"
                    style={{ paddingRight: 44 }}
                    type={showKey ? 'text' : 'password'}
                    value={selected.apiKeyInput}
                    onChange={(e) =>
                      updateSelected({ apiKeyInput: e.target.value, clearApiKey: false }, 'debounced', 'provider-api-key', 500)
                    }
                    onBlur={() => {
                      flushKey('provider-api-key')
                      if (selected.apiKeyInput.trim()) {
                        updateSelected({ apiKeyInput: '' }, 'none')
                      }
                    }}
                    placeholder={selected.hasApiKey && !selected.clearApiKey ? '留空保持原密钥不变' : 'sk-...'}
                  />
                  <button
                    type="button"
                    className="m-icon-btn"
                    style={{ position: 'absolute', right: 2, top: 2 }}
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                  >
                    {showKey ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
            )}

            <div className="m-field">
              <label className="m-label">主力模型</label>
              <input
                className="m-input"
                value={selected.model}
                onChange={(e) => updateSelected({ model: e.target.value }, 'debounced', 'provider-model')}
                onBlur={() => flushKey('provider-model')}
                placeholder="gpt-4o / deepseek-chat / qwen-plus"
              />
            </div>

            <div className="m-field">
              <label className="m-label">快速模型</label>
              <input
                className="m-input"
                value={selected.fastModel}
                onChange={(e) => updateSelected({ fastModel: e.target.value }, 'debounced', 'provider-fast-model')}
                onBlur={() => flushKey('provider-fast-model')}
                placeholder="gpt-4o-mini / deepseek-chat"
              />
            </div>

            <div className="m-field">
              <label className="m-label">视觉模型 ID（可选）</label>
              <input
                className="m-input"
                value={selected.visionModel ?? ''}
                onChange={(e) => updateSelected({ visionModel: e.target.value }, 'debounced', 'provider-vision-model')}
                onBlur={() => flushKey('provider-vision-model')}
                placeholder="gpt-4o / qwen-vl-plus（留空不支持识图）"
              />
            </div>

            {fetchedModels.length > 0 && (
              <div className="m-field">
                <label className="m-label">从已获取模型快速选择</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <MobileSelect
                    title="选择主力模型"
                    value={selected.model}
                    placeholder="主力模型…"
                    searchable
                    searchPlaceholder="搜索模型名称…"
                    options={fetchedModels.map((m) => ({ value: m, label: m }))}
                    onChange={(val) => updateSelected({ model: val }, 'immediate')}
                  />
                  <MobileSelect
                    title="选择快速模型"
                    value={selected.fastModel}
                    placeholder="快速模型…"
                    searchable
                    searchPlaceholder="搜索模型名称…"
                    options={fetchedModels.map((m) => ({ value: m, label: m }))}
                    onChange={(val) => updateSelected({ fastModel: val }, 'immediate')}
                  />
                  <MobileSelect
                    title="选择视觉模型"
                    value={selected.visionModel ?? ''}
                    placeholder="视觉模型…"
                    searchable
                    searchPlaceholder="搜索模型名称…"
                    options={fetchedModels.map((m) => ({ value: m, label: m }))}
                    onChange={(val) => updateSelected({ visionModel: val }, 'immediate')}
                  />
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                style={{ flex: 1 }}
                disabled={fetchingModels}
                onClick={() => void handleFetchModels()}
              >
                <RefreshCw size={14} />
                <span>{fetchingModels ? '获取中…' : '获取模型列表'}</span>
              </button>
              <button
                type="button"
                className="m-btn m-btn-secondary m-btn-sm"
                style={{ flex: 1 }}
                disabled={testing}
                onClick={() => void handleTest()}
              >
                <span>{testing ? '测试中…' : '测试连接'}</span>
              </button>
            </div>

            {fetchMsg && (
              <div
                className="m-fs-12-5"
                style={{
                  marginTop: 8,
                  color: fetchMsg.ok ? 'var(--accent)' : 'var(--danger)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                {fetchMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                <span>{fetchMsg.text}</span>
              </div>
            )}

            {testMsg && (
              <div
                className="m-fs-12-5"
                style={{
                  marginTop: 8,
                  color: testMsg.ok ? 'var(--accent)' : 'var(--danger)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                {testMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                <span>{testMsg.text}</span>
              </div>
            )}
          </>
        )}
          </>
        )}
      </section>

      {/* Appearance & Reading Preferences */}
      <section className="m-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div className="m-section-label" style={{ margin: 0 }}>外观</div>
          <button
            type="button"
            className="m-pill"
            onClick={() =>
              onQuickAppearance({
                theme: 'light',
                paperBgPreset: DEFAULT_APPEARANCE.paperBgPreset,
                accentColor: DEFAULT_APPEARANCE.accentColor,
                fontSize: DEFAULT_APPEARANCE.fontSize,
                readerFontFamily: DEFAULT_APPEARANCE.readerFontFamily,
                uiFontFamily: DEFAULT_APPEARANCE.uiFontFamily,
                uiFontScale: DEFAULT_APPEARANCE.uiFontScale,
                defaultMarkStyle: DEFAULT_APPEARANCE.defaultMarkStyle
              })
            }
          >
            <RotateCcw size={13} />
            恢复默认
          </button>
        </div>

        <div className="m-field">
          <label className="m-label">主题</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`m-btn m-btn-sm ${settings.theme === 'light' ? 'm-btn-primary' : 'm-btn-secondary'}`}
              style={{ flex: 1 }}
              onClick={() => onQuickAppearance({ theme: 'light' })}
            >
              浅色
            </button>
            <button
              type="button"
              className={`m-btn m-btn-sm ${settings.theme === 'dark' ? 'm-btn-primary' : 'm-btn-secondary'}`}
              style={{ flex: 1 }}
              onClick={() => onQuickAppearance({ theme: 'dark' })}
            >
              深色
            </button>
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">纸张底色</label>
          <div className="m-paper-grid">
            {PAPER_BG_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`m-paper-btn ${settings.paperBgPreset === p.id ? 'active' : ''}`}
                style={{
                  background: settings.theme === 'dark' ? p.dark.bgPaper : p.light.bgPaper,
                  color: settings.theme === 'dark' ? '#e6e3da' : '#23221e'
                }}
                onClick={() => onQuickAppearance({ paperBgPreset: p.id as PaperBgPreset })}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">强调色</label>
          <div className="m-color-dots">
            {ACCENT_PRESETS.map((c) => (
              <button
                key={c.id || 'default'}
                type="button"
                className={`m-color-dot ${settings.accentColor.toLowerCase() === c.id.toLowerCase() ? 'active' : ''}`}
                style={{ background: c.swatch }}
                aria-label={c.label}
                onClick={() => onQuickAppearance({ accentColor: c.id })}
              />
            ))}
            <label className={`m-color-picker-pill ${settings.accentColor && !ACCENT_PRESETS.some((c) => c.id.toLowerCase() === settings.accentColor.toLowerCase()) ? 'active' : ''}`}>
              <Pipette size={13} />
              <input
                type="color"
                value={/^#[0-9a-fA-F]{6}$/.test(settings.accentColor) ? settings.accentColor : '#7c6f5a'}
                onChange={(e) => onQuickAppearance({ accentColor: e.target.value })}
                aria-label="自定义强调色"
              />
            </label>
          </div>
        </div>

        <MobileFontPicker
          role="reader"
          label="正文字体"
          value={settings.readerFontFamily}
          fonts={availableFonts}
          onChange={(font) => onQuickAppearance({ readerFontFamily: font })}
          onImportFont={onImportFont}
        />

        <MobileFontPicker
          role="ui"
          label="界面字体"
          value={settings.uiFontFamily}
          fonts={availableFonts}
          onChange={(font) => onQuickAppearance({ uiFontFamily: font })}
          onImportFont={onImportFont}
        />

        <div className="m-field">
          <label className="m-label">字号：{settings.fontSize}px</label>
          <input
            type="range"
            min={13}
            max={24}
            step={0.5}
            value={settings.fontSize}
            onChange={(e) => onQuickAppearance({ fontSize: Number(e.target.value) })}
          />
        </div>

        <div className="m-field">
          <label className="m-label">
            界面字号缩放：{Math.round(clampUiFontScale(settings.uiFontScale))}%
          </label>
          <input
            type="range"
            min={80}
            max={130}
            step={5}
            value={clampUiFontScale(settings.uiFontScale)}
            onChange={(e) => onQuickAppearance({ uiFontScale: Number(e.target.value) })}
          />
        </div>

        <div className="m-field" style={{ marginBottom: 0 }}>
          <label className="m-label">标注样式</label>
          <div style={{ display: 'flex', gap: 8 }}>
            {(['highlight', 'underline'] as NoteMarkStyle[]).map((st) => (
              <button
                key={st}
                type="button"
                className={`m-btn m-btn-sm ${settings.defaultMarkStyle === st ? 'm-btn-primary' : 'm-btn-secondary'}`}
                style={{ flex: 1 }}
                onClick={() => onQuickAppearance({ defaultMarkStyle: st })}
              >
                {st === 'highlight' ? '荧光' : '下划线'}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* File associations */}
      <section className="m-card">
        <div className="m-section-label">文件关联</div>
        <p style={{ fontSize: 'var(--ui-text-12-5)', color: 'var(--text-muted)' }}>
          在系统设置中打开「应用」→「月光」→「默认打开」，可清除默认打开方式。
        </p>
      </section>

      {/* Web Search & Advanced */}
      <section className="m-card">
        <div className="m-section-label">联网搜索</div>

        <div className="m-field">
          <label className="m-label">联网搜索引擎</label>
          <MobileSelect
            title="联网搜索引擎"
            value={searchProvider}
            options={SEARCH_PROVIDER_OPTIONS}
            onChange={(val) => {
              const next = val as SearchProvider
              setSearchProvider(next)
              persistPatch({ searchProvider: next })
            }}
          />
        </div>

        {(searchProvider === 'baidu' || searchProvider === 'tavily' || searchProvider === 'serper' || searchProvider === 'bocha') && (
          <div className="m-field">
            <label className="m-label">
              搜索 API Key {settings.hasSearchApiKey && !clearSearchKey ? `（已保存 ${settings.searchApiKeyPreview}）` : ''}
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="m-input"
                style={{ flex: 1 }}
                type="password"
                value={searchApiKey}
                onChange={(e) => {
                  const nextVal = e.target.value
                  setSearchApiKey(nextVal)
                  setClearSearchKey(false)
                  if (nextVal.trim()) {
                    scheduleSave('search-api-key', () => ({ searchApiKey: nextVal.trim(), clearSearchApiKey: false }), 500)
                  }
                }}
                onBlur={() => {
                  flushKey('search-api-key')
                  if (searchApiKey.trim()) setSearchApiKey('')
                }}
                placeholder="输入搜索服务 API Key"
              />
              {settings.hasSearchApiKey && !clearSearchKey && (
                <button
                  type="button"
                  className="m-btn m-btn-secondary m-btn-sm"
                  onClick={() => {
                    setSearchApiKey('')
                    setClearSearchKey(true)
                    persistPatch({ clearSearchApiKey: true })
                  }}
                >
                  清除
                </button>
              )}
            </div>
          </div>
        )}

        {searchProvider === 'custom-ai' && (
          <>
            <div className="m-field">
              <label className="m-label">AI 搜索 Base URL</label>
              <input
                className="m-input"
                value={aiSearchBaseUrl}
                onChange={(e) => {
                  const nextVal = e.target.value
                  setAiSearchBaseUrl(nextVal)
                  scheduleSave('ai-search-url', () => ({ aiSearchBaseUrl: nextVal.trim() }))
                }}
                onBlur={() => flushKey('ai-search-url')}
                placeholder="留空沿用主力服务商"
              />
            </div>
            <div className="m-field">
              <label className="m-label">AI 搜索模型</label>
              <input
                className="m-input"
                value={aiSearchModel}
                onChange={(e) => {
                  const nextVal = e.target.value
                  setAiSearchModel(nextVal)
                  scheduleSave('ai-search-model', () => ({ aiSearchModel: nextVal.trim() }))
                }}
                onBlur={() => flushKey('ai-search-model')}
                placeholder="留空沿用主力模型"
              />
            </div>
            <div className="m-field">
              <label className="m-label">AI 搜索 API Key {settings.hasAiSearchApiKey && !clearAiSearchApiKey ? `（已保存 ${settings.aiSearchApiKeyPreview}）` : ''}</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="m-input"
                  style={{ flex: 1 }}
                  type="password"
                  value={aiSearchApiKey}
                  onChange={(e) => {
                    const nextVal = e.target.value
                    setAiSearchApiKey(nextVal)
                    setClearAiSearchApiKey(false)
                    if (nextVal.trim()) {
                      scheduleSave('ai-search-key', () => ({ aiSearchApiKey: nextVal.trim(), clearAiSearchApiKey: false }), 500)
                    }
                  }}
                  onBlur={() => {
                    flushKey('ai-search-key')
                    if (aiSearchApiKey.trim()) setAiSearchApiKey('')
                  }}
                  placeholder="留空沿用主力密钥"
                />
                {settings.hasAiSearchApiKey && !clearAiSearchApiKey && (
                  <button
                    type="button"
                    className="m-btn m-btn-secondary m-btn-sm"
                    onClick={() => {
                      setAiSearchApiKey('')
                      setClearAiSearchApiKey(true)
                      persistPatch({ clearAiSearchApiKey: true })
                    }}
                  >
                    清除
                  </button>
                )}
              </div>
            </div>
            <div className="m-field">
              <label className="m-label">额外请求参数 JSON（可选）</label>
              <textarea
                className="m-textarea"
                value={aiSearchExtraBody}
                onChange={(e) => {
                  const nextVal = e.target.value
                  setAiSearchExtraBody(nextVal)
                  scheduleSave('ai-search-extra', () => ({ aiSearchExtraBody: nextVal.trim() }))
                }}
                onBlur={() => flushKey('ai-search-extra')}
                placeholder='{"search_type":"auto"}'
              />
            </div>
          </>
        )}

        {searchProvider === 'searxng' && (
          <div className="m-field">
            <label className="m-label">SearXNG 地址</label>
            <input
              className="m-input"
              value={searxngUrl}
              onChange={(e) => {
                const nextVal = e.target.value
                setSearxngUrl(nextVal)
                scheduleSave('searxng-url', () => ({ searxngUrl: nextVal.trim() }))
              }}
              onBlur={() => flushKey('searxng-url')}
              placeholder="http://192.168.1.10:8080"
            />
          </div>
        )}

        <div className="m-field">
          <label className="m-label">生成温度 (Temperature)：{temperature.toFixed(2)}</label>
          <input
            type="range"
            min={0}
            max={1.2}
            step={0.05}
            value={temperature}
            onChange={(e) => {
              const nextVal = Number(e.target.value)
              setTemperature(nextVal)
              scheduleSave('temperature', () => ({ temperature: nextVal }), 180)
            }}
            onPointerUp={() => flushKey('temperature')}
            onBlur={() => flushKey('temperature')}
          />
        </div>

        <div className="m-field" style={{ marginBottom: 0 }}>
          <label className="m-label">最大输出 Token（留空为模型默认）</label>
          <input
            className="m-input"
            type="number"
            min={128}
            max={65536}
            value={maxTokensInput}
            onChange={(e) => {
              const nextVal = e.target.value
              setMaxTokensInput(nextVal)
              scheduleSave('max-tokens', () => ({ maxTokens: parseMaxTokens(nextVal) }))
            }}
            onBlur={() => flushKey('max-tokens')}
            placeholder="例如：4096"
          />
        </div>
      </section>

      {/* Custom Prompts */}
      <section className="m-card">
        <button
          type="button"
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
          onClick={() => setShowPrompts((v) => !v)}
        >
          <span className="m-section-label" style={{ margin: 0 }}>自定义系统提示词</span>
          <span className="m-fs-12-5" style={{ color: 'var(--text-muted)' }}>{showPrompts ? '收起' : '展开'}</span>
        </button>

        {showPrompts && (
          <div style={{ marginTop: 12 }}>
            {PROMPT_FIELDS.map((item) => (
              <div key={item.key} className="m-field">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label className="m-label">{item.label}</label>
                  {prompts[item.key] !== DEFAULT_PROMPTS[item.key] && (
                    <button
                      type="button"
                      className="m-fs-12"
                      style={{ color: 'var(--accent)' }}
                      onClick={() => {
                        const nextPrompts = { ...promptsRef.current, [item.key]: DEFAULT_PROMPTS[item.key] }
                        promptsRef.current = nextPrompts
                        setPrompts(nextPrompts)
                        persistPatch({ customPrompts: nextPrompts })
                      }}
                    >
                      重置
                    </button>
                  )}
                </div>
                <textarea
                  className="m-textarea"
                  value={prompts[item.key]}
                  onChange={(e) => {
                    const nextPrompts = { ...promptsRef.current, [item.key]: e.target.value }
                    promptsRef.current = nextPrompts
                    setPrompts(nextPrompts)
                    scheduleSave(`prompt-${item.key}`, () => ({ customPrompts: promptsRef.current }), 450)
                  }}
                  onBlur={() => flushKey(`prompt-${item.key}`)}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Plugins Entry Card */}
      <section className="m-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div className="m-section-label" style={{ margin: 0 }}>插件管理与社区市场</div>
            <div className="m-settings-sub" style={{ marginTop: 4 }}>
              已安装 {pluginSnapshot?.installed.length ?? 0} 个插件
              {pluginSnapshot && Object.keys(pluginSnapshot.errors).length > 0
                ? ` · ${Object.keys(pluginSnapshot.errors).length} 个加载失败`
                : ''}
            </div>
          </div>
          <button
            type="button"
            className="m-btn m-btn-primary m-btn-sm"
            onClick={() => setPluginsOpen(true)}
          >
            <Puzzle size={14} />
            <span>管理插件与社区市场</span>
          </button>
        </div>
        <details className="m-perm-details" style={{ marginTop: 10 }}>
          <summary>自定义插件市场索引地址</summary>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input
              className="m-input"
              style={{ flex: 1, minWidth: 0 }}
              value={registryUrlDraft}
              placeholder="https://…/registry.json"
              onChange={(e) => {
                const nextVal = e.target.value
                setRegistryUrlDraft(nextVal)
                scheduleSave('plugin-registry-url', () => ({ pluginRegistryUrl: nextVal.trim() }), 450)
              }}
              onBlur={() => {
                flushKey('plugin-registry-url')
                const val = registryUrlDraft.trim()
                if (val !== (settings.pluginRegistryUrl ?? '')) {
                  persistPatch({ pluginRegistryUrl: registryUrlDraft.trim() })
                }
              }}
            />
            <button
              type="button"
              className="m-btn m-btn-secondary m-btn-sm"
              onClick={() => {
                setRegistryUrlDraft(DEFAULT_PLUGIN_REGISTRY_URL)
                persistPatch({ pluginRegistryUrl: DEFAULT_PLUGIN_REGISTRY_URL })
              }}
            >
              重置
            </button>
          </div>
          <div className="m-fs-11-5" style={{ marginTop: 6, color: 'var(--text-muted)' }}>
            重置后恢复官方默认索引仓库。
          </div>
        </details>
      </section>

      {/* About Card (#39, #51) */}
      <section className="m-card m-about-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <BrandLogo size={38} />
          <div>
            <div className="m-settings-about-title">MoonBeam</div>
            <div className="m-settings-sub">v{appVersion}</div>
          </div>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="m-btn m-btn-secondary m-btn-sm"
            disabled={updateChecking}
            onClick={() => void handleCheckUpdates()}
          >
            <RefreshCw size={13} className={updateChecking ? 'is-spinning' : ''} />
            <span>{updateChecking ? '正在检查' : '检查更新'}</span>
          </button>
        </div>
        <div className="m-settings-sub" style={{ marginBottom: 10 }}>
          月光相伴，沉浸式 AI 阅读助手
        </div>
        <div className="m-about-links">
          <button type="button" onClick={() => void window.api.openExternal(REPO_URL)}>GitHub 仓库</button>
          <button type="button" onClick={() => void window.api.openExternal(RELEASES_URL)}>历史发布版本</button>
          <button type="button" onClick={() => void window.api.openExternal(ISSUES_URL)}>问题反馈</button>
          <button type="button" onClick={() => void window.api.openExternal(LICENSE_URL)}>MIT 协议</button>
        </div>

        <button
          type="button"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            padding: '10px 2px',
            marginBottom: 8,
            color: 'var(--text-primary)',
            background: 'none',
            border: 'none',
            cursor: 'pointer'
          }}
          onClick={() => persistPatch({ autoCheckUpdates: !settings.autoCheckUpdates })}
        >
          <span className="m-settings-row-toggle">启动时自动静默检查更新</span>
          <span className={`m-switch ${settings.autoCheckUpdates !== false ? 'active' : ''}`}>
            <span className="m-switch-knob" />
          </span>
        </button>

        {updateResult && (
          <div
            className="m-card-elevated"
            style={{
              marginBottom: 10,
              borderLeft: `3.5px solid ${updateResult.status === 'error' ? 'var(--danger)' : 'var(--accent)'}`
            }}
          >
            {updateResult.status === 'update-available' ? (
              <>
                <div className="m-fs-13-5" style={{ fontWeight: 600, marginBottom: 6, color: 'var(--accent)' }}>
                  v{updateResult.latestVersion}
                </div>
                {updateResult.releaseNotes && (
                  <div className="m-about-release-notes">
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
                      onNotice(res.message)
                    }
                  }

                  return (
                    <>
                      {phase !== 'idle' && phase !== 'error' && (
                        <div className="m-update-progress-box">
                          <div className="m-update-stepper">
                            <span className={`m-update-step ${stepIdx > 0 ? 'is-done' : stepIdx === 0 ? 'is-active' : ''}`}>
                              {stepIdx > 0 ? <CheckCircle2 size={12} /> : <Download size={12} />}
                              <span>下载</span>
                            </span>
                            <span className={`m-update-step-line ${stepIdx > 0 ? 'is-done' : ''}`} />
                            <span className={`m-update-step ${stepIdx > 1 ? 'is-done' : stepIdx === 1 ? 'is-active' : ''}`}>
                              {stepIdx > 1 ? <CheckCircle2 size={12} /> : <ShieldCheck size={12} />}
                              <span>校验</span>
                            </span>
                            <span className={`m-update-step-line ${stepIdx > 1 ? 'is-done' : ''}`} />
                            <span className={`m-update-step ${phase === 'installing' ? 'is-active' : phase === 'ready' ? 'is-ready' : ''}`}>
                              <Download size={12} />
                              <span>安装</span>
                            </span>
                            {phase === 'downloading' && (
                              <span className="m-update-progress-num">
                                {dl.totalBytes > 0 ? `${dl.percent}%` : fmtSize(dl.downloadedBytes)}
                              </span>
                            )}
                          </div>
                          {phase !== 'ready' && (
                            <div className="m-update-progress-track">
                              <div
                                className={`m-update-progress-fill${phase !== 'downloading' ? ' is-indeterminate' : ''}`}
                                style={{ width: phase === 'downloading' ? `${Math.max(4, dl.percent)}%` : '100%' }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                      {phase === 'error' && dl.error && (
                        <div className="m-fs-12-5" style={{ color: 'var(--danger)', marginBottom: 8 }}>
                          {dl.error}
                        </div>
                      )}
                      {installFeedback && (
                        <div
                          className="m-fs-12-5"
                          style={{ color: installFeedback.ok ? 'var(--accent)' : 'var(--text-secondary)', marginBottom: 8 }}
                        >
                          {installFeedback.text}
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {targetAsset && (phase === 'idle' || phase === 'error') && (
                          <button
                            type="button"
                            className="m-btn m-btn-primary m-btn-sm"
                            onClick={() => void startDownload()}
                          >
                            <Download size={13} />
                            {phase === 'error' ? '重试' : '下载更新'}
                          </button>
                        )}
                        {phase === 'downloading' && (
                          <button
                            type="button"
                            className="m-btn m-btn-secondary m-btn-sm"
                            onClick={() => void window.api.cancelUpdateDownload()}
                          >
                            <X size={13} />
                            取消
                          </button>
                        )}
                        {phase === 'ready' && (
                          <button
                            type="button"
                            className="m-btn m-btn-primary m-btn-sm"
                            onClick={() => void runInstall()}
                          >
                            <Download size={13} />
                            立即安装
                          </button>
                        )}
                        {(!targetAsset || phase === 'error' || phase === 'ready') && (
                          <button
                            type="button"
                            className="m-btn m-btn-secondary m-btn-sm"
                            onClick={() =>
                              void window.api.openExternal(
                                updateResult.asset?.url ??
                                  updateResult.htmlUrl ??
                                  'https://github.com/yelle233/MoonBeam/releases'
                              )
                            }
                          >
                            {targetAsset ? '手动下载' : '发布页'}
                          </button>
                        )}
                        {updateResult.latestVersion && settings.ignoredUpdateVersion !== updateResult.latestVersion && (
                          <button
                            type="button"
                            className="m-btn m-btn-secondary m-btn-sm"
                            onClick={() => persistPatch({ ignoredUpdateVersion: updateResult.latestVersion })}
                          >
                            忽略
                          </button>
                        )}
                        {settings.ignoredUpdateVersion === updateResult.latestVersion && (
                          <span className="m-fs-12" style={{ color: 'var(--text-muted)', alignSelf: 'center' }}>
                            已忽略
                          </span>
                        )}
                      </div>
                    </>
                  )
                })()}
              </>
            ) : updateResult.status === 'up-to-date' ? (
              <div className="m-fs-13" style={{ color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={15} />
                已是最新
              </div>
            ) : (
              <div className="m-fs-13" style={{ color: 'var(--danger)' }}>
                {updateResult.error || '检查失败'}
              </div>
            )}
          </div>
        )}

        {contributors.length > 0 && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div className="m-section-label">贡献者</div>
              <button type="button" className="m-about-inline-link" onClick={() => void window.api.openExternal(CONTRIBUTORS_URL)}>全部贡献者</button>
            </div>
            <div className="m-contributor-row">
              {contributors.map((c) => (
                <button
                  key={c.login}
                  type="button"
                  className="m-contributor-chip"
                  title={c.role || c.login}
                  onClick={() => void window.api.openExternal(c.url || `https://github.com/${c.login}`)}
                >
                  <Github size={12} />
                  <span>{c.login}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </section>

      <div className="m-fs-12" style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '8px 0 18px' }}>
        MoonBeam v{appVersion}
      </div>

      <MobilePluginsSheet
        appVersion={appVersion}
        open={pluginsOpen}
        onClose={() => setPluginsOpen(false)}
        onNotice={onNotice}
        onPluginsChanged={() => onPluginsChanged?.()}
        pluginSettingsPanels={pluginSnapshot?.settingsPanels ?? []}
        pluginErrors={pluginSnapshot?.errors ?? {}}
        activeDoc={activeDoc ?? null}
        notes={notes ?? []}
      />
    </div>
  )
}
