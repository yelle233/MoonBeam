import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AppSettings, AppSettingsUpdate } from '../shared/types'
import type { SettingsStore } from './settings'
import { runWindowsFileAssociationScript } from './windowsFileAssociations'

const LINUX_DESKTOP_ID = 'moonbeam.desktop'
const LINUX_MIME_TYPES = [
  'application/pdf',
  'text/markdown',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/epub+zip'
]

export type FileAssociationUndo = () => Promise<void>

const ADDED = 'Added Associations'
const REMOVED = 'Removed Associations'
const HEADER = /^\s*\[.*\]\s*$/

function groupRange(lines: string[], name: string): [number, number] | null {
  const start = lines.findIndex((line) => line.trim() === `[${name}]`)
  if (start < 0) return null
  let end = start + 1
  while (end < lines.length && !HEADER.test(lines[end])) end++
  return [start, end]
}

function editMime(lines: string[], group: string, mime: string, edit: (tokens: string[]) => string[]): boolean {
  let range = groupRange(lines, group)
  const idx = range
    ? lines.findIndex((line, i) => {
        const eq = line.indexOf('=')
        return i > range![0] && i < range![1] && eq > 0 && line.slice(0, eq).trim() === mime
      })
    : -1
  const current =
    idx >= 0
      ? lines[idx].slice(lines[idx].indexOf('=') + 1).split(';').map((t) => t.trim()).filter(Boolean)
      : []
  const next = edit(current)
  if (idx < 0 && next.length === 0) return false
  if (idx >= 0 && next.join(';') === current.join(';')) return false
  if (idx >= 0) {
    if (next.length) lines[idx] = `${mime}=${next.join(';')};`
    else lines.splice(idx, 1)
    return true
  }
  if (!range) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`[${group}]`)
    range = [lines.length - 1, lines.length]
  }
  lines.splice(range[1], 0, `${mime}=${next.join(';')};`)
  return true
}

// Removes a group only when it has no entries left; comments that belong to it are kept.
function dropEmptyGroup(lines: string[], group: string): void {
  const range = groupRange(lines, group)
  if (!range) return
  const body = lines.slice(range[0] + 1, range[1])
  if (body.some((line) => line.includes('='))) return
  const keep = body.filter((line) => /^\s*[#;]/.test(line))
  let start = range[0]
  if (start > 0 && lines[start - 1].trim() === '') start--
  lines.splice(start, range[1] - start, ...keep)
}

// Edits only the two MoonBeam-owned groups; other entries and [Default Applications] keep their order.
export function updateMimeApps(content: string, enabled: boolean): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const trailing = content.endsWith('\n')
  const lines = content === '' ? [] : content.split(/\r?\n/)
  if (trailing) lines.pop()
  let touched = false
  for (const mime of LINUX_MIME_TYPES) {
    if (enabled) {
      touched =
        editMime(lines, ADDED, mime, (t) => (t.includes(LINUX_DESKTOP_ID) ? t : [...t, LINUX_DESKTOP_ID])) || touched
      touched = editMime(lines, REMOVED, mime, (t) => t.filter((x) => x !== LINUX_DESKTOP_ID)) || touched
    } else {
      touched = editMime(lines, ADDED, mime, (t) => t.filter((x) => x !== LINUX_DESKTOP_ID)) || touched
    }
  }
  if (!touched) return content
  if (!enabled) dropEmptyGroup(lines, ADDED)
  return lines.length ? lines.join(eol) + (trailing || content === '' ? eol : '') : ''
}

function writeAtomic(configHome: string, file: string, content: string, mode: number): void {
  fs.mkdirSync(configHome, { recursive: true })
  const tmp = path.join(configHome, `.mimeapps.list.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`)
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode })
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

// Returns an undo that restores the exact prior file, but only if the file is still what this call wrote.
export function applyLinuxFileAssociations(
  enabled: boolean,
  configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
): () => void {
  const file = path.join(configHome, 'mimeapps.list')
  let stat: fs.Stats | null = null
  try {
    stat = fs.lstatSync(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (stat?.isSymbolicLink()) throw new Error('mimeapps.list 是符号链接，已拒绝修改')
  if (stat && !stat.isFile()) throw new Error('mimeapps.list 不是普通文件，已拒绝修改')
  if (!stat && !enabled) return () => undefined
  const prior = stat ? fs.readFileSync(file, 'utf8') : null
  const next = updateMimeApps(prior ?? '', enabled)
  if (next === (prior ?? '')) return () => undefined
  writeAtomic(configHome, file, next, stat ? stat.mode & 0o777 : 0o644)
  return () => {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    if (current !== next) throw new Error('mimeapps.list 已被其他程序修改，未自动撤销')
    if (prior === null) fs.rmSync(file, { force: true })
    else writeAtomic(configHome, file, prior, stat ? stat.mode & 0o777 : 0o644)
  }
}

export async function applyFileAssociations(enabled: boolean): Promise<FileAssociationUndo> {
  if (process.platform === 'win32') return runWindowsFileAssociationScript(enabled, process.execPath)
  if (process.platform === 'linux') {
    const undo = applyLinuxFileAssociations(enabled)
    return async () => undo()
  }
  throw new Error('仅安装版 Windows 和 Linux 支持文件关联')
}

// Applies the OS registration first; the preference is stored only after that succeeds, and the OS state is undone if storing fails.
export async function saveWithFileAssociations(
  store: Pick<SettingsStore, 'getPublicSettings' | 'saveSettings'>,
  patch: AppSettingsUpdate,
  apply: (enabled: boolean) => Promise<FileAssociationUndo> = applyFileAssociations
): Promise<AppSettings> {
  const wanted = patch.fileAssociationsEnabled
  if (typeof wanted !== 'boolean') return store.saveSettings(patch)
  const current = store.getPublicSettings()
  if (wanted === current.fileAssociationsEnabled) return store.saveSettings(patch)
  if (current.fileAssociationsSupported !== true) throw new Error('文件关联仅支持已安装的 Windows 和 Linux 版本')
  const undo = await apply(wanted)
  try {
    return store.saveSettings(patch)
  } catch (err) {
    try {
      await undo()
    } catch (undoErr) {
      throw new Error('保存失败，且无法撤销文件关联更改，请手动检查默认打开方式。', { cause: undoErr })
    }
    throw err
  }
}
