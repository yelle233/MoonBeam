import type {
  DocumentRecord,
  InstalledPluginRecord,
  NoteRecord,
  PluginManifest,
  PluginPermission
} from '../../../shared/types'
import type { MarkdownRenderHooks } from './docParser'

export interface PopoverPluginActionInput {
  kind: 'text' | 'capture'
  quote: string
  docId: string
  docTitle: string
  surroundingText: string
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
}

function escapePluginHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const EMPTY_MARKDOWN_HOOKS: MarkdownRenderHooks = Object.freeze({})

export class PluginRuntimeManager {
  private handles: PluginInstanceHandle[] = []
  private reloadSeq = 0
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

  unloadAll(): void {
    this.reloadSeq += 1
    this.disposeHandles(this.handles)
    this.handles = []
  }

  private disposeHandles(list: PluginInstanceHandle[]): void {
    for (const h of list) {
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
              fetch: (
                url: string,
                init?: { method?: string; headers?: Record<string, string>; body?: string }
              ) => {
                requirePerm('network:fetch')
                return window.api.pluginHttpFetch(manifest.id, url, init)
              }
            },
            ai: {
              complete: (
                prompt: string,
                options?: { systemPrompt?: string; useFastModel?: boolean }
              ) => {
                requirePerm('ai:chat')
                return window.api.pluginAiComplete(manifest.id, prompt, options)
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
            this.disposeHandles([...nextHandles, { pluginId: manifest.id, onunload, styleEl }])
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
          nextHandles.push({ pluginId: manifest.id, onunload, styleEl })
        } catch (err) {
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
