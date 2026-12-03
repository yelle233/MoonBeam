import katex from 'katex'
import mammoth from 'mammoth'
import { marked } from 'marked'
import type { DocChunkInput, DocFormat, TocItem } from '../../../shared/types'
import type { FlowVirtualSection } from './flowVirtualizer'

export interface ParsedFlowDocument {
  html: string
  sections: FlowVirtualSection[]
  toc: TocItem[]
  chunks: DocChunkInput[]
  plainTextLength: number
}

interface MathToken {
  placeholder: string
  tex: string
  displayMode: boolean
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const FORBIDDEN_HTML_TAGS =
  'script, style, iframe, frame, frameset, object, embed, applet, form, base, meta, link, head, noscript, foreignobject, animate, set, animatetransform, use'

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i
const DANGEROUS_STYLE_RE = /expression\s*\(|javascript\s*:|vbscript\s*:|@import|-moz-binding|behavior\s*:|url\s*\(/i

function isSafeUrlAttribute(attrName: string, rawValue: string): boolean {
  const normalized = rawValue.replace(/[\u0000-\u0020]+/g, '').trim()
  if (!normalized) return false
  if (attrName === 'xlink:href') return normalized.startsWith('#')
  const lower = normalized.toLowerCase()
  if (lower.startsWith('#') || lower.startsWith('/') || lower.startsWith('./') || lower.startsWith('../')) {
    return !lower.startsWith('//')
  }
  const colonIdx = lower.indexOf(':')
  if (colonIdx === -1) return true
  const scheme = lower.slice(0, colonIdx + 1)
  if (attrName === 'href') {
    return scheme === 'http:' || scheme === 'https:' || scheme === 'mailto:'
  }
  if (attrName === 'src') {
    if (scheme === 'http:' || scheme === 'https:' || scheme === 'moonbeam-asset:') return true
    if (scheme === 'data:') return SAFE_DATA_IMAGE_RE.test(normalized)
    return false
  }
  return false
}

export function sanitizeElementTree(root: Element): void {
  root.querySelectorAll(FORBIDDEN_HTML_TAGS).forEach((el) => el.remove())
  root.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action' || name === 'poster') {
        if (!isSafeUrlAttribute(name, attr.value)) {
          el.removeAttribute(attr.name)
        }
        continue
      }
      if (name === 'style' && DANGEROUS_STYLE_RE.test(attr.value)) {
        el.removeAttribute(attr.name)
      }
    }
  })
}

export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml) return ''
  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser()
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html')
    const root = doc.body.firstElementChild
    if (!root) return ''
    sanitizeElementTree(root)
    return root.innerHTML
  }

  // Fallback sanitizer for non-DOM environments (e.g. Node unit/SSR tests)
  return rawHtml
    .replace(/<(script|style|iframe|object|embed|form|foreignobject|noscript)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:script|style|iframe|frame|frameset|object|embed|applet|form|base|meta|link|foreignobject|use)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(href|src|xlink:href|formaction|srcdoc)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, attr, d, s, u) => {
      const val = d ?? s ?? u ?? ''
      return isSafeUrlAttribute(String(attr).toLowerCase(), val) ? match : ''
    })
    .replace(/\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (match, d, s) => {
      const val = d ?? s ?? ''
      return DANGEROUS_STYLE_RE.test(val) ? '' : match
    })
}

/**
 * Protects fenced code blocks, inline code, and LaTeX math ($...$, $$...$$, \(...\), \[...\])
 * before passing Markdown to `marked`, ensuring underscores or asterisks in math are untouched.
 */
export function renderMarkdownWithMath(mdSource: string): string {
  const codeTokens: Array<{ placeholder: string; raw: string }> = []
  const mathTokens: MathToken[] = []
  let text = mdSource.replace(/\r\n/g, '\n')

  // 1. Protect fenced code blocks
  text = text.replace(/(^|\n)(```[\s\S]*?\n```|~~~[\s\S]*?\n~~~)/g, (_m, lead, block) => {
    const placeholder = `@@BANDU_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw: block })
    return `${lead}${placeholder}`
  })

  // 2. Protect inline code
  text = text.replace(/`[^`\n]+`/g, (raw) => {
    const placeholder = `@@BANDU_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw })
    return placeholder
  })

  // 3. Protect display math: $$...$$ and \[...\]
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: true })
    return `\n\n${placeholder}\n\n`
  })
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: true })
    return `\n\n${placeholder}\n\n`
  })

  // 4. Protect inline math: \(...\) and $...$
  text = text.replace(/\\\((.+?)\\\)/g, (_m, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: false })
    return placeholder
  })
  text = text.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (_m, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: false })
    return placeholder
  })

  // 5. Restore code tokens so marked parses code blocks natively
  for (const token of codeTokens) {
    text = text.replace(token.placeholder, () => token.raw)
  }

  let html = marked.parse(text, { gfm: true, breaks: false }) as string

  // 6. Replace math placeholders with KaTeX rendered HTML
  for (const token of mathTokens) {
    let rendered = ''
    try {
      rendered = katex.renderToString(token.tex, {
        displayMode: token.displayMode,
        throwOnError: false,
        strict: false
      })
    } catch {
      rendered = `<code>${escapeHtml(token.tex)}</code>`
    }
    if (token.displayMode) {
      const wrapped = `<div class="bandu-math-block">${rendered}</div>`
      html = html.replace(new RegExp(`<p>\\s*${token.placeholder}\\s*</p>`, 'g'), () => wrapped)
      html = html.replace(token.placeholder, () => wrapped)
    } else {
      html = html.replace(token.placeholder, () => rendered)
    }
  }

  return sanitizeHtml(html)
}

/**
 * Post-processes parsed HTML via DOMParser to sanitize unsafe tags, inject heading IDs,
 * stamp `data-block-index`, extract TOC items, and group into ~650-char semantic chunks.
 */
function postProcessHtmlAndExtractChunks(rawHtml: string): ParsedFlowDocument {
  const parser = new DOMParser()
  const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html')
  const root = doc.body.firstElementChild as HTMLElement

  sanitizeElementTree(root)

  const toc: TocItem[] = []
  let headingCounter = 0
  let blockCounter = 0

  const blockSelectors = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, table, .bandu-math-block'
  const blocks: Array<{ el: HTMLElement; headingPath: string; text: string }> = []
  const headingStack: Array<{ level: number; title: string }> = []

  // Traverse top-level children and list items cleanly
  const processNodeList = (container: Element): void => {
    for (const child of Array.from(container.children)) {
      const tag = child.tagName.toLowerCase()
      if (tag === 'ul' || tag === 'ol') {
        processNodeList(child)
        continue
      }
      if (!child.matches(blockSelectors) && child.children.length > 0 && tag === 'div') {
        processNodeList(child)
        continue
      }

      const el = child as HTMLElement
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim()
      if (!text && !el.querySelector('img')) continue

      const blockIndex = blockCounter++
      el.setAttribute('data-block-index', String(blockIndex))

      if (/^h[1-4]$/.test(tag)) {
        const level = Number(tag.slice(1))
        const headingId = `h-${++headingCounter}`
        el.id = headingId
        toc.push({ id: headingId, title: text, level })

        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop()
        }
        headingStack.push({ level, title: text })
      }

      const headingPath = headingStack.map((h) => h.title).join(' > ')
      if (text) {
        blocks.push({ el, headingPath, text })
      }
    }
  }

  processNodeList(root)

  // Group blocks into chunks (~600-900 chars) while preserving heading boundaries
  const chunks: DocChunkInput[] = []
  let currentText = ''
  let currentHeading = ''
  let chunkIndex = 0
  let totalChars = 0

  for (const b of blocks) {
    totalChars += b.text.length
    const headingChanged = b.headingPath !== currentHeading && currentText.length > 220
    const wouldOverflow = currentText.length + b.text.length > 820 && currentText.length > 120

    if (currentText && (headingChanged || wouldOverflow)) {
      chunks.push({
        chunkIndex: chunkIndex++,
        pageNumber: null,
        headingPath: currentHeading || null,
        content: currentText.trim()
      })
      currentText = ''
    }

    currentHeading = b.headingPath
    currentText += (currentText ? '\n\n' : '') + b.text
  }

  if (currentText.trim()) {
    chunks.push({
      chunkIndex: chunkIndex++,
      pageNumber: null,
      headingPath: currentHeading || null,
      content: currentText.trim()
    })
  }

  // Group top-level children into bounded sections for viewport virtualization
  const sections: FlowVirtualSection[] = []
  let batchEls: HTMLElement[] = []
  let batchChars = 0
  let batchHeavy = false

  const flushBatch = (): void => {
    if (batchEls.length === 0) return
    let minBlock = Number.POSITIVE_INFINITY
    let maxBlock = -1
    const headingIds: string[] = []
    const htmlParts: string[] = []

    for (const el of batchEls) {
      if (el.hasAttribute('data-block-index')) {
        const idx = Number(el.getAttribute('data-block-index') ?? '0')
        if (idx < minBlock) minBlock = idx
        if (idx > maxBlock) maxBlock = idx
      }
      el.querySelectorAll('[data-block-index]').forEach((node) => {
        const idx = Number(node.getAttribute('data-block-index') ?? '0')
        if (idx < minBlock) minBlock = idx
        if (idx > maxBlock) maxBlock = idx
      })
      if (el.matches('h1[id], h2[id], h3[id], h4[id]') && el.id) {
        headingIds.push(el.id)
      }
      el.querySelectorAll('h1[id], h2[id], h3[id], h4[id]').forEach((h) => {
        if (h.id) headingIds.push(h.id)
      })
      htmlParts.push(el.outerHTML)
    }

    if (maxBlock < 0) {
      minBlock = -1
      maxBlock = -1
    }

    sections.push({
      index: sections.length,
      html: htmlParts.join('\n'),
      minBlockIndex: minBlock,
      maxBlockIndex: maxBlock,
      headingIds,
      charCount: batchChars,
      elementCount: batchEls.length,
      hasHeavyBlock: batchHeavy
    })

    batchEls = []
    batchChars = 0
    batchHeavy = false
  }

  for (const child of Array.from(root.children)) {
    const el = child as HTMLElement
    const tag = el.tagName.toLowerCase()
    const isMajorHeading = tag === 'h1' || tag === 'h2'
    if (
      batchEls.length > 0 &&
      (batchEls.length >= 10 || batchChars >= 2200 || (isMajorHeading && batchEls.length >= 4))
    ) {
      flushBatch()
    }
    const textLen = (el.textContent || '').trim().length
    batchEls.push(el)
    batchChars += textLen
    if (
      tag === 'pre' ||
      tag === 'table' ||
      tag === 'img' ||
      el.classList.contains('bandu-math-block') ||
      el.querySelector('pre, table, img, .bandu-math-block') !== null
    ) {
      batchHeavy = true
    }
  }
  flushBatch()

  return {
    html: root.innerHTML,
    sections,
    toc,
    chunks,
    plainTextLength: totalChars
  }
}

function parsePlainTextToHtml(rawText: string): string {
  const normalized = rawText.replace(/\r\n/g, '\n')
  const rawParagraphs = normalized.split(/\n{2,}/)
  const headingPattern =
    /^(第[一二三四五六七八九十百千0-9]+[章节篇部讲]\s*.*|(\d+\.){1,3}\d*\s+\S+|[一二三四五六七八九十]+[、.]\s*\S+|Chapter\s+\d+.*|Section\s+\d+.*)$/i

  const parts: string[] = []
  for (const rawBlock of rawParagraphs) {
    const lines = rawBlock
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length === 0) continue

    if (lines.length === 1 && lines[0].length <= 64 && headingPattern.test(lines[0])) {
      const isSub = /^\d+\.\d+/.test(lines[0]) || /^第.+节/.test(lines[0])
      parts.push(isSub ? `<h3>${escapeHtml(lines[0])}</h3>` : `<h2>${escapeHtml(lines[0])}</h2>`)
    } else {
      // Check if first line is a heading followed by body lines
      if (lines.length > 1 && lines[0].length <= 64 && headingPattern.test(lines[0])) {
        const isSub = /^\d+\.\d+/.test(lines[0]) || /^第.+节/.test(lines[0])
        parts.push(isSub ? `<h3>${escapeHtml(lines[0])}</h3>` : `<h2>${escapeHtml(lines[0])}</h2>`)
        parts.push(`<p>${lines.slice(1).map(escapeHtml).join('<br />')}</p>`)
      } else {
        parts.push(`<p>${lines.map(escapeHtml).join('<br />')}</p>`)
      }
    }
  }
  return parts.join('\n')
}

export async function parseFlowDocument(
  format: Exclude<DocFormat, 'pdf'>,
  bytes: Uint8Array
): Promise<ParsedFlowDocument> {
  if (format === 'md') {
    const text = new TextDecoder('utf-8').decode(bytes)
    const rawHtml = renderMarkdownWithMath(text)
    return postProcessHtmlAndExtractChunks(rawHtml)
  }

  if (format === 'docx') {
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const res = await mammoth.convertToHtml({ arrayBuffer })
    return postProcessHtmlAndExtractChunks(res.value)
  }

  // txt
  const text = new TextDecoder('utf-8').decode(bytes)
  const rawHtml = parsePlainTextToHtml(text)
  return postProcessHtmlAndExtractChunks(rawHtml)
}

/**
 * Extracts ~300-500 chars around `quote` for fast [译] translation,
 * or current + adjacent paragraphs (~900 chars) for [释] deep explanation.
 */
export function extractSurroundingContext(
  chunks: Array<{ content: string; pageNumber?: number | null; headingPath?: string | null }>,
  quote: string,
  mode: 'translate' | 'explain',
  pageNumber?: number
): string {
  if (chunks.length === 0) return quote
  const needle = quote.replace(/\s+/g, ' ').trim().slice(0, 60)

  let matchedIdx = -1
  if (pageNumber !== undefined) {
    matchedIdx = chunks.findIndex((c) => c.pageNumber === pageNumber)
  }
  if (matchedIdx === -1 && needle) {
    matchedIdx = chunks.findIndex((c) => c.content.replace(/\s+/g, ' ').includes(needle))
  }
  if (matchedIdx === -1 && needle.length > 16) {
    const shortNeedle = needle.slice(0, 16)
    matchedIdx = chunks.findIndex((c) => c.content.replace(/\s+/g, ' ').includes(shortNeedle))
  }
  if (matchedIdx === -1) matchedIdx = 0

  if (mode === 'translate') {
    const text = chunks[matchedIdx].content
    const idx = needle ? text.indexOf(needle.slice(0, 20)) : -1
    if (idx >= 0) {
      const start = Math.max(0, idx - 220)
      const end = Math.min(text.length, idx + needle.length + 220)
      return text.slice(start, end)
    }
    return text.slice(0, 480)
  }

  // 'explain': previous + current + next chunk
  const slice = chunks.slice(Math.max(0, matchedIdx - 1), Math.min(chunks.length, matchedIdx + 2))
  return slice
    .map((c) => (c.headingPath ? `[章节: ${c.headingPath}]\n${c.content}` : c.content))
    .join('\n\n')
    .slice(0, 2200)
}
