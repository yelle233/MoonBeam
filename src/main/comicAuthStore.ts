import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { safeStorage } from 'electron'
import type { ComicSourceAuthMeta } from '../shared/types'

type AuthStoreMap = Record<string, Record<string, string>>

const AUTH_FILE_NAME = 'comic-source-auth.json'
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function encryptSecret(plain: string): string {
  if (!plain) return ''
  if (safeStorage?.isEncryptionAvailable?.()) {
    return 'safe:' + safeStorage.encryptString(plain).toString('base64')
  }
  return 'b64:' + Buffer.from(plain, 'utf8').toString('base64')
}

function decryptSecret(encoded?: string): string {
  if (!encoded || typeof encoded !== 'string') return ''
  try {
    if (encoded.startsWith('safe:') || encoded.startsWith('dpapi:')) {
      const prefixLen = encoded.startsWith('safe:') ? 5 : 6
      const buf = Buffer.from(encoded.slice(prefixLen), 'base64')
      return safeStorage?.isEncryptionAvailable?.() ? safeStorage.decryptString(buf) : ''
    }
    if (encoded.startsWith('b64:')) {
      return Buffer.from(encoded.slice(4), 'base64').toString('utf8')
    }
    return ''
  } catch {
    return ''
  }
}

/**
 * Manages per-source comic authentication credentials in `<userData>/plugins/comic-source-auth.json`
 * with Electron `safeStorage` encryption (`safe:` / `b64:` fallback) and never exposes plaintext to renderer.
 */
export class ComicAuthStore {
  private readonly filePath: string

  constructor(private readonly pluginsDir: string) {
    this.filePath = path.join(path.resolve(pluginsDir), AUTH_FILE_NAME)
  }

  private readMap(): AuthStoreMap {
    if (!fs.existsSync(this.filePath)) return {}
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const out: AuthStoreMap = Object.create(null) as AuthStoreMap
      for (const [sourceId, entry] of Object.entries(raw as Record<string, unknown>)) {
        if (!sourceId || FORBIDDEN_KEYS.has(sourceId)) continue
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        const cleanEntry: Record<string, string> = {}
        for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
          if (!k || FORBIDDEN_KEYS.has(k) || typeof v !== 'string') continue
          cleanEntry[k] = v
        }
        if (Object.keys(cleanEntry).length > 0) {
          out[sourceId] = cleanEntry
        }
      }
      return out
    } catch {
      return {}
    }
  }

  private writeMap(map: AuthStoreMap): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch (err) {
      fs.rmSync(tmp, { force: true })
      throw err
    }
  }

  /** Returns only configured credential key names for `sourceId`; never returns plaintext values. */
  getAuthMeta(sourceId: string): ComicSourceAuthMeta {
    const cleanId = typeof sourceId === 'string' ? sourceId.trim() : ''
    if (!cleanId || FORBIDDEN_KEYS.has(cleanId)) {
      return { sourceId: cleanId, configuredKeys: [] }
    }
    const decrypted = this.getAuth(cleanId)
    return {
      sourceId: cleanId,
      configuredKeys: Object.keys(decrypted)
    }
  }

  /** Main-process-only accessor returning decrypted credentials for `sourceId`. */
  getAuth(sourceId: string): Record<string, string> {
    const cleanId = typeof sourceId === 'string' ? sourceId.trim() : ''
    if (!cleanId || FORBIDDEN_KEYS.has(cleanId)) return {}
    const map = this.readMap()
    const entry = map[cleanId]
    if (!entry) return {}
    const result: Record<string, string> = {}
    for (const [key, encoded] of Object.entries(entry)) {
      const plain = decryptSecret(encoded)
      if (plain) result[key] = plain
    }
    return result
  }

  /** Updates or deletes credential keys for `sourceId` (empty/whitespace values delete the key). */
  saveAuth(sourceId: string, values: Record<string, string>): ComicSourceAuthMeta {
    const cleanId = typeof sourceId === 'string' ? sourceId.trim() : ''
    if (!cleanId || FORBIDDEN_KEYS.has(cleanId)) {
      throw new Error('无效的漫画图源 ID')
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new Error('无效的认证参数对象')
    }

    const map = this.readMap()
    const nextEntry: Record<string, string> = { ...(map[cleanId] ?? {}) }

    for (const [rawKey, rawVal] of Object.entries(values)) {
      const key = typeof rawKey === 'string' ? rawKey.trim() : ''
      if (!key || FORBIDDEN_KEYS.has(key)) continue
      if (typeof rawVal !== 'string' || rawVal.trim() === '') {
        delete nextEntry[key]
      } else {
        nextEntry[key] = encryptSecret(rawVal)
      }
    }

    if (Object.keys(nextEntry).length === 0) {
      delete map[cleanId]
    } else {
      map[cleanId] = nextEntry
    }

    this.writeMap(map)
    return this.getAuthMeta(cleanId)
  }
}
