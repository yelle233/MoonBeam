export type PluginPermission =
  | 'ui:popover'
  | 'ui:panel'
  | 'ui:styles'
  | 'ui:commands'
  | 'markdown:transform'
  | 'notes:export'
  | 'network:fetch'
  | 'ai:chat'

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
  }
}

export const ALL_PLUGIN_PERMISSIONS = new Set<PluginPermission>(
  Object.keys(PLUGIN_PERMISSION_META) as PluginPermission[]
)

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author: string
  minAppVersion?: string
  isDesktopOnly?: boolean
  main?: string
  styles?: string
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

export interface MarketplacePluginEntry {
  id: string
  name: string
  version: string
  description: string
  author: string
  repo?: string
  minAppVersion?: string
  isDesktopOnly?: boolean
  permissions: PluginPermission[]
  homepage?: string
  zipUrl?: string
  manifestUrl?: string
  mainUrl?: string
  stylesUrl?: string
  bundledExampleId?: string
  stars?: number
  updatedAt?: string
  tags?: string[]
}

const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,62}$/
const SAFE_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function isSafeRelativeAsset(filePath: string): boolean {
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(trimmed)) return false
  const parts = trimmed.split(/[/\\]+/)
  return parts.every((seg) => seg !== '' && seg !== '.' && seg !== '..')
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
  const main = typeof rec.main === 'string' && rec.main.trim() ? rec.main.trim() : 'main.js'
  if (!isSafeRelativeAsset(main)) {
    return { ok: false, error: 'manifest.main 必须是安全的相对路径' }
  }
  const styles = typeof rec.styles === 'string' && rec.styles.trim() ? rec.styles.trim() : undefined
  if (styles && !isSafeRelativeAsset(styles)) {
    return { ok: false, error: 'manifest.styles 必须是安全的相对路径' }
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
      permissions,
      ...(homepage ? { homepage } : {})
    }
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
