import type { ComicChapter, ComicPage, ComicPageLocator } from './types'

export const COMIC_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp'])

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp'
}

export function normalizeComicPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
}

export function guessComicMime(filename: string): string | null {
  const clean = normalizeComicPath(filename)
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  const ext = clean.slice(dot).toLowerCase()
  return MIME_BY_EXT[ext] ?? null
}

export function isSafeComicEntryPath(rawPath: string): boolean {
  if (!rawPath) return false
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(rawPath)) return false
  const normalized = normalizeComicPath(rawPath)
  if (!normalized || normalized.endsWith('/')) return false
  const parts = normalized.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) return false
  if (parts.some((p) => p === '__MACOSX' || p.startsWith('.'))) return false
  const base = parts[parts.length - 1]
  if (base === 'Thumbs.db' || base === 'desktop.ini') return false
  return guessComicMime(base) !== null
}

const naturalCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function splitNaturalTokens(segment: string): Array<string | number> {
  const tokens: Array<string | number> = []
  let i = 0
  while (i < segment.length) {
    const code = segment.charCodeAt(i)
    if (code >= 48 && code <= 57) {
      let j = i + 1
      while (j < segment.length && segment.charCodeAt(j) >= 48 && segment.charCodeAt(j) <= 57) j++
      tokens.push(Number(segment.slice(i, j)))
      i = j
    } else {
      let j = i + 1
      while (j < segment.length && (segment.charCodeAt(j) < 48 || segment.charCodeAt(j) > 57)) j++
      tokens.push(segment.slice(i, j))
      i = j
    }
  }
  return tokens
}

function compareNaturalSegment(a: string, b: string): number {
  const ta = splitNaturalTokens(a)
  const tb = splitNaturalTokens(b)
  const len = Math.min(ta.length, tb.length)
  for (let i = 0; i < len; i++) {
    const va = ta[i]
    const vb = tb[i]
    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return va - vb
    } else {
      const cmp = naturalCollator.compare(String(va), String(vb))
      if (cmp !== 0) return cmp
    }
  }
  return ta.length - tb.length || naturalCollator.compare(a, b)
}

export function compareComicPaths(a: string, b: string): number {
  const pa = normalizeComicPath(a).split('/')
  const pb = normalizeComicPath(b).split('/')
  const len = Math.min(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const cmp = compareNaturalSegment(pa[i], pb[i])
    if (cmp !== 0) return cmp
  }
  return pa.length - pb.length
}

export interface RawComicSortInput {
  relPath: string
  mime: string
  width?: number
  height?: number
}

export function buildComicStructure<T extends RawComicSortInput>(
  rawEntries: T[],
  mapLocator: (entry: T, oneBasedIndex: number) => ComicPageLocator
): { chapters: ComicChapter[]; pages: ComicPage[] } {
  const sorted = [...rawEntries].sort((a, b) => compareComicPaths(a.relPath, b.relPath))
  const chapterKeyFor = (relPath: string): string => {
    const parts = normalizeComicPath(relPath).split('/')
    if (parts.length <= 1) return ''
    return parts.slice(0, -1).join('/')
  }

  const keys = sorted.map((item) => chapterKeyFor(item.relPath))
  const nonEmptyKeys = keys.filter(Boolean)
  let sharedPrefix = ''
  if (nonEmptyKeys.length === sorted.length && nonEmptyKeys.length > 0) {
    const firstRoot = nonEmptyKeys[0].split('/')[0]
    if (nonEmptyKeys.every((k) => k === firstRoot || k.startsWith(`${firstRoot}/`))) {
      sharedPrefix = firstRoot
    }
  }

  const normalizeChapterTitle = (key: string): string => {
    if (!key) return '正文'
    if (sharedPrefix && key === sharedPrefix) return sharedPrefix
    if (sharedPrefix && key.startsWith(`${sharedPrefix}/`)) {
      return key.slice(sharedPrefix.length + 1)
    }
    return key
  }

  const chapters: ComicChapter[] = []
  const pages: ComicPage[] = []
  const chapterMap = new Map<string, ComicChapter>()

  sorted.forEach((entry, idx) => {
    const pageIndex = idx + 1
    const cleanRel = normalizeComicPath(entry.relPath)
    const parts = cleanRel.split('/')
    const name = parts[parts.length - 1] || `page-${pageIndex}`
    const title = normalizeChapterTitle(keys[idx])
    let chapter = chapterMap.get(title)
    if (!chapter) {
      chapter = {
        id: `ch-${chapters.length + 1}`,
        index: chapters.length,
        title,
        startPage: pageIndex,
        pageCount: 0
      }
      chapters.push(chapter)
      chapterMap.set(title, chapter)
    }
    chapter.pageCount += 1
    pages.push({
      index: pageIndex,
      chapterId: chapter.id,
      name,
      mime: entry.mime,
      ...(entry.width && entry.height ? { width: entry.width, height: entry.height } : {}),
      locator: mapLocator(entry, pageIndex)
    })
  })

  return { chapters, pages }
}
