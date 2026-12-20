import {
  getOpdsLibraryAuthScopeId,
  normalizeOpdsCatalogUrl,
  parseOpdsCatalogFeed,
  parseOpenSearchTemplate
} from '../../shared/comics/opdsCatalog'
import { ComicSourceError } from '../../shared/comics/types'
import type { OpdsCatalogFeed, OpdsLibraryInput, OpdsLibraryRecord } from '../../shared/types'
import type { NativeInvoke } from '../sites/androidSiteSource'
import {
  createAndroidComicContext,
  getAndroidComicSourceAuthMeta,
  saveAndroidComicSourceAuth
} from './androidComicService'

const LIBRARIES_STORAGE_KEY = 'moonbeam:opds-libraries:v1'
const THUMB_CACHE_LIMIT = 60
const thumbCache = new Map<string, string>()

interface StoredLibrary {
  id: string
  name: string
  catalogUrl: string
  createdAt: number
  updatedAt: number
}

function readLibraries(): StoredLibrary[] {
  try {
    const raw = globalThis.localStorage?.getItem(LIBRARIES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is StoredLibrary =>
        Boolean(item) &&
        typeof (item as StoredLibrary).id === 'string' &&
        typeof (item as StoredLibrary).name === 'string' &&
        typeof (item as StoredLibrary).catalogUrl === 'string'
    )
  } catch {
    return []
  }
}

function writeLibraries(libraries: StoredLibrary[]): void {
  globalThis.localStorage?.setItem(LIBRARIES_STORAGE_KEY, JSON.stringify(libraries))
}

function newLibraryId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function requireLibrary(libraryId: string): StoredLibrary {
  const lib = readLibraries().find((item) => item.id === libraryId)
  if (!lib) throw new Error('书库不存在或已删除')
  return lib
}

async function withConfiguredKeys(lib: StoredLibrary, invokeNative: NativeInvoke): Promise<OpdsLibraryRecord> {
  const meta = await getAndroidComicSourceAuthMeta(getOpdsLibraryAuthScopeId(lib.id), invokeNative).catch(() => null)
  return { ...lib, configuredAuthKeys: meta?.configuredKeys ?? [] }
}

export async function listAndroidOpdsLibraries(invokeNative: NativeInvoke): Promise<OpdsLibraryRecord[]> {
  return Promise.all(readLibraries().map((lib) => withConfiguredKeys(lib, invokeNative)))
}

export async function saveAndroidOpdsLibrary(input: OpdsLibraryInput, invokeNative: NativeInvoke): Promise<OpdsLibraryRecord> {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Error('书库名称不能为空')
  const catalogUrl = normalizeOpdsCatalogUrl(input.catalogUrl)
  const libraries = readLibraries()
  const now = Date.now()
  const existingIndex = input.id ? libraries.findIndex((item) => item.id === input.id) : -1
  let lib: StoredLibrary
  if (existingIndex >= 0) {
    lib = { ...libraries[existingIndex], name, catalogUrl, updatedAt: now }
    libraries[existingIndex] = lib
  } else {
    lib = { id: newLibraryId(), name, catalogUrl, createdAt: now, updatedAt: now }
    libraries.push(lib)
  }
  writeLibraries(libraries)
  if (input.auth && typeof input.auth === 'object') {
    await saveAndroidComicSourceAuth(getOpdsLibraryAuthScopeId(lib.id), input.auth, invokeNative)
  }
  clearThumbs(lib.id)
  return withConfiguredKeys(lib, invokeNative)
}

export async function deleteAndroidOpdsLibrary(libraryId: string, invokeNative: NativeInvoke): Promise<void> {
  const scopeId = getOpdsLibraryAuthScopeId(libraryId)
  const meta = await getAndroidComicSourceAuthMeta(scopeId, invokeNative).catch(() => null)
  const keys = meta?.configuredKeys ?? []
  if (keys.length > 0) {
    await saveAndroidComicSourceAuth(scopeId, Object.fromEntries(keys.map((key) => [key, ''])), invokeNative)
  }
  writeLibraries(readLibraries().filter((item) => item.id !== libraryId))
  clearThumbs(libraryId)
}

function parseXmlStrict(text: string, parseXml: (xml: string) => Document): Document {
  const doc = parseXml(text)
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new ComicSourceError('ERR_NOT_SUPPORTED', 'OPDS 响应不是有效的 XML')
  }
  return doc
}

export async function browseAndroidOpdsCatalog(
  libraryId: string,
  feedUrl: string | undefined,
  invokeNative: NativeInvoke
): Promise<OpdsCatalogFeed> {
  const lib = requireLibrary(libraryId)
  const target = normalizeOpdsCatalogUrl(feedUrl || lib.catalogUrl)
  const { ctx } = createAndroidComicContext({
    sourceUrl: lib.catalogUrl,
    invokeNative,
    authScopeId: getOpdsLibraryAuthScopeId(lib.id)
  })
  const res = await ctx.fetchText(target)
  const doc = parseXmlStrict(res.text, ctx.parseXml)
  const { feed, openSearchDescUrl } = parseOpdsCatalogFeed(doc, res.url || target)
  if (openSearchDescUrl && !feed.searchTemplate) {
    try {
      const osRes = await ctx.fetchText(openSearchDescUrl)
      feed.searchTemplate = parseOpenSearchTemplate(parseXmlStrict(osRes.text, ctx.parseXml), osRes.url || openSearchDescUrl)
    } catch {
      feed.searchTemplate = undefined
    }
  }
  return feed
}

function imageMimeOf(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i]
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif'
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45) return 'image/webp'
  if (at(0) === 0x42 && at(1) === 0x4d) return 'image/bmp'
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

function clearThumbs(libraryId: string): void {
  for (const key of Array.from(thumbCache.keys())) {
    if (key.startsWith(`${libraryId}\0`)) thumbCache.delete(key)
  }
}

export async function fetchAndroidOpdsThumbnail(
  libraryId: string,
  thumbnailUrl: string,
  invokeNative: NativeInvoke
): Promise<string | null> {
  const lib = readLibraries().find((item) => item.id === libraryId)
  if (!lib) return null
  let url: string
  try {
    url = normalizeOpdsCatalogUrl(thumbnailUrl)
  } catch {
    return null
  }
  const key = `${lib.id}\0${url}`
  const cached = thumbCache.get(key)
  if (cached) {
    thumbCache.delete(key)
    thumbCache.set(key, cached)
    return cached
  }
  try {
    const { ctx } = createAndroidComicContext({
      sourceUrl: lib.catalogUrl,
      invokeNative,
      authScopeId: getOpdsLibraryAuthScopeId(lib.id)
    })
    const res = await ctx.http.request({ url, method: 'GET', responseType: 'bytes' })
    if (res.status < 200 || res.status >= 300 || !res.bodyBytes || res.bodyBytes.length === 0) return null
    if (res.bodyBytes.length > 2 * 1024 * 1024) return null
    const mime = imageMimeOf(res.bodyBytes)
    if (!mime) return null
    const dataUrl = `data:${mime};base64,${bytesToBase64(res.bodyBytes)}`
    thumbCache.set(key, dataUrl)
    if (thumbCache.size > THUMB_CACHE_LIMIT) {
      const oldest = thumbCache.keys().next().value
      if (oldest !== undefined) thumbCache.delete(oldest)
    }
    return dataUrl
  } catch {
    return null
  }
}

