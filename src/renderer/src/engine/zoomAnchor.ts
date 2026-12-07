// Anchor-preserving zoom math (#71).
//
// When zoom changes, the reading surface reflows and naive proportional scroll
// restoration jumps the viewport by dozens or hundreds of pixels. These helpers
// capture which page/block fraction sat at an exact viewport pixel *before* the
// zoom (while the DOM still carries the old layout) and compute the exact
// scroll coordinates that place that same fraction back onto the same pixel
// after the reflow — zero visible jumping in both readers.

export interface ZoomFocalPoint {
  clientX: number
  clientY: number
  nonce: number
}

export interface PdfZoomAnchor {
  pageNumber: number
  relX: number
  relY: number
  viewportX: number
  viewportY: number
}

export interface FlowZoomAnchor {
  blockIndex: number
  sectionIndex: number
  fracY: number
  viewportY: number
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max))

export function computePdfZoomAnchor(
  stageRect: { left: number; top: number; width: number; height: number },
  pages: Array<{ pageNumber: number; rect: { left: number; top: number; width: number; height: number } }>,
  focal?: { clientX: number; clientY: number } | null
): PdfZoomAnchor | null {
  if (pages.length === 0) return null
  const viewportX = clamp(
    focal ? focal.clientX - stageRect.left : stageRect.width / 2,
    0,
    stageRect.width
  )
  const viewportY = clamp(
    focal ? focal.clientY - stageRect.top : stageRect.height / 2,
    0,
    stageRect.height
  )
  const absoluteY = stageRect.top + viewportY

  let best = pages[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (const page of pages) {
    const top = page.rect.top
    const bottom = page.rect.top + page.rect.height
    let distance: number
    if (absoluteY >= top && absoluteY <= bottom) {
      distance = 0
    } else {
      distance = Math.min(Math.abs(absoluteY - top), Math.abs(absoluteY - bottom))
    }
    if (distance < bestDistance) {
      bestDistance = distance
      best = page
      if (distance === 0) break
    }
  }

  return {
    pageNumber: best.pageNumber,
    relX: (stageRect.left + viewportX - best.rect.left) / Math.max(1, best.rect.width),
    relY: (absoluteY - best.rect.top) / Math.max(1, best.rect.height),
    viewportX,
    viewportY
  }
}

export function computePdfZoomScroll(
  anchor: PdfZoomAnchor,
  newStageRect: { left: number; top: number; width: number; height: number },
  newPageRect: { left: number; top: number; width: number; height: number },
  currentScroll: { scrollTop: number; scrollLeft: number; scrollHeight: number; scrollWidth: number }
): { scrollTop: number; scrollLeft: number } {
  // Fraction (relX, relY) of the page must land on viewport pixel (viewportX, viewportY):
  // pageViewportTop = anchorPointPageY - viewportY, where anchorPointPageY is the
  // anchor's absolute position within the scrollable content.
  const anchorContentY = newPageRect.top - newStageRect.top + currentScroll.scrollTop + anchor.relY * newPageRect.height
  const anchorContentX = newPageRect.left - newStageRect.left + currentScroll.scrollLeft + anchor.relX * newPageRect.width
  const maxScrollTop = Math.max(0, currentScroll.scrollHeight - newStageRect.height)
  const maxScrollLeft = Math.max(0, currentScroll.scrollWidth - newStageRect.width)
  return {
    scrollTop: clamp(anchorContentY - anchor.viewportY, 0, maxScrollTop),
    scrollLeft: clamp(anchorContentX - anchor.viewportX, 0, maxScrollLeft)
  }
}

export function computeFlowZoomAnchor(
  stageRect: { left: number; top: number; width: number; height: number },
  blocks: Array<{ blockIndex: number; sectionIndex: number; top: number; height: number }>,
  focalY?: number | null
): FlowZoomAnchor | null {
  if (blocks.length === 0) return null
  const viewportY =
    focalY != null
      ? clamp(focalY - stageRect.top, 0, stageRect.height)
      : stageRect.height * 0.35
  const absoluteY = stageRect.top + viewportY

  let best = blocks[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (const block of blocks) {
    const top = block.top
    const bottom = block.top + block.height
    let distance: number
    if (absoluteY >= top && absoluteY <= bottom) {
      distance = 0
    } else {
      distance = Math.min(Math.abs(absoluteY - top), Math.abs(absoluteY - bottom))
    }
    if (distance < bestDistance) {
      bestDistance = distance
      best = block
      if (distance === 0) break
    }
  }

  return {
    blockIndex: best.blockIndex,
    sectionIndex: best.sectionIndex,
    fracY: clamp((absoluteY - best.top) / Math.max(1, best.height), 0, 1),
    viewportY
  }
}

export function computeFlowZoomScroll(
  anchor: FlowZoomAnchor,
  newStageTop: number,
  newBlockTop: number,
  newBlockHeight: number,
  currentScrollTop: number,
  maxScrollTop: number
): number {
  const anchorContentY = newBlockTop - newStageTop + currentScrollTop + anchor.fracY * newBlockHeight
  return clamp(anchorContentY - anchor.viewportY, 0, Math.max(0, maxScrollTop))
}

/**
 * Rescales previously measured virtual-section heights in-place when the layout
 * changes (zoom / font size / paper width), keeping unmounted spacer estimates
 * tightly accurate so the first reflow render doesn't jump.
 */
export function scaleMeasuredHeights(
  measured: Map<number, number>,
  prevLayout: { fontSize: number; contentWidth: number },
  nextLayout: { fontSize: number; contentWidth: number }
): void {
  const fontRatio = nextLayout.fontSize / Math.max(1, prevLayout.fontSize)
  const widthRatio = Math.max(1, prevLayout.contentWidth) / Math.max(1, nextLayout.contentWidth)
  const scale = Math.min(2.0, Math.max(0.5, fontRatio * Math.pow(widthRatio, 0.85)))
  for (const [key, height] of measured) {
    measured.set(key, Math.max(48, Math.round(height * scale)))
  }
}
