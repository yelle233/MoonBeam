import { inferDefaultComicPrefs } from '../../../shared/comicLayout'
import type { ComicViewPrefs } from '../../../shared/types'

const STORAGE_KEY = 'moonbeam:comic-prefs:v1'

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

/** Reads and validates stored comic view preferences for a document, or returns null. */
export function getStoredComicPrefs(docId: string): ComicViewPrefs | null {
  const map = loadMap()
  if (!Object.prototype.hasOwnProperty.call(map, docId)) return null
  const entry = map[docId]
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
      singleCover: Boolean(candidate.singleCover),
      fitMode: candidate.fitMode
    }
  }
  return null
}

/** Returns stored preferences for a document or infers defaults from sampled page dimensions. */
export function resolveComicPrefs(
  docId: string,
  sampleDimensions: Array<{ width?: number; height?: number }>
): ComicViewPrefs {
  return getStoredComicPrefs(docId) ?? inferDefaultComicPrefs(sampleDimensions)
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
