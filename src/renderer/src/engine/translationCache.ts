const STORAGE_KEY = 'moonbeam:translation-cache:v1'
const MAX_CACHE_ENTRIES = 200
const MAX_TEXT_LENGTH = 8000

interface CachedTranslationEntry {
  text: string
  updatedAt: number
}

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

let memoryCache: Map<string, CachedTranslationEntry> | null = null

function getStorage(): StorageLike | null {
  try {
    const g = globalThis as unknown as { localStorage?: StorageLike }
    return g?.localStorage ?? null
  } catch {
    return null
  }
}

function normalizeText(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function hashFnv1a(input: string): string {
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function loadCache(): Map<string, CachedTranslationEntry> {
  if (memoryCache) return memoryCache
  const cache = new Map<string, CachedTranslationEntry>()
  const storage = getStorage()
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (
              Array.isArray(item) &&
              typeof item[0] === 'string' &&
              item[1] &&
              typeof item[1] === 'object' &&
              typeof (item[1] as CachedTranslationEntry).text === 'string'
            ) {
              const entry = item[1] as CachedTranslationEntry
              cache.set(item[0], {
                text: entry.text,
                updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
              })
            }
          }
        }
      }
    } catch {
      // Ignore corrupt cache entries and start fresh
    }
  }
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  memoryCache = cache
  return cache
}

function persistCache(cache: Map<string, CachedTranslationEntry>): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(Array.from(cache.entries())))
  } catch {
    // Ignore storage quota / restricted environment failures
  }
}

export function buildTranslationCacheKey(params: {
  docId: string
  quote: string
  surrounding?: string
  customPrompt?: string
}): string {
  const docId = params.docId.trim()
  const quote = normalizeText(params.quote)
  const surrounding = normalizeText(params.surrounding)
  const customPrompt = normalizeText(params.customPrompt)
  return `${docId}:${hashFnv1a(`${quote}\u0000${surrounding}\u0000${customPrompt}`)}`
}

export function getCachedTranslation(key: string): string | null {
  if (!key) return null
  const cache = loadCache()
  const entry = cache.get(key)
  if (!entry) return null
  // Refresh LRU recency by moving to end
  cache.delete(key)
  cache.set(key, { text: entry.text, updatedAt: Date.now() })
  persistCache(cache)
  return entry.text
}

export function setCachedTranslation(key: string, text: string): void {
  if (!key) return
  const normalized = text.trim()
  if (!normalized || normalized.length > MAX_TEXT_LENGTH) return
  const cache = loadCache()
  if (cache.has(key)) {
    cache.delete(key)
  }
  cache.set(key, { text: normalized, updatedAt: Date.now() })
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  persistCache(cache)
}

export function clearTranslationCache(): void {
  memoryCache = new Map()
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(STORAGE_KEY)
  } catch {
    // Ignore storage failures
  }
}
