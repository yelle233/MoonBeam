import type { ComicPage, ComicReadDirection, ComicViewPrefs } from './types'

export interface ComicSpread {
  id: string
  spreadIndex: number
  pageNumbers: number[]
  displayPages: ComicPage[]
}

/** Returns true when page dimensions represent a wide two-page landscape spread. */
export function detectWideSpread(width?: number, height?: number): boolean {
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return false
  }
  return width / height > 1.15
}

/** Infers initial comic view preferences from sampled page dimensions. */
export function inferDefaultComicPrefs(
  dimensions: Array<{ width?: number; height?: number }>
): ComicViewPrefs {
  const valid = dimensions.filter(
    (d): d is { width: number; height: number } =>
      typeof d.width === 'number' &&
      typeof d.height === 'number' &&
      Number.isFinite(d.width) &&
      Number.isFinite(d.height) &&
      d.width > 0 &&
      d.height > 0
  )
  if (valid.length > 0) {
    const avgRatio = valid.reduce((sum, d) => sum + d.height / d.width, 0) / valid.length
    if (avgRatio >= 2.2) {
      return { mode: 'strip', direction: 'ltr', singleCover: true, fitMode: 'width' }
    }
  }
  return { mode: 'single', direction: 'rtl', singleCover: true, fitMode: 'contain' }
}

/** Groups ordered comic pages into display spreads based on layout mode and reading direction. */
export function buildComicSpreads(
  pages: ComicPage[],
  prefs: Pick<ComicViewPrefs, 'mode' | 'direction' | 'singleCover'>
): ComicSpread[] {
  if (pages.length === 0) return []
  if (prefs.mode !== 'double') {
    return pages.map((page, spreadIndex) => ({
      id: `p-${page.index}`,
      spreadIndex,
      pageNumbers: [page.index],
      displayPages: [page]
    }))
  }

  const spreads: ComicSpread[] = []
  let i = 0
  while (i < pages.length) {
    const first = pages[i]
    const second = pages[i + 1]
    const forceSingle =
      (i === 0 && prefs.singleCover) ||
      detectWideSpread(first.width, first.height) ||
      !second ||
      detectWideSpread(second.width, second.height)

    if (forceSingle) {
      spreads.push({
        id: `s-${first.index}`,
        spreadIndex: spreads.length,
        pageNumbers: [first.index],
        displayPages: [first]
      })
      i += 1
      continue
    }

    spreads.push({
      id: `s-${first.index}-${second.index}`,
      spreadIndex: spreads.length,
      pageNumbers: [first.index, second.index],
      displayPages: prefs.direction === 'rtl' ? [second, first] : [first, second]
    })
    i += 2
  }
  return spreads
}

/** Finds the spread index containing `pageNumber`, falling back to a clamped offset. */
export function findSpreadIndexForPage(spreads: ComicSpread[], pageNumber: number): number {
  if (spreads.length === 0) return -1
  const exact = spreads.findIndex((s) => s.pageNumbers.includes(pageNumber))
  if (exact >= 0) return exact
  return Math.max(0, Math.min(spreads.length - 1, pageNumber - 1))
}

/** Resolves the target first page number when stepping spreads in RTL or LTR reading order. */
export function stepComicSpread(
  currentPage: number,
  action: 'left' | 'right' | 'next' | 'prev',
  spreads: ComicSpread[],
  direction: ComicReadDirection
): number {
  if (spreads.length === 0) return 1
  const idx = findSpreadIndexForPage(spreads, currentPage)
  let logicalDelta: number
  if (action === 'next') {
    logicalDelta = 1
  } else if (action === 'prev') {
    logicalDelta = -1
  } else if (direction === 'rtl') {
    logicalDelta = action === 'left' ? 1 : -1
  } else {
    logicalDelta = action === 'right' ? 1 : -1
  }
  const nextIdx = Math.max(0, Math.min(spreads.length - 1, idx + logicalDelta))
  return spreads[nextIdx].pageNumbers[0]
}
