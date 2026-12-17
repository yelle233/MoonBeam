import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeOpdsCatalogUrl } from '../shared/comics/opdsCatalog'

const LIBRARIES_FILE_NAME = 'opds-libraries.json'

export interface StoredOpdsLibrary {
  id: string
  name: string
  catalogUrl: string
  createdAt: number
  updatedAt: number
}

function isStoredLibrary(value: unknown): value is StoredOpdsLibrary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.name === 'string' &&
    typeof rec.catalogUrl === 'string' &&
    typeof rec.createdAt === 'number' &&
    typeof rec.updatedAt === 'number'
  )
}

export class OpdsLibraryStore {
  private readonly filePath: string

  constructor(pluginsDir: string) {
    this.filePath = path.join(path.resolve(pluginsDir), LIBRARIES_FILE_NAME)
  }

  private readAll(): StoredOpdsLibrary[] {
    if (!fs.existsSync(this.filePath)) return []
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      return Array.isArray(raw) ? raw.filter(isStoredLibrary) : []
    } catch {
      return []
    }
  }

  private writeAll(libraries: StoredOpdsLibrary[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(libraries, null, 2), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch (err) {
      fs.rmSync(tmp, { force: true })
      throw err
    }
  }

  list(): StoredOpdsLibrary[] {
    return this.readAll()
  }

  get(id: string): StoredOpdsLibrary | null {
    const cleanId = typeof id === 'string' ? id.trim() : ''
    if (!cleanId) return null
    return this.readAll().find((lib) => lib.id === cleanId) ?? null
  }

  save(input: { id?: string; name: string; catalogUrl: string }): StoredOpdsLibrary {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new Error('书库名称不能为空')
    const catalogUrl = normalizeOpdsCatalogUrl(input.catalogUrl)
    const now = Date.now()
    const libraries = this.readAll()
    const existingIndex = input.id ? libraries.findIndex((lib) => lib.id === input.id) : -1
    if (existingIndex >= 0) {
      const updated: StoredOpdsLibrary = {
        ...libraries[existingIndex],
        name,
        catalogUrl,
        updatedAt: now
      }
      libraries[existingIndex] = updated
      this.writeAll(libraries)
      return updated
    }
    const created: StoredOpdsLibrary = {
      id: crypto.randomUUID(),
      name,
      catalogUrl,
      createdAt: now,
      updatedAt: now
    }
    this.writeAll([...libraries, created])
    return created
  }

  delete(id: string): boolean {
    const libraries = this.readAll()
    const next = libraries.filter((lib) => lib.id !== id)
    if (next.length === libraries.length) return false
    this.writeAll(next)
    return true
  }
}
