/**
 * Shared paging math and horizontal gesture/tap helpers for Scroll vs Paged flow reading (#78).
 * Keeps Desktop FlowReader and Mobile MobileFlowReader consistent without duplicating geometry logic.
 */

export interface FlowPageMetrics {
  currentPage: number
  totalPages: number
  maxScrollTop: number
  pageStep: number
  readingPercent: number
}

export interface HorizontalSwipeInput {
  dx: number
  dy: number
  durationMs: number
  minDistancePx?: number
  maxDurationMs?: number
  slopeRatio?: number
}

export type PageTurnDirection = 'prev' | 'next'

export function computeFlowPageStep(clientHeight: number): number {
  const safeHeight = Math.max(0, Math.round(clientHeight))
  if (safeHeight <= 0) return 120
  const overlap = Math.min(48, Math.max(20, Math.round(safeHeight * 0.06)))
  return Math.max(120, safeHeight - overlap)
}

export function computeFlowPageMetrics(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number
): FlowPageMetrics {
  const pageStep = computeFlowPageStep(clientHeight)
  const maxScrollTop = Math.max(0, Math.round(scrollHeight - clientHeight))
  if (maxScrollTop <= 2) {
    return {
      currentPage: 1,
      totalPages: 1,
      maxScrollTop: 0,
      pageStep,
      readingPercent: 100
    }
  }
  const totalPages = Math.max(1, 1 + Math.ceil(maxScrollTop / pageStep))
  const clampedScroll = Math.min(maxScrollTop, Math.max(0, scrollTop))
  const currentPage =
    clampedScroll >= maxScrollTop - 4
      ? totalPages
      : Math.min(totalPages, Math.max(1, Math.floor((clampedScroll + pageStep * 0.35) / pageStep) + 1))
  const readingPercent = Math.min(100, Math.max(0, Math.round((clampedScroll / maxScrollTop) * 100)))
  return {
    currentPage,
    totalPages,
    maxScrollTop,
    pageStep,
    readingPercent
  }
}

export function computeSnappedNextScrollTop(params: {
  currentScrollTop: number
  maxScrollTop: number
  clientHeight: number
  lineTops?: number[]
  topChromeOffset?: number
  bottomSafeOffset?: number
}): number | null {
  const {
    currentScrollTop,
    maxScrollTop,
    clientHeight,
    lineTops = [],
    topChromeOffset = 16,
    bottomSafeOffset = 12
  } = params

  if (maxScrollTop - currentScrollTop <= 2 || clientHeight <= 0) return null

  const fallbackStep = computeFlowPageStep(clientHeight)
  const fallbackTarget = Math.min(maxScrollTop, Math.round(currentScrollTop + fallbackStep))
  const viewportBottom = currentScrollTop + clientHeight - Math.max(0, bottomSafeOffset)
  const minAdvance = Math.max(80, Math.round(clientHeight * 0.45))

  let snappedTop: number | null = null
  for (const top of lineTops) {
    if (!Number.isFinite(top)) continue
    const candidate = Math.round(top - topChromeOffset)
    if (candidate <= currentScrollTop + minAdvance) continue
    if (top >= viewportBottom - 56 && top <= viewportBottom + 10) {
      snappedTop = candidate
      break
    }
    if (top > viewportBottom + 10) break
  }

  const chosen =
    snappedTop !== null
      ? Math.min(maxScrollTop, Math.max(Math.round(currentScrollTop + minAdvance), snappedTop))
      : fallbackTarget

  return chosen > currentScrollTop + 2 ? chosen : null
}

export function computePrevPageScrollTop(params: {
  currentScrollTop: number
  clientHeight: number
  lineTops?: number[]
  topChromeOffset?: number
}): number | null {
  const { currentScrollTop, clientHeight, lineTops = [], topChromeOffset = 16 } = params
  if (currentScrollTop <= 2 || clientHeight <= 0) return null

  const step = computeFlowPageStep(clientHeight)
  const rawPrev = Math.max(0, Math.round(currentScrollTop - step))
  if (rawPrev <= 8) return 0

  let bestCandidate = rawPrev
  let bestDist = 28
  for (const top of lineTops) {
    if (!Number.isFinite(top)) continue
    const candidate = Math.max(0, Math.round(top - topChromeOffset))
    if (candidate >= currentScrollTop - Math.max(80, Math.round(clientHeight * 0.35))) break
    const dist = Math.abs(candidate - rawPrev)
    if (dist < bestDist) {
      bestDist = dist
      bestCandidate = candidate
    }
  }
  return Math.max(0, Math.min(Math.round(currentScrollTop - 40), bestCandidate))
}

export function classifyHorizontalSwipe(input: HorizontalSwipeInput): PageTurnDirection | null {
  const {
    dx,
    dy,
    durationMs,
    minDistancePx = 42,
    maxDurationMs = 700,
    slopeRatio = 1.35
  } = input
  if (durationMs < 0 || durationMs > maxDurationMs) return null
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX < minDistancePx) return null
  if (absX < absY * slopeRatio) return null
  return dx < 0 ? 'next' : 'prev'
}

export function classifyTapZone(
  clientX: number,
  containerLeft: number,
  containerWidth: number
): 'prev' | 'center' | 'next' {
  if (containerWidth <= 0) return 'center'
  const rel = (clientX - containerLeft) / containerWidth
  if (rel < 0.28) return 'prev'
  if (rel > 0.72) return 'next'
  return 'center'
}

/**
 * Collects sorted Y coordinates (in stage scrollTop space) of lines and visual blocks
 * near/below the viewport so forward paging avoids splitting a line across two pages.
 */
export function collectStageLineTops(proseEl: HTMLElement | null, stageEl: HTMLElement | null): number[] {
  if (!proseEl || !stageEl) return []
  const stageRect = stageEl.getBoundingClientRect()
  const scrollTop = stageEl.scrollTop
  const minClientY = stageRect.top - 48
  const maxClientY = stageRect.bottom + stageRect.height * 0.25
  const rawTops: number[] = []

  const blocks = proseEl.querySelectorAll<HTMLElement>('[data-block-index], p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, table, .mb-mermaid-block')
  for (const block of blocks) {
    const br = block.getBoundingClientRect()
    if (br.height <= 0 || br.bottom < minClientY || br.top > maxClientY) continue

    const isVisualBlock =
      block.tagName === 'PRE' ||
      block.tagName === 'TABLE' ||
      block.tagName === 'IMG' ||
      block.classList.contains('mb-mermaid-block')
    if (isVisualBlock) {
      rawTops.push(Math.round(br.top - stageRect.top + scrollTop))
      continue
    }

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let hasTextLine = false
    let node = walker.nextNode()
    while (node) {
      if (node.textContent && node.textContent.trim().length > 0) {
        try {
          const range = document.createRange()
          range.selectNodeContents(node)
          const rects = range.getClientRects()
          for (let i = 0; i < rects.length; i++) {
            const r = rects[i]
            if (r.height < 8 || r.bottom < minClientY || r.top > maxClientY) continue
            rawTops.push(Math.round(r.top - stageRect.top + scrollTop))
            hasTextLine = true
          }
        } catch {
          // ignore detached text nodes
        }
      }
      node = walker.nextNode()
    }
    if (!hasTextLine) {
      rawTops.push(Math.round(br.top - stageRect.top + scrollTop))
    }
  }

  if (rawTops.length === 0) return []
  rawTops.sort((a, b) => a - b)
  const deduped: number[] = []
  for (const top of rawTops) {
    if (deduped.length === 0 || top - deduped[deduped.length - 1] >= 4) {
      deduped.push(top)
    }
  }
  return deduped
}
