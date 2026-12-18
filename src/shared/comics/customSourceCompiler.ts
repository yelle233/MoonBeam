/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { ComicSourceProfile } from '../plugins'
import type {
  ComicDiscoveryItem,
  ComicDiscoveryTab,
  ComicJsonRuleConfig,
  CustomComicSourceInput,
  CustomComicSourceRecord
} from '../types'
import { assertHttpComicUrl, normalizeHeaderRecord, resolveComicHttpUrl } from './builtinSources'
import { compilePluginComicAdapter } from './pluginSource'
import {
  ComicSourceError,
  MAX_COMIC_PAGES,
  type ComicChapterInput,
  type ComicRemotePageInput,
  type ComicSourceAdapter
} from './types'

const MAX_DISCOVERY_ITEMS = 100

export const SAMPLE_JSON_COMIC_SOURCE_TEMPLATE = JSON.stringify(
  {
    name: '示例漫画站点',
    kind: 'json',
    lang: 'zh',
    defaultDirection: 'rtl',
    rateLimitMs: 300,
    urlPatterns: ['^https?://example\\.com/comic/'],
    jsonRule: {
      baseUrl: 'https://example.com',
      searchUrl: 'https://example.com/search?q={query}&page={page}',
      browseTabs: [
        { id: 'hot', label: '热门', url: 'https://example.com/hot?page={page}' },
        { id: 'latest', label: '更新', url: 'https://example.com/latest?page={page}' }
      ],
      listSelector: '.comic-list .comic-card',
      itemTitleSelector: '.title',
      itemUrlSelector: 'a',
      itemUrlAttr: 'href',
      itemCoverSelector: 'img',
      itemCoverAttr: 'data-src',
      itemSubtitleSelector: '.author',
      nextPageSelector: 'a.next-page',
      seriesTitleSelector: 'h1.comic-title',
      seriesAuthorSelector: '.comic-author',
      seriesDescriptionSelector: '.comic-desc',
      seriesCoverSelector: '.comic-cover img',
      chapterListSelector: '.chapter-list a',
      reverseChapters: true,
      pageImageSelector: '.reader-pages img',
      pageImageAttr: 'data-src'
    }
  },
  null,
  2
)

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function validateUrlTemplate(rawUrl: string, label: string): string {
  const trimmed = rawUrl.trim()
  const probe = trimmed.replace(/\{query\}/g, 'test').replace(/\{page\}/g, '1')
  try {
    assertHttpComicUrl(probe)
  } catch {
    throw new Error(`${label} 必须是合法的 http/https 地址`)
  }
  return trimmed
}

function normalizeJsonRule(raw: unknown): ComicJsonRuleConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('JSON 图源必须包含 jsonRule 对象')
  }
  const rec = raw as Record<string, unknown>
  const baseUrlRaw = nonEmptyString(rec.baseUrl)
  if (!baseUrlRaw) throw new Error('jsonRule.baseUrl 不能为空')
  const baseUrl = assertHttpComicUrl(baseUrlRaw)

  const chapterListSelector = nonEmptyString(rec.chapterListSelector)
  if (!chapterListSelector) throw new Error('jsonRule.chapterListSelector 不能为空')
  const pageImageSelector = nonEmptyString(rec.pageImageSelector)
  if (!pageImageSelector) throw new Error('jsonRule.pageImageSelector 不能为空')

  const searchUrlRaw = nonEmptyString(rec.searchUrl)
  const searchUrl = searchUrlRaw ? validateUrlTemplate(searchUrlRaw, 'jsonRule.searchUrl') : undefined

  let browseTabs: Array<{ id: string; label: string; url: string }> | undefined
  if (Array.isArray(rec.browseTabs) && rec.browseTabs.length > 0) {
    browseTabs = []
    for (let i = 0; i < rec.browseTabs.length; i++) {
      const t = rec.browseTabs[i]
      if (!t || typeof t !== 'object' || Array.isArray(t)) continue
      const tab = t as Record<string, unknown>
      const id = nonEmptyString(tab.id) || `tab-${i + 1}`
      const label = nonEmptyString(tab.label) || id
      const tabUrlRaw = nonEmptyString(tab.url)
      if (!tabUrlRaw) throw new Error(`jsonRule.browseTabs[${i}].url 不能为空`)
      browseTabs.push({
        id,
        label,
        url: validateUrlTemplate(tabUrlRaw, `jsonRule.browseTabs[${i}].url`)
      })
    }
    if (browseTabs.length === 0) browseTabs = undefined
  }

  return {
    baseUrl,
    ...(searchUrl ? { searchUrl } : {}),
    ...(browseTabs ? { browseTabs } : {}),
    ...(nonEmptyString(rec.listSelector) ? { listSelector: nonEmptyString(rec.listSelector) } : {}),
    ...(nonEmptyString(rec.itemTitleSelector) ? { itemTitleSelector: nonEmptyString(rec.itemTitleSelector) } : {}),
    ...(nonEmptyString(rec.itemUrlSelector) ? { itemUrlSelector: nonEmptyString(rec.itemUrlSelector) } : {}),
    ...(nonEmptyString(rec.itemUrlAttr) ? { itemUrlAttr: nonEmptyString(rec.itemUrlAttr) } : {}),
    ...(nonEmptyString(rec.itemCoverSelector) ? { itemCoverSelector: nonEmptyString(rec.itemCoverSelector) } : {}),
    ...(nonEmptyString(rec.itemCoverAttr) ? { itemCoverAttr: nonEmptyString(rec.itemCoverAttr) } : {}),
    ...(nonEmptyString(rec.itemSubtitleSelector)
      ? { itemSubtitleSelector: nonEmptyString(rec.itemSubtitleSelector) }
      : {}),
    ...(nonEmptyString(rec.nextPageSelector) ? { nextPageSelector: nonEmptyString(rec.nextPageSelector) } : {}),
    ...(nonEmptyString(rec.seriesTitleSelector) ? { seriesTitleSelector: nonEmptyString(rec.seriesTitleSelector) } : {}),
    ...(nonEmptyString(rec.seriesAuthorSelector)
      ? { seriesAuthorSelector: nonEmptyString(rec.seriesAuthorSelector) }
      : {}),
    ...(nonEmptyString(rec.seriesDescriptionSelector)
      ? { seriesDescriptionSelector: nonEmptyString(rec.seriesDescriptionSelector) }
      : {}),
    ...(nonEmptyString(rec.seriesCoverSelector) ? { seriesCoverSelector: nonEmptyString(rec.seriesCoverSelector) } : {}),
    ...(nonEmptyString(rec.seriesCoverAttr) ? { seriesCoverAttr: nonEmptyString(rec.seriesCoverAttr) } : {}),
    chapterListSelector,
    ...(nonEmptyString(rec.chapterTitleSelector)
      ? { chapterTitleSelector: nonEmptyString(rec.chapterTitleSelector) }
      : {}),
    ...(nonEmptyString(rec.chapterUrlSelector) ? { chapterUrlSelector: nonEmptyString(rec.chapterUrlSelector) } : {}),
    ...(nonEmptyString(rec.chapterUrlAttr) ? { chapterUrlAttr: nonEmptyString(rec.chapterUrlAttr) } : {}),
    ...(rec.reverseChapters === true ? { reverseChapters: true } : {}),
    pageImageSelector,
    ...(nonEmptyString(rec.pageImageAttr) ? { pageImageAttr: nonEmptyString(rec.pageImageAttr) } : {})
  }
}

/** Validate and normalize a user/subscription custom comic source definition. */
export function validateCustomComicSourceInput(input: CustomComicSourceInput): CustomComicSourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('图源定义格式无效')
  }
  const name = nonEmptyString(input.name)
  if (!name) throw new Error('图源名称不能为空')
  if (input.kind !== 'json' && input.kind !== 'js') {
    throw new Error('图源类型（kind）必须为 json 或 js')
  }
  if (!Array.isArray(input.urlPatterns) || input.urlPatterns.length === 0) {
    throw new Error('图源 urlPatterns 至少包含一条正则表达式')
  }
  const urlPatterns = input.urlPatterns
    .filter((p): p is string => typeof p === 'string' && Boolean(p.trim()))
    .map((p) => p.trim())
  if (urlPatterns.length === 0) {
    throw new Error('图源 urlPatterns 至少包含一条有效正则表达式')
  }
  for (const pattern of urlPatterns) {
    try {
      new RegExp(pattern)
    } catch {
      throw new Error(`urlPatterns 正则无效：${pattern}`)
    }
  }

  const headers = normalizeHeaderRecord(input.headers)
  const rateLimitMs =
    typeof input.rateLimitMs === 'number' && Number.isFinite(input.rateLimitMs) && input.rateLimitMs >= 0
      ? Math.min(60_000, Math.round(input.rateLimitMs))
      : undefined
  const defaultDirection =
    input.defaultDirection === 'rtl' || input.defaultDirection === 'ltr' ? input.defaultDirection : undefined
  const homepage = nonEmptyString(input.homepage)
    ? assertHttpComicUrl(nonEmptyString(input.homepage)!)
    : undefined
  const subscriptionUrl = nonEmptyString(input.subscriptionUrl)
    ? assertHttpComicUrl(nonEmptyString(input.subscriptionUrl)!)
    : undefined
  const lang = nonEmptyString(input.lang)
  const description = nonEmptyString(input.description)

  if (input.kind === 'json') {
    const jsonRule = normalizeJsonRule(input.jsonRule)
    const browseTabs: ComicDiscoveryTab[] | undefined = jsonRule.browseTabs?.map((t) => ({
      id: t.id,
      label: t.label
    }))
    return {
      ...(nonEmptyString(input.id) ? { id: nonEmptyString(input.id) } : {}),
      name,
      kind: 'json',
      enabled: input.enabled ?? true,
      ...(lang ? { lang } : {}),
      ...(description ? { description } : {}),
      ...(homepage ? { homepage } : {}),
      urlPatterns,
      ...(headers ? { headers } : {}),
      ...(rateLimitMs !== undefined ? { rateLimitMs } : {}),
      ...(defaultDirection ? { defaultDirection } : {}),
      ...(browseTabs?.length ? { browseTabs } : {}),
      supportsSearch: Boolean(jsonRule.searchUrl),
      jsonRule,
      ...(subscriptionUrl ? { subscriptionUrl } : {})
    }
  }

  const adapterCode = nonEmptyString(input.adapterCode)
  if (!adapterCode) throw new Error('JS 图源必须包含 adapterCode 脚本')

  const browseTabs: ComicDiscoveryTab[] | undefined = Array.isArray(input.browseTabs)
    ? input.browseTabs
        .filter((t): t is ComicDiscoveryTab => Boolean(t && nonEmptyString(t.id) && nonEmptyString(t.label)))
        .map((t) => ({ id: t.id.trim(), label: t.label.trim() }))
    : undefined

  return {
    ...(nonEmptyString(input.id) ? { id: nonEmptyString(input.id) } : {}),
    name,
    kind: 'js',
    enabled: input.enabled ?? true,
    ...(lang ? { lang } : {}),
    ...(description ? { description } : {}),
    ...(homepage ? { homepage } : {}),
    urlPatterns,
    ...(headers ? { headers } : {}),
    ...(rateLimitMs !== undefined ? { rateLimitMs } : {}),
    ...(defaultDirection ? { defaultDirection } : {}),
    ...(browseTabs?.length ? { browseTabs } : {}),
    ...(typeof input.supportsSearch === 'boolean' ? { supportsSearch: input.supportsSearch } : {}),
    adapterCode,
    ...(subscriptionUrl ? { subscriptionUrl } : {})
  }
}

function queryFirst(root: ParentNode, selector?: string): Element | null {
  if (!selector) return null
  try {
    return root.querySelector(selector)
  } catch {
    return null
  }
}

function queryAll(root: ParentNode, selector?: string): Element[] {
  if (!selector) return []
  try {
    return Array.from(root.querySelectorAll(selector))
  } catch {
    return []
  }
}

function readText(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function readAttrOrHref(el: Element | null, attr?: string): string {
  if (!el) return ''
  if (attr) {
    const val = el.getAttribute(attr)?.trim()
    if (val) return val
  }
  const candidates = ['href', 'data-src', 'data-original', 'data-lazy-src', 'src']
  for (const name of candidates) {
    const val = el.getAttribute(name)?.trim()
    if (val && !val.startsWith('data:image/svg+xml')) return val
  }
  return ''
}

function expandUrlTemplate(template: string, params: { query?: string; page: number }): string {
  let out = template.replace(/\{page\}/g, String(Math.max(1, Math.floor(params.page))))
  if (params.query !== undefined) {
    out = out.replace(/\{query\}/g, encodeURIComponent(params.query.trim()))
  }
  return assertHttpComicUrl(out)
}

function parseListDocument(
  doc: Document,
  pageUrl: string,
  rule: ComicJsonRuleConfig,
  sourceId: string,
  sourceName: string
): { items: ComicDiscoveryItem[]; hasNextPage: boolean } {
  const containers = queryAll(doc, rule.listSelector || rule.itemUrlSelector || 'a')
  const items: ComicDiscoveryItem[] = []
  const seen = new Set<string>()
  for (const node of containers) {
    if (items.length >= MAX_DISCOVERY_ITEMS) break
    const urlEl = rule.itemUrlSelector ? queryFirst(node, rule.itemUrlSelector) ?? (node.matches?.(rule.itemUrlSelector) ? node : null) : node
    const rawUrl = readAttrOrHref(urlEl, rule.itemUrlAttr || 'href')
    const url = rawUrl ? resolveComicHttpUrl(pageUrl, rawUrl) : null
    if (!url || seen.has(url)) continue
    const titleEl = rule.itemTitleSelector ? queryFirst(node, rule.itemTitleSelector) : urlEl
    const title = readText(titleEl) || urlEl?.getAttribute('title')?.trim() || ''
    if (!title) continue
    const coverEl = rule.itemCoverSelector ? queryFirst(node, rule.itemCoverSelector) : queryFirst(node, 'img')
    const rawCover = readAttrOrHref(coverEl, rule.itemCoverAttr)
    const coverUrl = rawCover ? resolveComicHttpUrl(pageUrl, rawCover) ?? undefined : undefined
    const subtitle = rule.itemSubtitleSelector ? readText(queryFirst(node, rule.itemSubtitleSelector)) || undefined : undefined
    seen.add(url)
    items.push({
      id: `${sourceId}:${url}`,
      sourceId,
      sourceName,
      title,
      url,
      ...(coverUrl ? { coverUrl } : {}),
      ...(subtitle ? { subtitle } : {})
    })
  }
  const hasNextPage = rule.nextPageSelector ? queryFirst(doc, rule.nextPageSelector) !== null : false
  return { items, hasNextPage }
}

/** Compile a declarative JSON CSS-selector comic rule into a cross-platform `ComicSourceAdapter`. */
export function compileJsonComicSource(record: CustomComicSourceRecord): ComicSourceAdapter {
  if (!record.jsonRule) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${record.name}」缺少 jsonRule 配置`)
  }
  const rule = normalizeJsonRule(record.jsonRule)
  let patterns: RegExp[]
  try {
    patterns = record.urlPatterns.map((p) => new RegExp(p))
  } catch (cause) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', `图源「${record.name}」urlPatterns 正则无效`, { cause })
  }
  const defaultHeaders = normalizeHeaderRecord(record.headers) ?? { Referer: rule.baseUrl }
  const browseTabs: ComicDiscoveryTab[] | undefined = rule.browseTabs?.map((t) => ({ id: t.id, label: t.label }))

  return {
    id: record.id,
    name: record.name,
    builtin: false,
    authFields: [],
    urlPatterns: [...record.urlPatterns],
    ...(record.defaultDirection ? { defaultDirection: record.defaultDirection } : {}),
    ...(record.rateLimitMs !== undefined ? { rateLimitMs: record.rateLimitMs } : {}),
    headers: defaultHeaders,
    ...(record.lang ? { lang: record.lang } : {}),
    ...(record.homepage ? { homepage: record.homepage } : { homepage: rule.baseUrl }),
    ...(rule.searchUrl ? { supportsSearch: true } : {}),
    ...(browseTabs?.length ? { browseTabs } : {}),

    match(url) {
      return patterns.some((re) => re.test(url))
    },

    ...(rule.searchUrl
      ? {
          async search(query, page, ctx) {
            const trimmed = query.trim()
            if (!trimmed) {
              return { sourceId: record.id, sourceName: record.name, items: [], page: 1, hasNextPage: false, query: '' }
            }
            const targetUrl = expandUrlTemplate(rule.searchUrl!, { query: trimmed, page })
            const res = await ctx.fetchText(targetUrl, { headers: defaultHeaders })
            const doc = ctx.parseHtml(res.text)
            const parsed = parseListDocument(doc, res.url || targetUrl, rule, record.id, record.name)
            return {
              sourceId: record.id,
              sourceName: record.name,
              items: parsed.items,
              page: Math.max(1, Math.floor(page)),
              hasNextPage: parsed.hasNextPage,
              query: trimmed
            }
          }
        }
      : {}),

    ...(rule.browseTabs?.length
      ? {
          async browse(tabId, page, ctx) {
            const tab = rule.browseTabs!.find((t) => t.id === tabId) ?? rule.browseTabs![0]
            const targetUrl = expandUrlTemplate(tab.url, { page })
            const res = await ctx.fetchText(targetUrl, { headers: defaultHeaders })
            const doc = ctx.parseHtml(res.text)
            const parsed = parseListDocument(doc, res.url || targetUrl, rule, record.id, record.name)
            return {
              sourceId: record.id,
              sourceName: record.name,
              items: parsed.items,
              page: Math.max(1, Math.floor(page)),
              hasNextPage: parsed.hasNextPage,
              tabId: tab.id
            }
          }
        }
      : {}),

    async fetchSeries(url, ctx, options) {
      const res = await ctx.fetchText(url, { headers: defaultHeaders, etag: options?.etag })
      if (res.notModified) {
        return {
          title: '',
          chapters: [],
          notModified: true,
          ...(res.headers.etag || options?.etag ? { etag: res.headers.etag || options?.etag } : {})
        }
      }
      const doc = ctx.parseHtml(res.text)
      const finalUrl = res.url || url
      const title =
        readText(queryFirst(doc, rule.seriesTitleSelector || 'h1')) ||
        readText(doc.querySelector('title')) ||
        '未命名漫画'
      const author = rule.seriesAuthorSelector ? readText(queryFirst(doc, rule.seriesAuthorSelector)) || undefined : undefined
      const description = rule.seriesDescriptionSelector
        ? readText(queryFirst(doc, rule.seriesDescriptionSelector)) || undefined
        : undefined
      const coverRaw = rule.seriesCoverSelector
        ? readAttrOrHref(queryFirst(doc, rule.seriesCoverSelector), rule.seriesCoverAttr)
        : ''
      const coverUrl = coverRaw ? resolveComicHttpUrl(finalUrl, coverRaw) ?? undefined : undefined

      let chapterNodes = queryAll(doc, rule.chapterListSelector)
      if (rule.reverseChapters) {
        chapterNodes = [...chapterNodes].reverse()
      }
      const chapters: ComicChapterInput[] = []
      const seenChapters = new Set<string>()
      for (let i = 0; i < chapterNodes.length; i++) {
        const node = chapterNodes[i]
        const linkEl = rule.chapterUrlSelector ? queryFirst(node, rule.chapterUrlSelector) ?? node : node
        const rawHref = readAttrOrHref(linkEl, rule.chapterUrlAttr || 'href')
        const chUrl = rawHref ? resolveComicHttpUrl(finalUrl, rawHref) : null
        if (!chUrl || seenChapters.has(chUrl)) continue
        seenChapters.add(chUrl)
        const chTitle =
          (rule.chapterTitleSelector ? readText(queryFirst(node, rule.chapterTitleSelector)) : readText(linkEl)) ||
          `第 ${chapters.length + 1} 话`
        chapters.push({
          remoteId: chUrl,
          title: chTitle,
          sourceUrl: chUrl,
          remoteUrl: chUrl
        })
      }

      return {
        remoteId: finalUrl,
        title,
        ...(author ? { author } : {}),
        ...(description ? { description } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        ...(res.headers.etag ? { etag: res.headers.etag } : {}),
        headers: defaultHeaders,
        ...(record.defaultDirection ? { defaultDirection: record.defaultDirection } : {}),
        chapters
      }
    },

    async fetchChapterPages(chapter, seriesUrl, ctx) {
      const targetUrl = chapter.sourceUrl || chapter.remoteUrl
      if (!targetUrl) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」缺少地址`)
      }
      const res = await ctx.fetchText(targetUrl, { headers: { ...defaultHeaders, Referer: seriesUrl } })
      const doc = ctx.parseHtml(res.text)
      const finalUrl = res.url || targetUrl
      const imgNodes = queryAll(doc, rule.pageImageSelector)
      const pages: ComicRemotePageInput[] = []
      const seen = new Set<string>()
      for (const img of imgNodes) {
        const rawSrc = readAttrOrHref(img, rule.pageImageAttr)
        const imgUrl = rawSrc ? resolveComicHttpUrl(finalUrl, rawSrc) : null
        if (!imgUrl || seen.has(imgUrl)) continue
        seen.add(imgUrl)
        if (pages.length >= MAX_COMIC_PAGES) {
          throw new ComicSourceError('ERR_LIMIT_EXCEEDED', `单章页数超过上限（${MAX_COMIC_PAGES} 页）`)
        }
        pages.push({
          url: imgUrl,
          headers: { ...defaultHeaders, Referer: finalUrl }
        })
      }
      if (pages.length === 0) {
        throw new ComicSourceError('ERR_NOT_SUPPORTED', `章节「${chapter.title}」未提取到漫画图片`)
      }
      return pages
    }
  }
}

/** Compile a custom comic source record (`json` or `js`) into a runnable `ComicSourceAdapter`. */
export function compileCustomComicSource(record: CustomComicSourceRecord): ComicSourceAdapter {
  if (record.kind === 'json') {
    return compileJsonComicSource(record)
  }
  const profile: ComicSourceProfile = {
    id: record.id,
    name: record.name,
    urlPatterns: record.urlPatterns,
    adapter: 'adapter.js',
    adapterCode: record.adapterCode,
    defaultDirection: record.defaultDirection,
    rateLimitMs: record.rateLimitMs,
    headers: record.headers
  }
  return compilePluginComicAdapter(profile, undefined, {
    supportsSearch: record.supportsSearch,
    browseTabs: record.browseTabs,
    lang: record.lang,
    homepage: record.homepage
  })
}

/**
 * Parse raw JSON text containing either:
 * - a single custom comic source object,
 * - an array of sources, or
 * - a subscription repository object `{ name?, sources: [...] }`.
 */
const VENERA_INDEX_REASON =
  '该链接为 Venera 图源索引格式，暂不兼容 MoonBeam（MoonBeam 图源需包含 kind: "json"|"js"、urlPatterns 与 jsonRule/adapterCode，或通过 Suwayomi + OPDS 书库接入）'
const MIHON_INDEX_REASON =
  '该链接为 Mihon / Tachiyomi 扩展索引（Android APK），无法直接导入 MoonBeam，请通过 Suwayomi + OPDS 书库接入'

export function parseComicSourceImportText(
  rawText: string,
  subscriptionUrl?: string
): { valid: CustomComicSourceInput[]; skipped: Array<{ id?: string; name?: string; reason: string }> } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    throw new Error(`图源 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`)
  }

  let rawList: unknown[]
  if (Array.isArray(parsed)) {
    rawList = parsed
  } else if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>
    if (Array.isArray(rec.sources)) {
      rawList = rec.sources
    } else {
      rawList = [parsed]
    }
  } else {
    throw new Error('图源导入内容必须为 JSON 对象或数组')
  }

  const valid: CustomComicSourceInput[] = []
  const skipped: Array<{ id?: string; name?: string; reason: string }> = []
  for (const item of rawList) {
    const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const id = typeof rec.id === 'string' ? rec.id : undefined
    const name = typeof rec.name === 'string' ? rec.name : undefined
    if (rec.kind === undefined && typeof rec.fileName === 'string' && typeof rec.key === 'string') {
      skipped.push({ ...(id ? { id } : {}), ...(name ? { name } : {}), reason: VENERA_INDEX_REASON })
      continue
    }
    if (rec.kind === undefined && typeof rec.apk === 'string' && typeof rec.pkg === 'string') {
      skipped.push({ ...(id ? { id } : {}), ...(name ? { name } : {}), reason: MIHON_INDEX_REASON })
      continue
    }
    try {
      const candidate: CustomComicSourceInput = {
        ...(item as CustomComicSourceInput),
        ...(subscriptionUrl && !rec.subscriptionUrl ? { subscriptionUrl } : {})
      }
      valid.push(validateCustomComicSourceInput(candidate))
    } catch (err) {
      skipped.push({
        ...(id ? { id } : {}),
        ...(name ? { name } : {}),
        reason: err instanceof Error ? err.message : String(err)
      })
    }
  }
  return { valid, skipped }
}
