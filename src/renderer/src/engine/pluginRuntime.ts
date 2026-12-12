import type {
  AppPlatform,
  DocChunk,
  DocumentAnchor,
  DocumentRecord,
  HighlightColor,
  InstalledPluginRecord,
  NoteMarkStyle,
  NoteRecord,
  PluginAiCompleteResponse,
  PluginAiRequestOptions,
  PluginAiStreamEvent,
  PluginHttpFetchInit,
  PluginManifest,
  PluginPermission
} from '../../../shared/types'
import type { MarkdownRenderHooks } from './docParser'

export const PLUGIN_SDK_VERSION = '2.0'

export interface PopoverPluginActionInput {
  kind: 'text' | 'capture'
  quote: string
  docId: string
  docTitle: string
  surroundingText: string
  pageNumber?: number
  imageDataUrl?: string
}

export interface PopoverPluginActionResult {
  title?: string
  markdown?: string
}

export interface RegisteredPopoverAction {
  pluginId: string
  id: string
  label: string
  badge?: string
  when?: (input: PopoverPluginActionInput) => boolean
  onTrigger: (
    input: PopoverPluginActionInput
  ) => Promise<PopoverPluginActionResult | string | void> | PopoverPluginActionResult | string | void
}

export interface PluginPanelHostApi {
  getActiveDoc: () => DocumentRecord | null
  getNotes: () => NoteRecord[]
  showToast: (msg: string) => void
}

export interface RegisteredPluginPanel {
  pluginId: string
  pluginName: string
  id: string
  title: string
  placement: 'right-drawer' | 'settings'
  render: (container: HTMLElement, host: PluginPanelHostApi) => void | (() => void)
}

export interface RegisteredNoteExporter {
  pluginId: string
  id: string
  label: string
  extension: string
  format: (ctx: { doc: DocumentRecord; notes: NoteRecord[] }) => Promise<string> | string
}

export interface RegisteredPluginCommand {
  pluginId: string
  id: string
  title: string
  run: (host: PluginPanelHostApi) => Promise<void> | void
}

export interface PluginReaderState {
  docId: string | null
  title: string
  format: DocumentRecord['format'] | null
  currentPage: number
  totalPages: number
}

export interface PluginCreateNoteInput {
  docId?: string
  anchor?: DocumentAnchor | null
  quoteText?: string | null
  imagePath?: string | null
  highlightColor?: HighlightColor
  markStyle?: NoteMarkStyle
  contentMd: string
}

export interface PluginUpdateNotePatch {
  contentMd?: string
  highlightColor?: HighlightColor
  markStyle?: NoteMarkStyle
}

export interface PluginEventMap {
  'document:open': { doc: DocumentRecord }
  'document:close': { docId: string }
  'selection:change': PopoverPluginActionInput | null
  'note:create': { note: NoteRecord }
  'note:update': { note: NoteRecord }
  'note:delete': { noteId: string; docId: string | null }
  'page:change': { docId: string; page: number; totalPages: number }
}

export type PluginEventName = keyof PluginEventMap

export interface PluginAiStreamCallbacks {
  onDelta?: (delta: string, accumulated: string) => void
  onDone?: (fullText: string) => void
  onError?: (error: string) => void
}

export interface PluginAiStreamHandle {
  requestId: string
  abort: () => void
  promise: Promise<PluginAiCompleteResponse>
}

export interface PluginHostBridge {
  getActiveDoc: () => DocumentRecord | null
  getNotes: () => NoteRecord[]
  getReaderState?: () => PluginReaderState
  openDocument?: (docId: string) => Promise<boolean>
  jumpToPage?: (page: number) => void
  jumpToNote?: (noteId: string) => boolean
  scrollToText?: (query: string) => boolean
  onNotesMutated?: (docId: string) => Promise<void> | void
}

export interface LoadedPluginSnapshot {
  safeMode: boolean
  installed: InstalledPluginRecord[]
  errors: Record<string, string>
  popoverActions: RegisteredPopoverAction[]
  drawerPanels: RegisteredPluginPanel[]
  settingsPanels: RegisteredPluginPanel[]
  noteExporters: RegisteredNoteExporter[]
  commands: RegisteredPluginCommand[]
  markdownHooks: MarkdownRenderHooks
}

interface PluginInstanceHandle {
  pluginId: string
  onunload?: () => void
  styleEl?: HTMLStyleElement | null
  disposers: Array<() => void>
}

function escapePluginHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function normalizePluginPlatform(raw?: AppPlatform): 'windows' | 'macos' | 'linux' | 'android' {
  if (raw === 'win32') return 'windows'
  if (raw === 'darwin') return 'macos'
  if (raw === 'android') return 'android'
  return 'linux'
}

const EMPTY_MARKDOWN_HOOKS: MarkdownRenderHooks = Object.freeze({})

const DEFAULT_HOST_BRIDGE: PluginHostBridge = {
  getActiveDoc: () => null,
  getNotes: () => []
}

export class PluginRuntimeManager {
  private handles: PluginInstanceHandle[] = []
  private reloadSeq = 0
  private hostBridge: PluginHostBridge = DEFAULT_HOST_BRIDGE
  private eventListeners = new Map<PluginEventName, Set<(payload: unknown) => void>>()
  private snapshot: LoadedPluginSnapshot = {
    safeMode: false,
    installed: [],
    errors: {},
    popoverActions: [],
    drawerPanels: [],
    settingsPanels: [],
    noteExporters: [],
    commands: [],
    markdownHooks: EMPTY_MARKDOWN_HOOKS
  }

  getSnapshot(): LoadedPluginSnapshot {
    return this.snapshot
  }

  setHostBridge(bridge: PluginHostBridge): void {
    this.hostBridge = bridge
  }

  emitEvent<K extends PluginEventName>(event: K, payload: PluginEventMap[K]): void {
    const bucket = this.eventListeners.get(event)
    if (!bucket || bucket.size === 0) return
    for (const listener of Array.from(bucket)) {
      try {
        listener(payload)
      } catch {
        // isolate buggy plugin event listeners
      }
    }
  }

  private subscribeEvent<K extends PluginEventName>(
    event: K,
    listener: (payload: PluginEventMap[K]) => void
  ): () => void {
    let bucket = this.eventListeners.get(event)
    if (!bucket) {
      bucket = new Set()
      this.eventListeners.set(event, bucket)
    }
    const wrapped = listener as (payload: unknown) => void
    bucket.add(wrapped)
    return () => {
      bucket?.delete(wrapped)
    }
  }

  unloadAll(): void {
    this.reloadSeq += 1
    this.disposeHandles(this.handles)
    this.handles = []
  }

  private disposeHandles(list: PluginInstanceHandle[]): void {
    for (const h of list) {
      for (const dispose of h.disposers) {
        try {
          dispose()
        } catch {
          // ignore cleanup errors
        }
      }
      try {
        h.onunload?.()
      } catch {
        // ignore plugin unload errors
      }
      if (h.styleEl && h.styleEl.parentNode) {
        h.styleEl.parentNode.removeChild(h.styleEl)
      }
    }
  }

  async reload(params: {
    safeMode: boolean
    showToast: (msg: string) => void
  }): Promise<LoadedPluginSnapshot> {
    this.unloadAll()
    const seq = ++this.reloadSeq
    const nextHandles: PluginInstanceHandle[] = []

    const installed = await window.api.listPlugins().catch(() => [])
    if (seq !== this.reloadSeq) return this.snapshot
    const errors: Record<string, string> = {}
    const popoverActions: RegisteredPopoverAction[] = []
    const drawerPanels: RegisteredPluginPanel[] = []
    const settingsPanels: RegisteredPluginPanel[] = []
    const noteExporters: RegisteredNoteExporter[] = []
    const commands: RegisteredPluginCommand[] = []
    const preprocessors: Array<(markdown: string) => string> = []
    const codeBlockRenderers: Array<
      (input: { lang: string; code: string }) => string | null | undefined
    > = []
    const htmlPostprocessors: Array<(html: string) => string> = []

    if (!params.safeMode) {
      for (const rec of installed) {
        if (!rec.enabled) continue
        const manifest = rec.manifest
        let styleEl: HTMLStyleElement | null = null
        const disposers: Array<() => void> = []
        try {
          const bundle = await window.api.readPluginBundle(manifest.id)
          if (seq !== this.reloadSeq) {
            this.disposeHandles(nextHandles)
            return this.snapshot
          }
          if (!bundle) {
            errors[manifest.id] = '未能读取插件入口脚本或清单文件'
            continue
          }

          const hasPerm = (perm: PluginPermission): boolean =>
            manifest.permissions.includes(perm)
          const requirePerm = (perm: PluginPermission): void => {
            if (!hasPerm(perm)) {
              throw new Error(`插件「${manifest.name}」未声明权限 "${perm}"`)
            }
          }

          if (bundle.stylesCss && hasPerm('ui:styles') && typeof document !== 'undefined') {
            styleEl = document.createElement('style')
            styleEl.setAttribute('data-moonbeam-plugin-style', manifest.id)
            styleEl.textContent = bundle.stylesCss
            document.head.appendChild(styleEl)
          }

          const pPopover: RegisteredPopoverAction[] = []
          const pDrawer: RegisteredPluginPanel[] = []
          const pSettings: RegisteredPluginPanel[] = []
          const pExporters: RegisteredNoteExporter[] = []
          const pCommands: RegisteredPluginCommand[] = []
          const pPre: Array<(markdown: string) => string> = []
          const pCode: Array<(input: { lang: string; code: string }) => string | null | undefined> = []
          const pPost: Array<(html: string) => string> = []

          const mod: { exports: Record<string, unknown> | ((...args: unknown[]) => unknown) } = {
            exports: {}
          }
          const loader = new Function('module', 'exports', bundle.mainCode)
          loader(mod, mod.exports)
          const entry =
            (mod.exports as { default?: unknown }).default ?? mod.exports

          const ctx = {
            sdkVersion: PLUGIN_SDK_VERSION,
            platform: normalizePluginPlatform(window.api?.platform),
            manifest: { ...manifest } as PluginManifest,
            utils: { escapeHtml: escapePluginHtml },
            ui: {
              showToast: (msg: string) => params.showToast(`[${manifest.name}] ${String(msg)}`)
            },
            storage: {
              get: () => window.api.getPluginConfig(manifest.id),
              set: (data: Record<string, unknown>) => window.api.savePluginConfig(manifest.id, data)
            },
            http: {
              fetch: (url: string, init?: PluginHttpFetchInit) => {
                requirePerm('network:fetch')
                return window.api.pluginHttpFetch(manifest.id, url, init)
              }
            },
            ai: {
              complete: (prompt: string, options?: PluginAiRequestOptions) => {
                requirePerm('ai:chat')
                if (options?.imageDataUrl?.trim()) {
                  requirePerm('ai:vision')
                }
                return window.api.pluginAiComplete(manifest.id, prompt, options)
              },
              stream: (
                prompt: string,
                optionsOrCallbacks?: PluginAiRequestOptions | PluginAiStreamCallbacks,
                maybeCallbacks?: PluginAiStreamCallbacks
              ): PluginAiStreamHandle => {
                requirePerm('ai:chat')
                const isFirstCallbacks =
                  optionsOrCallbacks &&
                  typeof optionsOrCallbacks === 'object' &&
                  ('onDelta' in optionsOrCallbacks ||
                    'onDone' in optionsOrCallbacks ||
                    'onError' in optionsOrCallbacks) &&
                  !maybeCallbacks
                const options = (isFirstCallbacks ? undefined : optionsOrCallbacks) as
                  | PluginAiRequestOptions
                  | undefined
                const callbacks = (isFirstCallbacks ? optionsOrCallbacks : maybeCallbacks) as
                  | PluginAiStreamCallbacks
                  | undefined

                if (options?.imageDataUrl?.trim()) {
                  requirePerm('ai:vision')
                }

                const requestId = `plugin-stream-${manifest.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
                let settled = false
                let accumulated = ''
                let unsub: (() => void) | null = null

                const cleanupStream = (): void => {
                  if (unsub) {
                    unsub()
                    unsub = null
                  }
                }

                const abort = (): void => {
                  if (settled) return
                  settled = true
                  cleanupStream()
                  void window.api.abortPluginAiStream?.(requestId)
                }

                disposers.push(abort)

                const promise = new Promise<PluginAiCompleteResponse>((resolve) => {
                  if (!window.api.startPluginAiStream || !window.api.onPluginAiStreamEvent) {
                    void window.api
                      .pluginAiComplete(manifest.id, prompt, options)
                      .then((res) => {
                        if (settled) return
                        settled = true
                        if (res.ok && res.text) {
                          callbacks?.onDelta?.(res.text, res.text)
                          callbacks?.onDone?.(res.text)
                        } else if (!res.ok) {
                          callbacks?.onError?.(res.error ?? '模型调用失败')
                        }
                        resolve(res)
                      })
                    return
                  }

                  unsub = window.api.onPluginAiStreamEvent((ev: PluginAiStreamEvent) => {
                    if (ev.requestId !== requestId || settled) return
                    if (ev.type === 'delta') {
                      accumulated += ev.delta
                      try {
                        callbacks?.onDelta?.(ev.delta, accumulated)
                      } catch {
                        // isolate callback errors
                      }
                    } else if (ev.type === 'done') {
                      settled = true
                      cleanupStream()
                      const finalText = ev.fullText || accumulated
                      try {
                        callbacks?.onDone?.(finalText)
                      } catch {
                        // isolate callback errors
                      }
                      resolve({ ok: true, text: finalText })
                    } else if (ev.type === 'error') {
                      settled = true
                      cleanupStream()
                      try {
                        callbacks?.onError?.(ev.error)
                      } catch {
                        // isolate callback errors
                      }
                      resolve({ ok: false, error: ev.error })
                    }
                  })

                  void window.api
                    .startPluginAiStream(manifest.id, requestId, prompt, options)
                    .then((started) => {
                      if (!started.ok && !settled) {
                        settled = true
                        cleanupStream()
                        const err = started.error ?? '无法启动 AI 流式请求'
                        try {
                          callbacks?.onError?.(err)
                        } catch {
                          // ignore
                        }
                        resolve({ ok: false, error: err })
                      }
                    })
                    .catch((err) => {
                      if (settled) return
                      settled = true
                      cleanupStream()
                      const msg = err instanceof Error ? err.message : String(err)
                      try {
                        callbacks?.onError?.(msg)
                      } catch {
                        // ignore
                      }
                      resolve({ ok: false, error: msg })
                    })
                })

                return { requestId, abort, promise }
              }
            },
            library: {
              listDocuments: async (): Promise<DocumentRecord[]> => {
                requirePerm('library:read')
                return await window.api.listDocuments()
              },
              getActiveDocument: (): DocumentRecord | null => {
                requirePerm('library:read')
                return this.hostBridge.getActiveDoc()
              },
              getDocumentChunks: async (docId: string): Promise<DocChunk[]> => {
                requirePerm('library:read')
                return await window.api.getDocChunks(docId)
              },
              getDocumentText: async (docId: string, maxChars = 200_000): Promise<string> => {
                requirePerm('library:read')
                const chunks = await window.api.getDocChunks(docId)
                const limit = Math.max(1000, Math.min(500_000, Math.round(maxChars)))
                let out = ''
                for (const c of chunks) {
                  if (out.length >= limit) break
                  if (out.length > 0) out += '\n\n'
                  out += c.content
                }
                return out.slice(0, limit)
              },
              searchChunks: async (
                docId: string,
                query: string,
                limit = 10
              ): Promise<DocChunk[]> => {
                requirePerm('library:read')
                return await window.api.searchDocChunks(docId, query, Math.max(1, Math.min(50, Math.round(limit))))
              }
            },
            notes: {
              list: async (docId?: string): Promise<NoteRecord[]> => {
                requirePerm('library:read')
                const targetId = docId ?? this.hostBridge.getActiveDoc()?.id
                if (!targetId) return []
                if (!docId && this.hostBridge.getActiveDoc()?.id === targetId) {
                  return [...this.hostBridge.getNotes()]
                }
                return await window.api.listNotes(targetId)
              },
              create: async (input: PluginCreateNoteInput): Promise<NoteRecord> => {
                requirePerm('notes:write')
                const targetDocId = input.docId ?? this.hostBridge.getActiveDoc()?.id
                if (!targetDocId) {
                  throw new Error('未指定 docId 且当前无打开的文档')
                }
                const created = await window.api.createNote({
                  docId: targetDocId,
                  anchor: input.anchor ?? null,
                  quoteText: input.quoteText ?? null,
                  imagePath: input.imagePath ?? null,
                  highlightColor: input.highlightColor ?? 'amber',
                  markStyle: input.markStyle ?? 'highlight',
                  contentMd: String(input.contentMd ?? '')
                })
                await this.hostBridge.onNotesMutated?.(targetDocId)
                this.emitEvent('note:create', { note: created })
                return created
              },
              update: async (noteId: string, patch: PluginUpdateNotePatch): Promise<NoteRecord> => {
                requirePerm('notes:write')
                const updated = await window.api.updateNote({
                  id: noteId,
                  ...patch
                })
                await this.hostBridge.onNotesMutated?.(updated.docId)
                this.emitEvent('note:update', { note: updated })
                return updated
              },
              delete: async (noteId: string): Promise<void> => {
                requirePerm('notes:write')
                const activeDocId = this.hostBridge.getActiveDoc()?.id ?? null
                await window.api.deleteNote(noteId)
                if (activeDocId) {
                  await this.hostBridge.onNotesMutated?.(activeDocId)
                }
                this.emitEvent('note:delete', { noteId, docId: activeDocId })
              }
            },
            reader: {
              getState: (): PluginReaderState => {
                requirePerm('reader:control')
                if (this.hostBridge.getReaderState) {
                  return this.hostBridge.getReaderState()
                }
                const doc = this.hostBridge.getActiveDoc()
                return {
                  docId: doc?.id ?? null,
                  title: doc?.title ?? '',
                  format: doc?.format ?? null,
                  currentPage: doc?.lastPdfPage ?? 1,
                  totalPages: 0
                }
              },
              openDocument: async (docId: string): Promise<boolean> => {
                requirePerm('reader:control')
                if (!this.hostBridge.openDocument) return false
                return await this.hostBridge.openDocument(docId)
              },
              jumpToPage: (page: number): void => {
                requirePerm('reader:control')
                if (!Number.isFinite(page) || page < 1) return
                this.hostBridge.jumpToPage?.(Math.round(page))
              },
              jumpToNote: (noteId: string): boolean => {
                requirePerm('reader:control')
                return this.hostBridge.jumpToNote?.(noteId) ?? false
              },
              scrollToText: (query: string): boolean => {
                requirePerm('reader:control')
                const q = query.trim()
                if (!q) return false
                return this.hostBridge.scrollToText?.(q) ?? false
              }
            },
            events: {
              on: <K extends PluginEventName>(
                event: K,
                listener: (payload: PluginEventMap[K]) => void
              ): (() => void) => {
                requirePerm('reader:control')
                const unsub = this.subscribeEvent(event, listener)
                disposers.push(unsub)
                return unsub
              }
            },
            registerPopoverAction: (def: {
              id: string
              label: string
              badge?: string
              when?: (input: PopoverPluginActionInput) => boolean
              onTrigger: RegisteredPopoverAction['onTrigger']
            }) => {
              requirePerm('ui:popover')
              pPopover.push({
                pluginId: manifest.id,
                id: `${manifest.id}:${def.id}`,
                label: def.label,
                badge: def.badge,
                when: def.when,
                onTrigger: def.onTrigger
              })
            },
            registerPanel: (def: {
              id: string
              title: string
              placement?: 'right-drawer' | 'settings'
              render: RegisteredPluginPanel['render']
            }) => {
              requirePerm('ui:panel')
              const panel: RegisteredPluginPanel = {
                pluginId: manifest.id,
                pluginName: manifest.name,
                id: `${manifest.id}:${def.id}`,
                title: def.title,
                placement: def.placement === 'settings' ? 'settings' : 'right-drawer',
                render: def.render
              }
              if (panel.placement === 'settings') pSettings.push(panel)
              else pDrawer.push(panel)
            },
            registerMarkdownPreprocessor: (fn: (markdown: string) => string) => {
              requirePerm('markdown:transform')
              pPre.push(fn)
            },
            registerCodeBlockRenderer: (def: {
              lang: string
              render: (code: string) => string | null | undefined
            }) => {
              requirePerm('markdown:transform')
              const targetLang = def.lang.trim().toLowerCase()
              pCode.push(({ lang, code }) =>
                lang === targetLang ? def.render(code) : null
              )
            },
            registerHtmlPostprocessor: (fn: (html: string) => string) => {
              requirePerm('markdown:transform')
              pPost.push(fn)
            },
            registerNoteExporter: (def: {
              id: string
              label: string
              extension: string
              format: RegisteredNoteExporter['format']
            }) => {
              requirePerm('notes:export')
              pExporters.push({
                pluginId: manifest.id,
                id: `${manifest.id}:${def.id}`,
                label: def.label,
                extension: def.extension || 'txt',
                format: def.format
              })
            },
            registerCommand: (def: {
              id: string
              title: string
              run: RegisteredPluginCommand['run']
            }) => {
              requirePerm('ui:commands')
              pCommands.push({
                pluginId: manifest.id,
                id: `${manifest.id}:${def.id}`,
                title: def.title,
                run: def.run
              })
            }
          }

          let onunload: (() => void) | undefined
          if (typeof entry === 'function') {
            const ret = await (entry as (c: typeof ctx) => unknown)(ctx)
            if (typeof ret === 'function') onunload = ret as () => void
          } else if (entry && typeof entry === 'object') {
            const obj = entry as {
              onload?: (c: typeof ctx) => unknown
              activate?: (c: typeof ctx) => unknown
              onunload?: () => void
            }
            const hook = obj.onload ?? obj.activate
            if (typeof hook !== 'function') {
              throw new Error('插件入口必须导出 onload(ctx) 方法或函数')
            }
            await hook(ctx)
            if (typeof obj.onunload === 'function') onunload = () => obj.onunload?.()
          } else {
            throw new Error('无效的插件入口导出对象')
          }

          if (seq !== this.reloadSeq) {
            this.disposeHandles([
              ...nextHandles,
              { pluginId: manifest.id, onunload, styleEl, disposers }
            ])
            return this.snapshot
          }

          popoverActions.push(...pPopover)
          drawerPanels.push(...pDrawer)
          settingsPanels.push(...pSettings)
          noteExporters.push(...pExporters)
          commands.push(...pCommands)
          preprocessors.push(...pPre)
          codeBlockRenderers.push(...pCode)
          htmlPostprocessors.push(...pPost)
          nextHandles.push({ pluginId: manifest.id, onunload, styleEl, disposers })
        } catch (err) {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {
              // ignore cleanup errors
            }
          }
          if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl)
          errors[manifest.id] = err instanceof Error ? err.message : String(err)
        }
      }
    }

    if (seq !== this.reloadSeq) {
      this.disposeHandles(nextHandles)
      return this.snapshot
    }
    this.handles = nextHandles
    this.snapshot = {
      safeMode: params.safeMode,
      installed,
      errors,
      popoverActions,
      drawerPanels,
      settingsPanels,
      noteExporters,
      commands,
      markdownHooks:
        preprocessors.length === 0 &&
        codeBlockRenderers.length === 0 &&
        htmlPostprocessors.length === 0
          ? EMPTY_MARKDOWN_HOOKS
          : {
              preprocessors,
              codeBlockRenderers,
              htmlPostprocessors
            }
    }
    return this.snapshot
  }
}
