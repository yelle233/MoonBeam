import fs from 'node:fs'
import { systemFetch } from './netFetch'
import path from 'node:path'
import type {
  AppSettingsUpdate,
  FetchModelsResult,
  LlmStreamEvent,
  LlmStreamRequest,
  LlmUsage,
  LlmWireMessage,
  SearchSource,
  TestConnectionResult
} from '../shared/types'
import { isReasoningModel } from '../shared/modelProviders'
import { performWebSearch } from './search'
import type { SettingsStore } from './settings'
import { clipTokens, estimateMessageTokens, estimateTextTokens } from './tutorContext'

function buildCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  return `${trimmed}/chat/completions`
}

function buildModelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  if (trimmed.endsWith('/models')) return trimmed
  return `${trimmed}/models`
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(targetPath)
  const rel = path.relative(resolvedBase, resolvedTarget)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function isLocalEndpoint(baseUrl: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(baseUrl.trim())
}

function formatHttpError(
  status: number,
  bodyText: string,
  hasImage: boolean,
  isDedicatedVision = false
): string {
  const lower = bodyText.toLowerCase()
  if (status === 401) {
    return '鉴权失败 (401)：请检查设置中的 API Key 是否正确或已过期。'
  }
  if (status === 403) {
    return '访问被拒绝 (403)：当前 API Key 权限不足或被服务商拦截。'
  }
  if (status === 404) {
    return '接口或模型不存在 (404)：请核对 Base URL（通常以 /v1 结尾）和模型名称是否正确。'
  }
  if (status === 429) {
    return '请求过于频繁或额度不足 (429)：请稍后重试或检查账户余额。'
  }
  if (
    hasImage &&
    (status === 400 || status === 422) &&
    (lower.includes('image') ||
      lower.includes('vision') ||
      lower.includes('multimodal') ||
      lower.includes('content'))
  ) {
    return isDedicatedVision
      ? '当前视觉模型不支持该图片输入或请求参数有误，请在「设置 → 模型接口 → 视觉模型」中核对支持多模态的模型名称。'
      : '当前主力模型不支持图片输入，请在「设置 → 模型接口」中单独配置支持识图的视觉模型（如 gpt-4o、gemini-2.5-flash、claude-3-5-sonnet、qwen-vl-max）。'
  }
  const snippet = bodyText.trim().slice(0, 240)
  return `模型接口返回错误 (${status})${snippet ? `：${snippet}` : ''}`
}

function isUnsupportedStreamOptionsError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false
  const lower = bodyText.toLowerCase()
  return (
    lower.includes('stream_options') ||
    lower.includes('include_usage') ||
    lower.includes('extra_forbidden') ||
    lower.includes('additional properties are not allowed') ||
    lower.includes('unknown field') ||
    lower.includes('unrecognized')
  )
}

function isUnsupportedSamplingParamError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false
  const lower = bodyText.toLowerCase()
  return (lower.includes('temperature') || lower.includes('max_tokens')) &&
    (lower.includes('unsupported') || lower.includes('not supported') || lower.includes('max_completion_tokens'))
}

function isUnsupportedCacheControlError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false
  const lower = bodyText.toLowerCase()
  return (
    lower.includes('cache_control') ||
    lower.includes('ephemeral') ||
    lower.includes('extra_forbidden') ||
    lower.includes('additional properties') ||
    lower.includes('unknown field') ||
    lower.includes('unrecognized') ||
    (lower.includes('content') && (lower.includes('string') || lower.includes('invalid') || lower.includes('expected')))
  )
}

function isUnsupportedPromptCacheKeyError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false
  const lower = bodyText.toLowerCase()
  return (
    lower.includes('prompt_cache_key') ||
    lower.includes('extra_forbidden') ||
    lower.includes('additional properties') ||
    lower.includes('unknown field') ||
    lower.includes('unrecognized')
  )
}

function supportsExplicitCacheControl(url: string, model: string): boolean {
  const normalizedUrl = url.toLowerCase()
  const normalizedModel = model.trim().toLowerCase()
  if (normalizedUrl.includes('openrouter.ai')) {
    return normalizedModel.includes('claude') || normalizedModel.includes('anthropic') || normalizedModel.includes('gemini')
  }
  if (normalizedUrl.includes('anthropic.com') || normalizedUrl.includes('dashscope.aliyuncs.com')) {
    return true
  }
  return /^(?:anthropic\/)?claude-/.test(normalizedModel)
}

function attachCacheControlToMessage(message: LlmWireMessage): unknown {
  if (typeof message.content !== 'string' || !message.content) return message
  return {
    role: message.role,
    content: [{ type: 'text', text: message.content, cache_control: { type: 'ephemeral' } }]
  }
}

function applyExplicitCacheControl(messages: LlmWireMessage[]): unknown[] {
  const result: unknown[] = [...messages]
  if (result.length >= 2 && typeof messages[0].content === 'string' && estimateTextTokens(messages[0].content) >= 256) {
    result[0] = attachCacheControlToMessage(messages[0])
  }
  const prevIdx = messages.length - 2
  if (messages.length >= 3 && prevIdx > 0 && typeof messages[prevIdx].content === 'string' && messages[prevIdx].content) {
    result[prevIdx] = attachCacheControlToMessage(messages[prevIdx])
  }
  return result
}

function parseUsage(value: unknown): LlmUsage | undefined {
  if (typeof value !== 'object' || value == null) return undefined
  const raw = value as Record<string, unknown>
  const count = (item: unknown) => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 ? item : null
  const inputTokens = count(raw.prompt_tokens)
  if (inputTokens == null) return undefined
  const details = raw.prompt_tokens_details as { cached_tokens?: unknown } | undefined
  return {
    inputTokens,
    cachedInputTokens: count(details?.cached_tokens) ?? count(raw.prompt_cache_hit_tokens) ?? count(raw.cache_read_input_tokens),
    outputTokens: count(raw.completion_tokens)
  }
}

export class LlmGateway {
  private settingsStore: SettingsStore
  private rootDir: string
  private activeRequests = new Map<string, AbortController>()
  private unsupportedStreamOptionsUrls = new Set<string>()
  private strictParamModels = new Set<string>()
  private unsupportedCacheControlKeys = new Set<string>()
  private unsupportedPromptCacheKeyUrls = new Set<string>()

  constructor(settingsStore: SettingsStore, rootDir: string) {
    this.settingsStore = settingsStore
    this.rootDir = rootDir
  }

  abort(requestId: string): void {
    const controller = this.activeRequests.get(requestId)
    if (controller) {
      controller.abort()
      this.activeRequests.delete(requestId)
    }
  }

  abortAll(): void {
    for (const controller of this.activeRequests.values()) {
      controller.abort()
    }
    this.activeRequests.clear()
  }

  private resolveImageDataUrl(req: LlmStreamRequest): string | null {
    if (req.imageBase64) {
      return req.imageBase64.startsWith('data:')
        ? req.imageBase64
        : `data:image/png;base64,${req.imageBase64}`
    }
    if (req.imagePath) {
      const capturesDir = path.resolve(this.rootDir, 'captures')
      const resolved = path.resolve(this.rootDir, req.imagePath)
      if (!isPathInsideDir(resolved, capturesDir) || !fs.existsSync(resolved)) {
        return null
      }
      const b64 = fs.readFileSync(resolved).toString('base64')
      return `data:image/png;base64,${b64}`
    }
    return null
  }

  async streamChat(
    req: LlmStreamRequest,
    emit: (ev: LlmStreamEvent) => void,
    onPrepared?: (messages: LlmWireMessage[]) => void
  ): Promise<void> {
    const controller = new AbortController()
    this.activeRequests.set(req.requestId, controller)

    const cfg = this.settingsStore.getRuntimeConfig()
    const imageDataUrl = this.resolveImageDataUrl(req)
    const hasImage = Boolean(imageDataUrl)
    const visionCfg =
      hasImage && typeof this.settingsStore.getVisionRuntimeConfig === 'function'
        ? this.settingsStore.getVisionRuntimeConfig()
        : null

    const effectiveBaseUrl = visionCfg ? visionCfg.baseUrl : cfg.baseUrl
    const effectiveApiKey = visionCfg ? visionCfg.apiKey : cfg.apiKey
    const targetModel = visionCfg
      ? visionCfg.model
      : req.useFastModel
        ? cfg.fastModel || cfg.model
        : cfg.model
    const isDedicatedVision = Boolean(visionCfg?.isDedicatedVision)
    const url = buildCompletionsUrl(effectiveBaseUrl)

    if (!effectiveApiKey && !isLocalEndpoint(effectiveBaseUrl)) {
      this.activeRequests.delete(req.requestId)
      emit({
        requestId: req.requestId,
        type: 'error',
        error: visionCfg
          ? `视觉服务商「${visionCfg.providerLabel}」尚未配置 API Key，请前往「设置 → 模型接口」填写密钥。`
          : '尚未配置 API Key，请前往「设置」填写接口密钥。'
      })
      return
    }

    let sources: SearchSource[] = []

    try {
      // Optional web search step
      if (req.enableWebSearch && req.searchQuery) {
        emit({ requestId: req.requestId, type: 'status', status: '正在联网检索外部资料…' })
        try {
          sources = await performWebSearch(req.searchQuery, {
            provider: cfg.searchProvider,
            apiKey: cfg.searchApiKey,
            searxngUrl: cfg.searxngUrl,
            aiSearchBaseUrl: cfg.aiSearchBaseUrl,
            aiSearchModel: cfg.aiSearchModel,
            aiSearchApiKey: cfg.aiSearchApiKey,
            aiSearchExtraBody: cfg.aiSearchExtraBody,
            fallbackBaseUrl: cfg.baseUrl,
            fallbackModel: cfg.model,
            fallbackApiKey: cfg.apiKey,
            signal: controller.signal
          })
          emit({ requestId: req.requestId, type: 'sources', sources })
        } catch (searchErr) {
          if (controller.signal.aborted) return
          const msg = searchErr instanceof Error ? searchErr.message : String(searchErr)
          emit({
            requestId: req.requestId,
            type: 'status',
            status: `联网检索未成功（${msg}），将继续基于文档回答…`
          })
        }
      }

      if (controller.signal.aborted) return

      const openAiMessages: LlmWireMessage[] = req.messages.map((m) => ({
        role: m.role,
        content: m.content
      }))

      // Inject web search results into context before the final user message
      if (sources.length > 0) {
        const formatted = sources
          .map(
            (s, idx) =>
              `[${idx + 1}] ${s.title}\nURL: ${s.url}\n摘要: ${s.snippet || '（无摘要）'}`
          )
          .join('\n\n')
        const searchInstruction =
          `以下是联网检索到的外部参考资料，请结合这些资料补充说明，并在回答末尾用 Markdown 列出可点击引用 [来源标题](URL)：\n\n${formatted}`

        const content = req.webContextBytes == null ? searchInstruction : clipTokens(searchInstruction, req.webContextBytes)
        const lastIdx = openAiMessages.length - 1
        if (lastIdx >= 0 && openAiMessages[lastIdx].role === 'user') {
          openAiMessages.splice(lastIdx, 0, { role: 'system', content })
        } else {
          openAiMessages.push({ role: 'system', content })
        }
      }

      // Attach screenshot to the last user message when present
      if (imageDataUrl) {
        for (let i = openAiMessages.length - 1; i >= 0; i--) {
          if (openAiMessages[i].role === 'user') {
            const textContent = String(openAiMessages[i].content)
            openAiMessages[i] = {
              role: 'user',
              content: [
                { type: 'text', text: textContent },
                { type: 'image_url', image_url: { url: imageDataUrl } }
              ]
            }
            break
          }
        }
      }

      if (req.inputBudget !== undefined) {
        const estimate = openAiMessages.reduce((sum, message) => sum + estimateMessageTokens({
          role: message.role,
          content: typeof message.content === 'string' ? message.content
            : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('')
        }), 0)
        if (estimate > req.inputBudget) {
          emit({ requestId: req.requestId, type: 'error', error: '本轮上下文超过模型预算，请缩短问题或移除附件。' })
          return
        }
      }
      onPrepared?.(openAiMessages)

      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      }
      if (effectiveApiKey) {
        headers.Authorization = `Bearer ${effectiveApiKey}`
      }

      const effectiveMaxTokens = req.maxTokens ?? cfg.maxTokens ?? undefined
      const reasoning = isReasoningModel(targetModel)
      const strictKey = `${url}|${targetModel}`
      const makeBody = (
        withStreamOptions: boolean,
        strictParams: boolean,
        withCacheControl: boolean,
        withPromptCacheKey: boolean
      ) => {
        // Hidden reasoning counts against the cap, so a reasoning model only gets the user's explicit limit.
        const maxTokens = reasoning ? cfg.maxTokens ?? undefined : effectiveMaxTokens
        return JSON.stringify({
          model: targetModel,
          messages: withCacheControl ? applyExplicitCacheControl(openAiMessages) : openAiMessages,
          stream: true,
          ...(withStreamOptions ? { stream_options: { include_usage: true } } : {}),
          ...(withPromptCacheKey && req.promptCacheKey ? { prompt_cache_key: req.promptCacheKey } : {}),
          ...(strictParams ? {} : { temperature: req.temperature ?? cfg.temperature ?? 0.35 }),
          ...(maxTokens ? { [strictParams ? 'max_completion_tokens' : 'max_tokens']: maxTokens } : {})
        })
      }
      let includeStreamOptions = Boolean(req.usageRequested) && !this.unsupportedStreamOptionsUrls.has(url)
      let strictParams = reasoning || this.strictParamModels.has(strictKey)
      let includeCacheControl =
        Boolean(req.usageRequested) &&
        openAiMessages.length >= 2 &&
        supportsExplicitCacheControl(url, targetModel) &&
        !this.unsupportedCacheControlKeys.has(strictKey)
      let includePromptCacheKey =
        Boolean(req.promptCacheKey) &&
        /^https:\/\/api\.openai\.com\//i.test(url) &&
        !this.unsupportedPromptCacheKeyUrls.has(url)
      let resp: Response
      for (let retries = 0; ; retries++) {
        resp = await systemFetch(url, {
          method: 'POST',
          headers,
          body: makeBody(includeStreamOptions, strictParams, includeCacheControl, includePromptCacheKey),
          signal: controller.signal
        })
        if (resp.ok) break
        const errText = await resp.text().catch(() => '')
        if (retries < 4 && !strictParams && isUnsupportedSamplingParamError(resp.status, errText)) {
          this.strictParamModels.add(strictKey)
          strictParams = true
        } else if (retries < 4 && includeCacheControl && isUnsupportedCacheControlError(resp.status, errText)) {
          this.unsupportedCacheControlKeys.add(strictKey)
          includeCacheControl = false
        } else if (retries < 4 && includePromptCacheKey && isUnsupportedPromptCacheKeyError(resp.status, errText)) {
          this.unsupportedPromptCacheKeyUrls.add(url)
          includePromptCacheKey = false
        } else if (retries < 4 && includeStreamOptions && isUnsupportedStreamOptionsError(resp.status, errText)) {
          this.unsupportedStreamOptionsUrls.add(url)
          includeStreamOptions = false
        } else {
          emit({
            requestId: req.requestId,
            type: 'error',
            error: formatHttpError(resp.status, errText, hasImage, isDedicatedVision)
          })
          return
        }
      }

      if (!resp.body) {
        emit({
          requestId: req.requestId,
          type: 'error',
          error: '接口响应异常，请检查 Base URL 配置。'
        })
        return
      }

      const reader = resp.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buffer = ''
      let fullText = ''
      let usage: LlmUsage | undefined
      let receivedFinish = false

      const processLine = (rawLine: string): 'done' | 'error' | 'continue' => {
        const line = rawLine.trim()
        if (!line || line.startsWith(':') || !line.startsWith('data:')) return 'continue'
        const dataStr = line.slice(5).trim()
        if (dataStr === '[DONE]') {
          emit({ requestId: req.requestId, type: 'done', fullText, sources, usage })
          return 'done'
        }
        try {
          const parsed = JSON.parse(dataStr) as {
            choices?: Array<{
              delta?: { content?: string; reasoning_content?: string }
              message?: { content?: string }
              finish_reason?: string | null
            }>
            error?: { message?: string }
            usage?: unknown
          }
          usage = parseUsage(parsed.usage) ?? usage
          if (parsed.choices?.[0]?.finish_reason) receivedFinish = true
          if (parsed.error?.message) {
            emit({ requestId: req.requestId, type: 'error', error: parsed.error.message })
            return 'error'
          }
          const delta =
            parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
          if (delta) {
            fullText += delta
            emit({ requestId: req.requestId, type: 'delta', delta })
          }
        } catch {
          // Ignore partial JSON lines across chunks
        }
        return 'continue'
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          buffer += decoder.decode()
          if (buffer.trim() && processLine(buffer) !== 'continue') return
          break
        }
        buffer += decoder.decode(value, { stream: true })

        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const rawLine of lines) {
          if (processLine(rawLine) !== 'continue') return
        }
      }

      if (controller.signal.aborted) return
      if (req.usageRequested && !receivedFinish && !fullText.trim()) {
        emit({ requestId: req.requestId, type: 'error', error: '回答在完成前中断，请重试。' })
        return
      }
      emit({ requestId: req.requestId, type: 'done', fullText, sources, usage })
    } catch (err) {
      if (controller.signal.aborted) {
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      emit({
        requestId: req.requestId,
        type: 'error',
        error: `网络连接失败：${message}（请检查网络、代理或 Base URL 是否可达）`
      })
    } finally {
      this.activeRequests.delete(req.requestId)
    }
  }

  async testConnection(override?: AppSettingsUpdate): Promise<TestConnectionResult> {
    const saved = this.settingsStore.getRuntimeConfig(override?.providerId)
    const baseUrl = (override?.baseUrl ?? saved.baseUrl).trim()
    const model = (override?.model ?? saved.model).trim()
    const apiKey = override?.clearApiKey
      ? ''
      : override?.apiKey && override.apiKey.trim() !== ''
        ? override.apiKey.trim()
        : saved.apiKey

    if (!apiKey && !isLocalEndpoint(baseUrl)) {
      return { ok: false, message: '请先填写 API Key 再测试连接。' }
    }

    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`

      const post = (withMaxTokens: boolean): Promise<Response> => systemFetch(buildCompletionsUrl(baseUrl), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          ...(withMaxTokens ? { max_tokens: 5 } : {}),
          stream: false
        }),
        signal: controller.signal
      })
      let resp = await post(!isReasoningModel(model))
      let body = resp.ok ? '' : await resp.text().catch(() => '')
      if (!resp.ok && isUnsupportedSamplingParamError(resp.status, body)) {
        resp = await post(false)
        body = resp.ok ? '' : await resp.text().catch(() => '')
      }

      const latencyMs = Date.now() - started
      if (!resp.ok) {
        return {
          ok: false,
          latencyMs,
          message: formatHttpError(resp.status, body, false)
        }
      }

      return {
        ok: true,
        latencyMs,
        model,
        message: `连接成功（${model}，延迟 ${latencyMs}ms）`
      }
    } catch (err) {
      return {
        ok: false,
        message: `连接失败：${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async fetchModels(override?: AppSettingsUpdate): Promise<FetchModelsResult> {
    const saved = this.settingsStore.getRuntimeConfig(override?.providerId)
    const baseUrl = (override?.baseUrl ?? saved.baseUrl).trim()
    const apiKey = override?.clearApiKey
      ? ''
      : override?.apiKey && override.apiKey.trim() !== ''
        ? override.apiKey.trim()
        : saved.apiKey

    if (!baseUrl) {
      return { ok: false, models: [], message: '请先填写 Base URL 再获取模型列表。' }
    }
    if (!apiKey && !isLocalEndpoint(baseUrl)) {
      return { ok: false, models: [], message: '请先填写 API Key 再获取模型列表。' }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)

    try {
      const headers: Record<string, string> = {}
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`

      const resp = await systemFetch(buildModelsUrl(baseUrl), {
        method: 'GET',
        headers,
        signal: controller.signal
      })

      if (!resp.ok) {
        if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
          return {
            ok: false,
            models: [],
            message: '当前服务商不支持 /models 接口，请手动输入模型名称。'
          }
        }
        const body = await resp.text().catch(() => '')
        return { ok: false, models: [], message: formatHttpError(resp.status, body, false) }
      }

      const payload = (await resp.json().catch(() => null)) as {
        data?: Array<{ id?: unknown }>
        models?: Array<string | { id?: unknown; name?: unknown }>
      } | null

      const collected = new Set<string>()
      if (Array.isArray(payload?.data)) {
        for (const item of payload.data) {
          if (typeof item?.id === 'string' && item.id.trim()) collected.add(item.id.trim())
        }
      } else if (Array.isArray(payload?.models)) {
        for (const item of payload.models) {
          if (typeof item === 'string' && item.trim()) {
            collected.add(item.trim())
          } else if (item && typeof item === 'object') {
            const rawId = typeof item.id === 'string' ? item.id : typeof item.name === 'string' ? item.name : ''
            if (rawId.trim()) collected.add(rawId.trim().replace(/^models\//, ''))
          }
        }
      }

      const models = Array.from(collected).sort((a, b) => a.localeCompare(b))
      if (models.length === 0) {
        return {
          ok: false,
          models: [],
          message: '接口返回了空的模型列表，请手动输入模型名称。'
        }
      }

      return { ok: true, models, message: `已获取 ${models.length} 个模型` }
    } catch (err) {
      return {
        ok: false,
        models: [],
        message: `获取失败：${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
