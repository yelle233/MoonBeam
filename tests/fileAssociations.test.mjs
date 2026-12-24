import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { createRequire } from 'node:module'
import { parseHTML } from 'linkedom'
import yaml from 'js-yaml'
import { act, createElement as h } from 'react'
import { createTestServer } from './testHelpers.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const INCLUDE = path.join(REPO_ROOT, 'build/file-associations.nsh')
const require = createRequire(import.meta.url)
const DESKTOP_ID = 'moonbeam.desktop'
const MIME_TYPES = [
  'application/pdf',
  'text/markdown',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/epub+zip'
]
const ELECTRON_STUB = {
  name: 'test-electron-stub',
  enforce: 'pre',
  resolveId: (id) => (id === 'electron' ? '\0test-electron' : null),
  load: (id) =>
    id === '\0test-electron'
      ? 'export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => Buffer.from(b).toString() }; export const app = { getPath: () => "" }'
      : null
}

const GLOBAL_KEYS = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'Text', 'DocumentFragment', 'IS_REACT_ACT_ENVIRONMENT']
let vite
let savedGlobals
let createRoot
before(async () => {
  const { window, document } = parseHTML('<!doctype html><html><head></head><body></body></html>')
  savedGlobals = Object.fromEntries(GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, {
    window,
    document,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Text: window.Text,
    DocumentFragment: window.DocumentFragment,
    IS_REACT_ACT_ENVIRONMENT: true
  })
  if (!('oninput' in document)) Object.defineProperty(document, 'oninput', { configurable: true, writable: true, value: null })
  ;({ createRoot } = await import('react-dom/client'))
  vite = await createTestServer({ esbuild: { jsx: 'automatic' }, plugins: [ELECTRON_STUB], ssr: { noExternal: ['electron'] } })
})
after(async () => {
  await vite?.close()
  for (const key of GLOBAL_KEYS) {
    if (savedGlobals[key]) Object.defineProperty(globalThis, key, savedGlobals[key])
    else delete globalThis[key]
  }
})

test('file associations: macOS keeps the five declarations; Linux and NSIS stay opt-in', () => {
  const conf = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8'))
  assert.deepEqual(
    conf.mac.fileAssociations.map((a) => [a.ext, a.role]),
    [['pdf', 'Viewer'], ['md', 'Viewer'], ['docx', 'Viewer'], ['epub', 'Viewer'], ['txt', 'Viewer']]
  )
  assert.equal(conf.fileAssociations, undefined)
  assert.equal(conf.linux.mimeTypes, undefined)
  assert.equal(conf.nsis.include, 'build/file-associations.nsh')
  assert.ok(fs.existsSync(INCLUDE), 'NSIS include must exist')
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.match(pkg.scripts.test, /tests\/fileAssociations\.test\.mjs/)
})

test('file associations: Windows installer and uninstaller scripts emit no APP_ASSOCIATE registrations', async () => {
  const conf = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8'))
  require('app-builder-lib')
  const { NsisTarget } = require(path.join(REPO_ROOT, 'node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js'))
  const { CancellationToken } = require('builder-util-runtime')
  const associations = [...(conf.fileAssociations ?? []), ...(conf.win?.fileAssociations ?? [])]
  for (const installer of [true, false]) {
    const script = await NsisTarget.prototype.computeFinalScript.call(
      {
        packager: {
          fileAssociations: associations,
          appInfo: { productName: conf.productName },
          info: { cancellationToken: new CancellationToken() },
          getResource: async () => null,
          resourceList: Promise.resolve([]),
          buildResourcesDir: path.resolve(REPO_ROOT, 'resources')
        },
        options: conf.nsis,
        isPortable: false,
        getPreCompressedFileExtensions: () => []
      },
      '',
      installer,
      new Map()
    )
    assert.doesNotMatch(script, /!insertmacro APP_ASSOCIATE /i, `installer=${installer}`)
    assert.doesNotMatch(script, /!insertmacro APP_UNASSOCIATE /i, `installer=${installer}`)
  }
})

test('file associations: the NSIS include compiles with makensis when MOONBEAM_MAKENSIS is provided', { skip: !process.env.MOONBEAM_MAKENSIS && 'set MOONBEAM_MAKENSIS to a makensis binary' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-nsis-'))
  try {
    const makensis = process.env.MOONBEAM_MAKENSIS
    const env = { ...process.env, NSISDIR: process.env.MOONBEAM_NSISDIR ?? path.dirname(path.dirname(makensis)) + '/share/nsis' }
    for (const [name, un] of [['installer', false], ['uninstaller', true]]) {
      const body = [
        'Unicode true',
        '!include LogicLib.nsh',
        '!define INSTALL_REGISTRY_KEY "Software\\test"',
        '!define UNINSTALL_REGISTRY_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\test"',
        '!define APP_EXECUTABLE_FILENAME "MoonBeam.exe"',
        "!define isUpdated '1 == 0'",
        'Var installMode',
        un ? '!define BUILD_UNINSTALLER' : '',
        `!include /CHARSET=UTF8 "${INCLUDE}"`,
        `OutFile "${name}.exe"`,
        '!insertmacro customHeader',
        un ? '' : 'Function .onInit\n  !insertmacro customInit\nFunctionEnd',
        'Section',
        '  StrCpy $installMode "CurrentUser"',
        '  DetailPrint "$installMode"',
        un ? '' : '  !insertmacro customInstall',
        '  WriteUninstaller "$INSTDIR\\un.exe"',
        'SectionEnd',
        'Section "Uninstall"',
        '  !insertmacro customUnInstall',
        'SectionEnd'
      ].join('\n')
      fs.writeFileSync(path.join(dir, `${name}.nsi`), body)
      execFileSync(makensis, ['-WX', '-V2', `${name}.nsi`], { cwd: dir, env, stdio: 'pipe' })
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('file associations: MIME editor adds, keeps other handlers and removes only MoonBeam', async () => {
  const { updateMimeApps } = await vite.ssrLoadModule('/src/main/fileAssociations.ts')
  const original = '[Default Applications]\napplication/pdf=evince.desktop;\n\n[Added Associations]\napplication/pdf=other.desktop;\n'
  const enabled = updateMimeApps(original, true)
  assert.equal(enabled.includes('application/pdf=other.desktop;moonbeam.desktop;'), true)
  for (const mime of MIME_TYPES.slice(1)) assert.equal(enabled.includes(`${mime}=${DESKTOP_ID};`), true, mime)
  assert.equal(enabled.startsWith('[Default Applications]\napplication/pdf=evince.desktop;\n'), true)
  assert.equal(updateMimeApps(enabled, true), enabled, 'enabling twice is idempotent')

  const disabled = updateMimeApps(enabled, false)
  assert.equal(disabled.includes(DESKTOP_ID), false)
  assert.equal(disabled.includes('application/pdf=other.desktop;'), true)
  assert.equal(disabled.startsWith('[Default Applications]\napplication/pdf=evince.desktop;\n'), true)
  const untouched = '[Default Applications]\napplication/pdf=evince.desktop;\n'
  assert.equal(updateMimeApps(untouched, false), untouched, 'disable with nothing to remove is a no-op')
})

test('file associations: MIME editor keeps comments and does not grow blank lines across toggles', async () => {
  const { updateMimeApps } = await vite.ssrLoadModule('/src/main/fileAssociations.ts')
  const content = '# user note\n[Added Associations]\n# keep me\napplication/pdf=other.desktop;\n'
  let current = content
  for (let i = 0; i < 3; i++) {
    current = updateMimeApps(current, true)
    current = updateMimeApps(current, false)
  }
  assert.equal(current.includes('# user note'), true)
  assert.equal(current.includes('# keep me'), true)
  assert.equal(current.includes('application/pdf=other.desktop;'), true)
  assert.equal(current.endsWith('\n\n\n'), false, 'no blank-line growth')
  assert.equal(current.split('\n').filter((l) => l.trim() === '').length <= 1, true)
})

test('file associations: enabling clears only the MoonBeam token from Removed Associations', async () => {
  const { updateMimeApps } = await vite.ssrLoadModule('/src/main/fileAssociations.ts')
  const next = updateMimeApps(`[Removed Associations]\napplication/pdf=${DESKTOP_ID};other.desktop;\n`, true)
  const removed = next.split('[Added Associations]')[0]
  assert.equal(removed.includes(`application/pdf=${DESKTOP_ID}`), false)
  assert.equal(removed.includes('application/pdf=other.desktop;'), true)
})

test('file associations: Linux writer returns an exact undo and refuses symlinks and non-regular files', { skip: process.platform !== 'linux' && 'POSIX filesystem behavior' }, async () => {
  const { applyLinuxFileAssociations } = await vite.ssrLoadModule('/src/main/fileAssociations.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-mime-'))
  try {
    const file = path.join(dir, 'mimeapps.list')
    const undoOff = applyLinuxFileAssociations(false, dir)
    undoOff()
    assert.equal(fs.existsSync(file), false, 'off on a fresh home writes nothing')

    const prior = '[Default Applications]\napplication/pdf=evince.desktop;\n'
    fs.writeFileSync(file, prior)
    const undo = applyLinuxFileAssociations(true, dir)
    assert.notEqual(fs.readFileSync(file, 'utf8'), prior)
    undo()
    assert.equal(fs.readFileSync(file, 'utf8'), prior, 'undo restores the exact prior bytes')

    fs.writeFileSync(file, prior)
    const undo2 = applyLinuxFileAssociations(true, dir)
    fs.writeFileSync(file, '[Default Applications]\nchanged=1\n')
    assert.throws(() => undo2(), /已被其他程序修改/)

    const linkHome = path.join(dir, 'linked')
    fs.mkdirSync(linkHome)
    fs.symlinkSync(path.join(dir, 'missing-target'), path.join(linkHome, 'mimeapps.list'))
    assert.throws(() => applyLinuxFileAssociations(true, linkHome), /符号链接/)

    const dirHome = path.join(dir, 'dirhome')
    fs.mkdirSync(path.join(dirHome, 'mimeapps.list'), { recursive: true })
    assert.throws(() => applyLinuxFileAssociations(true, dirHome), /不是普通文件/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Test-only: redirects the two production key roots to a disposable sandbox and suppresses notification.
function scriptForSandbox(script, base) {
  if (!/^Software\\MoonBeamTest-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(base)) {
    throw new Error('invalid test sandbox')
  }
  const classesLine = "$classes = 'Software\\Classes'"
  const choicesLine = "$userChoices = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts'"
  const notifyLine = '$notify = $true'
  const replaced = script
    .replace(classesLine, () => `$classes = '${base}\\Classes'`)
    .replace(choicesLine, () => `$userChoices = '${base}\\FileExts'`)
    .replace(notifyLine, () => '$notify = $false')
  for (const production of [classesLine, choicesLine, notifyLine]) {
    if (replaced.includes(production)) throw new Error('sandbox redirect left a production key path')
  }
  if (!replaced.includes(`$classes = '${base}\\Classes'`) || !replaced.includes(`$userChoices = '${base}\\FileExts'`)) {
    throw new Error('sandbox redirect is incomplete')
  }
  return replaced
}

test('file associations: Windows runner passes the executable through env and maps failures to a generic error', async () => {
  const { runWindowsFileAssociationScript, WINDOWS_ASSOCIATION_SCRIPT } = await vite.ssrLoadModule('/src/main/windowsFileAssociations.ts')
  const calls = []
  const exe = 'C:\\Program Files\\MoonBeam\\MoonBeam.exe'
  const undo = await runWindowsFileAssociationScript(true, exe, async (file, args, options) => {
    calls.push({ file, args, options })
    return '[]'
  })
  const [call] = calls
  assert.equal(call.file, 'powershell.exe')
  assert.deepEqual(call.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
  assert.equal(call.args[3], WINDOWS_ASSOCIATION_SCRIPT, 'production always runs the unmodified script')
  assert.equal(call.args.some((a) => a.includes(exe)), false)
  assert.equal(call.options.env.MOONBEAM_ASSOC_EXE, exe)
  assert.equal(call.options.env.MOONBEAM_ASSOC_MODE, 'apply')
  assert.equal(call.options.env.MOONBEAM_ASSOC_ENABLED, '1')
  assert.equal(call.options.env.MOONBEAM_ASSOC_JOURNAL, '')
  assert.doesNotMatch(WINDOWS_ASSOCIATION_SCRIPT, /MoonBeamTest|TEST_BASE/)
  assert.match(WINDOWS_ASSOCIATION_SCRIPT, /\$classes = 'Software\\Classes'/)
  await undo()
  assert.equal(calls.length, 1, 'an empty journal makes undo a no-op')

  await assert.rejects(
    runWindowsFileAssociationScript(false, exe, async () => {
      throw new Error('MoonBeam.md is owned by another command')
    }),
    (err) => err.message === '无法更改 Windows 文件关联，请检查系统权限后重试。'
  )
})

test('file associations: test sandbox rewrites every production key root and refuses anything else', async () => {
  const { WINDOWS_ASSOCIATION_SCRIPT } = await vite.ssrLoadModule('/src/main/windowsFileAssociations.ts')
  const base = `Software\\MoonBeamTest-${randomUUID()}`
  const text = scriptForSandbox(WINDOWS_ASSOCIATION_SCRIPT, base)
  assert.equal(text.includes(`$classes = '${base}\\Classes'`), true)
  assert.equal(text.includes(`$userChoices = '${base}\\FileExts'`), true)
  assert.equal(text.includes("$classes = 'Software\\Classes'"), false)
  assert.equal(text.includes('$notify = $false'), true)
  assert.throws(() => scriptForSandbox(WINDOWS_ASSOCIATION_SCRIPT, 'Software\\Classes'), /invalid test sandbox/)
})

test('file associations: Windows lifecycle runs only in a disposable HKCU sandbox', { skip: process.platform !== 'win32' && 'Windows registry behavior' }, async () => {
  const { runWindowsFileAssociationScript } = await vite.ssrLoadModule('/src/main/windowsFileAssociations.ts')
  const base = `Software\\MoonBeamTest-${randomUUID()}`
  const classes = `HKCU\\${base}\\Classes`
  const exe = 'C:\\Sandbox\\MoonBeam.exe'
  const command = `"${exe}" "%1"`
  const sandboxRunner = async (file, args, options) =>
    execFileSync(file, [...args.slice(0, 3), scriptForSandbox(args[3], base)], { ...options, encoding: 'utf8' })
  const reg = (...args) => execFileSync('reg', args, { encoding: 'utf8', windowsHide: true })
  const exists = (key) => {
    try {
      reg('query', key)
      return true
    } catch {
      return false
    }
  }
  // Language-neutral: the default value's label is localized, so an unnamed query takes the first REG_ line.
  const readValue = (key, name) => {
    let out
    try {
      out = reg('query', key, ...(name ? ['/v', name] : ['/ve']))
    } catch {
      return null
    }
    for (const line of out.split(/\r?\n/)) {
      const match = line.match(/^\s+(\S.*?)\s+(REG_[A-Z_]+)\s*(.*)$/)
      if (match && (!name || match[1] === name)) return match[3]
    }
    return null
  }
  const run = (enabled) => runWindowsFileAssociationScript(enabled, exe, sandboxRunner)
  try {
    reg('add', `${classes}\\.txt`, '/ve', '/d', 'Text Document', '/f')
    reg('add', `${classes}\\.txt\\ShellNew`, '/f')
    reg('add', `${classes}\\Notepad.exe\\shell\\open\\command`, '/ve', '/d', '"notepad.exe" "%1"', '/f')
    reg('add', `${classes}\\.txt\\OpenWithProgids`, '/v', 'Notepad.exe', '/d', 'other', '/f')
    reg('add', `HKCU\\${base}\\FileExts\\.txt\\UserChoice`, '/v', 'ProgId', '/d', 'Applications\\WordPad.exe', '/f')

    const undoEnable = await run(true)
    assert.equal(readValue(`${classes}\\MoonBeam.txt\\shell\\open\\command`, ''), command)
    assert.equal(readValue(`${classes}\\.txt`, ''), 'Text Document', 'extension default is untouched')
    assert.equal(exists(`${classes}\\.txt\\ShellNew`), true)
    assert.equal(readValue(`${classes}\\Notepad.exe\\shell\\open\\command`, ''), '"notepad.exe" "%1"')
    assert.notEqual(readValue(`${classes}\\.txt\\OpenWithProgids`, 'MoonBeam.txt'), null)

    const undoRepeat = await run(true)
    await undoRepeat()
    assert.equal(readValue(`${classes}\\MoonBeam.txt\\shell\\open\\command`, ''), command, 'a no-op undo keeps the existing registration')

    await undoEnable()
    assert.equal(exists(`${classes}\\MoonBeam.txt`), false, 'undo removes what enable created')
    assert.equal(readValue(`${classes}\\.txt`, ''), 'Text Document')
    await run(true)

    reg('add', `HKCU\\${base}\\FileExts\\.txt\\UserChoice`, '/v', 'ProgId', '/d', 'MoonBeam.txt', '/f')
    await run(false)
    assert.equal(exists(`${classes}\\MoonBeam.txt`), true, 'the chosen handler keeps its ProgID')
    assert.equal(readValue(`${classes}\\.txt\\OpenWithProgids`, 'MoonBeam.txt'), null, 'owned named registration removed')

    reg('add', `HKCU\\${base}\\FileExts\\.txt\\UserChoice`, '/v', 'ProgId', '/d', 'Applications\\WordPad.exe', '/f')
    await run(true)
    await run(false)
    assert.equal(exists(`${classes}\\MoonBeam.txt`), false)
    assert.equal(readValue(`${classes}\\.txt`, ''), 'Text Document')
    assert.equal(exists(`${classes}\\.txt\\ShellNew`), true)
    assert.equal(readValue(`${classes}\\Notepad.exe\\shell\\open\\command`, ''), '"notepad.exe" "%1"')
    assert.equal(readValue(`${classes}\\.txt\\OpenWithProgids`, 'Notepad.exe'), 'other', 'foreign named registration preserved')

    reg('add', `${classes}\\MoonBeam.md\\shell\\open\\command`, '/ve', '/d', '"C:\\Other\\other.exe" "%1"', '/f')
    await assert.rejects(run(true), /无法更改/)
    assert.equal(exists(`${classes}\\MoonBeam.pdf`), false, 'a conflict aborts before any mutation')
    assert.equal(readValue(`${classes}\\MoonBeam.md\\shell\\open\\command`, ''), '"C:\\Other\\other.exe" "%1"', 'foreign command untouched')
  } finally {
    try {
      reg('delete', `HKCU\\${base}`, '/f')
    } catch {
      /* already removed */
    }
  }
})

test('file associations: Windows stale MoonBeam class from a removed install is repaired by toggling and undone exactly', { skip: process.platform !== 'win32' && 'Windows registry behavior' }, async () => {
  const { runWindowsFileAssociationScript } = await vite.ssrLoadModule('/src/main/windowsFileAssociations.ts')
  const base = `Software\\MoonBeamTest-${randomUUID()}`
  const classes = `HKCU\\${base}\\Classes`
  const exe = 'C:\\Sandbox\\MoonBeam.exe'
  const oldExe = 'C:\\MoonBeamGoneTest\\MoonBeam.exe'
  const sandboxRunner = async (file, args, options) =>
    execFileSync(file, [...args.slice(0, 3), scriptForSandbox(args[3], base)], { ...options, encoding: 'utf8' })
  const reg = (...args) => execFileSync('reg', args, { encoding: 'utf8', windowsHide: true })
  const readValue = (key, name) => {
    let out
    try {
      out = reg('query', key, ...(name ? ['/v', name] : ['/ve']))
    } catch {
      return null
    }
    for (const line of out.split(/\r?\n/)) {
      const match = line.match(/^\s+(\S.*?)\s+(REG_[A-Z_]+)\s*(.*)$/)
      if (match && (!name || match[1] === name)) return match[3]
    }
    return null
  }
  try {
    reg('add', `${classes}\\MoonBeam.txt`, '/ve', '/d', 'MoonBeam txt', '/f')
    reg('add', `${classes}\\MoonBeam.txt\\DefaultIcon`, '/ve', '/d', `${oldExe},0`, '/f')
    reg('add', `${classes}\\MoonBeam.txt\\shell\\open\\command`, '/ve', '/d', `"${oldExe}" "%1"`, '/f')
    reg('add', `${classes}\\Foreign.txt\\shell\\open\\command`, '/ve', '/d', '"C:\\Other\\foreign.exe" "%1"', '/f')

    const undo = await runWindowsFileAssociationScript(true, exe, sandboxRunner)
    assert.equal(readValue(`${classes}\\MoonBeam.txt\\shell\\open\\command`, ''), `"${exe}" "%1"`, 'toggle repairs the stale command')
    assert.equal(readValue(`${classes}\\MoonBeam.txt\\DefaultIcon`, ''), `${exe},0`, 'toggle repairs the icon')
    assert.equal(readValue(`${classes}\\Foreign.txt\\shell\\open\\command`, ''), '"C:\\Other\\foreign.exe" "%1"', 'foreign class is unaffected')

    await undo()
    assert.equal(readValue(`${classes}\\MoonBeam.txt\\shell\\open\\command`, ''), `"${oldExe}" "%1"`, 'undo restores the saved old command')
    assert.equal(readValue(`${classes}\\MoonBeam.txt\\DefaultIcon`, ''), `${oldExe},0`, 'undo restores the saved old icon')

    const undoDisable = await runWindowsFileAssociationScript(false, exe, sandboxRunner)
    assert.equal(readValue(`${classes}\\MoonBeam.txt`, ''), null, 'disable removes only the owned stale class')
    assert.equal(readValue(`${classes}\\Foreign.txt\\shell\\open\\command`, ''), '"C:\\Other\\foreign.exe" "%1"')
    await undoDisable()
  } finally {
    try {
      reg('delete', `HKCU\\${base}`, '/f')
    } catch {
      /* already removed */
    }
  }
})

test('file associations: save applies before storing, skips unchanged values, and undoes when storing fails', async () => {
  const { saveWithFileAssociations } = await vite.ssrLoadModule('/src/main/fileAssociations.ts')
  const makeStore = ({ enabled = false, supported = true, failSave = false } = {}) => {
    const writes = []
    return {
      writes,
      getPublicSettings: () => ({ fileAssociationsEnabled: enabled, fileAssociationsSupported: supported }),
      saveSettings(patch) {
        if (failSave) throw new Error('disk full')
        writes.push(patch)
        return { fileAssociationsEnabled: patch.fileAssociationsEnabled ?? enabled }
      }
    }
  }
  const applied = []
  const apply = async (value) => {
    applied.push(value)
    return async () => {
      applied.push(`undo-${value}`)
    }
  }

  const unchanged = makeStore()
  await saveWithFileAssociations(unchanged, { fileAssociationsEnabled: false, theme: 'light' }, apply)
  assert.deepEqual(applied, [])
  assert.equal(unchanged.writes.length, 1)

  const unsupported = makeStore({ supported: false })
  await assert.rejects(saveWithFileAssociations(unsupported, { fileAssociationsEnabled: true }, apply), /仅支持/)
  assert.deepEqual(applied, [])
  assert.equal(unsupported.writes.length, 0)

  applied.length = 0
  const failing = makeStore({ failSave: true })
  await assert.rejects(saveWithFileAssociations(failing, { fileAssociationsEnabled: true }, apply), /disk full/)
  assert.deepEqual(applied, [true, 'undo-true'])

  applied.length = 0
  const badUndo = makeStore({ failSave: true })
  const brokenApply = async () => async () => {
    throw new Error('undo blocked')
  }
  await assert.rejects(saveWithFileAssociations(badUndo, { fileAssociationsEnabled: true }, brokenApply), /无法撤销/)

  applied.length = 0
  const ok = makeStore()
  await saveWithFileAssociations(ok, { fileAssociationsEnabled: true }, apply)
  assert.deepEqual(applied, [true])
  assert.equal(ok.writes[0].fileAssociationsEnabled, true)
})

test('file associations: settings store defaults off, reads strict booleans, and rolls back when persisting fails', async () => {
  const { SettingsStore } = await vite.ssrLoadModule('/src/main/settings.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-settings-'))
  const file = path.join(dir, 'settings.json')
  try {
    assert.equal(new SettingsStore(file).getPublicSettings().fileAssociationsEnabled, false)
    fs.writeFileSync(file, JSON.stringify({ fileAssociationsEnabled: 'yes' }))
    assert.equal(new SettingsStore(file).getPublicSettings().fileAssociationsEnabled, false)
    new SettingsStore(file).saveSettings({ fileAssociationsEnabled: true })
    assert.equal(new SettingsStore(file).getPublicSettings().fileAssociationsEnabled, true)

    const store = new SettingsStore(file, { fileAssociationsSupported: true })
    assert.equal(store.getPublicSettings().fileAssociationsSupported, true)
    fs.rmSync(file)
    fs.mkdirSync(file)
    assert.throws(() => store.saveSettings({ fileAssociationsEnabled: false }))
    assert.equal(store.getPublicSettings().fileAssociationsEnabled, true, 'in-memory value restored after persist failure')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('file associations UI: draft toggle, cancel, failed save then retry, and macOS hint without a switch', async () => {
  const { SettingsModal } = await vite.ssrLoadModule('/src/renderer/src/components/SettingsModal.tsx')
  const { SettingsStore } = await vite.ssrLoadModule('/src/main/settings.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-ui-'))
  const supported = new SettingsStore(path.join(dir, 'settings.json'), { fileAssociationsSupported: true }).getPublicSettings()
  const unsupported = new SettingsStore(path.join(dir, 'other.json')).getPublicSettings()
  window.api = {
    platform: 'linux',
    getDataDir: async () => dir,
    getDataDirInfo: async () => null,
    getAppVersion: async () => '1.1.1',
    listPlugins: async () => [],
    onUpdateStateChanged: () => () => undefined
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const calls = { save: [], close: 0 }
  let saveImpl = async () => undefined
  const render = (patch) =>
    act(async () => {
      root.render(
        h(SettingsModal, {
          open: true,
          settings: supported,
          initialTab: 'general',
          notes: [],
          activeDoc: null,
          onClose: () => {
            calls.close++
          },
          onSave: async (patch) => {
            calls.save.push(patch)
            return saveImpl(patch)
          },
          onPreviewChange: () => undefined,
          onPluginsChanged: async () => undefined,
          onUpdateResultChange: () => undefined,
          ...patch
        })
      )
    })
  const switchEl = () => document.querySelector('[role="switch"][aria-label="文件关联"]')
  const button = (label) => [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === label)
  try {
    await render()
    assert.equal(switchEl().getAttribute('aria-checked'), 'false')
    await act(async () => switchEl().click())
    assert.equal(switchEl().getAttribute('aria-checked'), 'true')
    await act(async () => button('取消').click())
    assert.equal(calls.close, 1)
    assert.equal(calls.save.length, 0, 'cancel does not save')

    await render({ open: false })
    await render()
    assert.equal(switchEl().getAttribute('aria-checked'), 'false', 'reopen starts from the stored value')
    await act(async () => switchEl().click())
    saveImpl = async () => {
      throw new Error('disk full')
    }
    await act(async () => button('保存设置').click())
    assert.equal(calls.save.at(-1).fileAssociationsEnabled, true)
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /保存失败：disk full/)
    assert.equal(calls.close, 1, 'a failed save keeps the modal open')

    saveImpl = async () => undefined
    await act(async () => button('保存设置').click())
    assert.equal(calls.close, 2, 'retry succeeds and closes')

    await render({ settings: unsupported })
    assert.equal(switchEl(), null, 'unsupported build shows no switch')
    window.api.platform = 'darwin'
    await render({ settings: unsupported, open: false })
    await render({ settings: unsupported })
    assert.equal(switchEl(), null)
    assert.match(document.body.textContent, /在访达中选中文件/)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
