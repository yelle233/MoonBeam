import type { DocumentAnchor, NoteRecord } from '../../../shared/types'

export interface FlowBlockEntry {
  blockIndex: number
  text: string
}

type FlowAnchor = Extract<DocumentAnchor, { kind: 'flow' }>

function squash(text: string): string {
  return text.replace(/\s+/g, '')
}

function anchorMatchesBlocks(
  anchor: FlowAnchor,
  blocks: readonly FlowBlockEntry[],
  posByBlockIndex: ReadonlyMap<number, number>
): boolean {
  if (!anchor.quote) return true
  const startPos = posByBlockIndex.get(anchor.blockIndex)
  if (startPos === undefined) return false

  if (anchor.endBlockIndex === undefined || anchor.endBlockIndex <= anchor.blockIndex) {
    const text = blocks[startPos].text
    return text.slice(anchor.startOffset, anchor.endOffset) === anchor.quote || text.includes(anchor.quote)
  }

  const endPos = posByBlockIndex.get(anchor.endBlockIndex)
  if (endPos === undefined || endPos <= startPos) return false
  let combined = blocks[startPos].text.slice(anchor.startOffset)
  for (let i = startPos + 1; i < endPos; i++) combined += blocks[i].text
  const endText = blocks[endPos].text
  combined += endText.slice(0, Math.min(endText.length, anchor.endBlockOffset ?? endText.length))
  return squash(combined) === squash(anchor.quote)
}

function charOffsetAt(blockText: string, localSqIndex: number, after: boolean): number {
  let seen = 0
  let pos = 0
  for (const ch of blockText) {
    const next = pos + ch.length
    if (!/\s/.test(ch)) {
      if (seen === localSqIndex) return after ? next : pos
      seen++
    }
    pos = next
  }
  return blockText.length
}

interface SquashedBlockIndex {
  cumStarts: number[]
  sqBlocks: string[]
  sqFull: string
}

function buildSquashedIndex(blocks: readonly FlowBlockEntry[]): SquashedBlockIndex {
  const cumStarts: number[] = []
  const sqBlocks: string[] = []
  let total = 0
  for (const block of blocks) {
    cumStarts.push(total)
    const sq = squash(block.text)
    sqBlocks.push(sq)
    total += sq.length
  }
  return { cumStarts, sqBlocks, sqFull: sqBlocks.join('') }
}

function findBlockPos(index: SquashedBlockIndex, sqOffset: number): number {
  const { cumStarts, sqBlocks } = index
  let lo = 0
  let hi = sqBlocks.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sqOffset < cumStarts[mid]) {
      hi = mid - 1
    } else if (sqOffset >= cumStarts[mid] + sqBlocks[mid].length) {
      lo = mid + 1
    } else {
      return mid
    }
  }
  return Math.max(0, Math.min(sqBlocks.length - 1, lo))
}

export function reanchorFlowAnchor(
  anchor: FlowAnchor,
  blocks: readonly FlowBlockEntry[],
  posByBlockIndex?: ReadonlyMap<number, number>,
  cachedIndex?: SquashedBlockIndex
): FlowAnchor {
  if (!anchor.quote || blocks.length === 0) return anchor
  const posMap = posByBlockIndex ?? new Map(blocks.map((b, i) => [b.blockIndex, i]))
  if (anchorMatchesBlocks(anchor, blocks, posMap)) return anchor

  const sqQuote = squash(anchor.quote)
  if (!sqQuote) return anchor
  const index = cachedIndex ?? buildSquashedIndex(blocks)
  if (!index.sqFull) return anchor

  const sqPrefix = squash(anchor.prefix ?? '')
  const sqSuffix = squash(anchor.suffix ?? '')
  const candidates: Array<{ needle: string; lead: number }> = []
  if (sqPrefix && sqSuffix) candidates.push({ needle: sqPrefix + sqQuote + sqSuffix, lead: sqPrefix.length })
  if (sqPrefix) candidates.push({ needle: sqPrefix + sqQuote, lead: sqPrefix.length })
  if (sqSuffix) candidates.push({ needle: sqQuote + sqSuffix, lead: 0 })
  candidates.push({ needle: sqQuote, lead: 0 })

  let bestSqStart = -1
  for (const { needle, lead } of candidates) {
    let bestDist = Number.POSITIVE_INFINITY
    let from = 0
    while (from <= index.sqFull.length - needle.length) {
      const hit = index.sqFull.indexOf(needle, from)
      if (hit < 0) break
      const qStart = hit + lead
      const dist = Math.abs(blocks[findBlockPos(index, qStart)].blockIndex - anchor.blockIndex)
      if (dist < bestDist) {
        bestDist = dist
        bestSqStart = qStart
        if (dist === 0) break
      }
      from = hit + 1
    }
    if (bestSqStart >= 0) break
  }
  if (bestSqStart < 0) return anchor

  const startPos = findBlockPos(index, bestSqStart)
  const lastSq = bestSqStart + sqQuote.length - 1
  const endPos = findBlockPos(index, lastSq)
  const startOffset = charOffsetAt(blocks[startPos].text, bestSqStart - index.cumStarts[startPos], false)
  const endAt = charOffsetAt(blocks[endPos].text, lastSq - index.cumStarts[endPos], true)
  const { endBlockIndex: _eb, endBlockOffset: _eo, ...rest } = anchor

  if (startPos === endPos) {
    return { ...rest, blockIndex: blocks[startPos].blockIndex, startOffset, endOffset: endAt }
  }
  return {
    ...rest,
    blockIndex: blocks[startPos].blockIndex,
    startOffset,
    endOffset: blocks[startPos].text.length,
    endBlockIndex: blocks[endPos].blockIndex,
    endBlockOffset: endAt
  }
}

/**
 * Re-anchors flow notes in memory when block boundaries change across parser versions,
 * preserving original note references whenever existing block indices still match.
 */
export function reanchorFlowNotes(
  blocks: readonly FlowBlockEntry[],
  notes: readonly NoteRecord[]
): NoteRecord[] {
  if (blocks.length === 0 || notes.length === 0) return notes as NoteRecord[]
  const posByBlockIndex = new Map(blocks.map((b, i) => [b.blockIndex, i]))
  let index: SquashedBlockIndex | undefined
  let changed = false

  const next = notes.map((note) => {
    if (!note.anchor || note.anchor.kind !== 'flow' || !note.anchor.quote) return note
    if (anchorMatchesBlocks(note.anchor, blocks, posByBlockIndex)) return note
    index ??= buildSquashedIndex(blocks)
    const resolved = reanchorFlowAnchor(note.anchor, blocks, posByBlockIndex, index)
    if (resolved === note.anchor) return note
    changed = true
    return { ...note, anchor: resolved }
  })

  return changed ? next : (notes as NoteRecord[])
}
