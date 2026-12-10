import type { DocumentAnchor, NoteRecord } from '../../../shared/types'
import type { FlowVirtualSection } from './flowVirtualizer'
import { reanchorFlowAnchor, reanchorFlowNotes, type FlowBlockEntry } from './noteReanchor'

const sectionBlocksCache = new WeakMap<readonly FlowVirtualSection[], FlowBlockEntry[]>()

function getFlowBlocksForSections(sections: readonly FlowVirtualSection[]): FlowBlockEntry[] {
  const cached = sectionBlocksCache.get(sections)
  if (cached) return cached
  if (typeof DOMParser === 'undefined' || sections.length === 0) return []
  const doc = new DOMParser().parseFromString(`<div>${sections.map((s) => s.html).join('\n')}</div>`, 'text/html')
  const blocks: FlowBlockEntry[] = []
  doc.querySelectorAll<HTMLElement>('[data-block-index]').forEach((el) => {
    blocks.push({
      blockIndex: Number(el.getAttribute('data-block-index') ?? '0'),
      text: getVisibleBlockText(el)
    })
  })
  sectionBlocksCache.set(sections, blocks)
  return blocks
}

export function resolveFlowNotesForSections(
  sections: readonly FlowVirtualSection[],
  notes: readonly NoteRecord[]
): NoteRecord[] {
  if (sections.length === 0 || !notes.some((n) => n.anchor?.kind === 'flow' && Boolean(n.anchor.quote))) {
    return notes as NoteRecord[]
  }
  return reanchorFlowNotes(getFlowBlocksForSections(sections), notes)
}

export function resolveFlowAnchorForSections(
  sections: readonly FlowVirtualSection[],
  anchor: Extract<DocumentAnchor, { kind: 'flow' }>
): Extract<DocumentAnchor, { kind: 'flow' }> {
  if (sections.length === 0 || !anchor.quote) return anchor
  return reanchorFlowAnchor(anchor, getFlowBlocksForSections(sections))
}

function findClosestBlock(node: Node | null): HTMLElement | null {
  let curr: Node | null = node
  while (curr) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const el = curr as HTMLElement
      if (el.hasAttribute('data-block-index')) return el
    }
    curr = curr.parentNode
  }
  return null
}

function findPrecedingHeadingId(container: HTMLElement, blockIndex: number): string | undefined {
  const headings = Array.from(container.querySelectorAll('h1[id], h2[id], h3[id], h4[id]')) as HTMLElement[]
  let best: string | undefined
  for (const h of headings) {
    const idx = Number(h.getAttribute('data-block-index') ?? '-1')
    if (idx <= blockIndex) {
      best = h.id
    } else {
      break
    }
  }
  return best
}

function getVisibleTextNodes(block: HTMLElement): Array<{ node: Text; start: number; end: number }> {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const textNodes: Array<{ node: Text; start: number; end: number }> = []
  let cursor = 0
  let current: Node | null
  while ((current = walker.nextNode()) !== null) {
    const textNode = current as Text
    if (textNode.parentElement?.closest('.katex-mathml, .mb-mermaid-svg, .mb-callout-icon')) continue
    const len = textNode.data.length
    if (len > 0) {
      textNodes.push({ node: textNode, start: cursor, end: cursor + len })
      cursor += len
    }
  }
  return textNodes
}

function getVisibleBlockText(block: HTMLElement): string {
  return getVisibleTextNodes(block)
    .map((s) => s.node.data)
    .join('')
}

function getOffsetInBlock(block: HTMLElement, targetNode: Node, targetOffset: number): number {
  const nodes = getVisibleTextNodes(block)
  if (targetNode.nodeType === Node.TEXT_NODE) {
    const hit = nodes.find((n) => n.node === targetNode)
    if (hit) return hit.start + Math.min(targetOffset, hit.node.data.length)
  }
  const range = document.createRange()
  range.setStart(block, 0)
  range.setEnd(targetNode, targetOffset)
  return range.toString().length
}

/**
 * Builds a precise flow DocumentAnchor from the user's current DOM selection.
 */
export function buildFlowAnchor(
  container: HTMLElement,
  selection: Selection
): { anchor: DocumentAnchor; quote: string } | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!container.contains(range.commonAncestorContainer)) return null

  const quote = selection.toString().trim()
  if (!quote) return null

  const startBlock = findClosestBlock(range.startContainer)
  const endBlock = findClosestBlock(range.endContainer)
  const block = startBlock ?? endBlock
  if (!block) return null

  const blockIndex = Number(block.getAttribute('data-block-index') ?? '0')
  const blockText = getVisibleBlockText(block)

  let startOffset = 0
  let endOffset = blockText.length
  let endBlockIndex: number | undefined
  let endBlockOffset: number | undefined
  let suffix = ''

  if (startBlock && endBlock && startBlock === endBlock) {
    startOffset = getOffsetInBlock(block, range.startContainer, range.startOffset)
    endOffset = getOffsetInBlock(block, range.endContainer, range.endOffset)
    if (endOffset <= startOffset) {
      const idx = blockText.indexOf(quote)
      if (idx >= 0) {
        startOffset = idx
        endOffset = idx + quote.length
      }
    }
    suffix = blockText.slice(endOffset, Math.min(blockText.length, endOffset + 24))
  } else if (startBlock && endBlock) {
    const startIdx = Number(startBlock.getAttribute('data-block-index') ?? '0')
    const endIdx = Number(endBlock.getAttribute('data-block-index') ?? String(startIdx))
    startOffset = getOffsetInBlock(startBlock, range.startContainer, range.startOffset)
    endOffset = blockText.length
    if (endIdx > startIdx) {
      const endBlockText = getVisibleBlockText(endBlock)
      endBlockIndex = endIdx
      endBlockOffset = getOffsetInBlock(endBlock, range.endContainer, range.endOffset)
      suffix = endBlockText.slice(endBlockOffset, Math.min(endBlockText.length, endBlockOffset + 24))
    } else {
      suffix = blockText.slice(endOffset, Math.min(blockText.length, endOffset + 24))
    }
  } else {
    const idx = blockText.indexOf(quote.slice(0, 40))
    if (idx >= 0) {
      startOffset = idx
      endOffset = Math.min(blockText.length, idx + quote.length)
    }
    suffix = blockText.slice(endOffset, Math.min(blockText.length, endOffset + 24))
  }

  const prefix = blockText.slice(Math.max(0, startOffset - 24), startOffset)
  const headingId = findPrecedingHeadingId(container, blockIndex)

  return {
    quote,
    anchor: {
      kind: 'flow',
      headingId,
      blockIndex,
      startOffset,
      endOffset,
      ...(endBlockIndex !== undefined ? { endBlockIndex, endBlockOffset } : {}),
      quote,
      prefix,
      suffix
    }
  }
}

/**
 * Clears previously injected `<mark class="bandu-highlight">` tags without altering text content.
 */
export function clearFlowHighlights(container: HTMLElement): void {
  const marks = container.querySelectorAll('mark.bandu-highlight')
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

function wrapTextRangeInBlock(
  block: HTMLElement,
  startOffset: number,
  endOffset: number,
  note: NoteRecord
): boolean {
  if (endOffset <= startOffset) return false

  const textNodes = getVisibleTextNodes(block)

  let wrappedAny = false
  for (const seg of textNodes) {
    const overlapStart = Math.max(startOffset, seg.start)
    const overlapEnd = Math.min(endOffset, seg.end)
    if (overlapEnd <= overlapStart) continue

    const localStart = overlapStart - seg.start
    const localEnd = overlapEnd - seg.start

    const targetNode = seg.node
    if (localEnd < targetNode.data.length) {
      targetNode.splitText(localEnd)
    }
    const middleNode = localStart > 0 ? targetNode.splitText(localStart) : targetNode

    const mark = document.createElement('mark')
    mark.className = `bandu-highlight hl-${note.highlightColor || 'amber'} style-${
      note.markStyle || 'highlight'
    }`
    mark.setAttribute('data-note-id', note.id)
    middleNode.parentNode?.insertBefore(mark, middleNode)
    mark.appendChild(middleNode)
    wrappedAny = true
  }

  return wrappedAny
}

/**
 * Applies persistent note highlights onto rendered flow HTML using offset + fuzzy fallback.
 */
export function applyFlowHighlights(container: HTMLElement, notes: NoteRecord[]): void {
  clearFlowHighlights(container)

  for (const note of notes) {
    if (!note.anchor || note.anchor.kind !== 'flow') continue
    const anchor = note.anchor

    if (anchor.endBlockIndex !== undefined && anchor.endBlockIndex > anchor.blockIndex) {
      for (let idx = anchor.blockIndex; idx <= anchor.endBlockIndex; idx++) {
        const block = container.querySelector(`[data-block-index="${idx}"]`) as HTMLElement | null
        if (!block) continue
        const blockText = getVisibleBlockText(block)
        const segStart = idx === anchor.blockIndex ? anchor.startOffset : 0
        const segEnd =
          idx === anchor.endBlockIndex
            ? Math.min(blockText.length, anchor.endBlockOffset ?? blockText.length)
            : blockText.length
        wrapTextRangeInBlock(block, segStart, segEnd, note)
      }
      continue
    }

    const block = container.querySelector(
      `[data-block-index="${anchor.blockIndex}"]`
    ) as HTMLElement | null
    if (!block) continue

    const blockText = getVisibleBlockText(block)
    let start = anchor.startOffset
    let end = anchor.endOffset

    const slice = blockText.slice(start, end)
    if (anchor.quote && slice !== anchor.quote) {
      const contextual = `${anchor.prefix ?? ''}${anchor.quote}${anchor.suffix ?? ''}`
      const ctxIdx = contextual ? blockText.indexOf(contextual) : -1
      if (ctxIdx >= 0) {
        start = ctxIdx + (anchor.prefix?.length ?? 0)
        end = start + anchor.quote.length
      } else {
        const quoteIdx = blockText.indexOf(anchor.quote)
        if (quoteIdx >= 0) {
          start = quoteIdx
          end = quoteIdx + anchor.quote.length
        }
      }
    }

    wrapTextRangeInBlock(block, start, end, note)
  }
}

export function jumpToFlowAnchor(
  container: HTMLElement,
  anchor: Extract<DocumentAnchor, { kind: 'flow' }>,
  noteId?: string,
  stage?: HTMLElement | null
): void {
  let target: HTMLElement | null = null
  if (noteId) {
    target = container.querySelector(`mark[data-note-id="${noteId}"]`) as HTMLElement | null
  }
  if (!target) {
    target = container.querySelector(
      `[data-block-index="${anchor.blockIndex}"]`
    ) as HTMLElement | null
  }
  if (!target && anchor.headingId) {
    target = container.querySelector(`#${CSS.escape(anchor.headingId)}`) as HTMLElement | null
  }
  if (!target) return

  const stageEl = stage ?? (container.closest('.reader-stage') as HTMLElement | null)
  if (stageEl) {
    const stageRect = stageEl.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const offsetTop = targetRect.top - stageRect.top + stageEl.scrollTop
    const desiredTop = Math.max(0, offsetTop - stageEl.clientHeight / 2 + targetRect.height / 2)
    stageEl.scrollTo({ top: desiredTop, behavior: 'smooth' })
  }

  const flashEl = target.closest('[data-block-index]') ?? target
  flashEl.classList.remove('bandu-flash')
  void (flashEl as HTMLElement).offsetWidth
  flashEl.classList.add('bandu-flash')
  window.setTimeout(() => {
    flashEl.classList.remove('bandu-flash')
  }, 1800)
}
