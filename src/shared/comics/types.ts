/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { ComicSourceAuthField, ComicSourceProfile } from '../plugins'
import type { SitePlatform, SiteRenderFn } from '../sites/platform'
import type { ComicChapter, ComicDiscoveryPage, ComicDiscoveryTab, ComicLayoutMode, ComicReadDirection } from '../types'

export const MAX_COMIC_PAGES = 5000

export type ComicSourceErrorCode =
  | 'ERR_CHALLENGE_REQUIRED'
  | 'ERR_AUTH_REQUIRED'
  | 'ERR_NOT_SUPPORTED'
  | 'ERR_OUT_OF_SCOPE'
  | 'ERR_LIMIT_EXCEEDED'
  | 'ERR_HTTP'
  | 'ECANCELED'

export class ComicSourceError extends Error {
  readonly code: ComicSourceErrorCode
  readonly status?: number
  readonly url?: string

  constructor(
    code: ComicSourceErrorCode,
    message: string,
    opts?: { status?: number; url?: string; cause?: unknown }
  ) {
    super(message)
    this.name = 'ComicSourceError'
    this.code = code
    this.status = opts?.status
    this.url = opts?.url
    if (opts && 'cause' in opts) {
      ;(this as { cause?: unknown }).cause = opts.cause
    }
    Object.setPrototypeOf(this, ComicSourceError.prototype)
  }
}

export interface ComicHttpRequest {
  url: string
  method?: 'GET' | 'HEAD' | 'POST'
  body?: string
  headers?: Record<string, string>
  responseType?: 'text' | 'bytes'
  etag?: string
  signal?: AbortSignal
}

export interface ComicHttpResponse {
  status: number
  url: string
  headers: Record<string, string>
  bodyText?: string
  bodyBytes?: Uint8Array
  notModified?: boolean
}

export interface ComicHttpClient {
  request(req: ComicHttpRequest): Promise<ComicHttpResponse>
}

export interface ComicRemotePageInput {
  url: string
  name?: string
  mime?: string
  width?: number
  height?: number
  headers?: Record<string, string>
  cacheKey?: string
}

export interface ComicChapterInput {
  remoteId?: string
  title: string
  sourceUrl?: string
  remoteUrl?: string
  updatedAt?: number
  pages?: ComicRemotePageInput[]
  pagesUrl?: string
  pageTemplate?: string
  pageCount?: number
}

export interface ComicSeriesPayload {
  remoteId?: string
  title: string
  author?: string
  description?: string
  coverUrl?: string
  etag?: string
  headers?: Record<string, string>
  defaultDirection?: ComicReadDirection
  defaultMode?: ComicLayoutMode
  notModified?: boolean
  chapters: ComicChapterInput[]
}

export interface ComicFetchTextResult {
  status: number
  url: string
  headers: Record<string, string>
  text: string
  notModified?: boolean
}

export interface ComicFetchJsonResult<T = unknown> {
  status: number
  url: string
  headers: Record<string, string>
  data: T
  notModified?: boolean
}

export type ComicSourcePlatform = Pick<
  SitePlatform,
  'parseHtml' | 'parseXml' | 'sha256Hex' | 'decodeUtf8' | 'encodeUtf8' | 'decodeBase64'
>

export interface ComicSourceContext {
  platform: ComicSourcePlatform
  http: ComicHttpClient
  renderPage?: SiteRenderFn
  signal?: AbortSignal
  getAuth(sourceId?: string): Record<string, string>
  onAuthTokenRefreshed?: (accessToken: string) => void
  fetchText(
    url: string,
    init?: { headers?: Record<string, string>; etag?: string }
  ): Promise<ComicFetchTextResult>
  fetchJson<T = unknown>(
    url: string,
    init?: { headers?: Record<string, string>; etag?: string }
  ): Promise<ComicFetchJsonResult<T>>
  parseHtml(html: string): Document
  parseXml(xml: string): Document
  resolveUrl(baseUrl: string, ref: string): string | null
  encodeBase64(text: string): string
  detectChallenge(
    status: number,
    headers: Record<string, string>,
    bodyText: string
  ): ComicSourceError | null
}

export interface ComicSourceAdapter {
  readonly id: string
  readonly name: string
  readonly builtin: boolean
  readonly pluginId?: string
  readonly authFields: ComicSourceAuthField[]
  readonly urlPatterns: string[]
  readonly defaultDirection?: ComicReadDirection
  readonly rateLimitMs?: number
  readonly headers?: Record<string, string>
  readonly lang?: string
  readonly homepage?: string
  readonly supportsSearch?: boolean
  readonly browseTabs?: ComicDiscoveryTab[]
  match(url: string, ctx: ComicSourceContext): boolean | Promise<boolean>
  search?(query: string, page: number, ctx: ComicSourceContext): Promise<ComicDiscoveryPage>
  browse?(tabId: string, page: number, ctx: ComicSourceContext): Promise<ComicDiscoveryPage>
  fetchSeries(
    url: string,
    ctx: ComicSourceContext,
    options?: { etag?: string }
  ): Promise<ComicSeriesPayload>
  fetchChapterPages(
    chapter: Pick<ComicChapter, 'id' | 'remoteId' | 'title' | 'sourceUrl' | 'remoteUrl'>,
    seriesUrl: string,
    ctx: ComicSourceContext
  ): Promise<ComicRemotePageInput[]>
}

export interface PluginComicSourceEntry {
  pluginId: string
  enabled: boolean
  profile: ComicSourceProfile
}
