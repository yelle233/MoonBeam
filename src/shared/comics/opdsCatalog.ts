/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { OpdsCatalogEntry, OpdsCatalogFeed } from '../types'
import { assertHttpComicUrl, resolveComicHttpUrl } from './builtinSources'
import { ComicSourceError } from './types'

export const OPDS_LIBRARY_AUTH_PREFIX = 'opds-lib:'

const OPDS_PSE_REL = 'http://vaemendis.net/opds-pse/stream'
const OPDS_PSE_NS = 'http://vaemendis.net/opds-pse/ns'
const OPDS_IMAGE_REL = 'http://opds-spec.org/image'
const OPDS_THUMBNAIL_REL = 'http://opds-spec.org/image/thumbnail'
const NAVIGATION_EXCLUDED_RELS = new Set(['self', 'start', 'up', 'next', 'previous', 'prev', 'first', 'last', 'search', 'alternate'])

export function getOpdsLibraryAuthScopeId(libraryId: string): string {
  return `${OPDS_LIBRARY_AUTH_PREFIX}${libraryId.trim()}`
}

export function normalizeOpdsCatalogUrl(rawUrl: string): string {
  const url = new URL(assertHttpComicUrl(rawUrl))
  url.hash = ''
  return url.toString()
}

function directChildren(parent: Element, localName: string): Element[] {
  return Array.from(parent.children).filter((child) => {
    const name = child.localName || child.tagName.split(':').pop() || child.tagName
    return name === localName
  })
}

function firstDirectText(parent: Element, localName: string): string | undefined {
  const text = directChildren(parent, localName)[0]?.textContent?.trim()
  return text ? text : undefined
}

function readPseCount(link: Element): number | undefined {
  const raw =
    link.getAttribute('pse:count') ??
    link.getAttributeNS?.(OPDS_PSE_NS, 'count') ??
    Array.from(link.attributes).find((attr) => attr.localName === 'count' || attr.name.endsWith(':count'))?.value
  if (!raw) return undefined
  const parsed = Number.parseInt(raw.trim(), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function stripHtmlText(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const text = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > 180 ? `${text.slice(0, 179)}…` : text
}

function normalizeTemplateBraces(url: string): string {
  return url.replace(/%7BsearchTerms%7D/gi, '{searchTerms}').replace(/%7BpageNumber%7D/gi, '{pageNumber}')
}

function decodeAmp(value: string): string {
  return value.replace(/&amp;/g, '&')
}

function resolveLink(baseUrl: string, href: string | null): string | undefined {
  if (!href) return undefined
  return resolveComicHttpUrl(baseUrl, decodeAmp(href)) ?? undefined
}

function parseEntry(entry: Element, baseUrl: string, index: number): OpdsCatalogEntry {
  const title = firstDirectText(entry, 'title') || `条目 ${index + 1}`
  const id = firstDirectText(entry, 'id') || `${baseUrl}#${index}`
  const updatedRaw = firstDirectText(entry, 'updated')
  const updatedAt = updatedRaw && Number.isFinite(Date.parse(updatedRaw)) ? Date.parse(updatedRaw) : undefined
  const authorEl = directChildren(entry, 'author')[0]
  const author = authorEl ? firstDirectText(authorEl, 'name') : undefined
  const subtitle = stripHtmlText(firstDirectText(entry, 'summary') ?? firstDirectText(entry, 'content'))
  const links = directChildren(entry, 'link')

  const pseLink = links.find((link) => link.getAttribute('rel') === OPDS_PSE_REL && link.getAttribute('href'))
  const pseHref = pseLink?.getAttribute('href') ?? ''
  const pseCount = pseLink ? readPseCount(pseLink) : undefined
  const hasTemplate = /(?:\{pageNumber\}|%7BpageNumber%7D)/i.test(pseHref)
  const directImage = links.find((link) => {
    const rel = link.getAttribute('rel') ?? ''
    const type = (link.getAttribute('type') ?? '').toLowerCase()
    return type.startsWith('image/') && rel !== OPDS_IMAGE_REL && rel !== OPDS_THUMBNAIL_REL && Boolean(link.getAttribute('href'))
  })
  const streamable = Boolean((pseLink && (pseCount || hasTemplate)) || directImage)

  const thumbLink =
    links.find((link) => link.getAttribute('rel') === OPDS_THUMBNAIL_REL && link.getAttribute('href')) ??
    links.find((link) => link.getAttribute('rel') === OPDS_IMAGE_REL && link.getAttribute('href'))
  const thumbnailUrl = resolveLink(baseUrl, thumbLink?.getAttribute('href') ?? null)

  const navLink =
    links.find((link) => link.getAttribute('rel') === 'subsection' && link.getAttribute('href')) ??
    links.find((link) => {
      const rel = link.getAttribute('rel') ?? ''
      return (rel.includes('opds-spec.org/sort/') || rel.includes('opds-spec.org/facet')) && Boolean(link.getAttribute('href'))
    }) ??
    links.find((link) => {
      const rel = link.getAttribute('rel') ?? ''
      const type = (link.getAttribute('type') ?? '').toLowerCase()
      if (!link.getAttribute('href')) return false
      if (rel && NAVIGATION_EXCLUDED_RELS.has(rel)) return false
      if (rel.startsWith('http://opds-spec.org/acquisition') || rel === OPDS_PSE_REL || rel === OPDS_IMAGE_REL || rel === OPDS_THUMBNAIL_REL) return false
      if (rel === '' || rel === 'alternate') return type.includes('profile=opds-catalog') || type.includes('application/atom+xml')
      return type.includes('application/atom+xml')
    })
  const navHref = resolveLink(baseUrl, navLink?.getAttribute('href') ?? null)

  if (streamable) {
    const streamHref = pseLink ? resolveLink(baseUrl, pseHref) : resolveLink(baseUrl, directImage?.getAttribute('href') ?? null)
    return {
      id,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(author ? { author } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      kind: 'book',
      href: streamHref ? normalizeTemplateBraces(streamHref) : undefined,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      streamable: true,
      ...(pseCount ? { pageCount: pseCount } : {})
    }
  }
  if (navHref) {
    return {
      id,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(author ? { author } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      kind: 'navigation',
      href: navHref,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      streamable: false
    }
  }
  return {
    id,
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(author ? { author } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    kind: 'book',
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    streamable: false
  }
}

const MIXED_FEED_PATH_RE = /\/books\/(latest|keep-reading|on-deck|new|recent)\b|\/readlists?\b/i
const MIXED_FEED_TITLE_RE = /^(latest books|keep reading|on deck|recently added|new books|最新书籍|继续阅读|最近更新)/i

export function isLikelyMixedBookFeed(
  url: string,
  title: string,
  entries: OpdsCatalogEntry[]
): boolean {
  const hasStreamable = entries.some((entry) => entry.streamable)
  if (!hasStreamable) return false
  const hasNavigation = entries.some((entry) => entry.kind === 'navigation')
  if (hasNavigation) return true
  if (MIXED_FEED_TITLE_RE.test(title.trim())) return true
  try {
    const pathname = new URL(url).pathname
    return MIXED_FEED_PATH_RE.test(pathname)
  } catch {
    return MIXED_FEED_PATH_RE.test(url)
  }
}

export function parseOpdsCatalogFeed(
  doc: Document,
  baseUrl: string
): { feed: OpdsCatalogFeed; openSearchDescUrl?: string } {
  const root = doc.documentElement
  const rootName = root?.localName || root?.tagName?.split(':').pop()
  if (!root || rootName !== 'feed') {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'OPDS 响应根节点必须为 <feed>')
  }

  const links = directChildren(root, 'link')
  const findHref = (...rels: string[]) => {
    const link = links.find((item) => rels.includes(item.getAttribute('rel') ?? '') && item.getAttribute('href'))
    return resolveLink(baseUrl, link?.getAttribute('href') ?? null)
  }

  let openSearchDescUrl: string | undefined
  let searchTemplate: string | undefined
  const searchLink = links.find((link) => link.getAttribute('rel') === 'search' && link.getAttribute('href'))
  if (searchLink) {
    const type = (searchLink.getAttribute('type') ?? '').toLowerCase()
    const href = searchLink.getAttribute('href') ?? ''
    if (type.includes('opensearchdescription+xml')) {
      openSearchDescUrl = resolveLink(baseUrl, href)
    } else if (/(?:\{searchTerms\}|%7BsearchTerms%7D)/i.test(href)) {
      const resolved = resolveLink(baseUrl, href)
      searchTemplate = resolved ? normalizeTemplateBraces(resolved) : undefined
    }
  }

  const entries = directChildren(root, 'entry').map((entry, index) => parseEntry(entry, baseUrl, index))
  const feedCoverLink = links.find((link) => {
    const rel = link.getAttribute('rel') ?? ''
    return (rel === OPDS_THUMBNAIL_REL || rel === OPDS_IMAGE_REL) && Boolean(link.getAttribute('href'))
  })
  const importable = entries.filter((entry) => entry.streamable)
  const coverUrl = resolveLink(baseUrl, feedCoverLink?.getAttribute('href') ?? null) ?? entries.find((entry) => entry.thumbnailUrl)?.thumbnailUrl

  const title = firstDirectText(root, 'title') || 'OPDS'
  const subtitle = stripHtmlText(firstDirectText(root, 'subtitle') ?? firstDirectText(root, 'summary'))
  const isMixedBookFeed = isLikelyMixedBookFeed(baseUrl, title, entries)
  const feed: OpdsCatalogFeed = {
    url: baseUrl,
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(findHref('start') ? { startUrl: findHref('start') } : {}),
    ...(findHref('up') ? { upUrl: findHref('up') } : {}),
    ...(findHref('next') ? { nextUrl: findHref('next') } : {}),
    ...(findHref('previous', 'prev') ? { prevUrl: findHref('previous', 'prev') } : {}),
    ...(searchTemplate ? { searchTemplate } : {}),
    canImportFeed: importable.length > 0,
    ...(isMixedBookFeed ? { isMixedBookFeed: true } : {}),
    importableChapterCount: importable.length,
    importablePageCount: importable.reduce((sum, entry) => sum + (entry.pageCount || 0), 0),
    ...(coverUrl ? { coverUrl } : {}),
    entries
  }
  return { feed, ...(openSearchDescUrl ? { openSearchDescUrl } : {}) }
}

function collectByLocalName(root: Element, localName: string): Element[] {
  const out: Element[] = []
  const walk = (el: Element): void => {
    for (const child of Array.from(el.children)) {
      if ((child.localName || child.tagName.split(':').pop()) === localName) out.push(child)
      walk(child)
    }
  }
  walk(root)
  return out
}

export function parseOpenSearchTemplate(doc: Document, baseUrl: string): string | undefined {
  const root = doc.documentElement
  const urls = root ? collectByLocalName(root, 'Url') : []
  const withTemplate = urls.filter((el) => Boolean(el.getAttribute('template')))
  const chosen =
    withTemplate.find((el) => {
      const type = (el.getAttribute('type') ?? '').toLowerCase()
      return type.includes('atom+xml') || type.includes('opds-catalog')
    }) ?? withTemplate[0]
  const template = chosen?.getAttribute('template')
  if (!template) return undefined
  const resolved = resolveComicHttpUrl(baseUrl, decodeAmp(template))
  return resolved ? normalizeTemplateBraces(resolved) : undefined
}

export function expandOpenSearchTemplate(template: string, query: string): string | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  const encoded = encodeURIComponent(trimmed)
  const expanded = template
    .replace(/\{searchTerms\}|%7BsearchTerms%7D/gi, encoded)
    .replace(/\{[^}]*\?\}/g, '')
    .replace(/%7B[^%]*%3F%7D/gi, '')
  try {
    const url = new URL(expanded)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}
