import fs from 'node:fs'
import { safeStorage } from 'electron'
import {
  clampPaperMarginX,
  clampPaperWidth,
  DEFAULT_APPEARANCE,
  sanitizeFontSetting,
  sanitizeHexColor,
  sanitizePaperBgPreset
} from '../shared/appearance'
import { DEFAULT_PROMPTS, LEGACY_DEFAULT_PROMPTS } from '../shared/defaultPrompts'
import {
  buildInitialModelProviders,
  createDefaultProviders,
  mergeModelProviderUpdates,
  resolveActiveProvider,
  type StoredModelProvider
} from '../shared/modelProviders'
import type {
  AppSettings,
  AppSettingsUpdate,
  CloseBehavior,
  CustomModelPreset,
  CustomPrompts,
  ModelProviderProfile,
  NoteMarkStyle,
  PaperBgPreset,
  PdfLayoutMode,
  SearchProvider
} from '../shared/types'

interface StoredSettings {
  activeProviderId: string
  modelProviders: StoredModelProvider[]
  baseUrl: string
  model: string
  fastModel: string
  encryptedApiKey?: string
  customModelPresets: CustomModelPreset[]
  theme: 'light' | 'dark'
  searchProvider: SearchProvider
  encryptedSearchApiKey?: string
  searxngUrl: string
  aiSearchBaseUrl: string
  aiSearchModel: string
  encryptedAiSearchApiKey?: string
  aiSearchExtraBody: string
  fontSize: number
  paperWidth: number
  paperMarginX: number
  pdfFitWidth: boolean
  readerFontFamily: string
  uiFontFamily: string
  accentColor: string
  paperBgPreset: PaperBgPreset
  defaultMarkStyle: NoteMarkStyle
  customPrompts: CustomPrompts
  temperature: number
  maxTokens: number | null
  closeBehavior: CloseBehavior
  pdfLayoutMode: PdfLayoutMode
}

const DEFAULT_SETTINGS: StoredSettings = {
  activeProviderId: 'openai',
  modelProviders: createDefaultProviders(),
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o',
  fastModel: 'gpt-4o-mini',
  customModelPresets: [],
  theme: 'light',
  searchProvider: 'duckduckgo',
  searxngUrl: 'http://localhost:8080',
  aiSearchBaseUrl: '',
  aiSearchModel: '',
  aiSearchExtraBody: '',
  fontSize: DEFAULT_APPEARANCE.fontSize,
  paperWidth: DEFAULT_APPEARANCE.paperWidth,
  paperMarginX: DEFAULT_APPEARANCE.paperMarginX,
  pdfFitWidth: DEFAULT_APPEARANCE.pdfFitWidth,
  readerFontFamily: DEFAULT_APPEARANCE.readerFontFamily,
  uiFontFamily: DEFAULT_APPEARANCE.uiFontFamily,
  accentColor: DEFAULT_APPEARANCE.accentColor,
  paperBgPreset: DEFAULT_APPEARANCE.paperBgPreset,
  defaultMarkStyle: DEFAULT_APPEARANCE.defaultMarkStyle,
  customPrompts: { ...DEFAULT_PROMPTS },
  temperature: 0.35,
  maxTokens: null,
  closeBehavior: process.platform === 'linux' ? 'quit' : 'tray',
  pdfLayoutMode: 'scroll'
}

function encryptSecret(plain: string): string {
  if (!plain) return ''
  if (safeStorage.isEncryptionAvailable()) {
    return 'safe:' + safeStorage.encryptString(plain).toString('base64')
  }
  return 'b64:' + Buffer.from(plain, 'utf8').toString('base64')
}

function decryptSecret(encoded?: string): string {
  if (!encoded) return ''
  try {
    if (encoded.startsWith('safe:') || encoded.startsWith('dpapi:')) {
      const prefixLen = encoded.startsWith('safe:') ? 5 : 6
      const buf = Buffer.from(encoded.slice(prefixLen), 'base64')
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : ''
    }
    if (encoded.startsWith('b64:')) {
      return Buffer.from(encoded.slice(4), 'base64').toString('utf8')
    }
    return ''
  } catch {
    return ''
  }
}

function maskKey(key: string): string {
  if (!key) return ''
  if (key.length <= 8) return '••••••••'
  return `${key.slice(0, 4)}••••${key.slice(-4)}`
}

function sanitizePresets(raw: unknown): CustomModelPreset[] {
  if (!Array.isArray(raw)) return []
  const cleaned: CustomModelPreset[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<CustomModelPreset>
    const label = typeof rec.label === 'string' ? rec.label.trim() : ''
    const baseUrl = typeof rec.baseUrl === 'string' ? rec.baseUrl.trim() : ''
    const model = typeof rec.model === 'string' ? rec.model.trim() : ''
    const fastModel = typeof rec.fastModel === 'string' ? rec.fastModel.trim() : model
    if (!label || !baseUrl) continue
    cleaned.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `preset-${cleaned.length + 1}`,
      label,
      baseUrl,
      model,
      fastModel: fastModel || model
    })
  }
  return cleaned
}

function migratePrompts(rawPrompts?: Partial<CustomPrompts>): CustomPrompts {
  const next: CustomPrompts = { ...DEFAULT_PROMPTS }
  if (!rawPrompts) return next
  for (const k of Object.keys(DEFAULT_PROMPTS) as Array<keyof CustomPrompts>) {
    const val = rawPrompts[k]
    if (typeof val === 'string' && val.trim() !== '') {
      if (LEGACY_DEFAULT_PROMPTS[k].includes(val.trim())) {
        next[k] = DEFAULT_PROMPTS[k]
      } else {
        next[k] = val
      }
    }
  }
  return next
}

export class SettingsStore {
  private settingsPath: string
  private state: StoredSettings

  constructor(settingsPath: string) {
    this.settingsPath = settingsPath
    this.state = this.loadFromDisk()
  }

  private syncLegacyFieldsFromActiveProvider(): void {
    const active = resolveActiveProvider(this.state.modelProviders, this.state.activeProviderId)
    this.state.activeProviderId = active.id
    this.state.baseUrl = active.baseUrl
    this.state.model = active.model
    this.state.fastModel = active.fastModel
    if (active.encryptedApiKey) {
      this.state.encryptedApiKey = active.encryptedApiKey
    } else {
      delete this.state.encryptedApiKey
    }
    this.state.customModelPresets = this.state.modelProviders
      .filter((p) => !p.builtin)
      .map(({ id, label, baseUrl, model, fastModel }) => ({ id, label, baseUrl, model, fastModel }))
  }

  private loadFromDisk(): StoredSettings {
    if (!fs.existsSync(this.settingsPath)) {
      return {
        ...DEFAULT_SETTINGS,
        modelProviders: createDefaultProviders(),
        customPrompts: { ...DEFAULT_PROMPTS }
      }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<StoredSettings>
      const { activeProviderId, modelProviders } = buildInitialModelProviders(raw)
      const active = resolveActiveProvider(modelProviders, activeProviderId)
      return {
        ...DEFAULT_SETTINGS,
        ...raw,
        activeProviderId: active.id,
        modelProviders,
        baseUrl: active.baseUrl,
        model: active.model,
        fastModel: active.fastModel,
        ...(active.encryptedApiKey ? { encryptedApiKey: active.encryptedApiKey } : {}),
        customModelPresets: sanitizePresets(raw.customModelPresets),
        theme: raw.theme === 'dark' ? 'dark' : 'light',
        aiSearchBaseUrl: typeof raw.aiSearchBaseUrl === 'string' ? raw.aiSearchBaseUrl : '',
        aiSearchModel: typeof raw.aiSearchModel === 'string' ? raw.aiSearchModel : '',
        aiSearchExtraBody: typeof raw.aiSearchExtraBody === 'string' ? raw.aiSearchExtraBody : '',
        fontSize:
          typeof raw.fontSize === 'number' && raw.fontSize >= 14 && raw.fontSize <= 22
            ? raw.fontSize
            : DEFAULT_SETTINGS.fontSize,
        paperWidth: clampPaperWidth(raw.paperWidth),
        paperMarginX: clampPaperMarginX(raw.paperMarginX),
        pdfFitWidth: Boolean(raw.pdfFitWidth),
        readerFontFamily: sanitizeFontSetting(raw.readerFontFamily),
        uiFontFamily: sanitizeFontSetting(raw.uiFontFamily),
        accentColor: sanitizeHexColor(raw.accentColor),
        paperBgPreset: sanitizePaperBgPreset(raw.paperBgPreset),
        defaultMarkStyle: raw.defaultMarkStyle === 'underline' ? 'underline' : 'highlight',
        customPrompts: migratePrompts(raw.customPrompts),
        temperature:
          typeof raw.temperature === 'number' && raw.temperature >= 0 && raw.temperature <= 1.5
            ? raw.temperature
            : DEFAULT_SETTINGS.temperature,
        maxTokens:
          typeof raw.maxTokens === 'number' && raw.maxTokens >= 64 && raw.maxTokens <= 32768
            ? Math.round(raw.maxTokens)
            : null,
        closeBehavior:
          raw.closeBehavior === 'quit' || raw.closeBehavior === 'tray'
            ? raw.closeBehavior
            : DEFAULT_SETTINGS.closeBehavior,
        pdfLayoutMode: raw.pdfLayoutMode === 'paged' ? 'paged' : 'scroll'
      }
    } catch {
      return { ...DEFAULT_SETTINGS, customPrompts: { ...DEFAULT_PROMPTS } }
    }
  }

  private persist(): void {
    fs.writeFileSync(this.settingsPath, JSON.stringify(this.state, null, 2), 'utf8')
  }

  getPublicSettings(): AppSettings {
    const providers: ModelProviderProfile[] = this.state.modelProviders.map((p) => {
      const key = decryptSecret(p.encryptedApiKey)
      return {
        id: p.id,
        label: p.label,
        baseUrl: p.baseUrl,
        model: p.model,
        fastModel: p.fastModel,
        hasApiKey: key.length > 0,
        apiKeyPreview: maskKey(key),
        builtin: p.builtin
      }
    })
    const active = resolveActiveProvider(this.state.modelProviders, this.state.activeProviderId)
    const apiKey = decryptSecret(active.encryptedApiKey)
    const searchApiKey = decryptSecret(this.state.encryptedSearchApiKey)
    const aiSearchApiKey = decryptSecret(this.state.encryptedAiSearchApiKey)
    return {
      activeProviderId: active.id,
      modelProviders: providers,
      baseUrl: active.baseUrl,
      model: active.model,
      fastModel: active.fastModel,
      hasApiKey: apiKey.length > 0,
      apiKeyPreview: maskKey(apiKey),
      customModelPresets: this.state.customModelPresets,
      theme: this.state.theme,
      searchProvider: this.state.searchProvider,
      hasSearchApiKey: searchApiKey.length > 0,
      searchApiKeyPreview: maskKey(searchApiKey),
      searxngUrl: this.state.searxngUrl,
      aiSearchBaseUrl: this.state.aiSearchBaseUrl,
      aiSearchModel: this.state.aiSearchModel,
      hasAiSearchApiKey: aiSearchApiKey.length > 0,
      aiSearchApiKeyPreview: maskKey(aiSearchApiKey),
      aiSearchExtraBody: this.state.aiSearchExtraBody,
      fontSize: this.state.fontSize,
      paperWidth: this.state.paperWidth,
      paperMarginX: this.state.paperMarginX,
      pdfFitWidth: this.state.pdfFitWidth,
      readerFontFamily: this.state.readerFontFamily,
      uiFontFamily: this.state.uiFontFamily,
      accentColor: this.state.accentColor,
      paperBgPreset: this.state.paperBgPreset,
      defaultMarkStyle: this.state.defaultMarkStyle,
      customPrompts: { ...DEFAULT_PROMPTS, ...this.state.customPrompts },
      temperature: this.state.temperature,
      maxTokens: this.state.maxTokens,
      closeBehavior: this.state.closeBehavior,
      pdfLayoutMode: this.state.pdfLayoutMode
    }
  }

  getRuntimeConfig(providerId?: string): {
    baseUrl: string
    model: string
    fastModel: string
    apiKey: string
    searchProvider: SearchProvider
    searchApiKey: string
    searxngUrl: string
    aiSearchBaseUrl: string
    aiSearchModel: string
    aiSearchApiKey: string
    aiSearchExtraBody: string
    temperature: number
    maxTokens: number | null
  } {
    const target = providerId === undefined
      ? resolveActiveProvider(this.state.modelProviders, this.state.activeProviderId)
      : this.state.modelProviders.find((provider) => provider.id === providerId)
    return {
      baseUrl: target?.baseUrl ?? '',
      model: target?.model ?? '',
      fastModel: target?.fastModel ?? '',
      apiKey: decryptSecret(target?.encryptedApiKey),
      searchProvider: this.state.searchProvider,
      searchApiKey: decryptSecret(this.state.encryptedSearchApiKey),
      searxngUrl: this.state.searxngUrl,
      aiSearchBaseUrl: this.state.aiSearchBaseUrl,
      aiSearchModel: this.state.aiSearchModel,
      aiSearchApiKey: decryptSecret(this.state.encryptedAiSearchApiKey),
      aiSearchExtraBody: this.state.aiSearchExtraBody,
      temperature: this.state.temperature,
      maxTokens: this.state.maxTokens
    }
  }

  saveSettings(patch: AppSettingsUpdate): AppSettings {
    if (patch.modelProviders !== undefined) {
      this.state.modelProviders = mergeModelProviderUpdates(
        this.state.modelProviders,
        patch.modelProviders,
        encryptSecret
      )
    }
    if (patch.activeProviderId !== undefined) {
      const requested = patch.activeProviderId.trim()
      if (this.state.modelProviders.some((p) => p.id === requested)) {
        this.state.activeProviderId = requested
      }
    }
    if (patch.modelProviders === undefined) {
      const active = resolveActiveProvider(this.state.modelProviders, this.state.activeProviderId)
      if (patch.baseUrl !== undefined && patch.baseUrl.trim()) {
        active.baseUrl = patch.baseUrl.trim()
      }
      if (patch.model !== undefined && patch.model.trim()) {
        active.model = patch.model.trim()
      }
      if (patch.fastModel !== undefined) {
        active.fastModel = patch.fastModel.trim() || active.model
      }
      if (patch.clearApiKey) {
        delete active.encryptedApiKey
      } else if (patch.apiKey !== undefined && patch.apiKey.trim() !== '') {
        active.encryptedApiKey = encryptSecret(patch.apiKey.trim())
      }
    }
    if (patch.customModelPresets !== undefined && patch.modelProviders === undefined) {
      this.state.customModelPresets = sanitizePresets(patch.customModelPresets)
    }
    this.syncLegacyFieldsFromActiveProvider()
    if (patch.theme !== undefined) this.state.theme = patch.theme
    if (patch.searchProvider !== undefined) this.state.searchProvider = patch.searchProvider
    if (patch.clearSearchApiKey) {
      delete this.state.encryptedSearchApiKey
    } else if (patch.searchApiKey !== undefined && patch.searchApiKey.trim() !== '') {
      this.state.encryptedSearchApiKey = encryptSecret(patch.searchApiKey.trim())
    }
    if (patch.searxngUrl !== undefined) {
      this.state.searxngUrl = patch.searxngUrl.trim() || DEFAULT_SETTINGS.searxngUrl
    }
    if (patch.aiSearchBaseUrl !== undefined) {
      this.state.aiSearchBaseUrl = patch.aiSearchBaseUrl.trim()
    }
    if (patch.aiSearchModel !== undefined) {
      this.state.aiSearchModel = patch.aiSearchModel.trim()
    }
    if (patch.clearAiSearchApiKey) {
      delete this.state.encryptedAiSearchApiKey
    } else if (patch.aiSearchApiKey !== undefined && patch.aiSearchApiKey.trim() !== '') {
      this.state.encryptedAiSearchApiKey = encryptSecret(patch.aiSearchApiKey.trim())
    }
    if (patch.aiSearchExtraBody !== undefined) {
      this.state.aiSearchExtraBody = patch.aiSearchExtraBody.trim()
    }
    if (patch.fontSize !== undefined) {
      this.state.fontSize = Math.min(22, Math.max(14, Number(patch.fontSize)))
    }
    if (patch.paperWidth !== undefined) {
      this.state.paperWidth = clampPaperWidth(patch.paperWidth)
    }
    if (patch.paperMarginX !== undefined) {
      this.state.paperMarginX = clampPaperMarginX(patch.paperMarginX)
    }
    if (patch.pdfFitWidth !== undefined) {
      this.state.pdfFitWidth = Boolean(patch.pdfFitWidth)
    }
    if (patch.readerFontFamily !== undefined) {
      this.state.readerFontFamily = sanitizeFontSetting(patch.readerFontFamily)
    }
    if (patch.uiFontFamily !== undefined) {
      this.state.uiFontFamily = sanitizeFontSetting(patch.uiFontFamily)
    }
    if (patch.accentColor !== undefined) {
      this.state.accentColor = sanitizeHexColor(patch.accentColor)
    }
    if (patch.paperBgPreset !== undefined) {
      this.state.paperBgPreset = sanitizePaperBgPreset(patch.paperBgPreset)
    }
    if (patch.defaultMarkStyle !== undefined) {
      this.state.defaultMarkStyle =
        patch.defaultMarkStyle === 'underline' ? 'underline' : 'highlight'
    }
    if (patch.customPrompts !== undefined) {
      const next = { ...this.state.customPrompts }
      for (const k of Object.keys(DEFAULT_PROMPTS) as Array<keyof CustomPrompts>) {
        const val = patch.customPrompts[k]
        if (val !== undefined) {
          next[k] = val.trim() || DEFAULT_PROMPTS[k]
        }
      }
      this.state.customPrompts = next
    }
    if (patch.temperature !== undefined) {
      this.state.temperature = Math.min(1.5, Math.max(0, Number(patch.temperature)))
    }
    if (patch.maxTokens !== undefined) {
      this.state.maxTokens =
        patch.maxTokens === null || Number.isNaN(patch.maxTokens)
          ? null
          : Math.min(32768, Math.max(64, Math.round(patch.maxTokens)))
    }
    if (patch.closeBehavior !== undefined) {
      this.state.closeBehavior = patch.closeBehavior === 'quit' ? 'quit' : 'tray'
    }
    if (patch.pdfLayoutMode !== undefined) {
      this.state.pdfLayoutMode = patch.pdfLayoutMode === 'paged' ? 'paged' : 'scroll'
    }
    this.persist()
    return this.getPublicSettings()
  }
}
