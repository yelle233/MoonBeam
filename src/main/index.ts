import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, nativeImage, net, protocol, session, shell, Tray } from 'electron'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getWindowBgColor } from '../shared/appearance'
import type { CloseBehavior, PaperBgPreset } from '../shared/types'
import { LibraryDatabase } from './db'
import { SiteAssetCacheManager } from './sites/siteAssetCache'
import { recoverSiteStages } from './sites/siteStage'
import { importLocalFiles, registerIpcHandlers } from './ipc'
import { ComicManifestCache, isAllowedComicArchivePath, readCbzPageBytes } from './comicArchive'
import { ComicAuthStore } from './comicAuthStore'
import { ComicRemoteService } from './comicRemoteService'
import { LlmGateway } from './llm'
import { isAllowedMoonbeamAssetPath } from './markdownAssets'
import { getAppPaths } from './paths'
import { setElectronNet } from './netFetch'
import { PluginManager } from './pluginManager'
import { SettingsStore } from './settings'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'moonbeam-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

const isMac = process.platform === 'darwin'
const SUPPORTED_EXTS = new Set(['.pdf', '.md', '.markdown', '.docx', '.txt', '.epub', '.cbz'])

function normalizeIncomingFileArg(arg: string): string | null {
  if (!arg || arg.startsWith('-')) return null
  let target = arg
  if (arg.startsWith('file://')) {
    try {
      target = fileURLToPath(arg)
    } catch {
      return null
    }
  }
  const ext = path.extname(target).toLowerCase()
  if (SUPPORTED_EXTS.has(ext) && fs.existsSync(target)) {
    return target
  }
  return null
}

function extractOpenFilePaths(argv: string[]): string[] {
  const paths: string[] = []
  for (const arg of argv.slice(1)) {
    const resolved = normalizeIncomingFileArg(arg)
    if (resolved) {
      paths.push(resolved)
    }
  }
  return paths
}

function resolveResourcePath(fileName: string): string {
  const candidates = [
    path.join(__dirname, '../../resources', fileName),
    path.join(process.resourcesPath || '', fileName),
    path.join(app.getAppPath(), 'resources', fileName)
  ]
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p
  }
  return candidates[0]
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let rendererReady = false
let isQuitting = false
let pendingShowAfterReady = false
const pendingExternalFiles: string[] = extractOpenFilePaths(process.argv)

let dbInstance: LibraryDatabase | null = null
let settingsInstance: SettingsStore | null = null
let llmInstance: LlmGateway | null = null

async function flushPendingExternalFiles(): Promise<void> {
  if (!rendererReady || !mainWindow || mainWindow.isDestroyed() || !dbInstance) return
  if (pendingExternalFiles.length === 0) return

  const batch = pendingExternalFiles.splice(0, pendingExternalFiles.length)
  const paths = getAppPaths()
  try {
    const result = await importLocalFiles(batch, dbInstance, paths)
    if (result.imported.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:open-document', result.imported[0])
    }
  } catch (err) {
    console.error('[MoonBeam] Failed to import external files:', err)
  }
}

function applyWindowTheme(
  win: BrowserWindow | null,
  theme: 'light' | 'dark',
  paperBgPreset: PaperBgPreset = 'default'
): void {
  if (!win || win.isDestroyed()) return
  const bgColor = getWindowBgColor(theme, paperBgPreset)
  win.setBackgroundColor(bgColor)
}

function revealWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  if (isMac) {
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    app.focus({ steal: true })
    win.focus()
    return
  }
  win.setSkipTaskbar(false)
  if (!win.isVisible()) win.show()
  if (win.isMinimized()) win.restore()
  win.moveTop()
  win.setAlwaysOnTop(true)
  win.focus()
  setTimeout(() => {
    if (!win.isDestroyed()) {
      win.setAlwaysOnTop(false)
    }
  }, 120).unref()
}

function showMainWindow(): void {
  if (!app.isReady()) {
    pendingShowAfterReady = true
    return
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow()
  }
  revealWindow(mainWindow)
}

const pendingRendererChannels: string[] = []

function sendToMainWindow(channel: string): void {
  showMainWindow()
  if (mainWindow && !mainWindow.isDestroyed() && rendererReady) {
    mainWindow.webContents.send(channel)
    return
  }
  if (!pendingRendererChannels.includes(channel)) {
    pendingRendererChannels.push(channel)
  }
}

function quitApp(): void {
  isQuitting = true
  llmInstance?.abortAll()
  if (tray) {
    tray.destroy()
    tray = null
  }
  if (dbInstance) {
    try {
      dbInstance.close()
    } catch {
      // ignore close error
    }
    dbInstance = null
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy()
    mainWindow = null
  }
  app.quit()
  if (!isMac) {
    // Safety net on Windows so no stray renderer/worker process hangs in background
    setTimeout(() => {
      app.exit(0)
    }, 500).unref()
  }
}

function setupApplicationMenu(): void {
  if (!isMac) {
    Menu.setApplicationMenu(null)
    return
  }

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 MoonBeam' },
        { type: 'separator' },
        {
          label: '设置…',
          accelerator: 'Cmd+,',
          click: () => sendToMainWindow('app:open-settings')
        },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 MoonBeam' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        {
          label: '退出 MoonBeam',
          accelerator: 'Cmd+Q',
          click: () => quitApp()
        }
      ]
    },
    {
      label: '文件',
      submenu: [
        {
          label: '导入文档…',
          accelerator: 'Cmd+O',
          click: () => sendToMainWindow('app:trigger-import')
        },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'togglefullscreen', label: '进入/退出全屏' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function destroyTray(): void {
  if (tray) {
    tray.destroy()
    tray = null
  }
}

function syncTrayForCloseBehavior(behavior: CloseBehavior): void {
  if (process.platform === 'linux' && behavior !== 'tray') {
    destroyTray()
    return
  }
  createTray()
}

function createTray(): void {
  if (tray) return
  let img: Electron.NativeImage
  if (isMac) {
    const templatePath = resolveResourcePath('trayTemplate.png')
    if (fs.existsSync(templatePath)) {
      img = nativeImage.createFromPath(templatePath)
    } else {
      img = nativeImage.createFromPath(resolveResourcePath('icon.png')).resize({ width: 16, height: 16 })
    }
    img.setTemplateImage(true)
  } else {
    const iconPath = resolveResourcePath('icon.png')
    img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
  }

  tray = new Tray(img)
  tray.setToolTip('MoonBeam')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '打开 MoonBeam',
      click: () => showMainWindow()
    },
    {
      label: '导入文档',
      click: () => sendToMainWindow('app:trigger-import')
    },
    { type: 'separator' },
    {
      label: '退出 MoonBeam',
      click: () => quitApp()
    }
  ])

  tray.setContextMenu(contextMenu)
  if (!isMac) {
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
  }
}

function createWindow(): BrowserWindow {
  const settings = settingsInstance?.getPublicSettings()
  const bgColor = getWindowBgColor(settings?.theme ?? 'light', settings?.paperBgPreset ?? 'default')

  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 640,
    show: true,
    autoHideMenuBar: !isMac,
    backgroundColor: bgColor,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 14, y: 15 } } : {}),
    title: 'MoonBeam',
    ...(isMac ? {} : { icon: resolveResourcePath('icon.png') }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => {
    revealWindow(win)
  })

  win.webContents.once('did-finish-load', () => {
    if (!win.isDestroyed() && (!win.isVisible() || win.isMinimized())) {
      revealWindow(win)
    }
  })

  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', true)
  })

  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', false)
  })

  win.on('maximize', () => {
    if (!win.isDestroyed()) win.webContents.send('window:maximize-changed', true)
  })

  win.on('unmaximize', () => {
    if (!win.isDestroyed()) win.webContents.send('window:maximize-changed', false)
  })

  win.on('close', (event) => {
    if (isQuitting) return
    const closeBehavior = settingsInstance?.getPublicSettings().closeBehavior ?? 'tray'
    if (closeBehavior === 'tray') {
      event.preventDefault()
      if (isMac && win.isFullScreen()) {
        win.once('leave-full-screen', () => {
          if (!win.isDestroyed() && !isQuitting) {
            win.hide()
          }
        })
        win.setFullScreen(false)
      } else {
        win.hide()
      }
    } else {
      event.preventDefault()
      quitApp()
    }
  })

  win.on('closed', () => {
    llmInstance?.abortAll()
    if (mainWindow === win) {
      mainWindow = null
      rendererReady = false
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  const initialEntryUrl = process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL)
    : pathToFileURL(path.join(__dirname, '../renderer/index.html'))

  // Never allow document links (e.g. relative .md paths) to navigate the Electron shell to a blank file:// page
  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const target = new URL(targetUrl)
      if (process.env.ELECTRON_RENDERER_URL) {
        if (target.origin === initialEntryUrl.origin && target.pathname === initialEntryUrl.pathname) {
          return
        }
      } else if (
        target.protocol === 'file:' &&
        path.resolve(fileURLToPath(target)) === path.resolve(fileURLToPath(initialEntryUrl))
      ) {
        return
      }
    } catch {
      // malformed URL -> block navigation below
    }
    event.preventDefault()
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl)
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  if (!app.isPackaged) {
    console.warn('MoonBeam 已有实例正在运行')
  }
  app.quit()
} else {
  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    const ext = path.extname(filePath).toLowerCase()
    if (SUPPORTED_EXTS.has(ext) && fs.existsSync(filePath)) {
      pendingExternalFiles.push(filePath)
    }
    if (app.isReady()) {
      showMainWindow()
      void flushPendingExternalFiles()
    }
  })

  app.on('second-instance', (_event, argv) => {
    const incoming = extractOpenFilePaths(argv)
    if (incoming.length > 0) {
      pendingExternalFiles.push(...incoming)
      void flushPendingExternalFiles()
    }
    showMainWindow()
  })

  app.on('before-quit', () => {
    isQuitting = true
  })

  app.whenReady().then(async () => {
    setElectronNet(net)
    const paths = getAppPaths()

    // Grant local-fonts permission for user custom font enumeration in Settings
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return (permission as string) === 'local-fonts'
    })
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback((permission as string) === 'local-fonts')
    })

    let assetCache: SiteAssetCacheManager | null = null
    let comicRemoteService: ComicRemoteService | null = null
    app.on('before-quit', () => {
      assetCache?.cancelAll()
      comicRemoteService?.cancelAll()
    })

    const comicCache = new ComicManifestCache(8)

    // Serve local capture PNGs & archived Markdown/Site/Comic assets safely via moonbeam-asset://
    protocol.handle('moonbeam-asset', async (request) => {
      try {
        const parsed = new URL(request.url)
        const rel = decodeURIComponent(`${parsed.hostname}${parsed.pathname}`).replace(/^\/+/, '').replace(/\\/g, '/')
        const comicMatch = /^files\/comic\/([^/]+)\/(\d+)$/.exec(rel)
        if (comicMatch && dbInstance) {
          const docId = comicMatch[1]
          const pageNum = Number(comicMatch[2])
          if (!docId || docId.includes('..') || !Number.isInteger(pageNum) || pageNum < 1) {
            return new Response('Bad Request', { status: 400 })
          }
          const doc = dbInstance.getDocument(docId)
          if (!doc || doc.format !== 'comic') {
            return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
          }
          const manifest = comicCache.get(docId, doc.filePath, paths.rootDir, paths.filesDir)
          const page = manifest.pages.find((p) => p.index === pageNum)
          if (!page) {
            return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
          }
          if (page.locator.kind === 'zip') {
            const absCbz = doc.filePath
              ? (path.isAbsolute(doc.filePath) ? doc.filePath : path.join(paths.rootDir, doc.filePath))
              : path.join(paths.filesDir, `${docId}.cbz`)
            if (!isAllowedComicArchivePath(absCbz, paths.filesDir) || !fs.existsSync(absCbz)) {
              return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
            }
            const bytes = readCbzPageBytes(absCbz, page)
            return new Response(new Uint8Array(bytes), {
              status: 200,
              headers: {
                'Content-Type': page.mime,
                'Cache-Control': 'public, max-age=31536000, immutable',
                'X-Content-Type-Options': 'nosniff',
                'Access-Control-Allow-Origin': '*'
              }
            })
          }
          if (page.locator.kind === 'file') {
            const comicPagesDir = path.join(paths.filesDir, `${docId}-assets`, 'pages')
            const pageAbs = path.resolve(paths.filesDir, `${docId}-assets`, page.locator.relPath)
            const relToPages = path.relative(comicPagesDir, pageAbs)
            if (relToPages === '' || relToPages.startsWith('..') || path.isAbsolute(relToPages) || !fs.existsSync(pageAbs)) {
              return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
            }
            const upstream = await net.fetch(pathToFileURL(pageAbs).toString())
            const headers = new Headers(upstream.headers)
            headers.set('Access-Control-Allow-Origin', '*')
            return new Response(upstream.body, {
              status: upstream.status,
              statusText: upstream.statusText,
              headers
            })
          }
          if (page.locator.kind === 'remote') {
            if (!comicRemoteService) {
              return new Response('Service Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } })
            }
            try {
              const served = await comicRemoteService.serveRemotePage(docId, pageNum)
              return new Response(new Uint8Array(served.bytes), {
                status: 200,
                headers: {
                  'Content-Type': served.mime,
                  'Cache-Control': 'public, max-age=31536000, immutable',
                  'X-Content-Type-Options': 'nosniff',
                  'Access-Control-Allow-Origin': '*'
                }
              })
            } catch {
              return new Response('Bad Gateway', { status: 502, headers: { 'Cache-Control': 'no-store' } })
            }
          }
          return new Response('Not Implemented', { status: 501 })
        }
        const abs = path.resolve(paths.rootDir, rel)
        if (!isAllowedMoonbeamAssetPath(abs, paths.capturesDir, paths.filesDir)) {
          return new Response('Forbidden', { status: 403 })
        }
        const lazyMatch = /^files\/site-([^/]+)-assets\/([a-f0-9]+\.cache)$/.exec(rel)
        if (lazyMatch && assetCache) {
          const served = await assetCache.serveSiteAsset(lazyMatch[1], lazyMatch[2], abs)
          if (!served) {
            return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
          }
          return new Response(new Uint8Array(served.bytes), {
            status: 200,
            headers: {
              'Content-Type': served.mime,
              'Cache-Control': 'public, max-age=31536000, immutable',
              'X-Content-Type-Options': 'nosniff',
            },
          })
        }
        if (!fs.existsSync(abs)) {
          return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
        }
        return net.fetch(pathToFileURL(abs).toString())
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
    })

    dbInstance = new LibraryDatabase(paths.dbPath, paths.rootDir)
    await recoverSiteStages(paths.rootDir, dbInstance)
    dbInstance.cleanupOrphanCaptures(0)
    assetCache = new SiteAssetCacheManager(
      dbInstance,
      paths.rootDir,
      url => session.defaultSession.resolveProxy(url),
      siteId => {
        const site = dbInstance?.listDocSites(siteId)[0]
        if (site && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('site:progress', site)
        }
      },
    )
    settingsInstance = new SettingsStore(paths.settingsPath, {
      fileAssociationsSupported:
        app.isPackaged && (process.platform === 'win32' || process.platform === 'linux')
    })
    llmInstance = new LlmGateway(settingsInstance, paths.rootDir)
    const pluginManager = new PluginManager(paths.pluginsDir, settingsInstance, llmInstance)
    const comicAuthStore = new ComicAuthStore(paths.pluginsDir)
    comicRemoteService = new ComicRemoteService({
      db: dbInstance,
      paths,
      authStore: comicAuthStore,
      pluginManager,
      comicCache,
      resolveProxy: (url) => session.defaultSession.resolveProxy(url),
      onProgress: (ev) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('comic:cache-progress', ev)
        }
      }
    })

    registerIpcHandlers({
      db: dbInstance,
      paths,
      settingsStore: settingsInstance,
      llm: llmInstance,
      assetCache,
      comicCache,
      pluginManager,
      comicAuthStore,
      comicRemoteService,
      getMainWindow: () => mainWindow,
      onRendererReady: () => {
        rendererReady = true
        void flushPendingExternalFiles()
        while (pendingRendererChannels.length > 0) {
          const ch = pendingRendererChannels.shift()
          if (ch && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(ch)
          }
        }
      },
      onThemeChanged: (theme, paperBgPreset) => applyWindowTheme(mainWindow, theme, paperBgPreset),
      onCloseBehaviorChanged: (behavior) => syncTrayForCloseBehavior(behavior),
      onPrepareForUpdateQuit: () => {
        app.releaseSingleInstanceLock()
        quitApp()
      },
      onRelaunchApp: () => {
        app.relaunch()
        app.releaseSingleInstanceLock()
        quitApp()
      }
    })

    setupApplicationMenu()
    mainWindow = createWindow()
    revealWindow(mainWindow)
    syncTrayForCloseBehavior(settingsInstance.getPublicSettings().closeBehavior)

    if (pendingShowAfterReady) {
      pendingShowAfterReady = false
      revealWindow(mainWindow)
    }

    app.on('activate', () => {
      showMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (
      isQuitting ||
      (process.platform !== 'darwin' &&
        settingsInstance?.getPublicSettings().closeBehavior === 'quit')
    ) {
      quitApp()
    }
  })
}
