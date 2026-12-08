import type { CustomModelPreset, ModelProviderProfileUpdate } from './types'

export interface BuiltinModelProvider {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
  visionModel?: string
}

export interface StoredModelProvider extends BuiltinModelProvider {
  encryptedApiKey?: string
  builtin?: boolean
}

export const BUILTIN_MODEL_PROVIDERS: BuiltinModelProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    fastModel: 'gpt-4o-mini'
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    fastModel: 'gemini-2.5-flash-lite'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-4',
    fastModel: 'openai/gpt-4o-mini'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    fastModel: 'deepseek-chat'
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    fastModel: 'qwen-plus'
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4v-plus',
    fastModel: 'glm-4-flash'
  },
  {
    id: 'kimi',
    label: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-auto',
    fastModel: 'moonshot-v1-8k'
  },
  {
    id: 'ark',
    label: '火山方舟',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-1-5-vision-pro-32k',
    fastModel: 'doubao-1-5-lite-32k'
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-VL-72B-Instruct',
    fastModel: 'Qwen/Qwen2.5-7B-Instruct'
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    fastModel: 'llama-3.1-8b-instant'
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    fastModel: 'qwen2.5:7b'
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    fastModel: 'local-model'
  }
]

const BUILTIN_PROVIDER_MAP = new Map(BUILTIN_MODEL_PROVIDERS.map((p) => [p.id, p]))

export function normalizeModelUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export function isLocalModelEndpoint(baseUrl: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(baseUrl.trim())
}

function sanitizeStoredProvider(raw: unknown): StoredModelProvider | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Partial<StoredModelProvider>
  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  const builtin = id ? BUILTIN_PROVIDER_MAP.get(id) : undefined
  const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : builtin?.label ?? ''
  const baseUrl =
    typeof rec.baseUrl === 'string' && rec.baseUrl.trim() ? rec.baseUrl.trim() : builtin?.baseUrl ?? ''
  if (!id || !label || !baseUrl) return null
  const model = typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : builtin?.model ?? ''
  const fastModel =
    typeof rec.fastModel === 'string' && rec.fastModel.trim()
      ? rec.fastModel.trim()
      : model || builtin?.fastModel || ''
  const visionModel =
    typeof rec.visionModel === 'string' && rec.visionModel.trim()
      ? rec.visionModel.trim()
      : builtin?.visionModel
  const encryptedApiKey =
    typeof rec.encryptedApiKey === 'string' && rec.encryptedApiKey ? rec.encryptedApiKey : undefined
  return {
    id,
    label,
    baseUrl,
    model,
    fastModel,
    ...(visionModel ? { visionModel } : {}),
    ...(encryptedApiKey ? { encryptedApiKey } : {}),
    builtin: Boolean(builtin || rec.builtin)
  }
}

export function createDefaultProviders(): StoredModelProvider[] {
  return BUILTIN_MODEL_PROVIDERS.map((p) => ({ ...p, builtin: true }))
}

export interface LegacyProviderRaw {
  baseUrl?: unknown
  model?: unknown
  fastModel?: unknown
  encryptedApiKey?: unknown
  customModelPresets?: CustomModelPreset[] | unknown
  modelProviders?: unknown
  activeProviderId?: unknown
}

/**
 * Initializes or migrates multi-provider model profiles from stored settings.
 */
export function buildInitialModelProviders(raw: LegacyProviderRaw): {
  activeProviderId: string
  modelProviders: StoredModelProvider[]
} {
  if (Array.isArray(raw.modelProviders) && raw.modelProviders.length > 0) {
    const providers: StoredModelProvider[] = []
    const seen = new Set<string>()
    for (const item of raw.modelProviders) {
      const clean = sanitizeStoredProvider(item)
      if (clean && !seen.has(clean.id)) {
        seen.add(clean.id)
        providers.push(clean)
      }
    }
    for (const b of BUILTIN_MODEL_PROVIDERS) {
      if (!seen.has(b.id)) {
        seen.add(b.id)
        providers.push({ ...b, builtin: true })
      }
    }
    const requestedActive =
      typeof raw.activeProviderId === 'string' ? raw.activeProviderId.trim() : ''
    const activeProviderId = seen.has(requestedActive) ? requestedActive : providers[0].id
    return { activeProviderId, modelProviders: providers }
  }

  const providers = createDefaultProviders()
  const seen = new Set(providers.map((p) => p.id))

  if (Array.isArray(raw.customModelPresets)) {
    for (const preset of raw.customModelPresets) {
      if (!preset || typeof preset !== 'object') continue
      const p = preset as Partial<CustomModelPreset>
      const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `custom-${providers.length + 1}`
      const label = typeof p.label === 'string' ? p.label.trim() : ''
      const baseUrl = typeof p.baseUrl === 'string' ? p.baseUrl.trim() : ''
      const model = typeof p.model === 'string' ? p.model.trim() : ''
      const fastModel = typeof p.fastModel === 'string' ? p.fastModel.trim() : model
      if (!label || !baseUrl || seen.has(id)) continue
      seen.add(id)
      providers.push({ id, label, baseUrl, model, fastModel: fastModel || model, builtin: false })
    }
  }

  const legacyBaseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const legacyModel = typeof raw.model === 'string' ? raw.model.trim() : ''
  const legacyFast = typeof raw.fastModel === 'string' ? raw.fastModel.trim() : ''
  const legacyEncryptedKey =
    typeof raw.encryptedApiKey === 'string' && raw.encryptedApiKey ? raw.encryptedApiKey : undefined

  let activeProviderId = 'openai'
  const normalizedLegacy = normalizeModelUrl(legacyBaseUrl)

  if (normalizedLegacy) {
    const matched = providers.find((p) => normalizeModelUrl(p.baseUrl) === normalizedLegacy)
    if (matched) {
      matched.baseUrl = legacyBaseUrl
      if (legacyModel) matched.model = legacyModel
      if (legacyFast) matched.fastModel = legacyFast
      if (legacyEncryptedKey) matched.encryptedApiKey = legacyEncryptedKey
      activeProviderId = matched.id
    } else {
      const customId = 'custom-legacy'
      providers.push({
        id: customId,
        label: '自定义接口',
        baseUrl: legacyBaseUrl,
        model: legacyModel || 'gpt-4o-mini',
        fastModel: legacyFast || legacyModel || 'gpt-4o-mini',
        ...(legacyEncryptedKey ? { encryptedApiKey: legacyEncryptedKey } : {}),
        builtin: false
      })
      activeProviderId = customId
    }
  } else if (legacyEncryptedKey) {
    const target = providers.find((p) => p.id === 'openai')
    if (target) {
      if (legacyModel) target.model = legacyModel
      if (legacyFast) target.fastModel = legacyFast
      target.encryptedApiKey = legacyEncryptedKey
    }
  }

  return { activeProviderId, modelProviders: providers }
}

/**
 * Merges UI provider updates with stored providers while preserving unmodified API keys.
 */
export function mergeModelProviderUpdates(
  existing: StoredModelProvider[],
  updates: ModelProviderProfileUpdate[],
  encryptFn: (plain: string) => string
): StoredModelProvider[] {
  const existingMap = new Map(existing.map((p) => [p.id, p]))
  const merged: StoredModelProvider[] = []
  const seen = new Set<string>()

  for (const upd of updates) {
    if (!upd || typeof upd !== 'object') continue
    const id = typeof upd.id === 'string' ? upd.id.trim() : ''
    if (!id || seen.has(id)) continue

    const builtinDef = BUILTIN_PROVIDER_MAP.get(id)
    const prev = existingMap.get(id)
    const label =
      (typeof upd.label === 'string' ? upd.label.trim() : '') ||
      prev?.label ||
      builtinDef?.label ||
      ''
    const baseUrl =
      (typeof upd.baseUrl === 'string' ? upd.baseUrl.trim() : '') ||
      prev?.baseUrl ||
      builtinDef?.baseUrl ||
      ''
    if (!label || !baseUrl) continue

    const model =
      (typeof upd.model === 'string' ? upd.model.trim() : '') || builtinDef?.model || ''
    const fastModel =
      (typeof upd.fastModel === 'string' ? upd.fastModel.trim() : '') ||
      model ||
      builtinDef?.fastModel ||
      ''
    const visionModel =
      typeof upd.visionModel === 'string'
        ? upd.visionModel.trim()
        : prev?.visionModel ?? builtinDef?.visionModel ?? ''

    let encryptedApiKey = prev?.encryptedApiKey
    if (upd.clearApiKey) {
      encryptedApiKey = undefined
    } else if (typeof upd.apiKey === 'string' && upd.apiKey.trim() !== '') {
      encryptedApiKey = encryptFn(upd.apiKey.trim())
    }

    seen.add(id)
    merged.push({
      id,
      label,
      baseUrl,
      model,
      fastModel,
      ...(visionModel ? { visionModel } : {}),
      ...(encryptedApiKey ? { encryptedApiKey } : {}),
      builtin: Boolean(builtinDef || upd.builtin)
    })
  }

  for (const b of BUILTIN_MODEL_PROVIDERS) {
    if (!seen.has(b.id)) {
      seen.add(b.id)
      const prev = existingMap.get(b.id)
      merged.push(prev ? { ...prev, builtin: true } : { ...b, builtin: true })
    }
  }

  return merged
}

export function resolveActiveProvider(
  providers: StoredModelProvider[],
  activeProviderId?: string
): StoredModelProvider {
  const hit = activeProviderId ? providers.find((p) => p.id === activeProviderId) : undefined
  return hit ?? providers[0] ?? { ...BUILTIN_MODEL_PROVIDERS[0], builtin: true }
}

/**
 * OpenAI reasoning models (o-series and gpt-5) reject sampling parameters like `temperature`
 * and require `max_completion_tokens` instead of `max_tokens`.
 */
export function isReasoningModel(model: string): boolean {
  return /^(?:o[1-9](?:-|$)|gpt-5)/.test(model.trim().toLowerCase().replace(/^[^/]+\//, ''))
}
