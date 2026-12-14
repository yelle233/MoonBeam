import fs from 'node:fs'
import path from 'node:path'

export const DATA_DIR_BOOTSTRAP_FILENAME = 'data-dir.json'

export function pathsEqual(a: string, b: string): boolean {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

export function getBootstrapConfigFile(defaultDir: string): string {
  return path.join(defaultDir, DATA_DIR_BOOTSTRAP_FILENAME)
}

export function readConfiguredDataDirAt(defaultDir: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(getBootstrapConfigFile(defaultDir), 'utf8')) as { dataDir?: unknown }
    if (typeof parsed.dataDir !== 'string') return null
    const trimmed = parsed.dataDir.trim()
    if (!trimmed || !path.isAbsolute(trimmed)) return null
    return path.resolve(trimmed)
  } catch {
    return null
  }
}

export function writeConfiguredDataDirAt(nextDir: string | null, defaultDir: string): void {
  const configPath = getBootstrapConfigFile(defaultDir)
  if (!nextDir || pathsEqual(nextDir, defaultDir)) {
    fs.rmSync(configPath, { force: true })
    return
  }
  fs.mkdirSync(defaultDir, { recursive: true })
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tempPath, JSON.stringify({ dataDir: path.resolve(nextDir) }, null, 2), 'utf8')
  fs.renameSync(tempPath, configPath)
}
