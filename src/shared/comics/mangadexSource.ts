import type { ComicDiscoveryItem, ComicDiscoveryPage } from '../types'
import {
  ComicSourceError,
  type ComicChapterInput,
  type ComicRemotePageInput,
  type ComicSeriesPayload,
  type ComicSourceAdapter,
  type ComicSourceContext
} from './types'

const MANGADEX_API = 'https://api.mangadex.org'
const MANGADEX_WEB = 'https://mangadex.org'
const MANGADEX_UPLOADS = 'https://uploads.mangadex.org'
const PAGE_LIMIT = 24
const FEED_LIMIT = 100
const MAX_FEED_CHAPTERS = 500
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const LANG_PRIORITY = ['zh', 'zh-hk', 'en', 'ja-ro', 'ja']

const DEFAULT_HEADERS = {
  Referer: `${MANGADEX_WEB}/`,
  Accept: 'application/json'
}

interface MangaDexRelationship {
  id: string
  type: string
  attributes?: Record<string, unknown>
}

interface MangaDexMangaEntity {
  id: string
  attributes?: {
    title?: Record<string, string>
    altTitles?: Array<Record<string, string>>
    description?: Record<string, string>
    status?: string
    year?: number | null
  }
  relationships?: MangaDexRelationship[]
}

interface MangaDexListResponse<T> {
  result?: string
  data?: T[]
  total?: number
  limit?: number
  offset?: number
}

interface MangaDexSingleResponse<T> {
  result?: string
  data?: T
}

interface MangaDexChapterEntity {
  id: string
  attributes?: {
    volume?: string | null
    chapter?: string | null
    title?: string | null
    translatedLanguage?: string | null
    externalUrl?: string | null
    pages?: number | null
    readableAt?: string | null
    publishAt?: string | null
  }
}

interface MangaDexAtHomeResponse {
  result?: string
  baseUrl?: string
  chapter?: {
    hash?: string
    data?: string[]
    dataSaver?: string[]
  }
}

/** Pick best localized string from MangaDex language maps (Chinese -> English -> Romanized/Japanese -> first entry). */
export function pickMangaDexLocalizedText(
  primary?: Record<string, string>,
  alts?: Array<Record<string, string>>
): string {
  const candidates: Array<Record<string, string>> = []
  if (primary && typeof primary === 'object') candidates.push(primary)
  if (Array.isArray(alts)) {
    for (const alt of alts) {
      if (alt && typeof alt === 'object') candidates.push(alt)
    }
  }
  for (const lang of LANG_PRIORITY) {
    for (const map of candidates) {
      const value = map[lang]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  for (const map of candidates) {
    for (const value of Object.values(map)) {
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return ''
}

/** Extract a MangaDex manga UUID from title/API URLs or raw UUID strings. */
export function parseMangaDexUuid(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (
      host !== 'mangadex.org' &&
      host !== 'www.mangadex.org' &&
      host !== 'api.mangadex.org'
    ) {
      return null
    }
    const match = UUID_PATTERN.exec(parsed.pathname)
    return match ? match[0].toLowerCase() : null
  } catch {
    return null
  }
}

function extractCoverFileName(rels?: MangaDexRelationship[]): string | undefined {
  if (!Array.isArray(rels)) return undefined
  const rel = rels.find((item) => item.type === 'cover_art')
  const fileName = rel?.attributes?.fileName
  return typeof fileName === 'string' && fileName.trim() ? fileName.trim() : undefined
}

function extractAuthors(rels?: MangaDexRelationship[]): string | undefined {
  if (!Array.isArray(rels)) return undefined
  const names = rels
    .filter((item) => item.type === 'author' || item.type === 'artist')
    .map((item) => item.attributes?.name)
    .filter((name): name is string => typeof name === 'string' && Boolean(name.trim()))
    .map((name) => name.trim())
  return names.length > 0 ? Array.from(new Set(names)).join(' / ') : undefined
}

function buildCoverUrl(mangaId: string, fileName: string | undefined, size: 256 | 512): string | undefined {
  if (!fileName) return undefined
  return `${MANGADEX_UPLOADS}/covers/${encodeURIComponent(mangaId)}/${encodeURIComponent(fileName)}.${size}.jpg`
}

/** Convert a MangaDex `/manga` API response into MoonBeam discovery items. */
export function parseMangaDexMangaList(
  payload: MangaDexListResponse<MangaDexMangaEntity>,
  page: number,
  extra?: { tabId?: string; query?: string }
): ComicDiscoveryPage {
  const list = Array.isArray(payload?.data) ? payload.data : []
  const items: ComicDiscoveryItem[] = list.map((entity) => {
    const attrs = entity.attributes
    const title = pickMangaDexLocalizedText(attrs?.title, attrs?.altTitles) || entity.id
    const author = extractAuthors(entity.relationships)
    const coverUrl = buildCoverUrl(entity.id, extractCoverFileName(entity.relationships), 256)
    const metaParts: string[] = []
    if (attrs?.status) metaParts.push(attrs.status)
    if (typeof attrs?.year === 'number') metaParts.push(String(attrs.year))
    return {
      id: entity.id,
      sourceId: 'builtin:mangadex',
      sourceName: 'MangaDex',
      title,
      url: `${MANGADEX_WEB}/title/${entity.id}`,
      ...(coverUrl ? { coverUrl } : {}),
      ...(author ? { author } : {}),
      ...(metaParts.length > 0 ? { subtitle: metaParts.join(' · ') } : {})
    }
  })

  const total = typeof payload?.total === 'number' ? payload.total : 0
  const offset = typeof payload?.offset === 'number' ? payload.offset : (page - 1) * PAGE_LIMIT
  const limit = typeof payload?.limit === 'number' ? payload.limit : PAGE_LIMIT
  const hasNextPage = total > offset + list.length && offset + limit < total

  return {
    sourceId: 'builtin:mangadex',
    sourceName: 'MangaDex',
    items,
    page,
    hasNextPage,
    ...(extra?.tabId ? { tabId: extra.tabId } : {}),
    ...(extra?.query ? { query: extra.query } : {})
  }
}

function selectPreferredLanguageChapters(chapters: MangaDexChapterEntity[]): MangaDexChapterEntity[] {
  const readable = chapters.filter((ch) => {
    const pages = ch.attributes?.pages ?? 0
    const externalUrl = ch.attributes?.externalUrl
    return pages > 0 || !externalUrl
  })
  const hasZh = readable.some((ch) => {
    const lang = ch.attributes?.translatedLanguage?.toLowerCase()
    return lang === 'zh' || lang === 'zh-hk'
  })
  if (hasZh) {
    return readable.filter((ch) => {
      const lang = ch.attributes?.translatedLanguage?.toLowerCase()
      return lang === 'zh' || lang === 'zh-hk'
    })
  }
  const hasEn = readable.some((ch) => ch.attributes?.translatedLanguage?.toLowerCase() === 'en')
  if (hasEn) {
    return readable.filter((ch) => ch.attributes?.translatedLanguage?.toLowerCase() === 'en')
  }
  return readable
}

function formatChapterTitle(entity: MangaDexChapterEntity, index: number): string {
  const attrs = entity.attributes
  const chNum = attrs?.chapter?.trim()
  const title = attrs?.title?.trim()
  if (chNum && title) return `第 ${chNum} 话 · ${title}`
  if (chNum) return `第 ${chNum} 话`
  if (title) return title
  return `第 ${index + 1} 话`
}

export const mangadexSource: ComicSourceAdapter = {
  id: 'builtin:mangadex',
  name: 'MangaDex',
  builtin: true,
  lang: 'multi',
  homepage: MANGADEX_WEB,
  supportsSearch: true,
  browseTabs: [
    { id: 'popular', label: '热门' },
    { id: 'latest', label: '最新更新' }
  ],
  authFields: [],
  urlPatterns: [
    '^https?://(?:www\\.)?mangadex\\.org/title/[0-9a-f-]+(?:/|$)',
    '^https?://api\\.mangadex\\.org/manga/[0-9a-f-]+(?:/|$)'
  ],
  defaultDirection: 'rtl',
  rateLimitMs: 250,
  headers: DEFAULT_HEADERS,

  match(url) {
    return parseMangaDexUuid(url) !== null
  },

  async browse(tabId, page, ctx) {
    const safePage = Math.max(1, Math.floor(page))
    const offset = (safePage - 1) * PAGE_LIMIT
    const orderParam =
      tabId === 'latest' ? 'order[latestUploadedChapter]=desc' : 'order[followedCount]=desc'
    const url =
      `${MANGADEX_API}/manga?limit=${PAGE_LIMIT}&offset=${offset}` +
      `&includes[]=cover_art&includes[]=author` +
      `&contentRating[]=safe&contentRating[]=suggestive&hasAvailableChapters=true` +
      `&${orderParam}`
    const res = await ctx.fetchJson<MangaDexListResponse<MangaDexMangaEntity>>(url, {
      headers: DEFAULT_HEADERS
    })
    return parseMangaDexMangaList(res.data, safePage, { tabId })
  },

  async search(query, page, ctx) {
    const trimmed = query.trim()
    if (!trimmed) {
      return { sourceId: 'builtin:mangadex', sourceName: 'MangaDex', items: [], page: 1, hasNextPage: false, query: '' }
    }
    const safePage = Math.max(1, Math.floor(page))
    const offset = (safePage - 1) * PAGE_LIMIT
    const url =
      `${MANGADEX_API}/manga?title=${encodeURIComponent(trimmed)}` +
      `&limit=${PAGE_LIMIT}&offset=${offset}` +
      `&includes[]=cover_art&includes[]=author` +
      `&contentRating[]=safe&contentRating[]=suggestive&order[relevance]=desc`
    const res = await ctx.fetchJson<MangaDexListResponse<MangaDexMangaEntity>>(url, {
      headers: DEFAULT_HEADERS
    })
    return parseMangaDexMangaList(res.data, safePage, { query: trimmed })
  },

  async fetchSeries(url, ctx, options) {
    const mangaId = parseMangaDexUuid(url)
    if (!mangaId) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', '无法识别的 MangaDex 漫画链接', { url })
    }
    const mangaRes = await ctx.fetchJson<MangaDexSingleResponse<MangaDexMangaEntity>>(
      `${MANGADEX_API}/manga/${mangaId}?includes[]=cover_art&includes[]=author`,
      { headers: DEFAULT_HEADERS, etag: options?.etag }
    )
    if (mangaRes.notModified) {
      return {
        title: '',
        chapters: [],
        notModified: true,
        ...(mangaRes.headers.etag || options?.etag ? { etag: mangaRes.headers.etag || options?.etag } : {})
      }
    }
    const entity = mangaRes.data?.data
    if (!entity) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', 'MangaDex 未返回漫画详情', { url })
    }

    const attrs = entity.attributes
    const title = pickMangaDexLocalizedText(attrs?.title, attrs?.altTitles) || mangaId
    const description = pickMangaDexLocalizedText(attrs?.description)
    const author = extractAuthors(entity.relationships)
    const coverUrl = buildCoverUrl(mangaId, extractCoverFileName(entity.relationships), 512)

    const allChapters: MangaDexChapterEntity[] = []
    let offset = 0
    while (allChapters.length < MAX_FEED_CHAPTERS) {
      const feedRes = await ctx.fetchJson<MangaDexListResponse<MangaDexChapterEntity>>(
        `${MANGADEX_API}/manga/${mangaId}/feed?limit=${FEED_LIMIT}&offset=${offset}` +
          `&order[volume]=asc&order[chapter]=asc&contentRating[]=safe&contentRating[]=suggestive`,
        { headers: DEFAULT_HEADERS }
      )
      const batch = Array.isArray(feedRes.data?.data) ? feedRes.data.data : []
      allChapters.push(...batch)
      const total = typeof feedRes.data?.total === 'number' ? feedRes.data.total : batch.length
      offset += batch.length
      if (batch.length < FEED_LIMIT || offset >= total) break
    }

    const chosen = selectPreferredLanguageChapters(allChapters)
    const chapters: ComicChapterInput[] = chosen.map((ch, idx) => {
      const updatedIso = ch.attributes?.readableAt || ch.attributes?.publishAt
      const updatedMs = updatedIso ? Date.parse(updatedIso) : NaN
      const pageCount = typeof ch.attributes?.pages === 'number' && ch.attributes.pages > 0 ? ch.attributes.pages : undefined
      return {
        remoteId: ch.id,
        title: formatChapterTitle(ch, idx),
        sourceUrl: `${MANGADEX_API}/at-home/server/${ch.id}`,
        remoteUrl: `${MANGADEX_WEB}/chapter/${ch.id}`,
        ...(Number.isFinite(updatedMs) ? { updatedAt: updatedMs } : {}),
        ...(pageCount ? { pageCount } : {})
      }
    })

    return {
      remoteId: mangaId,
      title,
      ...(author ? { author } : {}),
      ...(description ? { description } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(mangaRes.headers.etag ? { etag: mangaRes.headers.etag } : {}),
      headers: { Referer: `${MANGADEX_WEB}/` },
      defaultDirection: 'rtl',
      chapters
    }
  },

  async fetchChapterPages(chapter, _seriesUrl, ctx) {
    const chapterId =
      chapter.remoteId ||
      parseMangaDexUuid(chapter.remoteUrl || '') ||
      (UUID_PATTERN.exec(chapter.sourceUrl || '')?.[0]?.toLowerCase() ?? null)
    if (!chapterId) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」缺少 MangaDex 章节 ID`)
    }
    const res = await ctx.fetchJson<MangaDexAtHomeResponse>(
      `${MANGADEX_API}/at-home/server/${encodeURIComponent(chapterId)}`,
      { headers: DEFAULT_HEADERS }
    )
    const baseUrl = res.data?.baseUrl?.replace(/\/+$/, '')
    const hash = res.data?.chapter?.hash
    const dataFiles = Array.isArray(res.data?.chapter?.data) ? res.data.chapter.data : []
    const saverFiles = Array.isArray(res.data?.chapter?.dataSaver) ? res.data.chapter.dataSaver : []
    const useSaver = dataFiles.length === 0 && saverFiles.length > 0
    const files = useSaver ? saverFiles : dataFiles
    if (!baseUrl || !hash || files.length === 0) {
      throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」暂无可用图片页`)
    }
    const modePath = useSaver ? 'data-saver' : 'data'
    return files.map((fileName, idx): ComicRemotePageInput => ({
      url: `${baseUrl}/${modePath}/${encodeURIComponent(hash)}/${encodeURIComponent(fileName)}`,
      name: `${String(idx + 1).padStart(4, '0')}-${fileName}`,
      headers: { Referer: `${MANGADEX_WEB}/` }
    }))
  }
}
