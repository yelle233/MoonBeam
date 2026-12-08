export type PluginPermission =
  | 'ui:popover'
  | 'ui:panel'
  | 'ui:styles'
  | 'ui:commands'
  | 'markdown:transform'
  | 'notes:export'
  | 'network:fetch'
  | 'ai:chat'
  | 'sites:profile'

export const PLUGIN_PERMISSION_META: Record<
  PluginPermission,
  { label: string; description: string }
> = {
  'ui:popover': {
    label: '划词 / 框选浮窗动作',
    description: '向阅读器悬浮工具栏注册自定义操作按钮'
  },
  'ui:panel': {
    label: '侧边栏与设置面板',
    description: '向右侧抽屉或插件设置区注册自定义交互视图'
  },
  'ui:styles': {
    label: '自定义样式主题',
    description: '注入插件附带的 styles.css 扩展视觉样式'
  },
  'ui:commands': {
    label: '快捷命令',
    description: '注册可通过命令按钮触发的扩展动作'
  },
  'markdown:transform': {
    label: 'Markdown 解析扩展',
    description: '预处理 Markdown、渲染自定义代码块或后处理 HTML'
  },
  'notes:export': {
    label: '笔记导出格式扩展',
    description: '提供自定义格式的阅读笔记导出能力'
  },
  'network:fetch': {
    label: '网络请求代理',
    description: '经由宿主免 CORS 代理请求外部公开接口'
  },
  'ai:chat': {
    label: 'AI 伴读能力调用（不含明文密钥）',
    description: '通过宿主安全网关发起问答补全，无法读取 API Key'
  },
  'sites:profile': {
    label: '文档站框架画像扩展',
    description: '挂载额外文档站框架的识别、枚举与正文提取规则（不含可执行脚本）'
  }
}

export const ALL_PLUGIN_PERMISSIONS = new Set<PluginPermission>(
  Object.keys(PLUGIN_PERMISSION_META) as PluginPermission[]
)

export type SiteProfileBrowserMode = 'static' | 'structure' | 'auto' | 'render'

export interface SiteProfileBrowser {
  mode: SiteProfileBrowserMode
  readySelector?: string
  settleMs?: number
  expandSelector?: string
}

export interface SiteProfileEnum {
  mode: 'sitemap' | 'search-json' | 'nav-links' | 'render-links'
  path?: string
  itemsKey?: string
  locationKey?: string
  stripPrefix?: string
  stripSuffix?: string
  pathPrefix?: string
  excludePrefixes?: string[]
}

export interface SiteProfileDetect {
  all?: string[]
  fileExists?: string[]
}

export interface SiteProfile {
  id: string
  name?: string
  marker: string
  detect?: SiteProfileDetect
  landingLinkSelector?: string
  body: string
  remove?: string
  callouts?: string
  tree?: string
  sidebar?: string
  mergeSidebar?: boolean
  next?: string
  title?: string
  scope?: {
    meta?: string[]
    langAttr?: boolean
    switcherSelector?: string
  }
  enum: SiteProfileEnum | SiteProfileEnum[]
  browser?: SiteProfileBrowser
}

export const PLUGIN_CATEGORIES = {
  functionality: '功能拓展', appearance: '外观样式', entertainment: '休闲娱乐', productivity: '效率提升'
} as const

export const PLUGIN_PLATFORMS = {
  windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android'
} as const

export type PluginCategory = keyof typeof PLUGIN_CATEGORIES
export type PluginPlatform = keyof typeof PLUGIN_PLATFORMS

interface PluginClassification {
  categories?: PluginCategory[]
  platforms?: PluginPlatform[]
  isDesktopOnly?: boolean
}

function listedKeys<T extends string>(value: unknown, labels: Record<T, string>): T[] {
  return (Object.keys(labels) as T[]).filter((key) => Array.isArray(value) && value.includes(key))
}

const legacyCategories: Record<PluginCategory, string[]> = {
  functionality: ['功能扩展', '功能拓展', '官方示例', '全扩展点'],
  appearance: ['外观样式', '外观', '样式', '主题'],
  entertainment: ['休闲娱乐', '游戏', '小游戏', '娱乐'],
  productivity: ['效率提升', '效率', '生产力']
}

export function getPluginClassification(plugin: PluginClassification & { tags?: string[] }) {
  const tags = Array.isArray(plugin.tags) ? plugin.tags : []
  const categories = listedKeys(plugin.categories, PLUGIN_CATEGORIES)
  const platforms = listedKeys(plugin.platforms, PLUGIN_PLATFORMS)
  const desktop = ['windows', 'macos', 'linux'] as const
  const legacyPlatforms = plugin.isDesktopOnly || tags.includes('桌面端') ? [...desktop]
    : (Object.keys(PLUGIN_PLATFORMS) as PluginPlatform[]).filter((platform) =>
      tags.some((tag) => typeof tag === 'string' && tag.toLowerCase() === platform)
    )
  return {
    categories: categories.length ? categories : (Object.keys(PLUGIN_CATEGORIES) as PluginCategory[])
      .filter((category) => legacyCategories[category].some((tag) => tags.includes(tag))),
    platforms: platforms.length ? platforms : legacyPlatforms
  }
}

export interface PluginManifest extends PluginClassification {
  id: string
  name: string
  version: string
  description: string
  author: string
  minAppVersion?: string
  main?: string
  styles?: string
  siteProfiles?: string[]
  cover?: string
  permissions: PluginPermission[]
  homepage?: string
}

export interface InstalledPluginRecord {
  manifest: PluginManifest
  enabled: boolean
  installSource: 'local' | 'marketplace' | 'builtin' | 'github'
  installedAt: number
  updatedAt: number
  dirName: string
  repo?: string
  homepage?: string
  coverUrl?: string
}

export type PluginUpdateStatus = 'update-available' | 'up-to-date' | 'unsupported' | 'error'

export interface PluginUpdateCheckItem {
  pluginId: string
  currentVersion: string
  latestVersion?: string
  status: PluginUpdateStatus
  source?: 'marketplace' | 'github'
  homepageUrl?: string
  releaseUrl?: string
  newPermissions?: PluginPermission[]
  marketEntry?: MarketplacePluginEntry
  githubRepo?: string
  error?: string
}

export interface PluginUpdateCheckResponse {
  checkedAt: number
  items: Record<string, PluginUpdateCheckItem>
  marketplaceFromFallback: boolean
  marketplaceError?: string
}

export interface PluginBundle {
  manifest: PluginManifest
  mainCode: string
  stylesCss: string
}

export interface MarketplacePluginEntry extends PluginClassification {
  id: string
  name: string
  version: string
  description: string
  author: string
  repo?: string
  minAppVersion?: string
  permissions: PluginPermission[]
  homepage?: string
  zipUrl?: string
  manifestUrl?: string
  mainUrl?: string
  stylesUrl?: string
  coverUrl?: string
  bundledExampleId?: string
  stars?: number
  updatedAt?: string
  tags?: string[]
}

const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,62}$/
const SAFE_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function normalizeRelativeAsset(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
}

function isSafeRelativeAsset(filePath: string): boolean {
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(trimmed)) return false
  const parts = trimmed.split(/[/\\]+/)
  return parts.every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

export const PLUGIN_COVER_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp'
} as const

export function pluginCoverMime(filePath: string): string | undefined {
  const extension = filePath.split('.').at(-1)?.toLowerCase()
  return extension && Object.hasOwn(PLUGIN_COVER_TYPES, extension)
    ? PLUGIN_COVER_TYPES[extension as keyof typeof PLUGIN_COVER_TYPES]
    : undefined
}

export function validatePluginManifest(
  raw: unknown
): { ok: true; manifest: PluginManifest } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'manifest.json 必须是合法的 JSON 对象' }
  }
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  if (!SAFE_ID_RE.test(id)) {
    return { ok: false, error: '插件 id 必须由 2-63 位小写字母、数字或 ._- 组成' }
  }
  const name = typeof rec.name === 'string' ? rec.name.trim() : ''
  if (!name || name.length > 80) {
    return { ok: false, error: '插件 name 不能为空且不超过 80 个字符' }
  }
  const version = typeof rec.version === 'string' ? rec.version.trim() : ''
  if (!SAFE_SEMVER_RE.test(version)) {
    return { ok: false, error: '插件 version 必须符合语义化版本格式（如 1.0.0）' }
  }
  const description = typeof rec.description === 'string' ? rec.description.trim() : ''
  const author = typeof rec.author === 'string' ? rec.author.trim() : 'Community'
  const rawMain = typeof rec.main === 'string' ? rec.main.trim() : ''
  const main = rawMain ? normalizeRelativeAsset(rawMain) : 'main.js'
  if (!main || !isSafeRelativeAsset(main)) {
    return { ok: false, error: 'manifest.main 必须是安全的相对路径' }
  }
  const rawStyles = typeof rec.styles === 'string' ? rec.styles.trim() : ''
  const styles = rawStyles ? normalizeRelativeAsset(rawStyles) : undefined
  if (rawStyles && (!styles || !isSafeRelativeAsset(styles))) {
    return { ok: false, error: 'manifest.styles 必须是安全的相对路径' }
  }
  const rawCover = typeof rec.cover === 'string' ? rec.cover.trim() : ''
  const cover = rawCover ? normalizeRelativeAsset(rawCover) : ''
  if (rawCover && (!cover || !isSafeRelativeAsset(cover) || /[:?#%]/.test(cover) || !pluginCoverMime(cover) ||
      [main, styles].some((asset) => asset?.replace(/\\/g, '/').toLowerCase() === cover.toLowerCase()))) {
    return { ok: false, error: 'manifest.cover 必须是指向 PNG、JPEG 或 WebP 图片的相对路径' }
  }
  const categories = listedKeys(rec.categories, PLUGIN_CATEGORIES)
  const platforms = listedKeys(rec.platforms, PLUGIN_PLATFORMS)

  const siteProfiles: string[] = []
  if (rec.siteProfiles !== undefined) {
    if (!Array.isArray(rec.siteProfiles)) {
      return { ok: false, error: 'manifest.siteProfiles 必须是相对路径数组' }
    }
    if (rec.siteProfiles.length > 16) {
      return { ok: false, error: 'manifest.siteProfiles 最多包含 16 个画像文件' }
    }
    for (const item of rec.siteProfiles) {
      if (typeof item !== 'string' || !isSafeRelativeAsset(item) || !/\.json$/i.test(item.trim())) {
        return { ok: false, error: 'manifest.siteProfiles 只能包含安全的相对 .json 文件路径' }
      }
      const norm = item.trim().replace(/\\/g, '/')
      if (!siteProfiles.includes(norm)) siteProfiles.push(norm)
    }
  }

  const rawPerms = Array.isArray(rec.permissions) ? rec.permissions : []
  const permissions: PluginPermission[] = []
  for (const p of rawPerms) {
    if (typeof p === 'string' && ALL_PLUGIN_PERMISSIONS.has(p as PluginPermission)) {
      const perm = p as PluginPermission
      if (!permissions.includes(perm)) permissions.push(perm)
    } else {
      return { ok: false, error: `未知或不受支持的权限声明: ${String(p)}` }
    }
  }
  if (siteProfiles.length > 0 && !permissions.includes('sites:profile')) {
    return { ok: false, error: '声明 siteProfiles 时必须在 permissions 中包含 sites:profile' }
  }

  const homepage =
    typeof rec.homepage === 'string' && /^https?:\/\//i.test(rec.homepage.trim())
      ? rec.homepage.trim()
      : undefined
  const minAppVersion =
    typeof rec.minAppVersion === 'string' && rec.minAppVersion.trim()
      ? rec.minAppVersion.trim()
      : undefined

  return {
    ok: true,
    manifest: {
      id,
      name,
      version,
      description,
      author,
      ...(minAppVersion ? { minAppVersion } : {}),
      isDesktopOnly: Boolean(rec.isDesktopOnly),
      main,
      ...(styles ? { styles } : {}),
      ...(siteProfiles.length > 0 ? { siteProfiles } : {}),
      ...(cover ? { cover } : {}),
      ...(categories.length ? { categories } : {}),
      ...(platforms.length ? { platforms } : {}),
      permissions,
      ...(homepage ? { homepage } : {})
    }
  }
}

const RESERVED_SITE_PROFILES = new Set(['sphinx', 'docusaurus'])
const VALID_ENUM_MODES = new Set(['sitemap', 'search-json', 'nav-links', 'render-links'])
const VALID_BROWSER_MODES = new Set(['static', 'structure', 'auto', 'render'])

function cleanSelector(raw: unknown, label: string, required = false): string | undefined {
  if (raw === undefined) {
    if (required) throw new Error(`站点画像缺少必填选择器：${label}`)
    return undefined
  }
  if (typeof raw !== 'string') throw new Error(`站点画像选择器格式无效：${label}`)
  const trimmed = raw.trim()
  if (required && !trimmed) throw new Error(`站点画像选择器不能为空：${label}`)
  if (trimmed.length > 512) throw new Error(`站点画像选择器过长：${label}`)
  return trimmed || undefined
}

export function validateSiteProfile(
  raw: unknown
): { ok: true; profile: SiteProfile } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '站点画像文件必须是合法 JSON 对象' }
  }
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  if (!SAFE_ID_RE.test(id)) {
    return { ok: false, error: '站点画像 id 必须由 2-63 位小写字母、数字或 ._- 组成' }
  }
  if (RESERVED_SITE_PROFILES.has(id)) {
    return { ok: false, error: `第三方插件不能使用内置保留画像 id：${id}` }
  }
  try {
    const marker = cleanSelector(rec.marker, 'marker', true)!
    const body = cleanSelector(rec.body, 'body', true)!
    const remove = cleanSelector(rec.remove, 'remove')
    const tree = cleanSelector(rec.tree, 'tree')
    const sidebar = cleanSelector(rec.sidebar, 'sidebar')
    const next = cleanSelector(rec.next, 'next')
    const title = cleanSelector(rec.title, 'title')
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 80) : undefined

    const landingLinkSelector = cleanSelector(rec.landingLinkSelector, 'landingLinkSelector')
    const callouts = cleanSelector(rec.callouts, 'callouts')
    const mergeSidebar = rec.mergeSidebar === undefined ? undefined : Boolean(rec.mergeSidebar)

    let detect: SiteProfileDetect | undefined
    if (rec.detect !== undefined) {
      if (!rec.detect || typeof rec.detect !== 'object') {
        return { ok: false, error: '站点画像 detect 必须是对象' }
      }
      const d = rec.detect as Record<string, unknown>
      const all = Array.isArray(d.all)
        ? d.all.map((sel, i) => cleanSelector(sel, `detect.all[${i}]`, true)!).slice(0, 8)
        : undefined
      const fileExists = Array.isArray(d.fileExists)
        ? d.fileExists
            .map((f) => (typeof f === 'string' ? f.trim() : ''))
            .filter((f) => {
              if (!f || !isSafeRelativeAsset(f)) throw new Error(`detect.fileExists 路径无效：${f}`)
              return true
            })
            .slice(0, 4)
        : undefined
      if (all?.length || fileExists?.length) {
        detect = { ...(all?.length ? { all } : {}), ...(fileExists?.length ? { fileExists } : {}) }
      }
    }

    const parseOneEnum = (rawItem: unknown): SiteProfileEnum => {
      if (!rawItem || typeof rawItem !== 'object') {
        throw new Error('站点画像必须声明合法的 enum 枚举规则对象')
      }
      const enumRec = rawItem as Record<string, unknown>
      const enumMode = typeof enumRec.mode === 'string' ? enumRec.mode.trim() : ''
      if (!VALID_ENUM_MODES.has(enumMode)) {
        throw new Error(`不支持的站点枚举模式：${String(enumRec.mode)}`)
      }
      const cfg: SiteProfileEnum = { mode: enumMode as SiteProfileEnum['mode'] }
      if (cfg.mode === 'search-json') {
        const jsonPath = typeof enumRec.path === 'string' ? enumRec.path.trim() : ''
        const itemsKey = typeof enumRec.itemsKey === 'string' ? enumRec.itemsKey.trim() : ''
        const locationKey = typeof enumRec.locationKey === 'string' ? enumRec.locationKey.trim() : ''
        if (!jsonPath || !isSafeRelativeAsset(jsonPath)) {
          throw new Error('search-json 枚举缺少合法的相对 path')
        }
        if (!itemsKey || !locationKey) {
          throw new Error('search-json 枚举必须提供 itemsKey 与 locationKey')
        }
        cfg.path = jsonPath
        cfg.itemsKey = itemsKey
        cfg.locationKey = locationKey
        if (typeof enumRec.stripPrefix === 'string' && enumRec.stripPrefix.length > 0 && enumRec.stripPrefix.length <= 64) {
          cfg.stripPrefix = enumRec.stripPrefix
        }
        if (typeof enumRec.stripSuffix === 'string' && enumRec.stripSuffix.length > 0 && enumRec.stripSuffix.length <= 64) {
          cfg.stripSuffix = enumRec.stripSuffix
        }
      }
      if (typeof enumRec.pathPrefix === 'string' && enumRec.pathPrefix.trim()) {
        const prefix = enumRec.pathPrefix.trim()
        if (!prefix.startsWith('/') || prefix.includes('..')) {
          throw new Error('enum.pathPrefix 必须是以 / 开头的安全路径前缀')
        }
        cfg.pathPrefix = prefix
      }
      if (enumRec.excludePrefixes !== undefined) {
        if (!Array.isArray(enumRec.excludePrefixes) || enumRec.excludePrefixes.some((item) => typeof item !== 'string' || item.includes('..'))) {
          throw new Error('enum.excludePrefixes 必须是安全字符串数组')
        }
        cfg.excludePrefixes = enumRec.excludePrefixes.map((item) => item.trim()).filter(Boolean).slice(0, 32)
      }
      return cfg
    }

    const rawEnum = rec.enum
    let enumCfg: SiteProfileEnum | SiteProfileEnum[]
    if (Array.isArray(rawEnum)) {
      if (rawEnum.length === 0 || rawEnum.length > 4) {
        return { ok: false, error: 'enum 枚举回退链必须包含 1 到 4 个规则' }
      }
      enumCfg = rawEnum.map(parseOneEnum)
    } else {
      enumCfg = parseOneEnum(rawEnum)
    }

    let scope: SiteProfile['scope']
    if (rec.scope !== undefined) {
      if (!rec.scope || typeof rec.scope !== 'object') {
        return { ok: false, error: '站点画像 scope 必须是对象' }
      }
      const sc = rec.scope as Record<string, unknown>
      const meta = Array.isArray(sc.meta)
        ? sc.meta.filter((m): m is string => typeof m === 'string' && /^[a-z0-9_.:-]+$/i.test(m.trim())).map((m) => m.trim()).slice(0, 8)
        : undefined
      const switcherSelector = cleanSelector(sc.switcherSelector, 'scope.switcherSelector')
      scope = {
        ...(meta?.length ? { meta } : {}),
        ...(sc.langAttr !== undefined ? { langAttr: Boolean(sc.langAttr) } : {}),
        ...(switcherSelector ? { switcherSelector } : {})
      }
    }

    let browser: SiteProfileBrowser | undefined
    if (rec.browser !== undefined) {
      if (!rec.browser || typeof rec.browser !== 'object') {
        return { ok: false, error: '站点画像 browser 必须是对象' }
      }
      const b = rec.browser as Record<string, unknown>
      const bMode = typeof b.mode === 'string' ? b.mode.trim() : ''
      if (!VALID_BROWSER_MODES.has(bMode)) {
        return { ok: false, error: `不支持的 browser.mode：${String(b.mode)}` }
      }
      const readySelector = cleanSelector(b.readySelector, 'browser.readySelector')
      const expandSelector = cleanSelector(b.expandSelector, 'browser.expandSelector')
      const rawSettle = b.settleMs !== undefined ? Number(b.settleMs) : undefined
      const settleMs =
        rawSettle !== undefined && Number.isFinite(rawSettle)
          ? Math.max(0, Math.min(5000, Math.round(rawSettle)))
          : undefined
      browser = {
        mode: bMode as SiteProfileBrowserMode,
        ...(readySelector ? { readySelector } : {}),
        ...(expandSelector ? { expandSelector } : {}),
        ...(settleMs !== undefined ? { settleMs } : {})
      }
    }

    return {
      ok: true,
      profile: {
        id,
        ...(name ? { name } : {}),
        marker,
        ...(detect ? { detect } : {}),
        ...(landingLinkSelector ? { landingLinkSelector } : {}),
        body,
        ...(remove ? { remove } : {}),
        ...(callouts ? { callouts } : {}),
        ...(tree ? { tree } : {}),
        ...(sidebar ? { sidebar } : {}),
        ...(mergeSidebar !== undefined ? { mergeSidebar } : {}),
        ...(next ? { next } : {}),
        ...(title ? { title } : {}),
        ...(scope ? { scope } : {}),
        enum: enumCfg,
        ...(browser ? { browser } : {})
      }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function comparePluginSemver(a: string, b: string): number {
  const parse = (raw: string): { core: number[]; prerelease: string | null } => {
    const cleaned = raw.trim().replace(/^[vV]/, '')
    const [corePart, prePart] = cleaned.split('-', 2)
    const core = corePart.split('.').map((seg) => {
      const n = Number.parseInt(seg, 10)
      return Number.isNaN(n) ? 0 : n
    })
    while (core.length < 3) core.push(0)
    return { core, prerelease: prePart !== undefined && prePart !== '' ? prePart : null }
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] > pb.core[i] ? 1 : -1
  }
  if (pa.prerelease === null && pb.prerelease === null) return 0
  if (pa.prerelease === null) return 1
  if (pb.prerelease === null) return -1
  if (pa.prerelease === pb.prerelease) return 0
  return pa.prerelease > pb.prerelease ? 1 : -1
}

export function extractGithubRepoFromUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  const host = parsed.hostname.toLowerCase()
  if (host !== 'github.com' && host !== 'www.github.com') return null
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return null
  const [owner, rawRepo, third] = segments
  // Reject monorepo subdirectory URLs (/tree/..., /blob/...)
  if (third === 'tree' || third === 'blob') return null
  const repo = rawRepo.replace(/\.git$/i, '')
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null
  return `${owner}/${repo}`
}

export function resolvePluginHomepageUrl(input: { homepage?: string; repo?: string }): string | null {
  const homepage = typeof input.homepage === 'string' ? input.homepage.trim() : ''
  if (/^https?:\/\//i.test(homepage)) return homepage
  const repo = typeof input.repo === 'string' ? input.repo.trim() : ''
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return `https://github.com/${repo}`
  }
  return null
}
