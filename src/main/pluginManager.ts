import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import {
  validatePluginManifest,
  type InstalledPluginRecord,
  type MarketplacePluginEntry,
  type PluginBundle,
  type PluginPermission
} from '../shared/plugins'
import type { PluginAiCompleteResponse, PluginHttpFetchResponse } from '../shared/types'
import type { LlmGateway } from './llm'
import type { SettingsStore } from './settings'

interface PluginRegistryMeta {
  enabled: boolean
  installSource: 'local' | 'marketplace' | 'builtin'
  installedAt: number
  updatedAt: number
  dirName: string
}

const MAX_PLUGIN_ASSET_BYTES = 512 * 1024
const MAX_PROXY_RESPONSE_BYTES = 1024 * 1024

export const BUILTIN_FALLBACK_MARKETPLACE: MarketplacePluginEntry[] = [
  {
    id: 'moonbeam-reading-companion',
    name: '月光伴读增强示例',
    version: '1.0.0',
    description:
      '官方示例插件：展示划词浮窗词汇卡片、:::tip 自定义语法预处理、:::flashcard 代码块渲染、右栏阅读统计面板与 JSON/Anki 笔记导出扩展。',
    author: 'MoonBeam Team',
    minAppVersion: '1.0.4',
    isDesktopOnly: false,
    permissions: [
      'ui:popover',
      'ui:panel',
      'ui:styles',
      'ui:commands',
      'markdown:transform',
      'notes:export',
      'ai:chat'
    ],
    homepage: 'https://github.com/yelle233/MoonBeam/tree/main/examples/reading-companion-plugin',
    bundledExampleId: 'reading-companion-plugin',
    tags: ['官方示例', 'SDK v1', '全扩展点']
  }
]

function isInsideDir(targetPath: string, baseDir: string): boolean {
  const base = path.resolve(baseDir)
  const target = path.resolve(targetPath)
  const rel = path.relative(base, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function resolveExamplePluginDir(exampleId: string): string | null {
  const candidates = [
    path.join(process.resourcesPath || '', 'examples', exampleId),
    path.join(__dirname, '../../examples', exampleId),
    path.join(app.getAppPath(), 'examples', exampleId),
    path.resolve(process.cwd(), 'examples', exampleId)
  ]
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'manifest.json'))) {
      return dir
    }
  }
  return null
}

export class PluginManager {
  private readonly pluginsDir: string
  private readonly settingsStore: SettingsStore
  private readonly llm: LlmGateway
  private readonly registryPath: string
  private readonly configDir: string

  constructor(pluginsDir: string, settingsStore: SettingsStore, llm: LlmGateway) {
    this.pluginsDir = path.resolve(pluginsDir)
    this.settingsStore = settingsStore
    this.llm = llm
    this.registryPath = path.join(this.pluginsDir, 'installed.json')
    this.configDir = path.join(this.pluginsDir, 'configs')
    fs.mkdirSync(this.pluginsDir, { recursive: true })
    fs.mkdirSync(this.configDir, { recursive: true })
  }

  private readMetaMap(): Record<string, PluginRegistryMeta> {
    if (!fs.existsSync(this.registryPath)) return {}
    try {
      const parsed = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'))
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, PluginRegistryMeta>) : {}
    } catch {
      return {}
    }
  }

  private writeMetaMap(meta: Record<string, PluginRegistryMeta>): void {
    fs.writeFileSync(this.registryPath, JSON.stringify(meta, null, 2), 'utf8')
  }

  listInstalled(): InstalledPluginRecord[] {
    const metaMap = this.readMetaMap()
    const records: InstalledPluginRecord[] = []
    if (!fs.existsSync(this.pluginsDir)) return records

    for (const entry of fs.readdirSync(this.pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'configs' || entry.name.startsWith('.')) continue
      const pluginRoot = path.join(this.pluginsDir, entry.name)
      const manifestPath = path.join(pluginRoot, 'manifest.json')
      if (!fs.existsSync(manifestPath)) continue

      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
        const validated = validatePluginManifest(raw)
        if (!validated.ok) continue
        const meta = metaMap[validated.manifest.id]
        records.push({
          manifest: validated.manifest,
          enabled: meta ? meta.enabled : true,
          installSource: meta?.installSource ?? 'local',
          installedAt: meta?.installedAt ?? Date.now(),
          updatedAt: meta?.updatedAt ?? Date.now(),
          dirName: entry.name
        })
      } catch {
        // ignore broken plugin folder
      }
    }

    records.sort((a, b) => b.updatedAt - a.updatedAt)
    return records
  }

  readBundle(pluginId: string): PluginBundle | null {
    const rec = this.listInstalled().find((p) => p.manifest.id === pluginId)
    if (!rec) return null
    const pluginRoot = path.join(this.pluginsDir, rec.dirName)
    const mainRel = rec.manifest.main || 'main.js'
    const mainPath = path.resolve(pluginRoot, mainRel)
    if (!isInsideDir(mainPath, pluginRoot) || !fs.existsSync(mainPath)) return null

    const mainCode = fs.readFileSync(mainPath, 'utf8')
    let stylesCss = ''
    if (rec.manifest.styles) {
      const stylesPath = path.resolve(pluginRoot, rec.manifest.styles)
      if (isInsideDir(stylesPath, pluginRoot) && fs.existsSync(stylesPath)) {
        stylesCss = fs.readFileSync(stylesPath, 'utf8')
      }
    }
    return { manifest: rec.manifest, mainCode, stylesCss }
  }

  installFromLocalDir(
    sourceDir: string,
    installSource: 'local' | 'marketplace' | 'builtin' = 'local'
  ): InstalledPluginRecord {
    const resolvedDir = path.resolve(sourceDir)
    const manifestPath = path.join(resolvedDir, 'manifest.json')
    if (!fs.existsSync(manifestPath)) {
      throw new Error('所选目录缺少 manifest.json')
    }
    const rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const validated = validatePluginManifest(rawManifest)
    if (!validated.ok) {
      throw new Error(validated.error)
    }

    const { manifest } = validated
    const mainRel = manifest.main || 'main.js'
    const srcMain = path.resolve(resolvedDir, mainRel)
    if (!isInsideDir(srcMain, resolvedDir) || !fs.existsSync(srcMain)) {
      throw new Error(`插件缺少入口文件 ${mainRel}`)
    }
    const mainStat = fs.statSync(srcMain)
    if (mainStat.size > MAX_PLUGIN_ASSET_BYTES) {
      throw new Error(`入口文件 ${mainRel} 超过 512KB 限制`)
    }

    const targetDir = path.join(this.pluginsDir, manifest.id)
    if (!isInsideDir(targetDir, this.pluginsDir)) {
      throw new Error('非法的插件安装目录')
    }
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

    const destMain = path.resolve(targetDir, mainRel)
    fs.mkdirSync(path.dirname(destMain), { recursive: true })
    fs.copyFileSync(srcMain, destMain)

    if (manifest.styles) {
      const srcStyles = path.resolve(resolvedDir, manifest.styles)
      if (isInsideDir(srcStyles, resolvedDir) && fs.existsSync(srcStyles)) {
        const destStyles = path.resolve(targetDir, manifest.styles)
        fs.mkdirSync(path.dirname(destStyles), { recursive: true })
        fs.copyFileSync(srcStyles, destStyles)
      }
    }

    const metaMap = this.readMetaMap()
    const now = Date.now()
    const prev = metaMap[manifest.id]
    metaMap[manifest.id] = {
      enabled: prev ? prev.enabled : true,
      installSource,
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      dirName: manifest.id
    }
    this.writeMetaMap(metaMap)

    const installed = this.listInstalled().find((p) => p.manifest.id === manifest.id)
    if (!installed) throw new Error('插件安装后未能读取 manifest')
    return installed
  }

  async installFromMarketplace(
    entry: MarketplacePluginEntry,
    fetchImpl: typeof fetch = fetch
  ): Promise<InstalledPluginRecord> {
    if (entry.bundledExampleId) {
      const exampleDir = resolveExamplePluginDir(entry.bundledExampleId)
      if (exampleDir) {
        return this.installFromLocalDir(exampleDir, 'builtin')
      }
    }

    if (!entry.manifestUrl || !entry.mainUrl) {
      throw new Error('该市场插件缺少有效的 manifestUrl 或 mainUrl 下载地址')
    }

    const fetchText = async (url: string): Promise<string> => {
      if (!/^https:\/\//i.test(url)) {
        throw new Error('插件市场仅允许通过 HTTPS 下载扩展文件')
      }
      const resp = await fetchImpl(url, { method: 'GET' })
      if (!resp.ok) throw new Error(`下载失败 (${resp.status})`)
      const text = await resp.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_PLUGIN_ASSET_BYTES) {
        throw new Error('插件资源超过 512KB 安全限制')
      }
      return text
    }

    const manifestRaw = JSON.parse(await fetchText(entry.manifestUrl))
    const validated = validatePluginManifest(manifestRaw)
    if (!validated.ok) throw new Error(validated.error)
    const mainCode = await fetchText(entry.mainUrl)
    const stylesCss = entry.stylesUrl ? await fetchText(entry.stylesUrl) : ''

    const targetDir = path.join(this.pluginsDir, validated.manifest.id)
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(
      path.join(targetDir, 'manifest.json'),
      JSON.stringify(validated.manifest, null, 2),
      'utf8'
    )
    const destMain = path.resolve(targetDir, validated.manifest.main || 'main.js')
    fs.mkdirSync(path.dirname(destMain), { recursive: true })
    fs.writeFileSync(destMain, mainCode, 'utf8')
    if (validated.manifest.styles && stylesCss) {
      const destStyles = path.resolve(targetDir, validated.manifest.styles)
      fs.mkdirSync(path.dirname(destStyles), { recursive: true })
      fs.writeFileSync(destStyles, stylesCss, 'utf8')
    }

    const metaMap = this.readMetaMap()
    const now = Date.now()
    const prev = metaMap[validated.manifest.id]
    metaMap[validated.manifest.id] = {
      enabled: true,
      installSource: 'marketplace',
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      dirName: validated.manifest.id
    }
    this.writeMetaMap(metaMap)

    const installed = this.listInstalled().find((p) => p.manifest.id === validated.manifest.id)
    if (!installed) throw new Error('插件安装后读取失败')
    return installed
  }

  setEnabled(pluginId: string, enabled: boolean): InstalledPluginRecord[] {
    const metaMap = this.readMetaMap()
    const existing = this.listInstalled().find((p) => p.manifest.id === pluginId)
    if (existing) {
      metaMap[pluginId] = {
        enabled,
        installSource: existing.installSource,
        installedAt: existing.installedAt,
        updatedAt: Date.now(),
        dirName: existing.dirName
      }
      this.writeMetaMap(metaMap)
    }
    return this.listInstalled()
  }

  uninstall(pluginId: string): InstalledPluginRecord[] {
    const existing = this.listInstalled().find((p) => p.manifest.id === pluginId)
    if (existing) {
      const targetDir = path.join(this.pluginsDir, existing.dirName)
      if (isInsideDir(targetDir, this.pluginsDir) && fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true })
      }
    }
    const metaMap = this.readMetaMap()
    delete metaMap[pluginId]
    this.writeMetaMap(metaMap)
    return this.listInstalled()
  }

  getConfig(pluginId: string): Record<string, unknown> {
    const safeId = pluginId.replace(/[^a-zA-Z0-9._-]/g, '_')
    const cfgPath = path.join(this.configDir, `${safeId}.json`)
    if (!isInsideDir(cfgPath, this.configDir) || !fs.existsSync(cfgPath)) return {}
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  saveConfig(pluginId: string, data: Record<string, unknown>): void {
    const safeId = pluginId.replace(/[^a-zA-Z0-9._-]/g, '_')
    const cfgPath = path.join(this.configDir, `${safeId}.json`)
    if (!isInsideDir(cfgPath, this.configDir)) return
    fs.writeFileSync(cfgPath, JSON.stringify(data ?? {}, null, 2), 'utf8')
  }

  async fetchMarketplaceIndex(
    fetchImpl: typeof fetch = fetch
  ): Promise<{ entries: MarketplacePluginEntry[]; fromFallback: boolean; error?: string }> {
    const url = this.settingsStore.getPublicSettings().pluginRegistryUrl
    if (!url || !/^https?:\/\//i.test(url)) {
      return { entries: BUILTIN_FALLBACK_MARKETPLACE, fromFallback: true }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      const resp = await fetchImpl(url, { method: 'GET', signal: controller.signal })
      if (!resp.ok) {
        return {
          entries: BUILTIN_FALLBACK_MARKETPLACE,
          fromFallback: true,
          error: `远程插件索引返回 (${resp.status})，已显示内置官方插件目录。`
        }
      }
      const data = (await resp.json().catch(() => null)) as
        | { plugins?: MarketplacePluginEntry[] }
        | MarketplacePluginEntry[]
        | null
      const rawList = Array.isArray(data)
        ? data
        : data && Array.isArray(data.plugins)
          ? data.plugins
          : []
      if (rawList.length === 0) {
        return { entries: BUILTIN_FALLBACK_MARKETPLACE, fromFallback: true }
      }
      return { entries: rawList, fromFallback: false }
    } catch (err) {
      return {
        entries: BUILTIN_FALLBACK_MARKETPLACE,
        fromFallback: true,
        error: `离线展示内置插件目录（${err instanceof Error ? err.message : String(err)}）`
      }
    } finally {
      clearTimeout(timer)
    }
  }

  private assertPluginPermission(
    pluginId: string,
    permission: PluginPermission
  ): { ok: true } | { ok: false; error: string } {
    if (this.settingsStore.getPublicSettings().pluginSafeMode) {
      return { ok: false, error: '当前处于插件安全模式，已禁止第三方扩展能力调用。' }
    }
    const plugin = this.listInstalled().find((p) => p.manifest.id === pluginId)
    if (!plugin || !plugin.enabled) {
      return { ok: false, error: '插件未安装或未启用。' }
    }
    if (!plugin.manifest.permissions.includes(permission)) {
      return { ok: false, error: `插件未在 manifest.json 中声明权限「${permission}」。` }
    }
    return { ok: true }
  }

  async proxyFetch(
    pluginId: string,
    rawUrl: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
    fetchImpl: typeof fetch = fetch
  ): Promise<PluginHttpFetchResponse> {
    const check = this.assertPluginPermission(pluginId, 'network:fetch')
    if (!check.ok) return { ok: false, status: 403, body: '', error: check.error }

    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return { ok: false, status: 400, body: '', error: '非法的请求 URL' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, status: 400, body: '', error: '仅允许 http/https 协议请求' }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const resp = await fetchImpl(parsed.toString(), {
        method: init?.method || 'GET',
        headers: init?.headers,
        body: init?.body,
        signal: controller.signal
      })
      const text = (await resp.text()).slice(0, MAX_PROXY_RESPONSE_BYTES)
      return { ok: resp.ok, status: resp.status, body: text }
    } catch (err) {
      return {
        ok: false,
        status: 0,
        body: '',
        error: err instanceof Error ? err.message : String(err)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async proxyAiComplete(
    pluginId: string,
    prompt: string,
    options?: { systemPrompt?: string; useFastModel?: boolean }
  ): Promise<PluginAiCompleteResponse> {
    const check = this.assertPluginPermission(pluginId, 'ai:chat')
    if (!check.ok) return { ok: false, error: check.error }

    const cleanedPrompt = prompt.trim()
    if (!cleanedPrompt) return { ok: false, error: 'prompt 不能为空' }

    const messages: Array<{ role: 'system' | 'user'; content: string }> = []
    if (options?.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: options.systemPrompt.trim() })
    }
    messages.push({ role: 'user', content: cleanedPrompt })

    const requestId = `plugin-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return await new Promise<PluginAiCompleteResponse>((resolve) => {
      let settled = false
      let acc = ''
      void this.llm.streamChat(
        {
          requestId,
          messages,
          useFastModel: Boolean(options?.useFastModel ?? true)
        },
        (ev) => {
          if (settled) return
          if (ev.type === 'delta') {
            acc += ev.delta
          } else if (ev.type === 'done') {
            settled = true
            resolve({ ok: true, text: ev.fullText || acc })
          } else if (ev.type === 'error') {
            settled = true
            resolve({ ok: false, error: ev.error })
          }
        }
      )
    })
  }
}
