import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.avif',
  '.ico'
])

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])

export function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(targetPath)
  const rel = path.relative(resolvedBase, resolvedTarget)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function isAllowedMoonbeamAssetPath(
  absPath: string,
  capturesDir: string,
  filesDir: string
): boolean {
  if (isPathInsideDir(absPath, capturesDir)) return true
  if (isPathInsideDir(absPath, filesDir)) {
    const rel = path.relative(path.resolve(filesDir), path.resolve(absPath))
    return /^[^/\\]+-assets[/\\]/.test(rel)
  }
  return false
}

function stripQueryAndHash(raw: string): string {
  return raw.replace(/[?#].*$/, '')
}

function tryDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function isRemoteOrSpecialUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return true
  if (/^(?:https?|data|moonbeam-asset|moonbeam-doc|mailto|javascript|blob):/i.test(trimmed)) return true
  return false
}

function resolveLocalImageFile(
  rawTarget: string,
  sourceFilePath: string,
  searchSiblingDirs: boolean
): string | null {
  let cleaned = rawTarget.trim()
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  if (!cleaned || isRemoteOrSpecialUrl(cleaned)) return null

  const variants: string[] = []
  if (/^file:\/\//i.test(cleaned)) {
    try {
      variants.push(fileURLToPath(stripQueryAndHash(cleaned)))
    } catch {
      return null
    }
  } else {
    const withoutQuery = stripQueryAndHash(cleaned)
    variants.push(withoutQuery)
    const decoded = tryDecodeUri(withoutQuery)
    if (decoded !== withoutQuery) variants.push(decoded)
  }

  const mdDir = path.dirname(sourceFilePath)
  const mdBase = path.basename(sourceFilePath, path.extname(sourceFilePath))

  for (const variant of variants) {
    const candidates: string[] = []
    if (path.isAbsolute(variant) || /^[a-zA-Z]:[\\/]/.test(variant)) {
      candidates.push(path.normalize(variant))
    } else {
      candidates.push(path.resolve(mdDir, variant))
      if (searchSiblingDirs && !variant.includes('/') && !variant.includes('\\')) {
        for (const sub of [
          'assets',
          'images',
          'img',
          'attachments',
          'media',
          `${mdBase}.assets`,
          `${mdBase}_assets`
        ]) {
          candidates.push(path.resolve(mdDir, sub, variant))
        }
      }
    }

    for (const candidate of candidates) {
      const ext = path.extname(candidate).toLowerCase()
      if (!IMAGE_EXTENSIONS.has(ext)) continue
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate
        }
      } catch {
        // ignore unreadable path
      }
    }
  }

  return null
}

export function bundleMarkdownLocalImages(params: {
  markdown: string
  sourceFilePath: string
  docId: string
  filesDir: string
}): { markdown: string; copiedCount: number } {
  const { sourceFilePath, docId, filesDir } = params
  let text = params.markdown

  // Protect fenced code blocks & inline code so documentation examples are not rewritten
  const codeTokens: Array<{ placeholder: string; raw: string }> = []
  text = text.replace(/(^|\n)(```[\s\S]*?\n```|~~~[\s\S]*?\n~~~)/g, (_m, lead, block) => {
    const placeholder = `@@MB_ASSET_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw: block })
    return `${lead}${placeholder}`
  })
  text = text.replace(/`[^`\n]+`/g, (raw) => {
    const placeholder = `@@MB_ASSET_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw })
    return placeholder
  })

  const copiedBySource = new Map<string, string>()
  const assetsDir = path.join(filesDir, `${docId}-assets`)
  let assetCounter = 0

  const archiveImage = (absSource: string): string => {
    const cached = copiedBySource.get(absSource)
    if (cached) return cached

    fs.mkdirSync(assetsDir, { recursive: true })
    const ext = path.extname(absSource).toLowerCase() || '.png'
    const digest = crypto.createHash('sha1').update(absSource).digest('hex').slice(0, 8)
    const storedName = `img-${String(++assetCounter).padStart(3, '0')}-${digest}${ext}`
    fs.copyFileSync(absSource, path.join(assetsDir, storedName))

    const assetUrl = `moonbeam-asset://files/${docId}-assets/${storedName}`
    copiedBySource.set(absSource, assetUrl)
    return assetUrl
  }

  // 1. Obsidian wiki-link images: ![[path/to/img.png]] or ![[img.png|alt or width]]
  text = text.replace(/!\[\[([^\]|\n]+?)(?:\|([^\]]*))?\]\]/g, (full, rawTarget: string, rawMeta?: string) => {
    const resolved = resolveLocalImageFile(rawTarget, sourceFilePath, true)
    if (!resolved) return full
    const assetUrl = archiveImage(resolved)
    const meta = (rawMeta ?? '').trim()
    if (/^\d+(?:x\d+)?$/i.test(meta)) {
      const width = meta.split(/x/i)[0]
      return `<img src="${assetUrl}" width="${width}" alt="" />`
    }
    return `![${meta}](${assetUrl})`
  })

  // 2. Standard Markdown inline images: ![alt](target "optional title")
  text = text.replace(
    /!\[([^\]]*)\]\((\s*<[^>\n]+>|\s*[^\s()]+(?:\([^()\s]*\)[^\s()]*)*)((?:\s+(?:"[^"]*"|'[^']*'))?\s*)\)/g,
    (full, alt: string, rawTarget: string, trailingTitle: string) => {
      const resolved = resolveLocalImageFile(rawTarget, sourceFilePath, false)
      if (!resolved) return full
      const assetUrl = archiveImage(resolved)
      return `![${alt}](${assetUrl}${trailingTitle})`
    }
  )

  // 3. Reference-style Markdown definitions pointing to local images: [ref]: ./assets/fig.png
  text = text.replace(
    /^([ \t]{0,3}\[[^\]]+\]:[ \t]*)(<[^>\n]+>|[^\s\n]+)([ \t]*(?:"[^"]*"|'[^']*'|\([^)]*\))?[ \t]*)$/gm,
    (full, prefix: string, rawTarget: string, suffix: string) => {
      const resolved = resolveLocalImageFile(rawTarget, sourceFilePath, false)
      if (!resolved) return full
      const assetUrl = archiveImage(resolved)
      return `${prefix}${assetUrl}${suffix}`
    }
  )

  // 4. Inline HTML <img src="..."> tags
  text = text.replace(
    /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>/gi,
    (full, before: string, dQuote?: string, sQuote?: string, unquoted?: string, after?: string) => {
      const rawSrc = dQuote ?? sQuote ?? unquoted ?? ''
      const resolved = resolveLocalImageFile(rawSrc, sourceFilePath, false)
      if (!resolved) return full
      const assetUrl = archiveImage(resolved)
      return `<img${before}src="${assetUrl}"${after ?? ''}>`
    }
  )

  for (const token of codeTokens) {
    text = text.replace(token.placeholder, () => token.raw)
  }

  return { markdown: text, copiedCount: copiedBySource.size }
}

/**
 * Resolves a relative/local Markdown link target (`./other.md`, `folder/note.md#sec`, `[[other]]`)
 * relative to `sourceFilePath`, returning its canonical file path and optional heading fragment.
 */
export function resolveLocalMarkdownLink(
  rawTarget: string,
  sourceFilePath: string,
  allowExtensionless = false
): { filePath: string; fragment: string } | null {
  let cleaned = rawTarget.trim()
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  if (!cleaned || isRemoteOrSpecialUrl(cleaned)) return null

  const hashIdx = cleaned.indexOf('#')
  const baseRaw = hashIdx >= 0 ? cleaned.slice(0, hashIdx) : cleaned
  const fragment = hashIdx >= 0 ? cleaned.slice(hashIdx + 1).trim() : ''
  const withoutQuery = baseRaw.replace(/\?.*$/, '').trim()
  if (!withoutQuery) return null

  const variants: string[] = []
  if (/^file:\/\//i.test(withoutQuery)) {
    try {
      variants.push(fileURLToPath(withoutQuery))
    } catch {
      return null
    }
  } else {
    variants.push(withoutQuery)
    const decoded = tryDecodeUri(withoutQuery)
    if (decoded !== withoutQuery) variants.push(decoded)
  }

  const mdDir = path.dirname(sourceFilePath)
  for (const variant of variants) {
    const baseCandidate =
      path.isAbsolute(variant) || /^[a-zA-Z]:[\\/]/.test(variant)
        ? path.normalize(variant)
        : path.resolve(mdDir, variant)

    const ext = path.extname(baseCandidate).toLowerCase()
    const candidates: string[] = []
    if (MARKDOWN_EXTENSIONS.has(ext)) {
      candidates.push(baseCandidate)
    } else if (!ext && allowExtensionless) {
      candidates.push(`${baseCandidate}.md`, `${baseCandidate}.markdown`)
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { filePath: path.resolve(candidate), fragment }
        }
      } catch {
        // ignore unreadable path
      }
    }
  }

  return null
}

/**
 * Rewrites local `.md`/`.markdown` links and cross-file Obsidian wikilinks into
 * `moonbeam-doc://<docId>` URIs so clicking them opens the linked document inside MoonBeam.
 */
export function rewriteMarkdownLocalDocLinks(params: {
  markdown: string
  sourceFilePath: string
  resolveDocId: (targetFilePath: string) => string | null
}): { markdown: string; linkedCount: number } {
  const { sourceFilePath, resolveDocId } = params
  let text = params.markdown

  const codeTokens: Array<{ placeholder: string; raw: string }> = []
  text = text.replace(/(^|\n)(```[\s\S]*?\n```|~~~[\s\S]*?\n~~~)/g, (_m, lead, block) => {
    const placeholder = `@@MB_DOCLINK_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw: block })
    return `${lead}${placeholder}`
  })
  text = text.replace(/`[^`\n]+`/g, (raw) => {
    const placeholder = `@@MB_DOCLINK_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw })
    return placeholder
  })

  const linkedDocIds = new Set<string>()
  const buildDocHref = (resolved: { filePath: string; fragment: string }): string | null => {
    const docId = resolveDocId(resolved.filePath)
    if (!docId) return null
    linkedDocIds.add(docId)
    if (!resolved.fragment) return `moonbeam-doc://${docId}`
    const fragDecoded = tryDecodeUri(resolved.fragment)
    return `moonbeam-doc://${docId}#${encodeURIComponent(fragDecoded)}`
  }

  // 1. Obsidian cross-document wikilinks: [[note]], [[folder/note.md#Heading|Alias]]
  text = text.replace(
    /(?<!!)(?<!\\)\[\[([^\]|\n]+?)(?:\|([^\]]*))?\]\]/g,
    (full, rawTarget: string, rawAlias?: string) => {
      if (rawTarget.trim().startsWith('#')) return full
      const resolved = resolveLocalMarkdownLink(rawTarget, sourceFilePath, true)
      if (!resolved) return full
      const href = buildDocHref(resolved)
      if (!href) return full
      const fallbackLabel = path.basename(
        rawTarget.split('#')[0].trim(),
        path.extname(rawTarget.split('#')[0].trim())
      )
      const label = (rawAlias ?? '').trim() || fallbackLabel || rawTarget.trim()
      return `[${label}](${href})`
    }
  )

  // 2. Standard Markdown inline links: [text](./sub/doc.md#section "title")
  text = text.replace(
    /(?<!!)\[([^\]]+)\]\((\s*<[^>\n]+>|\s*[^\s()]+(?:\([^()\s]*\)[^\s()]*)*)((?:\s+(?:"[^"]*"|'[^']*'))?\s*)\)/g,
    (full, label: string, rawTarget: string, trailingTitle: string) => {
      const resolved = resolveLocalMarkdownLink(rawTarget, sourceFilePath, false)
      if (!resolved) return full
      const href = buildDocHref(resolved)
      if (!href) return full
      return `[${label}](${href}${trailingTitle})`
    }
  )

  // 3. Reference-style definitions pointing to local Markdown files: [ref]: ./guide.md
  text = text.replace(
    /^([ \t]{0,3}\[[^\]]+\]:[ \t]*)(<[^>\n]+>|[^\s\n]+)([ \t]*(?:"[^"]*"|'[^']*'|\([^)]*\))?[ \t]*)$/gm,
    (full, prefix: string, rawTarget: string, suffix: string) => {
      const resolved = resolveLocalMarkdownLink(rawTarget, sourceFilePath, false)
      if (!resolved) return full
      const href = buildDocHref(resolved)
      if (!href) return full
      return `${prefix}${href}${suffix}`
    }
  )

  // 4. Inline HTML <a href="..."> tags
  text = text.replace(
    /<a\b([^>]*?)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>/gi,
    (full, before: string, dQuote?: string, sQuote?: string, unquoted?: string, after?: string) => {
      const rawHref = dQuote ?? sQuote ?? unquoted ?? ''
      const resolved = resolveLocalMarkdownLink(rawHref, sourceFilePath, false)
      if (!resolved) return full
      const href = buildDocHref(resolved)
      if (!href) return full
      return `<a${before}href="${href}"${after ?? ''}>`
    }
  )

  for (const token of codeTokens) {
    text = text.replace(token.placeholder, () => token.raw)
  }

  return { markdown: text, linkedCount: linkedDocIds.size }
}
