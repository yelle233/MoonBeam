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

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

/** Pure-JS SHA-256 (FIPS 180-4). Strings are hashed as UTF-8. */
export function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? encodeUtf8(data) : data
  const bitLength = bytes.length * 8
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000))
  view.setUint32(padded.length - 4, bitLength >>> 0)

  const H = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const W = new Uint32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15]
      const w2 = W[i - 2]
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)
      W[i] = W[i - 16] + s0 + W[i - 7] + s1
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7]
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    H[0] = H[0] + a
    H[1] = H[1] + b
    H[2] = H[2] + c
    H[3] = H[3] + d
    H[4] = H[4] + e
    H[5] = H[5] + f
    H[6] = H[6] + g
    H[7] = H[7] + h
  }
  return Array.from(H, (word) => word.toString(16).padStart(8, '0')).join('')
}
