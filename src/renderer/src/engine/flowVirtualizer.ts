export interface FlowVirtualSection {
  index: number
  html: string
  minBlockIndex: number
  maxBlockIndex: number
  headingIds: string[]
  charCount: number
  elementCount: number
  hasHeavyBlock: boolean
}

export interface FlowVirtualLayout {
  fontSize: number
  contentWidth: number
}

export interface FlowHeightMetrics {
  heights: number[]
  offsets: number[]
  totalHeight: number
}

export interface FlowVisibleRange {
  startIndex: number
  endIndex: number
  topSpacerHeight: number
  bottomSpacerHeight: number
}

export const VIRTUALIZE_MIN_SECTIONS = 6
export const DEFAULT_OVERSCAN_PX = 900
export const DEFAULT_HYSTERESIS_PX = 400

export function estimateSectionHeight(
  section: FlowVirtualSection,
  layout: FlowVirtualLayout
): number {
  const safeWidth = Math.max(240, layout.contentWidth)
  const avgCharWidth = layout.fontSize * 0.85
  const charsPerLine = Math.max(12, Math.floor(safeWidth / avgCharWidth))
  const textLines = Math.ceil(section.charCount / charsPerLine)
  const effectiveLines = Math.max(section.elementCount, textLines)
  const lineHeight = layout.fontSize * 1.84
  const verticalGaps = section.elementCount * (layout.fontSize * 0.72)
  const heavyBonus = section.hasHeavyBlock ? Math.round(layout.fontSize * 4.5) : 0
  return Math.max(48, Math.round(effectiveLines * lineHeight + verticalGaps + heavyBonus))
}

export function buildHeightMetrics(
  sections: FlowVirtualSection[],
  measuredHeights: Map<number, number>,
  layout: FlowVirtualLayout
): FlowHeightMetrics {
  const heights = new Array<number>(sections.length)
  const offsets = new Array<number>(sections.length)
  let cursor = 0

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i]
    offsets[i] = cursor
    const h = measuredHeights.get(sec.index) ?? estimateSectionHeight(sec, layout)
    heights[i] = h
    cursor += h
  }

  return { heights, offsets, totalHeight: cursor }
}

/**
 * Computes the mounted section slice covering `[scrollTop - overscan, scrollTop + viewportHeight + overscan]`
 * in O(log N) time, using optional hysteresis against `prevRange` to prevent boundary thrashing
 * and expanding when needed to include a pinned jump target section.
 */
export function computeVisibleRange(params: {
  offsets: number[]
  heights: number[]
  totalHeight: number
  scrollTop: number
  viewportHeight: number
  overscanPx?: number
  hysteresisPx?: number
  prevRange?: FlowVisibleRange | null
  pinnedSectionIndex?: number | null
}): FlowVisibleRange {
  const {
    offsets,
    heights,
    totalHeight,
    scrollTop,
    viewportHeight,
    overscanPx = DEFAULT_OVERSCAN_PX,
    hysteresisPx = DEFAULT_HYSTERESIS_PX,
    prevRange,
    pinnedSectionIndex
  } = params
  const count = offsets.length
  if (count === 0) {
    return { startIndex: 0, endIndex: -1, topSpacerHeight: 0, bottomSpacerHeight: 0 }
  }

  const safeViewport = Math.max(viewportHeight, 400)
  const targetStartY = Math.max(0, scrollTop - overscanPx)
  const targetEndY = scrollTop + safeViewport + overscanPx

  // Binary search first section whose bottom >= targetStartY
  let lo = 0
  let hi = count - 1
  let startIndex = count - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] + heights[mid] >= targetStartY) {
      startIndex = mid
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }

  // Binary search last section whose top <= targetEndY
  lo = startIndex
  hi = count - 1
  let endIndex = startIndex
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] <= targetEndY) {
      endIndex = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  // Keep recently mounted edge sections within an extra hysteresis band so minor height
  // adjustments above the viewport cannot trigger repeated mount/unmount bounce loops.
  if (
    prevRange &&
    prevRange.endIndex >= prevRange.startIndex &&
    prevRange.startIndex >= 0 &&
    prevRange.endIndex < count
  ) {
    if (prevRange.startIndex < startIndex && hysteresisPx > 0) {
      const keepStartY = Math.max(0, scrollTop - (overscanPx + hysteresisPx))
      let kLo = prevRange.startIndex
      let kHi = startIndex
      let keptStart = startIndex
      while (kLo <= kHi) {
        const mid = (kLo + kHi) >> 1
        if (offsets[mid] + heights[mid] >= keepStartY) {
          keptStart = mid
          kHi = mid - 1
        } else {
          kLo = mid + 1
        }
      }
      startIndex = Math.min(startIndex, keptStart)
    }

    if (prevRange.endIndex > endIndex && hysteresisPx > 0) {
      const keepEndY = scrollTop + safeViewport + (overscanPx + hysteresisPx)
      let kLo = endIndex
      let kHi = prevRange.endIndex
      let keptEnd = endIndex
      while (kLo <= kHi) {
        const mid = (kLo + kHi) >> 1
        if (offsets[mid] <= keepEndY) {
          keptEnd = mid
          kLo = mid + 1
        } else {
          kHi = mid - 1
        }
      }
      endIndex = Math.max(endIndex, keptEnd)
    }
  }

  if (
    pinnedSectionIndex !== undefined &&
    pinnedSectionIndex !== null &&
    pinnedSectionIndex >= 0 &&
    pinnedSectionIndex < count
  ) {
    startIndex = Math.min(startIndex, pinnedSectionIndex)
    endIndex = Math.max(endIndex, pinnedSectionIndex)
  }

  const topSpacerHeight = offsets[startIndex]
  const bottomSpacerHeight = Math.max(
    0,
    totalHeight - (offsets[endIndex] + heights[endIndex])
  )

  return { startIndex, endIndex, topSpacerHeight, bottomSpacerHeight }
}

export function findSectionForBlockIndex(
  sections: FlowVirtualSection[],
  blockIndex: number
): number {
  let lo = 0
  let hi = sections.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const sec = sections[mid]
    if (sec.maxBlockIndex < 0) {
      return sections.findIndex(
        (s) => s.maxBlockIndex >= 0 && blockIndex >= s.minBlockIndex && blockIndex <= s.maxBlockIndex
      )
    }
    if (blockIndex < sec.minBlockIndex) {
      hi = mid - 1
    } else if (blockIndex > sec.maxBlockIndex) {
      lo = mid + 1
    } else {
      return mid
    }
  }
  return -1
}

export function findSectionForHeadingId(
  sections: FlowVirtualSection[],
  headingId: string
): number {
  return sections.findIndex((sec) => sec.headingIds.includes(headingId))
}
