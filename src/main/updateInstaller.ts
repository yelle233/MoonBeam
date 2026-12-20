import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  ReleaseAssetInfo,
  UpdateDownloadState,
  UpdateInstallResult
} from '../shared/types'
import { RELEASES_URL } from '../shared/contributors'
import { systemFetch } from './netFetch'

const ALLOWED_EXTENSIONS = /\.(exe|msi|zip|dmg|deb|AppImage|apk)$/i
const SAFE_ASSET_NAME = /^[A-Za-z0-9._-]{1,160}$/

export function isAllowedUpdateDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const allowedPrefix = `${RELEASES_URL}/download/`
    return parsed.href.startsWith(allowedPrefix)
  } catch {
    return false
  }
}

export function sanitizeUpdateFileName(rawName: string): string | null {
  const trimmed = rawName.trim()
  if (!trimmed || trimmed.includes('..') || !SAFE_ASSET_NAME.test(trimmed)) return null
  if (!ALLOWED_EXTENSIONS.test(trimmed)) return null
  return trimmed
}

export async function computeStreamSha256(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export function resolveMacAppBundlePath(execPath: string): {
  targetApp: string
  isTranslocatedOrReadOnly: boolean
} {
  const normalized = path.posix.resolve(execPath.replace(/\\/g, '/'))
  if (
    normalized.startsWith('/Volumes/') ||
    normalized.includes('/AppTranslocation/')
  ) {
    return { targetApp: '/Applications/MoonBeam.app', isTranslocatedOrReadOnly: true }
  }
  let cursor = normalized
  for (let i = 0; i < 8; i++) {
    if (cursor.endsWith('.app')) {
      return { targetApp: cursor, isTranslocatedOrReadOnly: false }
    }
    const parent = path.posix.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return { targetApp: '/Applications/MoonBeam.app', isTranslocatedOrReadOnly: true }
}

export function buildLinuxDebInstallScript(): string {
  return [
    '#!/bin/sh',
    'set -eu',
    'DEB_PATH="$1"',
    'EXPECTED_SHA="${2:-}"',
    'if [ ! -f "$DEB_PATH" ]; then echo "Installer file missing" >&2; exit 2; fi',
    'if [ -n "$EXPECTED_SHA" ]; then',
    '  ACTUAL_SHA="$(sha256sum "$DEB_PATH" | awk \'{print $1}\')"',
    '  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then echo "SHA-256 verification failed" >&2; exit 3; fi',
    'fi',
    'chmod 644 "$DEB_PATH" || true',
    'TARGET_PKG="$(dpkg-deb -f "$DEB_PATH" Package)"',
    'TARGET_VER="$(dpkg-deb -f "$DEB_PATH" Version)"',
    'export DEBIAN_FRONTEND=noninteractive',
    'if ! dpkg -i --no-triggers "$DEB_PATH"; then',
    '  apt-get install -y --reinstall "$DEB_PATH" || true',
    'fi',
    'INSTALLED="$(dpkg-query -W -f=\'${Status}\\t${Version}\' "$TARGET_PKG" 2>/dev/null || true)"',
    'if [ "$INSTALLED" != "$(printf \'install ok installed\\t%s\' "$TARGET_VER")" ]; then',
    '  echo "Package verification failed: $INSTALLED (expected $TARGET_VER)" >&2',
    '  exit 1',
    'fi'
  ].join('\n') + '\n'
}

export function buildMacAtomicSwapScript(): string {
  return [
    '#!/bin/sh',
    'set -eu',
    'STAGED_APP="$1"',
    'TARGET_APP="$2"',
    'if [ ! -d "$STAGED_APP" ]; then echo "Staged app missing" >&2; exit 2; fi',
    'case "$TARGET_APP" in *.app) ;; *) echo "Invalid target app path" >&2; exit 2 ;; esac',
    'TARGET_DIR="$(dirname "$TARGET_APP")"',
    'mkdir -p "$TARGET_DIR"',
    'BACKUP_APP="${TARGET_APP}.moonbeam-old"',
    'rm -rf "$BACKUP_APP"',
    'xattr -dr com.apple.quarantine "$STAGED_APP" 2>/dev/null || true',
    'HAD_OLD=0',
    'if [ -e "$TARGET_APP" ]; then',
    '  mv "$TARGET_APP" "$BACKUP_APP"',
    '  HAD_OLD=1',
    'fi',
    'if ! mv "$STAGED_APP" "$TARGET_APP"; then',
    '  if [ "$HAD_OLD" -eq 1 ] && [ -e "$BACKUP_APP" ]; then mv "$BACKUP_APP" "$TARGET_APP" || true; fi',
    '  exit 1',
    'fi',
    'rm -rf "$BACKUP_APP"'
  ].join('\n') + '\n'
}

export function buildMacAdminOsascriptArgs(
  scriptPath: string,
  stagedApp: string,
  targetApp: string
): string[] {
  return [
    '-e',
    'on run argv',
    '-e',
    'do shell script "/bin/sh " & quoted form of (item 1 of argv) & " " & quoted form of (item 2 of argv) & " " & quoted form of (item 3 of argv) with administrator privileges',
    '-e',
    'end run',
    '--',
    scriptPath,
    stagedApp,
    targetApp
  ]
}

export function buildWindowsInstallScript(): string {
  return [
    'param(',
    '  [int]$ParentPid,',
    '  [string]$InstallerPath,',
    '  [string]$RelaunchExe',
    ')',
    '$ErrorActionPreference = "Stop"',
    '$LogPath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "install-win.log"',
    'function Write-Log([string]$msg) {',
    '  try { "[$(Get-Date -Format s)] $msg" | Out-File -FilePath $LogPath -Append -Encoding utf8 } catch {}',
    '}',
    'try {',
    '  Write-Log "start parent=$ParentPid installer=$InstallerPath"',
    '  for ($i = 0; $i -lt 40; $i++) {',
    '    if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '  $proc = Start-Process -FilePath $InstallerPath -ArgumentList "/S" -Wait -PassThru',
    '  Write-Log "silent install exit=$($proc.ExitCode)"',
    '  if ($proc.ExitCode -ne 0) {',
    '    Start-Process -FilePath $InstallerPath -Wait',
    '  }',
    '} catch {',
    '  Write-Log "install failed: $($_.Exception.Message)"',
    '}',
    'try {',
    '  if ($RelaunchExe -and (Test-Path -LiteralPath $RelaunchExe)) {',
    '    Start-Process -FilePath $RelaunchExe',
    '    Write-Log "relaunched"',
    '  }',
    '} catch {',
    '  Write-Log "relaunch failed: $($_.Exception.Message)"',
    '}'
  ].join('\r\n') + '\r\n'
}

export function buildPosixRelaunchScript(): string {
  return [
    '#!/bin/sh',
    'OLD_PID="$1"',
    'LAUNCH_MODE="$2"',
    'LAUNCH_TARGET="$3"',
    'i=0',
    'while [ "$i" -lt 40 ]; do',
    '  if ! kill -0 "$OLD_PID" 2>/dev/null; then break; fi',
    '  sleep 0.25',
    '  i=$((i + 1))',
    'done',
    'if [ "$LAUNCH_MODE" = "mac-open" ]; then',
    '  open -n "$LAUNCH_TARGET" >/dev/null 2>&1 || true',
    'else',
    '  nohup "$LAUNCH_TARGET" >/dev/null 2>&1 &',
    'fi'
  ].join('\n') + '\n'
}

interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface UpdateInstallerDeps {
  fetchImpl?: typeof fetch
  spawnImpl?: (cmd: string, args: string[], options?: SpawnOptions) => ChildProcess
  runCommandImpl?: (cmd: string, args: string[]) => Promise<ExecResult>
  platform?: string
  execPath?: string
  pid?: number
  updatesDir?: string
  allowDownloadUrl?: (url: string) => boolean
  prepareForQuit?: () => void
  openPath?: (filePath: string) => Promise<string>
  onStateChange?: (state: UpdateDownloadState) => void
}

function defaultRunCommand(
  spawnFn: (cmd: string, args: string[], options?: SpawnOptions) => ChildProcess,
  cmd: string,
  args: string[]
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawnFn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

const INITIAL_STATE: UpdateDownloadState = {
  phase: 'idle',
  downloadedBytes: 0,
  totalBytes: 0,
  bytesPerSecond: 0,
  percent: 0
}

export class DesktopUpdateInstaller {
  private readonly fetchImpl: typeof fetch
  private readonly spawnImpl: (cmd: string, args: string[], options?: SpawnOptions) => ChildProcess
  private readonly runCommandImpl: (cmd: string, args: string[]) => Promise<ExecResult>
  private readonly platform: string
  private readonly execPath: string
  private readonly pid: number
  private readonly updatesDir: string
  private readonly allowDownloadUrl: (url: string) => boolean
  private readonly prepareForQuit: () => void
  private readonly openPath?: (filePath: string) => Promise<string>
  private readonly onStateChange?: (state: UpdateDownloadState) => void

  private state: UpdateDownloadState = { ...INITIAL_STATE }
  private activeAsset: ReleaseAssetInfo | null = null
  private activeController: AbortController | null = null
  private activePartPath: string | null = null

  constructor(deps: UpdateInstallerDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? systemFetch
    this.spawnImpl =
      deps.spawnImpl ?? ((cmd, args, options) => spawn(cmd, args, options ?? {}))
    this.runCommandImpl =
      deps.runCommandImpl ?? ((cmd, args) => defaultRunCommand(this.spawnImpl, cmd, args))
    this.platform = deps.platform ?? process.platform
    this.execPath = deps.execPath ?? process.execPath
    this.pid = deps.pid ?? process.pid
    this.updatesDir = deps.updatesDir ?? path.join(os.tmpdir(), 'moonbeam-updates')
    this.allowDownloadUrl = deps.allowDownloadUrl ?? isAllowedUpdateDownloadUrl
    this.prepareForQuit = deps.prepareForQuit ?? (() => undefined)
    this.openPath = deps.openPath
    this.onStateChange = deps.onStateChange
  }

  getState(): UpdateDownloadState {
    return { ...this.state }
  }

  private emit(next: UpdateDownloadState): UpdateDownloadState {
    this.state = { ...next }
    this.onStateChange?.(this.getState())
    return this.getState()
  }

  cancelDownload(): void {
    if (this.activeController) {
      this.activeController.abort()
      this.activeController = null
    }
    if (this.activePartPath) {
      try {
        fs.rmSync(this.activePartPath, { force: true })
      } catch {
        // ignore cleanup errors
      }
      this.activePartPath = null
    }
    if (this.state.phase === 'downloading' || this.state.phase === 'verifying') {
      this.emit({ ...INITIAL_STATE })
    }
  }

  private ensureUpdatesDir(): void {
    fs.mkdirSync(this.updatesDir, { recursive: true, mode: 0o755 })
    if (this.platform !== 'win32') {
      try {
        fs.chmodSync(this.updatesDir, 0o755)
      } catch {
        // ignore permission error on restricted filesystems
      }
    }
  }

  async download(asset: ReleaseAssetInfo, version?: string): Promise<UpdateDownloadState> {
    if (this.state.phase === 'downloading' || this.state.phase === 'installing') {
      return this.getState()
    }
    const safeName = sanitizeUpdateFileName(asset?.name ?? '')
    if (!safeName || !this.allowDownloadUrl(asset?.url ?? '')) {
      return this.emit({
        phase: 'error',
        version,
        assetName: asset?.name,
        assetUrl: asset?.url,
        downloadedBytes: 0,
        totalBytes: asset?.size ?? 0,
        bytesPerSecond: 0,
        percent: 0,
        error: '下载地址无效，请手动下载',
        canRetry: false,
        needsManualInstall: true
      })
    }

    this.ensureUpdatesDir()
    const targetPath = path.join(this.updatesDir, safeName)
    const partPath = `${targetPath}.part`
    this.activeAsset = { ...asset, name: safeName }

    // Reuse an already-downloaded verified installer if present.
    if (fs.existsSync(targetPath)) {
      try {
        const stat = fs.statSync(targetPath)
        const sizeMatches = !asset.size || stat.size === asset.size
        if (stat.isFile() && stat.size > 0 && sizeMatches) {
          if (!asset.sha256) {
            return this.emit({
              phase: 'ready',
              version,
              assetName: safeName,
              assetUrl: asset.url,
              filePath: targetPath,
              downloadedBytes: stat.size,
              totalBytes: stat.size,
              bytesPerSecond: 0,
              percent: 100
            })
          }
          const existingSha = await computeStreamSha256(targetPath)
          if (existingSha.toLowerCase() === asset.sha256.toLowerCase()) {
            return this.emit({
              phase: 'ready',
              version,
              assetName: safeName,
              assetUrl: asset.url,
              filePath: targetPath,
              downloadedBytes: stat.size,
              totalBytes: stat.size,
              bytesPerSecond: 0,
              percent: 100
            })
          }
          fs.rmSync(targetPath, { force: true })
        }
      } catch {
        // fall through to fresh download
      }
    }

    const controller = new AbortController()
    this.activeController = controller
    this.activePartPath = partPath

    this.emit({
      phase: 'downloading',
      version,
      assetName: safeName,
      assetUrl: asset.url,
      downloadedBytes: 0,
      totalBytes: asset.size || 0,
      bytesPerSecond: 0,
      percent: 0
    })

    let writer: fs.WriteStream | null = null
    try {
      const resp = await this.fetchImpl(asset.url, {
        method: 'GET',
        signal: controller.signal
      })
      if (!resp.ok || !resp.body) {
        throw new Error(`下载请求失败 (HTTP ${resp.status})`)
      }

      const headerLen = Number(resp.headers.get('content-length') || '0')
      const totalBytes =
        Number.isFinite(headerLen) && headerLen > 0 ? headerLen : asset.size || 0

      fs.rmSync(partPath, { force: true })
      writer = fs.createWriteStream(partPath, { mode: 0o644 })
      const reader = resp.body.getReader()
      const hash = crypto.createHash('sha256')

      let downloadedBytes = 0
      let lastEmitAt = 0
      const startedAt = Date.now()

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue

        hash.update(value)
        if (!writer.write(value)) {
          await new Promise<void>((resolve, reject) => {
            writer!.once('drain', resolve)
            writer!.once('error', reject)
          })
        }

        downloadedBytes += value.byteLength
        const now = Date.now()
        if (now - lastEmitAt >= 120 || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
          lastEmitAt = now
          const elapsedSec = Math.max(0.1, (now - startedAt) / 1000)
          const bytesPerSecond = Math.round(downloadedBytes / elapsedSec)
          const percent =
            totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0
          this.emit({
            phase: 'downloading',
            version,
            assetName: safeName,
            assetUrl: asset.url,
            downloadedBytes,
            totalBytes,
            bytesPerSecond,
            percent
          })
        }
      }

      await new Promise<void>((resolve, reject) => {
        writer!.end((err?: Error | null) => (err ? reject(err) : resolve()))
      })
      writer = null

      this.emit({
        phase: 'verifying',
        version,
        assetName: safeName,
        assetUrl: asset.url,
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        bytesPerSecond: 0,
        percent: 100
      })

      if (asset.sha256) {
        const actualSha = hash.digest('hex').toLowerCase()
        if (actualSha !== asset.sha256.toLowerCase()) {
          fs.rmSync(partPath, { force: true })
          return this.emit({
            phase: 'error',
            version,
            assetName: safeName,
            assetUrl: asset.url,
            downloadedBytes,
            totalBytes: totalBytes || downloadedBytes,
            bytesPerSecond: 0,
            percent: 0,
            error: 'SHA-256 校验失败，请重试',
            canRetry: true
          })
        }
      }

      fs.rmSync(targetPath, { force: true })
      fs.renameSync(partPath, targetPath)
      if (this.platform !== 'win32') {
        try {
          fs.chmodSync(targetPath, 0o644)
        } catch {
          // ignore
        }
      }

      this.activePartPath = null
      this.activeController = null

      return this.emit({
        phase: 'ready',
        version,
        assetName: safeName,
        assetUrl: asset.url,
        filePath: targetPath,
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        bytesPerSecond: 0,
        percent: 100
      })
    } catch (err) {
      if (writer) {
        try {
          writer.destroy()
        } catch {
          // ignore
        }
      }
      try {
        fs.rmSync(partPath, { force: true })
      } catch {
        // ignore
      }
      this.activePartPath = null
      const wasAborted = controller.signal.aborted
      this.activeController = null
      if (wasAborted) {
        return this.emit({ ...INITIAL_STATE })
      }
      return this.emit({
        phase: 'error',
        version,
        assetName: safeName,
        assetUrl: asset.url,
        downloadedBytes: this.state.downloadedBytes,
        totalBytes: this.state.totalBytes,
        bytesPerSecond: 0,
        percent: 0,
        error: `下载失败：${err instanceof Error ? err.message : String(err)}`,
        canRetry: true
      })
    }
  }

  private spawnDetached(cmd: string, args: string[]): void {
    const child = this.spawnImpl(cmd, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref?.()
  }

  private writeScript(name: string, content: string, mode = 0o755): string {
    this.ensureUpdatesDir()
    const scriptPath = path.join(this.updatesDir, name)
    fs.writeFileSync(scriptPath, content, { encoding: 'utf8', mode })
    if (this.platform !== 'win32') {
      try {
        fs.chmodSync(scriptPath, mode)
      } catch {
        // ignore
      }
    }
    return scriptPath
  }

  async install(): Promise<UpdateInstallResult> {
    if (this.state.phase !== 'ready' || !this.state.filePath || !fs.existsSync(this.state.filePath)) {
      return { ok: false, message: '尚未准备好已校验的更新安装包，请先下载。' }
    }

    const filePath = this.state.filePath
    const expectedSha = this.activeAsset?.sha256 ?? ''
    const prevReady = { ...this.state }

    this.emit({ ...this.state, phase: 'installing', error: undefined })

    try {
      if (this.platform === 'win32') {
        const psPath = this.writeScript('install-win.ps1', buildWindowsInstallScript(), 0o700)
        // A detached powershell.exe has no console on Windows and exits without running the script,
        // so launch it through cmd's `start`, which gives it its own hidden console.
        this.spawnDetached('cmd.exe', [
          '/d',
          '/c',
          'start',
          '',
          '/min',
          'powershell.exe',
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          psPath,
          '-ParentPid',
          String(this.pid),
          '-InstallerPath',
          filePath,
          '-RelaunchExe',
          this.execPath
        ])
        this.prepareForQuit()
        return { ok: true, message: '正在安装并重启' }
      }

      if (this.platform === 'linux') {
        if (/\.deb$/i.test(filePath)) {
          const installScript = this.writeScript('install-linux.sh', buildLinuxDebInstallScript(), 0o755)
          const args = expectedSha ? ['/bin/sh', installScript, filePath, expectedSha] : ['/bin/sh', installScript, filePath]
          let res: ExecResult
          try {
            res = await this.runCommandImpl('pkexec', args)
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code
            this.emit({
              ...prevReady,
              phase: 'error',
              error:
                code === 'ENOENT'
                  ? '缺少 pkexec，请手动安装 .deb'
                  : `提权失败：${err instanceof Error ? err.message : String(err)}`,
              canRetry: false,
              needsManualInstall: true
            })
            if (this.openPath) void this.openPath(path.dirname(filePath))
            return { ok: false, needsManualInstall: true, message: this.state.error }
          }

          if (res.code === 126 || /dismissed|canceled|cancelled/i.test(res.stderr)) {
            this.emit(prevReady)
            return { ok: false, canceled: true, message: '已取消授权' }
          }
          if (res.code !== 0) {
            const detail = res.stderr.trim().split('\n').slice(-1)[0] ?? ''
            this.emit({
              ...prevReady,
              phase: 'error',
              error: `安装失败 (${res.code})${detail ? `：${detail}` : ''}`,
              canRetry: true,
              needsManualInstall: true
            })
            return { ok: false, needsManualInstall: true, message: this.state.error }
          }

          // Installation succeeded via pkexec; relaunch as normal unprivileged user after old PID exits.
          const relaunchScript = this.writeScript('relaunch-posix.sh', buildPosixRelaunchScript(), 0o755)
          const launchBin = fs.existsSync('/usr/bin/moonbeam') ? '/usr/bin/moonbeam' : this.execPath
          this.spawnDetached('/bin/sh', [relaunchScript, String(this.pid), 'exec', launchBin])
          this.prepareForQuit()
          return { ok: true, message: '正在重启' }
        }

        if (this.openPath) await this.openPath(filePath)
        this.emit(prevReady)
        return { ok: true, needsManualInstall: true, message: '已打开安装包' }
      }

      if (this.platform === 'darwin') {
        if (/\.dmg$/i.test(filePath)) {
          if (this.openPath) await this.openPath(filePath)
          this.emit(prevReady)
          return {
            ok: true,
            needsManualInstall: true,
            message: '已打开 DMG，请拖入「应用程序」'
          }
        }

        // .zip automated flow: ditto extract -> codesign verify -> atomic swap (passwordless or osascript admin) -> relaunch.
        const stageDir = fs.mkdtempSync(path.join(this.updatesDir, 'mac-stage-'))
        try {
          const extractRes = await this.runCommandImpl('ditto', ['-x', '-k', filePath, stageDir])
          if (extractRes.code !== 0) {
            throw new Error(`解压失败：${extractRes.stderr.trim() || `exit ${extractRes.code}`}`)
          }
          const entries = fs.readdirSync(stageDir)
          const appName = entries.find((entry) => entry.endsWith('.app'))
          if (!appName) {
            throw new Error('压缩包内未找到 MoonBeam.app')
          }
          const stagedApp = path.join(stageDir, appName)

          const verifyRes = await this.runCommandImpl('codesign', ['--verify', '--deep', '--strict', stagedApp])
          if (verifyRes.code !== 0) {
            throw new Error(`签名校验失败：${verifyRes.stderr.trim() || `exit ${verifyRes.code}`}`)
          }

          const { targetApp } = resolveMacAppBundlePath(this.execPath)
          const swapScript = this.writeScript('swap-mac.sh', buildMacAtomicSwapScript(), 0o755)

          let needsAdmin = false
          try {
            fs.accessSync(path.dirname(targetApp), fs.constants.W_OK)
            if (fs.existsSync(targetApp)) fs.accessSync(targetApp, fs.constants.W_OK)
          } catch {
            needsAdmin = true
          }

          const swapRes = needsAdmin
            ? await this.runCommandImpl('osascript', buildMacAdminOsascriptArgs(swapScript, stagedApp, targetApp))
            : await this.runCommandImpl('/bin/sh', [swapScript, stagedApp, targetApp])

          if (swapRes.code !== 0) {
            if (needsAdmin && /\(-128\)|User canceled/i.test(swapRes.stderr)) {
              this.emit(prevReady)
              return { ok: false, canceled: true, message: '已取消授权' }
            }
            throw new Error(`替换失败：${swapRes.stderr.trim() || `exit ${swapRes.code}`}`)
          }

          const relaunchScript = this.writeScript('relaunch-posix.sh', buildPosixRelaunchScript(), 0o755)
          this.spawnDetached('/bin/sh', [relaunchScript, String(this.pid), 'mac-open', targetApp])
          this.prepareForQuit()
          return { ok: true, message: '正在重启' }
        } finally {
          try {
            fs.rmSync(stageDir, { recursive: true, force: true })
          } catch {
            // ignore
          }
        }
      }

      this.emit(prevReady)
      return { ok: false, needsManualInstall: true, message: '请手动下载安装' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.emit({
        ...prevReady,
        phase: 'error',
        error: msg,
        canRetry: true,
        needsManualInstall: true
      })
      return { ok: false, needsManualInstall: true, message: msg }
    }
  }
}
