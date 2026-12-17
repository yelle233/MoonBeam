import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { DataDirChangeMode, DataDirChangeResult, DataDirInspectResult } from '../shared/types'
import { writeConfiguredDataDirAt } from './dataDirConfig'

export const MOONBEAM_DATA_FILES = ['library.db', 'settings.json'] as const
export const MOONBEAM_WAL_FILES = ['library.db-wal', 'library.db-shm'] as const
export const MOONBEAM_DATA_DIRS = ['files', 'captures', 'exports', 'plugins'] as const
export const IGNORED_DIR_ENTRIES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'data-dir.json'])

const MOONBEAM_ARTIFACTS = [...MOONBEAM_DATA_FILES, ...MOONBEAM_WAL_FILES, ...MOONBEAM_DATA_DIRS, 'site-staging'] as const
const SPACE_MARGIN_BYTES = 32 * 1024 * 1024
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'

export interface DataDirInspectParams {
  currentDir: string
  defaultDir: string
  targetDir: string
  isEnvOverride?: boolean
  envVarName?: string
}

export interface DataDirMigrateParams extends DataDirInspectParams {
  mode: DataDirChangeMode
  cleanupOldData?: boolean
  backupExisting?: boolean
  beforeCloseDb?: () => Promise<void>
  closeDb: () => void
  reopenDb: () => void
  sourceDocCount?: number
}

interface TreeEntry {
  rel: string
  size: number
}

function comparisonKey(p: string): string {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(comparisonKey(parent), comparisonKey(child))
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

function closestExistingPath(target: string): string {
  let current = path.resolve(target)
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return current
}

function canonicalPath(target: string): string {
  const resolved = path.resolve(target)
  const existing = closestExistingPath(resolved)
  return path.join(fs.realpathSync(existing), path.relative(existing, resolved))
}

function availableBytesFor(target: string): number | undefined {
  if (typeof fs.statfsSync !== 'function') return undefined
  try {
    const stats = fs.statfsSync(closestExistingPath(target))
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return undefined
  }
}

function probeWritable(dir: string): void {
  const probe = path.join(dir, `.moonbeam-write-test-${crypto.randomUUID()}`)
  fs.writeFileSync(probe, 'ok')
  fs.unlinkSync(probe)
}

function walkTree(absDir: string, relPrefix: string, out: TreeEntry[]): void {
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const abs = path.join(absDir, entry.name)
    const rel = `${relPrefix}/${entry.name}`
    if (entry.isDirectory()) walkTree(abs, rel, out)
    else if (entry.isFile()) out.push({ rel, size: fs.statSync(abs).size })
  }
}

function listDataDirTree(root: string): TreeEntry[] {
  const out: TreeEntry[] = []
  for (const dirName of MOONBEAM_DATA_DIRS) {
    const abs = path.join(root, dirName)
    if (fs.existsSync(abs)) walkTree(abs, dirName, out)
  }
  const settings = path.join(root, 'settings.json')
  if (fs.existsSync(settings)) out.push({ rel: 'settings.json', size: fs.statSync(settings).size })
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

function estimateDataBytes(root: string): number {
  return ['library.db', ...MOONBEAM_WAL_FILES]
    .map((name) => path.join(root, name))
    .filter((abs) => fs.existsSync(abs))
    .reduce((sum, abs) => sum + fs.statSync(abs).size, 0) +
    listDataDirTree(root).reduce((sum, entry) => sum + entry.size, 0)
}

function readDbCheck(dbPath: string): { quickCheck: boolean; documentCount?: number } {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const quick = (db.prepare('PRAGMA quick_check').all() as Array<Record<string, unknown>>)
      .map((row) => String(Object.values(row)[0]))
    const count = (db.prepare('SELECT COUNT(*) AS c FROM documents').get() as { c: number }).c
    return { quickCheck: quick.length === 1 && quick[0] === 'ok', documentCount: Number(count) }
  } finally {
    db.close()
  }
}

export function inspectDataDirTarget(params: DataDirInspectParams): DataDirInspectResult {
  if (params.isEnvOverride) {
    return {
      ok: false,
      error: `当前正通过环境变量 ${params.envVarName || 'MOONBEAM_DATA_DIR'} 指定数据目录，请先取消该环境变量后再修改。`
    }
  }
  const rawTarget = params.targetDir?.trim() ?? ''
  if (!rawTarget || !path.isAbsolute(rawTarget)) {
    return { ok: false, error: '请选择一个有效的绝对路径作为数据目录。' }
  }

  const resolvedTarget = path.resolve(rawTarget)
  const canonicalTarget = canonicalPath(resolvedTarget)
  const canonicalCurrent = canonicalPath(params.currentDir)
  if (comparisonKey(canonicalTarget) === comparisonKey(canonicalCurrent)) {
    return { ok: false, error: '目标目录与当前数据目录相同，请选择其他位置。' }
  }
  if (isInside(canonicalTarget, canonicalCurrent) || isInside(canonicalCurrent, canonicalTarget)) {
    return { ok: false, error: '不能将数据目录迁移到当前目录的子目录或父目录中，请选择独立文件夹。' }
  }

  const targetExists = fs.existsSync(resolvedTarget)
  if (targetExists && !fs.statSync(resolvedTarget).isDirectory()) {
    return { ok: false, error: '目标路径不是文件夹。' }
  }

  try {
    probeWritable(targetExists ? resolvedTarget : closestExistingPath(resolvedTarget))
  } catch (error) {
    return { ok: false, error: `目标位置不可写入：${error instanceof Error ? error.message : String(error)}` }
  }

  const estimatedBytes = estimateDataBytes(params.currentDir)
  const availableBytes = availableBytesFor(resolvedTarget)
  const hasExistingLibrary =
    fs.existsSync(path.join(resolvedTarget, 'library.db')) || fs.existsSync(path.join(resolvedTarget, 'settings.json'))
  const isEmpty = !targetExists ||
    fs.readdirSync(resolvedTarget).filter((name) => !IGNORED_DIR_ENTRIES.has(name.toLowerCase())).length === 0

  if (!hasExistingLibrary && availableBytes !== undefined && availableBytes < estimatedBytes + SPACE_MARGIN_BYTES) {
    return {
      ok: false,
      targetDir: resolvedTarget,
      isEmpty,
      hasExistingLibrary,
      estimatedBytes,
      availableBytes,
      error: '目标磁盘剩余空间不足，无法容纳当前数据（需预留约 32 MB 余量）。'
    }
  }
  if (!isEmpty && !hasExistingLibrary) {
    return {
      ok: false,
      targetDir: resolvedTarget,
      isEmpty: false,
      hasExistingLibrary: false,
      estimatedBytes,
      availableBytes,
      error: '目标目录非空且不包含 MoonBeam 数据。请选择一个空文件夹（或新建独立子文件夹，如 MoonBeamData）。'
    }
  }

  return { ok: true, targetDir: resolvedTarget, isEmpty, hasExistingLibrary, estimatedBytes, availableBytes }
}

interface MigrationState {
  createdPaths: string[]
  movedBack: Array<{ from: string; to: string }>
  backupDir: string | null
  createdTargetRoot: boolean
  resolvedTarget: string
}

function copyTree(src: string, dst: string, state: MigrationState, counter: { files: number; bytes: number }): void {
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name)
    const to = path.join(dst, entry.name)
    if (entry.isDirectory()) {
      if (!fs.existsSync(to)) {
        fs.mkdirSync(to)
        state.createdPaths.push(to)
      }
      copyTree(from, to, state, counter)
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
      state.createdPaths.push(to)
      counter.files += 1
      counter.bytes += fs.statSync(to).size
    }
  }
}

function rollbackMigration(state: MigrationState): void {
  for (const created of [...state.createdPaths].reverse()) {
    try {
      fs.rmSync(created, { recursive: true, force: true })
    } catch {
      // best-effort rollback
    }
  }
  for (const { from, to } of [...state.movedBack].reverse()) {
    try {
      fs.renameSync(to, from)
    } catch {
      // best-effort rollback
    }
  }
  if (state.backupDir) {
    try {
      fs.rmdirSync(state.backupDir)
    } catch {
      // backup dir still holds items that could not be restored; keep it
    }
  }
  if (state.createdTargetRoot) {
    try {
      fs.rmSync(state.resolvedTarget, { recursive: true, force: true })
    } catch {
      // best-effort rollback
    }
  }
}

function removeOldArtifacts(currentDir: string): void {
  for (const name of MOONBEAM_ARTIFACTS) {
    try {
      fs.rmSync(path.join(currentDir, name), { recursive: true, force: true })
    } catch (error) {
      console.warn(`[MoonBeam] 清理旧数据目录项失败（已忽略）：${name}`, error)
    }
  }
}

export async function migrateOrSwitchDataDir(params: DataDirMigrateParams): Promise<DataDirChangeResult> {
  const inspect = inspectDataDirTarget(params)
  if (!inspect.ok || !inspect.targetDir) {
    return { ok: false, error: inspect.error ?? '目标目录不可用' }
  }
  const resolvedTarget = inspect.targetDir
  const defaultDir = path.resolve(params.defaultDir)

  if (params.mode === 'switch') {
    if (!inspect.hasExistingLibrary) {
      return { ok: false, error: '目标目录中没有 MoonBeam 数据，无法直接切换。请选择「迁移」模式。' }
    }
    const targetDb = path.join(resolvedTarget, 'library.db')
    if (fs.existsSync(targetDb)) {
      try {
        if (!readDbCheck(targetDb).quickCheck) {
          return { ok: false, error: '目标数据库完整性校验未通过，已取消切换。' }
        }
      } catch (error) {
        return { ok: false, error: `目标数据库无法打开，已取消切换：${error instanceof Error ? error.message : String(error)}` }
      }
    }
    let closeAttempted = false
    try {
      await params.beforeCloseDb?.()
      closeAttempted = true
      params.closeDb()
      writeConfiguredDataDirAt(resolvedTarget, defaultDir)
      return { ok: true, newDir: resolvedTarget }
    } catch (error) {
      if (closeAttempted) params.reopenDb()
      return { ok: false, error: `切换数据目录失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }

  if (!inspect.isEmpty && !params.backupExisting) {
    return {
      ok: false,
      error: '目标目录已存在 MoonBeam 数据，请选择「直接切换」或启用「备份目标目录旧数据后覆盖迁移」。'
    }
  }
  const requiredBytes = (inspect.estimatedBytes ?? 0) + SPACE_MARGIN_BYTES
  if (inspect.availableBytes !== undefined && inspect.availableBytes < requiredBytes) {
    return { ok: false, error: '目标磁盘剩余空间不足，无法完成迁移（需预留约 32 MB 余量）。' }
  }

  const state: MigrationState = {
    createdPaths: [],
    movedBack: [],
    backupDir: null,
    createdTargetRoot: !fs.existsSync(resolvedTarget),
    resolvedTarget
  }
  let closeAttempted = false
  try {
    await params.beforeCloseDb?.()
    closeAttempted = true
    params.closeDb()

    fs.mkdirSync(resolvedTarget, { recursive: true })

    if (!inspect.isEmpty && params.backupExisting) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      state.backupDir = path.join(resolvedTarget, `backup-${stamp}`)
      fs.mkdirSync(state.backupDir)
      for (const name of MOONBEAM_ARTIFACTS) {
        const from = path.join(resolvedTarget, name)
        if (!fs.existsSync(from)) continue
        const to = path.join(state.backupDir, name)
        fs.renameSync(from, to)
        state.movedBack.push({ from, to })
      }
    }

    const sourceManifest = listDataDirTree(params.currentDir)
    const counter = { files: 0, bytes: 0 }
    for (const name of ['library.db', 'library.db-wal', 'settings.json'] as const) {
      const from = path.join(params.currentDir, name)
      if (!fs.existsSync(from)) continue
      if (name === 'library.db-wal' && fs.statSync(from).size === 0) continue
      const to = path.join(resolvedTarget, name)
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
      state.createdPaths.push(to)
      counter.files += 1
      counter.bytes += fs.statSync(to).size
    }
    for (const dirName of MOONBEAM_DATA_DIRS) {
      const to = path.join(resolvedTarget, dirName)
      if (!fs.existsSync(to)) {
        fs.mkdirSync(to)
        state.createdPaths.push(to)
      }
      const from = path.join(params.currentDir, dirName)
      if (fs.existsSync(from)) copyTree(from, to, state, counter)
    }

    const sourceDb = path.join(params.currentDir, 'library.db')
    const targetDb = path.join(resolvedTarget, 'library.db')
    if (fs.existsSync(sourceDb) && fs.statSync(sourceDb).size > 0) {
      if (!fs.existsSync(targetDb) || fs.statSync(targetDb).size !== fs.statSync(sourceDb).size) {
        throw new Error('数据库副本大小与原文件不一致')
      }
      const check = readDbCheck(targetDb)
      if (!check.quickCheck) throw new Error('数据库副本完整性校验（quick_check）未通过')
      if (params.sourceDocCount !== undefined && check.documentCount !== params.sourceDocCount) {
        throw new Error(`文档数量校验不一致（原 ${params.sourceDocCount}，副本 ${check.documentCount}）`)
      }
    }

    const copiedManifest = listDataDirTree(resolvedTarget)
    if (JSON.stringify(copiedManifest) !== JSON.stringify(sourceManifest)) {
      throw new Error('文件清单校验不一致')
    }

    writeConfiguredDataDirAt(resolvedTarget, defaultDir)

    if (params.cleanupOldData === true) {
      removeOldArtifacts(params.currentDir)
    }
    return { ok: true, newDir: resolvedTarget, migratedFiles: counter.files, migratedBytes: counter.bytes }
  } catch (error) {
    rollbackMigration(state)
    if (closeAttempted) params.reopenDb()
    return {
      ok: false,
      error: `数据迁移失败，已回滚，原数据保持不变：${error instanceof Error ? error.message : String(error)}`
    }
  }
}
