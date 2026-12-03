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
  if (/^(?:https?|data|moonbeam-asset|mailto|javascript|blob):/i.test(trimmed)) return true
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
