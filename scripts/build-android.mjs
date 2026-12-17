import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const rootDir = process.cwd()
const isWin = process.platform === 'win32'

function readAndroidSdkFromLocalProps() {
  const propsPath = path.join(rootDir, 'android', 'local.properties')
  if (!fs.existsSync(propsPath)) return null
  const match = /^sdk\.dir\s*=\s*(.+)$/m.exec(fs.readFileSync(propsPath, 'utf8'))
  return match ? match[1].trim().replace(/\\:/g, ':').replace(/\\\\/g, '\\') : null
}

function resolveAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    readAndroidSdkFromLocalProps(),
    path.join(os.homedir(), 'Android', 'Sdk'),
    path.join(os.homedir(), 'Library', 'Android', 'sdk'),
    '/usr/local/lib/android/sdk'
  ].filter(Boolean)
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir
  }
  throw new Error('Android SDK not found. Set ANDROID_HOME or configure android/local.properties.')
}

function needsBatchShell(bin) {
  return isWin && /\.(bat|cmd)$/i.test(bin)
}

function canExecute(bin, args = ['--version']) {
  try {
    execFileSync(bin, args, { stdio: 'ignore', shell: needsBatchShell(bin) })
    return true
  } catch {
    return false
  }
}

function resolveGradleCommand() {
  const wrapper = path.join(rootDir, 'android', isWin ? 'gradlew.bat' : 'gradlew')
  if (fs.existsSync(wrapper)) return wrapper
  if (canExecute(isWin ? 'gradle.bat' : 'gradle')) return isWin ? 'gradle.bat' : 'gradle'
  const homeAndroid = path.join(os.homedir(), 'Android')
  if (fs.existsSync(homeAndroid)) {
    const dirs = fs.readdirSync(homeAndroid).filter((d) => d.startsWith('gradle-')).sort().reverse()
    for (const dir of dirs) {
      const candidate = path.join(homeAndroid, dir, 'bin', isWin ? 'gradle.bat' : 'gradle')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  throw new Error('Gradle executable not found on PATH or ~/Android/gradle-*/bin.')
}

function syncBundledExamplePlugin() {
  const srcDir = path.join(rootDir, 'examples', 'reading-companion-plugin')
  const dstDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'assets', 'examples', 'reading-companion-plugin')
  if (!fs.existsSync(srcDir)) return
  fs.mkdirSync(dstDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isFile()) {
      fs.copyFileSync(path.join(srcDir, entry.name), path.join(dstDir, entry.name))
    }
  }
}

function main() {
  const { version } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  syncBundledExamplePlugin()

  const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js')
  execFileSync(process.execPath, [viteBin, 'build', '--config', 'vite.mobile.config.ts'], {
    cwd: rootDir,
    stdio: 'inherit'
  })

  const webIndex = path.join(rootDir, 'android', 'app', 'src', 'main', 'assets', 'www', 'index.html')
  if (!fs.existsSync(webIndex)) {
    throw new Error(`Mobile web bundle missing: ${webIndex}`)
  }

  const sdkDir = resolveAndroidSdk()
  const gradleBin = resolveGradleCommand()
  const gradleArgs = ['-p', 'android', ':app:assembleRelease', '--no-daemon']
  if (process.env.MOONBEAM_GRADLE_OFFLINE === '1') gradleArgs.push('--offline')

  execFileSync(gradleBin, gradleArgs, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: needsBatchShell(gradleBin),
    env: {
      ...process.env,
      ANDROID_HOME: sdkDir,
      ANDROID_SDK_ROOT: sdkDir
    }
  })

  const builtApk = path.join(rootDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
  const stat = fs.statSync(builtApk, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size === 0) {
    throw new Error(`Expected signed release APK was not produced: ${builtApk}`)
  }

  const distDir = path.join(rootDir, 'dist')
  fs.mkdirSync(distDir, { recursive: true })
  const outApk = path.join(distDir, `MoonBeam-${version}-android.apk`)
  fs.copyFileSync(builtApk, outApk)
  console.log(`Built Android APK: ${outApk} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`)
}

main()
