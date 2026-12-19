import { inferDefaultComicPrefs } from '../../../shared/comicLayout'
import type { ComicLayoutMode, ComicReadDirection, ComicViewPrefs } from '../../../shared/types'

const STORAGE_KEY = 'moonbeam:comic-prefs:v1'
const DEFAULT_STORAGE_KEY = 'moonbeam:comic-default-prefs:v1'

function loadMap(): Record<string, unknown> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function parseComicPrefs(entry: unknown): ComicViewPrefs | null {
  if (!entry || typeof entry !== 'object') return null
  const candidate = entry as Partial<ComicViewPrefs>
  if (
    (candidate.mode === 'strip' || candidate.mode === 'single' || candidate.mode === 'double') &&
    (candidate.direction === 'rtl' || candidate.direction === 'ltr') &&
    (candidate.fitMode === 'contain' || candidate.fitMode === 'width')
  ) {
    return {
      mode: candidate.mode,
      direction: candidate.direction,
      singleCover: typeof candidate.singleCover === 'boolean' ? candidate.singleCover : true,
      fitMode: candidate.fitMode
    }
  }
  return null
}

/** Reads and validates stored comic view preferences for a document, or returns null. */
export function getStoredComicPrefs(docId: string): ComicViewPrefs | null {
  const map = loadMap()
  if (!Object.prototype.hasOwnProperty.call(map, docId)) return null
  return parseComicPrefs(map[docId])
}

/** Returns the user's last chosen global default, or null when none is stored or it is corrupt. */
export function getDefaultComicPrefs(): ComicViewPrefs | null {
  try {
    const raw = globalThis.localStorage?.getItem(DEFAULT_STORAGE_KEY)
    if (!raw) return null
    return parseComicPrefs(JSON.parse(raw) as unknown)
  } catch {
    return null
  }
}

/** Persists the global default used by documents without their own preferences. */
export function saveDefaultComicPrefs(prefs: ComicViewPrefs): void {
  try {
    globalThis.localStorage?.setItem(DEFAULT_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Per-document stored prefs win, then the user's global default, then inferred
 * defaults overridden by the source's declared direction/mode.
 */
export function resolveComicPrefs(
  docId: string,
  sampleDimensions: Array<{ width?: number; height?: number }>,
  defaults?: { direction?: ComicReadDirection; mode?: ComicLayoutMode }
): ComicViewPrefs {
  const stored = getStoredComicPrefs(docId)
  if (stored) return stored
  const globalDefault = getDefaultComicPrefs()
  if (globalDefault) return globalDefault
  const inferred = inferDefaultComicPrefs(sampleDimensions)
  return {
    ...inferred,
    ...(defaults?.direction ? { direction: defaults.direction } : {}),
    ...(defaults?.mode ? { mode: defaults.mode } : {})
  }
}

/** Persists per-document comic view preferences to localStorage. */
export function saveComicPrefs(docId: string, prefs: ComicViewPrefs): void {
  try {
    const map = loadMap()
    map[docId] = prefs
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage quota errors
  }
}
