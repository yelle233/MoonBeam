import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { validateCustomComicSourceInput } from '../shared/comics/customSourceCompiler'
import type {
  ComicSourceImportResult,
  CustomComicSourceInput,
  CustomComicSourceRecord
} from '../shared/types'

const CUSTOM_SOURCES_FILE_NAME = 'comic-sources.json'

function isStoredSource(value: unknown): value is CustomComicSourceRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.name === 'string' &&
    (rec.kind === 'json' || rec.kind === 'js') &&
    typeof rec.enabled === 'boolean' &&
    Array.isArray(rec.urlPatterns) &&
    typeof rec.createdAt === 'number' &&
    typeof rec.updatedAt === 'number'
  )
}

function makeCustomSourceId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const shortHex = crypto.randomBytes(4).toString('hex')
  return slug ? `custom:${slug}-${shortHex}` : `custom:${shortHex}`
}

export class CustomComicSourceStore {
  private readonly filePath: string

  constructor(pluginsDir: string) {
    this.filePath = path.join(path.resolve(pluginsDir), CUSTOM_SOURCES_FILE_NAME)
  }

  private readAll(): CustomComicSourceRecord[] {
    if (!fs.existsSync(this.filePath)) return []
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      return Array.isArray(raw) ? raw.filter(isStoredSource) : []
    } catch {
      return []
    }
  }

  private writeAll(records: CustomComicSourceRecord[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(records, null, 2), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch (err) {
      fs.rmSync(tmp, { force: true })
      throw err
    }
  }

  list(): CustomComicSourceRecord[] {
    return this.readAll()
  }

  get(id: string): CustomComicSourceRecord | null {
    const cleanId = typeof id === 'string' ? id.trim() : ''
    if (!cleanId) return null
    return this.readAll().find((item) => item.id === cleanId) ?? null
  }

  save(input: CustomComicSourceInput): CustomComicSourceRecord {
    const valid = validateCustomComicSourceInput(input)
    const now = Date.now()
    const list = this.readAll()
    const existingIndex = valid.id ? list.findIndex((item) => item.id === valid.id) : -1
    if (existingIndex >= 0) {
      const prev = list[existingIndex]
      const updated: CustomComicSourceRecord = {
        ...valid,
        id: prev.id,
        enabled: input.enabled ?? prev.enabled,
        createdAt: prev.createdAt,
        updatedAt: now
      }
      list[existingIndex] = updated
      this.writeAll(list)
      return updated
    }
    const id = valid.id || makeCustomSourceId(valid.name)
    const created: CustomComicSourceRecord = {
      ...valid,
      id,
      enabled: valid.enabled ?? true,
      createdAt: now,
      updatedAt: now
    }
    this.writeAll([...list, created])
    return created
  }

  upsertMany(
    inputs: CustomComicSourceInput[],
    skipped: Array<{ id?: string; name?: string; reason: string }> = []
  ): ComicSourceImportResult {
    const list = this.readAll()
    const now = Date.now()
    const imported: CustomComicSourceRecord[] = []
    const updated: CustomComicSourceRecord[] = []

    for (const rawInput of inputs) {
      const valid = validateCustomComicSourceInput(rawInput)
      const existingIndex = valid.id ? list.findIndex((item) => item.id === valid.id) : -1
      if (existingIndex >= 0) {
        const prev = list[existingIndex]
        const next: CustomComicSourceRecord = {
          ...valid,
          id: prev.id,
          enabled: rawInput.enabled ?? prev.enabled,
          createdAt: prev.createdAt,
          updatedAt: now
        }
        list[existingIndex] = next
        updated.push(next)
      } else {
        const id = valid.id || makeCustomSourceId(valid.name)
        const created: CustomComicSourceRecord = {
          ...valid,
          id,
          enabled: valid.enabled ?? true,
          createdAt: now,
          updatedAt: now
        }
        list.push(created)
        imported.push(created)
      }
    }

    if (imported.length > 0 || updated.length > 0) {
      this.writeAll(list)
    }
    return { imported, updated, skipped }
  }

  toggle(id: string, enabled: boolean): CustomComicSourceRecord {
    const list = this.readAll()
    const index = list.findIndex((item) => item.id === id)
    if (index < 0) throw new Error('图源不存在或已删除')
    const updated: CustomComicSourceRecord = {
      ...list[index],
      enabled: Boolean(enabled),
      updatedAt: Date.now()
    }
    list[index] = updated
    this.writeAll(list)
    return updated
  }

  delete(id: string): boolean {
    const list = this.readAll()
    const next = list.filter((item) => item.id !== id)
    if (next.length === list.length) return false
    this.writeAll(next)
    return true
  }
}
