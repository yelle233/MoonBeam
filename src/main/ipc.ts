import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { transferableAbortController } from 'node:util'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, session, shell } from 'electron'
import type { OpenDialogOptions } from 'electron'
import type {
  AppSettingsUpdate,
  CloseBehavior,
  ContributorInfo,
  CreateNoteInput,
  DocChunkInput,
  DocFormat,
  DocumentRecord,
  ImportResult,
  LlmStreamRequest,
  MarketplacePluginEntry,
  PageRegionRect,
  ReleaseAssetInfo,
  ShelfOwner,
  SiteImportActivity,
  TutorRequest,
  UpdateNoteInput
} from '../shared/types'
import { decodeTextBytes } from '../shared/textEncoding'
import { cleanupSiteFilesAsync, type LibraryDatabase } from './db'
import { sanitizeFilename, writeNotesExportFile } from './exporter'
import type { LlmGateway } from './llm'
import { extractAndArchiveEpub, isEpubArchiveCurrent } from './epubArchive'
import { bundleMarkdownLocalImages, rewriteMarkdownLocalDocLinks } from './markdownAssets'
import type { AppPaths } from './paths'
import { PluginManager } from './pluginManager'
import { SAMPLE_DOCUMENT_CONTENT, SAMPLE_DOCUMENT_TITLE } from './sampleDoc'
import type { SettingsStore } from './settings'
import type { SiteAssetCacheManager } from './sites/siteAssetCache'
import { TutorChat } from './tutorChat'
import { checkLatestRelease, fetchRepoContributors } from './updater'
import { DesktopUpdateInstaller } from './updateInstaller'

const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.md', '.markdown', '.docx', '.txt', '.epub'])
const MAX_COVER_FILE_BYTES = 20 * 1024 * 1024
const MAX_COVER_WIDTH = 540
const MAX_COVER_HEIGHT = 800

function extToFormat(ext: string): DocFormat | null {
  switch (ext.toLowerCase()) {
    case '.pdf':
      return 'pdf'
    case '.md':
    case '.markdown':
      return 'md'
    case '.docx':
      return 'docx'
    case '.txt':
      return 'txt'
    case '.epub':
      return 'epub'
    default:
      return null
  }
}

function convertEpubCoverToPng(coverBytes: Buffer): Uint8Array | null {
  try {
    const image = (nativeImage as unknown as {
      createFromBuffer?: (buf: Buffer) => {
        isEmpty(): boolean
        getSize(): { width: number; height: number }
        resize(opts: { width: number; height: number; quality: string }): unknown
        toPNG(): Uint8Array
      }
    })?.createFromBuffer?.(coverBytes)
    if (image && !image.isEmpty()) {
      const { width, height } = image.getSize()
      const scale = Math.min(1, MAX_COVER_WIDTH / width, MAX_COVER_HEIGHT / height)
      const cover = scale === 1
        ? image
        : (image.resize({
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale)),
            quality: 'best'
          }) as typeof image)
      return cover.toPNG()
    }
  } catch {
    // fall through to raw PNG pass-through
  }
  if (
    coverBytes.length > 8 &&
    coverBytes[0] === 0x89 &&
    coverBytes[1] === 0x50 &&
    coverBytes[2] === 0x4e &&
    coverBytes[3] === 0x47
  ) {
    return new Uint8Array(coverBytes)
  }
  return null
}

function ensureEpubArchiveExtracted(docId: string, epubAbsPath: string, filesDir: string): void {
  const bookJsonPath = path.join(filesDir, `${docId}-assets`, 'book.json')
  if (isEpubArchiveCurrent(bookJsonPath)) return
  if (!fs.existsSync(epubAbsPath)) return
  try {
    extractAndArchiveEpub({
      epubBuffer: fs.readFileSync(epubAbsPath),
      docId,
      filesDir
    })
  } catch (error) {
    // An archive from an older version stays readable when re-extraction fails.
    if (!fs.existsSync(bookJsonPath)) throw error
  }
}

function collectFilesRecursively(inputPaths: string[]): string[] {
  const collected: string[] = []
  const visit = (target: string): void => {
    if (!fs.existsSync(target)) return
    const stat = fs.statSync(target)
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) {
        visit(path.join(target, entry))
      }
    } else if (stat.isFile()) {
      const ext = path.extname(target).toLowerCase()
      if (SUPPORTED_EXTENSIONS.has(ext)) {
        collected.push(target)
      }
    }
  }
  for (const p of inputPaths) visit(p)
  return collected
}

export function importLocalFiles(
  pathsInput: string[],
  db: LibraryDatabase,
  paths: AppPaths
): ImportResult {
  const files = collectFilesRecursively(pathsInput)
  const imported: DocumentRecord[] = []
  const skipped: Array<{ filePath: string; reason: string }> = []

  if (files.length === 0 && pathsInput.length > 0) {
    skipped.push({
      filePath: pathsInput[0],
      reason: '未找到受支持的文档格式'
    })
    return { imported, skipped }
  }

  const visitedByPath = new Map<string, string>()
  const MAX_LINKED_DOCS = 50
  let totalProcessedCount = 0

  const importSingleFile = (filePath: string, isPrimary: boolean): DocumentRecord | null => {
    const canonicalPath = path.resolve(filePath)
    const cachedDocId = visitedByPath.get(canonicalPath)
    if (cachedDocId) {
      return db.getDocument(cachedDocId)
    }

    if (!isPrimary && totalProcessedCount >= MAX_LINKED_DOCS) {
      return null
    }
    totalProcessedCount += 1

    const ext = path.extname(filePath).toLowerCase()
    const format = extToFormat(ext)
    if (!format) {
      if (isPrimary) skipped.push({ filePath, reason: '不支持的文件格式' })
      return null
    }

    const buf = fs.readFileSync(filePath)
    const fileHash = crypto.createHash('sha256').update(buf).digest('hex')
    const existing = db.findDocumentByHash(fileHash)

    if (existing) {
      visitedByPath.set(canonicalPath, existing.id)
      if (format === 'md' && existing.filePath) {
        const existingArchiveAbs = path.isAbsolute(existing.filePath)
          ? existing.filePath
          : path.join(paths.rootDir, existing.filePath)
        const existingAssetsDir = path.join(paths.filesDir, `${existing.id}-assets`)
        const currentArchiveText = fs.existsSync(existingArchiveAbs)
          ? fs.readFileSync(existingArchiveAbs, 'utf8')
          : decodeTextBytes(buf).text
        let nextArchiveText = currentArchiveText
        let changed = false

        if (!currentArchiveText.includes('moonbeam-doc://')) {
          const rewritten = rewriteMarkdownLocalDocLinks({
            markdown: nextArchiveText,
            sourceFilePath: canonicalPath,
            resolveDocId: (targetPath) => importSingleFile(targetPath, false)?.id ?? null
          })
          if (rewritten.linkedCount > 0) {
            nextArchiveText = rewritten.markdown
            changed = true
          }
        }

        if (!fs.existsSync(existingAssetsDir)) {
          const bundled = bundleMarkdownLocalImages({
            markdown: nextArchiveText,
            sourceFilePath: canonicalPath,
            docId: existing.id,
            filesDir: paths.filesDir
          })
          if (bundled.copiedCount > 0) {
            nextArchiveText = bundled.markdown
            changed = true
          }
        }

        if (changed) {
          fs.writeFileSync(existingArchiveAbs, nextArchiveText, 'utf8')
        }
      }
      if (format === 'epub' && existing.filePath) {
        const existingArchiveAbs = path.isAbsolute(existing.filePath)
          ? existing.filePath
          : path.join(paths.rootDir, existing.filePath)
        ensureEpubArchiveExtracted(existing.id, existingArchiveAbs, paths.filesDir)
      }
      db.touchDocument(existing.id)
      return db.getDocument(existing.id) ?? existing
    }

    const docId = crypto.randomUUID()
    visitedByPath.set(canonicalPath, docId)

    const archiveExt = ext === '.markdown' ? '.md' : ext
    const relArchivePath = path.join('files', `${docId}${archiveExt}`)
    const absArchivePath = path.join(paths.rootDir, relArchivePath)
    if (format === 'md') {
      const sourceText = decodeTextBytes(buf).text
      const linked = rewriteMarkdownLocalDocLinks({
        markdown: sourceText,
        sourceFilePath: canonicalPath,
        resolveDocId: (targetPath) => {
          const canonTarget = path.resolve(targetPath)
          const cycleHit = visitedByPath.get(canonTarget)
          if (cycleHit) return cycleHit
          return importSingleFile(targetPath, false)?.id ?? null
        }
      })
      const bundled = bundleMarkdownLocalImages({
        markdown: linked.markdown,
        sourceFilePath: canonicalPath,
        docId,
        filesDir: paths.filesDir
      })
      fs.writeFileSync(absArchivePath, bundled.markdown, 'utf8')
    } else {
      fs.writeFileSync(absArchivePath, buf)
    }

    let record: DocumentRecord
    try {
      let title = path.basename(filePath, path.extname(filePath)) || '未命名文档'
      let epubCoverBytes: Buffer | null = null
      if (format === 'epub') {
        const parsed = extractAndArchiveEpub({
          epubBuffer: buf,
          docId,
          filesDir: paths.filesDir
        })
        if (parsed.title) title = parsed.title
        epubCoverBytes = parsed.coverBytes
      }
      record = db.insertDocument({
        id: docId,
        title,
        format,
        filePath: relArchivePath,
        fileHash
      })
      if (epubCoverBytes) {
        const coverPng = convertEpubCoverToPng(epubCoverBytes)
        if (coverPng) {
          try {
            db.setDocumentCover(docId, coverPng)
          } catch {
            // cover extraction is best-effort
          }
        }
      }
    } catch (err) {
      fs.rmSync(absArchivePath, { force: true })
      fs.rmSync(path.join(paths.filesDir, `${docId}-assets`), { recursive: true, force: true })
      throw err
    }
    return record
  }

  for (const filePath of files) {
    try {
      const record = importSingleFile(filePath, true)
      if (record) imported.push(record)
    } catch (err) {
      skipped.push({
        filePath,
        reason: err instanceof Error ? err.message : String(err)
      })
    }
  }

  return { imported, skipped }
}

export interface RegisterIpcDeps {
  db: LibraryDatabase
  paths: AppPaths
  settingsStore: SettingsStore
  llm: LlmGateway
  assetCache: SiteAssetCacheManager
  getMainWindow: () => BrowserWindow | null
  onRendererReady: () => void
  onThemeChanged?: (theme: 'light' | 'dark', paperBgPreset: import('../shared/types').PaperBgPreset) => void
  onCloseBehaviorChanged?: (closeBehavior: CloseBehavior) => void
  onPrepareForUpdateQuit?: () => void
}

export function registerIpcHandlers(deps: RegisterIpcDeps): void {
  const {
    db,
    paths,
    settingsStore,
    llm,
    assetCache,
    getMainWindow,
    onRendererReady,
    onThemeChanged,
    onCloseBehaviorChanged,
    onPrepareForUpdateQuit
  } = deps

  const pluginManager = new PluginManager(paths.pluginsDir, settingsStore, llm)
  const resolveSiteProxy = (url: string) => session.defaultSession.resolveProxy(url)
  const syncAbortControllers = new Map<string, AbortController>()
  async function importSite(source: { directory: string } | { url: string }, activity?: (event: SiteImportActivity) => void, signal?: AbortSignal) {
    const [{ importSiteSource }, { createElectronSiteBrowser }] = await Promise.all([
      import('./sites/siteTasks'),
      import('./sites/siteBrowser')
    ])
    const browser = 'url' in source ? createElectronSiteBrowser(resolveSiteProxy, signal) : null
    try {
      const id = await importSiteSource(source, paths, site => {
        const win = getMainWindow()
        if (win && !win.isDestroyed()) win.webContents.send('site:progress', site)
      }, resolveSiteProxy, activity, signal, {
        profiles: pluginManager.listEnabledSiteProfiles(),
        renderPage: browser?.render,
        lazyAssets: 'url' in source
      })
      return db.listDocSites(id)[0]
    } finally {
      await browser?.dispose()
    }
  }
  ipcMain.handle('site:resync', async (_e, siteId: string) => {
    await assetCache.cancelSiteCache(siteId)
    const [{ resyncSite }, { createElectronSiteBrowser }] = await Promise.all([
      import('./sites/siteTasks'),
      import('./sites/siteBrowser')
    ])
    const abortCtrl = new AbortController()
    syncAbortControllers.set(siteId, abortCtrl)
    const browser = createElectronSiteBrowser(resolveSiteProxy, abortCtrl.signal)
    try {
      await resyncSite(siteId, paths, resolveSiteProxy, {
        profiles: pluginManager.listEnabledSiteProfiles(),
        renderPage: browser.render
      })
      const site = db.listDocSites(siteId)[0]
      getMainWindow()?.webContents.send('site:progress', site)
      return site
    } finally {
      syncAbortControllers.delete(siteId)
      await browser.dispose()
    }
  })
  ipcMain.handle('site:cancel', async (_e, siteId: string) => {
    const { cancelSiteSync } = await import('./sites/siteTasks')
    cancelSiteSync(siteId)
    syncAbortControllers.get(siteId)?.abort(new Error('同步已取消'))
  })
  ipcMain.handle('site:cache-assets', (_e, siteId: string) => assetCache.cacheSiteAssets(siteId))
  ipcMain.handle('site:cancel-cache', (_e, siteId: string) => assetCache.cancelSiteCache(siteId))
  ipcMain.handle('site:delete-summary', (_e, id: string) => db.getSiteDeleteSummary(id))
  ipcMain.handle('site:delete', async (_e, id: string) => {
    const { cancelSiteSync, waitForSiteWriters } = await import('./sites/siteTasks')
    cancelSiteSync(id)
    syncAbortControllers.get(id)?.abort(new Error('文档站已删除'))
    await assetCache.cancelSiteCache(id, 150)
    await waitForSiteWriters()
    const cleanup = db.deleteSiteRecords(id)
    void cleanupSiteFilesAsync(cleanup)
  })
  ipcMain.handle('site:list', () => db.listDocSites())
  ipcMain.handle('site:pages', (_e, siteId: string) => db.listSitePages(siteId))
  ipcMain.handle('site:nav-trail', (_e, siteId: string, docId: string, fragment: string) => db.siteNavTrail(siteId, docId, fragment))
  ipcMain.handle('site:nav-children', (_e, siteId: string, parent: number | null) => db.siteNavChildren(siteId, parent))
  ipcMain.handle('site:neighbors', (_e, id: string) => db.siteNeighbors(id))
  ipcMain.handle('site:search', (_e, siteId: string, query: string, limit?: number) =>
    db.searchSiteChunks(siteId, query, limit)
  )
  ipcMain.handle('site:toc-summary', (_e, siteId: string, query?: string) =>
    db.getSiteTocSummary(siteId, query)
  )
  const urlImports = new Map<string, AbortController>()
  ipcMain.handle('site:cancel-import', ({ sender }, requestId: string) => {
    urlImports.get(`${sender.id}:${requestId}`)?.abort(new Error('已取消添加'))
  })
  ipcMain.handle('site:import-url', async ({ sender }, url: string, requestId: string) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('请输入 HTTP(S) 文档站地址')
    const key = `${sender.id}:${requestId}`
    if (urlImports.has(key)) throw new Error('该导入任务已存在')
    const controller = transferableAbortController()
    urlImports.set(key, controller)
    try {
      return await importSite({ url }, event => {
        if (!sender.isDestroyed()) sender.send('site:import-activity', requestId, event)
      }, controller.signal)
    } catch (error) {
      if (controller.signal.aborted && error === controller.signal.reason) return null
      throw error
    } finally { urlImports.delete(key) }
  })
  ipcMain.handle('doc:get', (_e, id: string) => db.getDocument(id))

  const updateInstaller = new DesktopUpdateInstaller({
    openPath: (filePath) => shell.openPath(filePath),
    prepareForQuit: () => {
      if (onPrepareForUpdateQuit) onPrepareForUpdateQuit()
      else app.quit()
    },
    onStateChange: (state) => {
      const win = getMainWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send('app:update-state', state)
      }
    }
  })

  ipcMain.handle('doc:list', () => db.listDocuments())

  ipcMain.handle('doc:open-dialog', async () => {
    const win = getMainWindow()
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '导入本地学习资料',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '支持的学习文档', extensions: ['pdf', 'md', 'markdown', 'docx', 'txt', 'epub'] },
        { name: 'PDF 文档', extensions: ['pdf'] },
        { name: 'Markdown / 纯文本', extensions: ['md', 'markdown', 'txt'] },
        { name: 'Word 文档', extensions: ['docx'] },
        { name: 'EPUB 电子书', extensions: ['epub'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { imported: [], skipped: [] } satisfies ImportResult
    }
    return importLocalFiles(result.filePaths, db, paths)
  })

  // A picked folder and a dropped folder must produce the same library items.
  async function importPaths(rawPaths: string[]): Promise<ImportResult> {
    const ordinary: string[] = []
    const result: ImportResult = { imported: [], skipped: [], siteCount: 0 }
    for (const input of rawPaths ?? []) {
      if (!fs.existsSync(path.join(input, 'index.html')) || !['searchindex.js', 'sitemap.xml'].some(index => fs.existsSync(path.join(input, index)))) {
        ordinary.push(input)
        continue
      }
      try { await importSite({ directory: input }); result.siteCount!++ }
      catch (error) { result.skipped.push({ filePath: input, reason: String(error) }) }
    }
    const files = importLocalFiles(ordinary, db, paths)
    return { ...result, imported: files.imported, skipped: [...result.skipped, ...files.skipped] }
  }
  ipcMain.handle('doc:import-paths', (_e, rawPaths: string[]) => importPaths(rawPaths))
  ipcMain.handle('doc:open-folder', async () => {
    const options: OpenDialogOptions = { title: '选择文件夹', properties: ['openDirectory'] }
    const win = getMainWindow()
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? { imported: [], skipped: [] } : importPaths(result.filePaths)
  })

  ipcMain.handle('doc:import-sample', () => {
    const buf = Buffer.from(SAMPLE_DOCUMENT_CONTENT, 'utf8')
    const fileHash = crypto.createHash('sha256').update(buf).digest('hex')
    const existing = db.findDocumentByHash(fileHash)
    if (existing) {
      db.touchDocument(existing.id)
      return db.getDocument(existing.id) ?? existing
    }
    const docId = crypto.randomUUID()
    const relPath = path.join('files', `${docId}.md`)
    fs.writeFileSync(path.join(paths.rootDir, relPath), buf)
    return db.insertDocument({
      id: docId,
      title: SAMPLE_DOCUMENT_TITLE,
      format: 'md',
      filePath: relPath,
      fileHash
    })
  })

  ipcMain.handle('doc:read-file', (_e, docId: string) => {
    const doc = db.getDocument(docId)
    if (!doc || !doc.filePath) {
      throw new Error('文档不存在或缺少归档文件')
    }
    const absPath = path.isAbsolute(doc.filePath)
      ? doc.filePath
      : path.join(paths.rootDir, doc.filePath)
    if (!fs.existsSync(absPath)) {
      throw new Error(`本地归档文件已丢失: ${absPath}`)
    }
    if (doc.format === 'epub') {
      ensureEpubArchiveExtracted(docId, absPath, paths.filesDir)
      const bookJsonPath = path.join(paths.filesDir, `${docId}-assets`, 'book.json')
      if (!fs.existsSync(bookJsonPath)) {
        throw new Error('EPUB 解析失败，无法读取电子书内容')
      }
      return new Uint8Array(fs.readFileSync(bookJsonPath))
    }
    return new Uint8Array(fs.readFileSync(absPath))
  })

  ipcMain.handle('doc:read-cover', (_e, docId: string, coverId: string, owner?: ShelfOwner) => {
    const png = db.readDocumentCover(docId, coverId, owner)
    return png ? `data:image/png;base64,${Buffer.from(png).toString('base64')}` : null
  })

  ipcMain.handle('doc:choose-cover', async (_e, docId: string, owner?: ShelfOwner) => {
    if (!(owner === 'site' ? db.listDocSites(docId)[0] : db.getDocument(docId))) throw new Error('未找到文档')
    const options: OpenDialogOptions = {
      title: '选择封面图片',
      properties: ['openFile'],
      filters: [{ name: '封面图片（PNG、JPEG）', extensions: ['png', 'jpg', 'jpeg'] }]
    }
    const win = getMainWindow()
    const { canceled, filePaths } = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (canceled || !filePaths[0]) return null

    const file = await fs.promises.open(filePaths[0], 'r')
    try {
      const { size } = await file.stat()
      if (size > MAX_COVER_FILE_BYTES) throw new Error('封面图片不能超过 20 MB')
      const bytes = Buffer.alloc(size)
      const { bytesRead } = await file.read(bytes, 0, size, 0)
      const image = nativeImage.createFromBuffer(bytes.subarray(0, bytesRead))
      if (image.isEmpty()) throw new Error('无法读取图片，请选择有效的 PNG 或 JPEG 文件')
      const { width, height } = image.getSize()
      const scale = Math.min(1, MAX_COVER_WIDTH / width, MAX_COVER_HEIGHT / height)
      const cover = scale === 1 ? image : image.resize({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
        quality: 'best'
      })
      return db.setDocumentCover(docId, cover.toPNG(), owner)
    } finally {
      await file.close()
    }
  })

  ipcMain.handle('doc:reset-cover', (_e, docId: string, owner?: ShelfOwner) => db.resetDocumentCover(docId, owner))

  ipcMain.handle('doc:set-favorite', (_e, docId: string, isFavorite: boolean, owner?: ShelfOwner) => {
    db.setDocumentFavorite(docId, isFavorite, owner)
  })

  ipcMain.handle('doc:rename', (_e, docId: string, title: string, owner?: ShelfOwner) => db.renameDocument(docId, title, owner))

  ipcMain.handle('doc:mark-opened', (_e, docId: string) => {
    return db.markDocumentOpened(docId)
  })

  ipcMain.handle('reading:record-interval', (_e, docId: string, start: number, end: number) => {
    if (typeof docId === 'string') db.recordReadingInterval(docId, start, end)
  })

  ipcMain.handle('reading:list-days', (_e, month: string) => {
    return typeof month === 'string' ? db.listReadingDays(month) : []
  })

  ipcMain.handle('doc:get-chunks', (_e, docId: string) => {
    return db.getChunks(docId)
  })

  ipcMain.handle('doc:save-chunks', (_e, docId: string, chunks: DocChunkInput[]) => {
    db.replaceChunks(docId, chunks)
  })

  ipcMain.handle('doc:pdf-index-next-page', (_e, docId: string) => db.getPdfIndexNextPage(docId))

  ipcMain.handle('doc:pdf-index-append', (_e, docId: string, firstPage: number, pages: string[], totalPages: number) =>
    db.appendPdfIndexBatch(docId, firstPage, pages, totalPages))

  ipcMain.handle('doc:pdf-outline-context', (_e, docId: string) => db.getTutorChunks(docId, true, 6_000))

  ipcMain.handle('doc:search-chunks', (_e, docId: string, query: string, limit?: number) => {
    return db.searchChunks(docId, query, limit ?? 3)
  })

  ipcMain.handle(
    'doc:update-scroll',
    (_e, docId: string, scrollPos: number, pdfPage?: number, readingPercent?: number) => {
      db.updateScrollPos(docId, scrollPos, pdfPage, readingPercent)
    }
  )

  ipcMain.handle('doc:update-outline', (_e, docId: string, outlineMd: string) => {
    db.updateOutline(docId, outlineMd)
  })

  ipcMain.handle('doc:delete', (_e, docId: string) => {
    db.deleteDocument(docId)
  })

  ipcMain.handle('capture:save', (_e, dataUrl: string) => {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
    if (!match) {
      throw new Error('无效的 PNG 截图数据')
    }
    const captureId = crypto.randomUUID()
    const relPath = path.join('captures', `${captureId}.png`).replace(/\\/g, '/')
    const absPath = path.join(paths.capturesDir, `${captureId}.png`)
    fs.writeFileSync(absPath, Buffer.from(match[1], 'base64'))
    return relPath
  })

  ipcMain.handle('capture:page-region', async (_e, rect: PageRegionRect) => {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) {
      throw new Error('主窗口不可用，无法截取画面')
    }
    const x = Math.max(0, Math.round(rect.x))
    const y = Math.max(0, Math.round(rect.y))
    const width = Math.max(1, Math.round(rect.width))
    const height = Math.max(1, Math.round(rect.height))
    const img = await win.webContents.capturePage({ x, y, width, height })
    const png = img.toPNG()
    const captureId = crypto.randomUUID()
    const relPath = path.join('captures', `${captureId}.png`).replace(/\\/g, '/')
    const absPath = path.join(paths.capturesDir, `${captureId}.png`)
    fs.writeFileSync(absPath, png)
    return {
      imagePath: relPath,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`
    }
  })

  ipcMain.handle('note:list', (_e, docId: string) => db.listNotes(docId))
  ipcMain.handle('note:create', (_e, input: CreateNoteInput) => db.createNote(input))
  ipcMain.handle('note:update', (_e, input: UpdateNoteInput) => db.updateNote(input))
  ipcMain.handle('note:delete', (_e, noteId: string) => db.deleteNote(noteId))

  ipcMain.handle('note:export', async (_e, docId: string) => {
    const doc = db.getDocument(docId)
    if (!doc) throw new Error('未找到文档')
    const notes = db.listNotes(docId)
    const defaultName = `${sanitizeFilename(doc.title)}-MoonBeam-notes.md`
    const defaultPath = path.join(paths.exportsDir, defaultName)
    const win = getMainWindow()
    const saveRes = await dialog.showSaveDialog(win ?? undefined!, {
      title: '导出 Markdown 笔记',
      defaultPath,
      filters: [{ name: 'Markdown 文件', extensions: ['md'] }]
    })
    if (saveRes.canceled || !saveRes.filePath) {
      return { canceled: true }
    }
    writeNotesExportFile(saveRes.filePath, paths.rootDir, doc, notes)
    return { canceled: false, filePath: saveRes.filePath }
  })

  const tutor = new TutorChat(db, llm, settingsStore)
  ipcMain.handle('chat:sessions', (_e, id: string, owner?: ShelfOwner) => db.listChatSessions(id, owner))
  ipcMain.handle('chat:create', (_e, id: string, owner?: ShelfOwner) => db.createChatSession(id, owner))
  ipcMain.handle('chat:archive', (_e, sessionId: string, archived: boolean) => {
    tutor.abortSession(sessionId)
    db.setChatSessionArchived(sessionId, archived)
  })
  ipcMain.handle('chat:delete', (_e, sessionId: string) => {
    tutor.abortSession(sessionId, false)
    db.deleteChatSession(sessionId)
  })
  ipcMain.handle('chat:list', (_e, sessionId: string) => db.listChatMessages(sessionId))
  ipcMain.handle('chat:start', (event, req: TutorRequest) => {
    const sender = event.sender
    const abort = () => tutor.abort(req.requestId)
    sender.once('destroyed', abort)
    void tutor.start(req, (message) => {
      if (!sender.isDestroyed()) sender.send('llm:stream-event', message)
    }).finally(() => sender.removeListener('destroyed', abort))
  })

  ipcMain.handle('settings:get', () => settingsStore.getPublicSettings())
  ipcMain.handle('settings:save', (_e, patch: AppSettingsUpdate) => {
    const updated = settingsStore.saveSettings(patch)
    if (patch.theme !== undefined || patch.paperBgPreset !== undefined) {
      onThemeChanged?.(updated.theme, updated.paperBgPreset)
    }
    if (patch.closeBehavior !== undefined) {
      onCloseBehaviorChanged?.(updated.closeBehavior)
    }
    return updated
  })
  ipcMain.handle('settings:test-llm', (_e, override?: AppSettingsUpdate) =>
    llm.testConnection(override)
  )
  ipcMain.handle('settings:fetch-llm-models', (_e, override?: AppSettingsUpdate) =>
    llm.fetchModels(override)
  )
  ipcMain.handle('settings:open-data-dir', async () => {
    await shell.openPath(paths.rootDir)
  })
  ipcMain.handle('settings:get-data-dir', () => paths.rootDir)
  ipcMain.handle('app:get-version', () => app.getVersion())

  ipcMain.handle('app:check-updates', async (_e, force = false) => {
    const currentVersion = app.getVersion()
    const currentSettings = settingsStore.getPublicSettings()
    if (!force) {
      if (!currentSettings.autoCheckUpdates) {
        return {
          status: 'up-to-date',
          currentVersion,
          checkedAt: currentSettings.lastUpdateCheckAt,
          skippedByCooldown: true
        }
      }
      // #69: no multi-hour cooldown on silent startup checks — the HEAD /releases/latest
      // probe costs no API quota, and suppressing it would hide a fresh update badge
      // for hours after every app restart.
    }
    const result = await checkLatestRelease({
      currentVersion,
      platform: process.platform,
      arch: process.arch
    })
    if (result.status !== 'error') {
      settingsStore.saveSettings({ lastUpdateCheckAt: result.checkedAt })
    }
    return result
  })

  ipcMain.handle('app:get-update-state', () => updateInstaller.getState())
  ipcMain.handle('app:download-update', (_e, asset: ReleaseAssetInfo, version?: string) =>
    updateInstaller.download(asset, version)
  )
  ipcMain.handle('app:cancel-update-download', () => {
    updateInstaller.cancelDownload()
  })
  ipcMain.handle('app:install-update', () => updateInstaller.install())

  const CONTRIBUTORS_CACHE_TTL_MS = 10 * 60 * 1000
  let cachedContributors: { list: ContributorInfo[]; fetchedAt: number; fromNetwork: boolean } | null =
    null
  ipcMain.handle('app:get-contributors', async () => {
    if (
      cachedContributors &&
      cachedContributors.fromNetwork &&
      Date.now() - cachedContributors.fetchedAt < CONTRIBUTORS_CACHE_TTL_MS
    ) {
      return cachedContributors.list
    }
    const fetched = await fetchRepoContributors({ currentVersion: app.getVersion() })
    cachedContributors = {
      list: fetched.list,
      fetchedAt: Date.now(),
      fromNetwork: fetched.fromNetwork
    }
    return fetched.list
  })

  ipcMain.handle('plugin:list', () => pluginManager.listInstalled())
  ipcMain.handle('plugin:read-bundle', (_e, pluginId: string) =>
    pluginManager.readBundle(pluginId)
  )
  ipcMain.handle('plugin:read-cover', (_e, pluginId: string, marketplace: boolean) =>
    pluginManager.readPluginCover(pluginId, marketplace)
  )
  ipcMain.handle('plugin:marketplace-index', () => pluginManager.fetchMarketplaceIndex())
  ipcMain.handle('plugin:install-marketplace', (_e, entry: MarketplacePluginEntry) =>
    pluginManager.installFromMarketplace(entry)
  )
  ipcMain.handle('plugin:install-github', (_e, repoInput: string) =>
    pluginManager.installFromGithubRepo(repoInput)
  )
  ipcMain.handle('plugin:install-local-dialog', async () => {
    const win = getMainWindow()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择本地插件压缩包 (.zip)',
      filters: [{ name: 'MoonBeam 插件包', extensions: ['zip'] }],
      properties: ['openFile']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    return pluginManager.installFromZipFile(res.filePaths[0], 'local')
  })
  ipcMain.handle('plugin:set-enabled', (_e, pluginId: string, enabled: boolean) =>
    pluginManager.setEnabled(pluginId, enabled)
  )
  ipcMain.handle('plugin:uninstall', (_e, pluginId: string) =>
    pluginManager.uninstall(pluginId)
  )
  ipcMain.handle('plugin:check-updates', (_e, pluginId?: string) =>
    pluginManager.checkPluginUpdates({ pluginId })
  )
  ipcMain.handle('plugin:update', (_e, pluginId: string) =>
    pluginManager.updateInstalledPlugin(pluginId)
  )
  ipcMain.handle('plugin:get-config', (_e, pluginId: string) =>
    pluginManager.getConfig(pluginId)
  )
  ipcMain.handle('plugin:save-config', (_e, pluginId: string, data: Record<string, unknown>) => {
    pluginManager.saveConfig(pluginId, data)
  })
  ipcMain.handle(
    'plugin:http-fetch',
    (
      _e,
      pluginId: string,
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string }
    ) => pluginManager.proxyFetch(pluginId, url, init)
  )
  ipcMain.handle(
    'plugin:ai-complete',
    (
      _e,
      pluginId: string,
      prompt: string,
      options?: { systemPrompt?: string; useFastModel?: boolean }
    ) => pluginManager.proxyAiComplete(pluginId, prompt, options)
  )

  ipcMain.handle('llm:stream-start', (event, req: LlmStreamRequest) => {
    void llm.streamChat(req, (ev) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('llm:stream-event', ev)
      }
    })
  })

  ipcMain.handle('llm:stream-abort', (_e, requestId: string) => {
    const saved = tutor.abort(requestId)
    llm.abort(requestId)
    return saved
  })

  ipcMain.handle('shell:open-external', async (_e, rawUrl: string) => {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      await shell.openExternal(rawUrl)
    }
  })

  ipcMain.handle('window:toggle-fullscreen', () => {
    const win = getMainWindow()
    if (!win) return false
    const next = !win.isFullScreen()
    win.setFullScreen(next)
    return next
  })

  ipcMain.handle('window:minimize', () => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) win.minimize()
  })

  ipcMain.handle('window:toggle-maximize', () => {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return false
    if (win.isMaximized()) {
      win.unmaximize()
      return false
    }
    win.maximize()
    return true
  })

  ipcMain.handle('window:close', () => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) win.close()
  })

  ipcMain.handle('window:is-maximized', () => {
    const win = getMainWindow()
    return Boolean(win && !win.isDestroyed() && win.isMaximized())
  })

  ipcMain.handle('app:renderer-ready', () => {
    onRendererReady()
  })
}
