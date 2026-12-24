import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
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
  PluginAiRequestOptions,
  PluginHttpFetchInit,
  ReleaseAssetInfo,
  ShelfOwner,
  TutorRequest,
  UpdateNoteInput
} from '../shared/types'
import { decodeTextBytes } from '../shared/textEncoding'
import { detectImageMime } from './sites/siteImage'
import {
  archiveComicFolder,
  buildAndWriteCbzManifest,
  ComicManifestCache,
  computeFolderComicHash,
  copyFileAndHashSha256,
  isComicImageDirectory,
  readOrRebuildComicManifest
} from './comicArchive'
import { saveWithFileAssociations } from './fileAssociations'
import { ComicAuthStore } from './comicAuthStore'
import { ComicRemoteService } from './comicRemoteService'
import type { LibraryDatabase } from './db'
import { registerSiteIpc } from './sites/siteIpc'
import { sanitizeFilename, writeNotesExportFile } from './exporter'
import type { LlmGateway } from './llm'
import { extractAndArchiveEpub, isEpubArchiveCurrent } from './epubArchive'
import { bundleMarkdownLocalImages, rewriteMarkdownLocalDocLinks } from './markdownAssets'
import { getDataDirInfo, getDefaultDataDir, type AppPaths } from './paths'
import { inspectDataDirTarget, migrateOrSwitchDataDir } from './dataDirMigration'
import { PluginManager } from './pluginManager'
import type {
  ComicImportUrlOptions,
  CustomComicSourceInput,
  DataDirChangeMode,
  DataDirChangeOptions,
  DataDirChangeResult,
  OpdsLibraryInput,
  SuwayomiServerInput
} from '../shared/types'
import { SAMPLE_DOCUMENT_CONTENT, SAMPLE_DOCUMENT_TITLE } from './sampleDoc'
import type { SettingsStore } from './settings'
import type { SiteAssetCacheManager } from './sites/siteAssetCache'
import { TutorChat } from './tutorChat'
import { checkLatestRelease, fetchRepoContributors } from './updater'
import { DesktopUpdateInstaller } from './updateInstaller'

const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.md', '.markdown', '.docx', '.txt', '.epub', '.cbz', '.zip'])
const MAX_COVER_FILE_BYTES = 20 * 1024 * 1024
const MAX_COVER_WIDTH = 540
const MAX_COVER_HEIGHT = 800

async function pickAndResizeCoverPng(win: BrowserWindow | null): Promise<Buffer | null> {
  const options: OpenDialogOptions = {
    title: '选择封面图片',
    properties: ['openFile'],
    filters: [{ name: '封面图片（PNG、JPEG、WebP）', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
  }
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
    if (image.isEmpty()) throw new Error('无法读取图片，请选择有效的 PNG、JPEG 或 WebP 文件')
    const { width, height } = image.getSize()
    const scale = Math.min(1, MAX_COVER_WIDTH / width, MAX_COVER_HEIGHT / height)
    const cover = scale === 1 ? image : image.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'best'
    })
    return cover.toPNG()
  } finally {
    await file.close()
  }
}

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
    case '.cbz':
    case '.zip':
      return 'comic'
    default:
      return null
  }
}

function convertImageCoverToPng(coverBytes: Buffer): Uint8Array | null {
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

function saveBestEffortCover(db: LibraryDatabase, docId: string, coverBytes: Buffer | null): void {
  if (!coverBytes) return
  const coverPng = convertImageCoverToPng(coverBytes)
  if (!coverPng) return
  try {
    db.setDocumentCover(docId, coverPng)
  } catch {
    // cover extraction is best-effort
  }
}

function importComicFolderPath(
  folderPath: string,
  db: LibraryDatabase,
  paths: AppPaths
): DocumentRecord {
  const fileHash = computeFolderComicHash(folderPath)
  const existing = db.findDocumentByHash(fileHash)
  if (existing) {
    db.touchDocument(existing.id)
    return db.getDocument(existing.id) ?? existing
  }

  const docId = crypto.randomUUID()
  const assetsDir = path.join(paths.filesDir, `${docId}-assets`)
  try {
    const { coverBytes } = archiveComicFolder(folderPath, docId, paths.filesDir)
    const title = path.basename(path.resolve(folderPath)) || '未命名漫画'
    const relPath = path.join('files', `${docId}-assets`, 'comic.json')
    const record = db.insertDocument({
      id: docId,
      title,
      format: 'comic',
      filePath: relPath,
      fileHash
    })
    saveBestEffortCover(db, docId, coverBytes)
    return record
  } catch (err) {
    fs.rmSync(assetsDir, { recursive: true, force: true })
    throw err
  }
}

async function importComicArchiveFile(
  filePath: string,
  db: LibraryDatabase,
  paths: AppPaths
): Promise<DocumentRecord> {
  const docId = crypto.randomUUID()
  const ext = path.extname(filePath).toLowerCase() || '.cbz'
  const relArchivePath = path.join('files', `${docId}${ext}`)
  const absArchivePath = path.join(paths.rootDir, relArchivePath)
  const assetsDir = path.join(paths.filesDir, `${docId}-assets`)

  const fileHash = await copyFileAndHashSha256(filePath, absArchivePath)
  const existing = db.findDocumentByHash(fileHash)
  if (existing) {
    fs.rmSync(absArchivePath, { force: true })
    if (existing.filePath) {
      try {
        readOrRebuildComicManifest(existing.id, existing.filePath, paths.rootDir, paths.filesDir)
      } catch {
        // best-effort manifest rebuild on re-import
      }
    }
    db.touchDocument(existing.id)
    return db.getDocument(existing.id) ?? existing
  }

  try {
    const { coverBytes } = buildAndWriteCbzManifest(absArchivePath, docId, paths.filesDir)
    const title = path.basename(filePath, path.extname(filePath)) || '未命名文档'
    const record = db.insertDocument({
      id: docId,
      title,
      format: 'comic',
      filePath: relArchivePath,
      fileHash
    })
    saveBestEffortCover(db, docId, coverBytes)
    return record
  } catch (err) {
    fs.rmSync(absArchivePath, { force: true })
    fs.rmSync(assetsDir, { recursive: true, force: true })
    throw err
  }
}

export async function importLocalFiles(
  pathsInput: string[],
  db: LibraryDatabase,
  paths: AppPaths
): Promise<ImportResult> {
  const imported: DocumentRecord[] = []
  const skipped: Array<{ filePath: string; reason: string }> = []
  const nonComicDirTargets: string[] = []

  for (const target of pathsInput) {
    if (fs.existsSync(target) && fs.statSync(target).isDirectory() && isComicImageDirectory(target)) {
      try {
        imported.push(importComicFolderPath(target, db, paths))
      } catch (err) {
        skipped.push({
          filePath: target,
          reason: err instanceof Error ? err.message : String(err)
        })
      }
    } else {
      nonComicDirTargets.push(target)
    }
  }

  const files = collectFilesRecursively(nonComicDirTargets)

  if (files.length === 0 && imported.length === 0 && skipped.length === 0 && pathsInput.length > 0) {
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
    if (!format || format === 'comic') {
      if (isPrimary && !format) skipped.push({ filePath, reason: '不支持的文件格式' })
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
      saveBestEffortCover(db, docId, epubCoverBytes)
    } catch (err) {
      fs.rmSync(absArchivePath, { force: true })
      fs.rmSync(path.join(paths.filesDir, `${docId}-assets`), { recursive: true, force: true })
      throw err
    }
    return record
  }

  for (const filePath of files) {
    try {
      const ext = path.extname(filePath).toLowerCase()
      const record = extToFormat(ext) === 'comic'
        ? await importComicArchiveFile(filePath, db, paths)
        : importSingleFile(filePath, true)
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
  comicCache?: ComicManifestCache
  pluginManager?: PluginManager
  comicAuthStore?: ComicAuthStore
  comicRemoteService?: ComicRemoteService
  getMainWindow: () => BrowserWindow | null
  onRendererReady: () => void
  onThemeChanged?: (theme: 'light' | 'dark', paperBgPreset: import('../shared/types').PaperBgPreset) => void
  onCloseBehaviorChanged?: (closeBehavior: CloseBehavior) => void
  onPrepareForUpdateQuit?: () => void
  onRelaunchApp?: () => void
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
    onPrepareForUpdateQuit,
    onRelaunchApp
  } = deps
  const comicCache = deps.comicCache ?? new ComicManifestCache(8)
  let dataDirMigrating = false

  const pluginManager = deps.pluginManager ?? new PluginManager(paths.pluginsDir, settingsStore, llm)
  const comicAuthStore = deps.comicAuthStore ?? new ComicAuthStore(paths.pluginsDir)
  const comicRemoteService =
    deps.comicRemoteService ??
    new ComicRemoteService({
      db,
      paths,
      authStore: comicAuthStore,
      pluginManager,
      comicCache,
      resolveProxy: (url) => session.defaultSession.resolveProxy(url),
      onProgress: (ev) => {
        const win = getMainWindow()
        if (win && !win.isDestroyed()) {
          win.webContents.send('comic:cache-progress', ev)
        }
      }
    })
  registerSiteIpc({ db, paths, assetCache, pluginManager, getMainWindow })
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
  ipcMain.handle('shelf-group:list', () => db.listShelfGroups())
  ipcMain.handle('shelf-group:create', (_e, name: string) => db.createShelfGroup(name))
  ipcMain.handle('shelf-group:rename', (_e, groupId: string, name: string) => db.renameShelfGroup(groupId, name))
  ipcMain.handle('shelf-group:delete', (_e, groupId: string) => db.deleteShelfGroup(groupId))
  ipcMain.handle('shelf-group:reorder', (_e, groupIds: string[]) => db.reorderShelfGroups(groupIds))
  ipcMain.handle('shelf-group:set-item-groups', (_e, itemId: string, groupIds: string[], owner: ShelfOwner = 'document') =>
    db.setItemShelfGroups(itemId, groupIds, owner)
  )
  ipcMain.handle('shelf-group:read-cover', (_e, groupId: string, coverId: string) => {
    const png = db.readShelfGroupCover(groupId, coverId)
    return png ? `data:image/png;base64,${Buffer.from(png).toString('base64')}` : null
  })
  ipcMain.handle('shelf-group:choose-cover', async (_e, groupId: string) => {
    if (!db.listShelfGroups().some((group) => group.id === groupId)) throw new Error('分组不存在')
    const png = await pickAndResizeCoverPng(getMainWindow())
    return png ? db.setShelfGroupCover(groupId, png) : null
  })
  ipcMain.handle('shelf-group:reset-cover', (_e, groupId: string) => db.resetShelfGroupCover(groupId))

  ipcMain.handle('doc:open-dialog', async () => {
    const win = getMainWindow()
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '导入本地学习资料',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '支持的学习文档', extensions: ['pdf', 'md', 'markdown', 'docx', 'txt', 'epub', 'cbz', 'zip'] },
        { name: 'PDF 文档', extensions: ['pdf'] },
        { name: 'Markdown / 纯文本', extensions: ['md', 'markdown', 'txt'] },
        { name: 'Word 文档', extensions: ['docx'] },
        { name: 'EPUB 电子书', extensions: ['epub'] },
        { name: '漫画压缩包 (CBZ)', extensions: ['cbz', 'zip'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { imported: [], skipped: [] } satisfies ImportResult
    }
    return importLocalFiles(result.filePaths, db, paths)
  })

  ipcMain.handle('doc:import-comic-folder', async () => {
    const win = getMainWindow()
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '导入漫画图片文件夹',
      properties: ['openDirectory', 'multiSelections']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { imported: [], skipped: [] } satisfies ImportResult
    }
    const imported: DocumentRecord[] = []
    const skipped: Array<{ filePath: string; reason: string }> = []
    for (const folderPath of result.filePaths) {
      try {
        imported.push(importComicFolderPath(folderPath, db, paths))
      } catch (err) {
        skipped.push({
          filePath: folderPath,
          reason: err instanceof Error ? err.message : String(err)
        })
      }
    }
    return { imported, skipped } satisfies ImportResult
  })

  ipcMain.handle('doc:import-paths', (_e, rawPaths: string[]) => {
    return importLocalFiles(rawPaths ?? [], db, paths)
  })

  ipcMain.handle('doc:read-comic-manifest', (_e, docId: string) => {
    const doc = db.getDocument(docId)
    if (!doc || doc.format !== 'comic') {
      throw new Error('漫画不存在')
    }
    return comicCache.get(docId, doc.filePath, paths.rootDir, paths.filesDir)
  })

  ipcMain.handle('comic:list-sources', () => comicRemoteService.listSources())
  ipcMain.handle('comic:get-auth-meta', (_e, sourceId: string) => comicRemoteService.getAuthMeta(sourceId))
  ipcMain.handle('comic:save-auth', (_e, sourceId: string, values: Record<string, string>) =>
    comicRemoteService.saveAuth(sourceId, values)
  )
  ipcMain.handle('comic:import-url', (_e, url: string, sourceId?: string, options?: ComicImportUrlOptions) =>
    comicRemoteService.importComicUrl(url, sourceId, options)
  )
  ipcMain.handle('opds:list-libraries', () => comicRemoteService.listOpdsLibraries())
  ipcMain.handle('opds:save-library', (_e, input: OpdsLibraryInput) => comicRemoteService.saveOpdsLibrary(input))
  ipcMain.handle('opds:delete-library', (_e, libraryId: string) => comicRemoteService.deleteOpdsLibrary(libraryId))
  ipcMain.handle('opds:browse-catalog', (_e, libraryId: string, feedUrl?: string) =>
    comicRemoteService.browseOpdsCatalog(libraryId, feedUrl)
  )
  ipcMain.handle('opds:fetch-thumbnail', (_e, libraryId: string, thumbnailUrl: string) =>
    comicRemoteService.fetchOpdsThumbnail(libraryId, thumbnailUrl)
  )
  ipcMain.handle('suwayomi:list-servers', () => comicRemoteService.listSuwayomiServers())
  ipcMain.handle('suwayomi:save-server', (_e, input: SuwayomiServerInput) => comicRemoteService.saveSuwayomiServer(input))
  ipcMain.handle('suwayomi:delete-server', (_e, serverId: string) => comicRemoteService.deleteSuwayomiServer(serverId))
  ipcMain.handle('suwayomi:test-server', (_e, input: SuwayomiServerInput) => comicRemoteService.testSuwayomiServer(input))
  ipcMain.handle('suwayomi:list-sources', (_e, serverId: string, forceRefresh?: boolean) => comicRemoteService.listSuwayomiServerSources(serverId, Boolean(forceRefresh)))
  ipcMain.handle('suwayomi:browse', (_e, serverId: string, sourceId: string, tabId: 'popular' | 'latest', page?: number) =>
    comicRemoteService.browseSuwayomiServer(serverId, sourceId, tabId, page)
  )
  ipcMain.handle('suwayomi:search', (_e, serverId: string, query: string, sourceId?: string | null, page?: number) =>
    comicRemoteService.searchSuwayomiServer(serverId, query, sourceId, page)
  )
  ipcMain.handle('suwayomi:fetch-thumbnail', (_e, serverId: string, imageUrl: string) =>
    comicRemoteService.fetchSuwayomiThumbnail(serverId, imageUrl)
  )
  ipcMain.handle('comic:list-custom-sources', () => comicRemoteService.listCustomComicSources())
  ipcMain.handle('comic:save-custom-source', (_e, input: CustomComicSourceInput) =>
    comicRemoteService.saveCustomComicSource(input)
  )
  ipcMain.handle('comic:toggle-custom-source', (_e, sourceId: string, enabled: boolean) =>
    comicRemoteService.toggleCustomComicSource(sourceId, enabled)
  )
  ipcMain.handle('comic:delete-custom-source', (_e, sourceId: string) =>
    comicRemoteService.deleteCustomComicSource(sourceId)
  )
  ipcMain.handle('comic:import-custom-sources-url', (_e, url: string) =>
    comicRemoteService.importCustomComicSourcesFromUrl(url)
  )
  ipcMain.handle('comic:import-custom-sources-json', (_e, rawText: string) =>
    comicRemoteService.importCustomComicSourcesFromJson(rawText)
  )
  ipcMain.handle('comic:browse-source', (_e, sourceId: string, tabId: string, page?: number) =>
    comicRemoteService.browseComicSource(sourceId, tabId, page)
  )
  ipcMain.handle('comic:search-sources', (_e, query: string, sourceId?: string | null, page?: number) =>
    comicRemoteService.searchComicSources(query, sourceId, page)
  )
  ipcMain.handle('comic:preview-series', (_e, url: string, sourceId?: string, options?: { authScopeId?: string }) =>
    comicRemoteService.previewComicSeries(url, sourceId, options)
  )
  ipcMain.handle('comic:fetch-source-thumbnail', (_e, sourceId: string, imageUrl: string) =>
    comicRemoteService.fetchComicSourceThumbnail(sourceId, imageUrl)
  )
  ipcMain.handle('comic:sync', (_e, docId: string) => comicRemoteService.syncComicSource(docId))
  ipcMain.handle('comic:ensure-chapter-pages', (_e, docId: string, chapterId: string) =>
    comicRemoteService.ensureComicChapterPages(docId, chapterId)
  )
  ipcMain.handle('comic:download-chapters', (_e, docId: string, chapterIds?: string[]) =>
    comicRemoteService.downloadChapters(docId, chapterIds)
  )
  ipcMain.handle('comic:cancel-download', (_e, docId: string) => comicRemoteService.cancelDownload(docId))
  ipcMain.handle('comic:clear-cache', (_e, docId: string) => comicRemoteService.clearCache(docId))
  ipcMain.handle('comic:cache-stats', (_e, docId: string) => comicRemoteService.getCacheStats(docId))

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
    if (doc.format === 'comic') {
      throw new Error('漫画文档不支持通过 doc:read-file 整包读取，请使用漫画索引接口。')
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
    if (!png) return null
    let mime = detectImageMime(png)
    if (!mime && png.length >= 12 && png[4] === 0x66 && png[5] === 0x74 && png[6] === 0x79 && png[7] === 0x70) {
      mime = 'image/avif'
    }
    return `data:${mime ?? 'image/png'};base64,${Buffer.from(png).toString('base64')}`
  })

  ipcMain.handle('doc:choose-cover', async (_e, docId: string, owner?: ShelfOwner) => {
    if (!(owner === 'site' ? db.listDocSites(docId)[0] : db.getDocument(docId))) throw new Error('未找到文档')
    const png = await pickAndResizeCoverPng(getMainWindow())
    return png ? db.setDocumentCover(docId, png, owner) : null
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

  ipcMain.handle('doc:delete', async (_e, docId: string) => {
    await comicRemoteService.cancelDownload(docId, 500)
    comicCache.invalidate(docId)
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
  ipcMain.handle('settings:save', async (_e, patch: AppSettingsUpdate) => {
    const updated = await saveWithFileAssociations(settingsStore, patch)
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

  const runDataDirChange = async (options: DataDirChangeOptions): Promise<DataDirChangeResult> => {
    if (dataDirMigrating) return { ok: false, error: '数据目录正在迁移，请稍候。' }
    dataDirMigrating = true
    let relaunching = false
    try {
      const info = getDataDirInfo()
      const result = await migrateOrSwitchDataDir({
        currentDir: paths.rootDir,
        defaultDir: info.defaultDir,
        targetDir: options.targetDir,
        mode: options.mode,
        cleanupOldData: options.cleanupOldData,
        backupExisting: options.backupExisting,
        isEnvOverride: info.isEnvOverride,
        envVarName: info.envVarName,
        sourceDocCount: db.getDocumentCount(),
        beforeCloseDb: async () => {
          assetCache.cancelAll()
          comicRemoteService.cancelAll()
          const { waitForSiteWriters } = await import('./sites/siteTasks')
          await waitForSiteWriters()
        },
        closeDb: () => db.checkpointAndClose(),
        reopenDb: () => db.reopen()
      })
      if (result.ok && onRelaunchApp) {
        relaunching = true
        setTimeout(() => onRelaunchApp(), 250)
      }
      return { ...result, restarted: result.ok && Boolean(onRelaunchApp) }
    } finally {
      if (!relaunching) dataDirMigrating = false
    }
  }

  ipcMain.handle('settings:get-data-dir-info', () => getDataDirInfo())
  ipcMain.handle('settings:choose-data-dir', async () => {
    const win = getMainWindow()
    const options: OpenDialogOptions = {
      title: '选择数据存放目录',
      properties: ['openDirectory', 'createDirectory']
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  ipcMain.handle('settings:inspect-data-dir', (_e, targetDir: string) => {
    const info = getDataDirInfo()
    return inspectDataDirTarget({
      currentDir: paths.rootDir,
      defaultDir: info.defaultDir,
      targetDir,
      isEnvOverride: info.isEnvOverride,
      envVarName: info.envVarName
    })
  })
  ipcMain.handle('settings:change-data-dir', (_e, options: DataDirChangeOptions) => runDataDirChange(options))
  ipcMain.handle(
    'settings:reset-data-dir',
    (_e, options?: { mode?: DataDirChangeMode; cleanupOldData?: boolean; backupExisting?: boolean }) =>
      runDataDirChange({
        targetDir: getDefaultDataDir(),
        mode: options?.mode ?? 'migrate',
        cleanupOldData: options?.cleanupOldData,
        backupExisting: options?.backupExisting
      })
  )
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
    (_e, pluginId: string, url: string, init?: PluginHttpFetchInit) =>
      pluginManager.proxyFetch(pluginId, url, init)
  )
  ipcMain.handle(
    'plugin:ai-complete',
    (_e, pluginId: string, prompt: string, options?: PluginAiRequestOptions) =>
      pluginManager.proxyAiComplete(pluginId, prompt, options)
  )
  ipcMain.handle(
    'plugin:ai-stream-start',
    (
      event,
      pluginId: string,
      requestId: string,
      prompt: string,
      options?: PluginAiRequestOptions
    ) =>
      pluginManager.proxyAiStreamStart(pluginId, requestId, prompt, options, (ev) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('plugin:ai-stream-event', ev)
        }
      })
  )
  ipcMain.handle('plugin:ai-stream-abort', (_e, requestId: string) => {
    pluginManager.proxyAiStreamAbort(requestId)
  })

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
