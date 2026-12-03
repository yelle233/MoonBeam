import React, { useEffect, useState } from 'react'
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  XCircle
} from 'lucide-react'
import {
  ACCENT_PRESETS,
  DEFAULT_APPEARANCE,
  PAPER_BG_PRESETS,
  resolveFontStack
} from '../../shared/appearance'
import { DEFAULT_PROMPTS } from '../../shared/defaultPrompts'
import { isLocalModelEndpoint } from '../../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  CustomPrompts,
  ModelProviderProfile,
  NoteMarkStyle,
  PaperBgPreset,
  SearchProvider
} from '../../shared/types'
import { MobileSelect } from './MobileSelect'

interface ProviderDraft {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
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
  onSave: (patch: AppSettingsUpdate) => Promise<void>
  onQuickAppearance: (patch: Partial<AppSettingsUpdate>) => void
  onNotice: (msg: string) => void
}

const READER_FONTS = [
  { id: '', label: '无衬线' },
  { id: 'serif', label: '衬线' },
  { id: 'kaiti', label: '楷体' }
] as const

const UI_FONTS = [
  { id: '', label: '系统' },
  { id: 'serif', label: '衬线' }
] as const

const PROMPT_FIELDS: Array<{ key: keyof CustomPrompts; label: string }> = [
  { key: 'translate', label: '划词翻译' },
  { key: 'explain', label: '划词解释' },
  { key: 'vision', label: '公式/图表识图' },
  { key: 'ask', label: '问答' },
  { key: 'outline', label: '全文脉络导读' }
]

const SEARCH_PROVIDER_OPTIONS: Array<{ value: SearchProvider; label: string; subtitle: string }> = [
  { value: 'duckduckgo', label: 'DuckDuckGo', subtitle: '免密钥' },
  { value: 'baidu', label: '百度搜索', subtitle: '免密钥' },
  { value: 'tavily', label: 'Tavily', subtitle: '需要 API Key' },
  { value: 'serper', label: 'Serper (Google)', subtitle: '需要 API Key' },
  { value: 'bocha', label: '博查 AI 搜索', subtitle: '需要 API Key' },
  { value: 'searxng', label: '自建 SearXNG', subtitle: '本地 / 私有实例' }
]

export const MobileSettings: React.FC<MobileSettingsProps> = ({
  settings,
  onSave,
  onQuickAppearance,
  onNotice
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
  const [saving, setSaving] = useState(false)

  const [searchProvider, setSearchProvider] = useState<SearchProvider>(settings.searchProvider)
  const [searchApiKey, setSearchApiKey] = useState('')
  const [clearSearchKey, setClearSearchKey] = useState(false)
  const [searxngUrl, setSearxngUrl] = useState(settings.searxngUrl)
  const [prompts, setPrompts] = useState<CustomPrompts>({ ...DEFAULT_PROMPTS, ...settings.customPrompts })
  const [temperature, setTemperature] = useState(settings.temperature)
  const [maxTokensInput, setMaxTokensInput] = useState(settings.maxTokens ? String(settings.maxTokens) : '')
  const [showPrompts, setShowPrompts] = useState(false)
  const [appVersion, setAppVersion] = useState('1.0.3')

  useEffect(() => {
    setProviders(toDrafts(settings.modelProviders))
    setActiveProviderId(settings.activeProviderId)
    setSearchProvider(settings.searchProvider)
    setSearxngUrl(settings.searxngUrl)
    setPrompts({ ...DEFAULT_PROMPTS, ...settings.customPrompts })
    setTemperature(settings.temperature)
    setMaxTokensInput(settings.maxTokens ? String(settings.maxTokens) : '')
  }, [settings])

  useEffect(() => {
    void window.api.getAppVersion().then((v) => v && setAppVersion(v)).catch(() => undefined)
  }, [])

  const selected = providers.find((p) => p.id === activeProviderId) ?? providers[0]
  const showApiKeyInput =
    selected &&
    ((selected.id !== 'ollama' && selected.id !== 'lmstudio') ||
      !isLocalModelEndpoint(selected.baseUrl) ||
      selected.hasApiKey)

  const updateSelected = (patch: Partial<ProviderDraft>): void => {
    if (!selected) return
    setProviders((prev) => prev.map((p) => (p.id === selected.id ? { ...p, ...patch } : p)))
  }

  const handleAddCustom = (): void => {
    const label = customName.trim()
    if (!label) return
    const id = `custom-${Date.now()}`
    setProviders((prev) => [
      ...prev,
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
    ])
    setActiveProviderId(id)
    setCustomName('')
    setAddingCustom(false)
    setFetchedModels([])
    setFetchMsg(null)
    setTestMsg(null)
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

  const handleSaveAll = async (): Promise<void> => {
    setSaving(true)
    try {
      const parsedMaxTokens = maxTokensInput.trim() ? Number(maxTokensInput.trim()) : null
      await onSave({
        activeProviderId,
        modelProviders: providers.map((p) => ({
          id: p.id,
          label: p.label,
          baseUrl: p.baseUrl.trim(),
          model: p.model.trim(),
          fastModel: p.fastModel.trim(),
          apiKey: p.apiKeyInput.trim() || undefined,
          clearApiKey: p.clearApiKey,
          builtin: p.builtin
        })),
        searchProvider,
        searchApiKey: searchApiKey.trim() || undefined,
        clearSearchApiKey: clearSearchKey,
        searxngUrl: searxngUrl.trim(),
        customPrompts: prompts,
        temperature,
        maxTokens: parsedMaxTokens && Number.isFinite(parsedMaxTokens) && parsedMaxTokens > 0 ? Math.round(parsedMaxTokens) : null
      })
      setSearchApiKey('')
      setClearSearchKey(false)
    } catch (err) {
      onNotice(err instanceof Error ? err.message : '保存设置失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>设置</h1>
        <button
          type="button"
          className="m-btn m-btn-primary m-btn-sm"
          disabled={saving}
          onClick={() => void handleSaveAll()}
        >
          {saving ? <Loader2 size={15} /> : <Save size={15} />}
          <span>保存设置</span>
        </button>
      </div>

      {/* Model Provider Config */}
      <section className="m-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div className="m-section-label" style={{ margin: 0 }}>AI 模型服务商</div>
          <button
            type="button"
            className="m-pill"
            onClick={() => setAddingCustom((v) => !v)}
          >
            <Plus size={14} />
            新增服务商
          </button>
        </div>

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
              <strong style={{ fontSize: 14.5 }}>当前使用：{selected.label}</strong>
              {!selected.builtin && (
                <button
                  type="button"
                  className="m-btn m-btn-danger m-btn-sm"
                  onClick={() => {
                    const next = providers.filter((p) => p.id !== selected.id)
                    setProviders(next)
                    if (next[0]) setActiveProviderId(next[0].id)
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
                onChange={(e) => updateSelected({ baseUrl: e.target.value })}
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
                      style={{ fontSize: 12, color: 'var(--danger)' }}
                      onClick={() => updateSelected({ clearApiKey: true, apiKeyInput: '' })}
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
                    onChange={(e) => updateSelected({ apiKeyInput: e.target.value, clearApiKey: false })}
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
                onChange={(e) => updateSelected({ model: e.target.value })}
                placeholder="gpt-4o / deepseek-chat / qwen-plus"
              />
            </div>

            <div className="m-field">
              <label className="m-label">快速模型</label>
              <input
                className="m-input"
                value={selected.fastModel}
                onChange={(e) => updateSelected({ fastModel: e.target.value })}
                placeholder="gpt-4o-mini / deepseek-chat"
              />
            </div>

            {fetchedModels.length > 0 && (
              <div className="m-field">
                <label className="m-label">已获取模型列表</label>
                <MobileSelect
                  title="选择主力模型"
                  value={selected.model}
                  placeholder="选择模型…"
                  searchable
                  searchPlaceholder="搜索模型名称…"
                  options={fetchedModels.map((m) => ({ value: m, label: m }))}
                  onChange={(val) => updateSelected({ model: val })}
                />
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
                style={{
                  marginTop: 8,
                  fontSize: 12.5,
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
                style={{
                  marginTop: 8,
                  fontSize: 12.5,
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
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">正文字体</label>
          <div className="m-font-grid">
            {READER_FONTS.map((f) => (
              <button
                key={f.id || 'default'}
                type="button"
                className={`m-font-tile ${settings.readerFontFamily === f.id ? 'active' : ''}`}
                onClick={() => onQuickAppearance({ readerFontFamily: f.id })}
              >
                <span style={{ fontSize: 17, fontWeight: 600, fontFamily: resolveFontStack(f.id, 'reader') }}>Aa</span>
                <span style={{ fontSize: 12 }}>{f.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">界面字体</label>
          <div className="m-font-grid cols-2">
            {UI_FONTS.map((f) => (
              <button
                key={f.id || 'default'}
                type="button"
                className={`m-font-tile ${settings.uiFontFamily === f.id ? 'active' : ''}`}
                onClick={() => onQuickAppearance({ uiFontFamily: f.id })}
              >
                <span style={{ fontSize: 17, fontWeight: 600, fontFamily: resolveFontStack(f.id, 'ui') }}>Aa</span>
                <span style={{ fontSize: 12 }}>{f.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="m-field">
          <label className="m-label">字号：{settings.fontSize}px</label>
          <input
            type="range"
            min={14}
            max={22}
            step={0.5}
            value={settings.fontSize}
            onChange={(e) => onQuickAppearance({ fontSize: Number(e.target.value) })}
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

      {/* Web Search & Advanced */}
      <section className="m-card">
        <div className="m-section-label">联网搜索</div>

        <div className="m-field">
          <label className="m-label">联网搜索引擎</label>
          <MobileSelect
            title="联网搜索引擎"
            value={searchProvider}
            options={SEARCH_PROVIDER_OPTIONS}
            onChange={(val) => setSearchProvider(val as SearchProvider)}
          />
        </div>

        {(searchProvider === 'tavily' || searchProvider === 'serper' || searchProvider === 'bocha') && (
          <div className="m-field">
            <label className="m-label">
              搜索 API Key {settings.hasSearchApiKey && !clearSearchKey ? `（已保存 ${settings.searchApiKeyPreview}）` : ''}
            </label>
            <input
              className="m-input"
              type="password"
              value={searchApiKey}
              onChange={(e) => {
                setSearchApiKey(e.target.value)
                setClearSearchKey(false)
              }}
              placeholder="输入搜索服务 API Key"
            />
          </div>
        )}

        {searchProvider === 'searxng' && (
          <div className="m-field">
            <label className="m-label">SearXNG 地址</label>
            <input
              className="m-input"
              value={searxngUrl}
              onChange={(e) => setSearxngUrl(e.target.value)}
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
            onChange={(e) => setTemperature(Number(e.target.value))}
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
            onChange={(e) => setMaxTokensInput(e.target.value)}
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
          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{showPrompts ? '收起' : '展开'}</span>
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
                      style={{ fontSize: 12, color: 'var(--accent)' }}
                      onClick={() =>
                        setPrompts((prev) => ({ ...prev, [item.key]: DEFAULT_PROMPTS[item.key] }))
                      }
                    >
                      重置
                    </button>
                  )}
                </div>
                <textarea
                  className="m-textarea"
                  value={prompts[item.key]}
                  onChange={(e) => setPrompts((prev) => ({ ...prev, [item.key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-muted)', padding: '8px 0 18px' }}>
        MoonBeam v{appVersion}
      </div>
    </div>
  )
}
