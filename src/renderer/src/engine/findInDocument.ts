import type { FlowVirtualSection } from './flowVirtualizer'

export interface TextRangeMatch {
  start: number
  end: number
}

export interface FlowFindMatch {
  globalIndex: number
  sectionIndex: number
  blockIndex: number
  start: number
  end: number
  excerpt: string
}

export interface PdfFindMatch {
  globalIndex: number
  pageNumber: number
  matchIndexInPage: number
  start: number
  end: number
}

export interface PdfFindHighlightRect {
  matchIndexInPage: number
  x: number
  y: number
  w: number
  h: number
}

export function findAllTextMatches(
  text: string,
  rawQuery: string,
  caseSensitive = false
): TextRangeMatch[] {
  const query = rawQuery
  if (!query || !text) return []

  let haystack = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  if (!needle) return []

  // Lower-casing can change the length (İ becomes two code units), so map offsets back.
  let starts: number[] | null = null
  let ends: number[] | null = null
  if (haystack.length !== text.length) {
    haystack = ''
    starts = []
    ends = []
    let pos = 0
    for (const ch of text) {
      const lower = ch.toLowerCase()
      for (let i = 0; i < lower.length; i++) {
        starts.push(pos)
        ends.push(pos + ch.length)
      }
      haystack += lower
      pos += ch.length
    }
  }

  const matches: TextRangeMatch[] = []
  let cursor = 0
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor)
    if (idx < 0) break
    const last = idx + needle.length
    matches.push(starts && ends
      ? { start: starts[idx], end: ends[last - 1] }
      : { start: idx, end: Math.min(text.length, last) })
    cursor = idx + Math.max(1, needle.length)
  }
  return matches
}

const CJK_EDGE_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/

/**
 * Joins the text runs of a PDF page. Runs are separated by a space, except between CJK
 * characters, where a line break is not a word boundary and a space would split phrases.
 */
export function joinPdfTextItems(items: readonly string[]): string {
  let out = ''
  for (const raw of items) {
    const item = raw.replace(/\s+/g, ' ').trim()
    if (!item) continue
    if (out && !(CJK_EDGE_RE.test(out[out.length - 1]) && CJK_EDGE_RE.test(item[0]))) out += ' '
    out += item
  }
  return out
}

function getVisibleTextNodes(block: Element): Array<{ node: Text; start: number; end: number }> {
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const segments: Array<{ node: Text; start: number; end: number }> = []
  let cursor = 0
  let current: Node | null
  while ((current = walker.nextNode()) !== null) {
    const textNode = current as Text
    if (textNode.parentElement?.closest('.katex-mathml, .mb-mermaid-svg, .mb-callout-icon')) {
      continue
    }
    const len = textNode.data.length
    if (len > 0) {
      segments.push({ node: textNode, start: cursor, end: cursor + len })
      cursor += len
    }
  }
  return segments
}

export interface FlowBlockTextRecord {
  sectionIndex: number
  blockIndex: number
  text: string
}

export function searchFlowBlockRecords(
  records: FlowBlockTextRecord[],
  query: string,
  caseSensitive = false
): FlowFindMatch[] {
  if (!query) return []
  const matches: FlowFindMatch[] = []
  for (const rec of records) {
    const hits = findAllTextMatches(rec.text, query, caseSensitive)
    for (const hit of hits) {
      const snippetStart = Math.max(0, hit.start - 20)
      const snippetEnd = Math.min(rec.text.length, hit.end + 20)
      matches.push({
        globalIndex: matches.length,
        sectionIndex: rec.sectionIndex,
        blockIndex: rec.blockIndex,
        start: hit.start,
        end: hit.end,
        excerpt: rec.text.slice(snippetStart, snippetEnd)
      })
    }
  }
  return matches
}

export function searchFlowSections(
  sections: FlowVirtualSection[],
  query: string,
  caseSensitive = false
): FlowFindMatch[] {
  if (!query || sections.length === 0 || typeof DOMParser === 'undefined') return []
  const parser = new DOMParser()
  const records: FlowBlockTextRecord[] = []

  for (const sec of sections) {
    const doc = parser.parseFromString(`<div>${sec.html}</div>`, 'text/html')
    const root = doc.body.firstElementChild
    if (!root) continue
    root.querySelectorAll('[data-block-index]').forEach((blockEl) => {
      const blockIndex = Number(blockEl.getAttribute('data-block-index') ?? '-1')
      if (blockIndex < 0) return
      const segments = getVisibleTextNodes(blockEl)
      const text = segments.map((s) => s.node.data).join('')
      if (text) {
        records.push({ sectionIndex: sec.index, blockIndex, text })
      }
    })
  }

  return searchFlowBlockRecords(records, query, caseSensitive)
}

/**
 * Unwraps temporary `<mark class="mb-find-hit">` search highlights without disturbing
 * persistent `<mark class="bandu-highlight" data-note-id="...">` user annotations.
 */
export function clearFindHighlights(container: HTMLElement): void {
  const marks = container.querySelectorAll('mark.mb-find-hit')
  marks.forEach((mark) => {
    const parent = mark.parentNode
    if (!parent) return
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    parent.removeChild(mark)
    parent.normalize()
  })
}

export function applyFindHighlights(
  container: HTMLElement,
  matches: FlowFindMatch[],
  activeGlobalIndex: number
): void {
  clearFindHighlights(container)
  if (matches.length === 0) return

  const byBlock = new Map<number, FlowFindMatch[]>()
  for (const m of matches) {
    const list = byBlock.get(m.blockIndex)
    if (list) list.push(m)
    else byBlock.set(m.blockIndex, [m])
  }

  for (const [blockIndex, blockMatches] of byBlock) {
    const block = container.querySelector(`[data-block-index="${blockIndex}"]`)
    if (!block) continue
    const segments = getVisibleTextNodes(block)
    if (segments.length === 0) continue

    for (const seg of segments) {
      const overlapping: Array<{ localStart: number; localEnd: number; match: FlowFindMatch }> = []
      for (const m of blockMatches) {
        const overlapStart = Math.max(m.start, seg.start)
        const overlapEnd = Math.min(m.end, seg.end)
        if (overlapEnd <= overlapStart) continue
        overlapping.push({
          localStart: overlapStart - seg.start,
          localEnd: overlapEnd - seg.start,
          match: m
        })
      }
      if (overlapping.length === 0) continue

      // Wrap backwards inside this text node so earlier character offsets remain valid
      overlapping.sort((a, b) => b.localStart - a.localStart)
      const activeNode = seg.node
      for (const piece of overlapping) {
        if (piece.localEnd < activeNode.data.length) {
          activeNode.splitText(piece.localEnd)
        }
        const middle = piece.localStart > 0 ? activeNode.splitText(piece.localStart) : activeNode
        const mark = container.ownerDocument.createElement('mark')
        mark.className =
          piece.match.globalIndex === activeGlobalIndex ? 'mb-find-hit is-current' : 'mb-find-hit'
        mark.setAttribute('data-find-index', String(piece.match.globalIndex))
        middle.parentNode?.insertBefore(mark, middle)
        mark.appendChild(middle)
      }
    }
  }
}

export function searchPdfPageTexts(
  pageTexts: string[],
  query: string,
  caseSensitive = false
): PdfFindMatch[] {
  if (!query || pageTexts.length === 0) return []
  const results: PdfFindMatch[] = []
  for (let i = 0; i < pageTexts.length; i++) {
    const hits = findAllTextMatches(pageTexts[i] ?? '', query, caseSensitive)
    hits.forEach((hit, idxInPage) => {
      results.push({
        globalIndex: results.length,
        pageNumber: i + 1,
        matchIndexInPage: idxInPage,
        start: hit.start,
        end: hit.end
      })
    })
  }
  return results
}

export function computePdfFindRects(
  textLayerEl: HTMLElement,
  shellEl: HTMLElement,
  query: string,
  caseSensitive = false
): PdfFindHighlightRect[] {
  if (!query.trim()) return []
  const shellRect = shellEl.getBoundingClientRect()
  if (shellRect.width <= 0 || shellRect.height <= 0) return []

  const walker = textLayerEl.ownerDocument.createTreeWalker(textLayerEl, NodeFilter.SHOW_TEXT)
  const nodes: Array<{ node: Text; start: number; end: number }> = []
  let fullText = ''
  let prevChar = ''
  let cur: Node | null

  while ((cur = walker.nextNode()) !== null) {
    const t = cur as Text
    const content = t.data
    if (!content) continue
    if (fullText.length > 0 && !/\s/.test(prevChar) && !/^\s/.test(content) &&
        !(CJK_EDGE_RE.test(prevChar) && CJK_EDGE_RE.test(content[0]))) {
      fullText += ' '
    }
    const normalized = content.replace(/\s+/g, ' ')
    const start = fullText.length
    fullText += normalized
    const end = fullText.length
    nodes.push({ node: t, start, end })
    prevChar = normalized[normalized.length - 1] ?? prevChar
  }

  let hits = findAllTextMatches(fullText, query, caseSensitive)
  if (hits.length === 0) {
    // Retry with collapsed whitespace if PDF span boundaries omitted/added spaces
    const trimmedQuery = query.trim().replace(/\s+/g, '')
    if (trimmedQuery && trimmedQuery !== query) {
      const compactChars: number[] = []
      let compactStr = ''
      for (let i = 0; i < fullText.length; i++) {
        if (!/\s/.test(fullText[i])) {
          compactChars.push(i)
          compactStr += fullText[i]
        }
      }
      const compactHits = findAllTextMatches(compactStr, trimmedQuery, caseSensitive)
      hits = compactHits.map((h) => ({
        start: compactChars[h.start],
        end: compactChars[Math.max(h.start, h.end - 1)] + 1
      }))
    }
  }

  const rects: PdfFindHighlightRect[] = []
  hits.forEach((hit, matchIndexInPage) => {
    const startSeg = nodes.find((n) => hit.start < n.end)
    const endSeg = [...nodes].reverse().find((n) => hit.end > n.start)
    if (!startSeg || !endSeg) return

    const range = textLayerEl.ownerDocument.createRange()
    const localStart = Math.max(0, Math.min(startSeg.node.data.length, hit.start - startSeg.start))
    const localEnd = Math.max(0, Math.min(endSeg.node.data.length, hit.end - endSeg.start))
    try {
      range.setStart(startSeg.node, localStart)
      range.setEnd(endSeg.node, localEnd)
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1 || r.height < 1) continue
        rects.push({
          matchIndexInPage,
          x: Number(((r.left - shellRect.left) / shellRect.width).toFixed(4)),
          y: Number(((r.top - shellRect.top) / shellRect.height).toFixed(4)),
          w: Number((r.width / shellRect.width).toFixed(4)),
          h: Number((r.height / shellRect.height).toFixed(4))
        })
      }
    } catch {
      // ignore invalid DOM range
    }
  })

  return rects
}
