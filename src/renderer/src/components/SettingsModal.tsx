import React, { useEffect, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, FolderOpen, Plus, RefreshCw, RotateCcw, X, XCircle } from 'lucide-react'
import { DEFAULT_PROMPTS, PROMPT_META } from '../../../shared/defaultPrompts'
import { isLocalModelEndpoint } from '../../../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  CloseBehavior,
  CustomPrompts,
  ModelProviderProfile,
  SearchProvider,
  TestConnectionResult
} from '../../../shared/types'
import { AppearanceControls } from './AppearanceControls'
import type { AppearanceSettings } from './AppearanceControls'

interface SettingsModalProps {
  open: boolean
  settings: AppSettings
  onClose: () => void
  onSave: (patch: AppSettingsUpdate) => Promise<void>
  onPreviewChange?: (patch: Partial<AppearanceSettings> | null) => void
}

interface ProviderDraft {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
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

type SettingsTab = 'model' | 'prompts' | 'appearance' | 'general'

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  onClose,
  onSave,
  onPreviewChange
}) => {
  const isMac = typeof window !== 'undefined' && window.api?.platform === 'darwin'
  const [tab, setTab] = useState<SettingsTab>('model')
  const [providerDrafts, setProviderDrafts] = useState<ProviderDraft[]>(() =>
    settings.modelProviders.map(toProviderDraft)
  )
  const [selectedProviderId, setSelectedProviderId] = useState(settings.activeProviderId)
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
  const [fetchedModelsMap, setFetchedModelsMap] = useState<Record<string, string[]>>({})
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchModelsMsg, setFetchModelsMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const mouseDownOnBackdropRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setProviderDrafts(settings.modelProviders.map(toProviderDraft))
    setSelectedProviderId(settings.activeProviderId)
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
    setTestResult(null)
    setFetchModelsMsg(null)
    void window.api.getDataDir().then(setDataDir)
    void window.api.getAppVersion().then(setAppVersion)
  }, [open, settings])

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

  const handleFetchModels = async (): Promise<void> => {
    if (!selectedProvider) return
    setFetchingModels(true)
    setFetchModelsMsg(null)
    try {
      const res = await window.api.fetchLlmModels({
        providerId: selectedProvider.id,
        baseUrl: selectedProvider.baseUrl,
        ...(selectedProvider.apiKeyInput.trim()
          ? { apiKey: selectedProvider.apiKeyInput.trim() }
          : {}),
        ...(selectedProvider.clearApiKey || (!selectedProvider.hasApiKey && !selectedProvider.apiKeyInput.trim())
          ? { clearApiKey: true }
          : {})
      })
      if (res.ok && res.models.length > 0) {
        setFetchedModelsMap((prev) => ({ ...prev, [selectedProvider.id]: res.models }))
      }
      setFetchModelsMsg({ ok: res.ok, text: res.message })
    } catch {
      setFetchModelsMsg({ ok: false, text: '获取模型列表失败，请手动输入模型名称。' })
    } finally {
      setFetchingModels(false)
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
      await onSave({
        activeProviderId: selectedProvider?.id ?? selectedProviderId,
        modelProviders: providerDrafts.map((p) => ({
          id: p.id,
          label: p.label,
          baseUrl: p.baseUrl,
          model: p.model,
          fastModel: p.fastModel,
          builtin: p.builtin,
          ...(p.apiKeyInput.trim() ? { apiKey: p.apiKeyInput.trim() } : {}),
          ...(p.clearApiKey ? { clearApiKey: true } : {})
        })),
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
        className="modal-panel"
        style={{ maxWidth: 640 }}
        onMouseDown={(e) => {
          mouseDownOnBackdropRef.current = false
          e.stopPropagation()
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <strong style={{ fontSize: 15 }}>设置</strong>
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
        </div>

        <div className="modal-body">
          {tab === 'model' && selectedProvider && (
            <section>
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
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)'
                  }}
                >
                  <input
                    className="form-input"
                    style={{ padding: '5px 8px', fontSize: 12.5 }}
                    placeholder="输入服务商名称（如：公司网关 / 中转站）"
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
                <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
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
                          ? `已保存 (${selectedProvider.apiKeyPreview})，留空保持不变`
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
                  <RefreshCw size={12} />
                  <span>{fetchingModels ? '正在获取…' : '获取模型'}</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => void handleTest()}
                  disabled={testing}
                >
                  {testing ? '正在测试…' : '测试连接'}
                </button>
                {fetchModelsMsg && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 12.5,
                      color: fetchModelsMsg.ok ? 'var(--accent)' : 'var(--danger)'
                    }}
                  >
                    {fetchModelsMsg.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                    <span>{fetchModelsMsg.text}</span>
                  </span>
                )}
                {testResult && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 12.5,
                      color: testResult.ok ? 'var(--accent)' : 'var(--danger)'
                    }}
                  >
                    {testResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                    <span>{testResult.message}</span>
                  </span>
                )}
              </div>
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
                <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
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
                      <span
                        style={{
                          fontWeight: 400,
                          color: 'var(--text-muted)',
                          marginLeft: 6,
                          fontSize: 11.5
                        }}
                      >
                        {item.description}
                      </span>
                    </label>
                    {prompts[item.key] !== DEFAULT_PROMPTS[item.key] && (
                      <button
                        className="icon-btn"
                        style={{ height: 22, fontSize: 11.5, padding: '0 6px' }}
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
                      {isMac ? '隐藏到菜单栏与 Dock（保留后台）' : '最小化到右下角托盘'}
                    </option>
                    <option value="quit">直接退出程序</option>
                  </select>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: 12
                  }}
                >
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: 'var(--text-secondary)'
                    }}
                    title={dataDir}
                  >
                    数据目录：{dataDir || (isMac ? '~/Library/Application Support/MoonBeam' : '%APPDATA%\\MoonBeam')}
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
              </section>
            </>
          )}
        </div>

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
