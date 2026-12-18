import { getOpdsLibraryAuthScopeId } from '../../shared/comics/opdsCatalog'
import { findSuwayomiServerByUrl, getSuwayomiServerAuthScopeId } from '../../shared/comics/suwayomiClient'
import type { ComicImportUrlOptions, SuwayomiAuthMode } from '../../shared/types'

const SUWAYOMI_STORAGE_KEY = 'moonbeam:suwayomi-servers:v1'
const OPDS_STORAGE_KEY = 'moonbeam:opds-libraries:v1'
const AUTH_MODES: SuwayomiAuthMode[] = ['none', 'basic', 'bearer', 'ui_login']

export interface StoredAndroidSuwayomiServer {
  id: string
  name: string
  serverUrl: string
  authMode: SuwayomiAuthMode
  defaultLangs?: string[]
  createdAt: number
  updatedAt: number
}

function readList(key: string): unknown[] {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function isStoredServer(value: unknown): value is StoredAndroidSuwayomiServer {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    typeof rec.name === 'string' &&
    typeof rec.serverUrl === 'string' &&
    AUTH_MODES.includes(rec.authMode as SuwayomiAuthMode)
  )
}

export function readAndroidSuwayomiServers(): StoredAndroidSuwayomiServer[] {
  return readList(SUWAYOMI_STORAGE_KEY).filter(isStoredServer)
}

export function writeAndroidSuwayomiServers(servers: StoredAndroidSuwayomiServer[]): void {
  globalThis.localStorage?.setItem(SUWAYOMI_STORAGE_KEY, JSON.stringify(servers))
}

function originOf(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).origin
  } catch {
    return undefined
  }
}

export function resolveAndroidUrlAuthBinding(
  normalizedUrl: string,
  options?: ComicImportUrlOptions
): { authScopeId?: string; opdsLibraryId?: string; suwayomiServerId?: string } {
  const explicitScope = options?.authScopeId?.trim() || undefined
  if (explicitScope) {
    const opdsLibraryId = options?.opdsLibraryId?.trim() || undefined
    const suwayomiServerId = options?.suwayomiServerId?.trim() || undefined
    return {
      authScopeId: explicitScope,
      ...(opdsLibraryId ? { opdsLibraryId } : {}),
      ...(suwayomiServerId ? { suwayomiServerId } : {})
    }
  }
  const server = findSuwayomiServerByUrl(readAndroidSuwayomiServers(), normalizedUrl)
  if (server) return { authScopeId: getSuwayomiServerAuthScopeId(server.id), suwayomiServerId: server.id }
  const origin = originOf(normalizedUrl)
  const library = readList(OPDS_STORAGE_KEY).find((item) => {
    const catalogUrl = (item as { catalogUrl?: unknown }).catalogUrl
    const id = (item as { id?: unknown }).id
    return typeof catalogUrl === 'string' && typeof id === 'string' && originOf(catalogUrl) === origin
  }) as { id: string } | undefined
  if (library) return { authScopeId: getOpdsLibraryAuthScopeId(library.id), opdsLibraryId: library.id }
  return {}
}
