import type { ReleaseAssetInfo, UpdateCheckResult } from '../shared/types'
import { RELEASES_URL } from '../shared/contributors'

export const LATEST_RELEASE_API_URL =
  'https://api.github.com/repos/yelle233/MoonBeam/releases/latest'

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

export function selectPlatformReleaseAsset(
  assets: Array<{ name?: unknown; browser_download_url?: unknown; size?: unknown }>,
  platform: string,
  arch: string
): ReleaseAssetInfo | null {
  const valid = assets
    .filter(
      (a): a is { name: string; browser_download_url: string; size?: number } =>
        typeof a.name === 'string' &&
        typeof a.browser_download_url === 'string' &&
        /^https?:\/\//i.test(a.browser_download_url) &&
        !/\.blockmap$/i.test(a.name) &&
        !/\.ya?ml$/i.test(a.name)
    )
    .map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: typeof a.size === 'number' ? a.size : 0
    }))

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

  return null
}

export async function checkLatestRelease(params: {
  currentVersion: string
  platform?: string
  arch?: string
  fetchImpl?: typeof fetch
  releaseApiUrl?: string
}): Promise<UpdateCheckResult> {
  const {
    currentVersion,
    platform = process.platform,
    arch = process.arch,
    fetchImpl = fetch,
    releaseApiUrl = LATEST_RELEASE_API_URL
  } = params

  const checkedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)

  try {
    const resp = await fetchImpl(releaseApiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `MoonBeam/${currentVersion}`
      },
      signal: controller.signal
    })

    if (!resp.ok) {
      const msg =
        resp.status === 403 || resp.status === 429
          ? 'GitHub API 请求频率受限，请稍后再试或直接前往 Releases 页面查看。'
          : `检查更新失败 (HTTP ${resp.status})，可稍后重试。`
      return {
        status: 'error',
        currentVersion,
        htmlUrl: RELEASES_URL,
        checkedAt,
        error: msg
      }
    }

    const data = (await resp.json().catch(() => null)) as {
      tag_name?: unknown
      name?: unknown
      body?: unknown
      html_url?: unknown
      published_at?: unknown
      assets?: Array<{ name?: unknown; browser_download_url?: unknown; size?: unknown }>
    } | null

    const rawTag = typeof data?.tag_name === 'string' ? data.tag_name.trim() : ''
    const latestVersion = rawTag.replace(/^v/i, '')
    if (!latestVersion) {
      return {
        status: 'error',
        currentVersion,
        htmlUrl: RELEASES_URL,
        checkedAt,
        error: '未在 GitHub Release 中读取到有效版本号。'
      }
    }

    const htmlUrl =
      typeof data?.html_url === 'string' && /^https?:\/\//i.test(data.html_url)
        ? data.html_url
        : RELEASES_URL
    const releaseName = typeof data?.name === 'string' ? data.name.trim() : `v${latestVersion}`
    const releaseNotes = typeof data?.body === 'string' ? data.body.trim().slice(0, 1800) : ''
    const publishedAt = typeof data?.published_at === 'string' ? data.published_at : undefined
    const asset = Array.isArray(data?.assets)
      ? selectPlatformReleaseAsset(data.assets, platform, arch)
      : null

    if (compareSemver(latestVersion, currentVersion) > 0) {
      return {
        status: 'update-available',
        currentVersion,
        latestVersion,
        releaseName,
        releaseNotes,
        publishedAt,
        htmlUrl,
        asset,
        checkedAt
      }
    }

    return {
      status: 'up-to-date',
      currentVersion,
      latestVersion,
      releaseName,
      releaseNotes,
      publishedAt,
      htmlUrl,
      asset,
      checkedAt
    }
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
