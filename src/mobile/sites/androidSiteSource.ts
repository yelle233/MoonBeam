import type { SiteRenderFn, SiteRenderRequest, SiteRenderResult, SiteResource, SiteSource } from '../../shared/sites/platform'
import { decodeUtf8 } from '../../shared/sites/platform'
import { detectImageMime, imageExtension } from '../../shared/sites/siteImage'
import { downloadSlots, limitActive } from '../../shared/sites/importConcurrency'
import { encodePath, inScope, relativePath, resolveSiteRef, safePath } from '../../shared/sites/siteUrl'
import { decodeBase64 } from './webSitePlatform'

export type NativeInvoke = <T = unknown>(method: string, args?: unknown[]) => Promise<T>

export interface AndroidSourceContext {
  taskId: string
  invokeNative: NativeInvoke
  signal?: AbortSignal
}

interface NativeFetchResult {
  status: number
  notModified?: boolean
  stamp?: string
  contentType?: string | null
  bytesBase64?: string
  finalUrl: string
  errorCode?: string
}

type RequestKind = 'page' | 'entry' | 'sitemap' | 'origin-image' | 'external-image'

const MAX_RESOURCE_BYTES = 16 * 1024 * 1024

function withCode(error: Error, code: string): Error & { code: string } {
  return Object.assign(error, { code })
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code
}

const isNotFound = (error: unknown) => errorCode(error) === 'ENOENT'

/** Same origin key the native fetcher uses: lowercase scheme and host, default ports omitted. */
export function originOf(url: URL): string {
  return url.origin
}

/** Mirrors the scope root computed by httpSiteSource: strip a trailing page name, keep a trailing slash. */
export function scopeRootOf(input: string): URL {
  const raw = new URL(input)
  if (!['http:', 'https:'].includes(raw.protocol) || raw.username || raw.password || !safePath(raw)) {
    throw new Error('请输入 HTTP(S) 文档站地址')
  }
  raw.hash = ''
  raw.search = ''
  const root = new URL(raw)
  root.pathname = root.pathname.replace(/[^/]+\.html?$/i, '').replace(/\/?$/, '/')
  return root
}

function rootOfUrl(url: URL): URL {
  const next = new URL(url)
  next.hash = ''
  next.search = ''
  next.pathname = next.pathname.replace(/[^/]+\.html?$/i, '').replace(/\/?$/, '/')
  return next
}

function isSitemapHtml(bytes: Uint8Array): boolean {
  return /^\s*(?:<!doctype html|<html)\b/i.test(decodeUtf8(bytes.subarray(0, Math.min(256, bytes.length))))
}

/**
 * Builds a DocSite source whose network I/O runs in Kotlin (`site-http:fetch`). Scope and origin rules stay here,
 * matching bindHttpScope in src/main/sites/siteSource.ts, so the shared engine sees the same results as Desktop.
 */
export function createAndroidSiteSource(root: URL, ctx: AndroidSourceContext, rawEntry?: URL): SiteSource {
  const origin = originOf(root)
  const transport = limitActive(downloadSlots)

  const pageAllowed = (url: URL) => inScope(root, url)
  // Entry pages may move across origins (docs.old -> www.docs.new), but never down from HTTPS.
  const entryRedirectAllowed = (url: URL) =>
    ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && safePath(url) &&
    !(root.protocol === 'https:' && url.protocol !== 'https:')
  const noSlash = root.pathname.length > 1 ? new URL(root.href.slice(0, -1)) : null
  const originImageAllowed = (url: URL) =>
    url.origin === root.origin && !url.username && !url.password && safePath(url)
  // A pasted page other than index.html is the entry point, as customEntry is on Desktop.
  const customEntry = Boolean(rawEntry) &&
    rawEntry!.pathname !== root.pathname &&
    rawEntry!.pathname !== `${root.pathname}index.html`

  async function request(
    target: URL,
    label: string,
    method: 'GET' | 'HEAD',
    stamp: string | undefined,
    kind: RequestKind,
    allowed: (url: URL) => boolean,
    priority = 1,
  ): Promise<SiteResource> {
    return transport(async () => {
      if (ctx.signal?.aborted) throw ctx.signal.reason
      if (!allowed(target)) throw withCode(new Error('请求超出文档站来源或路径范围'), 'ERR_OUT_OF_SCOPE')
      const sameOriginKind = kind !== 'external-image' && kind !== 'entry'
      const res = await ctx.invokeNative<NativeFetchResult>('site-http:fetch', [{
        taskId: ctx.taskId,
        url: target.href,
        method,
        stamp: stamp ?? null,
        maxBytes: MAX_RESOURCE_BYTES,
        explicitLanOrigin: kind === 'external-image' ? null : origin,
        sameOriginOnly: sameOriginKind,
        allowedOrigin: sameOriginKind ? origin : null,
        noDowngrade: kind === 'entry' && target.protocol === 'https:',
        referer: root.href,
      }])
      if (res.notModified || res.status === 304) return { stamp: res.stamp ?? stamp ?? '' }
      if (res.status === 404 || res.status === 410 || res.errorCode === 'ENOENT') {
        throw withCode(new Error(`无法读取 ${label}（HTTP ${res.status}）`), 'ENOENT')
      }
      if (res.status < 200 || res.status > 299) throw new Error(`无法读取 ${label}（HTTP ${res.status}）`)
      const finalUrl = new URL(res.finalUrl)
      if (!allowed(finalUrl)) throw withCode(new Error('请求超出文档站来源或路径范围'), 'ERR_OUT_OF_SCOPE')
      if (method === 'HEAD') {
        return { stamp: '', basePath: relativePath(root, finalUrl) }
      }
      const bytes = decodeBase64(res.bytesBase64 ?? '')
      const isImageKind = kind === 'origin-image' || kind === 'external-image'
      let imageMime: string | undefined
      let imageExt: string | undefined
      if (isImageKind) {
        const declared = (res.contentType ?? '').toLowerCase()
        const probed = detectImageMime(bytes)
        if (!probed || (declared && !declared.startsWith('image/') && declared !== 'application/octet-stream')) {
          throw new Error(`不是图片：${label}`)
        }
        imageMime = probed
        imageExt = imageExtension(probed, bytes)
      }
      const validatorStamp = res.stamp ?? ''
      return {
        bytes: stamp !== undefined && validatorStamp === stamp ? undefined : bytes,
        stamp: validatorStamp,
        ...(isImageKind
          ? { imageExt, imageMime }
          : { basePath: relativePath(root, finalUrl) }),
      }
    }, priority)
  }

  const defaultRead = (p: string, stamp?: string) => {
    const target = new URL(encodePath(p), root)
    return request(target, p, 'GET', stamp, 'page', pageAllowed)
  }

  // Redirects that leave the scope root rebind the source, the same as fetchEntryWithRedirect on Desktop.
  async function fetchEntryWithRedirect(target: URL): Promise<{ source: SiteSource; resource: SiteResource }> {
    if (!entryRedirectAllowed(target)) throw withCode(new Error('请求超出文档站来源或路径范围'), 'ERR_OUT_OF_SCOPE')
    const label = relativePath(root, target) || 'index.html'
    const resource = await request(target, label, 'GET', undefined, 'entry', entryRedirectAllowed)
    const finalHref = resource.stamp ? finalUrlFromStamp(resource.stamp) ?? target.href : target.href
    const finalUrl = new URL(finalHref)
    const nextRoot = rootOfUrl(finalUrl)
    if (nextRoot.href === root.href) return { source: self, resource }
    return {
      source: createAndroidSiteSource(nextRoot, ctx),
      resource: { ...resource, basePath: relativePath(nextRoot, finalUrl) || 'index.html' },
    }
  }

  const self: SiteSource = {
    root: root.href,
    async openEntry() {
      const candidates = customEntry
        ? [rawEntry!, new URL('index.html', root), root]
        : [new URL('index.html', root), root, ...(noSlash ? [noSlash] : [])]
      let lastError: unknown
      for (const target of candidates) {
        try {
          return await fetchEntryWithRedirect(target)
        } catch (error) {
          lastError = error
          if (!isNotFound(error)) throw error
        }
      }
      throw lastError
    },
    // Mirrors Desktop rebase(): re-root the scope at a child path on the same origin.
    rebase(pathname: string) {
      const next = new URL(pathname, root)
      next.hash = ''
      next.search = ''
      next.pathname = next.pathname.replace(/[^/]+\.html?$/i, '').replace(/\/?$/, '/')
      if (next.origin !== root.origin || next.username || next.password || !safePath(next)) {
        throw withCode(new Error('请求超出文档站来源或路径范围'), 'ERR_OUT_OF_SCOPE')
      }
      return createAndroidSiteSource(next, ctx)
    },
    async followEntryRedirect(href: string, fromHref?: string) {
      const target = new URL(href, fromHref ? new URL(fromHref) : root)
      target.hash = ''
      return fetchEntryWithRedirect(target)
    },
    resolve: (page, href) => resolveSiteRef(root, page, href),
    read: defaultRead,
    async exists(p: string) {
      try {
        await request(new URL(encodePath(p), root), p, 'HEAD', undefined, 'page', pageAllowed)
        return true
      } catch (error) {
        if (isNotFound(error)) return false
        throw error
      }
    },
    async probe(p: string) {
      try {
        const res = await request(new URL(encodePath(p), root), p, 'HEAD', undefined, 'page', pageAllowed)
        return res.basePath || p
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    // The sitemap may sit above the docs mount, but only the fixed `sitemap.xml` names on the selected origin.
    async readSitemap(childUrl?: string) {
      if (childUrl) {
        const target = new URL(childUrl, root)
        if (target.origin !== root.origin || target.username || target.password || !safePath(target) || !/\.xml$/i.test(target.pathname)) {
          throw new Error('请求超出文档站 sitemap 范围')
        }
        const resource = await request(target, target.pathname, 'GET', undefined, 'sitemap', (u) => u.href === target.href)
        if (resource.bytes && isSitemapHtml(resource.bytes)) throw new Error(`无效的 sitemap XML：${target.pathname}`)
        return resource
      }
      const candidates: URL[] = []
      for (let dir = root; ; dir = new URL('../', dir)) {
        candidates.push(new URL('sitemap.xml', dir))
        if (dir.pathname === '/') break
      }
      const outcomes = await Promise.all(candidates.map(async (url) => {
        try {
          const resource = await request(url, url.pathname, 'GET', undefined, 'sitemap', (u) => u.href === url.href)
          if (resource.bytes && isSitemapHtml(resource.bytes)) return { miss: true as const }
          return { resource }
        } catch (error) {
          return { error }
        }
      }))
      for (const item of outcomes) {
        if ('resource' in item && item.resource) return item.resource
        if ('error' in item && !isNotFound(item.error)) throw item.error
      }
      throw new Error('找不到站点 sitemap.xml')
    },
    externalImages: {
      resolve(src: string) {
        try {
          const url = new URL(src)
          if (url.protocol !== 'https:' || url.username || url.password || inScope(root, url)) return null
          url.hash = ''
          return url.href
        } catch {
          return null
        }
      },
      read: (url: string, stamp?: string) => request(new URL(url), url, 'GET', stamp, 'external-image', () => true),
    },
    originImages: {
      resolve(page: string, src: string) {
        try {
          const url = new URL(src, new URL(encodePath(page), root))
          if (!originImageAllowed(url) || inScope(root, url)) return null
          url.hash = ''
          return url.href
        } catch {
          return null
        }
      },
      read: (url: string, stamp?: string) => request(new URL(url), url, 'GET', stamp, 'origin-image', originImageAllowed),
    },
  }
  return self
}

// The entry stamp carries the final URL as its first element when the native fetch followed redirects.
function finalUrlFromStamp(stamp: string): string | null {
  try {
    const parsed = JSON.parse(stamp)
    return typeof parsed?.[0] === 'string' ? parsed[0] : null
  } catch {
    return null
  }
}

/** Opens a user-entered URL as a DocSite source; the Desktop openUrlSite contract for Android. */
export async function openAndroidSiteSource(rawUrl: string, taskId: string, invokeNative: NativeInvoke, signal?: AbortSignal): Promise<SiteSource> {
  const root = scopeRootOf(rawUrl)
  const rawEntry = new URL(rawUrl)
  rawEntry.hash = ''
  rawEntry.search = ''
  return createAndroidSiteSource(root, { taskId, invokeNative, signal }, rawEntry)
}

/** Sync source for an already-known root, used by resync. */
export function createAndroidSiteSourceForRoot(rootHref: string, ctx: AndroidSourceContext): SiteSource {
  return createAndroidSiteSource(new URL(rootHref), ctx)
}

/** Renders L2/L3 pages in the native offscreen WebView sandbox. */
export function createAndroidSiteRenderer(taskId: string, invokeNative: NativeInvoke, explicitLanOrigin?: string): SiteRenderFn {
  return (req: SiteRenderRequest) => invokeNative<SiteRenderResult>('site-render:page', [taskId, {
    url: req.url,
    scopeOrigin: req.scopeOrigin,
    scopePrefix: req.scopePrefix ?? null,
    explicitLanOrigin: explicitLanOrigin ?? null,
    readySelector: req.readySelector ?? null,
    expandSelector: req.expandSelector ?? null,
    settleMs: req.settleMs ?? null,
  }])
}
