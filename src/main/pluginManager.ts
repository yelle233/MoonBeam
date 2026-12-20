import fs from 'node:fs'
import { systemFetch } from './netFetch'
import path from 'node:path'
import zlib from 'node:zlib'
import { app } from 'electron'
import {
  comparePluginSemver,
  extractGithubRepoFromUrl,
  pluginCoverMime,
  resolvePluginHomepageUrl,
  validateComicSourceProfile,
  validatePluginManifest,
  validateSiteProfile,
  type ComicSourceProfile,
  type InstalledPluginRecord,
  type MarketplacePluginEntry,
  type PluginBundle,
  type PluginPermission,
  type PluginUpdateCheckItem,
  type PluginUpdateCheckResponse,
  type SiteProfile
} from '../shared/plugins'
import type { PluginComicSourceEntry } from '../shared/comics/types'
import type {
  PluginAiCompleteResponse,
  PluginAiRequestOptions,
  PluginAiStreamEvent,
  PluginHttpFetchInit,
  PluginHttpFetchResponse
} from '../shared/types'
import type { LlmGateway } from './llm'
import type { SettingsStore } from './settings'

interface PluginRegistryMeta {
  enabled: boolean
  installSource: 'local' | 'marketplace' | 'builtin' | 'github'
  installedAt: number
  updatedAt: number
  dirName: string
  repo?: string
  homepage?: string
  coverUrl?: string
}

type PluginInstallMetadata = Pick<PluginRegistryMeta, 'repo' | 'homepage' | 'coverUrl'>

const MAX_PLUGIN_ASSET_BYTES = 512 * 1024
const MAX_PLUGIN_ZIP_BYTES = 2 * 1024 * 1024
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024
const MAX_PROXY_RESPONSE_BYTES = 1024 * 1024
const MAX_PROXY_BINARY_BYTES = 4 * 1024 * 1024
const MAX_PLUGIN_IMAGE_DATA_URL_CHARS = 10 * 1024 * 1024
const DEFAULT_PROXY_TIMEOUT_MS = 15_000
const MAX_REMOTE_PROXY_TIMEOUT_MS = 30_000
const MAX_LOCAL_PROXY_TIMEOUT_MS = 120_000

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1'
}

export function resolvePluginProxyTimeoutMs(parsedUrl: URL, requestedTimeoutMs?: number): number {
  const maxMs = isLoopbackHostname(parsedUrl.hostname)
    ? MAX_LOCAL_PROXY_TIMEOUT_MS
    : MAX_REMOTE_PROXY_TIMEOUT_MS
  if (typeof requestedTimeoutMs !== 'number' || !Number.isFinite(requestedTimeoutMs)) {
    return DEFAULT_PROXY_TIMEOUT_MS
  }
  return Math.min(maxMs, Math.max(1_000, Math.round(requestedTimeoutMs)))
}

function publicPluginAssetUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        ['raw.githubusercontent.com', 'cdn.jsdelivr.net'].includes(url.hostname)) return url.href
  } catch {
    // Invalid or unavailable covers use the default artwork.
  }
}

function coverData(bytes: Buffer): string | null {
  if (bytes.length > MAX_PLUGIN_ASSET_BYTES || bytes.length < 12) return null
  const mime = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp'
    : null
  return mime ? `data:${mime};base64,${bytes.toString('base64')}` : null
}

function readCoverFile(root: string, relative: string | undefined): Buffer | null {
  if (!relative || !pluginCoverMime(relative)) return null
  try {
    const filename = fs.realpathSync(path.resolve(root, relative))
    if (!isInsideDir(filename, fs.realpathSync(root))) return null
    const stat = fs.statSync(filename)
    return stat.isFile() && stat.size <= MAX_PLUGIN_ASSET_BYTES ? fs.readFileSync(filename) : null
  } catch {
    return null
  }
}

async function downloadPluginAsset(url: string | undefined, fetchImpl = systemFetch, signal = AbortSignal.timeout(6_000)): Promise<Buffer | null> {
  if (!url) return null
  try {
    const response = await fetchImpl(url, { redirect: 'error', signal })
    if (!response.ok || !response.body) return null
    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_PLUGIN_ASSET_BYTES) {
        await reader.cancel()
        return null
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, size)
  } catch {
    return null
  }
}

function manifestCoverUrl(cover: string | undefined, manifestUrl: string): string | undefined {
  if (!cover) return undefined
  const relative = cover.split('/').map(encodeURIComponent).join('/')
  return publicPluginAssetUrl(new URL(relative, manifestUrl).href)
}

async function enrichMarketplaceEntries(entries: MarketplacePluginEntry[], fetchImpl: typeof fetch): Promise<MarketplacePluginEntry[]> {
  const signal = AbortSignal.timeout(3_000)
  const queue = entries.entries()
  const result = [...entries]
  const fill = async (): Promise<void> => {
    for (const [index, entry] of queue) {
      if (entry.categories && entry.platforms && entry.coverUrl) continue
      const manifestUrl = publicPluginAssetUrl(entry.manifestUrl)
      if (!manifestUrl || signal.aborted || entry.bundledExampleId) continue
      const bytes = await downloadPluginAsset(manifestUrl, fetchImpl, signal)
      if (!bytes) continue
      try {
        const parsed = validatePluginManifest(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')))
        if (!parsed.ok || parsed.manifest.id !== entry.id) continue
        const manifest = parsed.manifest
        result[index] = {
          ...entry,
          categories: entry.categories ?? manifest.categories,
          platforms: entry.platforms ?? manifest.platforms,
          coverUrl: publicPluginAssetUrl(entry.coverUrl) ?? manifestCoverUrl(manifest.cover, manifestUrl)
        }
      } catch {
        // A marketplace entry stays available when optional metadata cannot be loaded.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, entries.length) }, fill))
  return result
}

function saveCover(root: string, relative: string | undefined, bytes: Buffer | null | undefined): void {
  if (!relative || !bytes || !coverData(bytes)) return
  const target = path.resolve(root, relative)
  if (!isInsideDir(target, root)) return
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, bytes)
}

/**
 * Extracts and validates files from a plugin `.zip` archive using pure Node.js built-ins.
 */
export function extractPluginZipEntries(zipBuffer: Buffer): Map<string, Buffer> {
  if (zipBuffer.length > MAX_PLUGIN_ZIP_BYTES) {
    throw new Error('插件压缩包超过 2MB 安全限制')
  }
  if (zipBuffer.length < 22) {
    throw new Error('无效的 ZIP 压缩包文件')
  }

  const minEocdOffset = Math.max(0, zipBuffer.length - 65557)
  let eocdOffset = -1
  for (let i = zipBuffer.length - 22; i >= minEocdOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new Error('未找到有效的 ZIP 中央目录索引')
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  if (cdOffset >= eocdOffset) {
    throw new Error('损坏的 ZIP 压缩包目录结构')
  }

  const rawEntries = new Map<string, Buffer>()
  let offset = cdOffset
  let totalUncompressed = 0

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > eocdOffset || zipBuffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('损坏的 ZIP 中央目录条目')
    }

    const method = zipBuffer.readUInt16LE(offset + 10)
    const compressedSize = zipBuffer.readUInt32LE(offset + 20)
    const uncompressedSize = zipBuffer.readUInt32LE(offset + 24)
    const nameLen = zipBuffer.readUInt16LE(offset + 28)
    const extraLen = zipBuffer.readUInt16LE(offset + 30)
    const commentLen = zipBuffer.readUInt16LE(offset + 32)
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42)
    const rawName = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen

    const normalized = rawName.replace(/\\/g, '/')
    if (!normalized || normalized.endsWith('/')) continue
    if (
      normalized.startsWith('__MACOSX/') ||
      normalized.endsWith('/.DS_Store') ||
      normalized === '.DS_Store' ||
      normalized.endsWith('/Thumbs.db') ||
      normalized === 'Thumbs.db'
    ) {
      continue
    }
    if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
      throw new Error(`压缩包包含非法绝对路径: ${normalized}`)
    }
    const parts = normalized.split('/')
    if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new Error(`压缩包包含不安全的相对路径: ${normalized}`)
    }
    if (uncompressedSize > MAX_PLUGIN_ASSET_BYTES) {
      throw new Error(`插件文件 ${normalized} 超过 512KB 限制`)
    }
    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`压缩包文件头损坏: ${normalized}`)
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > zipBuffer.length) {
      throw new Error(`压缩包数据区越界: ${normalized}`)
    }

    const compressedSlice = zipBuffer.subarray(dataStart, dataEnd)
    let fileBuf: Buffer
    if (method === 0) {
      fileBuf = Buffer.from(compressedSlice)
    } else if (method === 8) {
      fileBuf = zlib.inflateRawSync(compressedSlice, { maxOutputLength: MAX_PLUGIN_ASSET_BYTES })
    } else {
      throw new Error(`不支持的 ZIP 压缩算法 (${method})`)
    }

    if (fileBuf.length > MAX_PLUGIN_ASSET_BYTES) {
      throw new Error(`插件文件 ${normalized} 超过 512KB 限制`)
    }
    totalUncompressed += fileBuf.length
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('插件解压后总大小超过 2MB 安全限制')
    }
    rawEntries.set(normalized, fileBuf)
  }

  if (rawEntries.size === 0) {
    throw new Error('ZIP 压缩包中未包含任何有效文件')
  }

  // Strip a single wrapping folder if manifest.json sits one level deep
  if (!rawEntries.has('manifest.json')) {
    const keys = Array.from(rawEntries.keys())
    const firstSegments = keys.map((k) => k.split('/')[0])
    const commonRoot = firstSegments[0]
    if (
      commonRoot &&
      keys.every((k) => k.includes('/') && k.startsWith(`${commonRoot}/`))
    ) {
      const stripped = new Map<string, Buffer>()
      for (const [k, v] of rawEntries.entries()) {
        stripped.set(k.slice(commonRoot.length + 1), v)
      }
      return stripped
    }
  }

  return rawEntries
}

const DEFAULT_PLUGIN_REGISTRY_URL =
  'https://raw.githubusercontent.com/yelle233/MoonBeam-Plugins/main/registry.json'
const CDN_PLUGIN_REGISTRY_URL =
  'https://cdn.jsdelivr.net/gh/yelle233/MoonBeam-Plugins@main/registry.json'

export function normalizeGithubRepoInput(raw: string): string | null {
  if (typeof raw !== 'string') return null
  let text = raw.trim()
  if (!text) return null
  text = text.replace(/^https?:\/\/(www\.)?github\.com\//i, '')
  text = text.replace(/\.git$/i, '').replace(/\/+$/, '')
  const parts = text.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const [owner, repo] = parts
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null
  }
  return `${owner}/${repo}`
}

export const BUILTIN_FALLBACK_MARKETPLACE: MarketplacePluginEntry[] = [
  {
    id: 'moonbeam-reading-companion',
    name: '月光伴读增强示例',
    version: '1.0.0',
    description:
      '官方示例插件：展示划词浮窗词汇卡片、:::tip 自定义语法预处理、:::flashcard 代码块渲染、右栏阅读统计面板与 JSON/Anki 笔记导出扩展。',
    author: 'MoonBeam Team',
    repo: 'yelle233/MoonBeam',
    minAppVersion: '1.0.5',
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
    categories: ['functionality', 'productivity'],
    platforms: ['windows', 'macos', 'linux']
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
    ...(typeof __dirname === 'string' ? [path.join(__dirname, '../../examples', exampleId)] : []),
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

function validateJsonAdapterAssets<T extends { adapter: string }>(
  rels: string[] | undefined,
  readAsset: (rel: string) => Buffer | null,
  validateFn: (raw: unknown) => { ok: true; profile: T } | { ok: false; error: string },
  noun: string,
  adapterNoun: string
): Array<{ rel: string; buf: Buffer }> {
  const result: Array<{ rel: string; buf: Buffer }> = []
  for (const rel of rels ?? []) {
    const buf = readAsset(rel)
    if (!buf) {
      throw new Error(`插件缺少${noun}文件 ${rel}`)
    }
    if (buf.length > MAX_PLUGIN_ASSET_BYTES) {
      throw new Error(`${noun}文件 ${rel} 超过 512KB 限制`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))
    } catch {
      throw new Error(`${noun} ${rel} 不是合法 JSON`)
    }
    const check = validateFn(parsed)
    if (!check.ok) {
      throw new Error(`${noun} ${rel} 校验失败：${check.error}`)
    }
    result.push({ rel, buf: Buffer.from(JSON.stringify(check.profile, null, 2), 'utf8') })
    if (check.profile.adapter) {
      const adapterBuf = readAsset(check.profile.adapter)
      if (!adapterBuf) {
        throw new Error(`插件缺少${adapterNoun} ${check.profile.adapter}`)
      }
      if (adapterBuf.length > MAX_PLUGIN_ASSET_BYTES) {
        throw new Error(`${adapterNoun} ${check.profile.adapter} 超过 512KB 限制`)
      }
      if (!result.some((item) => item.rel === check.profile.adapter)) {
        result.push({ rel: check.profile.adapter, buf: adapterBuf })
      }
    }
  }
  return result
}

function validatePluginSourceAssets(
  manifest: { siteProfiles?: string[]; comicSources?: string[] },
  readAsset: (rel: string) => Buffer | null
): Array<{ rel: string; buf: Buffer }> {
  const siteAssets = validateJsonAdapterAssets(
    manifest.siteProfiles,
    readAsset,
    validateSiteProfile,
    '文档站画像',
    '文档站适配器脚本'
  )
  const comicAssets = validateJsonAdapterAssets(
    manifest.comicSources,
    readAsset,
    validateComicSourceProfile,
    '漫画图源',
    '漫画图源适配器脚本'
  )
  return [...siteAssets, ...comicAssets]
}

function writeProfileAssets(targetDir: string, profiles: Array<{ rel: string; buf: Buffer }>): void {
  for (const { rel, buf } of profiles) {
    const dest = path.resolve(targetDir, rel)
    if (!isInsideDir(dest, targetDir)) {
      throw new Error(`非法的插件资源路径 ${rel}`)
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, buf)
  }
}

export class PluginManager {
  private readonly pluginsDir: string
  private readonly settingsStore: SettingsStore
  private readonly llm: LlmGateway
  private readonly registryPath: string
  private marketCoverEntries = new Map(BUILTIN_FALLBACK_MARKETPLACE.map((entry) => [entry.id, entry]))
  private marketCovers = new Map<string, Promise<string | null>>()
  private lastMarketIndex: {
    entries: MarketplacePluginEntry[]
    fromFallback: boolean
    fetchedAt: number
  } | null = null
  private readonly configDir: string
  private readonly activePluginAiStreams = new Set<string>()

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
          dirName: entry.name,
          repo: meta?.repo,
          coverUrl: meta?.coverUrl,
          homepage:
            resolvePluginHomepageUrl({
              homepage: validated.manifest.homepage || meta?.homepage,
              repo: meta?.repo
            }) ?? undefined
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

  private listEnabledAdapterProfiles<T extends { id: string; adapter: string; adapterCode?: string }>(
    permission: PluginPermission,
    getRels: (rec: InstalledPluginRecord) => string[] | undefined,
    validateFn: (raw: unknown) => { ok: true; profile: T } | { ok: false; error: string }
  ): Array<{ pluginId: string; profile: T }> {
    if (this.settingsStore.getPublicSettings().pluginSafeMode) {
      return []
    }
    const items: Array<{ pluginId: string; profile: T }> = []
    const seenIds = new Set<string>()
    for (const rec of this.listInstalled()) {
      const rels = getRels(rec)
      if (!rec.enabled || !rec.manifest.permissions.includes(permission) || !rels?.length) {
        continue
      }
      const pluginRoot = path.join(this.pluginsDir, rec.dirName)
      for (const rel of rels) {
        const filePath = path.resolve(pluginRoot, rel)
        if (!isInsideDir(filePath, pluginRoot) || !fs.existsSync(filePath)) continue
        try {
          const stat = fs.statSync(filePath)
          if (stat.size > MAX_PLUGIN_ASSET_BYTES) continue
          const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
          const checked = validateFn(parsed)
          if (checked.ok && !seenIds.has(checked.profile.id)) {
            const prof: T = { ...checked.profile }
            if (prof.adapter) {
              const adapterPath = path.resolve(pluginRoot, prof.adapter)
              if (!isInsideDir(adapterPath, pluginRoot) || !fs.existsSync(adapterPath)) continue
              const adapterStat = fs.statSync(adapterPath)
              if (adapterStat.size > MAX_PLUGIN_ASSET_BYTES) continue
              prof.adapterCode = fs.readFileSync(adapterPath, 'utf8')
            }
            seenIds.add(prof.id)
            items.push({ pluginId: rec.manifest.id, profile: prof })
          }
        } catch {
          // ignore broken profile JSON
        }
      }
    }
    return items
  }

  listEnabledSiteProfiles(): SiteProfile[] {
    return this.listEnabledAdapterProfiles<SiteProfile>(
      'sites:profile',
      (rec) => rec.manifest.siteProfiles,
      validateSiteProfile
    ).map((item) => item.profile)
  }

  listEnabledComicSources(): PluginComicSourceEntry[] {
    return this.listEnabledAdapterProfiles<ComicSourceProfile>(
      'comics:source',
      (rec) => rec.manifest.comicSources,
      validateComicSourceProfile
    ).map((item) => ({
      pluginId: item.pluginId,
      enabled: true,
      profile: item.profile
    }))
  }

  async readPluginCover(pluginId: string, marketplace: boolean, fetchImpl = systemFetch): Promise<string | null> {
    const installed = marketplace ? undefined : this.listInstalled().find((plugin) => plugin.manifest.id === pluginId)
    if (installed) {
      const bytes = readCoverFile(path.join(this.pluginsDir, installed.dirName), installed.manifest.cover)
      if (bytes) {
        const cover = coverData(bytes)
        if (cover) return cover
      }
    }

    const entry = this.marketCoverEntries.get(pluginId)
    const url = publicPluginAssetUrl(entry?.coverUrl) ?? publicPluginAssetUrl(installed?.coverUrl)
    if (url) {
      let cover = this.marketCovers.get(url)
      if (!cover) {
        cover = downloadPluginAsset(url, fetchImpl).then((bytes) => bytes ? coverData(bytes) : null)
        if (this.marketCovers.size >= 64) {
          const oldest = this.marketCovers.keys().next().value
          if (oldest) this.marketCovers.delete(oldest)
        }
        this.marketCovers.set(url, cover)
      }
      const data = await cover
      if (data) return data
      if (this.marketCovers.get(url) === cover) {
        this.marketCovers.delete(url)
      }
    }

    const bundled = BUILTIN_FALLBACK_MARKETPLACE.find((item) => item.id === pluginId)?.bundledExampleId
    const root = bundled ? resolveExamplePluginDir(bundled) : null
    if (!root) return null
    try {
      const manifest = validatePluginManifest(JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')))
      const bytes = manifest.ok ? readCoverFile(root, manifest.manifest.cover) : null
      return bytes ? coverData(bytes) : null
    } catch {
      return null
    }
  }

  installFromLocalDir(
    sourceDir: string,
    installSource: 'local' | 'marketplace' | 'builtin' | 'github' = 'local',
    extraMeta?: PluginInstallMetadata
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
    const profileAssets = validatePluginSourceAssets(manifest, (rel) => {
      const srcProfile = path.resolve(resolvedDir, rel)
      if (!isInsideDir(srcProfile, resolvedDir) || !fs.existsSync(srcProfile)) return null
      return fs.readFileSync(srcProfile)
    })

    const targetDir = path.join(this.pluginsDir, manifest.id)
    if (!isInsideDir(targetDir, this.pluginsDir)) {
      throw new Error('非法的插件安装目录')
    }
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

    const destMain = path.resolve(targetDir, mainRel)
    fs.mkdirSync(path.dirname(destMain), { recursive: true })
    fs.copyFileSync(srcMain, destMain)
    saveCover(targetDir, manifest.cover, readCoverFile(resolvedDir, manifest.cover))

    if (manifest.styles) {
      const srcStyles = path.resolve(resolvedDir, manifest.styles)
      if (isInsideDir(srcStyles, resolvedDir) && fs.existsSync(srcStyles)) {
        const destStyles = path.resolve(targetDir, manifest.styles)
        fs.mkdirSync(path.dirname(destStyles), { recursive: true })
        fs.copyFileSync(srcStyles, destStyles)
      }
    }
    writeProfileAssets(targetDir, profileAssets)

    const metaMap = this.readMetaMap()
    const now = Date.now()
    const prev = metaMap[manifest.id]
    metaMap[manifest.id] = {
      enabled: prev ? prev.enabled : true,
      installSource,
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      dirName: manifest.id,
      repo: extraMeta?.repo ?? prev?.repo,
      homepage: extraMeta?.homepage ?? prev?.homepage,
      coverUrl: publicPluginAssetUrl(extraMeta?.coverUrl)
    }
    this.writeMetaMap(metaMap)

    const installed = this.listInstalled().find((p) => p.manifest.id === manifest.id)
    if (!installed) throw new Error('插件安装后未能读取 manifest')
    return installed
  }

  installFromZipFile(
    zipPath: string,
    installSource: 'local' | 'marketplace' | 'builtin' | 'github' = 'local',
    extraMeta?: PluginInstallMetadata
  ): InstalledPluginRecord {
    const resolvedZip = path.resolve(zipPath)
    if (!fs.existsSync(resolvedZip)) {
      throw new Error('未找到所选插件压缩包文件')
    }
    const zipBuffer = fs.readFileSync(resolvedZip)
    return this.installFromZipBuffer(zipBuffer, installSource, extraMeta)
  }

  installFromZipBuffer(
    zipBuffer: Buffer,
    installSource: 'local' | 'marketplace' | 'builtin' | 'github' = 'local',
    extraMeta?: PluginInstallMetadata
  ): InstalledPluginRecord {
    if (zipBuffer.length > MAX_PLUGIN_ZIP_BYTES) {
      throw new Error('插件压缩包超过 2MB 安全限制')
    }
    const entries = extractPluginZipEntries(zipBuffer)

    const manifestBuf = entries.get('manifest.json')
    if (!manifestBuf) {
      throw new Error('插件压缩包缺少 manifest.json')
    }
    const rawManifestText = manifestBuf.toString('utf8').replace(/^\uFEFF/, '')
    const rawManifest = JSON.parse(rawManifestText)
    const validated = validatePluginManifest(rawManifest)
    if (!validated.ok) {
      throw new Error(validated.error)
    }

    const { manifest } = validated
    const mainRel = (manifest.main || 'main.js').replace(/\\/g, '/')
    const mainBuf = entries.get(mainRel)
    if (!mainBuf) {
      throw new Error(`插件压缩包缺少入口文件 ${mainRel}`)
    }
    const profileAssets = validatePluginSourceAssets(
      manifest,
      (rel) => entries.get(rel.replace(/\\/g, '/')) ?? null
    )

    const targetDir = path.join(this.pluginsDir, manifest.id)
    if (!isInsideDir(targetDir, this.pluginsDir)) {
      throw new Error('非法的插件安装目录')
    }
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

    const destMain = path.resolve(targetDir, mainRel)
    if (!isInsideDir(destMain, targetDir)) {
      throw new Error(`非法的入口文件路径 ${mainRel}`)
    }
    fs.mkdirSync(path.dirname(destMain), { recursive: true })
    fs.writeFileSync(destMain, mainBuf)
    saveCover(targetDir, manifest.cover, manifest.cover ? entries.get(manifest.cover) : null)

    if (manifest.styles) {
      const stylesRel = manifest.styles.replace(/\\/g, '/')
      const stylesBuf = entries.get(stylesRel)
      if (stylesBuf) {
        const destStyles = path.resolve(targetDir, stylesRel)
        if (!isInsideDir(destStyles, targetDir)) {
          throw new Error(`非法的样式文件路径 ${stylesRel}`)
        }
        fs.mkdirSync(path.dirname(destStyles), { recursive: true })
        fs.writeFileSync(destStyles, stylesBuf)
      }
    }
    writeProfileAssets(targetDir, profileAssets)

    const metaMap = this.readMetaMap()
    const now = Date.now()
    const prev = metaMap[manifest.id]
    metaMap[manifest.id] = {
      enabled: prev ? prev.enabled : true,
      installSource,
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      dirName: manifest.id,
      repo: extraMeta?.repo ?? prev?.repo,
      homepage: extraMeta?.homepage ?? prev?.homepage,
      coverUrl: publicPluginAssetUrl(extraMeta?.coverUrl)
    }
    this.writeMetaMap(metaMap)

    const installed = this.listInstalled().find((p) => p.manifest.id === manifest.id)
    if (!installed) throw new Error('插件安装后未能读取 manifest')
    return installed
  }

  async installFromMarketplace(
    entry: MarketplacePluginEntry,
    fetchImpl: typeof fetch = systemFetch,
    options?: { installSource?: 'marketplace' | 'github'; repo?: string; homepage?: string }
  ): Promise<InstalledPluginRecord> {
    const resolvedRepo =
      options?.repo ?? (entry.repo ? normalizeGithubRepoInput(entry.repo) ?? undefined : undefined)
    const resolvedHomepage =
      resolvePluginHomepageUrl({ homepage: options?.homepage ?? entry.homepage, repo: resolvedRepo }) ??
      undefined
    const coverUrl = publicPluginAssetUrl(entry.coverUrl)
    const bundled = entry.bundledExampleId
      ? BUILTIN_FALLBACK_MARKETPLACE.find((item) => item.bundledExampleId === entry.bundledExampleId)?.bundledExampleId
      : undefined
    if (bundled) {
      const exampleDir = resolveExamplePluginDir(bundled)
      if (exampleDir) {
        return this.installFromLocalDir(exampleDir, 'builtin', {
          repo: resolvedRepo,
          homepage: resolvedHomepage,
          coverUrl
        })
      }
    }

    if (entry.zipUrl) {
      if (!/^https:\/\//i.test(entry.zipUrl)) {
        throw new Error('插件市场仅允许通过 HTTPS 下载扩展包')
      }
      try {
        const zipResp = await fetchImpl(entry.zipUrl, { method: 'GET' })
        if (!zipResp.ok) {
          throw new Error(`下载插件压缩包失败 (${zipResp.status})`)
        }
        const zipBuf = Buffer.from(await zipResp.arrayBuffer())
        return this.installFromZipBuffer(zipBuf, options?.installSource ?? 'marketplace', {
          repo: resolvedRepo,
          homepage: resolvedHomepage,
          coverUrl
        })
      } catch (zipErr) {
        if (!entry.manifestUrl || !entry.mainUrl) {
          throw zipErr
        }
      }
    }

    if (!entry.manifestUrl || !entry.mainUrl) {
      throw new Error('该市场插件缺少有效的 zipUrl 或 manifestUrl/mainUrl 下载地址')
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
    const cover = await downloadPluginAsset(manifestCoverUrl(validated.manifest.cover, entry.manifestUrl), fetchImpl)
    const profileBuffers = new Map<string, Buffer>()
    for (const rel of [
      ...(validated.manifest.siteProfiles ?? []),
      ...(validated.manifest.comicSources ?? [])
    ]) {
      const profileUrl = new URL(rel.replace(/^\/+/, ''), entry.manifestUrl).href
      const profileText = await fetchText(profileUrl)
      profileBuffers.set(rel, Buffer.from(profileText, 'utf8'))
      try {
        const parsed = JSON.parse(profileText.replace(/^\uFEFF/, '')) as { adapter?: unknown }
        if (typeof parsed?.adapter === 'string' && parsed.adapter.trim()) {
          const adapterRel = parsed.adapter.trim().replace(/\\/g, '/')
          if (!profileBuffers.has(adapterRel)) {
            const adapterUrl = new URL(adapterRel.replace(/^\/+/, ''), entry.manifestUrl).href
            profileBuffers.set(adapterRel, Buffer.from(await fetchText(adapterUrl), 'utf8'))
          }
        }
      } catch {
        // Invalid JSON will be reported by validatePluginSourceAssets below.
      }
    }
    const profileAssets = validatePluginSourceAssets(
      validated.manifest,
      (rel) => profileBuffers.get(rel) ?? null
    )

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
    saveCover(targetDir, validated.manifest.cover, cover)
    if (validated.manifest.styles && stylesCss) {
      const destStyles = path.resolve(targetDir, validated.manifest.styles)
      fs.mkdirSync(path.dirname(destStyles), { recursive: true })
      fs.writeFileSync(destStyles, stylesCss, 'utf8')
    }
    writeProfileAssets(targetDir, profileAssets)

    const metaMap = this.readMetaMap()
    const now = Date.now()
    const prev = metaMap[validated.manifest.id]
    metaMap[validated.manifest.id] = {
      enabled: prev ? prev.enabled : true,
      installSource: options?.installSource ?? 'marketplace',
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      dirName: validated.manifest.id,
      repo: resolvedRepo ?? prev?.repo,
      homepage: resolvedHomepage ?? prev?.homepage,
      coverUrl
    }
    this.writeMetaMap(metaMap)

    const installed = this.listInstalled().find((p) => p.manifest.id === validated.manifest.id)
    if (!installed) throw new Error('插件安装后读取失败')
    return installed
  }

  async installFromGithubRepo(
    repoInput: string,
    fetchImpl: typeof fetch = systemFetch
  ): Promise<InstalledPluginRecord> {
    const repo = normalizeGithubRepoInput(repoInput)
    if (!repo) {
      throw new Error('请输入有效的 GitHub 仓库（格式如 owner/repo 或完整仓库链接）')
    }

    let branch = 'main'
    try {
      const repoRes = await fetchImpl(`https://api.github.com/repos/${repo}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MoonBeam-Desktop' }
      })
      if (repoRes.ok) {
        const info = (await repoRes.json().catch(() => null)) as { default_branch?: string } | null
        if (info?.default_branch) branch = info.default_branch
      }
    } catch {
      // Fallback to common branch names below
    }

    // Prefer latest Release .zip asset if available
    try {
      const relRes = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MoonBeam-Desktop' }
      })
      if (relRes.ok) {
        const rel = (await relRes.json().catch(() => null)) as {
          assets?: Array<{ name?: string; browser_download_url?: string }>
        } | null
        const zipAsset = rel?.assets?.find(
          (a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.zip') && a.browser_download_url
        )
        if (zipAsset?.browser_download_url) {
          return await this.installFromMarketplace(
            {
              id: repo.split('/')[1].toLowerCase(),
              name: repo,
              version: '0.0.0',
              description: '',
              author: repo.split('/')[0],
              permissions: [],
              homepage: `https://github.com/${repo}`,
              zipUrl: zipAsset.browser_download_url
            },
            fetchImpl,
            { installSource: 'github', repo, homepage: `https://github.com/${repo}` }
          )
        }
      }
    } catch {
      // Fall back to raw files in repo root
    }

    const candidateBranches = Array.from(new Set([branch, 'main', 'master']))
    let manifestRaw: unknown = null
    let resolvedBranch = branch
    for (const candidate of candidateBranches) {
      const rawUrl = `https://raw.githubusercontent.com/${repo}/${candidate}/manifest.json`
      try {
        const res = await fetchImpl(rawUrl, { method: 'GET' })
        if (res.ok) {
          manifestRaw = await res.json()
          resolvedBranch = candidate
          break
        }
      } catch {
        // try next branch
      }
    }

    if (!manifestRaw) {
      throw new Error(`未能在仓库 ${repo} 根目录找到 manifest.json（已检查分支：${candidateBranches.join(', ')}）`)
    }

    const validated = validatePluginManifest(manifestRaw)
    if (!validated.ok) throw new Error(validated.error)
    const { manifest } = validated
    const mainRel = (manifest.main || 'main.js').replace(/^\/+/, '')
    const manifestUrl = `https://raw.githubusercontent.com/${repo}/${resolvedBranch}/manifest.json`
    const mainUrl = `https://raw.githubusercontent.com/${repo}/${resolvedBranch}/${mainRel}`
    let stylesUrl: string | undefined
    if (manifest.styles) {
      const candidateStyles = `https://raw.githubusercontent.com/${repo}/${resolvedBranch}/${manifest.styles.replace(/^\/+/, '')}`
      try {
        const check = await fetchImpl(candidateStyles, { method: 'HEAD' })
        if (check.ok) stylesUrl = candidateStyles
      } catch {
        // ignore optional styles
      }
    }

    return await this.installFromMarketplace(
      {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        minAppVersion: manifest.minAppVersion,
        isDesktopOnly: manifest.isDesktopOnly,
        permissions: manifest.permissions,
        homepage: manifest.homepage || `https://github.com/${repo}`,
        manifestUrl,
        mainUrl,
        ...(stylesUrl ? { stylesUrl } : {})
      },
      fetchImpl,
      { installSource: 'github', repo, homepage: `https://github.com/${repo}` }
    )
  }

  async checkGithubRepoLatest(
    repo: string,
    fetchImpl: typeof fetch = systemFetch
  ): Promise<{ latestVersion: string; releaseUrl: string; permissions?: PluginPermission[] }> {
    const ghHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'MoonBeam-Desktop' }
    const withTimeout = async (url: string, init?: RequestInit): Promise<Response> => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8_000)
      try {
        return await fetchImpl(url, { ...init, signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
    }

    const readRawManifest = async (
      branches: string[]
    ): Promise<{ version: string; permissions?: PluginPermission[] } | null> => {
      for (const branch of branches) {
        try {
          const res = await withTimeout(
            `https://raw.githubusercontent.com/${repo}/${branch}/manifest.json`,
            { method: 'GET' }
          )
          if (!res.ok) continue
          const validated = validatePluginManifest(await res.json().catch(() => null))
          if (validated.ok) {
            return { version: validated.manifest.version, permissions: validated.manifest.permissions }
          }
        } catch {
          // try next branch
        }
      }
      return null
    }

    const semverRe = /^\d+\.\d+\.\d+/

    // Step 1: latest GitHub Release with a .zip asset
    try {
      const res = await withTimeout(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: ghHeaders
      })
      if (res.ok) {
        const rel = (await res.json().catch(() => null)) as {
          tag_name?: string
          html_url?: string
          assets?: Array<{ name?: string; browser_download_url?: string }>
        } | null
        const tagVersion = typeof rel?.tag_name === 'string' ? rel.tag_name.trim().replace(/^[vV]/, '') : ''
        const hasZip = Boolean(
          rel?.assets?.some(
            (a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.zip') && a.browser_download_url
          )
        )
        if (semverRe.test(tagVersion) && hasZip) {
          let permissions: PluginPermission[] | undefined
          try {
            const rawManifest = await readRawManifest(['main', 'master'])
            if (rawManifest?.permissions) permissions = rawManifest.permissions
          } catch {
            // optional best-effort permissions read
          }
          return {
            latestVersion: tagVersion,
            releaseUrl: rel?.html_url || `https://github.com/${repo}/releases`,
            ...(permissions ? { permissions } : {})
          }
        }
      }
    } catch {
      // fall through to raw manifest probing
    }

    // Step 2: raw manifest.json across candidate branches
    const branches: string[] = []
    try {
      const repoRes = await withTimeout(`https://api.github.com/repos/${repo}`, { headers: ghHeaders })
      if (repoRes.ok) {
        const info = (await repoRes.json().catch(() => null)) as { default_branch?: string } | null
        if (info?.default_branch) branches.push(info.default_branch)
      }
    } catch {
      // ignore repo metadata lookup failures
    }
    branches.push('main', 'master')
    const rawManifest = await readRawManifest(Array.from(new Set(branches)))
    if (rawManifest) {
      return {
        latestVersion: rawManifest.version,
        releaseUrl: `https://github.com/${repo}`,
        ...(rawManifest.permissions ? { permissions: rawManifest.permissions } : {})
      }
    }

    throw new Error(`无法从 GitHub 仓库 ${repo} 获取有效的插件版本信息`)
  }

  async checkPluginUpdates(options?: {
    pluginId?: string
    fetchImpl?: typeof fetch
    marketIndex?: { entries: MarketplacePluginEntry[]; fromFallback: boolean; error?: string }
  }): Promise<PluginUpdateCheckResponse> {
    const fetchImpl = options?.fetchImpl ?? systemFetch
    const marketIndex = options?.marketIndex ?? (await this.fetchMarketplaceIndex(fetchImpl))
    const installed = this.listInstalled()
    const targets = options?.pluginId
      ? installed.filter((p) => p.manifest.id === options.pluginId)
      : installed

    const items: Record<string, PluginUpdateCheckItem> = {}

    const checkOne = async (p: InstalledPluginRecord): Promise<void> => {
      const homepageUrl =
        resolvePluginHomepageUrl({ homepage: p.manifest.homepage || p.homepage, repo: p.repo }) ?? undefined
      const marketEntry = marketIndex.entries.find((e) => e.id === p.manifest.id)
      if (marketEntry) {
        const cmp = comparePluginSemver(marketEntry.version, p.manifest.version)
        const newPermissions = marketEntry.permissions.filter(
          (perm) => !p.manifest.permissions.includes(perm)
        )
        const resolvedHomepage =
          homepageUrl ??
          resolvePluginHomepageUrl({ homepage: marketEntry.homepage, repo: marketEntry.repo }) ??
          undefined
        items[p.manifest.id] = {
          pluginId: p.manifest.id,
          currentVersion: p.manifest.version,
          latestVersion: marketEntry.version,
          status: cmp > 0 ? 'update-available' : 'up-to-date',
          source: 'marketplace',
          homepageUrl: resolvedHomepage,
          releaseUrl: resolvedHomepage,
          newPermissions,
          marketEntry
        }
        return
      }

      const githubRepo = p.repo
        ? normalizeGithubRepoInput(p.repo)
        : extractGithubRepoFromUrl(homepageUrl)
      if (githubRepo) {
        try {
          const latest = await this.checkGithubRepoLatest(githubRepo, fetchImpl)
          const cmp = comparePluginSemver(latest.latestVersion, p.manifest.version)
          const newPermissions = latest.permissions
            ? latest.permissions.filter((perm) => !p.manifest.permissions.includes(perm))
            : []
          items[p.manifest.id] = {
            pluginId: p.manifest.id,
            currentVersion: p.manifest.version,
            latestVersion: latest.latestVersion,
            status: cmp > 0 ? 'update-available' : 'up-to-date',
            source: 'github',
            githubRepo,
            homepageUrl: homepageUrl ?? `https://github.com/${githubRepo}`,
            releaseUrl: latest.releaseUrl,
            newPermissions
          }
        } catch (err) {
          items[p.manifest.id] = {
            pluginId: p.manifest.id,
            currentVersion: p.manifest.version,
            status: 'error',
            source: 'github',
            githubRepo,
            homepageUrl: homepageUrl ?? `https://github.com/${githubRepo}`,
            error: err instanceof Error ? err.message : String(err)
          }
        }
        return
      }

      items[p.manifest.id] = {
        pluginId: p.manifest.id,
        currentVersion: p.manifest.version,
        status: 'unsupported',
        homepageUrl
      }
    }

    const concurrency = 4
    for (let i = 0; i < targets.length; i += concurrency) {
      await Promise.all(targets.slice(i, i + concurrency).map((p) => checkOne(p)))
    }

    return {
      checkedAt: Date.now(),
      items,
      marketplaceFromFallback: marketIndex.fromFallback,
      ...(marketIndex.error ? { marketplaceError: marketIndex.error } : {})
    }
  }

  async updateInstalledPlugin(
    pluginId: string,
    fetchImpl: typeof fetch = systemFetch
  ): Promise<InstalledPluginRecord> {
    let cachedMarketIndex:
      | { entries: MarketplacePluginEntry[]; fromFallback: boolean; error?: string }
      | undefined
    if (
      fetchImpl === systemFetch &&
      this.lastMarketIndex &&
      Date.now() - this.lastMarketIndex.fetchedAt < 120_000
    ) {
      const cachedEntry = this.lastMarketIndex.entries.find((e) => e.id === pluginId)
      const installed = this.listInstalled().find((p) => p.manifest.id === pluginId)
      if (
        cachedEntry &&
        (!installed || comparePluginSemver(cachedEntry.version, installed.manifest.version) > 0)
      ) {
        cachedMarketIndex = {
          entries: this.lastMarketIndex.entries,
          fromFallback: this.lastMarketIndex.fromFallback
        }
      }
    }
    const result = await this.checkPluginUpdates({
      pluginId,
      fetchImpl,
      ...(cachedMarketIndex ? { marketIndex: cachedMarketIndex } : {})
    })
    const item = result.items[pluginId]
    if (!item) {
      throw new Error(`未找到已安装插件：${pluginId}`)
    }
    if (item.source === 'marketplace' && item.marketEntry) {
      return await this.installFromMarketplace(item.marketEntry, fetchImpl)
    }
    if (item.source === 'github' && item.githubRepo) {
      return await this.installFromGithubRepo(item.githubRepo, fetchImpl)
    }
    throw new Error('该插件暂不支持自动检查更新（未关联插件市场或 GitHub 仓库）')
  }

  setEnabled(pluginId: string, enabled: boolean): InstalledPluginRecord[] {
    const metaMap = this.readMetaMap()
    const existing = this.listInstalled().find((p) => p.manifest.id === pluginId)
    if (existing) {
      const prevMeta = metaMap[pluginId]
      metaMap[pluginId] = {
        enabled,
        installSource: existing.installSource,
        installedAt: existing.installedAt,
        updatedAt: prevMeta?.updatedAt ?? existing.updatedAt,
        dirName: existing.dirName,
        repo: existing.repo ?? prevMeta?.repo,
        homepage: prevMeta?.homepage,
        coverUrl: prevMeta?.coverUrl ?? existing.coverUrl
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
    fetchImpl: typeof fetch = systemFetch
  ): Promise<{ entries: MarketplacePluginEntry[]; fromFallback: boolean; error?: string }> {
    const primaryUrl = this.settingsStore.getPublicSettings().pluginRegistryUrl
    if (!primaryUrl || !/^https?:\/\//i.test(primaryUrl)) {
      this.marketCoverEntries = new Map(BUILTIN_FALLBACK_MARKETPLACE.map((entry) => [entry.id, entry]))
      this.marketCovers.clear()
      this.lastMarketIndex = null
      return { entries: BUILTIN_FALLBACK_MARKETPLACE, fromFallback: true }
    }
    const candidates =
      primaryUrl === DEFAULT_PLUGIN_REGISTRY_URL
        ? [primaryUrl, CDN_PLUGIN_REGISTRY_URL]
        : [primaryUrl]

    let lastError = ''
    for (const url of candidates) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8_000)
      try {
        const resp = await fetchImpl(url, { method: 'GET', signal: controller.signal })
        if (!resp.ok) {
          lastError = `远程插件索引返回 (${resp.status})`
          continue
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
        const entries = rawList.filter((entry) => entry && typeof entry.id === 'string' &&
          typeof entry.name === 'string' && typeof entry.version === 'string' && Array.isArray(entry.permissions))
          .map((entry) => {
            const bundled = BUILTIN_FALLBACK_MARKETPLACE.find((item) => item.id === entry.id && item.bundledExampleId === entry.bundledExampleId)
            return bundled ? { ...entry, categories: entry.categories ?? bundled.categories, platforms: entry.platforms ?? bundled.platforms } : entry
          })
        if (entries.length > 0) {
          const enriched = await enrichMarketplaceEntries(entries, fetchImpl)
          this.marketCoverEntries = new Map(enriched.map((entry) => [entry.id, entry]))
          this.marketCovers.clear()
          this.lastMarketIndex = { entries: enriched, fromFallback: false, fetchedAt: Date.now() }
          return { entries: enriched, fromFallback: false }
        }
        lastError = '远程插件索引为空'
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      } finally {
        clearTimeout(timer)
      }
    }

    this.marketCoverEntries = new Map(BUILTIN_FALLBACK_MARKETPLACE.map((entry) => [entry.id, entry]))
    this.marketCovers.clear()
    this.lastMarketIndex = null
    return {
      entries: BUILTIN_FALLBACK_MARKETPLACE,
      fromFallback: true,
      error: `离线展示内置插件目录（${lastError || '无法连接索引仓库'}）`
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
    init?: PluginHttpFetchInit,
    fetchImpl: typeof fetch = systemFetch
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

    const timeoutMs = resolvePluginProxyTimeoutMs(parsed, init?.timeoutMs)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const resp = await fetchImpl(parsed.toString(), {
        method: init?.method || 'GET',
        headers: init?.headers,
        body: init?.body,
        signal: controller.signal
      })
      const headers: Record<string, string> = {}
      resp.headers?.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
      const contentType = headers['content-type'] ?? ''
      if (init?.responseType === 'base64') {
        const buf = Buffer.from(await resp.arrayBuffer())
        if (buf.byteLength > MAX_PROXY_BINARY_BYTES) {
          return {
            ok: false,
            status: 413,
            body: '',
            contentType,
            headers,
            error: '响应体积超过 4 MiB 上限'
          }
        }
        return {
          ok: resp.ok,
          status: resp.status,
          body: '',
          bodyBase64: buf.toString('base64'),
          contentType,
          headers
        }
      }
      const text = (await resp.text()).slice(0, MAX_PROXY_RESPONSE_BYTES)
      return { ok: resp.ok, status: resp.status, body: text, contentType, headers }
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

  private validatePluginAiRequest(
    pluginId: string,
    prompt: string,
    options?: PluginAiRequestOptions
  ): {
    ok: true
    messages: Array<{ role: 'system' | 'user'; content: string }>
    imageDataUrl: string | null
    useFastModel: boolean
    temperature?: number
    maxTokens?: number
  } | { ok: false; error: string } {
    const check = this.assertPluginPermission(pluginId, 'ai:chat')
    if (!check.ok) return { ok: false, error: check.error ?? '缺少 ai:chat 权限' }

    const cleanedPrompt = prompt.trim()
    if (!cleanedPrompt) return { ok: false, error: 'prompt 不能为空' }

    let imageDataUrl: string | null = null
    if (typeof options?.imageDataUrl === 'string' && options.imageDataUrl.trim()) {
      const visionCheck = this.assertPluginPermission(pluginId, 'ai:vision')
      if (!visionCheck.ok) return { ok: false, error: visionCheck.error ?? '缺少 ai:vision 权限' }
      const trimmedImg = options.imageDataUrl.trim()
      if (
        !/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i.test(trimmedImg) ||
        trimmedImg.length > MAX_PLUGIN_IMAGE_DATA_URL_CHARS
      ) {
        return { ok: false, error: '仅支持不超过 10 MiB 的 base64 data:image/* 图片' }
      }
      imageDataUrl = trimmedImg
    }

    const messages: Array<{ role: 'system' | 'user'; content: string }> = []
    if (options?.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: options.systemPrompt.trim() })
    }
    messages.push({ role: 'user', content: cleanedPrompt })

    const temperature =
      typeof options?.temperature === 'number' && Number.isFinite(options.temperature)
        ? Math.min(2, Math.max(0, options.temperature))
        : undefined
    const maxTokens =
      typeof options?.maxTokens === 'number' && Number.isFinite(options.maxTokens) && options.maxTokens > 0
        ? Math.min(32768, Math.round(options.maxTokens))
        : undefined

    return {
      ok: true,
      messages,
      imageDataUrl,
      useFastModel: imageDataUrl ? false : Boolean(options?.useFastModel ?? true),
      temperature,
      maxTokens
    }
  }

  async proxyAiComplete(
    pluginId: string,
    prompt: string,
    options?: PluginAiRequestOptions
  ): Promise<PluginAiCompleteResponse> {
    const prepared = this.validatePluginAiRequest(pluginId, prompt, options)
    if (!prepared.ok) return { ok: false, error: prepared.error }

    const requestId = `plugin-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return await new Promise<PluginAiCompleteResponse>((resolve) => {
      let settled = false
      let acc = ''
      void this.llm.streamChat(
        {
          requestId,
          messages: prepared.messages,
          useFastModel: prepared.useFastModel,
          imageBase64: prepared.imageDataUrl,
          temperature: prepared.temperature,
          maxTokens: prepared.maxTokens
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

  proxyAiStreamStart(
    pluginId: string,
    requestId: string,
    prompt: string,
    options: PluginAiRequestOptions | undefined,
    emit: (ev: PluginAiStreamEvent) => void
  ): { ok: boolean; error?: string } {
    const cleanReqId = typeof requestId === 'string' ? requestId.trim() : ''
    if (!cleanReqId) return { ok: false, error: 'requestId 不能为空' }
    const prepared = this.validatePluginAiRequest(pluginId, prompt, options)
    if (!prepared.ok) return { ok: false, error: prepared.error }

    this.activePluginAiStreams.add(cleanReqId)
    void this.llm
      .streamChat(
        {
          requestId: cleanReqId,
          messages: prepared.messages,
          useFastModel: prepared.useFastModel,
          imageBase64: prepared.imageDataUrl,
          temperature: prepared.temperature,
          maxTokens: prepared.maxTokens
        },
        (ev) => {
          if (ev.type === 'delta') {
            emit({ requestId: cleanReqId, type: 'delta', delta: ev.delta })
          } else if (ev.type === 'done') {
            this.activePluginAiStreams.delete(cleanReqId)
            emit({ requestId: cleanReqId, type: 'done', fullText: ev.fullText })
          } else if (ev.type === 'error') {
            this.activePluginAiStreams.delete(cleanReqId)
            emit({ requestId: cleanReqId, type: 'error', error: ev.error })
          }
        }
      )
      .catch((err) => {
        this.activePluginAiStreams.delete(cleanReqId)
        emit({
          requestId: cleanReqId,
          type: 'error',
          error: err instanceof Error ? err.message : String(err)
        })
      })
    return { ok: true }
  }

  proxyAiStreamAbort(requestId: string): void {
    const cleanReqId = typeof requestId === 'string' ? requestId.trim() : ''
    if (!cleanReqId || !this.activePluginAiStreams.has(cleanReqId)) return
    this.activePluginAiStreams.delete(cleanReqId)
    this.llm.abort(cleanReqId)
  }
}
