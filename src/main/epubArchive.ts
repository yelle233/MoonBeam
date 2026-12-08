import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export interface ParsedEpubArchive {
  title: string | null
  html: string
  toc: Array<{ id: string; title: string; level: number }>
  coverBytes: Buffer | null
  coverMime: string | null
  extractedImages: number
}

interface ZipEntry {
  name: string
  data: Buffer
}

// Bumped whenever extraction output changes so existing books are re-extracted on next open.
export const EPUB_ARCHIVE_VERSION = 2
const START_TAG_RE = /<[a-zA-Z][\w:.-]*(?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*\s*\/?>/g

export function isEpubArchiveCurrent(bookJsonPath: string): boolean {
  const expected = `{"v":${EPUB_ARCHIVE_VERSION},`
  try {
    const fd = fs.openSync(bookJsonPath, 'r')
    try {
      const head = Buffer.alloc(Buffer.byteLength(expected))
      fs.readSync(fd, head, 0, head.length, 0)
      return head.toString('utf8') === expected
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

const MAX_ENTRY_BYTES = 25 * 1024 * 1024
const MAX_TOTAL_BYTES = 150 * 1024 * 1024
const MAX_ENTRIES = 4000

function isUnsafeArchivePath(name: string): boolean {
  if (!name) return true
  if (name.includes('..')) return true
  if (name.startsWith('/') || name.startsWith('\\')) return true
  if (/^[a-zA-Z]:/.test(name)) return true
  return false
}

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  // Locate End of Central Directory (scan backwards through the last 64 KB)
  let eocdPos = -1
  const scanStart = Math.max(0, buf.length - 65536 - 22)
  for (let i = buf.length - 22; i >= scanStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) throw new Error('无效的 EPUB：找不到 ZIP 中央目录')
  const cdCount = buf.readUInt16LE(eocdPos + 10)
  let pos = buf.readUInt32LE(eocdPos + 16)
  let totalBytes = 0
  let count = 0

  for (let e = 0; e < cdCount && pos + 46 <= buf.length; e++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break
    const method = buf.readUInt16LE(pos + 10)
    const compressedSize = buf.readUInt32LE(pos + 20)
    const uncompressedSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOffset = buf.readUInt32LE(pos + 42)
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen)
    pos += 46 + nameLen + extraLen + commentLen

    if (!name || name.endsWith('/')) continue
    if (name.startsWith('__MACOSX/') || name.endsWith('.DS_Store')) continue
    if (isUnsafeArchivePath(name)) continue
    if (++count > MAX_ENTRIES) throw new Error('EPUB 文件条目过多')
    if (uncompressedSize > MAX_ENTRY_BYTES) continue
    if (method !== 0 && method !== 8) continue

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    if (dataStart + compressedSize > buf.length) continue
    const compressed = buf.subarray(dataStart, dataStart + compressedSize)

    let data: Buffer
    try {
      data = method === 8 ? zlib.inflateRawSync(compressed) : Buffer.from(compressed)
    } catch {
      continue
    }
    totalBytes += data.length
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error('EPUB 解压体积过大')
    entries.set(name, data)
  }
  return entries
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function stripXmlTags(text: string): string {
  return decodeXmlEntities(text.replace(/<[^>]+>/g, '')).trim()
}

function posixNormalize(p: string): string {
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      parts.pop()
      continue
    }
    parts.push(seg)
  }
  return parts.join('/')
}

function resolveRelative(baseDir: string, href: string): string {
  if (!baseDir) return posixNormalize(href)
  return posixNormalize(`${baseDir}/${href}`)
}

function lookupEntry(entries: Map<string, Buffer>, archivePath: string): Buffer | null {
  const direct = entries.get(archivePath)
  if (direct) return direct
  try {
    const decoded = decodeURIComponent(archivePath)
    if (decoded !== archivePath) {
      const hit = entries.get(decoded)
      if (hit) return hit
    }
  } catch {
    // ignore malformed escape sequences
  }
  const lower = archivePath.toLowerCase()
  for (const [key, value] of entries) {
    if (key.toLowerCase() === lower) return value
  }
  return null
}

function parseAttributes(tagSrc: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(tagSrc)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[3] ?? m[4] ?? '')
  }
  return attrs
}

export function sanitizeAnchorId(raw: string): string {
  return raw
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif'])

export function extractAndArchiveEpub(params: {
  epubBuffer: Buffer
  docId: string
  filesDir: string
}): ParsedEpubArchive {
  const { epubBuffer, docId, filesDir } = params
  const entries = readZipEntries(epubBuffer)

  // --- OPF discovery via META-INF/container.xml ---
  let opfPath: string | null = null
  const containerData = lookupEntry(entries, 'META-INF/container.xml')
  if (containerData) {
    const containerXml = containerData.toString('utf8')
    const rootfileMatch = /<rootfile\b[^>]*>/i.exec(containerXml)
    if (rootfileMatch) {
      const attrs = parseAttributes(rootfileMatch[0])
      if (attrs['full-path']) opfPath = posixNormalize(attrs['full-path'])
    }
  }
  if (!opfPath || !entries.has(opfPath)) {
    opfPath = null
    for (const key of entries.keys()) {
      if (key.toLowerCase().endsWith('.opf')) {
        opfPath = key
        break
      }
    }
  }
  if (!opfPath) throw new Error('无效的 EPUB：找不到 OPF 清单文件')
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : ''
  const opfXml = entries.get(opfPath)!.toString('utf8')

  // --- Metadata ---
  const titleMatch = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml)
  const title = titleMatch ? stripXmlTags(titleMatch[1]) || null : null

  // --- Manifest ---
  interface ManifestItem {
    id: string
    href: string
    archivePath: string
    mediaType: string
    properties: string
  }
  const manifestById = new Map<string, ManifestItem>()
  const manifestBlock = /<manifest\b[^>]*>([\s\S]*?)<\/manifest>/i.exec(opfXml)?.[1] ?? ''
  const itemRe = /<item\b[^>]*\/?>/gi
  let itemMatch: RegExpExecArray | null
  while ((itemMatch = itemRe.exec(manifestBlock)) !== null) {
    const attrs = parseAttributes(itemMatch[0])
    if (!attrs.id || !attrs.href) continue
    let archivePath = resolveRelative(opfDir, attrs.href)
    try {
      archivePath = resolveRelative(opfDir, decodeURIComponent(attrs.href))
    } catch {
      // keep encoded path
    }
    manifestById.set(attrs.id, {
      id: attrs.id,
      href: attrs.href,
      archivePath,
      mediaType: (attrs['media-type'] ?? '').toLowerCase(),
      properties: attrs.properties ?? ''
    })
  }
  const findManifestByPath = (archivePath: string): ManifestItem | null => {
    const lower = archivePath.toLowerCase()
    for (const item of manifestById.values()) {
      if (item.archivePath.toLowerCase() === lower) return item
    }
    return null
  }

  // --- Spine ---
  const spineBlock = /<spine\b([^>]*)>([\s\S]*?)<\/spine>/i.exec(opfXml)
  const spineAttrs = spineBlock ? parseAttributes(`<spine ${spineBlock[1]}>`) : {}
  const spineTocId = spineAttrs.toc ?? ''
  const spine: ManifestItem[] = []
  const nonLinear: ManifestItem[] = []
  if (spineBlock) {
    const itemrefRe = /<itemref\b[^>]*\/?>/gi
    let refMatch: RegExpExecArray | null
    while ((refMatch = itemrefRe.exec(spineBlock[2])) !== null) {
      const attrs = parseAttributes(refMatch[0])
      const item = attrs.idref ? manifestById.get(attrs.idref) : null
      if (!item) continue
      if (!item.mediaType.includes('xhtml') && !item.mediaType.includes('html')) continue
      if ((attrs.linear ?? 'yes').toLowerCase() === 'no') nonLinear.push(item)
      else spine.push(item)
    }
  }
  if (spine.length === 0) spine.push(...nonLinear)
  if (spine.length === 0) throw new Error('无效的 EPUB：spine 中没有可阅读的章节')

  // --- Cover image detection (3 tiers) ---
  let coverBytes: Buffer | null = null
  let coverMime: string | null = null
  const coverFromItem = (item: ManifestItem | undefined | null): boolean => {
    if (!item) return false
    if (item.mediaType.startsWith('image/')) {
      const data = lookupEntry(entries, item.archivePath)
      if (data) {
        coverBytes = data
        coverMime = item.mediaType
        return true
      }
      return false
    }
    if (item.mediaType.includes('xhtml') || item.mediaType.includes('html')) {
      const data = lookupEntry(entries, item.archivePath)
      if (!data) return false
      const html = data.toString('utf8')
      const imgMatch = /<img\b[^>]*>/i.exec(html)
      const imageMatch = /<image\b[^>]*>/i.exec(html)
      const tagSrc = imgMatch?.[0] ?? imageMatch?.[0]
      if (!tagSrc) return false
      const attrs = parseAttributes(tagSrc)
      const href = attrs.src ?? attrs.href ?? attrs['xlink:href']
      if (!href) return false
      const itemDir = item.archivePath.includes('/')
        ? item.archivePath.slice(0, item.archivePath.lastIndexOf('/'))
        : ''
      const imgPath = resolveRelative(itemDir, href.split('#')[0])
      const imgData = lookupEntry(entries, imgPath)
      if (!imgData) return false
      const imgItem = findManifestByPath(imgPath)
      coverBytes = imgData
      coverMime = imgItem?.mediaType ?? `image/${path.extname(imgPath).slice(1).toLowerCase() || 'png'}`
      return true
    }
    return false
  }
  // tier 1: properties="cover-image"
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('cover-image')) {
      if (coverFromItem(item)) break
    }
  }
  // tier 2: <meta name="cover" content="ID">
  if (!coverBytes) {
    const metaRe = /<meta\b[^>]*\/?>/gi
    let metaMatch: RegExpExecArray | null
    while ((metaMatch = metaRe.exec(opfXml)) !== null) {
      const attrs = parseAttributes(metaMatch[0])
      if ((attrs.name ?? '').toLowerCase() === 'cover' && attrs.content) {
        if (coverFromItem(manifestById.get(attrs.content))) break
      }
    }
  }
  // tier 3: manifest image whose id/href matches /(^|\/|[-_])cover/i
  if (!coverBytes) {
    for (const item of manifestById.values()) {
      if (!item.mediaType.startsWith('image/')) continue
      if (/(^|\/|[-_])cover/i.test(item.id) || /(^|\/|[-_])cover/i.test(item.href)) {
        if (coverFromItem(item)) break
      }
    }
  }

  // --- Assets output ---
  const assetsDir = path.join(filesDir, `${docId}-assets`)
  let assetsDirCreated = false
  const ensureAssetsDir = (): void => {
    if (!assetsDirCreated) {
      fs.mkdirSync(assetsDir, { recursive: true })
      assetsDirCreated = true
    }
  }
  const assetNameByPath = new Map<string, string>()
  let extractedImages = 0
  const archiveImage = (archivePath: string): string | null => {
    const cached = assetNameByPath.get(archivePath)
    if (cached) return cached
    const data = lookupEntry(entries, archivePath)
    if (!data) return null
    const ext = path.extname(archivePath).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(ext)) return null
    ensureAssetsDir()
    const digest = crypto.createHash('sha1').update(archivePath).digest('hex').slice(0, 8)
    const safeBase = path
      .basename(archivePath, ext)
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/-{2,}/g, '-')
      .slice(0, 60) || 'img'
    const storedName = `${digest}-${safeBase}${ext}`
    fs.writeFileSync(path.join(assetsDir, storedName), data)
    assetNameByPath.set(archivePath, storedName)
    extractedImages += 1
    return storedName
  }
  const assetUrlFor = (archivePath: string): string | null => {
    const stored = archiveImage(archivePath)
    return stored ? `moonbeam-asset://files/${docId}-assets/${encodeURIComponent(stored)}` : null
  }

  // --- Chapter assembly ---
  const readableSpine = spine.filter((chapter) => lookupEntry(entries, chapter.archivePath) !== null)
  if (readableSpine.length === 0) throw new Error('无效的 EPUB：spine 中没有可阅读的章节')
  const chapterIdsSeen: Array<Set<string>> = []
  const htmlParts: string[] = []
  const chapterArchivePaths: string[] = []

  readableSpine.forEach((chapter, i) => {
    chapterArchivePaths.push(chapter.archivePath)
    const raw = lookupEntry(entries, chapter.archivePath)!
    let content = raw.toString('utf8')
    const chapterDir = chapter.archivePath.includes('/')
      ? chapter.archivePath.slice(0, chapter.archivePath.lastIndexOf('/'))
      : ''

    // Extract <body> inner HTML (or strip <head> if no body)
    const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(content)
    if (bodyMatch) {
      content = bodyMatch[1]
    } else {
      content = content.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
      content = content.replace(/<\/?(?:html|!DOCTYPE)[^>]*>/gi, '')
    }
    // Strip dangerous/noise blocks defensively
    content = content.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    content = content.replace(/<script\b[^>]*\/?>/gi, '')
    content = content.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    content = content.replace(/<link\b[^>]*\/?>/gi, '')
    content = content.replace(/<meta\b[^>]*\/?>/gi, '')

    // Rewrite element ids, tracking the original sanitized ids seen in this chapter
    const idsInChapter = new Set<string>()
    // Only attributes of real tags are rewritten; `id="..."` in prose or code samples is text.
    content = content.replace(START_TAG_RE, (tag) =>
      tag.replace(/\sid\s*=\s*("([^"]*)"|'([^']*)')/i, (match, _q, d, s) => {
        const original = d ?? s ?? ''
        if (!original) return match
        const sanitized = sanitizeAnchorId(original)
        if (sanitized) idsInChapter.add(sanitized)
        return ` id="epub-ch-${i}--${sanitized}"`
      }))
    chapterIdsSeen.push(idsInChapter)

    // Replace <svg> wrappers that only contain a single <image> with a plain <img>
    content = content.replace(
      /<svg\b[^>]*>(\s*<image\b[^>]*(?:\/>|>\s*<\/image>)\s*)<\/svg>/gi,
      (match, imageTag: string) => {
        if (/<(?:path|rect|circle|line|text|ellipse|polygon|polyline|g|use)\b/i.test(imageTag)) return match
        const attrs = parseAttributes(imageTag)
        const href = attrs.href ?? attrs['xlink:href']
        if (!href || href.startsWith('#') || /^(?:https?|data):/i.test(href)) return match
        const imgPath = resolveRelative(chapterDir, href.split('#')[0])
        const url = assetUrlFor(imgPath)
        if (!url) return match
        return `<p class="mb-epub-cover-wrap"><img src="${url}" alt="" /></p>`
      }
    )

    // Rewrite <img src> pointing to in-archive images
    content = content.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)("([^"]*)"|'([^']*)')/gi,
      (match, prefix, _q, d, s) => {
        const src = d ?? s ?? ''
        if (!src || src.startsWith('#') || /^(?:https?|data|moonbeam-asset):/i.test(src)) return match
        const imgPath = resolveRelative(chapterDir, src.split('#')[0])
        const url = assetUrlFor(imgPath)
        if (!url) return match
        return `${prefix}"${url}"`
      }
    )

    htmlParts.push(
      `<div class="mb-epub-chapter-anchor${i > 0 ? ' is-chapter-break' : ''}" id="epub-ch-${i}" data-epub-chapter="${i}"></div>\n${content}`
    )
  })

  // Resolve internal <a href> links across the assembled chapters.
  // Build per-chapter HTML once links can map to final anchor ids.
  const chapterPathToIndex = new Map<string, number>()
  chapterArchivePaths.forEach((p, idx) => {
    chapterPathToIndex.set(p.toLowerCase(), idx)
  })
  const resolveEpubHref = (
    href: string,
    chapterDir: string,
    currentIndex: number
  ): string | null => {
    if (!href.startsWith('#') && /^(?:https?|mailto|data|moonbeam-asset):/i.test(href)) return null
    let targetIndex = currentIndex
    let fragment = ''
    if (href.startsWith('#')) {
      fragment = href.slice(1)
    } else {
      const hashIdx = href.indexOf('#')
      const filePart = hashIdx >= 0 ? href.slice(0, hashIdx) : href
      fragment = hashIdx >= 0 ? href.slice(hashIdx + 1) : ''
      const targetPath = resolveRelative(chapterDir, filePart)
      let resolvedIndex = chapterPathToIndex.get(targetPath.toLowerCase())
      if (resolvedIndex === undefined) {
        try {
          resolvedIndex = chapterPathToIndex.get(resolveRelative(chapterDir, decodeURIComponent(filePart)).toLowerCase())
        } catch {
          // ignore malformed escapes
        }
      }
      if (resolvedIndex === undefined) return null
      targetIndex = resolvedIndex
    }
    if (!fragment) return `#epub-ch-${targetIndex}`
    let decodedFragment = fragment
    try {
      decodedFragment = decodeURIComponent(fragment)
    } catch {
      // keep raw
    }
    const sanitized = sanitizeAnchorId(decodedFragment)
    if (sanitized && chapterIdsSeen[targetIndex]?.has(sanitized)) {
      return `#epub-ch-${targetIndex}--${sanitized}`
    }
    return `#epub-ch-${targetIndex}`
  }
  const finalParts = htmlParts.map((partHtml, i) => {
    const chapter = readableSpine[i]
    if (!chapter) return partHtml
    const chapterDir = chapter.archivePath.includes('/')
      ? chapter.archivePath.slice(0, chapter.archivePath.lastIndexOf('/'))
      : ''
    return partHtml.replace(
      /(<a\b[^>]*?\bhref\s*=\s*)("([^"]*)"|'([^']*)')/gi,
      (match, prefix, _q, d, s) => {
        const href = d ?? s ?? ''
        const resolved = resolveEpubHref(href, chapterDir, i)
        if (!resolved) return match
        return `${prefix}"${resolved}"`
      }
    )
  })

  // --- Hierarchical TOC: EPUB3 nav first, NCX fallback ---
  interface RawTocEntry {
    href: string
    title: string
    level: number
    baseDir: string
  }
  const rawToc: RawTocEntry[] = []

  const navItem = [...manifestById.values()].find((item) =>
    item.properties.split(/\s+/).includes('nav')
  )
  if (navItem) {
    const navData = lookupEntry(entries, navItem.archivePath)
    if (navData) {
      const navHtml = navData.toString('utf8')
      const navDir = navItem.archivePath.includes('/')
        ? navItem.archivePath.slice(0, navItem.archivePath.lastIndexOf('/'))
        : ''
      // Prefer the <nav epub:type="toc"> block; fall back to the first <nav> with <ol>
      let navBlock: string | null = null
      const navRe = /<nav\b[^>]*>[\s\S]*?<\/nav>/gi
      let navMatch: RegExpExecArray | null
      let firstNavWithOl: string | null = null
      while ((navMatch = navRe.exec(navHtml)) !== null) {
        const block = navMatch[0]
        if (!firstNavWithOl && /<ol\b/i.test(block)) firstNavWithOl = block
        if (/epub:type\s*=\s*["'][^"']*\btoc\b/i.test(block) || /epub:type\s*=\s*["']toc["']/i.test(block)) {
          navBlock = block
          break
        }
      }
      navBlock = navBlock ?? firstNavWithOl
      if (navBlock) {
        // Tokenize nested <ol>/<li>/<a> structure, tracking li depth for hierarchy
        const tokenRe = /<(ol|li)\b[^>]*>|<\/(ol|li)>|<a\b[^>]*>[\s\S]*?<\/a>/gi
        let depth = 0
        let token: RegExpExecArray | null
        while ((token = tokenRe.exec(navBlock)) !== null) {
          const full = token[0]
          if (token[1]) {
            if (token[1].toLowerCase() === 'li') depth += 1
          } else if (token[2]) {
            if (token[2].toLowerCase() === 'li') depth = Math.max(0, depth - 1)
          } else if (/^<a\b/i.test(full)) {
            const openTag = /^<a\b[^>]*>/i.exec(full)?.[0] ?? ''
            const attrs = parseAttributes(openTag)
            const href = attrs.href ?? ''
            const text = stripXmlTags(full.replace(/^<a\b[^>]*>/i, '').replace(/<\/a>$/i, ''))
            if (href && text) {
              rawToc.push({
                href,
                title: text,
                level: Math.min(4, Math.max(1, depth)),
                baseDir: navDir
              })
            }
          }
        }
      }
    }
  }

  if (rawToc.length === 0) {
    // EPUB 2 NCX fallback
    let ncxItem: ManifestItem | undefined
    if (spineTocId) ncxItem = manifestById.get(spineTocId)
    if (!ncxItem) {
      ncxItem = [...manifestById.values()].find((item) => item.mediaType === 'application/x-dtbncx+xml')
    }
    if (ncxItem) {
      const ncxData = lookupEntry(entries, ncxItem.archivePath)
      if (ncxData) {
        const ncxXml = ncxData.toString('utf8')
        const ncxDir = ncxItem.archivePath.includes('/')
          ? ncxItem.archivePath.slice(0, ncxItem.archivePath.lastIndexOf('/'))
          : ''
        const tokenRe = /<navPoint\b[^>]*>|<\/navPoint>|<text\b[^>]*>([\s\S]*?)<\/text>|<content\b[^>]*\/?>/gi
        const frames: Array<{ label: string; src: string; depth: number; openPos: number }> = []
        const emitted: Array<{ label: string; src: string; depth: number; openPos: number }> = []
        let token: RegExpExecArray | null
        while ((token = tokenRe.exec(ncxXml)) !== null) {
          const full = token[0]
          const frame = frames[frames.length - 1]
          if (/^<navPoint\b/i.test(full)) {
            frames.push({ label: '', src: '', depth: frames.length + 1, openPos: token.index })
          } else if (/^<\/navPoint>/i.test(full)) {
            const done = frames.pop()
            if (done && done.label && done.src) {
              emitted.push(done)
            }
          } else if (/^<text\b/i.test(full)) {
            if (frame && !frame.label) frame.label = stripXmlTags(token[1] ?? '')
          } else if (/^<content\b/i.test(full)) {
            const attrs = parseAttributes(full)
            if (frame && !frame.src && attrs.src) frame.src = attrs.src
          }
        }
        emitted.sort((a, b) => a.openPos - b.openPos)
        for (const item of emitted) {
          rawToc.push({
            href: item.src,
            title: item.label,
            level: Math.min(4, Math.max(1, item.depth)),
            baseDir: ncxDir
          })
        }
      }
    }
  }

  // Map raw TOC entries onto epub-ch-* anchors
  const toc: Array<{ id: string; title: string; level: number }> = []
  const seenIds = new Set<string>()
  for (const entry of rawToc) {
    const hashIdx = entry.href.indexOf('#')
    const filePart = hashIdx >= 0 ? entry.href.slice(0, hashIdx) : entry.href
    const fragment = hashIdx >= 0 ? entry.href.slice(hashIdx + 1) : ''
    if (!filePart) continue
    const targetPath = resolveRelative(entry.baseDir, filePart)
    let targetIndex = chapterPathToIndex.get(targetPath.toLowerCase())
    if (targetIndex === undefined) {
      try {
        targetIndex = chapterPathToIndex.get(resolveRelative(entry.baseDir, decodeURIComponent(filePart)).toLowerCase())
      } catch {
        // ignore
      }
    }
    if (targetIndex === undefined) continue // target not in spine
    let anchorId = `epub-ch-${targetIndex}`
    if (fragment) {
      let decodedFragment = fragment
      try {
        decodedFragment = decodeURIComponent(fragment)
      } catch {
        // keep raw
      }
      const sanitized = sanitizeAnchorId(decodedFragment)
      if (sanitized && chapterIdsSeen[targetIndex]?.has(sanitized)) {
        anchorId = `epub-ch-${targetIndex}--${sanitized}`
      }
    }
    if (seenIds.has(anchorId) && toc.length > 0) {
      // allow duplicate anchors with distinct titles, but skip exact duplicates
      if (toc.some((t) => t.id === anchorId && t.title === entry.title)) continue
    }
    seenIds.add(anchorId)
    toc.push({ id: anchorId, title: entry.title, level: entry.level })
  }

  const payload = {
    v: EPUB_ARCHIVE_VERSION,
    title,
    html: finalParts.join('\n'),
    toc
  }
  ensureAssetsDir()
  fs.writeFileSync(path.join(assetsDir, 'book.json'), JSON.stringify(payload), 'utf8')

  return {
    title,
    html: payload.html,
    toc,
    coverBytes,
    coverMime,
    extractedImages
  }
}
