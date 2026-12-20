import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { createServer } from 'vite'

function createModuleLoader() {
  return createServer({
    configFile: false,
    plugins: [{
      name: 'test-electron-stub',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'electron') return '\0test-electron'
        return null
      },
      load(id) {
        if (id === '\0test-electron') {
          return `
            export const app = { getVersion: () => '1.0.0', getPath: () => '' };
            export const BrowserWindow = class {};
            export const dialog = {};
            export const ipcMain = {
              _handlers: new Map(),
              handle(ch, fn) { this._handlers.set(ch, fn) }
            };
            export const safeStorage = { isEncryptionAvailable: () => false };
            export const nativeImage = {};
            export const shell = {};
            export const net = null;
          `
        }
        return null
      }
    }],
    ssr: { noExternal: ['electron'] },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null }
  })
}

test('comicSort performs numeric natural sorting, filters unsafe entries, and groups multi-chapter directories', async () => {
  const server = await createModuleLoader()
  try {
    const {
      compareComicPaths,
      buildComicStructure,
      guessComicMime,
      isSafeComicEntryPath
    } = await server.ssrLoadModule('/src/shared/comicSort.ts')

    assert.equal(guessComicMime('001.JPG'), 'image/jpeg')
    assert.equal(guessComicMime('spread.webp'), 'image/webp')
    assert.equal(guessComicMime('notes.txt'), null)
    assert.equal(isSafeComicEntryPath('__MACOSX/._001.jpg'), false)
    assert.equal(isSafeComicEntryPath('.hidden/001.jpg'), false)
    assert.equal(isSafeComicEntryPath('../escape.png'), false)
    assert.equal(isSafeComicEntryPath('C:\\comic\\01.jpg'), false)
    assert.equal(isSafeComicEntryPath('第2话/10.png'), true)

    const unsorted = [
      '第10话/10.jpg',
      '第2话/10.jpg',
      '第2话/2.jpg',
      '第2话/1.jpg',
      '第10话/2.jpg'
    ]
    assert.deepEqual([...unsorted].sort(compareComicPaths), [
      '第2话/1.jpg',
      '第2话/2.jpg',
      '第2话/10.jpg',
      '第10话/2.jpg',
      '第10话/10.jpg'
    ])

    const structured = buildComicStructure(
      [
        { relPath: '第10话/10.jpg', mime: 'image/jpeg' },
        { relPath: '第2话/2.jpg', mime: 'image/jpeg' },
        { relPath: '第2话/1.jpg', mime: 'image/jpeg' }
      ],
      (entry) => ({ kind: 'file', relPath: `pages/${entry.relPath}` })
    )
    assert.equal(structured.chapters.length, 2)
    assert.deepEqual(
      structured.chapters.map((c) => ({ title: c.title, startPage: c.startPage, pageCount: c.pageCount })),
      [
        { title: '第2话', startPage: 1, pageCount: 2 },
        { title: '第10话', startPage: 3, pageCount: 1 }
      ]
    )
    assert.equal(structured.pages[0].index, 1)
    assert.equal(structured.pages[2].chapterId, structured.chapters[1].id)

    // Single wrapper folder collapses into 1 implicit chapter
    const flat = buildComicStructure(
      [
        { relPath: 'OneVolume/002.png', mime: 'image/png' },
        { relPath: 'OneVolume/001.png', mime: 'image/png' }
      ],
      (entry) => ({ kind: 'file', relPath: entry.relPath })
    )
    assert.equal(flat.chapters.length, 1)
    assert.equal(flat.pages.map((p) => p.name).join(','), '001.png,002.png')
  } finally {
    await server.close()
  }
})

test('comicLayout builds strip/single/double spreads, isolates wide spreads, and maps RTL/LTR steps', async () => {
  const server = await createModuleLoader()
  try {
    const {
      detectWideSpread,
      inferDefaultComicPrefs,
      buildComicSpreads,
      findSpreadIndexForPage,
      stepComicSpread
    } = await server.ssrLoadModule('/src/shared/comicLayout.ts')
    const {
      getStoredComicPrefs,
      resolveComicPrefs,
      saveComicPrefs
    } = await server.ssrLoadModule('/src/renderer/src/engine/comicPrefs.ts')
    const { calculateReadingPercent } = await server.ssrLoadModule('/src/renderer/src/engine/readingPercent.ts')

    assert.equal(detectWideSpread(1600, 1200), true)
    assert.equal(detectWideSpread(800, 1200), false)
    assert.equal(detectWideSpread(0, 100), false)
    assert.equal(detectWideSpread(undefined, 100), false)

    assert.equal(inferDefaultComicPrefs([{ width: 800, height: 3000 }, { width: 800, height: 2400 }]).mode, 'strip')
    assert.equal(inferDefaultComicPrefs([{ width: 900, height: 1300 }]).mode, 'single')
    assert.deepEqual(inferDefaultComicPrefs([]), {
      mode: 'single',
      direction: 'rtl',
      singleCover: true,
      fitMode: 'contain'
    })

    const pages = [
      { index: 1, chapterId: 'ch-1', name: '01.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p1' } },
      { index: 2, chapterId: 'ch-1', name: '02.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p2' } },
      { index: 3, chapterId: 'ch-1', name: '03.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p3' } },
      { index: 4, chapterId: 'ch-1', name: '04_wide.jpg', mime: 'image/jpeg', width: 1800, height: 1300, locator: { kind: 'file', relPath: 'p4' } },
      { index: 5, chapterId: 'ch-1', name: '05.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p5' } },
      { index: 6, chapterId: 'ch-1', name: '06.jpg', mime: 'image/jpeg', width: 900, height: 1300, locator: { kind: 'file', relPath: 'p6' } }
    ]

    assert.deepEqual(buildComicSpreads([], { mode: 'double', direction: 'rtl', singleCover: true }), [])
    assert.equal(buildComicSpreads(pages, { mode: 'single', direction: 'rtl', singleCover: true }).length, 6)

    const rtlSpreads = buildComicSpreads(pages, { mode: 'double', direction: 'rtl', singleCover: true })
    assert.deepEqual(
      rtlSpreads.map((s) => s.displayPages.map((p) => p.index)),
      [[1], [3, 2], [4], [6, 5]]
    )
    assert.equal(findSpreadIndexForPage(rtlSpreads, 3), 1)
    assert.equal(stepComicSpread(2, 'left', rtlSpreads, 'rtl'), 4)
    assert.equal(stepComicSpread(4, 'right', rtlSpreads, 'rtl'), 2)
    assert.equal(stepComicSpread(1, 'next', rtlSpreads, 'rtl'), 2)
    assert.equal(stepComicSpread(1, 'prev', rtlSpreads, 'rtl'), 1)

    const finalRtlSpread = rtlSpreads[findSpreadIndexForPage(rtlSpreads, 5)]
    assert.equal(calculateReadingPercent(Math.max(...finalRtlSpread.pageNumbers), pages.length), 100)

    const ltrSpreads = buildComicSpreads(pages, { mode: 'double', direction: 'ltr', singleCover: false })
    assert.deepEqual(
      ltrSpreads.map((s) => s.displayPages.map((p) => p.index)),
      [[1, 2], [3], [4], [5, 6]]
    )
    assert.equal(stepComicSpread(1, 'right', ltrSpreads, 'ltr'), 3)
    assert.equal(stepComicSpread(5, 'right', ltrSpreads, 'ltr'), 5)

    const origLS = globalThis.localStorage
    const store = new Map()
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) }
    }
    try {
      assert.equal(getStoredComicPrefs('c1'), null)
      const initial = resolveComicPrefs('c1', [{ width: 800, height: 2200 }])
      assert.equal(initial.mode, 'strip')
      saveComicPrefs('c1', { mode: 'double', direction: 'ltr', singleCover: false, fitMode: 'contain' })
      assert.deepEqual(resolveComicPrefs('c1', [{ width: 800, height: 2200 }]), {
        mode: 'double',
        direction: 'ltr',
        singleCover: false,
        fitMode: 'contain'
      })

      // Invalid/corrupted stored JSON falls back cleanly
      store.set('moonbeam:comic-prefs:v1', '{bad json')
      assert.equal(getStoredComicPrefs('c1'), null)
      store.set('moonbeam:comic-prefs:v1', JSON.stringify({ c1: { mode: 'invalid' } }))
      assert.equal(getStoredComicPrefs('c1'), null)
    } finally {
      if (origLS === undefined) delete globalThis.localStorage
      else globalThis.localStorage = origLS
    }
  } finally {
    await server.close()
  }
})

test('comicArchive parses Stored+Deflate CBZ with GBK names, rejects fake RAR/encrypted/traversal, reads pages by offset, and archives folders', async () => {
  const server = await createModuleLoader()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-arch-'))
  try {
    const {
      buildAndWriteCbzManifest,
      readCbzPageBytes,
      archiveComicFolder,
      isComicImageDirectory,
      readOrRebuildComicManifest,
      copyFileAndHashSha256,
      ComicManifestCache
    } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { buildNotesMarkdown } = await server.ssrLoadModule('/src/main/exporter.ts')

    function makeZip(entries) {
      const locals = []
      const centrals = []
      let offset = 0
      for (const e of entries) {
        const nameBuf = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8')
        const raw = e.data
        const method = e.deflate ? 8 : 0
        const comp = e.deflate ? zlib.deflateRawSync(raw) : raw
        const flags = e.flags ?? (e.gbk ? 0 : 0x0800)
        const lh = Buffer.alloc(30 + nameBuf.length)
        lh.writeUInt32LE(0x04034b50, 0)
        lh.writeUInt16LE(20, 4)
        lh.writeUInt16LE(flags, 6)
        lh.writeUInt16LE(method, 8)
        lh.writeUInt32LE(comp.length, 18)
        lh.writeUInt32LE(raw.length, 22)
        lh.writeUInt16LE(nameBuf.length, 26)
        nameBuf.copy(lh, 30)
        locals.push(lh, comp)

        const ch = Buffer.alloc(46 + nameBuf.length)
        ch.writeUInt32LE(0x02014b50, 0)
        ch.writeUInt16LE(20, 6)
        ch.writeUInt16LE(flags, 8)
        ch.writeUInt16LE(method, 10)
        ch.writeUInt32LE(comp.length, 20)
        ch.writeUInt32LE(raw.length, 24)
        ch.writeUInt16LE(nameBuf.length, 28)
        ch.writeUInt32LE(offset, 42)
        nameBuf.copy(ch, 46)
        centrals.push(ch)
        offset += lh.length + comp.length
      }
      const cd = Buffer.concat(centrals)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(entries.length, 8)
      eocd.writeUInt16LE(entries.length, 10)
      eocd.writeUInt32LE(cd.length, 12)
      eocd.writeUInt32LE(offset, 16)
      return Buffer.concat([...locals, cd, eocd])
    }

    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    const fakeWebp = Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 ', 'latin1')
    // GBK bytes for "第2话/01.png"
    const gbkName = Buffer.from([0xb5, 0xda, 0x32, 0xbb, 0xb0, 0x2f, 0x30, 0x31, 0x2e, 0x70, 0x6e, 0x67])
    const cbzBuf = makeZip([
      { name: '__MACOSX/._01.png', data: tinyPng },
      { name: '../escape.png', data: tinyPng },
      { name: 'Ch10/02.webp', data: fakeWebp, deflate: true },
      { name: gbkName, data: tinyPng, gbk: true, deflate: false }
    ])

    const filesDir = path.join(root, 'files')
    fs.mkdirSync(filesDir, { recursive: true })
    const srcCbz = path.join(root, 'sample.cbz')
    fs.writeFileSync(srcCbz, cbzBuf)
    const archivedCbz = path.join(filesDir, 'comic-1.cbz')
    const sha = await copyFileAndHashSha256(srcCbz, archivedCbz)
    assert.equal(sha.length, 64)

    const { manifest, coverBytes } = buildAndWriteCbzManifest(archivedCbz, 'comic-1', filesDir)
    assert.equal(manifest.pages.length, 2)
    assert.equal(manifest.chapters[0].title, '第2话')
    assert.equal(manifest.chapters[1].title, 'Ch10')
    assert.ok(coverBytes && coverBytes.equals(tinyPng))

    assert.equal(readCbzPageBytes(archivedCbz, manifest.pages[0]).equals(tinyPng), true)
    assert.equal(readCbzPageBytes(archivedCbz, manifest.pages[1]).equals(fakeWebp), true)

    // Delete comic.json -> auto rebuild
    fs.rmSync(path.join(filesDir, 'comic-1-assets', 'comic.json'))
    const rebuilt = readOrRebuildComicManifest('comic-1', 'files/comic-1.cbz', root, filesDir)
    assert.equal(rebuilt.pages.length, 2)

    const cache = new ComicManifestCache(2)
    const cached = cache.get('comic-1', 'files/comic-1.cbz', root, filesDir)
    assert.equal(cached.pages.length, 2)
    cache.invalidate('comic-1')

    // Reject fake RAR and encrypted archive
    const rarFile = path.join(filesDir, 'bad-rar.cbz')
    fs.writeFileSync(rarFile, Buffer.from('Rar!\x1a\x07\x00'))
    assert.throws(() => buildAndWriteCbzManifest(rarFile, 'bad-rar', filesDir), /RAR|ZIP/)

    const encFile = path.join(filesDir, 'enc.cbz')
    fs.writeFileSync(encFile, makeZip([{ name: '01.png', data: tinyPng, flags: 0x0001 }]))
    assert.throws(() => buildAndWriteCbzManifest(encFile, 'enc', filesDir), /加密/)

    // Folder comic detection & archiving + deletion cleanup
    const imgFolder = path.join(root, 'MyManga')
    fs.mkdirSync(path.join(imgFolder, 'Vol.1'), { recursive: true })
    fs.writeFileSync(path.join(imgFolder, 'Vol.1', '01.png'), tinyPng)
    fs.writeFileSync(path.join(imgFolder, 'Vol.1', '02.webp'), fakeWebp)
    assert.equal(isComicImageDirectory(imgFolder), true)

    const mixedFolder = path.join(root, 'Mixed')
    fs.mkdirSync(mixedFolder, { recursive: true })
    fs.writeFileSync(path.join(mixedFolder, '01.png'), tinyPng)
    fs.writeFileSync(path.join(mixedFolder, 'readme.md'), '# doc')
    assert.equal(isComicImageDirectory(mixedFolder), false)

    const folderRes = archiveComicFolder(imgFolder, 'comic-2', filesDir)
    assert.equal(folderRes.manifest.sourceKind, 'folder')
    assert.equal(folderRes.manifest.pages.length, 2)
    assert.equal(fs.existsSync(path.join(filesDir, 'comic-2-assets', folderRes.manifest.pages[0].locator.relPath)), true)

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    db.insertDocument({ id: 'comic-2', title: 'MyManga', format: 'comic', filePath: 'files/comic-2-assets/comic.json', fileHash: folderRes.fileHash })
    const exported = buildNotesMarkdown(
      { id: 'comic-2', title: 'MyManga', format: 'comic', filePath: 'files/comic-2-assets/comic.json', fileHash: folderRes.fileHash, outlineMd: null, lastScrollPos: 0, lastPdfPage: 1, readingPercent: 0, isFavorite: false, coverId: null, lastOpenedAt: null, createdAt: 1, updatedAt: 1 },
      [{ id: 'n1', docId: 'comic-2', quoteText: '台词', imagePath: null, contentMd: '笔记', highlightColor: 'amber', markStyle: 'highlight', anchor: { kind: 'comic', pageNumber: 2, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] }, createdAt: 1, updatedAt: 1 }]
    )
    assert.ok(exported.includes('第 2 页 · 漫画批注'))
    db.deleteDocument('comic-2')
    assert.equal(fs.existsSync(path.join(filesDir, 'comic-2-assets')), false)
    db.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('comicArchive hardens ZIP bounds, archive asset paths, oversized folders, and IPC cache invalidation', async () => {
  const server = await createModuleLoader()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moonbeam-comic-hardening-'))
  try {
    const {
      MAX_COMIC_PAGE_BYTES,
      parseCbzEntries,
      buildAndWriteCbzManifest,
      readCbzPageBytes,
      archiveComicFolder,
      isAllowedComicArchivePath,
      ComicManifestCache
    } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const { isAllowedMoonbeamAssetPath } = await server.ssrLoadModule('/src/main/markdownAssets.ts')
    const { LibraryDatabase } = await server.ssrLoadModule('/src/main/db.ts')
    const { registerIpcHandlers } = await server.ssrLoadModule('/src/main/ipc.ts')
    const { ipcMain } = await server.ssrLoadModule('electron')

    const filesDir = path.join(root, 'files')
    const capturesDir = path.join(root, 'captures')
    const exportsDir = path.join(root, 'exports')
    const pluginsDir = path.join(root, 'plugins')
    fs.mkdirSync(filesDir, { recursive: true })
    fs.mkdirSync(capturesDir, { recursive: true })
    fs.mkdirSync(exportsDir, { recursive: true })
    fs.mkdirSync(pluginsDir, { recursive: true })

    // 1. Archive path safety helper allows files/<id>.cbz|.zip while isAllowedMoonbeamAssetPath rejects top-level files
    assert.equal(isAllowedComicArchivePath(path.join(filesDir, 'doc-1.cbz'), filesDir), true)
    assert.equal(isAllowedComicArchivePath(path.join(filesDir, 'doc-1.ZIP'), filesDir), true)
    assert.equal(isAllowedComicArchivePath(path.join(filesDir, 'doc-1.md'), filesDir), false)
    assert.equal(isAllowedComicArchivePath(path.join(filesDir, 'sub', 'doc-1.cbz'), filesDir), false)
    assert.equal(isAllowedComicArchivePath(path.join(filesDir, 'doc-1-assets', 'inner.zip'), filesDir), false)
    assert.equal(isAllowedComicArchivePath(path.join(root, 'escape.cbz'), filesDir), false)
    assert.equal(isAllowedMoonbeamAssetPath(path.join(filesDir, 'doc-1.cbz'), capturesDir, filesDir), false)
    assert.equal(isAllowedMoonbeamAssetPath(path.join(filesDir, 'doc-md-1.md'), capturesDir, filesDir), false)

    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

    function buildCraftedZip({ name = '01.png', method = 0, cdCompressedSize, cdUncompressedSize, comment = Buffer.alloc(0), truncateCdBy = 0 }) {
      const nameBuf = Buffer.from(name, 'utf8')
      const comp = tinyPng
      const lh = Buffer.alloc(30 + nameBuf.length)
      lh.writeUInt32LE(0x04034b50, 0)
      lh.writeUInt16LE(20, 4)
      lh.writeUInt16LE(0x0800, 6)
      lh.writeUInt16LE(method, 8)
      lh.writeUInt32LE(comp.length, 18)
      lh.writeUInt32LE(tinyPng.length, 22)
      lh.writeUInt16LE(nameBuf.length, 26)
      nameBuf.copy(lh, 30)

      const ch = Buffer.alloc(46 + nameBuf.length)
      ch.writeUInt32LE(0x02014b50, 0)
      ch.writeUInt16LE(20, 6)
      ch.writeUInt16LE(0x0800, 8)
      ch.writeUInt16LE(method, 10)
      ch.writeUInt32LE(cdCompressedSize ?? comp.length, 20)
      ch.writeUInt32LE(cdUncompressedSize ?? tinyPng.length, 24)
      ch.writeUInt16LE(nameBuf.length, 28)
      ch.writeUInt32LE(0, 42)
      nameBuf.copy(ch, 46)

      const cdOffset = lh.length + comp.length
      const reportedCdLength = Math.max(0, ch.length - truncateCdBy)
      const eocd = Buffer.alloc(22 + comment.length)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(1, 8)
      eocd.writeUInt16LE(1, 10)
      eocd.writeUInt32LE(reportedCdLength, 12)
      eocd.writeUInt32LE(cdOffset, 16)
      eocd.writeUInt16LE(comment.length, 20)
      comment.copy(eocd, 22)
      return Buffer.concat([lh, comp, ch, eocd])
    }

    // 2. Stored (method === 0) compressedSize > MAX_COMIC_PAGE_BYTES rejected even if uncompressedSize lies
    const lyingStoredPath = path.join(filesDir, 'lying-stored.cbz')
    fs.writeFileSync(lyingStoredPath, buildCraftedZip({
      method: 0,
      cdCompressedSize: MAX_COMIC_PAGE_BYTES + 1,
      cdUncompressedSize: tinyPng.length
    }))
    assert.throws(() => parseCbzEntries(lyingStoredPath), /30MB|超过限制|安全上限/)

    const validSmallPath = path.join(filesDir, 'valid-small.cbz')
    fs.writeFileSync(validSmallPath, buildCraftedZip({ method: 0 }))
    assert.throws(() => readCbzPageBytes(validSmallPath, {
      index: 1,
      chapterId: 'ch-1',
      name: '01.png',
      mime: 'image/png',
      locator: {
        kind: 'zip',
        entryName: '01.png',
        localOffset: 0,
        compressedSize: MAX_COMIC_PAGE_BYTES + 1,
        uncompressedSize: tinyPng.length,
        method: 0
      }
    }), /30MB|超过限制|安全上限/)

    // Declared > 30MB uncompressedSize and non-PKZIP rejected
    const oversizedDeclaredPath = path.join(filesDir, 'oversized-declared.cbz')
    fs.writeFileSync(oversizedDeclaredPath, buildCraftedZip({
      method: 8,
      cdUncompressedSize: MAX_COMIC_PAGE_BYTES + 1
    }))
    assert.throws(() => parseCbzEntries(oversizedDeclaredPath), /30MB|超过限制/)

    const nonZipPath = path.join(filesDir, 'not-a-zip.cbz')
    fs.writeFileSync(nonZipPath, Buffer.from('NOT_A_ZIP_HEADER_1234567890'))
    assert.throws(() => parseCbzEntries(nonZipPath), /标准 ZIP/)

    // 3. EOCD search skips PK\x05\x06 inside ZIP comment, and truncated CD throws cleanly
    const commentWithSig = Buffer.concat([
      Buffer.from('comment-prefix-'),
      Buffer.from([0x50, 0x4b, 0x05, 0x06]),
      Buffer.alloc(24, 0xaa)
    ])
    const commentZipPath = path.join(filesDir, 'comment-sig.cbz')
    fs.writeFileSync(commentZipPath, buildCraftedZip({ comment: commentWithSig }))
    const commentEntries = parseCbzEntries(commentZipPath)
    assert.equal(commentEntries.length, 1)
    assert.equal(commentEntries[0].relPath, '01.png')

    const truncatedCdPath = path.join(filesDir, 'truncated-cd.cbz')
    fs.writeFileSync(truncatedCdPath, buildCraftedZip({ truncateCdBy: 10 }))
    assert.throws(() => parseCbzEntries(truncatedCdPath), /漫画压缩包中央目录已损坏或截断/)

    // Crafted trailing encrypted entry hidden inside cdSize beyond cdCount = 1
    {
      const name1 = Buffer.from('01.png', 'utf8')
      const lh = Buffer.alloc(30 + name1.length)
      lh.writeUInt32LE(0x04034b50, 0)
      lh.writeUInt16LE(20, 4)
      lh.writeUInt16LE(0x0800, 6)
      lh.writeUInt32LE(tinyPng.length, 18)
      lh.writeUInt32LE(tinyPng.length, 22)
      lh.writeUInt16LE(name1.length, 26)
      name1.copy(lh, 30)

      const makeCd = (nameBuf, flags) => {
        const ch = Buffer.alloc(46 + nameBuf.length)
        ch.writeUInt32LE(0x02014b50, 0)
        ch.writeUInt16LE(20, 6)
        ch.writeUInt16LE(flags, 8)
        ch.writeUInt32LE(tinyPng.length, 20)
        ch.writeUInt32LE(tinyPng.length, 24)
        ch.writeUInt16LE(nameBuf.length, 28)
        nameBuf.copy(ch, 46)
        return ch
      }
      const cd1 = makeCd(name1, 0x0800)
      const cd2 = makeCd(Buffer.from('02.png', 'utf8'), 0x0801)
      const cdAll = Buffer.concat([cd1, cd2])
      const cdOffset = lh.length + tinyPng.length
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(1, 8)
      eocd.writeUInt16LE(1, 10)
      eocd.writeUInt32LE(cdAll.length, 12)
      eocd.writeUInt32LE(cdOffset, 16)
      const hiddenEncPath = path.join(filesDir, 'hidden-trailing-enc.cbz')
      fs.writeFileSync(hiddenEncPath, Buffer.concat([lh, tinyPng, cdAll, eocd]))
      assert.throws(() => parseCbzEntries(hiddenEncPath), /加密/)
    }

    // Synthetic ZIP64 EOCD Record + Locator parsing
    {
      const nameBuf = Buffer.from('z64-01.png', 'utf8')
      const lh = Buffer.alloc(30 + nameBuf.length)
      lh.writeUInt32LE(0x04034b50, 0)
      lh.writeUInt16LE(45, 4)
      lh.writeUInt16LE(0x0800, 6)
      lh.writeUInt32LE(tinyPng.length, 18)
      lh.writeUInt32LE(tinyPng.length, 22)
      lh.writeUInt16LE(nameBuf.length, 26)
      nameBuf.copy(lh, 30)

      const ch = Buffer.alloc(46 + nameBuf.length)
      ch.writeUInt32LE(0x02014b50, 0)
      ch.writeUInt16LE(45, 6)
      ch.writeUInt16LE(0x0800, 8)
      ch.writeUInt32LE(tinyPng.length, 20)
      ch.writeUInt32LE(tinyPng.length, 24)
      ch.writeUInt16LE(nameBuf.length, 28)
      ch.writeUInt32LE(0, 42)
      nameBuf.copy(ch, 46)

      const cdOffset = lh.length + tinyPng.length
      const z64EocdOffset = cdOffset + ch.length
      const z64Eocd = Buffer.alloc(56)
      z64Eocd.writeUInt32LE(0x06064b50, 0)
      z64Eocd.writeBigUInt64LE(44n, 4)
      z64Eocd.writeUInt16LE(45, 12)
      z64Eocd.writeUInt16LE(45, 14)
      z64Eocd.writeBigUInt64LE(1n, 24)
      z64Eocd.writeBigUInt64LE(1n, 32)
      z64Eocd.writeBigUInt64LE(BigInt(ch.length), 40)
      z64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48)

      const z64Locator = Buffer.alloc(20)
      z64Locator.writeUInt32LE(0x07064b50, 0)
      z64Locator.writeUInt32LE(0, 4)
      z64Locator.writeBigUInt64LE(BigInt(z64EocdOffset), 8)
      z64Locator.writeUInt32LE(1, 16)

      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(0xffff, 8)
      eocd.writeUInt16LE(0xffff, 10)
      eocd.writeUInt32LE(0xffffffff, 12)
      eocd.writeUInt32LE(0xffffffff, 16)

      const z64Path = path.join(filesDir, 'zip64-valid.cbz')
      fs.writeFileSync(z64Path, Buffer.concat([lh, tinyPng, ch, z64Eocd, z64Locator, eocd]))
      const z64Entries = parseCbzEntries(z64Path)
      assert.equal(z64Entries.length, 1)
      assert.equal(z64Entries[0].relPath, 'z64-01.png')

      const badZ64Buf = Buffer.concat([lh, tinyPng, ch, z64Eocd, z64Locator, eocd])
      const badLocPos = z64EocdOffset + 56
      badZ64Buf.writeUInt32LE(0x12345678, badLocPos)
      const badZ64Path = path.join(filesDir, 'zip64-bad-locator.cbz')
      fs.writeFileSync(badZ64Path, badZ64Buf)
      assert.throws(() => parseCbzEntries(badZ64Path), /ZIP64/)
    }

    // 4. archiveComicFolder rejects oversized image (> MAX_COMIC_PAGE_BYTES) instead of skipping
    const oversizedFolder = path.join(root, 'OversizedFolder')
    fs.mkdirSync(oversizedFolder, { recursive: true })
    const bigImgPath = path.join(oversizedFolder, '01.png')
    fs.writeFileSync(bigImgPath, tinyPng)
    fs.truncateSync(bigImgPath, MAX_COMIC_PAGE_BYTES + 1)
    assert.throws(() => archiveComicFolder(oversizedFolder, 'comic-big', filesDir), /30MB|超过限制/)

    // 5. ComicManifestCache.invalidate reloads updated/rebuilt manifest & IPC wires cache + doc:read-file guard
    const validForIpcPath = path.join(filesDir, 'comic-ipc.cbz')
    fs.writeFileSync(validForIpcPath, buildCraftedZip({ method: 0 }))
    buildAndWriteCbzManifest(validForIpcPath, 'comic-ipc', filesDir)

    const manifestJsonPath = path.join(filesDir, 'comic-ipc-assets', 'comic.json')
    const cache = new ComicManifestCache(4)
    const firstRead = cache.get('comic-ipc', 'files/comic-ipc.cbz', root, filesDir)
    assert.equal(firstRead.pages.length, 1)

    const mutated = { ...firstRead, pages: [] }
    fs.writeFileSync(manifestJsonPath, JSON.stringify(mutated), 'utf8')
    assert.equal(cache.get('comic-ipc', 'files/comic-ipc.cbz', root, filesDir).pages.length, 1)
    cache.invalidate('comic-ipc')
    assert.equal(cache.get('comic-ipc', 'files/comic-ipc.cbz', root, filesDir).pages.length, 0)
    // Restore valid comic.json via invalidate + rebuild
    fs.rmSync(manifestJsonPath)
    cache.invalidate('comic-ipc')

    const db = new LibraryDatabase(path.join(root, 'library.db'), root)
    db.insertDocument({
      id: 'comic-ipc',
      title: 'IPC Comic',
      format: 'comic',
      filePath: 'files/comic-ipc.cbz',
      fileHash: 'h-comic-ipc'
    })
    ipcMain._handlers.clear()
    registerIpcHandlers({
      db,
      paths: {
        rootDir: root,
        dbPath: path.join(root, 'library.db'),
        filesDir,
        capturesDir,
        exportsDir,
        pluginsDir,
        settingsPath: path.join(root, 'settings.json')
      },
      settingsStore: { getPublicSettings: () => ({ theme: 'light', paperBgPreset: 'default', closeBehavior: 'tray' }) },
      llm: {},
      assetCache: { cancelAll() {} },
      comicCache: cache,
      getMainWindow: () => null,
      onRendererReady: () => {}
    })

    const readManifestHandler = ipcMain._handlers.get('doc:read-comic-manifest')
    const deleteHandler = ipcMain._handlers.get('doc:delete')
    const readFileHandler = ipcMain._handlers.get('doc:read-file')
    assert.ok(readManifestHandler && deleteHandler && readFileHandler)

    const viaIpc = await readManifestHandler({}, 'comic-ipc')
    assert.equal(viaIpc.pages.length, 1)
    // Mutate on-disk manifest while cached -> IPC serves cached version
    fs.writeFileSync(manifestJsonPath, JSON.stringify({ ...viaIpc, pages: [] }), 'utf8')
    assert.equal((await readManifestHandler({}, 'comic-ipc')).pages.length, 1)

    // doc:read-file rejects comic format instead of reading whole CBZ into memory
    assert.throws(() => readFileHandler({}, 'comic-ipc'), /漫画/)

    // doc:delete invalidates comicCache and removes document
    await deleteHandler({}, 'comic-ipc')
    assert.equal(db.getDocument('comic-ipc'), null)
    assert.throws(() => cache.get('comic-ipc', 'files/comic-ipc.cbz', root, filesDir))

    db.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    await server.close()
  }
})

test('Comic vision prompt specialization, asset protocol wiring, and Android native parity', async () => {
  const server = await createModuleLoader()
  try {
    const { buildVisionTranslateMessages } = await server.ssrLoadModule('/src/renderer/src/engine/prompts.ts')
    const {
      MAX_COMIC_PAGE_BYTES,
      MAX_COMIC_PAGES,
      MAX_COMIC_TOTAL_BYTES
    } = await server.ssrLoadModule('/src/main/comicArchive.ts')
    const {
      COMIC_IMAGE_EXTS,
      compareComicPaths,
      isSafeComicEntryPath
    } = await server.ssrLoadModule('/src/shared/comicSort.ts')
    const {
      detectWideSpread,
      buildComicSpreads,
      findSpreadIndexForPage,
      stepComicSpread
    } = await server.ssrLoadModule('/src/shared/comicLayout.ts')
    const { COMIC_ARCHIVE_VERSION } = await server.ssrLoadModule('/src/shared/types.ts')

    const comicMsgs = buildVisionTranslateMessages('海贼王 Vol.1', undefined, 'comic')
    assert.ok(comicMsgs[0].content.includes('漫画') && !comicMsgs[0].content.includes('LaTeX'))
    assert.ok(comicMsgs[1].content.includes('《海贼王 Vol.1》'))
    const styledComicMsgs = buildVisionTranslateMessages('海贼王 Vol.1', { translate: '保留敬语' }, 'comic')
    assert.ok(styledComicMsgs[0].content.includes('保留敬语'))

    const docMsgs = buildVisionTranslateMessages('Paper.pdf', undefined, 'pdf')
    assert.ok(docMsgs[0].content.includes('LaTeX'))

    // Edge cases for comicSort and comicLayout
    assert.equal(isSafeComicEntryPath('./Ch01\\Thumbs.db'), false)
    assert.equal(isSafeComicEntryPath('./Ch01\\desktop.ini'), false)
    assert.equal(isSafeComicEntryPath('./Ch01\\002.avif'), true)
    assert.deepEqual(['10.png', '002.png', '1.png'].sort(compareComicPaths), ['1.png', '002.png', '10.png'])

    assert.equal(detectWideSpread(Number.NaN, 1000), false)
    assert.equal(detectWideSpread(1200, Number.POSITIVE_INFINITY), false)
    assert.equal(findSpreadIndexForPage([], 1), -1)
    assert.equal(stepComicSpread(3, 'next', [], 'rtl'), 1)
    const singleSpread = buildComicSpreads(
      [{ index: 1, chapterId: 'ch-1', name: '01.png', mime: 'image/png', locator: { kind: 'file', relPath: 'p1' } }],
      { mode: 'single', direction: 'rtl', singleCover: true }
    )
    assert.equal(findSpreadIndexForPage(singleSpread, 99), 0)

    const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
    const mainTs = read('src/main/index.ts')
    const desktopComicMatch = mainTs.match(/const comicMatch = \/(.*)\/\.exec\(rel\)/)
    assert.ok(mainTs.includes("'.cbz'") && mainTs.includes('^files\\/comic\\/([^/]+)\\/(\\d+)$'))
    assert.ok(desktopComicMatch)

    const ipcTs = read('src/main/ipc.ts')
    assert.ok(ipcTs.includes("'doc:import-comic-folder'") && ipcTs.includes("'doc:read-comic-manifest'"))

    const preloadTs = read('src/preload/index.ts')
    assert.ok(preloadTs.includes('importComicFolder') && preloadTs.includes('readComicManifest'))

    const desktopReaderTsx = read('src/renderer/src/components/ComicReader.tsx')
    assert.ok(
      desktopReaderTsx.includes('moonbeam-asset://files/comic/') &&
      desktopReaderTsx.includes('buildComicSpreads') &&
      desktopReaderTsx.includes('resolveComicPrefs')
    )
    const desktopPopoverTsx = read('src/renderer/src/components/SelectionPopover.tsx')
    assert.ok(desktopPopoverTsx.includes('buildVisionTranslateMessages(docTitle, customPrompts, docFormat)'))

    const mobileReaderTsx = read('src/mobile/components/MobileComicReader.tsx')
    assert.ok(
      mobileReaderTsx.includes('moonbeam-asset://files/comic/') &&
      mobileReaderTsx.includes('buildComicSpreads') &&
      mobileReaderTsx.includes('resolveComicPrefs')
    )
    const mobileBarTsx = read('src/mobile/components/MobileSelectionBar.tsx')
    assert.ok(mobileBarTsx.includes('buildVisionTranslateMessages(docTitle, customPrompts, docFormat)'))

    const comicArchiveKt = read('android/app/src/main/java/com/moonbeam/reader/ComicArchive.kt')
    assert.ok(comicArchiveKt.includes('fun buildAndWriteCbzManifest(') && comicArchiveKt.includes('fun archiveSafFolder('))
    assert.ok(comicArchiveKt.includes(`const val COMIC_ARCHIVE_VERSION = ${COMIC_ARCHIVE_VERSION}`))
    assert.ok(comicArchiveKt.includes('const val MAX_COMIC_PAGE_BYTES = 30L * 1024L * 1024L') && MAX_COMIC_PAGE_BYTES === 30 * 1024 * 1024)
    assert.ok(comicArchiveKt.includes('const val MAX_COMIC_PAGES = 5000') && MAX_COMIC_PAGES === 5000)
    assert.ok(comicArchiveKt.includes('const val MAX_COMIC_TOTAL_BYTES = 2L * 1024L * 1024L * 1024L') && MAX_COMIC_TOTAL_BYTES === 2 * 1024 * 1024 * 1024)
    for (const ext of COMIC_IMAGE_EXTS) {
      assert.ok(comicArchiveKt.includes(`"${ext}"`), `ComicArchive.kt missing extension ${ext}`)
    }
    assert.ok(comicArchiveKt.includes('__MACOSX') && comicArchiveKt.includes('Thumbs.db') && comicArchiveKt.includes('desktop.ini'))

    const mainActKt = read('android/app/src/main/java/com/moonbeam/reader/MainActivity.kt')
    assert.ok(mainActKt.includes('files/comic/') && mainActKt.includes('"doc:import-comic-folder"') && mainActKt.includes('"doc:read-comic-manifest"') && mainActKt.includes('OpenDocumentTree'))
    const androidReMatch = mainActKt.match(/private val COMIC_ASSET_PATH_RE = Regex\("([^"]+)"\)/)
    assert.ok(androidReMatch)

    const desktopComicRe = new RegExp(desktopComicMatch[1].replace(/\\\//g, '/'))
    const androidComicRe = new RegExp(androidReMatch[1].replace(/\\\\/g, '\\'))
    for (const [sample, expectedMatch] of [
      ['files/comic/doc-123/1', true],
      ['files/comic/doc_abc/42', true],
      ['files/comic/doc-123/0', true],
      ['files/comic/a/b/1', false],
      ['files/comic/doc-123/page1', false],
      ['files/doc-123.cbz', false]
    ]) {
      assert.equal(desktopComicRe.test(sample), expectedMatch, `Desktop regex mismatch for ${sample}`)
      assert.equal(androidComicRe.test(sample), expectedMatch, `Android regex mismatch for ${sample}`)
    }

    const bridgeTs = read('src/mobile/nativeBridge.ts')
    assert.ok(bridgeTs.includes("'doc:import-comic-folder'") && bridgeTs.includes("'doc:read-comic-manifest'"))
  } finally {
    await server.close()
  }
})

test('Global default comic reading prefs: per-document prefs win, the saved default beats inference and source defaults, and corrupt or legacy defaults fall back cleanly', async () => {
  const server = await createModuleLoader()
  try {
    const { getDefaultComicPrefs, resolveComicPrefs, saveComicPrefs, saveDefaultComicPrefs } = await server.ssrLoadModule('/src/renderer/src/engine/comicPrefs.ts')
    const origLS = globalThis.localStorage
    const store = new Map()
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) }
    }
    try {
      assert.equal(getDefaultComicPrefs(), null)
      saveComicPrefs('c1', { mode: 'double', direction: 'ltr', singleCover: false, fitMode: 'contain' })
      assert.equal(getDefaultComicPrefs(), null, 'per-document saves never touch the global default')

      saveDefaultComicPrefs({ mode: 'single', direction: 'ltr', singleCover: false, fitMode: 'width' })
      assert.deepEqual(
        resolveComicPrefs('c2', [{ width: 800, height: 2200 }], { direction: 'rtl', mode: 'strip' }),
        { mode: 'single', direction: 'ltr', singleCover: false, fitMode: 'width' },
        'the global default overrides tall-image inference and source defaults'
      )
      assert.deepEqual(
        resolveComicPrefs('c1', [{ width: 800, height: 2200 }], { direction: 'rtl', mode: 'strip' }),
        { mode: 'double', direction: 'ltr', singleCover: false, fitMode: 'contain' },
        'a document keeps its own stored prefs over the global default'
      )

      store.set('moonbeam:comic-default-prefs:v1', JSON.stringify({ mode: 'single', direction: 'rtl', fitMode: 'contain' }))
      assert.equal(getDefaultComicPrefs().singleCover, true, 'legacy defaults without singleCover default it to true')

      store.set('moonbeam:comic-default-prefs:v1', '{corrupt')
      assert.equal(getDefaultComicPrefs(), null, 'corrupt defaults return null')
      assert.equal(resolveComicPrefs('c4', [{ width: 800, height: 2200 }]).mode, 'strip', 'corrupt defaults fall back to inference')

      store.set('moonbeam:comic-default-prefs:v1', JSON.stringify({ mode: 'invalid' }))
      assert.equal(getDefaultComicPrefs(), null, 'invalid defaults return null')
    } finally {
      if (origLS === undefined) delete globalThis.localStorage
      else globalThis.localStorage = origLS
    }
  } finally {
    await server.close()
  }
})

test('Global default comic prefs are wired into both readers, App, and the mobile reader reset', () => {
  const read = (file) => fs.readFileSync(path.resolve(file), 'utf8').replace(/\r\n/g, '\n')
  const mobileReader = read('src/mobile/components/MobileReader.tsx')
  const app = read('src/renderer/src/App.tsx')
  const mobileComicReader = read('src/mobile/components/MobileComicReader.tsx')
  const desktopComicReader = read('src/renderer/src/components/ComicReader.tsx')

  assert.ok(mobileReader.includes('saveDefaultComicPrefs(next)') && mobileReader.includes('saveComicPrefs(doc.id, next)'), 'mobile pref changes save the per-document and global defaults')
  assert.ok(/setComicPrefs\(null\)\n\s*setComicPrefsNonce\(0\)\n\s*setComicManifest\(null\)/.test(mobileReader), 'mobile reader resets prefs when the document changes')
  assert.ok(app.includes('saveComicPrefs(docId, next)') && app.includes('saveDefaultComicPrefs(next)'), 'desktop pref changes save the per-document and global defaults')
  assert.ok(mobileComicReader.includes('getDefaultComicPrefs() ? [] : await probePageDimensions(docId, loaded.pages)'), 'mobile skips page probing when a global default exists')
  assert.ok(desktopComicReader.includes('getDefaultComicPrefs() ? [] : await probePageDimensions(docId, loaded.pages)'), 'desktop skips page probing when a global default exists')
})
