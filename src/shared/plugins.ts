export type PluginPermission =
  | 'ui:popover'
  | 'ui:panel'
  | 'ui:styles'
  | 'ui:commands'
  | 'markdown:transform'
  | 'notes:export'
  | 'network:fetch'
  | 'ai:chat'
  | 'ai:vision'
  | 'library:read'
  | 'notes:write'
  | 'reader:control'
  | 'sites:profile'
  | 'comics:source'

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
    description: '经由宿主免 CORS 代理请求外部接口或本地服务（支持自定义超时与二进制回传）'
  },
  'ai:chat': {
    label: 'AI 伴读能力调用（不含明文密钥）',
    description: '通过宿主安全网关发起同步或流式问答补全，无法读取 API Key'
  },
  'ai:vision': {
    label: 'AI 视觉识图调用（不含明文密钥）',
    description: '允许在 AI 请求中附带截图或图片，走宿主视觉模型路由，无法读取 API Key'
  },
  'library:read': {
    label: '书库与全文只读访问',
    description: '读取书架文档列表、文档正文内容、检索索引片段与笔记列表'
  },
  'notes:write': {
    label: '笔记创建与编辑',
    description: '在文档中新建、修改或删除阅读笔记与批注高亮'
  },
  'reader:control': {
    label: '阅读器导航与事件订阅',
    description: '打开文档、跳转页码/笔记/文本位置，并监听打开文档、划词与笔记变更事件'
  },
  'sites:profile': {
    label: '文档站框架画像扩展',
    description: '挂载额外文档站框架画像，在桌面端与 Android 端导入时运行适配器 .js 脚本以识别、枚举与提取正文'
  },
  'comics:source': {
    label: '在线漫画图源扩展',
    description: '挂载在线漫画图源并在隔离沙盒中运行 adapter.js 适配器脚本以识别链接、解析目录与拉取章节；认证凭据由宿主安全隔离存储，适配器不可读取明文密钥'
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

export interface SiteProfile {
  id: string
  name?: string
  marker: string
  body: string
  remove?: string
  callouts?: string
  tree?: string
  sidebar?: string
  next?: string
  title?: string
  browser?: SiteProfileBrowser
  adapter: string
  adapterCode?: string
}

export interface ComicSourceAuthField {
  key: string
  label: string
  type?: 'text' | 'password' | 'textarea'
  secret?: boolean
  placeholder?: string
  required?: boolean
}

export interface ComicSourceProfile {
  id: string
  name?: string
  urlPatterns: string[]
  adapter: string
  adapterCode?: string
  authFields?: ComicSourceAuthField[]
  defaultDirection?: 'rtl' | 'ltr'
  rateLimitMs?: number
  headers?: Record<string, string>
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
  comicSources?: string[]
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

function validateRelativeJsonAssetList(
  raw: unknown,
  field: 'siteProfiles' | 'comicSources',
  noun: string
): { ok: true; items: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, items: [] }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `manifest.${field} 必须是相对路径数组` }
  }
  if (raw.length > 16) {
    return { ok: false, error: `manifest.${field} 最多包含 16 个${noun}` }
  }
  const items: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !isSafeRelativeAsset(item) || !/\.json$/i.test(item.trim())) {
      return { ok: false, error: `manifest.${field} 只能包含安全的相对 .json 文件路径` }
    }
    const norm = item.trim().replace(/\\/g, '/')
    if (!items.includes(norm)) items.push(norm)
  }
  return { ok: true, items }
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

  const siteProfilesRes = validateRelativeJsonAssetList(rec.siteProfiles, 'siteProfiles', '画像文件')
  if (!siteProfilesRes.ok) return siteProfilesRes
  const siteProfiles = siteProfilesRes.items

  const comicSourcesRes = validateRelativeJsonAssetList(rec.comicSources, 'comicSources', '图源文件')
  if (!comicSourcesRes.ok) return comicSourcesRes
  const comicSources = comicSourcesRes.items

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
  if (comicSources.length > 0 && !permissions.includes('comics:source')) {
    return { ok: false, error: '声明 comicSources 时必须在 permissions 中包含 comics:source' }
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
      ...(comicSources.length > 0 ? { comicSources } : {}),
      ...(cover ? { cover } : {}),
      ...(categories.length ? { categories } : {}),
      ...(platforms.length ? { platforms } : {}),
      permissions,
      ...(homepage ? { homepage } : {})
    }
  }
}

const RESERVED_SITE_PROFILES = new Set(['sphinx'])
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

    if (typeof rec.adapter !== 'string' || !isSafeRelativeAsset(rec.adapter) || !/\.js$/i.test(rec.adapter.trim())) {
      return { ok: false, error: '站点画像必须声明安全的相对 .js 适配器路径（adapter）' }
    }
    const adapter = rec.adapter.trim().replace(/\\/g, '/')
    const callouts = cleanSelector(rec.callouts, 'callouts')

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
        body,
        ...(remove ? { remove } : {}),
        ...(callouts ? { callouts } : {}),
        ...(tree ? { tree } : {}),
        ...(sidebar ? { sidebar } : {}),
        ...(next ? { next } : {}),
        ...(title ? { title } : {}),
        ...(browser ? { browser } : {}),
        adapter
      }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

const SAFE_AUTH_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/
const VALID_AUTH_FIELD_TYPES = new Set(['text', 'password', 'textarea'])

function parseComicSourceAuthFields(raw: unknown): ComicSourceAuthField[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error('漫画图源 authFields 必须是数组')
  if (raw.length > 16) throw new Error('漫画图源 authFields 最多包含 16 个字段')
  const seenKeys = new Set<string>()
  const fields: ComicSourceAuthField[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('漫画图源 authFields 每项必须是对象')
    }
    const f = item as Record<string, unknown>
    const key = typeof f.key === 'string' ? f.key.trim() : ''
    if (!SAFE_AUTH_KEY_RE.test(key)) {
      throw new Error(`漫画图源 authFields.key 无效：${String(f.key)}`)
    }
    if (seenKeys.has(key)) {
      throw new Error(`漫画图源 authFields.key 重复：${key}`)
    }
    seenKeys.add(key)
    const label = typeof f.label === 'string' ? f.label.trim() : ''
    if (!label || label.length > 80) {
      throw new Error(`漫画图源 authFields.label 不能为空且不超过 80 个字符：${key}`)
    }
    let type: ComicSourceAuthField['type']
    if (f.type !== undefined) {
      const rawType = typeof f.type === 'string' ? f.type.trim() : ''
      if (!VALID_AUTH_FIELD_TYPES.has(rawType)) {
        throw new Error(`不支持的 authFields.type：${String(f.type)}`)
      }
      type = rawType as ComicSourceAuthField['type']
    }
    const secret = typeof f.secret === 'boolean' ? f.secret : undefined
    let placeholder: string | undefined
    if (f.placeholder !== undefined) {
      if (typeof f.placeholder !== 'string') throw new Error(`authFields.placeholder 必须是字符串：${key}`)
      const trimmed = f.placeholder.trim().slice(0, 160)
      if (trimmed) placeholder = trimmed
    }
    const required = typeof f.required === 'boolean' ? f.required : undefined
    fields.push({
      key,
      label,
      ...(type ? { type } : {}),
      ...(secret !== undefined ? { secret } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(required !== undefined ? { required } : {})
    })
  }
  return fields
}

function parseComicSourceHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('漫画图源 headers 必须是键值对象')
  }
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > 16) throw new Error('漫画图源 headers 最多包含 16 项')
  const headers: Record<string, string> = {}
  for (const [k, v] of entries) {
    const key = k.trim()
    if (!key || /[\r\n:]/.test(key) || typeof v !== 'string' || /[\r\n]/.test(v)) {
      throw new Error(`漫画图源 headers 包含无效请求头：${k}`)
    }
    headers[key] = v.trim()
  }
  return headers
}

/**
 * Validate a plugin comic source profile JSON object (matching validateSiteProfile).
 */
export function validateComicSourceProfile(
  raw: unknown
): { ok: true; profile: ComicSourceProfile } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '漫画图源配置文件必须是合法 JSON 对象' }
  }
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  if (!SAFE_ID_RE.test(id)) {
    return { ok: false, error: '漫画图源 id 必须由 2-63 位小写字母、数字或 ._- 组成' }
  }
  if (rec.name !== undefined && typeof rec.name !== 'string') {
    return { ok: false, error: '漫画图源 name 必须是字符串' }
  }
  const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 80) : undefined

  if (!Array.isArray(rec.urlPatterns) || rec.urlPatterns.length === 0) {
    return { ok: false, error: '漫画图源 urlPatterns 必须是非空字符串数组' }
  }
  if (rec.urlPatterns.length > 16) {
    return { ok: false, error: '漫画图源 urlPatterns 最多包含 16 条规则' }
  }
  const urlPatterns: string[] = []
  for (const item of rec.urlPatterns) {
    if (typeof item !== 'string') {
      return { ok: false, error: '漫画图源 urlPatterns 每一项必须是字符串' }
    }
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 512) {
      return { ok: false, error: '漫画图源 urlPatterns 规则不能为空且不超过 512 个字符' }
    }
    try {
      // Validate regex syntax eagerly so bad patterns fail at profile load time
      void new RegExp(trimmed)
    } catch {
      return { ok: false, error: `漫画图源 urlPatterns 包含无效正则表达式：${trimmed}` }
    }
    if (!urlPatterns.includes(trimmed)) urlPatterns.push(trimmed)
  }

  if (typeof rec.adapter !== 'string' || !isSafeRelativeAsset(rec.adapter) || !/\.js$/i.test(rec.adapter.trim())) {
    return { ok: false, error: '漫画图源必须声明安全的相对 .js 适配器路径（adapter）' }
  }
  const adapter = rec.adapter.trim().replace(/\\/g, '/')

  let defaultDirection: 'rtl' | 'ltr' | undefined
  if (rec.defaultDirection !== undefined) {
    if (rec.defaultDirection !== 'rtl' && rec.defaultDirection !== 'ltr') {
      return { ok: false, error: `不支持的 defaultDirection：${String(rec.defaultDirection)}` }
    }
    defaultDirection = rec.defaultDirection
  }

  let rateLimitMs: number | undefined
  if (rec.rateLimitMs !== undefined) {
    if (typeof rec.rateLimitMs !== 'number' || !Number.isFinite(rec.rateLimitMs) || rec.rateLimitMs < 0) {
      return { ok: false, error: '漫画图源 rateLimitMs 必须是非负有限数字' }
    }
    rateLimitMs = Math.min(60000, Math.round(rec.rateLimitMs))
  }

  try {
    const authFields = parseComicSourceAuthFields(rec.authFields)
    const headers = parseComicSourceHeaders(rec.headers)
    return {
      ok: true,
      profile: {
        id,
        ...(name ? { name } : {}),
        urlPatterns,
        adapter,
        ...(authFields ? { authFields } : {}),
        ...(defaultDirection ? { defaultDirection } : {}),
        ...(rateLimitMs !== undefined ? { rateLimitMs } : {}),
        ...(headers ? { headers } : {})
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
