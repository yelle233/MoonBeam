import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

export interface AppPaths {
  rootDir: string
  filesDir: string
  capturesDir: string
  exportsDir: string
  pluginsDir: string
  dbPath: string
  settingsPath: string
}

let cachedPaths: AppPaths | null = null

export function getAppPaths(): AppPaths {
  if (cachedPaths) return cachedPaths

  const override = process.env.MOONBEAM_DATA_DIR || process.env.BANDU_DATA_DIR
  const rootDir = override ? path.resolve(override) : path.join(app.getPath('appData'), 'MoonBeam')
  const filesDir = path.join(rootDir, 'files')
  const capturesDir = path.join(rootDir, 'captures')
  const exportsDir = path.join(rootDir, 'exports')
  const pluginsDir = path.join(rootDir, 'plugins')

  fs.mkdirSync(rootDir, { recursive: true })
  fs.mkdirSync(filesDir, { recursive: true })
  fs.mkdirSync(capturesDir, { recursive: true })
  fs.mkdirSync(exportsDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })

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
