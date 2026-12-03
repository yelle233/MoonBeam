export interface FloatingDrawerRect {
  x: number
  y: number
  width: number
  height: number
}

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export interface WorkspaceLayoutState {
  leftWidth: number
  rightWidth: number
  rightFloating: boolean
  readerDockShare: number | null
  floatingRect: FloatingDrawerRect
}

export const DEFAULT_LEFT_DRAWER_WIDTH = 300
export const MIN_LEFT_DRAWER_WIDTH = 220
export const MAX_LEFT_DRAWER_WIDTH = 520

export const DEFAULT_RIGHT_DRAWER_WIDTH = 370
export const MIN_RIGHT_DRAWER_WIDTH = 280
export const MAX_RIGHT_DRAWER_WIDTH = 640

export const MIN_CENTER_READER_WIDTH = 360

export const MIN_FLOATING_WIDTH = 300
export const MIN_FLOATING_HEIGHT = 320
export const FLOATING_EDGE_PADDING = 8

export const DEFAULT_FLOATING_RECT: FloatingDrawerRect = {
  x: -1,
  y: 18,
  width: 400,
  height: 560
}

const STORAGE_KEY = 'moonbeam:workspace-layout:v1'

function clampNum(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(val)))
}

export function getReaderDockSizes(
  availableHeight: number,
  share: number | null
): { min: number; max: number; height: number } {
  const min = Math.min(136, Math.round(availableHeight * 0.4))
  const max = Math.max(Math.round(availableHeight * 0.45), availableHeight - 156)
  const preferredHeight = share === null ? Math.min(320, availableHeight * 0.46) : availableHeight * share
  return { min, max, height: clampNum(preferredHeight, min, max) }
}

export function clampLeftDrawerWidth(
  width: number,
  containerWidth: number,
  rightDockedWidth: number
): number {
  const availableMax =
    containerWidth > 0
      ? Math.max(MIN_LEFT_DRAWER_WIDTH, containerWidth - MIN_CENTER_READER_WIDTH - rightDockedWidth)
      : MAX_LEFT_DRAWER_WIDTH
  const upper = Math.min(MAX_LEFT_DRAWER_WIDTH, availableMax)
  return clampNum(width, MIN_LEFT_DRAWER_WIDTH, upper)
}

export function clampRightDrawerWidth(
  width: number,
  containerWidth: number,
  leftDockedWidth: number
): number {
  const availableMax =
    containerWidth > 0
      ? Math.max(MIN_RIGHT_DRAWER_WIDTH, containerWidth - MIN_CENTER_READER_WIDTH - leftDockedWidth)
      : MAX_RIGHT_DRAWER_WIDTH
  const upper = Math.min(MAX_RIGHT_DRAWER_WIDTH, availableMax)
  return clampNum(width, MIN_RIGHT_DRAWER_WIDTH, upper)
}

/**
 * Clamps left and right docked drawer widths while reserving minimum width for the center reader.
 */
export function clampDrawerWidths(params: {
  leftWidth: number
  rightWidth: number
  leftOpen: boolean
  rightOpen: boolean
  rightFloating: boolean
  containerWidth: number
}): { leftWidth: number; rightWidth: number } {
  const { leftWidth, rightWidth, leftOpen, rightOpen, rightFloating, containerWidth } = params
  const rightActive = rightOpen && !rightFloating
  const tentativeRight = rightActive
    ? clampNum(rightWidth, MIN_RIGHT_DRAWER_WIDTH, MAX_RIGHT_DRAWER_WIDTH)
    : 0
  const nextLeft = leftOpen
    ? clampLeftDrawerWidth(leftWidth, containerWidth, tentativeRight)
    : clampNum(leftWidth, MIN_LEFT_DRAWER_WIDTH, MAX_LEFT_DRAWER_WIDTH)
  const leftActiveWidth = leftOpen ? nextLeft : 0
  const nextRight = rightActive
    ? clampRightDrawerWidth(rightWidth, containerWidth, leftActiveWidth)
    : clampNum(rightWidth, MIN_RIGHT_DRAWER_WIDTH, MAX_RIGHT_DRAWER_WIDTH)
  return { leftWidth: nextLeft, rightWidth: nextRight }
}

/**
 * Clamps floating window position and dimensions within the active workspace viewport bounds.
 */
export function clampFloatingRect(
  rect: FloatingDrawerRect,
  bounds: { width: number; height: number }
): FloatingDrawerRect {
  const maxW =
    bounds.width > 0
      ? Math.max(MIN_FLOATING_WIDTH, bounds.width - FLOATING_EDGE_PADDING * 2)
      : 820
  const maxH =
    bounds.height > 0
      ? Math.max(MIN_FLOATING_HEIGHT, bounds.height - FLOATING_EDGE_PADDING * 2)
      : 900

  const width = clampNum(rect.width, MIN_FLOATING_WIDTH, maxW)
  const height = clampNum(rect.height, MIN_FLOATING_HEIGHT, maxH)

  const maxX =
    bounds.width > 0
      ? Math.max(FLOATING_EDGE_PADDING, bounds.width - width - FLOATING_EDGE_PADDING)
      : 2000
  const maxY =
    bounds.height > 0
      ? Math.max(FLOATING_EDGE_PADDING, bounds.height - height - FLOATING_EDGE_PADDING)
      : 2000

  const rawX = rect.x < 0 && bounds.width > 0 ? bounds.width - width - 18 : rect.x < 0 ? 18 : rect.x
  const x = clampNum(rawX, FLOATING_EDGE_PADDING, maxX)
  const y = clampNum(rect.y, FLOATING_EDGE_PADDING, maxY)

  return { x, y, width, height }
}

/**
 * Resizes a floating rectangle from any of the 8 edges/corners without shifting anchored sides.
 */
export function resizeFloatingRect(
  startRect: FloatingDrawerRect,
  dir: ResizeDirection,
  dx: number,
  dy: number,
  bounds: { width: number; height: number }
): FloatingDrawerRect {
  const pad = FLOATING_EDGE_PADDING
  const resolvedStart = clampFloatingRect(startRect, bounds)

  let left = resolvedStart.x
  let top = resolvedStart.y
  let right = resolvedStart.x + resolvedStart.width
  let bottom = resolvedStart.y + resolvedStart.height

  const maxRight = bounds.width > 0 ? Math.max(right, bounds.width - pad) : right + 2000
  const maxBottom = bounds.height > 0 ? Math.max(bottom, bounds.height - pad) : bottom + 2000

  if (dir.includes('e')) {
    right = clampNum(right + dx, left + MIN_FLOATING_WIDTH, maxRight)
  }
  if (dir.includes('w')) {
    left = clampNum(left + dx, pad, right - MIN_FLOATING_WIDTH)
  }
  if (dir.includes('s')) {
    bottom = clampNum(bottom + dy, top + MIN_FLOATING_HEIGHT, maxBottom)
  }
  if (dir.includes('n')) {
    top = clampNum(top + dy, pad, bottom - MIN_FLOATING_HEIGHT)
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  }
}

export function getDefaultWorkspaceLayout(): WorkspaceLayoutState {
  return {
    leftWidth: DEFAULT_LEFT_DRAWER_WIDTH,
    rightWidth: DEFAULT_RIGHT_DRAWER_WIDTH,
    rightFloating: false,
    readerDockShare: null,
    floatingRect: { ...DEFAULT_FLOATING_RECT }
  }
}

export function loadWorkspaceLayout(): WorkspaceLayoutState {
  const defaults = getDefaultWorkspaceLayout()
  if (typeof window === 'undefined' || !window.localStorage) return defaults
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<WorkspaceLayoutState>
    const floating = parsed.floatingRect
    return {
      leftWidth:
        typeof parsed.leftWidth === 'number' && Number.isFinite(parsed.leftWidth)
          ? clampNum(parsed.leftWidth, MIN_LEFT_DRAWER_WIDTH, MAX_LEFT_DRAWER_WIDTH)
          : defaults.leftWidth,
      rightWidth:
        typeof parsed.rightWidth === 'number' && Number.isFinite(parsed.rightWidth)
          ? clampNum(parsed.rightWidth, MIN_RIGHT_DRAWER_WIDTH, MAX_RIGHT_DRAWER_WIDTH)
          : defaults.rightWidth,
      rightFloating: Boolean(parsed.rightFloating),
      readerDockShare:
        typeof parsed.readerDockShare === 'number' && parsed.readerDockShare >= 0 && parsed.readerDockShare <= 1
          ? parsed.readerDockShare
          : defaults.readerDockShare,
      floatingRect:
        floating &&
        typeof floating.x === 'number' &&
        typeof floating.y === 'number' &&
        typeof floating.width === 'number' &&
        typeof floating.height === 'number'
          ? {
              x: floating.x,
              y: floating.y,
              width: Math.max(MIN_FLOATING_WIDTH, floating.width),
              height: Math.max(MIN_FLOATING_HEIGHT, floating.height)
            }
          : { ...DEFAULT_FLOATING_RECT }
    }
  } catch {
    return defaults
  }
}

export function saveWorkspaceLayout(state: WorkspaceLayoutState): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage quota / restricted context errors
  }
}
