/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { DocChunkInput, DocSite, SitePage } from '../types'
import type { NavEntry, NavPosition } from './siteNavigation'
import type { PageChange, PageInputs, SiteDocState } from './snapshot'

export interface SiteResource {
  stamp: string
  bytes?: Uint8Array
  basePath?: string
  imageExt?: string
  imageMime?: string
}
export type Resource = SiteResource

export interface SiteRenderRequest {
  url: string
  scopeOrigin: string
  scopePrefix?: string
  readySelector?: string
  expandSelector?: string
  settleMs?: number
}
export interface SiteRenderResult {
  html: string
  finalUrl: string
}
export type SiteRenderFn = (req: SiteRenderRequest) => Promise<SiteRenderResult>

export interface SiteSource {
  root: string
  /** The same origin and transport limits with a shorter path scope. HTTP only. */
  rebase?(pathname: string): SiteSource
  openEntry?(): Promise<{ source: SiteSource; resource: SiteResource }>
  followEntryRedirect?(href: string, fromHref?: string): Promise<{ source: SiteSource; resource: SiteResource }>
  readEntry?(): Promise<SiteResource>
  readFallbackEntry?(): Promise<SiteResource>
  readSitemap(childUrl?: string): Promise<SiteResource>
  externalImages: {
    resolve(src: string): string | null
    read(url: string, previous?: string): Promise<SiteResource>
  }
  originImages?: {
    resolve(page: string, src: string): string | null
    read(url: string, previous?: string): Promise<SiteResource>
  }
  resolve(page: string, href: string): { relative: string; fragment: string } | null
  exists(relative: string): Promise<boolean>
  probe?(relative: string): Promise<string | null>
  read(relative: string, previous?: string): Promise<SiteResource>
}

/** Platform primitives. Shared engine code uses only these and no Node built-ins. */
export interface SitePlatform {
  parseHtml(html: string): Document
  parseXml(xml: string): Document
  sha256Hex(data: string | Uint8Array): string
  randomUuid(): string
  decodeUtf8(bytes: Uint8Array): string
  encodeUtf8(text: string): Uint8Array
  decodeBase64(b64: string): Uint8Array
}

export interface LazyAssetEntry {
  stored: string
  remoteUrl: string
  kind: 'site' | 'origin' | 'external'
}

export interface SiteSnapshot {
  root: string
  profile: string
  scope: string | null
  title: string
  revision: number
  pages: SiteDocState[]
}

/** A pending staging area for one resync. Publishing is journaled so an interrupted commit is recoverable. */
export interface SiteStageHandle {
  writeAsset(stored: string, bytes: Uint8Array): Promise<void>
  writePage(id: string, hash: string, html: string, chunks: DocChunkInput[]): Promise<string>
  addPage(stagedName: string, destFilePath: string): void
  addAsset(stored: string, destFilePath: string): void
  commit(publish: () => Promise<void>, retireFiles: string[], checkCancel?: () => void): Promise<void>
  abort(): Promise<void>
}

type MaybePromise<T> = T | Promise<T>

/**
 * Persistence boundary for the DocSite engine. Desktop implements it over `LibraryDatabase`;
 * Android implements it over native `site-store:*` RPCs. Sync and async results are both allowed.
 */
export interface SiteStore {
  beginSite(
    root: string, title: string, profile: string, pages: { path: string; title: string }[],
    entries: NavEntry[], scope: string | null, pageId: ((siteId: string, path: string) => string) | undefined, lazyAssets: boolean,
  ): MaybePromise<string>
  listDocSites(siteId?: string): MaybePromise<DocSite[]>
  listSitePages(siteId: string): MaybePromise<SitePage[]>
  siteSnapshot(siteId: string): MaybePromise<SiteSnapshot>
  siteNavEntries(siteId: string): MaybePromise<NavEntry[]>
  isSiteLazyAssets(siteId: string): MaybePromise<boolean>
  hasAssetFile(assetDir: string, stored: string): Promise<boolean>
  writeDirectAsset(assetDir: string, stored: string, bytes: Uint8Array): Promise<void>
  publishInitialPage(
    siteId: string, docId: string, html: string, hash: string, chunks: DocChunkInput[], title: string,
    inputs: PageInputs, lazyEntries: LazyAssetEntry[], signal?: AbortSignal,
  ): Promise<void>
  discardPendingSitePage(siteId: string, docId: string): MaybePromise<void>
  setInitialNavigation(siteId: string, positions: NavPosition[], entries?: NavEntry[]): MaybePromise<void>
  registerSiteAssets(siteId: string, assets: LazyAssetEntry[]): MaybePromise<void>
  pruneSiteAssets(siteId: string, liveStored: ReadonlySet<string>): MaybePromise<void>
  deleteSite(siteId: string): MaybePromise<void>
  startStage(siteId: string): Promise<SiteStageHandle>
  publishSiteDelta(
    siteId: string, revision: number, title: string, changes: PageChange[], missing: string[],
    stage: SiteStageHandle, checkCancel: () => void, nav: NavPosition[], entries?: NavEntry[],
  ): MaybePromise<void>
  siteAssetRefs(siteId: string, page: SiteDocState): Promise<string[]>
}

export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** Keeps a leading BOM, so decoding matches Node byte-for-byte. */
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_INDEX = new Int16Array(128).fill(-1)
for (let i = 0; i < BASE64.length; i++) BASE64_INDEX[BASE64.charCodeAt(i)] = i
BASE64_INDEX['-'.charCodeAt(0)] = 62
BASE64_INDEX['_'.charCodeAt(0)] = 63

/** Lenient base64 decode (standard and URL-safe alphabets); skips whitespace, padding and invalid characters. */
export function decodeBase64(b64: string): Uint8Array {
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (let i = 0; i < b64.length; i++) {
    const code = b64.charCodeAt(i)
    const value = code < 128 ? BASE64_INDEX[code] : -1
    if (value < 0) continue
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

/** POSIX/URL path extension with `path.extname` semantics (leading dot files have none). */
export function pathExtname(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot)
}

export { sha256Hex } from './sha256'
