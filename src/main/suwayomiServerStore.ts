import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SuwayomiAuthMode } from '../shared/types'
import { findSuwayomiServerByUrl, normalizeSuwayomiServerUrl } from '../shared/comics/suwayomiClient'

const SERVERS_FILE_NAME = 'suwayomi-servers.json'
const AUTH_MODES: SuwayomiAuthMode[] = ['none', 'basic', 'bearer', 'ui_login']

export interface StoredSuwayomiServer {
  id: string
  name: string
  serverUrl: string
  authMode: SuwayomiAuthMode
  defaultLangs?: string[]
  createdAt: number
  updatedAt: number
}

function isStoredServer(value: unknown): value is StoredSuwayomiServer {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.name === 'string' &&
    typeof rec.serverUrl === 'string' &&
    AUTH_MODES.includes(rec.authMode as SuwayomiAuthMode) &&
    typeof rec.createdAt === 'number' &&
    typeof rec.updatedAt === 'number'
  )
}

function cleanLangs(langs: string[] | undefined): string[] | undefined {
  const cleaned = (langs ?? []).map((lang) => lang.trim()).filter(Boolean)
  return cleaned.length > 0 ? cleaned : undefined
}

export class SuwayomiServerStore {
  private readonly filePath: string

  constructor(pluginsDir: string) {
    this.filePath = path.join(path.resolve(pluginsDir), SERVERS_FILE_NAME)
  }

  private readAll(): StoredSuwayomiServer[] {
    if (!fs.existsSync(this.filePath)) return []
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      return Array.isArray(raw) ? raw.filter(isStoredServer) : []
    } catch {
      return []
    }
  }

  private writeAll(servers: StoredSuwayomiServer[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(servers, null, 2), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch (err) {
      fs.rmSync(tmp, { force: true })
      throw err
    }
  }

  list(): StoredSuwayomiServer[] {
    return this.readAll()
  }

  get(id: string): StoredSuwayomiServer | null {
    const cleanId = typeof id === 'string' ? id.trim() : ''
    if (!cleanId) return null
    return this.readAll().find((srv) => srv.id === cleanId) ?? null
  }

  /** Returns the saved server whose base URL is the longest prefix of `rawUrl` (origin + base path). */
  findByUrl(rawUrl: string): StoredSuwayomiServer | null {
    return findSuwayomiServerByUrl(this.readAll(), rawUrl)
  }

  save(input: {
    id?: string
    name: string
    serverUrl: string
    authMode?: SuwayomiAuthMode
    defaultLangs?: string[]
  }): StoredSuwayomiServer {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new Error('Suwayomi 服务器名称不能为空')
    const serverUrl = normalizeSuwayomiServerUrl(input.serverUrl)
    const authMode = input.authMode ?? 'none'
    if (!AUTH_MODES.includes(authMode)) throw new Error('不支持的 Suwayomi 认证方式')
    const now = Date.now()
    const servers = this.readAll()
    const existingIndex = input.id ? servers.findIndex((srv) => srv.id === input.id) : -1
    const defaultLangs = cleanLangs(input.defaultLangs)
    if (existingIndex >= 0) {
      const updated: StoredSuwayomiServer = {
        ...servers[existingIndex],
        name,
        serverUrl,
        authMode,
        ...(defaultLangs ? { defaultLangs } : {}),
        updatedAt: now
      }
      if (!defaultLangs) delete updated.defaultLangs
      servers[existingIndex] = updated
      this.writeAll(servers)
      return updated
    }
    const created: StoredSuwayomiServer = {
      id: crypto.randomUUID(),
      name,
      serverUrl,
      authMode,
      ...(defaultLangs ? { defaultLangs } : {}),
      createdAt: now,
      updatedAt: now
    }
    this.writeAll([...servers, created])
    return created
  }

  delete(id: string): boolean {
    const servers = this.readAll()
    const next = servers.filter((srv) => srv.id !== id)
    if (next.length === servers.length) return false
    this.writeAll(next)
    return true
  }
}
