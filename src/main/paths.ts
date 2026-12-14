import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { DataDirInfo } from '../shared/types'
import {
  DATA_DIR_BOOTSTRAP_FILENAME,
  getBootstrapConfigFile,
  pathsEqual,
  readConfiguredDataDirAt,
  writeConfiguredDataDirAt
} from './dataDirConfig'

export { DATA_DIR_BOOTSTRAP_FILENAME }

export interface AppPaths {
  rootDir: string
  filesDir: string
  capturesDir: string
  exportsDir: string
  pluginsDir: string
  dbPath: string
  settingsPath: string
}

export interface ResolvedDataDir {
  rootDir: string
  defaultDir: string
  isCustom: boolean
  isEnvOverride: boolean
  envVarName?: string
}

let cachedPaths: AppPaths | null = null

export function getDefaultDataDir(appDataOverride?: string): string {
  return path.join(appDataOverride ?? app.getPath('appData'), 'MoonBeam')
}

export function getBootstrapConfigPath(defaultDir?: string): string {
  return getBootstrapConfigFile(defaultDir ?? getDefaultDataDir())
}

export function readConfiguredDataDir(defaultDir?: string): string | null {
  return readConfiguredDataDirAt(defaultDir ?? getDefaultDataDir())
}

export function writeConfiguredDataDir(nextDir: string | null, defaultDir?: string): void {
  writeConfiguredDataDirAt(nextDir, defaultDir ?? getDefaultDataDir())
}

export function resolveDataDir(defaultDirOverride?: string): ResolvedDataDir {
  const defaultDir = path.resolve(defaultDirOverride ?? getDefaultDataDir())
  for (const envVarName of ['MOONBEAM_DATA_DIR', 'BANDU_DATA_DIR'] as const) {
    const value = process.env[envVarName]
    if (value) {
      const rootDir = path.resolve(value)
      return { rootDir, defaultDir, isCustom: !pathsEqual(rootDir, defaultDir), isEnvOverride: true, envVarName }
    }
  }
  const configured = readConfiguredDataDirAt(defaultDir)
  if (configured && !pathsEqual(configured, defaultDir)) {
    return { rootDir: configured, defaultDir, isCustom: true, isEnvOverride: false }
  }
  return { rootDir: defaultDir, defaultDir, isCustom: false, isEnvOverride: false }
}

export function getDataDirInfo(): DataDirInfo {
  const resolved = resolveDataDir()
  const currentDir = cachedPaths?.rootDir ?? resolved.rootDir
  return {
    currentDir,
    defaultDir: resolved.defaultDir,
    isCustom: !pathsEqual(currentDir, resolved.defaultDir),
    isEnvOverride: resolved.isEnvOverride,
    envVarName: resolved.envVarName
  }
}

function ensureRootDirs(rootDir: string): void {
  fs.mkdirSync(rootDir, { recursive: true })
  for (const dirName of ['files', 'captures', 'exports', 'plugins']) {
    fs.mkdirSync(path.join(rootDir, dirName), { recursive: true })
  }
}

export function getAppPaths(): AppPaths {
  if (cachedPaths) return cachedPaths

  const resolved = resolveDataDir()
  let rootDir = resolved.rootDir
  try {
    ensureRootDirs(rootDir)
  } catch (error) {
    if (!resolved.isCustom || resolved.isEnvOverride) throw error
    console.error(`[MoonBeam] 无法访问自定义数据目录 ${rootDir}，本次启动暂用默认位置：`, error)
    rootDir = resolved.defaultDir
    ensureRootDirs(rootDir)
  }

  const filesDir = path.join(rootDir, 'files')
  const capturesDir = path.join(rootDir, 'captures')
  const exportsDir = path.join(rootDir, 'exports')
  const pluginsDir = path.join(rootDir, 'plugins')

  cachedPaths = {
    rootDir,
    filesDir,
    capturesDir,
    exportsDir,
    pluginsDir,
    dbPath: path.join(rootDir, 'library.db'),
    settingsPath: path.join(rootDir, 'settings.json')
  }
  return cachedPaths
}

export function resetCachedPathsForTest(): void {
  cachedPaths = null
}
