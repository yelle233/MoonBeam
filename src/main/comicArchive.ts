import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { buildComicStructure, compareComicPaths, guessComicMime, isSafeComicEntryPath, normalizeComicPath } from '../shared/comicSort'
import { decodeTextBytes } from '../shared/textEncoding'
import { COMIC_ARCHIVE_VERSION } from '../shared/types'
import type { ComicManifest, ComicPage } from '../shared/types'
import { isPathInsideDir } from './markdownAssets'

export const MAX_COMIC_PAGE_BYTES = 30 * 1024 * 1024
export const MAX_COMIC_PAGES = 5000
export const MAX_COMIC_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

interface ZipCdEntry {
  relPath: string
  mime: string
  localOffset: number
  compressedSize: number
  uncompressedSize: number
  method: 0 | 8
}

export interface ComicFolderEntry {
  absPath: string
  relPath: string
  mime: string
  size: number
}

function readExactSync(fd: number, buf: Buffer, length: number, position: number): number {
  let totalRead = 0
  while (totalRead < length) {
    const n = fs.readSync(fd, buf, totalRead, length - totalRead, position + totalRead)
    if (n <= 0) break
    totalRead += n
  }
  return totalRead
}

function decodeZipName(nameBuf: Buffer, flags: number): string {
  if ((flags & 0x0800) !== 0) return nameBuf.toString('utf8')
  const utf8 = nameBuf.toString('utf8')
  if (!utf8.includes('\ufffd')) return utf8
  return decodeTextBytes(nameBuf).text
}

function readZipLocalPayload(fd: number, localOffset: number, compressedSize: number, method: number): Buffer {
  const lh = Buffer.alloc(30)
  const lhRead = readExactSync(fd, lh, 30, localOffset)
  if (lhRead < 30 || lh.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('漫画压缩包内部文件头已损坏')
  }
  const nameLen = lh.readUInt16LE(26)
  const extraLen = lh.readUInt16LE(28)
  const dataOffset = localOffset + 30 + nameLen + extraLen
  const maxCompressed = method === 0 ? MAX_COMIC_PAGE_BYTES : MAX_COMIC_PAGE_BYTES * 2
  if (!Number.isInteger(compressedSize) || compressedSize < 0 || compressedSize > maxCompressed) {
    throw new Error('单页压缩数据体积超过安全上限')
  }
  const compressed = Buffer.alloc(compressedSize)
  const totalRead = readExactSync(fd, compressed, compressedSize, dataOffset)
  if (totalRead < compressedSize) {
    throw new Error('漫画压缩包数据不完整')
  }
  if (method === 0) return compressed
  if (method === 8) return zlib.inflateRawSync(compressed, { maxOutputLength: MAX_COMIC_PAGE_BYTES })
  throw new Error(`不支持的 ZIP 压缩算法 (${method})`)
}

/** Stream-copy a file while computing its SHA-256 hex digest, removing partial output on failure. */
export function copyFileAndHashSha256(srcPath: string, destPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    const hash = crypto.createHash('sha256')
    const rs = fs.createReadStream(srcPath)
    const ws = fs.createWriteStream(destPath)
    let settled = false
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      rs.destroy()
      ws.destroy()
      fs.rmSync(destPath, { force: true })
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    rs.on('data', (chunk) => hash.update(chunk))
    rs.on('error', fail)
    ws.on('error', fail)
    ws.on('finish', () => {
      if (settled) return
      settled = true
      resolve(hash.digest('hex'))
    })
    rs.pipe(ws)
  })
}

/** Parse ZIP Central Directory image entries from a CBZ archive without inflating page payloads. */
export function parseCbzEntries(cbzAbsPath: string): ZipCdEntry[] {
  const stat = fs.statSync(cbzAbsPath)
  const fd = fs.openSync(cbzAbsPath, 'r')
  try {
    if (stat.size < 4) {
      throw new Error('无效的漫画包：文件过小')
    }
    const head = Buffer.alloc(Math.min(8, stat.size))
    readExactSync(fd, head, head.length, 0)
    if (head.subarray(0, 4).toString('latin1') === 'Rar!' || head.subarray(0, 2).toString('latin1') === '7z') {
      throw new Error('暂不支持 RAR/7z（包括改后缀的 .cbz），请转换为标准 ZIP/CBZ 后导入。')
    }
    if (stat.size < 22 || (head.readUInt32LE(0) !== 0x04034b50 && head.readUInt32LE(0) !== 0x06054b50)) {
      throw new Error('无效的漫画压缩包：文件头不是标准 ZIP 格式。')
    }

    const tailSize = Math.min(stat.size, 65536 + 22)
    const tailOffset = stat.size - tailSize
    const tail = Buffer.alloc(tailSize)
    readExactSync(fd, tail, tailSize, tailOffset)

    let eocdPos = -1
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tailSize) {
        eocdPos = i
        break
      }
    }
    if (eocdPos < 0) {
      throw new Error('无效的漫画包：找不到 ZIP 中央目录。')
    }

    const eocdFileOffset = tailOffset + eocdPos
    const eocdCdCount = tail.readUInt16LE(eocdPos + 10)
    const eocdCdSize = tail.readUInt32LE(eocdPos + 12)
    const eocdCdOffset = tail.readUInt32LE(eocdPos + 16)

    let cdCount: number
    let cdSize: number
    let cdOffset: number

    if (eocdCdCount === 0xffff || eocdCdSize === 0xffffffff || eocdCdOffset === 0xffffffff) {
      if (eocdFileOffset < 20) {
        throw new Error('无效的漫画包：ZIP64 中央目录定位信息缺失。')
      }
      const locatorFileOffset = eocdFileOffset - 20
      const locator = Buffer.alloc(20)
      if (readExactSync(fd, locator, 20, locatorFileOffset) < 20) {
        throw new Error('无效的漫画包：ZIP64 中央目录定位器已截断。')
      }
      if (locator.readUInt32LE(0) !== 0x07064b50) {
        throw new Error('无效的漫画包：找不到 ZIP64 中央目录定位器。')
      }
      const locatorDisk = locator.readUInt32LE(4)
      const zip64EocdOffsetBig = locator.readBigUInt64LE(8)
      const totalDisks = locator.readUInt32LE(16)
      if (locatorDisk !== 0 || (totalDisks !== 0 && totalDisks !== 1)) {
        throw new Error('暂不支持分卷压缩的漫画压缩包。')
      }
      if (zip64EocdOffsetBig > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('无效的漫画包：ZIP64 中央目录参数溢出。')
      }
      const zip64EocdOffset = Number(zip64EocdOffsetBig)
      if (zip64EocdOffset < 0 || locatorFileOffset - zip64EocdOffset < 56) {
        throw new Error('无效的漫画包：ZIP64 中央目录记录偏移异常。')
      }

      const zip64Eocd = Buffer.alloc(56)
      if (readExactSync(fd, zip64Eocd, 56, zip64EocdOffset) < 56) {
        throw new Error('无效的漫画包：ZIP64 中央目录记录已截断。')
      }
      if (zip64Eocd.readUInt32LE(0) !== 0x06064b50) {
        throw new Error('无效的漫画包：ZIP64 中央目录记录签名无效。')
      }
      const recordSizeBig = zip64Eocd.readBigUInt64LE(4)
      if (recordSizeBig < 44n || recordSizeBig > BigInt(locatorFileOffset - zip64EocdOffset - 12)) {
        throw new Error('无效的漫画包：ZIP64 中央目录记录长度异常。')
      }
      const diskNum = zip64Eocd.readUInt32LE(16)
      const cdStartDisk = zip64Eocd.readUInt32LE(20)
      if (diskNum !== 0 || cdStartDisk !== 0) {
        throw new Error('暂不支持分卷压缩的漫画压缩包。')
      }
      const z64CountBig = zip64Eocd.readBigUInt64LE(32)
      const z64SizeBig = zip64Eocd.readBigUInt64LE(40)
      const z64OffsetBig = zip64Eocd.readBigUInt64LE(48)
      if (
        z64CountBig > BigInt(Number.MAX_SAFE_INTEGER) ||
        z64SizeBig > BigInt(Number.MAX_SAFE_INTEGER) ||
        z64OffsetBig > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new Error('无效的漫画包：ZIP64 中央目录参数溢出。')
      }
      cdCount = Number(z64CountBig)
      cdSize = Number(z64SizeBig)
      cdOffset = Number(z64OffsetBig)
    } else {
      cdCount = eocdCdCount
      cdSize = eocdCdSize
      cdOffset = eocdCdOffset
    }

    if (cdOffset < 0 || cdSize < 0 || cdOffset > eocdFileOffset || cdSize > eocdFileOffset - cdOffset) {
      throw new Error('漫画压缩包中央目录偏移异常。')
    }
    const cdBuf = Buffer.alloc(cdSize)
    if (readExactSync(fd, cdBuf, cdSize, cdOffset) < cdSize) {
      throw new Error('漫画压缩包中央目录已损坏或截断。')
    }

    const images: ZipCdEntry[] = []
    let pos = 0
    let totalBytes = 0
    let e = 0
    while (e < cdCount || pos < cdBuf.length) {
      if (pos + 46 > cdBuf.length || cdBuf.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error('漫画压缩包中央目录已损坏或截断。')
      }
      const flags = cdBuf.readUInt16LE(pos + 8)
      const method = cdBuf.readUInt16LE(pos + 10)
      let compressedSize = cdBuf.readUInt32LE(pos + 20)
      let uncompressedSize = cdBuf.readUInt32LE(pos + 24)
      const nameLen = cdBuf.readUInt16LE(pos + 28)
      const extraLen = cdBuf.readUInt16LE(pos + 30)
      const commentLen = cdBuf.readUInt16LE(pos + 32)
      let localOffset = cdBuf.readUInt32LE(pos + 42)
      const entryEnd = pos + 46 + nameLen + extraLen + commentLen
      if (entryEnd > cdBuf.length) {
        throw new Error('漫画压缩包中央目录已损坏或截断。')
      }
      const nameBuf = cdBuf.subarray(pos + 46, pos + 46 + nameLen)
      if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
        const extraBuf = cdBuf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen)
        let ep = 0
        while (ep + 4 <= extraBuf.length) {
          const headerId = extraBuf.readUInt16LE(ep)
          const dataSize = extraBuf.readUInt16LE(ep + 2)
          ep += 4
          if (ep + dataSize > extraBuf.length) break
          if (headerId === 0x0001) {
            let zPos = ep
            if (uncompressedSize === 0xffffffff && zPos + 8 <= ep + dataSize) {
              const v = extraBuf.readBigUInt64LE(zPos)
              if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('无效的漫画包：ZIP64 参数溢出。')
              uncompressedSize = Number(v)
              zPos += 8
            }
            if (compressedSize === 0xffffffff && zPos + 8 <= ep + dataSize) {
              const v = extraBuf.readBigUInt64LE(zPos)
              if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('无效的漫画包：ZIP64 参数溢出。')
              compressedSize = Number(v)
              zPos += 8
            }
            if (localOffset === 0xffffffff && zPos + 8 <= ep + dataSize) {
              const v = extraBuf.readBigUInt64LE(zPos)
              if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('无效的漫画包：ZIP64 参数溢出。')
              localOffset = Number(v)
            }
            break
          }
          ep += dataSize
        }
      }
      pos = entryEnd
      e += 1

      if ((flags & 0x0001) !== 0) {
        throw new Error('暂不支持加密的漫画压缩包，请解密后导入。')
      }
      const rawName = decodeZipName(nameBuf, flags)
      if (!isSafeComicEntryPath(rawName)) continue
      const mime = guessComicMime(rawName)
      if (!mime) continue
      if (method !== 0 && method !== 8) continue
      if (method === 0 && compressedSize > MAX_COMIC_PAGE_BYTES) {
        throw new Error(`单页图片体积超过限制（30MB）：${rawName}`)
      }
      if (uncompressedSize > MAX_COMIC_PAGE_BYTES) {
        throw new Error(`单页图片体积超过限制（30MB）：${rawName}`)
      }
      if (compressedSize > MAX_COMIC_PAGE_BYTES * 2) {
        throw new Error(`单页压缩数据体积超过安全上限：${rawName}`)
      }
      totalBytes += method === 0 ? Math.max(uncompressedSize, compressedSize) : uncompressedSize
      if (totalBytes > MAX_COMIC_TOTAL_BYTES) {
        throw new Error('漫画压缩包总解压体积超出安全上限（2GB）。')
      }
      images.push({
        relPath: normalizeComicPath(rawName),
        mime,
        localOffset,
        compressedSize,
        uncompressedSize,
        method: method === 8 ? 8 : 0
      })
      if (images.length > MAX_COMIC_PAGES) {
        throw new Error('漫画总页数超出上限（5000 页）。')
      }
    }
    if (images.length === 0) {
      throw new Error('漫画包内未找到任何可读取的图片文件。')
    }
    return images
  } finally {
    fs.closeSync(fd)
  }
}

/** Build `comic.json` manifest for a CBZ archive and extract its first page as cover bytes. */
export function buildAndWriteCbzManifest(
  cbzAbsPath: string,
  docId: string,
  filesDir: string
): { manifest: ComicManifest; coverBytes: Buffer | null } {
  const rawEntries = parseCbzEntries(cbzAbsPath)
  const { chapters, pages } = buildComicStructure(rawEntries, (entry) => ({
    kind: 'zip',
    entryName: entry.relPath,
    localOffset: entry.localOffset,
    compressedSize: entry.compressedSize,
    uncompressedSize: entry.uncompressedSize,
    method: entry.method
  }))
  const manifest: ComicManifest = {
    v: COMIC_ARCHIVE_VERSION,
    sourceKind: 'cbz',
    chapters,
    pages
  }
  const assetsDir = path.join(filesDir, `${docId}-assets`)
  fs.mkdirSync(assetsDir, { recursive: true })
  fs.writeFileSync(path.join(assetsDir, 'comic.json'), JSON.stringify(manifest), 'utf8')

  let coverBytes: Buffer | null = null
  if (pages.length > 0) {
    try {
      coverBytes = readCbzPageBytes(cbzAbsPath, pages[0])
    } catch {
      coverBytes = null
    }
  }
  return { manifest, coverBytes }
}

/** Read and decompress a single page from a CBZ archive using its recorded local header offset. */
export function readCbzPageBytes(cbzAbsPath: string, page: ComicPage): Buffer {
  if (page.locator.kind !== 'zip') {
    throw new Error('非 ZIP 页定位器')
  }
  const fd = fs.openSync(cbzAbsPath, 'r')
  try {
    return readZipLocalPayload(
      fd,
      page.locator.localOffset,
      page.locator.compressedSize,
      page.locator.method
    )
  } finally {
    fs.closeSync(fd)
  }
}

/** Return true when `absPath` resolves to a `.cbz`/`.zip` archive directly inside `filesDir`. */
export function isAllowedComicArchivePath(absPath: string, filesDir: string): boolean {
  if (!isPathInsideDir(absPath, filesDir)) return false
  const resolved = path.resolve(absPath)
  if (path.dirname(resolved) !== path.resolve(filesDir)) return false
  return /\.(cbz|zip)$/i.test(path.basename(resolved))
}

const DOC_FILE_EXTS = new Set(['.pdf', '.md', '.markdown', '.docx', '.txt', '.epub'])

function scanComicDirectory(
  dirPath: string,
  strict = true
): {
  images: ComicFolderEntry[]
  hasDocs: boolean
  hasImages: boolean
} {
  const images: ComicFolderEntry[] = []
  let hasDocs = false
  let hasImages = false
  let totalBytes = 0
  const visit = (currentDir: string, prefix: string, depth: number): void => {
    if (depth > 2) return
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue
      const full = path.join(currentDir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        visit(full, rel, depth + 1)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (DOC_FILE_EXTS.has(ext)) {
          hasDocs = true
        } else if (isSafeComicEntryPath(rel)) {
          const mime = guessComicMime(rel)
          if (mime) {
            const st = fs.statSync(full)
            if (st.size <= 0) continue
            hasImages = true
            if (st.size > MAX_COMIC_PAGE_BYTES) {
              if (strict) {
                throw new Error(`单页图片体积超过限制（30MB）：${rel}`)
              }
              continue
            }
            totalBytes += st.size
            if (totalBytes > MAX_COMIC_TOTAL_BYTES) {
              if (strict) {
                throw new Error('漫画文件夹总体积超出安全上限（2GB）。')
              }
              continue
            }
            images.push({ absPath: full, relPath: normalizeComicPath(rel), mime, size: st.size })
          }
        }
      }
    }
  }
  if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    visit(dirPath, '', 0)
  }
  return { images, hasDocs, hasImages }
}

/** Return true when `dirPath` contains comic images (depth <= 2) and no regular document files. */
export function isComicImageDirectory(dirPath: string): boolean {
  const { hasImages, hasDocs } = scanComicDirectory(dirPath, false)
  return hasImages && !hasDocs
}

/** Compute a fast, deterministic SHA-256 fingerprint for a comic image folder. */
export function computeFolderComicHash(
  folderOrEntries: string | Array<{ absPath: string; relPath: string; size: number }>
): string {
  const entries = typeof folderOrEntries === 'string'
    ? [...scanComicDirectory(folderOrEntries).images].sort((a, b) => compareComicPaths(a.relPath, b.relPath))
    : entriesSortedCopy(folderOrEntries)
  const hash = crypto.createHash('sha256')
  hash.update('comic-folder-v1\n')
  for (const e of entries) {
    hash.update(`${e.relPath}:${e.size}\n`)
  }
  const sampleEdge = (absPath: string, size: number) => {
    const fd = fs.openSync(absPath, 'r')
    try {
      const head = Buffer.alloc(Math.min(4096, size))
      readExactSync(fd, head, head.length, 0)
      hash.update(head)
      if (size > 4096) {
        const tailLen = Math.min(4096, size - 4096)
        const tail = Buffer.alloc(tailLen)
        readExactSync(fd, tail, tailLen, size - tailLen)
        hash.update(tail)
      }
    } finally {
      fs.closeSync(fd)
    }
  }
  if (entries.length > 0) sampleEdge(entries[0].absPath, entries[0].size)
  if (entries.length > 1) {
    const last = entries[entries.length - 1]
    sampleEdge(last.absPath, last.size)
  }
  return hash.digest('hex')
}

function entriesSortedCopy<T extends { relPath: string }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => compareComicPaths(a.relPath, b.relPath))
}

/** Copy an image folder into `{docId}-assets/pages/` and write `comic.json`. */
export function archiveComicFolder(
  folderPath: string,
  docId: string,
  filesDir: string
): { manifest: ComicManifest; coverBytes: Buffer | null; fileHash: string } {
  const { images } = scanComicDirectory(folderPath)
  if (images.length === 0) {
    throw new Error('所选文件夹内未找到可用图片文件。')
  }
  if (images.length > MAX_COMIC_PAGES) {
    throw new Error('漫画文件夹图片数量超出上限（5000 页）。')
  }

  const assetsDir = path.join(filesDir, `${docId}-assets`)
  const pagesDir = path.join(assetsDir, 'pages')
  fs.mkdirSync(pagesDir, { recursive: true })

  const { chapters, pages } = buildComicStructure(images, (entry, pageIdx) => {
    const ext = path.extname(entry.relPath).toLowerCase() || '.jpg'
    const storedName = `${String(pageIdx).padStart(4, '0')}${ext}`
    const relPath = `pages/${storedName}`
    fs.copyFileSync(entry.absPath, path.join(assetsDir, relPath))
    return { kind: 'file', relPath }
  })

  const fileHash = computeFolderComicHash(images)
  const manifest: ComicManifest = {
    v: COMIC_ARCHIVE_VERSION,
    sourceKind: 'folder',
    chapters,
    pages
  }
  fs.writeFileSync(path.join(assetsDir, 'comic.json'), JSON.stringify(manifest), 'utf8')

  let coverBytes: Buffer | null = null
  if (pages.length > 0 && pages[0].locator.kind === 'file') {
    try {
      coverBytes = fs.readFileSync(path.join(assetsDir, pages[0].locator.relPath))
    } catch {
      coverBytes = null
    }
  }
  return { manifest, coverBytes, fileHash }
}

/** Read cached `comic.json` or rebuild it from the archived `.cbz`/`.zip` when missing/corrupt. */
export function readOrRebuildComicManifest(
  docId: string,
  docFilePath: string | null,
  rootDir: string,
  filesDir: string
): ComicManifest {
  const manifestPath = path.join(filesDir, `${docId}-assets`, 'comic.json')
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ComicManifest
      if (parsed && parsed.v === COMIC_ARCHIVE_VERSION && Array.isArray(parsed.pages)) {
        return parsed
      }
    } catch {
      // Rebuild below when archive file exists
    }
  }
  if (docFilePath) {
    const absArchive = path.isAbsolute(docFilePath) ? docFilePath : path.join(rootDir, docFilePath)
    const lower = absArchive.toLowerCase()
    if ((lower.endsWith('.cbz') || lower.endsWith('.zip')) && fs.existsSync(absArchive)) {
      return buildAndWriteCbzManifest(absArchive, docId, filesDir).manifest
    }
  }
  throw new Error('漫画索引已损坏或原始文件丢失。')
}

/** Small LRU cache of parsed `ComicManifest` objects for `moonbeam-asset://` page reads. */
export class ComicManifestCache {
  private readonly cache = new Map<string, ComicManifest>()
  constructor(private readonly maxEntries = 8) {}

  get(docId: string, docFilePath: string | null, rootDir: string, filesDir: string): ComicManifest {
    const hit = this.cache.get(docId)
    if (hit) {
      this.cache.delete(docId)
      this.cache.set(docId, hit)
      return hit
    }
    const loaded = readOrRebuildComicManifest(docId, docFilePath, rootDir, filesDir)
    this.cache.set(docId, loaded)
    if (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value
      if (oldest) this.cache.delete(oldest)
    }
    return loaded
  }

  invalidate(docId: string): void {
    this.cache.delete(docId)
  }
}
