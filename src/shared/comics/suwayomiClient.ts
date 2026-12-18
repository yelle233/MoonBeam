import type { ComicDiscoveryItem, ComicDiscoveryPage, ComicDiscoverySearchResult, SuwayomiSourceInfo } from '../types'
import { applyCustomHeadersJson } from './customHeaders'
import {
  ComicSourceError,
  MAX_COMIC_PAGES,
  type ComicChapterInput,
  type ComicHttpResponse,
  type ComicRemotePageInput,
  type ComicSeriesPayload,
  type ComicSourceAdapter,
  type ComicSourceContext
} from './types'

export const SUWAYOMI_SOURCE_ID = 'builtin:suwayomi'
const SEARCH_CONCURRENCY = 6

export function getSuwayomiServerAuthScopeId(serverId: string): string {
  return `suwayomi-srv:${serverId.trim()}`
}

export function normalizeSuwayomiServerUrl(rawUrl: string): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', `无效的 Suwayomi 服务器地址：${trimmed}`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new ComicSourceError('ERR_OUT_OF_SCOPE', 'Suwayomi 服务器地址仅支持 http/https，且不能包含账号信息')
  }
  const basePath = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/api\/graphql$/i, '')
    .replace(/\/api\/opds(?:\/.*)?$/i, '')
    .replace(/\/+$/, '')
  return `${parsed.origin}${basePath}`
}

export function buildSuwayomiGraphqlUrl(serverUrl: string): string {
  return `${normalizeSuwayomiServerUrl(serverUrl)}/api/graphql`
}

export function buildSuwayomiMangaUrl(serverUrl: string, mangaId: string | number): string {
  return `${normalizeSuwayomiServerUrl(serverUrl)}/manga/${encodeURIComponent(String(mangaId))}`
}

export function parseSuwayomiMangaUrl(rawUrl: string): { serverUrl: string; mangaId: string } | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
  const match = /^(.*)\/manga\/([1-9]\d*)\/?$/.exec(parsed.pathname)
  if (!match) return null
  return { serverUrl: `${parsed.origin}${match[1].replace(/\/+$/, '')}`, mangaId: match[2] }
}

/** Returns the server whose base URL (origin + base path) is the longest prefix of `rawUrl`. */
export function findSuwayomiServerByUrl<T extends { serverUrl: string }>(servers: T[], rawUrl: string): T | null {
  let target: string
  try {
    target = new URL(rawUrl.trim()).href
  } catch {
    return null
  }
  let best: T | null = null
  for (const srv of servers) {
    const base = srv.serverUrl
    if ((target === base || target.startsWith(`${base}/`)) && (!best || base.length > best.serverUrl.length)) {
      best = srv
    }
  }
  return best
}

export function formatSuwayomiGraphqlError(errors: Array<{ message?: string }> | undefined): string {
  const firstLine =
    (errors?.[0]?.message ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  const cleaned = firstLine
    .replace(/^Exception while fetching data\s*\([^)]*\)\s*:\s*/i, '')
    .replace(/^(?:[a-z_]\w*\.)*[A-Z]\w*(?:Exception|Error)\s*:\s*/, '')
    .trim()
  return cleaned || 'Suwayomi 返回未知错误'
}

export function detectUrlImportKind(
  rawUrl: string,
  customSources: Array<{ urlPatterns: string[]; enabled?: boolean }> = []
): 'comic' | 'site' {
  if (parseSuwayomiMangaUrl(rawUrl)) return 'comic'
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return 'site'
  }
  const pathname = parsed.pathname.toLowerCase()
  if (/(?:^|\/)opds(?:\/|$)/.test(pathname) || /\.(?:xml|atom|json)$/.test(pathname)) return 'comic'
  return customSources.some(
    (src) =>
      src.enabled !== false &&
      src.urlPatterns.some((pattern) => {
        try {
          return new RegExp(pattern, 'i').test(parsed.toString())
        } catch {
          return false
        }
      })
  )
    ? 'comic'
    : 'site'
}

export function buildSuwayomiAuthHeaders(ctx: ComicSourceContext, auth: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {}
  applyCustomHeadersJson(headers, auth.customHeadersJson)
  const mode = auth.authMode
  if (mode === 'none') return headers
  const apiKey = (auth.apiKey ?? '').trim()
  const username = auth.username ?? ''
  const password = auth.password ?? ''
  if (mode === 'basic' || (!mode && !apiKey && (username || password))) {
    headers.Authorization = `Basic ${ctx.encodeBase64(`${username}:${password}`)}`
  } else if (apiKey) {
    headers.Authorization = /^(?:Bearer|Basic)\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`
  }
  return headers
}

const LOGIN_MUTATION = 'mutation($input: LoginInput!) { login(input: $input) { accessToken refreshToken } }'

async function postSuwayomiGraphql(
  ctx: ComicSourceContext,
  url: string,
  headers: Record<string, string>,
  query: string,
  variables: Record<string, unknown>
): Promise<ComicHttpResponse> {
  return ctx.http.request({
    url,
    method: 'POST',
    body: JSON.stringify({ query, variables }),
    headers: { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' },
    responseType: 'text'
  })
}

function parseSuwayomiGraphqlResponse<T>(res: ComicHttpResponse): T {
  if (res.status === 401) {
    throw new ComicSourceError('ERR_AUTH_REQUIRED', 'Suwayomi 认证失败（HTTP 401）', { status: 401, url: res.url })
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ComicSourceError('ERR_HTTP', `Suwayomi 请求失败（HTTP ${res.status}）`, { status: res.status, url: res.url })
  }
  let payload: { data?: T | null; errors?: Array<{ message?: string }> }
  try {
    payload = JSON.parse(res.bodyText ?? '')
  } catch {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'Suwayomi 返回了无法解析的响应')
  }
  if (
    !payload.data ||
    ((payload.errors?.length ?? 0) > 0 && Object.values(payload.data).every((value) => value == null))
  ) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', formatSuwayomiGraphqlError(payload.errors))
  }
  return payload.data
}

async function loginSuwayomi(ctx: ComicSourceContext, url: string, auth: Record<string, string>): Promise<string> {
  const res = await postSuwayomiGraphql(
    ctx,
    url,
    buildSuwayomiAuthHeaders(ctx, { customHeadersJson: auth.customHeadersJson ?? '' }),
    LOGIN_MUTATION,
    { input: { username: auth.username ?? '', password: auth.password ?? '' } }
  )
  const token = parseSuwayomiGraphqlResponse<{ login?: { accessToken?: string } }>(res).login?.accessToken?.trim()
  if (!token) {
    throw new ComicSourceError('ERR_AUTH_REQUIRED', 'Suwayomi UI 登录失败，请检查用户名与密码')
  }
  return token
}

export async function suwayomiGraphqlRequest<T>(
  ctx: ComicSourceContext,
  serverUrl: string,
  auth: Record<string, string>,
  query: string,
  variables: Record<string, unknown>,
  onTokenRefreshed?: (accessToken: string) => void
): Promise<T> {
  const url = buildSuwayomiGraphqlUrl(serverUrl)
  const uiLogin = auth.authMode === 'ui_login'
  let headers = buildSuwayomiAuthHeaders(ctx, auth)
  if (uiLogin && !auth.apiKey?.trim()) {
    const token = await loginSuwayomi(ctx, url, auth)
    onTokenRefreshed?.(token)
    headers = buildSuwayomiAuthHeaders(ctx, { ...auth, apiKey: token })
  }
  let res = await postSuwayomiGraphql(ctx, url, headers, query, variables)
  if (uiLogin && res.status === 401) {
    const token = await loginSuwayomi(ctx, url, auth)
    onTokenRefreshed?.(token)
    res = await postSuwayomiGraphql(ctx, url, buildSuwayomiAuthHeaders(ctx, { ...auth, apiKey: token }), query, variables)
  }
  return parseSuwayomiGraphqlResponse<T>(res)
}

export async function testSuwayomiConnection(
  ctx: ComicSourceContext,
  serverUrl: string,
  auth: Record<string, string>,
  onTokenRefreshed?: (accessToken: string) => void
): Promise<{ ok: true; version: string; buildType?: string; sourceCount: number }> {
  const data = await suwayomiGraphqlRequest<{
    aboutServer: { version: string; buildType?: string }
    sources: { nodes?: Array<{ id: string }>; totalCount?: number }
  }>(ctx, serverUrl, auth, 'query { aboutServer { version buildType } sources { nodes { id } totalCount } }', {}, onTokenRefreshed)
  return {
    ok: true,
    version: data.aboutServer.version,
    ...(data.aboutServer.buildType ? { buildType: data.aboutServer.buildType } : {}),
    sourceCount: Array.isArray(data.sources.nodes)
      ? data.sources.nodes.filter((src) => String(src.id) !== '0').length
      : data.sources.totalCount ?? 0
  }
}

export async function fetchSuwayomiSources(
  ctx: ComicSourceContext,
  serverUrl: string,
  auth: Record<string, string>,
  onTokenRefreshed?: (accessToken: string) => void
): Promise<SuwayomiSourceInfo[]> {
  const data = await suwayomiGraphqlRequest<{
    sources: { nodes: Array<Partial<SuwayomiSourceInfo> & { id: string }> }
  }>(ctx, serverUrl, auth, 'query { sources { nodes { id name displayName lang supportsLatest iconUrl } } }', {}, onTokenRefreshed)
  return data.sources.nodes
    .filter((src) => src.id !== '0')
    .map((src) => ({
      id: String(src.id),
      name: src.name ?? '',
      displayName: src.displayName || src.name || String(src.id),
      lang: src.lang ?? '',
      supportsLatest: Boolean(src.supportsLatest),
      ...(src.iconUrl ? { iconUrl: src.iconUrl } : {})
    }))
    .sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name))
}

const FETCH_SOURCE_MANGA_MUTATION =
  'mutation($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { hasNextPage mangas { id title author artist description thumbnailUrl realUrl sourceId } } }'

interface SuwayomiMangaRecord {
  id: number | string
  title: string
  author?: string | null
  artist?: string | null
  thumbnailUrl?: string | null
}

function mapMangasToPage(
  ctx: ComicSourceContext,
  serverUrl: string,
  source: { sourceId: string; sourceName: string },
  mangas: SuwayomiMangaRecord[],
  page: number,
  hasNextPage: boolean,
  tabId?: string,
  query?: string
): ComicDiscoveryPage {
  const items: ComicDiscoveryItem[] = mangas.map((manga) => ({
    id: String(manga.id),
    sourceId: SUWAYOMI_SOURCE_ID,
    sourceName: source.sourceName,
    title: manga.title,
    url: buildSuwayomiMangaUrl(serverUrl, manga.id),
    ...(manga.thumbnailUrl && ctx.resolveUrl(serverUrl, manga.thumbnailUrl)
      ? { coverUrl: ctx.resolveUrl(serverUrl, manga.thumbnailUrl) as string }
      : {}),
    ...(manga.author || manga.artist ? { author: manga.author || manga.artist || undefined } : {})
  }))
  return {
    sourceId: SUWAYOMI_SOURCE_ID,
    sourceName: source.sourceName,
    items,
    page,
    hasNextPage,
    ...(tabId ? { tabId } : {}),
    ...(query ? { query } : {})
  }
}

export async function browseSuwayomiSource(
  ctx: ComicSourceContext,
  serverUrl: string,
  auth: Record<string, string>,
  source: { sourceId: string; sourceName: string },
  tab: 'popular' | 'latest',
  page = 1,
  onTokenRefreshed?: (accessToken: string) => void
): Promise<ComicDiscoveryPage> {
  const data = await suwayomiGraphqlRequest<{
    fetchSourceManga: { hasNextPage: boolean; mangas: SuwayomiMangaRecord[] }
  }>(ctx, serverUrl, auth, FETCH_SOURCE_MANGA_MUTATION, {
    input: { source: source.sourceId, type: tab === 'latest' ? 'LATEST' : 'POPULAR', page }
  }, onTokenRefreshed)
  return mapMangasToPage(
    ctx,
    serverUrl,
    source,
    data.fetchSourceManga.mangas,
    page,
    data.fetchSourceManga.hasNextPage,
    tab
  )
}

export async function searchSuwayomiSource(
  ctx: ComicSourceContext,
  serverUrl: string,
  auth: Record<string, string>,
  source: { sourceId: string; sourceName: string },
  query: string,
  page = 1,
  onTokenRefreshed?: (accessToken: string) => void
): Promise<ComicDiscoveryPage> {
  const data = await suwayomiGraphqlRequest<{
    fetchSourceManga: { hasNextPage: boolean; mangas: SuwayomiMangaRecord[] }
  }>(ctx, serverUrl, auth, FETCH_SOURCE_MANGA_MUTATION, {
    input: { source: source.sourceId, type: 'SEARCH', page, query }
  }, onTokenRefreshed)
  return mapMangasToPage(
    ctx,
    serverUrl,
    source,
    data.fetchSourceManga.mangas,
    page,
    data.fetchSourceManga.hasNextPage,
    undefined,
    query
  )
}

export async function searchSuwayomiSources(
  sources: Array<{ sourceId: string; sourceName: string }>,
  runSearch: (source: { sourceId: string; sourceName: string }) => Promise<ComicDiscoveryPage>
): Promise<ComicDiscoverySearchResult> {
  const pages: ComicDiscoveryPage[] = []
  const errors: ComicDiscoverySearchResult['errors'] = []
  let cursor = 0
  const worker = async () => {
    while (cursor < sources.length) {
      const source = sources[cursor++]
      try {
        pages.push(await runSearch(source))
      } catch (err) {
        errors.push({
          sourceId: source.sourceId,
          sourceName: source.sourceName,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, sources.length) }, worker))
  return { pages, errors }
}

export const AGGREGATE_BROWSE_BATCH = 8
export const AGGREGATE_SEARCH_BATCH = 18

export function selectSuwayomiAggregateBatch<T>(
  targets: T[],
  page: number,
  batchSize: number
): { batch: T[]; sourcePage: number; hasMoreBatches: boolean } {
  const safePage = Math.max(1, Math.floor(page))
  if (targets.length <= batchSize) return { batch: targets, sourcePage: safePage, hasMoreBatches: false }
  const batchCount = Math.ceil(targets.length / batchSize)
  const batchIndex = (safePage - 1) % batchCount
  const sourcePage = Math.floor((safePage - 1) / batchCount) + 1
  return {
    batch: targets.slice(batchIndex * batchSize, (batchIndex + 1) * batchSize),
    sourcePage,
    hasMoreBatches: batchIndex + 1 < batchCount
  }
}

export function finalizeAggregateResult(result: ComicDiscoverySearchResult, hasMoreBatches: boolean): ComicDiscoverySearchResult {
  const needsNext = hasMoreBatches || result.pages.some((page) => page.hasNextPage)
  if (!needsNext) return result
  if (result.pages.length === 0) return { ...result, hasNextPage: true }
  const last = result.pages.length - 1
  return {
    ...result,
    hasNextPage: true,
    pages: result.pages.map((page, index) => (index === last ? { ...page, hasNextPage: true } : page))
  }
}

export async function browseSuwayomiSources(
  sources: Array<{ sourceId: string; sourceName: string; supportsLatest?: boolean }>,
  runBrowse: (source: { sourceId: string; sourceName: string }, effectiveTab: 'popular' | 'latest', sourcePage: number) => Promise<ComicDiscoveryPage>,
  tab: 'popular' | 'latest',
  page = 1
): Promise<ComicDiscoverySearchResult> {
  const { batch, sourcePage, hasMoreBatches } = selectSuwayomiAggregateBatch(sources, page, AGGREGATE_BROWSE_BATCH)
  const tabById = new Map(
    batch.map((src) => [src.sourceId, tab === 'latest' && src.supportsLatest === false ? 'popular' : tab] as const)
  )
  const result = await searchSuwayomiSources(
    batch.map((src) => ({ sourceId: src.sourceId, sourceName: src.sourceName })),
    (source) => runBrowse(source, tabById.get(source.sourceId) ?? tab, sourcePage)
  )
  return finalizeAggregateResult(result, hasMoreBatches)
}

export function sortSuwayomiChapters<T extends { chapterNumber: number; sourceOrder: number }>(chapters: T[]): T[] {
  const numbered = chapters.filter((ch) => ch.chapterNumber >= 0).sort((a, b) => a.chapterNumber - b.chapterNumber)
  const rest = chapters.filter((ch) => !(ch.chapterNumber >= 0)).sort((a, b) => b.sourceOrder - a.sourceOrder)
  return [...numbered, ...rest]
}

const FETCH_MANGA_AND_CHAPTERS_MUTATION =
  'mutation($input: FetchMangaAndChaptersInput!) { fetchMangaAndChapters(input: $input) { manga { id title author artist description thumbnailUrl } chapters { id name chapterNumber sourceOrder } } }'

const FETCH_CHAPTER_PAGES_MUTATION =
  'mutation($input: FetchChapterPagesInput!) { fetchChapterPages(input: $input) { pages } }'

async function fetchSuwayomiSeries(
  ctx: ComicSourceContext,
  serverUrl: string,
  mangaId: string,
  auth: Record<string, string>
): Promise<ComicSeriesPayload> {
  const data = await suwayomiGraphqlRequest<{
    fetchMangaAndChapters: {
      manga: SuwayomiMangaRecord & { description?: string | null }
      chapters: Array<{ id: number; name: string; chapterNumber: number; sourceOrder: number }>
    }
  }>(ctx, serverUrl, auth, FETCH_MANGA_AND_CHAPTERS_MUTATION, {
    input: { id: Number(mangaId), fetchManga: true, fetchChapters: true }
  }, ctx.onAuthTokenRefreshed)
  const { manga, chapters } = data.fetchMangaAndChapters
  const coverUrl = manga.thumbnailUrl ? ctx.resolveUrl(serverUrl, manga.thumbnailUrl) : null
  const payloadChapters: ComicChapterInput[] = sortSuwayomiChapters(chapters).map((ch) => ({
    remoteId: String(ch.id),
    title: ch.name
  }))
  return {
    remoteId: String(manga.id),
    title: manga.title,
    ...((manga.author || manga.artist) ? { author: (manga.author || manga.artist) as string } : {}),
    ...(manga.description ? { description: manga.description } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    chapters: payloadChapters
  }
}

async function fetchSuwayomiChapterPages(
  ctx: ComicSourceContext,
  serverUrl: string,
  chapterId: string,
  auth: Record<string, string>
): Promise<ComicRemotePageInput[]> {
  const data = await suwayomiGraphqlRequest<{ fetchChapterPages: { pages: string[] } }>(
    ctx,
    serverUrl,
    auth,
    FETCH_CHAPTER_PAGES_MUTATION,
    { input: { chapterId: Number(chapterId) } },
    ctx.onAuthTokenRefreshed
  )
  const pages = data.fetchChapterPages.pages
  if (pages.length > MAX_COMIC_PAGES) {
    throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `单章页数超过上限（${MAX_COMIC_PAGES} 页）`)
  }
  return pages.map((ref, idx) => {
    const url = ctx.resolveUrl(serverUrl, ref)
    if (!url) throw new ComicSourceError('ERR_OUT_OF_SCOPE', `Suwayomi 页面地址无效：${ref}`)
    return { url, name: `page-${String(idx + 1).padStart(4, '0')}` }
  })
}

export const suwayomiSource: ComicSourceAdapter = {
  id: SUWAYOMI_SOURCE_ID,
  name: 'Suwayomi 流式协议',
  builtin: true,
  authFields: [
    { key: 'username', label: '用户名 (Basic / UI 登录)', type: 'text' },
    { key: 'password', label: '密码', type: 'password', secret: true },
    { key: 'apiKey', label: 'Bearer Token', type: 'password', secret: true }
  ],
  urlPatterns: ['/manga/[1-9]\\d*(?:[/?#].*)?$'],
  match(url) {
    return parseSuwayomiMangaUrl(url) !== null
  },
  async fetchSeries(url, ctx) {
    const parsed = parseSuwayomiMangaUrl(url)
    if (!parsed) throw new ComicSourceError('ERR_OUT_OF_SCOPE', `不是 Suwayomi 漫画链接：${url}`)
    return fetchSuwayomiSeries(ctx, parsed.serverUrl, parsed.mangaId, ctx.getAuth())
  },
  async fetchChapterPages(chapter, seriesUrl, ctx) {
    const parsed = parseSuwayomiMangaUrl(seriesUrl)
    if (!parsed) throw new ComicSourceError('ERR_OUT_OF_SCOPE', `不是 Suwayomi 漫画链接：${seriesUrl}`)
    if (!chapter.remoteId) throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」缺少 Suwayomi 章节 ID`)
    return fetchSuwayomiChapterPages(ctx, parsed.serverUrl, chapter.remoteId, ctx.getAuth())
  }
}
