import type { SitePlatform } from '../../shared/sites/platform'
import { decodeBase64 } from '../../shared/sites/platform'
import { sha256Hex } from '../../shared/sites/sha256'

export { decodeBase64 }

const BASE64_CHUNK = 0x8000

/** Chunked so large buffers never pass more arguments than the call stack can hold. */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + BASE64_CHUNK)))
  }
  return btoa(binary)
}

function randomUuid(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Browser/WebView implementation of the shared SitePlatform; DOMParser replaces linkedom. */
export const webSitePlatform: SitePlatform = {
  parseHtml: (html) => new DOMParser().parseFromString(html, 'text/html'),
  parseXml: (xml) => new DOMParser().parseFromString(xml, 'text/xml'),
  sha256Hex,
  randomUuid,
  decodeUtf8: (bytes) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
  encodeUtf8: (text) => new TextEncoder().encode(text),
  decodeBase64,
}
