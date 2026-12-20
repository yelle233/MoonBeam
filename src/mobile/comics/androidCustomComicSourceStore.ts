import { validateCustomComicSourceInput } from '../../shared/comics/customSourceCompiler'
import type {
  ComicSourceImportResult,
  CustomComicSourceInput,
  CustomComicSourceRecord
} from '../../shared/types'

const STORAGE_KEY = 'moonbeam:custom-comic-sources:v1'

function isStoredSource(value: unknown): value is CustomComicSourceRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.name === 'string' &&
    (rec.kind === 'json' || rec.kind === 'js') &&
    typeof rec.enabled === 'boolean' &&
    Array.isArray(rec.urlPatterns)
  )
}

function makeCustomSourceId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return slug ? `custom:${slug}-${suffix}` : `custom:${suffix}`
}

function readAll(): CustomComicSourceRecord[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter(isStoredSource) : []
  } catch {
    return []
  }
}

function writeAll(records: CustomComicSourceRecord[]): void {
  globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(records))
}

export function listAndroidCustomComicSources(): CustomComicSourceRecord[] {
  return readAll()
}

export function saveAndroidCustomComicSource(input: CustomComicSourceInput): CustomComicSourceRecord {
  const valid = validateCustomComicSourceInput(input)
  const now = Date.now()
  const list = readAll()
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
    writeAll(list)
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
  writeAll([...list, created])
  return created
}

export function upsertAndroidCustomComicSources(
  inputs: CustomComicSourceInput[],
  skipped: Array<{ id?: string; name?: string; reason: string }> = []
): ComicSourceImportResult {
  const list = readAll()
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
    writeAll(list)
  }
  return { imported, updated, skipped }
}

export function toggleAndroidCustomComicSource(sourceId: string, enabled: boolean): CustomComicSourceRecord {
  const list = readAll()
  const index = list.findIndex((item) => item.id === sourceId)
  if (index < 0) throw new Error('图源不存在或已删除')
  const updated: CustomComicSourceRecord = {
    ...list[index],
    enabled: Boolean(enabled),
    updatedAt: Date.now()
  }
  list[index] = updated
  writeAll(list)
  return updated
}

export function deleteAndroidCustomComicSource(sourceId: string): void {
  writeAll(readAll().filter((item) => item.id !== sourceId))
}
