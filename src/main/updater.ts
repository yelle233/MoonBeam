import type { ContributorInfo, ReleaseAssetInfo, UpdateCheckResult } from '../shared/types'
import { systemFetch } from './netFetch'
import { CORE_CONTRIBUTORS, RELEASES_URL } from '../shared/contributors'

export const CONTRIBUTORS_API_URL =
  'https://api.github.com/repos/yelle233/MoonBeam/contributors?per_page=30'

function normalizeVersionParts(raw: string): number[] {
  const cleaned = raw.trim().replace(/^v/i, '').split(/[-+]/)[0] ?? ''
  if (!cleaned) return [0, 0, 0]
  return cleaned.split('.').map((seg) => {
    const n = Number.parseInt(seg, 10)
    return Number.isFinite(n) && n >= 0 ? n : 0
  })
}

/**
 * Compares two semantic version strings (`v1.0.4` vs `1.0.5`), returning `> 0` if `a > b`.
 */
export function compareSemver(a: string, b: string): number {
  const pa = normalizeVersionParts(a)
  const pb = normalizeVersionParts(b)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

type RawReleaseAsset = {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
  sha256?: unknown
}

function normalizeReleaseAssets(assets: RawReleaseAsset[]): ReleaseAssetInfo[] {
  return assets
    .filter(
      (a): a is { name: string; browser_download_url: string; size?: unknown; sha256?: unknown } =>
        typeof a?.name === 'string' &&
        typeof a.browser_download_url === 'string' &&
        /^https?:\/\//i.test(a.browser_download_url) &&
        !/\.blockmap$/i.test(a.name) &&
        !/\.ya?ml$/i.test(a.name)
    )
    .map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0,
      ...(typeof a.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(a.sha256.trim())
        ? { sha256: a.sha256.trim().toLowerCase() }
        : {})
    }))
}

export function selectPlatformReleaseAsset(
  assets: RawReleaseAsset[],
  platform: string,
  arch: string
): ReleaseAssetInfo | null {
  const valid = normalizeReleaseAssets(assets)
  if (valid.length === 0) return null

  if (platform === 'win32') {
    return (
      valid.find((a) => /\.exe$/i.test(a.name)) ??
      valid.find((a) => /\.msi$/i.test(a.name)) ??
      null
    )
  }

  if (platform === 'darwin') {
    const isArm = arch === 'arm64'
    if (isArm) {
      return (
        valid.find((a) => /arm64.*\.dmg$/i.test(a.name)) ??
        valid.find((a) => /\.dmg$/i.test(a.name) && !/x64|intel|x86_64/i.test(a.name)) ??
        valid.find((a) => /arm64.*\.zip$/i.test(a.name)) ??
        null
      )
    }
    return (
      valid.find((a) => /(x64|intel|x86_64).*\.dmg$/i.test(a.name)) ??
      valid.find((a) => /\.dmg$/i.test(a.name) && !/arm64/i.test(a.name)) ??
      null
    )
  }

  if (platform === 'linux') {
    return (
      valid.find((a) => /\.deb$/i.test(a.name)) ??
      valid.find((a) => /\.AppImage$/i.test(a.name)) ??
      null
    )
  }

  if (platform === 'android') {
    return valid.find((a) => /\.apk$/i.test(a.name)) ?? null
  }

  return null
}

/**
 * Selects the best asset for in-app automated installation (#73).
 * On macOS this prefers the architecture-matched `.zip` archive (for clean `ditto`
 * extraction and atomic `.app` replacement) before falling back to `.dmg`.
 */
export function selectAutoUpdateAsset(
  assets: RawReleaseAsset[],
  platform: string,
  arch: string
): ReleaseAssetInfo | null {
  if (platform === 'darwin') {
    const valid = normalizeReleaseAssets(assets)
    const isArm = arch === 'arm64'
    const zipMatch = isArm
      ? valid.find((a) => /arm64.*\.zip$/i.test(a.name)) ??
        valid.find((a) => /\.zip$/i.test(a.name) && !/x64|intel|x86_64/i.test(a.name))
      : valid.find((a) => /(x64|intel|x86_64).*\.zip$/i.test(a.name)) ??
        valid.find((a) => /\.zip$/i.test(a.name) && !/arm64/i.test(a.name))
    if (zipMatch) return zipMatch
  }
  return selectPlatformReleaseAsset(assets, platform, arch)
}

function describeUpdateHttpError(resp: Response): string {
  const retryAfter = resp.headers.get('retry-after')
  const now = Date.now()
  const retryAt = retryAfter && /^\d+$/.test(retryAfter)
    ? now + Number(retryAfter) * 1000
    : retryAfter && /^[A-Za-z]{3},/.test(retryAfter) ? Date.parse(retryAfter) : NaN
  const retryDate = new Date(retryAt)
  if (resp.status === 429 || (resp.status === 403 && Number.isFinite(retryDate.getTime()))) {
    if (retryDate.getTime() > now) {
      return `更新请求受限，可于本地时间 ${retryDate.toLocaleString('zh-CN', { hour12: false })} 后重试。`
    }
    return '更新请求受限，请稍后重试。'
  }
  if (resp.status === 403) return '更新请求被拒绝 (HTTP 403)。'
  return `检查更新失败 (HTTP ${resp.status})，可稍后重试。`
}

// A missing or unreadable manifest must not hide an update confirmed by the tag.
async function readReleaseDetails(
  tag: string, platform: string, arch: string, fetchImpl: typeof fetch, signal: AbortSignal
) {
  try {
    const resp = await fetchImpl(`${RELEASES_URL}/download/${tag}/latest.json`, {
      method: 'GET', headers: { Accept: 'application/json' }, signal
    })
    if (!resp.ok) {
      await resp.body?.cancel()
      return {}
    }
    const data = (await resp.json()) as {
      tag_name?: unknown
      name?: unknown
      body?: unknown
      published_at?: unknown
      assets?: RawReleaseAsset[]
    } | null
    if (data?.tag_name !== tag || !Array.isArray(data.assets)) return {}
    return {
      releaseName: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : tag,
      releaseNotes: typeof data.body === 'string' ? data.body.trim().slice(0, 1800) : '',
      publishedAt: typeof data.published_at === 'string' ? data.published_at : undefined,
      asset: selectPlatformReleaseAsset(data.assets, platform, arch),
      installAsset: selectAutoUpdateAsset(data.assets, platform, arch)
    }
  } catch {
    return {}
  }
}

export async function checkLatestRelease(params: {
  currentVersion: string
  platform?: string
  arch?: string
  fetchImpl?: typeof fetch
}): Promise<UpdateCheckResult> {
  const {
    currentVersion,
    platform = process.platform,
    arch = process.arch,
    fetchImpl = systemFetch
  } = params

  const checkedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)

  try {
    const page = await fetchImpl(`${RELEASES_URL}/latest`, { method: 'HEAD', signal: controller.signal })
    const prefix = `${RELEASES_URL}/tag/`
    const tag = page.url.startsWith(prefix) ? page.url.slice(prefix.length) : ''
    const match = /^v?(\d+\.\d+\.\d+)$/.exec(tag)
    if (!page.ok || !match) {
      return {
        status: 'error', currentVersion, checkedAt, htmlUrl: RELEASES_URL,
        error: page.ok ? '无法从最新稳定版发布页确认版本号。' : describeUpdateHttpError(page)
      }
    }

    const latestVersion = match[1]
    const release = { currentVersion, latestVersion, releaseName: tag, htmlUrl: page.url, checkedAt }
    if (compareSemver(latestVersion, currentVersion) <= 0) return { ...release, status: 'up-to-date' }

    const details = await readReleaseDetails(tag, platform, arch, fetchImpl, controller.signal)
    return { ...release, ...details, status: 'update-available' }
  } catch (err) {
    return {
      status: 'error',
      currentVersion,
      htmlUrl: RELEASES_URL,
      checkedAt,
      error: `无法连接到更新服务器：${err instanceof Error ? err.message : String(err)}`
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fetches live repository contributors from the GitHub API, filtering out bots
 * and falling back to bundled `CORE_CONTRIBUTORS` when offline or rate-limited.
 */
export async function fetchRepoContributors(params?: {
  currentVersion?: string
  fetchImpl?: typeof fetch
  apiUrl?: string
}): Promise<{ list: ContributorInfo[]; fromNetwork: boolean }> {
  const {
    currentVersion = '1.0.0',
    fetchImpl = systemFetch,
    apiUrl = CONTRIBUTORS_API_URL
  } = params ?? {}

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)

  try {
    const resp = await fetchImpl(apiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `MoonBeam/${currentVersion}`
      },
      signal: controller.signal
    })
    if (!resp.ok) {
      return { list: [...CORE_CONTRIBUTORS], fromNetwork: false }
    }
    const raw = await resp.json().catch(() => null)
    if (!Array.isArray(raw)) {
      return { list: [...CORE_CONTRIBUTORS], fromNetwork: false }
    }
    const parsed: ContributorInfo[] = []
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const login = typeof entry.login === 'string' ? entry.login.trim() : ''
      const type = typeof entry.type === 'string' ? entry.type : ''
      if (!login || type === 'Bot' || /\[bot\]$/i.test(login)) continue
      const htmlUrl =
        typeof entry.html_url === 'string' && /^https:\/\//i.test(entry.html_url)
          ? entry.html_url
          : `https://github.com/${encodeURIComponent(login)}`
      parsed.push({
        login,
        role: '',
        url: htmlUrl
      })
    }
    if (parsed.length === 0) {
      return { list: [...CORE_CONTRIBUTORS], fromNetwork: false }
    }
    return { list: parsed, fromNetwork: true }
  } catch {
    return { list: [...CORE_CONTRIBUTORS], fromNetwork: false }
  } finally {
    clearTimeout(timer)
  }
}
