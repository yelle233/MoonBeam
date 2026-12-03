import { DEFAULT_APPEARANCE } from '../shared/appearance'
import { DEFAULT_PROMPTS } from '../shared/defaultPrompts'
import { BUILTIN_MODEL_PROVIDERS } from '../shared/modelProviders'
import type {
  AppSettings,
  BanduApi,
  DocumentRecord,
  LlmStreamEvent
} from '../shared/types'

interface AndroidNativeBridge {
  invoke: (callId: string, method: string, argsJson: string) => void
  syncSystemBars?: (isDark: boolean, bgColor: string) => void
  showNativeToast?: (message: string) => void
}

declare global {
  interface Window {
    __MOONBEAM_ANDROID__?: AndroidNativeBridge
    __onMoonbeamNativeResponse?: (callId: string, ok: boolean, payloadJson: string) => void
    __onMoonbeamNativeEvent?: (channel: string, payloadJson: string) => void
    __onMoonbeamInsets?: (topPx: number, bottomPx: number) => void
    __MOONBEAM_HANDLE_BACK__?: () => boolean
  }
}

type PendingCall = {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

const pendingCalls = new Map<string, PendingCall>()
let callSeq = 0

const llmListeners = new Set<(ev: LlmStreamEvent) => void>()
const openDocListeners = new Set<(doc: DocumentRecord) => void>()
const backHandlers: Array<() => boolean> = []

export function registerMobileBackHandler(handler: () => boolean): () => void {
  backHandlers.push(handler)
  return () => {
    const idx = backHandlers.lastIndexOf(handler)
    if (idx >= 0) backHandlers.splice(idx, 1)
  }
}

export function syncMobileSystemBars(isDark: boolean, bgColor: string): void {
  window.__MOONBEAM_ANDROID__?.syncSystemBars?.(isDark, bgColor)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', bgColor)
}

export interface MobileFontItem {
  name: string
  fileName: string
  url: string
  source: 'system' | 'custom'
}

export interface MobileFontInventory {
  fonts: MobileFontItem[]
  defaultSerifUrl: string | null
  defaultMonoUrl: string | null
}

export function listMobileFonts(): Promise<MobileFontInventory> {
  if (!isAndroidNativeEnv()) {
    return Promise.resolve({ fonts: [], defaultSerifUrl: null, defaultMonoUrl: null })
  }
  return invokeNative<MobileFontInventory>('font:list')
}

export function importMobileFont(): Promise<MobileFontItem | null> {
  if (!isAndroidNativeEnv()) return Promise.resolve(null)
  return invokeNative<MobileFontItem | null>('font:import')
}

export function isAndroidNativeEnv(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__MOONBEAM_ANDROID__)
}

export function resolveMobileAssetUrl(imagePath: string): string {
  if (!imagePath) return ''
  if (/^(?:https?:|data:|blob:)/i.test(imagePath)) return imagePath
  const cleaned = imagePath.replace(/^moonbeam-asset:\/\//i, '').replace(/^\/+/, '')
  if (isAndroidNativeEnv()) {
    return `https://appassets.androidplatform.net/moonbeam-asset/${cleaned}`
  }
  return `moonbeam-asset://${cleaned}`
}

function invokeNative<T>(method: string, args: unknown[] = []): Promise<T> {
  const bridge = window.__MOONBEAM_ANDROID__
  if (!bridge) {
    return Promise.reject(new Error(`Android native bridge unavailable for ${method}`))
  }
  const callId = `m-${++callSeq}-${Date.now()}`
  return new Promise<T>((resolve, reject) => {
    pendingCalls.set(callId, {
      resolve: resolve as (value: unknown) => void,
      reject
    })
    try {
      bridge.invoke(callId, method, JSON.stringify(args))
    } catch (err) {
      pendingCalls.delete(callId)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

function createDefaultBrowserSettings(): AppSettings {
  return {
    activeProviderId: 'openai',
    modelProviders: BUILTIN_MODEL_PROVIDERS.map((p) => ({
      ...p,
      hasApiKey: false,
      apiKeyPreview: '',
      builtin: true
    })),
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    fastModel: 'gpt-4o-mini',
    hasApiKey: false,
    apiKeyPreview: '',
    customModelPresets: [],
    theme: 'light',
    searchProvider: 'duckduckgo',
    hasSearchApiKey: false,
    searchApiKeyPreview: '',
    searxngUrl: 'http://localhost:8080',
    aiSearchBaseUrl: '',
    aiSearchModel: '',
    hasAiSearchApiKey: false,
    aiSearchApiKeyPreview: '',
    aiSearchExtraBody: '',
    ...DEFAULT_APPEARANCE,
    fontSize: 16.5,
    paperMarginX: 18,
    pdfFitWidth: true,
    customPrompts: { ...DEFAULT_PROMPTS },
    temperature: 0.35,
    maxTokens: null,
    closeBehavior: 'quit',
    pdfLayoutMode: 'scroll'
  }
}

export function installMobileApi(): void {
  window.__onMoonbeamNativeResponse = (callId, ok, payloadJson) => {
    const entry = pendingCalls.get(callId)
    if (!entry) return
    pendingCalls.delete(callId)
    try {
      const parsed = payloadJson ? JSON.parse(payloadJson) : undefined
      if (ok) {
        entry.resolve(parsed)
      } else {
        const msg =
          typeof parsed === 'string'
            ? parsed
            : typeof parsed?.message === 'string'
              ? parsed.message
              : '操作失败'
        entry.reject(new Error(msg))
      }
    } catch (err) {
      entry.reject(err instanceof Error ? err : new Error(String(err)))
    }
  }

  window.__onMoonbeamNativeEvent = (channel, payloadJson) => {
    try {
      const payload = payloadJson ? JSON.parse(payloadJson) : undefined
      if (channel === 'llm:stream-event' && payload) {
        for (const fn of llmListeners) fn(payload as LlmStreamEvent)
      } else if (channel === 'app:open-document' && payload) {
        for (const fn of openDocListeners) fn(payload as DocumentRecord)
      }
    } catch {
      // ignore malformed native event
    }
  }

  window.__onMoonbeamInsets = (topPx, bottomPx) => {
    const root = document.documentElement
    root.style.setProperty('--android-safe-top', `${Math.max(0, Math.round(topPx))}px`)
    root.style.setProperty('--android-safe-bottom', `${Math.max(0, Math.round(bottomPx))}px`)
  }

  window.__MOONBEAM_HANDLE_BACK__ = () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i]()) return true
    }
    return false
  }

  if (typeof window.api !== 'undefined') return

  const nativeAvailable = isAndroidNativeEnv()

  const api: BanduApi = {
    listDocuments: () =>
      nativeAvailable ? invokeNative('doc:list') : Promise.resolve([]),
    openFileDialog: () =>
      nativeAvailable
        ? invokeNative('doc:open-dialog')
        : Promise.resolve({ imported: [], skipped: [] }),
    importPaths: (paths) =>
      nativeAvailable
        ? invokeNative('doc:import-paths', [paths])
        : Promise.resolve({ imported: [], skipped: [] }),
    importSampleDocument: () =>
      invokeNative('doc:import-sample'),
    readDocumentBytes: async (docId) => {
      if (!nativeAvailable) return new Uint8Array()
      const resp = await fetch(
        `https://appassets.androidplatform.net/docfile/${encodeURIComponent(docId)}`
      )
      if (!resp.ok) {
        throw new Error(`无法读取本地文档 (${resp.status})`)
      }
      return new Uint8Array(await resp.arrayBuffer())
    },
    readDocumentCover: (docId, coverId) =>
      nativeAvailable
        ? invokeNative('doc:read-cover', [docId, coverId])
        : Promise.resolve(null),
    chooseDocumentCover: (docId) =>
      nativeAvailable
        ? invokeNative('doc:choose-cover', [docId])
        : Promise.resolve(null),
    resetDocumentCover: (docId) =>
      nativeAvailable ? invokeNative('doc:reset-cover', [docId]) : Promise.resolve(),
    setDocumentFavorite: (docId, isFavorite) =>
      nativeAvailable
        ? invokeNative('doc:set-favorite', [docId, isFavorite])
        : Promise.resolve(),
    markDocumentOpened: (docId) =>
      nativeAvailable
        ? invokeNative('doc:mark-opened', [docId])
        : Promise.resolve(Date.now()),
    recordReadingInterval: (docId, start, end) =>
      nativeAvailable
        ? invokeNative('reading:record-interval', [docId, start, end])
        : Promise.resolve(),
    listReadingDays: (month) =>
      nativeAvailable
        ? invokeNative('reading:list-days', [month])
        : Promise.resolve([]),
    getDocChunks: (docId) =>
      nativeAvailable
        ? invokeNative('doc:get-chunks', [docId])
        : Promise.resolve([]),
    saveDocChunks: (docId, chunks) =>
      nativeAvailable
        ? invokeNative('doc:save-chunks', [docId, chunks])
        : Promise.resolve(),
    searchDocChunks: (docId, query, limit) =>
      nativeAvailable
        ? invokeNative('doc:search-chunks', [docId, query, limit ?? 5])
        : Promise.resolve([]),
    updateScrollPos: (docId, scrollPos, pdfPage, readingPercent) =>
      nativeAvailable
        ? invokeNative('doc:update-scroll', [docId, scrollPos, pdfPage ?? null, readingPercent ?? null])
        : Promise.resolve(),
    updateOutline: (docId, outlineMd) =>
      nativeAvailable
        ? invokeNative('doc:update-outline', [docId, outlineMd])
        : Promise.resolve(),
    deleteDocument: (docId) =>
      nativeAvailable ? invokeNative('doc:delete', [docId]) : Promise.resolve(),

    saveCapture: (dataUrl) => invokeNative('capture:save', [dataUrl]),
    capturePageRegion: (rect) => invokeNative('capture:page-region', [rect]),

    listNotes: (docId) =>
      nativeAvailable ? invokeNative('note:list', [docId]) : Promise.resolve([]),
    createNote: (input) => invokeNative('note:create', [input]),
    updateNote: (input) => invokeNative('note:update', [input]),
    deleteNote: (noteId) => invokeNative('note:delete', [noteId]),
    exportNotes: (docId) => invokeNative('note:export', [docId]),

    listChatMessages: (docId) =>
      nativeAvailable ? invokeNative('chat:list', [docId]) : Promise.resolve([]),
    addChatMessage: (input) => invokeNative('chat:add', [input]),
    clearChatMessages: (docId) => invokeNative('chat:clear', [docId]),

    platform: 'android',
    getSettings: () =>
      nativeAvailable
        ? invokeNative('settings:get')
        : Promise.resolve(createDefaultBrowserSettings()),
    saveSettings: (patch) => invokeNative('settings:save', [patch]),
    testLlmConnection: (override) => invokeNative('settings:test-llm', [override ?? {}]),
    fetchLlmModels: (override) => invokeNative('settings:fetch-llm-models', [override ?? {}]),
    getDataDir: () =>
      nativeAvailable ? invokeNative('settings:get-data-dir') : Promise.resolve(''),
    openDataDir: () => Promise.resolve(),
    getAppVersion: () =>
      nativeAvailable ? invokeNative('app:get-version') : Promise.resolve('1.0.3'),
    openExternal: (url) =>
      nativeAvailable
        ? invokeNative('shell:open-external', [url])
        : Promise.resolve(),
    toggleFullscreen: () => Promise.resolve(false),
    minimizeWindow: () => Promise.resolve(),
    toggleMaximizeWindow: () => Promise.resolve(false),
    closeWindow: () => Promise.resolve(),
    isWindowMaximized: () => Promise.resolve(false),
    getPathForFile: () => '',

    startLlmStream: (req) => invokeNative('llm:stream-start', [req]),
    abortLlmStream: (requestId) => invokeNative('llm:stream-abort', [requestId]),
    onLlmEvent: (callback) => {
      llmListeners.add(callback)
      return () => {
        llmListeners.delete(callback)
      }
    },

    notifyRendererReady: () =>
      nativeAvailable ? invokeNative('app:renderer-ready') : Promise.resolve(),
    onOpenDocumentFromOS: (callback) => {
      openDocListeners.add(callback)
      return () => {
        openDocListeners.delete(callback)
      }
    },
    onFullscreenChanged: () => () => undefined,
    onMaximizeChanged: () => () => undefined,
    onTriggerImport: () => () => undefined,
    onOpenSettings: () => () => undefined
  }

  window.api = api
}
