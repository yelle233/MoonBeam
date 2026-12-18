package com.moonbeam.reader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.DocumentsContract
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.FilterInputStream
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.URL
import java.nio.charset.Charset
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.text.Collator
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native CBZ / SAF comic folder importer and page streamer mirroring desktop
 * `src/main/comicArchive.ts` and `src/shared/comicSort.ts`.
 */
object ComicArchive {
    const val COMIC_ARCHIVE_VERSION = 1
    const val MAX_COMIC_PAGE_BYTES = 30L * 1024L * 1024L
    const val MAX_COMIC_PAGES = 5000
    const val MAX_COMIC_TOTAL_BYTES = 2L * 1024L * 1024L * 1024L

    private const val MAX_COVER_WIDTH = 480
    private const val MAX_COVER_HEIGHT = 640
    private const val ZIP_POOL_MAX_SIZE = 4
    private const val MANIFEST_CACHE_MAX_SIZE = 8
    private const val EDGE_SAMPLE_BYTES = 4096

    private val MIME_BY_EXT = mapOf(
        ".jpg" to "image/jpeg",
        ".jpeg" to "image/jpeg",
        ".png" to "image/png",
        ".webp" to "image/webp",
        ".gif" to "image/gif",
        ".avif" to "image/avif",
        ".bmp" to "image/bmp"
    )

    private val COMIC_MIME_TO_EXT = mapOf(
        "image/jpeg" to ".jpg",
        "image/png" to ".png",
        "image/webp" to ".webp",
        "image/gif" to ".gif",
        "image/avif" to ".avif",
        "image/bmp" to ".bmp"
    )

    data class DetectedComicImage(
        val mime: String,
        val ext: String
    )

    data class CachedRemotePage(
        val file: File,
        val relCachedFile: String,
        val mime: String,
        val byteSize: Long
    )

    private val manifestLocks = ConcurrentHashMap<String, Any>()
    private val remotePageInflight = ConcurrentHashMap<String, CompletableFuture<CachedRemotePage>>()
    private val activeRemoteTasks = ConcurrentHashMap<String, MutableSet<String>>()

    private val DRIVE_PREFIX_RE = Regex("^[a-zA-Z]:")

    private val naturalCollator = ThreadLocal.withInitial {
        Collator.getInstance(Locale.CHINA).apply {
            strength = Collator.PRIMARY
        }
    }

    private data class RawComicEntry(
        val relPath: String,
        val mime: String,
        val compressedSize: Long = 0L,
        val uncompressedSize: Long = 0L,
        val method: Int = 0,
        val storedRelPath: String = ""
    )

    private data class SafCandidate(
        val docUri: Uri,
        val relPath: String,
        val mime: String,
        val reportedSize: Long
    )

    private data class CopiedSafPage(
        val relPath: String,
        val mime: String,
        val storedRelPath: String,
        val destFile: File,
        val actualSize: Long
    )

    private class PooledZipFile(val zipFile: ZipFile) {
        var activeStreams: Int = 0
        var evicted: Boolean = false
    }

    private val zipPoolLock = Any()
    private val zipPool = object : LinkedHashMap<String, PooledZipFile>(ZIP_POOL_MAX_SIZE + 1, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, PooledZipFile>): Boolean {
            if (size <= ZIP_POOL_MAX_SIZE) return false
            val pooled = eldest.value
            pooled.evicted = true
            if (pooled.activeStreams <= 0) {
                try {
                    pooled.zipFile.close()
                } catch (_: Exception) {
                }
            }
            return true
        }
    }

    private val manifestCacheLock = Any()
    private val manifestCache = object : LinkedHashMap<String, JSONObject>(MANIFEST_CACHE_MAX_SIZE + 1, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, JSONObject>): Boolean {
            return size > MANIFEST_CACHE_MAX_SIZE
        }
    }

    private class BoundedInputStream(
        input: InputStream,
        private val maxBytes: Long
    ) : FilterInputStream(input) {
        private var bytesRead = 0L

        override fun read(): Int {
            if (bytesRead >= maxBytes) {
                val next = super.read()
                if (next < 0) return -1
                throw IllegalStateException("单页图片体积超过限制（30MB）")
            }
            val b = super.read()
            if (b >= 0) bytesRead++
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (len == 0) return 0
            if (bytesRead >= maxBytes) {
                val next = super.read()
                if (next < 0) return -1
                throw IllegalStateException("单页图片体积超过限制（30MB）")
            }
            val allowed = min(len.toLong(), maxBytes - bytesRead).toInt()
            val n = super.read(b, off, allowed)
            if (n > 0) bytesRead += n
            return n
        }
    }

    fun normalizeComicPath(rawPath: String): String {
        var out = rawPath.replace('\\', '/')
        if (out.startsWith("./")) out = out.removePrefix("./")
        return out
    }

    fun guessComicMime(filename: String): String? {
        val clean = normalizeComicPath(filename)
        val dot = clean.lastIndexOf('.')
        if (dot < 0) return null
        val ext = clean.substring(dot).lowercase(Locale.ROOT)
        return MIME_BY_EXT[ext]
    }

    fun isSafeEntryPath(rawPath: String): Boolean {
        if (rawPath.isEmpty()) return false
        if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false
        if (DRIVE_PREFIX_RE.containsMatchIn(rawPath)) return false
        val normalized = normalizeComicPath(rawPath)
        if (normalized.isEmpty() || normalized.endsWith('/')) return false
        val parts = normalized.split('/')
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) return false
        if (parts.any { it == "__MACOSX" || it.startsWith('.') }) return false
        val base = parts.last()
        if (base == "Thumbs.db" || base == "desktop.ini") return false
        return guessComicMime(base) != null
    }

    private sealed interface NaturalToken {
        data class Num(val digits: String) : NaturalToken
        data class Text(val text: String) : NaturalToken
    }

    private fun splitNaturalTokens(segment: String): List<NaturalToken> {
        val tokens = ArrayList<NaturalToken>()
        var i = 0
        while (i < segment.length) {
            val ch = segment[i]
            if (ch in '0'..'9') {
                var j = i + 1
                while (j < segment.length && segment[j] in '0'..'9') j++
                tokens.add(NaturalToken.Num(segment.substring(i, j)))
                i = j
            } else {
                var j = i + 1
                while (j < segment.length && segment[j] !in '0'..'9') j++
                tokens.add(NaturalToken.Text(segment.substring(i, j)))
                i = j
            }
        }
        return tokens
    }

    private fun compareDigitRuns(a: String, b: String): Int {
        val sa = a.trimStart('0')
        val sb = b.trimStart('0')
        if (sa.length != sb.length) return sa.length.compareTo(sb.length)
        return sa.compareTo(sb)
    }

    private fun compareNaturalSegment(a: String, b: String): Int {
        val collator = naturalCollator.get()!!
        val ta = splitNaturalTokens(a)
        val tb = splitNaturalTokens(b)
        val len = min(ta.size, tb.size)
        for (i in 0 until len) {
            val va = ta[i]
            val vb = tb[i]
            val cmp = if (va is NaturalToken.Num && vb is NaturalToken.Num) {
                compareDigitRuns(va.digits, vb.digits)
            } else {
                val sa = if (va is NaturalToken.Num) va.digits else (va as NaturalToken.Text).text
                val sb = if (vb is NaturalToken.Num) vb.digits else (vb as NaturalToken.Text).text
                collator.compare(sa, sb)
            }
            if (cmp != 0) return cmp
        }
        val sizeDiff = ta.size - tb.size
        return if (sizeDiff != 0) sizeDiff else collator.compare(a, b)
    }

    fun compareNaturalPaths(a: String, b: String): Int {
        val pa = normalizeComicPath(a).split('/')
        val pb = normalizeComicPath(b).split('/')
        val len = min(pa.size, pb.size)
        for (i in 0 until len) {
            val cmp = compareNaturalSegment(pa[i], pb[i])
            if (cmp != 0) return cmp
        }
        return pa.size - pb.size
    }

    private fun buildComicStructure(
        rawEntries: List<RawComicEntry>,
        buildLocator: (RawComicEntry, Int) -> JSONObject
    ): Pair<JSONArray, JSONArray> {
        val sorted = rawEntries.sortedWith { a, b -> compareNaturalPaths(a.relPath, b.relPath) }
        val keys = sorted.map { item ->
            val parts = normalizeComicPath(item.relPath).split('/')
            if (parts.size <= 1) "" else parts.dropLast(1).joinToString("/")
        }
        val nonEmptyKeys = keys.filter { it.isNotEmpty() }
        var sharedPrefix = ""
        if (nonEmptyKeys.size == sorted.size && nonEmptyKeys.isNotEmpty()) {
            val firstRoot = nonEmptyKeys[0].substringBefore('/')
            if (nonEmptyKeys.all { it == firstRoot || it.startsWith("$firstRoot/") }) {
                sharedPrefix = firstRoot
            }
        }

        fun normalizeChapterTitle(key: String): String {
            if (key.isEmpty()) return "正文"
            if (sharedPrefix.isNotEmpty() && key == sharedPrefix) return sharedPrefix
            if (sharedPrefix.isNotEmpty() && key.startsWith("$sharedPrefix/")) {
                return key.removePrefix("$sharedPrefix/")
            }
            return key
        }

        val chapters = JSONArray()
        val pages = JSONArray()
        val chapterByTitle = LinkedHashMap<String, JSONObject>()

        sorted.forEachIndexed { idx, entry ->
            val pageIndex = idx + 1
            val cleanRel = normalizeComicPath(entry.relPath)
            val name = cleanRel.substringAfterLast('/').ifEmpty { "page-$pageIndex" }
            val title = normalizeChapterTitle(keys[idx])
            var chapter = chapterByTitle[title]
            if (chapter == null) {
                chapter = JSONObject().apply {
                    put("id", "ch-${chapters.length() + 1}")
                    put("index", chapters.length())
                    put("title", title)
                    put("startPage", pageIndex)
                    put("pageCount", 0)
                }
                chapters.put(chapter)
                chapterByTitle[title] = chapter
            }
            chapter.put("pageCount", chapter.getInt("pageCount") + 1)

            val pageObj = JSONObject().apply {
                put("index", pageIndex)
                put("chapterId", chapter.getString("id"))
                put("name", name)
                put("mime", entry.mime)
                put("locator", buildLocator(entry, pageIndex))
            }
            pages.put(pageObj)
        }

        return chapters to pages
    }

    private fun readUint16LE(buf: ByteArray, offset: Int): Int {
        return (buf[offset].toInt() and 0xFF) or
            ((buf[offset + 1].toInt() and 0xFF) shl 8)
    }

    private fun readUint32LE(buf: ByteArray, offset: Int): Long {
        return (buf[offset].toLong() and 0xFFL) or
            ((buf[offset + 1].toLong() and 0xFFL) shl 8) or
            ((buf[offset + 2].toLong() and 0xFFL) shl 16) or
            ((buf[offset + 3].toLong() and 0xFFL) shl 24)
    }

    private fun readUint64LE(buf: ByteArray, offset: Int): Long {
        var result = 0L
        for (i in 0 until 8) {
            result = result or ((buf[offset + i].toLong() and 0xFFL) shl (i * 8))
        }
        return result
    }

    private fun openZipFileWithFallback(file: File): ZipFile {
        val charsets = ArrayList<Charset>(3).apply {
            add(StandardCharsets.UTF_8)
            for (name in listOf("GB18030", "GBK")) {
                if (Charset.isSupported(name)) {
                    add(Charset.forName(name))
                }
            }
        }
        var lastError: IllegalArgumentException? = null
        for (charset in charsets) {
            var zip: ZipFile? = null
            try {
                zip = ZipFile(file, charset)
                val entries = zip.entries()
                while (entries.hasMoreElements()) {
                    entries.nextElement()
                }
                return zip
            } catch (e: IllegalArgumentException) {
                lastError = e
                try {
                    zip?.close()
                } catch (_: Exception) {
                }
            } catch (t: Throwable) {
                try {
                    zip?.close()
                } catch (_: Exception) {
                }
                throw t
            }
        }
        throw lastError ?: IllegalArgumentException("无法解析漫画压缩包文件名编码")
    }

    private fun verifyZipContainerAndNotEncrypted(cbzFile: File) {
        if (!cbzFile.exists() || !cbzFile.isFile) {
            throw FileNotFoundException("找不到漫画压缩包文件")
        }
        val size = cbzFile.length()
        if (size < 4L) {
            throw IllegalArgumentException("无效的漫画包：文件过小")
        }
        RandomAccessFile(cbzFile, "r").use { raf ->
            val headLen = min(8L, size).toInt()
            val head = ByteArray(headLen)
            raf.readFully(head)
            if (headLen >= 4 && head[0] == 'R'.code.toByte() && head[1] == 'a'.code.toByte() &&
                head[2] == 'r'.code.toByte() && head[3] == '!'.code.toByte()
            ) {
                throw IllegalArgumentException("暂不支持 RAR/7z（包括改后缀的 .cbz），请转换为标准 ZIP/CBZ 后导入。")
            }
            if (headLen >= 2 && head[0] == '7'.code.toByte() && head[1] == 'z'.code.toByte()) {
                throw IllegalArgumentException("暂不支持 RAR/7z（包括改后缀的 .cbz），请转换为标准 ZIP/CBZ 后导入。")
            }
            val sig = readUint32LE(head, 0)
            if (size < 22L || (sig != 0x04034B50L && sig != 0x06054B50L)) {
                throw IllegalArgumentException("无效的漫画压缩包：文件头不是标准 ZIP 格式。")
            }

            val tailSize = min(size, 65536L + 22L).toInt()
            val tailOffset = size - tailSize
            val tail = ByteArray(tailSize)
            raf.seek(tailOffset)
            raf.readFully(tail)

            var eocdPos = -1
            for (i in tailSize - 22 downTo 0) {
                if (readUint32LE(tail, i) == 0x06054B50L &&
                    i + 22 + readUint16LE(tail, i + 20) == tailSize
                ) {
                    eocdPos = i
                    break
                }
            }
            if (eocdPos < 0) {
                throw IllegalArgumentException("无效的漫画包：找不到 ZIP 中央目录。")
            }

            val eocdFileOffset = tailOffset + eocdPos
            val eocdCdCount = readUint16LE(tail, eocdPos + 10)
            val eocdCdSize = readUint32LE(tail, eocdPos + 12)
            val eocdCdOffset = readUint32LE(tail, eocdPos + 16)

            val cdCount: Long
            val cdSize: Long
            val cdOffset: Long

            if (eocdCdCount == 0xFFFF || eocdCdSize == 0xFFFFFFFFL || eocdCdOffset == 0xFFFFFFFFL) {
                if (eocdFileOffset < 20L) {
                    throw IllegalArgumentException("无效的漫画包：ZIP64 中央目录定位信息缺失。")
                }
                val locatorFileOffset = eocdFileOffset - 20L
                val locator = ByteArray(20)
                raf.seek(locatorFileOffset)
                raf.readFully(locator)
                if (readUint32LE(locator, 0) != 0x07064B50L) {
                    throw IllegalArgumentException("无效的漫画包：找不到 ZIP64 中央目录定位器。")
                }
                val locatorDisk = readUint32LE(locator, 4)
                val zip64EocdOffset = readUint64LE(locator, 8)
                val totalDisks = readUint32LE(locator, 16)
                if (locatorDisk != 0L || (totalDisks != 0L && totalDisks != 1L)) {
                    throw IllegalArgumentException("暂不支持分卷压缩的漫画压缩包。")
                }
                if (zip64EocdOffset < 0L || locatorFileOffset - zip64EocdOffset < 56L) {
                    throw IllegalArgumentException("无效的漫画包：ZIP64 中央目录记录偏移异常。")
                }

                val zip64Eocd = ByteArray(56)
                raf.seek(zip64EocdOffset)
                raf.readFully(zip64Eocd)
                if (readUint32LE(zip64Eocd, 0) != 0x06064B50L) {
                    throw IllegalArgumentException("无效的漫画包：ZIP64 中央目录记录签名无效。")
                }
                val recordSize = readUint64LE(zip64Eocd, 4)
                if (recordSize < 44L || recordSize > locatorFileOffset - zip64EocdOffset - 12L) {
                    throw IllegalArgumentException("无效的漫画包：ZIP64 中央目录记录长度异常。")
                }
                val diskNum = readUint32LE(zip64Eocd, 16)
                val cdStartDisk = readUint32LE(zip64Eocd, 20)
                if (diskNum != 0L || cdStartDisk != 0L) {
                    throw IllegalArgumentException("暂不支持分卷压缩的漫画压缩包。")
                }
                val z64Count = readUint64LE(zip64Eocd, 32)
                val z64Size = readUint64LE(zip64Eocd, 40)
                val z64Offset = readUint64LE(zip64Eocd, 48)
                if (z64Count < 0L || z64Size < 0L || z64Offset < 0L) {
                    throw IllegalArgumentException("无效的漫画包：ZIP64 中央目录参数溢出。")
                }
                cdCount = z64Count
                cdSize = z64Size
                cdOffset = z64Offset
            } else {
                cdCount = eocdCdCount.toLong()
                cdSize = eocdCdSize
                cdOffset = eocdCdOffset
            }

            if (cdOffset < 0L || cdSize < 0L || cdOffset > eocdFileOffset || cdSize > eocdFileOffset - cdOffset) {
                throw IllegalArgumentException("漫画压缩包中央目录偏移异常。")
            }

            raf.seek(cdOffset)
            val header = ByteArray(46)
            var remaining = cdSize
            var checked = 0L
            while (checked < cdCount || remaining > 0L) {
                if (remaining < 46L) {
                    throw IllegalArgumentException("漫画压缩包中央目录已损坏或截断。")
                }
                raf.readFully(header)
                if (readUint32LE(header, 0) != 0x02014B50L) {
                    throw IllegalArgumentException("漫画压缩包中央目录已损坏或截断。")
                }
                val flags = readUint16LE(header, 8)
                if ((flags and 0x0001) != 0) {
                    throw IllegalArgumentException("暂不支持加密的漫画压缩包，请解密后导入。")
                }
                val nameLen = readUint16LE(header, 28)
                val extraLen = readUint16LE(header, 30)
                val commentLen = readUint16LE(header, 32)
                val skipBytes = nameLen.toLong() + extraLen.toLong() + commentLen.toLong()
                val totalEntryBytes = 46L + skipBytes
                if (totalEntryBytes > remaining) {
                    throw IllegalArgumentException("漫画压缩包中央目录已损坏或截断。")
                }
                if (skipBytes > 0L) {
                    raf.seek(raf.filePointer + skipBytes)
                }
                remaining -= totalEntryBytes
                checked++
            }
        }
    }

    fun buildAndWriteCbzManifest(cbzFile: File, docId: String, filesDir: File): JSONObject {
        verifyZipContainerAndNotEncrypted(cbzFile)
        invalidateZipPool(cbzFile)

        val rawEntries = ArrayList<RawComicEntry>()
        var totalBytes = 0L

        openZipFileWithFallback(cbzFile).use { zip ->
            val entries = zip.entries()
            while (entries.hasMoreElements()) {
                val entry = entries.nextElement()
                if (entry.isDirectory) continue
                val rawName = entry.name ?: continue
                if (!isSafeEntryPath(rawName)) continue
                val mime = guessComicMime(rawName) ?: continue
                val method = entry.method
                if (method != ZipEntry.STORED && method != ZipEntry.DEFLATED) continue

                val compressedSize = entry.compressedSize.coerceAtLeast(0L)
                val uncompressedSize = entry.size.coerceAtLeast(0L)

                if (method == ZipEntry.STORED && compressedSize > MAX_COMIC_PAGE_BYTES) {
                    throw IllegalArgumentException("单页图片体积超过限制（30MB）：$rawName")
                }
                if (uncompressedSize > MAX_COMIC_PAGE_BYTES) {
                    throw IllegalArgumentException("单页图片体积超过限制（30MB）：$rawName")
                }
                if (compressedSize > MAX_COMIC_PAGE_BYTES * 2L) {
                    throw IllegalArgumentException("单页压缩数据体积超过安全上限：$rawName")
                }

                totalBytes += if (method == ZipEntry.STORED) {
                    maxOf(uncompressedSize, compressedSize)
                } else {
                    uncompressedSize
                }
                if (totalBytes > MAX_COMIC_TOTAL_BYTES) {
                    throw IllegalArgumentException("漫画压缩包总解压体积超出安全上限（2GB）。")
                }

                rawEntries.add(
                    RawComicEntry(
                        relPath = normalizeComicPath(rawName),
                        mime = mime,
                        compressedSize = compressedSize,
                        uncompressedSize = uncompressedSize,
                        method = if (method == ZipEntry.DEFLATED) 8 else 0
                    )
                )
                if (rawEntries.size > MAX_COMIC_PAGES) {
                    throw IllegalArgumentException("漫画总页数超出上限（5000 页）。")
                }
            }
        }

        if (rawEntries.isEmpty()) {
            throw IllegalArgumentException("漫画包内未找到任何可读取的图片文件。")
        }

        val (chapters, pages) = buildComicStructure(rawEntries) { entry, _ ->
            JSONObject().apply {
                put("kind", "zip")
                put("entryName", entry.relPath)
                put("localOffset", 0L)
                put("compressedSize", entry.compressedSize)
                put("uncompressedSize", entry.uncompressedSize)
                put("method", entry.method)
            }
        }

        val manifest = JSONObject().apply {
            put("v", COMIC_ARCHIVE_VERSION)
            put("sourceKind", "cbz")
            put("chapters", chapters)
            put("pages", pages)
        }

        val assetsDir = File(filesDir, "$docId-assets").apply { mkdirs() }
        File(assetsDir, "comic.json").writeText(manifest.toString(), Charsets.UTF_8)
        cacheManifest(docId, manifest)
        return manifest
    }

    fun resolveSafFolderTitle(context: Context, treeUri: Uri): String {
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
        try {
            context.contentResolver.query(
                rootUri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(0)) {
                    val name = cursor.getString(0)?.trim()
                    if (!name.isNullOrEmpty()) return name
                }
            }
        } catch (_: Exception) {
        }
        return rootDocId.substringAfterLast(':').substringAfterLast('/').ifBlank { "未命名漫画" }
    }

    fun archiveSafFolder(
        context: Context,
        treeUri: Uri,
        docId: String,
        filesDir: File
    ): Triple<JSONObject, ByteArray?, String> {
        val resolver = context.contentResolver
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val candidates = ArrayList<SafCandidate>()
        var estimatedTotalBytes = 0L

        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        )

        fun visit(parentDocId: String, prefix: String, depth: Int) {
            if (depth > 2) return
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
            resolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val mimeCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
                val sizeCol = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_SIZE)

                while (cursor.moveToNext()) {
                    val childDocId = cursor.getString(idCol) ?: continue
                    val name = cursor.getString(nameCol) ?: continue
                    if (name.isEmpty() || name.startsWith('.') || name == "__MACOSX") continue
                    val mimeType = cursor.getString(mimeCol) ?: ""
                    val rel = if (prefix.isEmpty()) name else "$prefix/$name"

                    if (mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
                        visit(childDocId, rel, depth + 1)
                    } else {
                        if (!isSafeEntryPath(rel)) continue
                        val mime = guessComicMime(rel) ?: continue
                        val reportedSize = if (cursor.isNull(sizeCol)) -1L else cursor.getLong(sizeCol)
                        if (reportedSize == 0L) continue
                        if (reportedSize > MAX_COMIC_PAGE_BYTES) {
                            throw IllegalArgumentException("单页图片体积超过限制（30MB）：$rel")
                        }
                        if (reportedSize > 0L) {
                            estimatedTotalBytes += reportedSize
                            if (estimatedTotalBytes > MAX_COMIC_TOTAL_BYTES) {
                                throw IllegalArgumentException("漫画文件夹总体积超出安全上限（2GB）。")
                            }
                        }
                        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childDocId)
                        candidates.add(
                            SafCandidate(
                                docUri = docUri,
                                relPath = normalizeComicPath(rel),
                                mime = mime,
                                reportedSize = reportedSize
                            )
                        )
                        if (candidates.size > MAX_COMIC_PAGES) {
                            throw IllegalArgumentException("漫画文件夹图片数量超出上限（5000 页）。")
                        }
                    }
                }
            }
        }

        visit(rootDocId, "", 0)
        if (candidates.isEmpty()) {
            throw IllegalArgumentException("所选文件夹内未找到可用图片文件。")
        }

        val sortedCandidates = candidates.sortedWith { a, b -> compareNaturalPaths(a.relPath, b.relPath) }
        val assetsDir = File(filesDir, "$docId-assets")
        try {
            File(assetsDir, "pages").mkdirs()

            val copiedPages = ArrayList<CopiedSafPage>(sortedCandidates.size)
            var actualTotalBytes = 0L
            val buffer = ByteArray(1 shl 16)

            for (candidate in sortedCandidates) {
                val dotIdx = candidate.relPath.lastIndexOf('.')
                val ext = if (dotIdx >= 0) candidate.relPath.substring(dotIdx).lowercase(Locale.ROOT) else ".jpg"
                val pageNum = copiedPages.size + 1
                val storedName = String.format(Locale.US, "%04d%s", pageNum, ext)
                val storedRelPath = "pages/$storedName"
                val destFile = File(assetsDir, storedRelPath)

                var entryBytes = 0L
                val input = resolver.openInputStream(candidate.docUri)
                    ?: throw IllegalStateException("无法读取图片文件：${candidate.relPath}")
                input.use { stream ->
                    destFile.outputStream().use { out ->
                        while (true) {
                            val read = stream.read(buffer)
                            if (read < 0) break
                            entryBytes += read
                            if (entryBytes > MAX_COMIC_PAGE_BYTES) {
                                throw IllegalArgumentException("单页图片体积超过限制（30MB）：${candidate.relPath}")
                            }
                            actualTotalBytes += read
                            if (actualTotalBytes > MAX_COMIC_TOTAL_BYTES) {
                                throw IllegalArgumentException("漫画文件夹总体积超出安全上限（2GB）。")
                            }
                            out.write(buffer, 0, read)
                        }
                    }
                }

                if (entryBytes <= 0L) {
                    destFile.delete()
                    continue
                }

                copiedPages.add(
                    CopiedSafPage(
                        relPath = candidate.relPath,
                        mime = candidate.mime,
                        storedRelPath = storedRelPath,
                        destFile = destFile,
                        actualSize = entryBytes
                    )
                )
            }

            if (copiedPages.isEmpty()) {
                throw IllegalArgumentException("所选文件夹内未找到可用图片文件。")
            }

            val rawEntries = copiedPages.map {
                RawComicEntry(relPath = it.relPath, mime = it.mime, storedRelPath = it.storedRelPath)
            }
            val (chapters, pages) = buildComicStructure(rawEntries) { entry, _ ->
                JSONObject().apply {
                    put("kind", "file")
                    put("relPath", entry.storedRelPath)
                }
            }

            val fileHash = computeFolderHash(copiedPages)
            val manifest = JSONObject().apply {
                put("v", COMIC_ARCHIVE_VERSION)
                put("sourceKind", "folder")
                put("chapters", chapters)
                put("pages", pages)
            }
            File(assetsDir, "comic.json").writeText(manifest.toString(), Charsets.UTF_8)
            cacheManifest(docId, manifest)

            val coverBytes = try {
                if (copiedPages[0].actualSize <= MAX_COMIC_PAGE_BYTES) copiedPages[0].destFile.readBytes() else null
            } catch (_: Exception) {
                null
            }

            return Triple(manifest, coverBytes, fileHash)
        } catch (t: Throwable) {
            assetsDir.deleteRecursively()
            invalidateManifest(docId)
            throw t
        }
    }

    private fun computeFolderHash(copiedPages: List<CopiedSafPage>): String {
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update("comic-folder-v1\n".toByteArray(Charsets.UTF_8))
        for (page in copiedPages) {
            digest.update("${page.relPath}:${page.actualSize}\n".toByteArray(Charsets.UTF_8))
        }

        fun sampleEdge(file: File, size: Long) {
            if (size <= 0L) return
            RandomAccessFile(file, "r").use { raf ->
                val headLen = min(EDGE_SAMPLE_BYTES.toLong(), size).toInt()
                val head = ByteArray(headLen)
                raf.readFully(head)
                digest.update(head)
                if (size > EDGE_SAMPLE_BYTES.toLong()) {
                    val tailLen = min(EDGE_SAMPLE_BYTES.toLong(), size - EDGE_SAMPLE_BYTES.toLong()).toInt()
                    val tail = ByteArray(tailLen)
                    raf.seek(size - tailLen)
                    raf.readFully(tail)
                    digest.update(tail)
                }
            }
        }

        if (copiedPages.isNotEmpty()) {
            sampleEdge(copiedPages.first().destFile, copiedPages.first().actualSize)
        }
        if (copiedPages.size > 1) {
            val last = copiedPages.last()
            sampleEdge(last.destFile, last.actualSize)
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun readOrRebuildManifest(
        docId: String,
        relFilePath: String?,
        rootDir: File,
        filesDir: File
    ): JSONObject {
        val manifestFile = File(filesDir, "$docId-assets/comic.json")
        if (manifestFile.exists() && manifestFile.isFile) {
            getCachedManifest(docId)?.let { return it }
            try {
                val parsed = JSONObject(manifestFile.readText(Charsets.UTF_8))
                if (parsed.optInt("v", -1) == COMIC_ARCHIVE_VERSION && parsed.optJSONArray("pages") != null) {
                    cacheManifest(docId, parsed)
                    return parsed
                }
            } catch (_: Exception) {
                // Rebuild below when archive file exists
            }
        } else {
            invalidateManifest(docId)
        }

        if (!relFilePath.isNullOrBlank()) {
            val archiveFile = File(relFilePath).let { if (it.isAbsolute) it else File(rootDir, relFilePath) }
            val lower = archiveFile.name.lowercase(Locale.ROOT)
            if ((lower.endsWith(".cbz") || lower.endsWith(".zip")) && archiveFile.exists() && archiveFile.isFile) {
                return buildAndWriteCbzManifest(archiveFile, docId, filesDir)
            }
        }

        throw IllegalStateException("漫画索引已损坏或原始文件丢失。")
    }

    fun openZipEntryStream(cbzFile: File, entryName: String): InputStream {
        val key = cbzFile.canonicalPath
        val pooled = synchronized(zipPoolLock) {
            val hit = zipPool[key]
            val p = if (hit != null && !hit.evicted) {
                hit
            } else {
                val created = PooledZipFile(openZipFileWithFallback(cbzFile))
                zipPool[key] = created
                created
            }
            p.activeStreams++
            p
        }

        try {
            val zip = pooled.zipFile
            val normalizedTarget = normalizeComicPath(entryName)
            var entry = try {
                zip.getEntry(entryName) ?: zip.getEntry(normalizedTarget)
            } catch (_: IllegalArgumentException) {
                null
            }
            if (entry == null) {
                val all = zip.entries()
                while (all.hasMoreElements()) {
                    val candidate = all.nextElement()
                    if (!candidate.isDirectory && normalizeComicPath(candidate.name) == normalizedTarget) {
                        entry = candidate
                        break
                    }
                }
            }
            if (entry == null) {
                throw FileNotFoundException("找不到漫画页面：$entryName")
            }

            val rawStream = zip.getInputStream(entry)
                ?: throw FileNotFoundException("无法打开漫画页面流：$entryName")
            val bounded = BoundedInputStream(rawStream, MAX_COMIC_PAGE_BYTES)

            return object : FilterInputStream(bounded) {
                private var closed = false

                override fun close() {
                    if (closed) return
                    closed = true
                    try {
                        super.close()
                    } finally {
                        releasePooledZip(pooled)
                    }
                }
            }
        } catch (t: Throwable) {
            releasePooledZip(pooled)
            throw t
        }
    }

    private fun releasePooledZip(pooled: PooledZipFile) {
        var shouldClose = false
        synchronized(zipPoolLock) {
            pooled.activeStreams = (pooled.activeStreams - 1).coerceAtLeast(0)
            if (pooled.evicted && pooled.activeStreams == 0) {
                shouldClose = true
            }
        }
        if (shouldClose) {
            try {
                pooled.zipFile.close()
            } catch (_: Exception) {
            }
        }
    }

    fun invalidateZipPool(file: File) {
        val key = try {
            file.canonicalPath
        } catch (_: Exception) {
            file.absolutePath
        }
        var toClose: ZipFile? = null
        synchronized(zipPoolLock) {
            val removed = zipPool.remove(key)
            if (removed != null) {
                removed.evicted = true
                if (removed.activeStreams <= 0) {
                    toClose = removed.zipFile
                }
            }
        }
        try {
            toClose?.close()
        } catch (_: Exception) {
        }
    }

    fun invalidateManifest(docId: String) {
        synchronized(manifestCacheLock) {
            manifestCache.remove(docId)
        }
    }

    private fun getCachedManifest(docId: String): JSONObject? {
        synchronized(manifestCacheLock) {
            return manifestCache[docId]
        }
    }

    private fun cacheManifest(docId: String, manifest: JSONObject) {
        synchronized(manifestCacheLock) {
            manifestCache[docId] = manifest
        }
    }

    fun closeAll() {
        val toClose = ArrayList<ZipFile>()
        synchronized(zipPoolLock) {
            for (pooled in zipPool.values) {
                pooled.evicted = true
                if (pooled.activeStreams <= 0) {
                    toClose.add(pooled.zipFile)
                }
            }
            zipPool.clear()
        }
        for (zip in toClose) {
            try {
                zip.close()
            } catch (_: Exception) {
            }
        }
        synchronized(manifestCacheLock) {
            manifestCache.clear()
        }
    }

    fun convertCoverToPng(imageBytes: ByteArray): ByteArray? {
        var bitmap: Bitmap? = null
        var scaled: Bitmap? = null
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size, bounds)
            val srcW = bounds.outWidth
            val srcH = bounds.outHeight
            if (srcW <= 0 || srcH <= 0) return null

            var sampleSize = 1
            while (srcW / (sampleSize * 2) >= MAX_COVER_WIDTH && srcH / (sampleSize * 2) >= MAX_COVER_HEIGHT) {
                sampleSize *= 2
            }

            val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
            bitmap = BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size, decodeOpts) ?: return null
            val scale = minOf(1f, MAX_COVER_WIDTH.toFloat() / bitmap.width, MAX_COVER_HEIGHT.toFloat() / bitmap.height)
            scaled = if (scale >= 1f) {
                bitmap
            } else {
                Bitmap.createScaledBitmap(
                    bitmap,
                    maxOf(1, (bitmap.width * scale).roundToInt()),
                    maxOf(1, (bitmap.height * scale).roundToInt()),
                    true
                )
            }
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        } catch (_: Exception) {
            null
        } catch (_: OutOfMemoryError) {
            null
        } finally {
            try {
                if (scaled != null && scaled !== bitmap) scaled.recycle()
                bitmap?.recycle()
            } catch (_: Exception) {
            }
        }
    }

    // ---------- Stage 2 remote comic helpers & read-through page cache ----------

    private fun isAvifBrandAt(bytes: ByteArray, offset: Int): Boolean {
        return offset + 4 <= bytes.size &&
            bytes[offset] == 0x61.toByte() && // a
            bytes[offset + 1] == 0x76.toByte() && // v
            bytes[offset + 2] == 0x69.toByte() && // i
            (bytes[offset + 3] == 0x66.toByte() || bytes[offset + 3] == 0x73.toByte()) // f or s
    }

    private fun isAvifBytes(bytes: ByteArray): Boolean {
        if (bytes.size < 12) return false
        if (bytes[4] != 0x66.toByte() || // f
            bytes[5] != 0x74.toByte() || // t
            bytes[6] != 0x79.toByte() || // y
            bytes[7] != 0x70.toByte()    // p
        ) {
            return false
        }
        val declaredSize =
            ((bytes[0].toLong() and 0xFFL) shl 24) or
                ((bytes[1].toLong() and 0xFFL) shl 16) or
                ((bytes[2].toLong() and 0xFFL) shl 8) or
                (bytes[3].toLong() and 0xFFL)
        if (declaredSize in 1L..11L) return false
        val boxEnd = min(
            bytes.size.toLong(),
            if (declaredSize == 0L) 64L else min(64L, declaredSize)
        ).toInt()
        if (isAvifBrandAt(bytes, 8)) return true
        var offset = 16
        while (offset + 4 <= boxEnd) {
            if (isAvifBrandAt(bytes, offset)) return true
            offset += 4
        }
        return false
    }

    /**
     * Verifies real image magic bytes restricted strictly to the 7 supported comic image formats
     * (`.jpg`/`.jpeg`, `.png`, `.webp`, `.gif`, `.avif`, `.bmp`). Rejects SVG, HTML, and unknown payloads.
     */
    fun detectComicImage(bytes: ByteArray): DetectedComicImage? {
        val detected = SiteHttpClient.detectImageMime(bytes)
        if (detected != null) {
            val ext = COMIC_MIME_TO_EXT[detected]
            if (ext != null) return DetectedComicImage(detected, ext)
        }
        if (isAvifBytes(bytes)) {
            return DetectedComicImage("image/avif", ".avif")
        }
        return null
    }

    fun <T> withManifestLock(docId: String, block: () -> T): T {
        val lock = manifestLocks.computeIfAbsent(docId) { Any() }
        return synchronized(lock) { block() }
    }

    fun removeManifestLock(docId: String) {
        manifestLocks.remove(docId)
    }

    fun writeManifestAtomic(docId: String, filesDir: File, manifest: JSONObject) {
        val assetsDir = File(filesDir, "$docId-assets").apply { mkdirs() }
        val dest = File(assetsDir, "comic.json")
        val tmp = File(assetsDir, "comic.json.${UUID.randomUUID()}.tmp")
        val serialized = manifest.toString()
        var moved = false
        try {
            tmp.writeText(serialized, Charsets.UTF_8)
            if (tmp.renameTo(dest)) {
                moved = true
            } else {
                tmp.copyTo(dest, overwrite = true)
                moved = true
                tmp.delete()
            }
        } finally {
            if (!moved) {
                runCatching { tmp.delete() }
            }
        }
        // Cache a detached copy so subsequent in-place edits elsewhere never race with cached readers.
        cacheManifest(docId, JSONObject(serialized))
    }

    fun getOriginSafe(rawUrl: String?): String? {
        if (rawUrl.isNullOrBlank()) return null
        return try {
            SiteHttpClient.originKey(URL(rawUrl))
        } catch (_: Exception) {
            null
        }
    }

    fun computeRemoteComicStats(docId: String, manifest: JSONObject): JSONObject {
        val pages = manifest.optJSONArray("pages") ?: JSONArray()
        val chapters = manifest.optJSONArray("chapters") ?: JSONArray()
        val loadedPages = pages.length()
        var declaredTotal = 0
        for (i in 0 until chapters.length()) {
            val ch = chapters.optJSONObject(i) ?: continue
            val pc = ch.optInt("pageCount", 0)
            if (pc > 0) declaredTotal += pc
        }
        val totalPages = maxOf(loadedPages, declaredTotal)
        var cachedPages = 0
        var cachedBytes = 0L
        for (i in 0 until pages.length()) {
            val page = pages.optJSONObject(i) ?: continue
            val locator = page.optJSONObject("locator") ?: continue
            if (locator.optString("kind", "") == "remote") {
                val cachedFile = if (locator.isNull("cachedFile")) "" else locator.optString("cachedFile", "")
                if (cachedFile.isNotBlank()) {
                    cachedPages += 1
                    val bs = locator.optLong("byteSize", 0L)
                    if (bs > 0L) cachedBytes += bs
                }
            } else {
                cachedPages += 1
            }
        }
        return JSONObject().apply {
            put("docId", docId)
            put("totalPages", totalPages)
            put("loadedPages", loadedPages)
            put("cachedPages", cachedPages)
            put("cachedBytes", cachedBytes)
        }
    }

    fun recomputeChapterCacheCounts(manifest: JSONObject) {
        val pages = manifest.optJSONArray("pages") ?: return
        val chapters = manifest.optJSONArray("chapters") ?: return
        val loadedByChapter = HashMap<String, Int>()
        val cachedByChapter = HashMap<String, Int>()
        for (i in 0 until pages.length()) {
            val page = pages.optJSONObject(i) ?: continue
            val chapterId = page.optString("chapterId", "")
            if (chapterId.isEmpty()) continue
            loadedByChapter[chapterId] = (loadedByChapter[chapterId] ?: 0) + 1
            val locator = page.optJSONObject("locator")
            val isCached = locator == null ||
                locator.optString("kind", "") != "remote" ||
                (!locator.isNull("cachedFile") && locator.optString("cachedFile", "").isNotBlank())
            if (isCached) {
                cachedByChapter[chapterId] = (cachedByChapter[chapterId] ?: 0) + 1
            }
        }
        for (i in 0 until chapters.length()) {
            val ch = chapters.optJSONObject(i) ?: continue
            val id = ch.optString("id", "")
            val loaded = loadedByChapter[id] ?: 0
            val cachedCount = cachedByChapter[id] ?: 0
            ch.put("cachedCount", cachedCount)
            ch.put("cached", loaded > 0 && cachedCount == loaded)
        }
    }

    /**
     * Builds outgoing headers for remote comic image/cover fetches.
     * Injects saved credentials from `authStore` ONLY when `targetUrl` matches `sourceMeta.sourceUrl`'s origin,
     * and strips `Authorization` / `Cookie` from manifest/page headers for cross-origin targets.
     */
    fun buildRemoteAssetHeaders(
        targetUrl: String,
        manifest: JSONObject,
        authStore: ComicAuthStore,
        pageHeaders: JSONObject? = null
    ): Map<String, String> {
        val sourceMeta = manifest.optJSONObject("sourceMeta")
        val sourceUrl = sourceMeta?.let { SiteHttpClient.optNonBlankString(it, "sourceUrl") }
        val sourceId = sourceMeta?.let { SiteHttpClient.optNonBlankString(it, "authScopeId") ?: SiteHttpClient.optNonBlankString(it, "sourcePluginId") }
        val sourceOrigin = getOriginSafe(sourceUrl)
        val targetOrigin = getOriginSafe(targetUrl)
        val sameOrigin = sourceOrigin != null && targetOrigin != null && sourceOrigin == targetOrigin

        val merged = LinkedHashMap<String, String>()
        val metaHeaders = sourceMeta?.optJSONObject("headers")
        if (metaHeaders != null) {
            val keys = metaHeaders.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (metaHeaders.isNull(k)) continue
                val v = metaHeaders.opt(k) as? String ?: continue
                val trimmedKey = k.trim()
                if (trimmedKey.isEmpty()) continue
                val lower = trimmedKey.lowercase(Locale.ROOT)
                if (!sameOrigin && (lower == "authorization" || lower == "cookie" || lower == "x-api-key")) continue
                merged[trimmedKey] = v
            }
        }
        if (sameOrigin && !sourceId.isNullOrBlank()) {
            val authHeaders = ComicAuthStore.buildAuthHeaders(authStore.getAuth(sourceId))
            for ((k, v) in authHeaders) {
                merged[k] = v
            }
        }
        if (pageHeaders != null) {
            val keys = pageHeaders.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (pageHeaders.isNull(k)) continue
                val v = pageHeaders.opt(k) as? String ?: continue
                val trimmedKey = k.trim()
                if (trimmedKey.isEmpty()) continue
                val lower = trimmedKey.lowercase(Locale.ROOT)
                if (!sameOrigin && (lower == "authorization" || lower == "cookie" || lower == "x-api-key")) continue
                merged[trimmedKey] = v
            }
        }
        return merged
    }

    private fun isInsideDirCanonical(target: File, base: File): Boolean {
        val basePath = base.canonicalFile.toPath()
        val targetPath = target.canonicalFile.toPath()
        return targetPath != basePath && targetPath.startsWith(basePath)
    }

    private fun findPageInManifest(manifest: JSONObject, pageIndex: Int): JSONObject? {
        val pages = manifest.optJSONArray("pages") ?: return null
        val fast = pages.optJSONObject(pageIndex - 1)
        if (fast != null && fast.optInt("index", -1) == pageIndex) return fast
        for (i in 0 until pages.length()) {
            val p = pages.optJSONObject(i) ?: continue
            if (p.optInt("index", -1) == pageIndex) return p
        }
        return null
    }

    fun cancelRemoteDownloads(docId: String, httpClient: SiteHttpClient) {
        val taskSet = activeRemoteTasks.remove(docId) ?: return
        for (tid in taskSet.toList()) {
            runCatching { httpClient.cancelTask(tid) }
        }
    }

    /**
     * Read-through cache for a remote comic page (`locator.kind == "remote"`):
     * deduplicates concurrent downloads per `(docId, remoteUrl)`, verifies image magic bytes,
     * enforces 30MB/page & 2GB/total caps, writes atomically to `files/<docId>-assets/remote/<sha256>.<ext>`,
     * and updates `comic.json` under a per-document lock.
     */
    fun cacheRemotePage(
        docId: String,
        pageIndex: Int,
        rootDir: File,
        filesDir: File,
        db: LibraryDatabase,
        httpClient: SiteHttpClient,
        authStore: ComicAuthStore,
        taskId: String? = null
    ): CachedRemotePage {
        if (docId.isBlank() || docId.contains("..") || docId.contains('/') || docId.contains('\\') || pageIndex <= 0) {
            throw IllegalArgumentException("无效的漫画页码")
        }

        val assetsDir = File(filesDir, "$docId-assets")
        val remoteDir = File(assetsDir, "remote")

        var relFilePath: String? = null
        lateinit var manifest: JSONObject
        lateinit var remoteUrl: String
        var pageHeaders: JSONObject? = null

        val cachedHit = withManifestLock(docId) {
            val doc = db.getDocument(docId)
                ?: throw IllegalArgumentException("漫画不存在")
            if (doc.optString("format", "") != "comic") {
                throw IllegalArgumentException("目标文档不是漫画")
            }
            relFilePath = doc.optString("filePath", "").ifBlank { null }
            manifest = readOrRebuildManifest(docId, relFilePath, rootDir, filesDir)
            val page = findPageInManifest(manifest, pageIndex)
                ?: throw FileNotFoundException("远程漫画页面不存在")
            val locator = page.optJSONObject("locator")
                ?: throw FileNotFoundException("远程漫画页面定位信息缺失")
            if (locator.optString("kind", "") != "remote") {
                throw IllegalArgumentException("该页面不是远程图源页面")
            }

            val existingCachedRel = SiteHttpClient.optNonBlankString(locator, "cachedFile")
            if (existingCachedRel != null && !existingCachedRel.contains("..")) {
                val existingFile = File(assetsDir, existingCachedRel).canonicalFile
                if (isInsideDirCanonical(existingFile, remoteDir) && existingFile.exists() && existingFile.isFile) {
                    val cachedMime = SiteHttpClient.optNonBlankString(locator, "mime")
                        ?: SiteHttpClient.optNonBlankString(page, "mime")
                        ?: "image/jpeg"
                    return@withManifestLock CachedRemotePage(
                        file = existingFile,
                        relCachedFile = existingCachedRel,
                        mime = cachedMime,
                        byteSize = existingFile.length()
                    )
                }
            }

            remoteUrl = SiteHttpClient.optNonBlankString(locator, "url")
                ?: throw IllegalArgumentException("远程漫画页面缺少 URL")
            pageHeaders = locator.optJSONObject("headers")
            null
        }
        if (cachedHit != null) return cachedHit

        val inflightKey = "$docId\u0000$remoteUrl"

        val createdFuture = CompletableFuture<CachedRemotePage>()
        val existingFuture = remotePageInflight.putIfAbsent(inflightKey, createdFuture)
        if (existingFuture != null) {
            return try {
                existingFuture.get()
            } catch (e: ExecutionException) {
                throw e.cause ?: e
            }
        }

        try {
            val preStats = computeRemoteComicStats(docId, manifest)
            if (preStats.optLong("cachedBytes", 0L) >= MAX_COMIC_TOTAL_BYTES) {
                throw IllegalStateException("漫画缓存总体积超出安全上限（2GB）")
            }

            val sourceOrigin = getOriginSafe(
                manifest.optJSONObject("sourceMeta")?.let { SiteHttpClient.optNonBlankString(it, "sourceUrl") }
            )
            val headers = buildRemoteAssetHeaders(remoteUrl, manifest, authStore, pageHeaders)
            val effectiveTaskId = taskId ?: "comic-remote:$docId:${UUID.randomUUID()}"
            val taskSet = activeRemoteTasks.computeIfAbsent(docId) { ConcurrentHashMap.newKeySet() }
            taskSet.add(effectiveTaskId)
            val res = try {
                httpClient.fetchBytesWithHeaders(
                    url = remoteUrl,
                    method = "GET",
                    headers = headers,
                    maxBytes = MAX_COMIC_PAGE_BYTES.toInt(),
                    explicitLanOrigin = sourceOrigin,
                    taskId = effectiveTaskId,
                    allowErrorBody = false,
                    allowCustomHeaders = true
                )
            } finally {
                taskSet.remove(effectiveTaskId)
                if (taskId == null) {
                    httpClient.clearTask(effectiveTaskId)
                }
            }
            if (res.status !in 200..299) {
                throw IllegalStateException("下载漫画页面失败（HTTP ${res.status}）")
            }
            if (res.bytes.isEmpty()) {
                throw IllegalStateException("远程漫画图片为空")
            }
            if (res.bytes.size.toLong() > MAX_COMIC_PAGE_BYTES) {
                throw IllegalStateException("单页图片体积超过限制（30MB）")
            }
            val detected = detectComicImage(res.bytes)
                ?: throw IllegalStateException("远程漫画页面不是受支持的图片格式")

            val urlHash = SiteHttpClient.sha256Hex(remoteUrl.toByteArray(Charsets.UTF_8))
            val relCachedFile = "remote/$urlHash${detected.ext}"
            val absDest = File(assetsDir, relCachedFile)

            withManifestLock(docId) {
                if (db.getDocument(docId) == null) {
                    throw IllegalStateException("漫画已删除")
                }
                val manifestFile = File(assetsDir, "comic.json")
                val latest = if (manifestFile.exists() && manifestFile.isFile) {
                    JSONObject(manifestFile.readText(Charsets.UTF_8))
                } else {
                    readOrRebuildManifest(docId, relFilePath, rootDir, filesDir)
                }
                val lockedBytes = computeRemoteComicStats(docId, latest).optLong("cachedBytes", 0L)
                if (lockedBytes + res.bytes.size.toLong() > MAX_COMIC_TOTAL_BYTES) {
                    throw IllegalStateException("漫画缓存总体积超出安全上限（2GB）")
                }
                if (!isInsideDirCanonical(absDest, remoteDir)) {
                    throw IllegalStateException("非法的远程缓存文件路径")
                }

                remoteDir.mkdirs()
                val tmpFile = File(remoteDir, "$urlHash${detected.ext}.${UUID.randomUUID()}.tmp")
                var moved = false
                try {
                    tmpFile.writeBytes(res.bytes)
                    if (tmpFile.renameTo(absDest)) {
                        moved = true
                    } else {
                        tmpFile.copyTo(absDest, overwrite = true)
                        moved = true
                        tmpFile.delete()
                    }
                } finally {
                    if (!moved) {
                        runCatching { tmpFile.delete() }
                    }
                }

                val latestPages = latest.optJSONArray("pages")
                var changed = false
                if (latestPages != null) {
                    for (i in 0 until latestPages.length()) {
                        val p = latestPages.optJSONObject(i) ?: continue
                        val loc = p.optJSONObject("locator") ?: continue
                        if (loc.optString("kind", "") == "remote" &&
                            SiteHttpClient.optNonBlankString(loc, "url") == remoteUrl
                        ) {
                            p.put("mime", detected.mime)
                            loc.put("cachedFile", relCachedFile)
                            loc.put("mime", detected.mime)
                            loc.put("byteSize", res.bytes.size)
                            changed = true
                        }
                    }
                }
                if (changed) {
                    recomputeChapterCacheCounts(latest)
                    writeManifestAtomic(docId, filesDir, latest)
                }
            }

            if (pageIndex == 1) {
                val freshDoc = db.getDocument(docId)
                if (freshDoc != null && freshDoc.isNull("coverId")) {
                    val coverPng = convertCoverToPng(res.bytes)
                    if (coverPng != null) {
                        runCatching { db.setDocumentCover(docId, coverPng) }
                    }
                }
            }

            val result = CachedRemotePage(
                file = absDest,
                relCachedFile = relCachedFile,
                mime = detected.mime,
                byteSize = res.bytes.size.toLong()
            )
            createdFuture.complete(result)
            return result
        } catch (t: Throwable) {
            createdFuture.completeExceptionally(t)
            throw t
        } finally {
            remotePageInflight.remove(inflightKey, createdFuture)
        }
    }

    /**
     * Deletes all cached remote page images for `docId`, resets `cachedFile`/`byteSize`/chapter cache counters
     * in `comic.json` atomically, and returns updated cache stats.
     */
    fun clearRemoteCache(docId: String, rootDir: File, filesDir: File, relFilePath: String?): JSONObject {
        return withManifestLock(docId) {
            val assetsDir = File(filesDir, "$docId-assets")
            val remoteDir = File(assetsDir, "remote")
            if (remoteDir.exists()) {
                remoteDir.deleteRecursively()
            }
            val manifestFile = File(assetsDir, "comic.json")
            val manifest = if (manifestFile.exists() && manifestFile.isFile) {
                JSONObject(manifestFile.readText(Charsets.UTF_8))
            } else {
                readOrRebuildManifest(docId, relFilePath, rootDir, filesDir)
            }
            if (manifest.optString("sourceKind", "") != "site") {
                return@withManifestLock computeRemoteComicStats(docId, manifest)
            }
            val pages = manifest.optJSONArray("pages")
            if (pages != null) {
                for (i in 0 until pages.length()) {
                    val page = pages.optJSONObject(i) ?: continue
                    val loc = page.optJSONObject("locator") ?: continue
                    if (loc.optString("kind", "") == "remote") {
                        loc.remove("cachedFile")
                        loc.remove("byteSize")
                    }
                }
            }
            val chapters = manifest.optJSONArray("chapters")
            if (chapters != null) {
                for (i in 0 until chapters.length()) {
                    val ch = chapters.optJSONObject(i) ?: continue
                    ch.put("cached", false)
                    ch.put("cachedCount", 0)
                }
            }
            writeManifestAtomic(docId, filesDir, manifest)
            computeRemoteComicStats(docId, manifest)
        }
    }
}
