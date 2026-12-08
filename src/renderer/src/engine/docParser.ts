import katex from 'katex'
import mammoth from 'mammoth'
import { Marked } from 'marked'
import type { Tokens } from 'marked'
import {
  decodeTextBytes,
  type DetectedTextEncoding,
  type TextEncodingOption
} from '../../../shared/textEncoding'
import type { DocChunkInput, DocFormat, TocItem } from '../../../shared/types'
import type { FlowVirtualSection } from './flowVirtualizer'

export interface MarkdownRenderHooks {
  preprocessors?: Array<(markdown: string) => string>
  codeBlockRenderers?: Array<(params: { lang: string; code: string }) => string | null | undefined>
  htmlPostprocessors?: Array<(html: string) => string>
}

export interface ParsedFlowDocument {
  html: string
  sections: FlowVirtualSection[]
  toc: TocItem[]
  chunks: DocChunkInput[]
  plainTextLength: number
  detectedEncoding?: DetectedTextEncoding
}

interface MathToken {
  placeholder: string
  tex: string
  displayMode: boolean
  raw: string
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
    return (
      scheme === 'http:' ||
      scheme === 'https:' ||
      scheme === 'mailto:' ||
      scheme === 'moonbeam-doc:'
    )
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

// A stray closing tag in the source closes the wrapper early; pull whatever spilled out back inside it.
function adoptSpilledSiblings(root: Element): void {
  while (root.nextSibling) root.appendChild(root.nextSibling)
}

export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml) return ''
  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser()
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html')
    const root = doc.body.firstElementChild
    if (!root) return ''
    adoptSpilledSiblings(root)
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

const CJK_CHAR_RE = /[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]/
const UNICODE_PUNCT_RE = /[\p{P}\p{S}]/u

/**
 * Converts Obsidian internal heading wikilinks (`[[#Heading]]`, `[[#Heading|Alias]]`) into
 * clean clickable internal anchor links, and gracefully unwraps cross-document `[[Doc]]` syntax.
 * Must be called while code blocks and LaTeX math are already replaced with placeholders.
 */
export function normalizeObsidianWikiLinks(mdText: string): string {
  return mdText.replace(/(?<!!)(?<!\\)\[\[([^\n\]]+?)\]\]/g, (full, rawInner: string) => {
    const inner = rawInner.trim()
    if (!inner) return full
    const pipeIdx = inner.indexOf('|')
    const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim()
    const rawAlias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : ''
    if (!rawTarget) return full

    if (rawTarget.startsWith('#')) {
      const headingTarget = rawTarget.replace(/^#+/, '').trim()
      if (!headingTarget) return full
      const label = rawAlias || headingTarget
      const encodedHref = encodeURIComponent(headingTarget)
      return `<a class="mb-internal-link" href="#${encodedHref}" data-heading-target="${escapeHtml(headingTarget)}">${escapeHtml(label)}</a>`
    }

    const label = rawAlias || rawTarget
    return `<span class="mb-wikilink-unresolved" title="跨文档引用：${escapeHtml(rawTarget)}">${escapeHtml(label)}</span>`
  })
}

function normalizeHeadingExactKey(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase()
}

function normalizeHeadingCompactKey(raw: string): string {
  return raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function resolveTocHeadingId(
  rawTarget: string,
  exactMap: Map<string, string>,
  compactMap: Map<string, string>,
  toc: TocItem[]
): string | null {
  const candidates = new Set<string>()
  const trimmed = rawTarget.replace(/^#+/, '').trim()
  if (!trimmed) return null
  candidates.add(trimmed)
  try {
    const decoded = decodeURIComponent(trimmed)
    if (decoded) candidates.add(decoded)
  } catch {
    // ignore malformed percent encoding
  }

  for (const cand of candidates) {
    const exact = exactMap.get(normalizeHeadingExactKey(cand))
    if (exact) return exact
  }
  for (const cand of candidates) {
    const compact = normalizeHeadingCompactKey(cand)
    if (compact) {
      const hit = compactMap.get(compact)
      if (hit) return hit
    }
  }
  for (const cand of candidates) {
    const compact = normalizeHeadingCompactKey(cand)
    if (compact.length >= 4) {
      const prefixMatches = toc.filter((t) =>
        normalizeHeadingCompactKey(t.title).startsWith(compact)
      )
      if (prefixMatches.length === 1) return prefixMatches[0].id
    }
  }
  return null
}

/**
 * Resolves CommonMark flanking-delimiter failures around CJK characters and full-width/adjacent
 * punctuation (e.g. `中文**“关键词”**`, `**（补充说明）**`, `**概念：**说明`).
 * Must be called while code blocks and LaTeX math are already replaced with placeholders.
 */
export function normalizeCjkBoldEmphasis(mdText: string): string {
  return mdText.replace(
    /(?<!\\)(?<!\*)\*\*(?![\s*])((?:(?!\*\*)[^\n])+?)(?<![\s*\\])\*\*(?!\*)/g,
    (full, inner: string, offset: number, source: string) => {
      const prevChar = offset > 0 ? source[offset - 1] : ''
      const nextChar = source[offset + full.length] ?? ''
      const firstChar = inner[0] ?? ''
      const lastChar = inner[inner.length - 1] ?? ''

      const touchesCjk =
        CJK_CHAR_RE.test(prevChar) ||
        CJK_CHAR_RE.test(nextChar) ||
        CJK_CHAR_RE.test(firstChar) ||
        CJK_CHAR_RE.test(lastChar)
      const openFlankIssue =
        UNICODE_PUNCT_RE.test(firstChar) && prevChar !== '' && !/\s/.test(prevChar)
      const closeFlankIssue =
        UNICODE_PUNCT_RE.test(lastChar) && nextChar !== '' && !/\s/.test(nextChar)

      if (!touchesCjk && !openFlankIssue && !closeFlankIssue) return full
      return `<strong>${inner}</strong>`
    }
  )
}

interface CalloutDef {
  kind: string
  defaultTitle: string
  iconSvg: string
}

const CALLOUT_ICONS: Record<string, string> = {
  note: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  tip: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>',
  example: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
  warning: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  danger: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  important: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4"/><path d="M12 15h.01"/></svg>',
  success: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  question: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  quote: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/></svg>',
  abstract: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/></svg>'
}

function resolveCalloutDef(rawType: string): CalloutDef {
  const t = rawType.trim().toLowerCase()
  switch (t) {
    case 'note':
      return { kind: 'note', defaultTitle: 'Note', iconSvg: CALLOUT_ICONS.note }
    case 'info':
      return { kind: 'info', defaultTitle: 'Info', iconSvg: CALLOUT_ICONS.info }
    case 'todo':
      return { kind: 'info', defaultTitle: 'Todo', iconSvg: CALLOUT_ICONS.info }
    case 'tip':
    case 'hint':
      return { kind: 'tip', defaultTitle: 'Tip', iconSvg: CALLOUT_ICONS.tip }
    case 'success':
    case 'check':
    case 'done':
      return { kind: 'success', defaultTitle: 'Success', iconSvg: CALLOUT_ICONS.success }
    case 'example':
      return { kind: 'example', defaultTitle: 'Example', iconSvg: CALLOUT_ICONS.example }
    case 'important':
      return { kind: 'important', defaultTitle: 'Important', iconSvg: CALLOUT_ICONS.important }
    case 'warning':
    case 'warn':
    case 'attention':
      return { kind: 'warning', defaultTitle: 'Warning', iconSvg: CALLOUT_ICONS.warning }
    case 'caution':
      return { kind: 'caution', defaultTitle: 'Caution', iconSvg: CALLOUT_ICONS.warning }
    case 'danger':
    case 'error':
    case 'failure':
    case 'fail':
    case 'missing':
    case 'bug':
      return {
        kind: 'danger',
        defaultTitle: t === 'bug' ? 'Bug' : t === 'failure' || t === 'fail' ? 'Failure' : 'Danger',
        iconSvg: CALLOUT_ICONS.danger
      }
    case 'question':
    case 'help':
    case 'faq':
      return { kind: 'question', defaultTitle: 'Question', iconSvg: CALLOUT_ICONS.question }
    case 'abstract':
    case 'summary':
    case 'tldr':
      return { kind: 'abstract', defaultTitle: 'Summary', iconSvg: CALLOUT_ICONS.abstract }
    case 'quote':
    case 'cite':
      return { kind: 'quote', defaultTitle: 'Quote', iconSvg: CALLOUT_ICONS.quote }
    default:
      return {
        kind: 'note',
        defaultTitle: rawType.charAt(0).toUpperCase() + rawType.slice(1).toLowerCase(),
        iconSvg: CALLOUT_ICONS.note
      }
  }
}

const markdownEngine = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }: Tokens.Code): string {
      const normalizedLang = (lang || '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
      if (normalizedLang === 'mermaid') {
        const encoded = encodeURIComponent(text)
        return `<div class="mb-mermaid-block" data-mermaid-source="${encoded}"><div class="mb-mermaid-loading">正在渲染 Mermaid 图表…</div><pre class="mb-mermaid-fallback"><code class="language-mermaid">${escapeHtml(text)}</code></pre></div>\n`
      }
      const classAttr = normalizedLang ? ` class="language-${escapeHtml(normalizedLang)}"` : ''
      return `<pre><code${classAttr}>${escapeHtml(text)}</code></pre>\n`
    },
    blockquote(token: Tokens.Blockquote): string {
      const bodyHtml = this.parser.parse(token.tokens)
      const trimmed = bodyHtml.trimStart()
      const calloutMatch =
        /^<p>\[!([a-zA-Z0-9_-]+)\]([+-]?)(?:[ \t]+([^\n]*?))?(?:\r?\n|<br\s*\/?>|(<\/p>))/i.exec(
          trimmed
        )
      if (!calloutMatch) {
        return `<blockquote>\n${bodyHtml}</blockquote>\n`
      }

      const [matchedPrefix, rawType, foldMarker, customTitle, closedParagraph] = calloutMatch
      const def = resolveCalloutDef(rawType)
      const titleHtml = (customTitle || '').trim() || escapeHtml(def.defaultTitle)
      const afterHeader = trimmed.slice(matchedPrefix.length)
      const innerBody = closedParagraph ? afterHeader.trim() : `<p>${afterHeader}`
      const contentSection = innerBody ? `<div class="mb-callout-body">${innerBody}</div>` : ''

      if (foldMarker === '-' || foldMarker === '+') {
        const openAttr = foldMarker === '+' ? ' open' : ''
        return `<details class="mb-callout mb-callout-${def.kind}" data-callout="${def.kind}"${openAttr}><summary class="mb-callout-title"><span class="mb-callout-icon" aria-hidden="true">${def.iconSvg}</span><span class="mb-callout-title-text">${titleHtml}</span><span class="mb-callout-chevron" aria-hidden="true"></span></summary>${contentSection}</details>\n`
      }

      return `<div class="mb-callout mb-callout-${def.kind}" data-callout="${def.kind}"><div class="mb-callout-title"><span class="mb-callout-icon" aria-hidden="true">${def.iconSvg}</span><span class="mb-callout-title-text">${titleHtml}</span></div>${contentSection}</div>\n`
    }
  }
})

const FENCE_OPEN_RE = /^([ \t]*(?:>[ \t]?)*[ \t]*)(`{3,}|~{3,})(.*)$/
const INDENTED_CODE_RE = /^(?: {4,}|\t)\s*\S/
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s/

function startsIndentedCode(lines: string[], index: number): boolean {
  if (!INDENTED_CODE_RE.test(lines[index])) return false
  if (index > 0 && lines[index - 1].trim() !== '') return false
  let prev = index - 1
  while (prev >= 0 && lines[prev].trim() === '') prev--
  // Indented text after a list belongs to the list item, so only plain top-level blocks count.
  for (; prev >= 0 && lines[prev].trim() !== ''; prev--) {
    if (/^\s/.test(lines[prev]) || LIST_ITEM_RE.test(lines[prev])) return false
  }
  return true
}

/**
 * Replaces fenced code blocks (also when nested in lists or blockquotes) and top-level indented
 * code blocks with placeholders so later text passes cannot rewrite their contents.
 */
function protectMarkdownCodeBlocks(source: string, protect: (raw: string) => string): string {
  const lines = source.split('\n')
  const out: string[] = []
  let inDisplayMath: '$$' | '\\[' | null = null
  for (let i = 0; i < lines.length;) {
    const bare = lines[i].replace(/`[^`]*`/g, '')
    if (inDisplayMath === '$$') {
      if (((bare.match(/(?<!\\)\$\$/g) ?? []).length % 2) === 1) inDisplayMath = null
      out.push(lines[i++])
      continue
    }
    if (inDisplayMath === '\\[') {
      if (/(?<!\\)\\\]/.test(bare)) inDisplayMath = null
      out.push(lines[i++])
      continue
    }
    const open = FENCE_OPEN_RE.exec(lines[i])
    if (open && !(open[2][0] === '`' && open[3].includes('`'))) {
      const close = new RegExp(`^[ \\t]*(?:>[ \\t]?)*[ \\t]*${open[2][0]}{${open[2].length},}[ \\t]*$`)
      let end = i + 1
      while (end < lines.length && !close.test(lines[end])) end++
      const last = Math.min(end, lines.length - 1)
      out.push(protect(lines.slice(i, last + 1).join('\n')))
      i = last + 1
    } else if (startsIndentedCode(lines, i)) {
      let end = i
      while (end + 1 < lines.length && (INDENTED_CODE_RE.test(lines[end + 1]) ||
        (lines[end + 1].trim() === '' && end + 2 < lines.length && INDENTED_CODE_RE.test(lines[end + 2])))) end++
      out.push(protect(lines.slice(i, end + 1).join('\n')))
      i = end + 1
    } else {
      if (((bare.match(/(?<!\\)\$\$/g) ?? []).length % 2) === 1) {
        inDisplayMath = '$$'
      } else if (bare.lastIndexOf('\\[') > bare.lastIndexOf('\\]')) {
        inDisplayMath = '\\['
      }
      out.push(lines[i++])
    }
  }
  return out.join('\n')
}

/**
 * Protects fenced code blocks, inline code, and LaTeX math ($...$, $$...$$, \(...\), \[...\])
 * before passing Markdown to `marked`, ensuring underscores or asterisks in math are untouched.
 */
export function renderMarkdownWithMath(
  mdSource: string,
  hooks?: MarkdownRenderHooks
): string {
  let preProcessed = mdSource
  if (hooks?.preprocessors?.length) {
    for (const preprocess of hooks.preprocessors) {
      try {
        const next = preprocess(preProcessed)
        if (typeof next === 'string') preProcessed = next
      } catch {
        // Isolate third-party markdown preprocessor errors
      }
    }
  }

  const codeTokens: Array<{ placeholder: string; raw: string }> = []
  const mathTokens: MathToken[] = []
  let text = preProcessed.replace(/\r\n/g, '\n')

  // 1. Protect fenced code blocks
  text = protectMarkdownCodeBlocks(text, (raw) => {
    const placeholder = `@@BANDU_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw })
    return placeholder
  })

  // 2. Protect inline code
  text = text.replace(/`[^`\n]+`/g, (raw) => {
    const placeholder = `@@BANDU_CODE_${codeTokens.length}@@`
    codeTokens.push({ placeholder, raw })
    return placeholder
  })

  // 3. Protect display math: $$...$$ and \[...\]
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (raw, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: true, raw })
    return `\n\n${placeholder}\n\n`
  })
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (raw, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: true, raw })
    return `\n\n${placeholder}\n\n`
  })

  // 4. Protect inline math: \(...\) and $...$
  text = text.replace(/\\\((.+?)\\\)/g, (raw, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: false, raw })
    return placeholder
  })
  text = text.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g, (raw, tex) => {
    const placeholder = `@@BANDU_MATH_${mathTokens.length}@@`
    mathTokens.push({ placeholder, tex: tex.trim(), displayMode: false, raw })
    return placeholder
  })

  // 4.5 Fix CJK / full-width punctuation bold boundaries & Obsidian [[#Heading]] internal links
  text = normalizeCjkBoldEmphasis(text)
  text = normalizeObsidianWikiLinks(text)

  // 5. Restore code tokens so marked parses code blocks natively
  for (const token of codeTokens) {
    text = text.replace(token.placeholder, () => token.raw)
  }

  let html = ''
  if (hooks?.codeBlockRenderers?.length) {
    const customEngine = new Marked({
      gfm: true,
      breaks: false,
      renderer: {
        code({ text: codeText, lang }: Tokens.Code): string {
          const normalizedLang = (lang || '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
          for (const renderer of hooks.codeBlockRenderers ?? []) {
            try {
              const rendered = renderer({ lang: normalizedLang, code: codeText })
              if (typeof rendered === 'string' && rendered.trim()) {
                return `${rendered}\n`
              }
            } catch {
              // Isolate plugin code-block errors
            }
          }
          if (normalizedLang === 'mermaid') {
            const encoded = encodeURIComponent(codeText)
            return `<div class="mb-mermaid-block" data-mermaid-source="${encoded}"><div class="mb-mermaid-loading">正在渲染 Mermaid 图表…</div><pre class="mb-mermaid-fallback"><code class="language-mermaid">${escapeHtml(codeText)}</code></pre></div>\n`
          }
          const classAttr = normalizedLang ? ` class="language-${escapeHtml(normalizedLang)}"` : ''
          return `<pre><code${classAttr}>${escapeHtml(codeText)}</code></pre>\n`
        },
        blockquote(token: Tokens.Blockquote): string {
          return markdownEngine.defaults.renderer?.blockquote?.call(this, token) ?? `<blockquote>\n${this.parser.parse(token.tokens)}</blockquote>\n`
        }
      }
    })
    html = customEngine.parse(text) as string
  } else {
    html = markdownEngine.parse(text) as string
  }

  // Any math placeholder that landed inside HTML <pre>/<code> belongs to literal code, not KaTeX.
  if (mathTokens.length > 0) {
    html = html.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>/gi, (segment) =>
      segment.replace(/@@BANDU_MATH_(\d+)@@/g, (full, idx) => {
        const token = mathTokens[Number(idx)]
        return token ? escapeHtml(token.raw) : full
      })
    )
  }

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

  if (hooks?.htmlPostprocessors?.length) {
    for (const postprocess of hooks.htmlPostprocessors) {
      try {
        const next = postprocess(html)
        if (typeof next === 'string') html = next
      } catch {
        // Isolate third-party postprocessor errors
      }
    }
  }

  return sanitizeHtml(html)
}

/**
 * Post-processes parsed HTML via DOMParser to sanitize unsafe tags, inject heading IDs,
 * stamp `data-block-index`, extract TOC items, and group into ~650-char semantic chunks.
 */
function postProcessHtmlAndExtractChunks(rawHtml: string, externalToc?: TocItem[]): ParsedFlowDocument {
  const parser = new DOMParser()
  const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html')
  const root = doc.body.firstElementChild as HTMLElement

  adoptSpilledSiblings(root)
  sanitizeElementTree(root)

  const toc: TocItem[] = []
  let headingCounter = 0
  let blockCounter = 0

  const blockSelectors =
    'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, table, .bandu-math-block, .mb-callout, .mb-mermaid-block'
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
      if (
        !child.matches(blockSelectors) &&
        child.children.length > 0 &&
        (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'main' || tag === 'header' || tag === 'figure') &&
        child.querySelector('h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, pre, table, div, section, article, figure, hr')
      ) {
        processNodeList(child)
        continue
      }

      const el = child as HTMLElement
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim()
      if (!text && !el.querySelector('img, svg')) continue

      const blockIndex = blockCounter++
      el.setAttribute('data-block-index', String(blockIndex))

      if (/^h[1-4]$/.test(tag)) {
        const level = Number(tag.slice(1))
        const headingId = el.id && el.id.startsWith('epub-ch-') ? el.id : `h-${++headingCounter}`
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

  // Resolve internal heading links (Obsidian [[#Heading]] and standard Markdown [text](#anchor))
  const exactHeadingMap = new Map<string, string>()
  const compactHeadingMap = new Map<string, string>()
  for (const item of toc) {
    const exactKey = normalizeHeadingExactKey(item.title)
    if (exactKey && !exactHeadingMap.has(exactKey)) exactHeadingMap.set(exactKey, item.id)
    const compactKey = normalizeHeadingCompactKey(item.title)
    if (compactKey && !compactHeadingMap.has(compactKey)) compactHeadingMap.set(compactKey, item.id)
  }

  root.querySelectorAll('a[data-heading-target], a[href^="#"]').forEach((anchorEl) => {
    const rawTarget =
      anchorEl.getAttribute('data-heading-target') ??
      anchorEl.getAttribute('href')?.slice(1) ??
      ''
    let resolvedId = resolveTocHeadingId(rawTarget, exactHeadingMap, compactHeadingMap, toc)
    if (!resolvedId && rawTarget.startsWith('epub-ch-')) {
      const targetEl = root.querySelector(`#${CSS.escape(rawTarget)}`)
      if (targetEl) resolvedId = rawTarget
    }
    anchorEl.classList.add('mb-internal-link')
    if (resolvedId) {
      anchorEl.setAttribute('data-toc-id', resolvedId)
      anchorEl.setAttribute('href', `#${resolvedId}`)
      anchorEl.classList.remove('is-unresolved')
    } else {
      anchorEl.classList.add('is-unresolved')
    }
  })

  root.querySelectorAll('a[href^="moonbeam-doc://"]').forEach((anchorEl) => {
    const rawHref = anchorEl.getAttribute('href') ?? ''
    const rest = rawHref.slice('moonbeam-doc://'.length)
    const hashIdx = rest.indexOf('#')
    const targetDocId = (hashIdx >= 0 ? rest.slice(0, hashIdx) : rest).replace(/\/+$/, '').trim()
    if (!targetDocId) return
    const rawFrag = hashIdx >= 0 ? rest.slice(hashIdx + 1) : ''
    let decodedFrag = rawFrag
    try {
      decodedFrag = decodeURIComponent(rawFrag)
    } catch {
      // keep raw fragment
    }
    anchorEl.classList.add('mb-doc-link')
    anchorEl.setAttribute('data-linked-doc-id', targetDocId)
    if (decodedFrag) {
      anchorEl.setAttribute('data-linked-heading', decodedFrag)
    }
  })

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
      if (el.id && el.id.startsWith('epub-ch-') && !headingIds.includes(el.id)) {
        headingIds.push(el.id)
      }
      el.querySelectorAll('h1[id], h2[id], h3[id], h4[id], [id^="epub-ch-"]').forEach((h) => {
        if (h.id && !headingIds.includes(h.id)) headingIds.push(h.id)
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
      el.classList.contains('mb-mermaid-block') ||
      el.querySelector('pre, table, img, svg, .bandu-math-block, .mb-mermaid-block') !== null
    ) {
      batchHeavy = true
    }
  }
  flushBatch()

  let finalToc = toc
  if (externalToc && externalToc.length > 0) {
    const validExternal = externalToc.filter((item) =>
      Boolean(item.id) && root.querySelector(`#${CSS.escape(item.id)}`) !== null
    )
    if (validExternal.length > 0) {
      finalToc = validExternal
    }
  }

  return {
    html: root.innerHTML,
    sections,
    toc: finalToc,
    chunks,
    plainTextLength: totalChars
  }
}

const TXT_HEADING_RE =
  /^(第[一二三四五六七八九十百千零〇两0-9]+[章节篇部讲](?:$|[\s:：、—\-·《「『（(].*)|(\d+\.){1,3}\d*\s+\S+|[一二三四五六七八九十]+[、.]\s*\S+|Chapter\s+\d+(?:$|[\s:：—\-·].*)|Section\s+\d+(?:$|[\s:：—\-·].*))$/i
// Inside a larger block only unmistakable chapter markers count, so numbered list lines stay text.
const TXT_CHAPTER_RE =
  /^(第[一二三四五六七八九十百千零〇两0-9]+[章节篇部讲回卷集](?:$|[\s:：、—\-·《「『（(].*)|Chapter\s+\d+(?:$|[\s:：—\-·].*)|Section\s+\d+(?:$|[\s:：—\-·].*)|序章|序言|楔子|引子|前言|后记|尾声)$/i
const TXT_LIST_LINE_RE = /^(?:[-*•·]|\d+[.)、]|[一二三四五六七八九十]+[、.)])\s*\S/
const TXT_INDENT_RE = /^(?:[\t\u3000]+| {2,})\S/
const TXT_SENTENCE_END_RE = /[。，；,.;]$/
const WIDE_CHAR_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/

function txtHeadingHtml(line: string): string {
  const isSub = /^\d+\.\d+/.test(line) || /^第.+节/.test(line)
  return isSub ? `<h3>${escapeHtml(line)}</h3>` : `<h2>${escapeHtml(line)}</h2>`
}

function displayWidth(line: string): number {
  let width = 0
  for (const ch of line) width += WIDE_CHAR_RE.test(ch) ? 2 : 1
  return width
}

// Hard-wrapped prose fills a common column; anything else is one paragraph per line.
function isHardWrappedBlock(rawLines: string[]): boolean {
  if (rawLines.slice(1).some((line) => TXT_INDENT_RE.test(line))) return false
  const widths = rawLines.map((line) => displayWidth(line.trim()))
  const max = Math.max(...widths)
  if (max > 120) return false
  const body = widths.slice(0, -1)
  return body.filter((width) => width >= max * 0.6).length / body.length >= 0.7
}

export function parsePlainTextToHtml(rawText: string): string {
  const blocks = rawText.replace(/\r\n?/g, '\n').split(/\n(?:[ \t\u3000\u00A0]*\n)+/)
  const isHeading = (line: string, pattern: RegExp): boolean =>
    line.length <= 64 && !TXT_SENTENCE_END_RE.test(line) && pattern.test(line)

  const parts: string[] = []
  for (const rawBlock of blocks) {
    const rawLines = rawBlock.split('\n').filter((line) => line.trim())
    const lines = rawLines.map((line) => line.trim())
    if (lines.length === 0) continue

    if (lines.length === 1) {
      const heading = isHeading(lines[0], TXT_HEADING_RE) || isHeading(lines[0], TXT_CHAPTER_RE)
      parts.push(heading ? txtHeadingHtml(lines[0]) : `<p>${escapeHtml(lines[0])}</p>`)
      continue
    }

    if (rawLines.some((line) => TXT_INDENT_RE.test(line))) {
      let current: string[] = []
      const flush = (): void => {
        if (current.length > 0) {
          parts.push(`<p>${current.map(escapeHtml).join('<br />')}</p>`)
          current = []
        }
      }
      for (let i = 0; i < rawLines.length; i++) {
        const line = lines[i]
        const heading = i === 0
          ? isHeading(line, TXT_HEADING_RE) || isHeading(line, TXT_CHAPTER_RE)
          : isHeading(line, TXT_CHAPTER_RE)
        if (heading) {
          flush()
          parts.push(txtHeadingHtml(line))
        } else {
          if (TXT_INDENT_RE.test(rawLines[i])) flush()
          current.push(line)
        }
      }
      flush()
      continue
    }

    const maxWidth = Math.max(...lines.map(displayWidth))
    const isListBlock =
      lines.slice(1).filter((line) => TXT_LIST_LINE_RE.test(line)).length >= Math.ceil((lines.length - 1) / 2)
    const hasInnerChapter = lines.slice(1).some((line) => isHeading(line, TXT_CHAPTER_RE))
    if (!hasInnerChapter && maxWidth <= 120 && (lines.length <= 3 || isListBlock || isHardWrappedBlock(rawLines))) {
      const headed = isHeading(lines[0], TXT_HEADING_RE) || isHeading(lines[0], TXT_CHAPTER_RE)
      if (headed) parts.push(txtHeadingHtml(lines[0]))
      const rest = lines.slice(headed ? 1 : 0)
      if (rest.length > 0) parts.push(`<p>${rest.map(escapeHtml).join('<br />')}</p>`)
    } else {
      for (let i = 0; i < lines.length; i++) {
        const heading = i === 0
          ? isHeading(lines[i], TXT_HEADING_RE) || isHeading(lines[i], TXT_CHAPTER_RE)
          : isHeading(lines[i], TXT_CHAPTER_RE)
        parts.push(heading ? txtHeadingHtml(lines[i]) : `<p>${escapeHtml(lines[i])}</p>`)
      }
    }
  }
  return parts.join('\n')
}

const HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'
])

/**
 * EPUB chapters are XHTML, where `<a id="x"/>` is a complete element. The HTML parser ignores the
 * slash and would nest everything that follows inside it, so expand such tags first.
 */
export function normalizeXhtmlSelfClosingTags(html: string): string {
  return html.replace(
    /<([a-zA-Z][\w:.-]*)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*\/>/g,
    (full, tag: string, attrs: string) => HTML_VOID_TAGS.has(tag.toLowerCase()) ? full : `<${tag}${attrs}></${tag}>`
  )
}

export async function parseFlowDocument(
  format: Exclude<DocFormat, 'pdf'>,
  bytes: Uint8Array,
  options?: {
    encoding?: TextEncodingOption
    markdownHooks?: MarkdownRenderHooks
  }
): Promise<ParsedFlowDocument> {
  if (format === 'md') {
    const decoded = decodeTextBytes(bytes, options?.encoding)
    const rawHtml = renderMarkdownWithMath(decoded.text, options?.markdownHooks)
    const parsed = postProcessHtmlAndExtractChunks(rawHtml)
    return { ...parsed, detectedEncoding: decoded.encoding }
  }

  if (format === 'docx') {
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const res = await mammoth.convertToHtml({ arrayBuffer })
    return postProcessHtmlAndExtractChunks(res.value)
  }

  if (format === 'epub') {
    const jsonText = new TextDecoder('utf-8').decode(bytes)
    const payload = JSON.parse(jsonText) as {
      html?: string
      toc?: Array<{ id: string; title: string; level: number }>
    }
    return postProcessHtmlAndExtractChunks(normalizeXhtmlSelfClosingTags(payload.html ?? ''), payload.toc ?? [])
  }

  // txt
  const decoded = decodeTextBytes(bytes, options?.encoding)
  const rawHtml = parsePlainTextToHtml(decoded.text)
  const parsed = postProcessHtmlAndExtractChunks(rawHtml)
  return { ...parsed, detectedEncoding: decoded.encoding }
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
